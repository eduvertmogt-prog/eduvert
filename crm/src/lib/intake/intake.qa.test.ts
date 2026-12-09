import assert from "node:assert/strict";
import { randomUUID, webcrypto } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";
import { signIntake, verifyIntake } from "@/lib/intake/signature";
import { validateSubmission } from "@/lib/intake/validate";

/**
 * The website intake API (POST /api/intake/v1/submissions): signatures, the status codes the website outboxes rely on,
 * duplicates and team isolation. Runs the real handler against a throwaway database.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

const SECRETS = { INTAKE_SECRET_DM: "d".repeat(40), INTAKE_SECRET_SA: "s".repeat(40) };
const RUN = `IN${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `+9197${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);

function body(site: "dm" | "sa", overrides: Record<string, unknown> = {}) {
  return {
    site,
    submissionId: randomUUID(),
    formId: site === "sa" ? "booking-dialog" : "demo-dialog",
    intent: site === "sa" ? "counselling" : "free_demo",
    submittedAt: new Date().toISOString(),
    contact: { name: `${RUN} Visitor`, phone: phone(), email: `v${n}.${RUN.toLowerCase()}@example.test` },
    attribution: { page_url: "/study-in-canada?utm_source=google", utm_source: "google", utm_campaign: "sa-canada", gclid: "g-123" },
    ...overrides,
  };
}

function signed(payload: unknown, options: { site?: string; secret?: string; timestamp?: number; idempotencyKey?: string; raw?: string } = {}) {
  const site = options.site ?? (payload as { site: string }).site;
  const text = options.raw ?? JSON.stringify(payload);
  const timestamp = String(options.timestamp ?? Date.now());
  const secret = options.secret ?? (site === "sa" ? SECRETS.INTAKE_SECRET_SA : SECRETS.INTAKE_SECRET_DM);
  return new Request("http://localhost/api/intake/v1/submissions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-eduvert-site": site,
      "x-eduvert-timestamp": timestamp,
      "x-eduvert-signature": signIntake(secret, timestamp, text),
      "idempotency-key": options.idempotencyKey ?? String((payload as { submissionId?: string }).submissionId ?? ""),
    },
    body: text,
  });
}

describe("signatures (no database)", () => {
  test("the websites' Web Crypto signature is exactly what the CRM computes", async () => {
    const secret = "x".repeat(40);
    const key = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await webcrypto.subtle.sign("HMAC", key, new TextEncoder().encode("1764400000000.{\"a\":1}"));
    const hex = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
    assert.equal(hex, signIntake(secret, "1764400000000", "{\"a\":1}"));
  });
  test("a changed body, wrong key or old timestamp is refused", () => {
    const secret = "x".repeat(40);
    const ts = String(Date.now());
    const sig = signIntake(secret, ts, "{}");
    assert.equal(verifyIntake({ secret, timestamp: ts, signature: sig, body: "{}" }), "ok");
    assert.equal(verifyIntake({ secret, timestamp: ts, signature: sig, body: "{ }" }), "bad_signature");
    assert.equal(verifyIntake({ secret: "y".repeat(40), timestamp: ts, signature: sig, body: "{}" }), "bad_signature");
    const old = String(Date.now() - 6 * 60 * 1000);
    assert.equal(verifyIntake({ secret, timestamp: old, signature: signIntake(secret, old, "{}"), body: "{}" }), "stale");
  });
  test("validation keeps only known fields and refuses the impossible", () => {
    const ok = validateSubmission({ ...body("sa"), contact: { name: "A", phone: "98765 43210" }, extra: "dropped" }, "sa");
    assert.ok(ok.ok && ok.value.contact.phone === "+919876543210" && !("extra" in ok.value));
    // Not processable at all: refused. Bad details: held for correction.
    assert.deepEqual(validateSubmission(body("dm"), "sa"), { ok: false, field: "site", hold: false });
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { name: "A", phone: "12" } }, "sa"), { ok: false, field: "contact.phone", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), submittedAt: new Date(Date.now() + 3600_000).toISOString() }, "sa"), { ok: false, field: "submittedAt", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), attribution: { utm_source: "x".repeat(501) } }, "sa"), { ok: false, field: "attribution.utm_source", hold: true });
    // Every enquiry needs an Indian mobile (Q19, Q20): an email alone is held for correction, never filed.
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { name: "A", email: "a@example.test" } }, "sa"), { ok: false, field: "contact.phone_missing", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { name: "A", phone: "+44 7700 900123" } }, "sa"), { ok: false, field: "contact.phone", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { name: "A", phone: "5876543210" } }, "sa"), { ok: false, field: "contact.phone", hold: true });
    // A phone alone is accepted (the CRM files it as Incomplete, F18); a typed but malformed email is held.
    const phoneOnly = validateSubmission({ ...body("sa"), contact: { phone: "+91 98765-43210" } }, "sa");
    assert.ok(phoneOnly.ok && phoneOnly.value.contact.phone === "+919876543210" && phoneOnly.value.contact.name === null && !phoneOnly.value.contact.email);
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { phone: "9876543210", email: "not-an-email" } }, "sa"), { ok: false, field: "contact.email", hold: true });
    // A bad submission ID is still kept (under an ID the CRM derives), so nothing a website sends is lost (D45).
    assert.deepEqual(validateSubmission({ ...body("sa"), submissionId: "nope" }, "sa"), { ok: false, field: "submissionId", hold: true });
    // Older than 90 days: held for correction, not filed automatically (Q25).
    assert.deepEqual(validateSubmission({ ...body("sa"), submittedAt: new Date(Date.now() - 91 * 86400_000).toISOString() }, "sa"), { ok: false, field: "submittedAt", hold: true });
    // Live-class sessions no longer exist: the field is ignored like any unknown one.
    const withSession = validateSubmission({ ...body("sa"), liveClassSessionId: "not-a-uuid" }, "sa");
    assert.ok(withSession.ok && !("liveClassSessionId" in withSession.value));
  });
  test("the two-step lead form's answers and step 2 flag are kept; a malformed list is held, never dropped", () => {
    const answers = [{ question: "Where would you like to study?", answer: "UK, Canada" }, { question: "What would you like to study?", answer: "Master's" }];
    const ok = validateSubmission({ ...body("sa"), formId: "lead-form", answers, formComplete: true }, "sa");
    assert.ok(ok.ok && ok.value.formComplete === true && ok.value.answers?.length === 2 && ok.value.answers[0].answer === "UK, Canada");
    const stepOne = validateSubmission({ ...body("dm"), formId: "lead-form", formComplete: false }, "dm");
    assert.ok(stepOne.ok && stepOne.value.formComplete === false && stepOne.value.answers === null);
    const other = validateSubmission(body("dm"), "dm");
    assert.ok(other.ok && other.value.formComplete === null && other.value.answers === null, "other forms are unchanged");
    assert.deepEqual(validateSubmission({ ...body("sa"), answers: [{ question: "Q", answer: "" }] }, "sa"), { ok: false, field: "answers", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), answers: "UK" }, "sa"), { ok: false, field: "answers", hold: true });
    assert.deepEqual(validateSubmission({ ...body("sa"), formComplete: "yes" }, "sa"), { ok: false, field: "formComplete", hold: true });
    const late = validateSubmission({ ...body("dm"), formComplete: true, continuesSubmissionId: "6F1C2B0E-3D4A-4B5C-8D6E-7F8091A2B3C4" }, "dm");
    assert.ok(late.ok && late.value.continuesSubmission === "6f1c2b0e-3d4a-4b5c-8d6e-7f8091a2b3c4");
    assert.deepEqual(validateSubmission({ ...body("dm"), continuesSubmissionId: "nope" }, "dm"), { ok: false, field: "continuesSubmissionId", hold: true });
  });
});

describe("intake API against the database", { skip: !enabled }, () => {
  type Receive = typeof import("@/lib/intake/receive");
  type Client = typeof import("@/lib/db/client");
  let receive: Receive["receiveSubmission"];
  let c: Client;
  const post = (request: Request) => receive(request, SECRETS);
  const json = async (response: Response) => ({ status: response.status, ...(await response.json()) as Record<string, unknown> });
  const log = async (submissionId: string) =>
    (await c.query<{ http_status: number; outcome: string }>(`select http_status, outcome from intake_log where submission_id = $1::uuid order by id`, [submissionId]));

  before(async () => {
    c = await import("@/lib/db/client");
    receive = (await import("@/lib/intake/receive")).receiveSubmission;
  });

  test("a signed Study Abroad enquiry becomes a Study Abroad case with its attribution; the same submission again is a duplicate", async () => {
    const payload = body("sa", { program: { kind: "destination", slug: "study-in-canada", label: "Canada" } });
    const first = await json(await post(signed(payload)));
    assert.equal(first.status, 201);
    assert.equal(first.outcome, "new_case");
    const again = await json(await post(signed(payload)));
    assert.deepEqual([again.status, again.outcome, again.reference], [200, "duplicate", first.reference]);
    const rows = await c.query<{ team_id: string; source: string; utm_campaign: string; gclid: string; form_id: string; page_url: string }>(
      `select l.team_id, l.source, s.utm_campaign, s.gclid, s.form_id, s.page_url from submissions s join leads l on l.id = s.lead_id where s.source_submission_id = $1::uuid`,
      [payload.submissionId]);
    assert.deepEqual(rows, [{ team_id: "sa", source: "Study Abroad website", utm_campaign: "sa-canada", gclid: "g-123", form_id: "booking-dialog", page_url: "/study-in-canada?utm_source=google" }]);
    assert.deepEqual((await log(payload.submissionId)).map((r) => [r.http_status, r.outcome]), [[201, "new_case"], [200, "duplicate"]]);
  });

  test("ten copies of the same submission sent at once: one submission, one case", async () => {
    const payload = body("dm", { program: { kind: "course", slug: "seo-course-in-navi-mumbai", label: "SEO" } });
    const replies = await Promise.all(Array.from({ length: 10 }, () => post(signed(payload)).then(json)));
    assert.equal(replies.filter((r) => r.status === 201).length, 1);
    assert.equal(replies.filter((r) => r.status === 200).length, 9);
    assert.equal(new Set(replies.map((r) => r.reference)).size, 1);
    const [{ count }] = await c.query<{ count: number }>(`select count(*)::int as count from submissions where source_submission_id = $1::uuid`, [payload.submissionId]);
    assert.equal(count, 1);
  });

  test("team isolation: a site can only file enquiries under its own team", async () => {
    const sa = body("sa");
    // Signed with the Digital Marketing key but claiming to be Study Abroad: refused.
    assert.equal((await post(signed(sa, { site: "sa", secret: SECRETS.INTAKE_SECRET_DM }))).status, 401);
    // Signed correctly as Digital Marketing, but the body says Study Abroad: refused, nothing saved.
    assert.equal((await json(await post(signed(sa, { site: "dm" })))).field, "site");
    const [{ count }] = await c.query<{ count: number }>(`select count(*)::int as count from submissions where source_submission_id = $1::uuid`, [sa.submissionId]);
    assert.equal(count, 0);
    // An unknown site, or a site with no key configured, is refused.
    assert.equal((await post(signed(sa, { site: "xx" }))).status, 401);
    assert.equal((await receive(signed(sa), { INTAKE_SECRET_DM: SECRETS.INTAKE_SECRET_DM })).status, 401);
  });

  test("refusals use the status codes the outbox depends on, and save nothing", async () => {
    const payload = body("sa");
    assert.equal((await post(signed(payload, { timestamp: Date.now() - 10 * 60 * 1000 }))).status, 401, "stale");
    assert.equal((await post(signed(payload, { idempotencyKey: randomUUID() }))).status, 400, "key must be the submission id");
    assert.equal((await post(signed(payload, { raw: "{not json" }))).status, 400, "json");

    assert.equal((await post(signed(payload, { raw: JSON.stringify({ ...payload, message: "x".repeat(40 * 1024) }) }))).status, 413, "too large");
    const tampered = signed(payload);
    const forged = new Request(tampered.url, { method: "POST", headers: tampered.headers, body: JSON.stringify({ ...payload, contact: { ...payload.contact, name: "Someone else" } }) });
    assert.equal((await post(forged)).status, 401, "body changed after signing");
    const [{ count }] = await c.query<{ count: number }>(`select count(*)::int as count from submissions where source_submission_id = $1::uuid`, [payload.submissionId]);
    assert.equal(count, 0);
    assert.ok((await post(signed(payload))).status === 201, "the genuine request still goes through afterwards");
  });

  test("a submission with bad details is held for correction, not lost; the manager files it under the same submission ID", async () => {
    const payload = body("sa", { contact: { name: `${RUN} Bad Phone`, phone: "12345", email: "" }, message: "Please call me" });
    const first = await json(await post(signed(payload)));
    assert.deepEqual([first.status, first.outcome, first.field], [202, "held", "contact.phone"]);
    const again = await json(await post(signed(payload)));
    assert.equal(again.status, 202, "a retry of the same submission is still just held, once");
    const held = await c.query<{ id: string; status: string; raw: { message: string }; events: number }>(
      `select h.id::text, h.status, h.raw, (select count(*)::int from intake_held_events e where e.held_id = h.id) as events from intake_held h where submission_id = $1::uuid`, [payload.submissionId]);
    assert.equal(held.length, 1);
    assert.deepEqual([held[0].status, held[0].raw.message, held[0].events], ["open", "Please call me", 1]);

    const founder = (await c.query<{ id: string }>(`insert into profiles (id, name, email, crm_role) values (gen_random_uuid(), $1, $2, 'founder') returning id::text`, [`${RUN} Founder`, `f-${RUN.toLowerCase()}@intake-qa.example.com`]))[0].id;
    const dmCounsellor = (await c.query<{ id: string }>(`insert into profiles (id, name, email, crm_role) values (gen_random_uuid(), $1, $2, 'sales_associate') returning id::text`, [`${RUN} DMC`, `d-${RUN.toLowerCase()}@intake-qa.example.com`]))[0].id;
    await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'dm')`, [dmCounsellor]);
    const corrected = phone();
    const file = (actor: string) => c.query<{ o_outcome: string; o_lead: string | null }>(`select o_outcome, o_lead::text from crm_file_held($1::uuid, $2::uuid, $3::jsonb)`,
      [actor, held[0].id, JSON.stringify({ form_id: "booking-dialog", intent: "counselling", contact: { name: `${RUN} Bad Phone`, phone: corrected } })]);
    assert.equal((await file(dmCounsellor))[0].o_outcome, "not_found", "another team's counsellor cannot see or file it");
    const filed = (await file(founder))[0];
    assert.equal(filed.o_outcome, "new_case");
    const sub = await c.query<{ team_id: string; contact_phone: string }>(`select team_id, contact_phone from submissions where source_submission_id = $1::uuid`, [payload.submissionId]);
    assert.deepEqual(sub, [{ team_id: "sa", contact_phone: corrected }], "filed under the original submission ID, with the corrected phone");
    const after = await c.query<{ status: string; raw: { contact: { phone: string } }; events: number }>(
      `select h.status, h.raw, (select count(*)::int from intake_held_events e where e.held_id = h.id) as events from intake_held h where h.id = $1::uuid`, [held[0].id]);
    assert.deepEqual([after[0].status, after[0].raw.contact.phone, after[0].events], ["filed", "12345", 2], "the original stays as received; history kept");
    assert.equal((await file(founder))[0].o_outcome, "already");
  });

  test("an enquiry with only an email is held for correction; one with only a phone becomes an Incomplete case (Q19, F18)", async () => {
    const emailOnly = body("dm", { contact: { name: `${RUN} Email Only`, email: `only.${RUN.toLowerCase()}@example.test` } });
    const held = await json(await post(signed(emailOnly)));
    assert.deepEqual([held.status, held.outcome, held.field], [202, "held", "contact.phone_missing"]);
    const phoneOnly = body("dm", { contact: { name: "", phone: phone() } });
    const reply = await json(await post(signed(phoneOnly)));
    assert.deepEqual([reply.status, reply.outcome], [201, "new_case"]);
    const [row] = await c.query<{ incomplete: boolean; full_name: string | null; stage_key: string }>(
      `select l.incomplete, l.full_name, l.stage_key from submissions s join leads l on l.id = s.lead_id where s.source_submission_id = $1::uuid`, [phoneOnly.submissionId]);
    assert.deepEqual(row, { incomplete: true, full_name: null, stage_key: "new" });
  });

  test("a course the CRM doesn't list is held until a Founder adds it, then filed with its notice record kept (F07, F08)", async () => {
    const slug = `new-course-${RUN.toLowerCase()}`;
    const payload = body("dm", { program: { kind: "course", slug, label: "Brand New Course" }, consent: { given: true, textVersion: "respond-only-v1" } });
    const reply = await json(await post(signed(payload)));
    assert.deepEqual([reply.status, reply.outcome, reply.field], [202, "held", "program unknown"]);
    const founder = (await c.query<{ id: string }>(`insert into profiles (id, name, email, crm_role) values (gen_random_uuid(), $1, $2, 'founder') returning id::text`, [`${RUN} F2`, `f2-${RUN.toLowerCase()}@intake-qa.example.com`]))[0].id;
    await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'dm'), ($1::uuid, 'sa')`, [founder]);
    const held = (await c.query<{ id: string }>(`select id::text from intake_held where submission_id = $1::uuid`, [payload.submissionId]))[0].id;
    assert.equal((await c.query<{ o: string }>(`select crm_add_programme($1::uuid, 'dm', $2, 'Brand New Course') as o`, [founder, slug]))[0].o, "saved");
    const filed = (await c.query<{ o_outcome: string; o_lead: string }>(`select o_outcome, o_lead::text from crm_file_held($1::uuid, $2::uuid, $3::jsonb)`,
      [founder, held, JSON.stringify({ form_id: "demo-dialog", intent: "free_demo", contact: payload.contact, program: { kind: "course", slug, label: "Brand New Course" } })]))[0];
    assert.equal(filed.o_outcome, "new_case");
    const sub = (await c.query<{ consent: boolean; consent_text_version: string; program_label: string }>(`select consent, consent_text_version, program_label from submissions where source_submission_id = $1::uuid`, [payload.submissionId]))[0];
    assert.deepEqual(sub, { consent: true, consent_text_version: "respond-only-v1", program_label: "Brand New Course" }, "the notice record as the website sent it");
    const note = (await c.query<{ note: string }>(`select note from lead_activities where lead_id = $1::uuid and activity_type = 'held_filed'`, [filed.o_lead]))[0].note;
    assert.match(note, /given \(respond-only-v1\)/);
  });

  test("a lead-form enquiry keeps its answers with the submission, and a step 1 only one says so", async () => {
    const answers = [{ question: "Which course interests you?", answer: "SEM & Performance Marketing" }, { question: "How would you like to learn?", answer: "Live online" }];
    const done = body("dm", { formId: "lead-form", contact: { name: `${RUN} Lead Form`, phone: phone() }, answers, formComplete: true });
    assert.equal((await json(await post(signed(done)))).status, 201);
    const left = body("dm", { formId: "lead-form", contact: { name: `${RUN} Left Early`, phone: phone() }, formComplete: false });
    assert.equal((await json(await post(signed(left)))).status, 201);
    const rows = await c.query<{ id: string; answers: unknown; form_complete: unknown }>(
      `select source_submission_id::text as id, raw->'answers' as answers, raw->'form_complete' as form_complete from submissions where source_submission_id = any($1::uuid[])`,
      [[done.submissionId, left.submissionId]]);
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    assert.deepEqual(byId[done.submissionId].answers, answers);
    assert.equal(byId[done.submissionId].form_complete, true);
    assert.equal(byId[left.submissionId].answers, null);
    assert.equal(byId[left.submissionId].form_complete, false);
  });

  describe("the two-step lead form: Incomplete means step 2 was not finished; one form is one case", () => {
    const answers = [{ question: "Which course interests you?", answer: "SEM & Performance Marketing" }];
    const sem = { kind: "course", slug: "sem-course", label: "SEM & Performance Marketing" };
    const leadOf = async (submissionId: string) =>
      (await c.query<{ lead: string; reference: string; incomplete: boolean; program: string | null; team_id: string }>(
        `select l.id::text as lead, l.reference, l.incomplete, l.program, l.team_id from submissions s join leads l on l.id = s.lead_id where s.source_submission_id = $1::uuid`, [submissionId]))[0];
    const casesFor = async (phoneNumber: string) =>
      Number((await c.query<{ n: number }>(`select count(distinct lead_id)::int as n from submissions where contact_phone = $1`, [phoneNumber]))[0].n);
    const form = (site: "dm" | "sa", who: { name: string; phone: string }, extra: Record<string, unknown>) =>
      body(site, { formId: "lead-form", contact: who, ...extra });

    test("a finished form without an email is complete; step 1 only is Incomplete; other forms keep the old rule", async () => {
      const done = form("dm", { name: `${RUN} Done`, phone: phone() }, { answers, formComplete: true, program: sem });
      const left = form("dm", { name: `${RUN} Left`, phone: phone() }, { formComplete: false });
      const old = body("dm", { contact: { name: `${RUN} Old Form`, phone: phone() } });
      for (const p of [done, left, old]) assert.equal((await json(await post(signed(p)))).status, 201);
      assert.equal((await leadOf(done.submissionId)).incomplete, false);
      assert.equal((await leadOf(left.submissionId)).incomplete, true);
      assert.equal((await leadOf(old.submissionId)).incomplete, true, "an old form without an email is still Incomplete");
    });

    test("DM: a late step 2 naming a course joins step 1's case, sets the course and clears Incomplete; a retry changes nothing", async () => {
      const who = { name: `${RUN} Late DM`, phone: phone() };
      const one = form("dm", who, { formComplete: false });
      const first = await json(await post(signed(one)));
      const two = form("dm", who, { answers, formComplete: true, program: sem, continuesSubmissionId: one.submissionId });
      const second = await json(await post(signed(two)));
      assert.deepEqual([second.status, second.outcome, second.reference], [201, "existing_case", first.reference]);
      const lead = await leadOf(two.submissionId);
      assert.deepEqual([lead.reference, lead.incomplete, lead.program], [first.reference, false, "sem-course"]);
      const again = await json(await post(signed(two)));
      assert.deepEqual([again.status, again.outcome, again.reference], [200, "duplicate", first.reference]);
      assert.equal(await casesFor(who.phone), 1);
    });

    test("step 2 reaching the CRM before its step 1 (a retried step 1) still makes one complete case", async () => {
      const who = { name: `${RUN} Reverse`, phone: phone() };
      const one = form("dm", who, { formComplete: false });
      const two = form("dm", who, { answers, formComplete: true, program: sem, continuesSubmissionId: one.submissionId });
      const second = await json(await post(signed(two)));
      const first = await json(await post(signed(one)));
      assert.equal(first.reference, second.reference);
      assert.equal((await leadOf(one.submissionId)).incomplete, false, "a late step 1 does not make the case Incomplete again");
      assert.equal(await casesFor(who.phone), 1);
    });

    test("both steps arriving at the same moment make one case", async () => {
      const who = { name: `${RUN} Race`, phone: phone() };
      const one = form("dm", who, { formComplete: false });
      const two = form("dm", who, { answers, formComplete: true, program: sem, continuesSubmissionId: one.submissionId });
      const [a, b] = await Promise.all([post(signed(one)).then(json), post(signed(two)).then(json)]);
      assert.equal(a.reference, b.reference);
      assert.equal(await casesFor(who.phone), 1);
      assert.equal((await leadOf(two.submissionId)).incomplete, false);
    });

    test("SA keeps one case for a late step 2 too, with the destination", async () => {
      const who = { name: `${RUN} Late SA`, phone: phone() };
      const one = form("sa", who, { formComplete: false });
      const first = await json(await post(signed(one)));
      const two = form("sa", who, {
        answers: [{ question: "Where would you like to study?", answer: "Canada" }], formComplete: true, intake: "September 2027",
        program: { kind: "destination", slug: "study-in-canada", label: "Canada" }, continuesSubmissionId: one.submissionId,
      });
      const second = await json(await post(signed(two)));
      assert.equal(second.reference, first.reference);
      const lead = await leadOf(two.submissionId);
      assert.deepEqual([lead.team_id, lead.incomplete, lead.program], ["sa", false, "study-in-canada"]);
    });

    test("a closed case is not reopened by a late step 2", async () => {
      const who = { name: `${RUN} Closed`, phone: phone() };
      const one = form("dm", who, { formComplete: false });
      const first = await json(await post(signed(one)));
      await c.query(`update leads set status = 'lost', lost_reason = (select reason from crm_close_reasons where team_id = 'dm' and active order by position limit 1) where reference = $1`, [first.reference]);
      const two = form("dm", who, { answers, formComplete: true, program: sem, continuesSubmissionId: one.submissionId });
      const second = await json(await post(signed(two)));
      assert.notEqual(second.reference, first.reference);
    });

    test("staff complete a lead form's Incomplete case without an email; an old form's still needs one", async () => {
      const owner = (await c.query<{ id: string }>(`insert into profiles (id, name, email, crm_role) values (gen_random_uuid(), $1, $2, 'founder') returning id::text`, [`${RUN} Owner`, `owner-${RUN.toLowerCase()}@intake-qa.example.com`]))[0].id;
      await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'dm'), ($1::uuid, 'sa')`, [owner]);
      const left = form("dm", { name: `${RUN} Complete Me`, phone: phone() }, { formComplete: false });
      const old = body("dm", { contact: { name: `${RUN} Old Complete`, phone: phone() } });
      for (const p of [left, old]) await post(signed(p));
      const complete = async (submissionId: string) => {
        const lead = await leadOf(submissionId);
        await c.query(`update leads set assigned_to = $1::uuid where id = $2::uuid`, [owner, lead.lead]);
        return (await c.query<{ o_outcome: string }>(`select o_outcome from crm_complete_details($1::uuid, $2::uuid, null, null, null, null)`, [owner, lead.lead]))[0].o_outcome;
      };
      assert.equal(await complete(left.submissionId), "completed");
      assert.equal(await complete(old.submissionId), "email");
    });
  });

  test("the intake log holds outcomes only, never personal details", async () => {
    const columns = await c.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'intake_log' order by 1`);
    assert.deepEqual(columns.map((r) => r.column_name), ["detail", "http_status", "id", "outcome", "received_at", "site", "submission_id", "submission_row"]);
    await assert.rejects(() => c.query(`delete from intake_log where true`), /CRM_APPEND_ONLY/);
  });
});
