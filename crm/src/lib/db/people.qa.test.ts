import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";
import type { SubmissionInput } from "@/lib/db/intake";

/**
 * EduVert contacts, students, submissions and cases (migrations 0013-0014). Throwaway database only.
 * Every case is created through ingestSubmission, the same path the website intake will use.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

type Intake = typeof import("@/lib/db/intake");
type Client = typeof import("@/lib/db/client");
type Writes = typeof import("@/lib/db/writes");
type Ownership = typeof import("@/lib/db/ownership");
type Data = typeof import("@/lib/crm/data");
let intake: Intake;
let c: Client;
let w: Writes;
let own: Ownership;
let data: Data;

const RUN = `PC${Date.now().toString(36).toUpperCase()}`;
const sql = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) => c.query<T>(text, params);
let n = 0;
const uniquePhone = () => `+9198${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);
const email = (label: string) => `${label.toLowerCase().replace(/\s/g, ".")}.${RUN.toLowerCase()}@example.test`;

function submission(overrides: Partial<SubmissionInput> & { contact: SubmissionInput["contact"] }): SubmissionInput {
  return { site: "dm", submissionId: randomUUID(), formId: "demo-dialog", intent: "free_demo", ...overrides };
}
const seo = { kind: "course" as const, slug: "seo-course-in-navi-mumbai", label: "Advanced SEO Course" };
const sem = { kind: "course" as const, slug: "sem-course", label: "SEM" };
const uk = { kind: "destination" as const, slug: "study-in-united-kingdom", label: "United Kingdom" };
const canada = { kind: "destination" as const, slug: "study-in-canada", label: "Canada" };

const count = async (table: string, where: string, params: unknown[]) =>
  (await sql<{ n: number }>(`select count(*)::int as n from ${table} where ${where}`, params))[0].n;

describe("EduVert people, submissions and cases", { skip: !enabled }, () => {
  let FOUNDER = "";
  before(async () => {
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    w = await import("@/lib/db/writes");
    own = await import("@/lib/db/ownership");
    data = await import("@/lib/crm/data");
    FOUNDER = randomUUID();
    await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, 'founder')`, [FOUNDER, `Founder ${RUN}`, `f-${RUN.toLowerCase()}@people-qa.example.com`]);
  });

  test("a repeated submission id is a no-op that returns the original result", async () => {
    const input = submission({ contact: { name: `${RUN} Repeat`, phone: uniquePhone() }, program: seo, intake: "Jan 2027" });
    const first = await intake.ingestSubmission(input);
    const again = await intake.ingestSubmission(input);
    assert.equal(first.outcome, "new_case");
    assert.equal(again.outcome, "duplicate");
    assert.equal(again.leadId, first.leadId);
    assert.equal(await count("submissions", "lead_id = $1::uuid", [first.leadId]), 1);
  });

  test("ten copies of one submission arriving at once create one submission and one case", async () => {
    const input = submission({ contact: { name: `${RUN} Burst`, phone: uniquePhone() }, program: seo, intake: "Jan 2027" });
    const results = await Promise.all(Array.from({ length: 10 }, () => intake.ingestSubmission(input)));
    assert.equal(results.filter((r) => r.outcome === "new_case").length, 1);
    assert.equal(new Set(results.map((r) => r.leadId)).size, 1);
    assert.equal(await count("submissions", "site = 'dm' and source_submission_id = $1::uuid", [input.submissionId]), 1);
  });

  test("a re-enquiry about the same course and intake joins the open case and keeps both attributions", async () => {
    const phone = uniquePhone();
    const contact = { name: `${RUN} Aarav`, phone, email: email("Aarav") };
    const first = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Jan 2027", attribution: { utm_source: "google", utm_campaign: "seo-jan", gclid: "g-1" } }));
    const second = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Jan 2027", formId: "contact-form", intent: "contact_message", attribution: { utm_source: "instagram", utm_campaign: "brand" } }));
    assert.equal(second.outcome, "existing_case");
    assert.equal(second.leadId, first.leadId);
    const subs = await sql<{ utm_source: string; gclid: string | null }>(`select utm_source, gclid from submissions where lead_id = $1::uuid order by submitted_at, received_at`, [first.leadId]);
    assert.deepEqual(subs.map((s) => s.utm_source), ["google", "instagram"]);
    assert.equal(subs[0].gclid, "g-1");
    const lead = (await sql<{ utm_source: string }>(`select utm_source from leads where id = $1::uuid`, [first.leadId]))[0];
    assert.equal(lead.utm_source, "google", "the case keeps its first-touch attribution");
    assert.equal(await count("lead_activities", "lead_id = $1::uuid and activity_type = 're_enquired'", [first.leadId]), 1);
  });

  test("the same student asking about another course or another intake gets separate cases", async () => {
    const contact = { name: `${RUN} Multi`, phone: uniquePhone(), email: email("Multi") };
    const a = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Jan 2027" }));
    const b = await intake.ingestSubmission(submission({ contact, program: sem, intake: "Jan 2027" }));
    const cc = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Apr 2027" }));
    assert.equal(new Set([a.leadId, b.leadId, cc.leadId]).size, 3);
    assert.equal(new Set([a.studentId, b.studentId, cc.studentId]).size, 1, "one student");
    assert.equal(new Set([a.contactId, b.contactId, cc.contactId]).size, 1, "one contact");
  });

  test("a parent enquiring for two children: one contact, two students, two cases", async () => {
    const parent = { name: `${RUN} Meena`, phone: uniquePhone(), email: email("Meena") };
    const isha = await intake.ingestSubmission(submission({ site: "sa", formId: "personal-invitation", intent: "counselling", contact: parent, student: { name: `${RUN} Isha`, relationship: "parent" }, program: uk, intake: "Sep 2027" }));
    const kabir = await intake.ingestSubmission(submission({ site: "sa", formId: "booking-dialog", intent: "counselling", contact: parent, student: { name: `${RUN} Kabir`, relationship: "parent" }, program: uk, intake: "Sep 2027" }));
    assert.equal(isha.contactId, kabir.contactId);
    assert.notEqual(isha.studentId, kabir.studentId);
    assert.notEqual(isha.leadId, kabir.leadId, "two children wanting the same country and intake are still two cases");
    const links = await sql<{ relationship: string }>(`select relationship from student_contacts where contact_id = $1::uuid order by created_at`, [isha.contactId]);
    assert.deepEqual(links.map((l) => l.relationship), ["parent", "parent"]);
    const team = await sql<{ team_id: string }>(`select team_id from leads where id = any ($1::uuid[])`, [[isha.leadId, kabir.leadId]]);
    assert.ok(team.every((t) => t.team_id === "sa"));
  });

  test("phone and email that belong to two different contacts: nothing is merged, the case is flagged", async () => {
    const a = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Person A`, phone: uniquePhone(), email: email("Person A") } }));
    const bPhone = uniquePhone();
    const b = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Person B`, phone: bPhone, email: email("Person B") } }));
    const mixed = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Person B`, phone: bPhone, email: email("Person A") }, program: seo, intake: "Mar 2027" }));
    assert.equal(mixed.outcome, "conflict");
    assert.equal(mixed.contactId, b.contactId, "the phone's contact is used for now");
    const conflict = (await sql<{ contact_id: string; other_contact_id: string; reason: string; status: string }>(`select cc.contact_id::text, cc.other_contact_id::text, cc.reason, cc.status from contact_conflicts cc join submissions s on s.id = cc.submission_id where s.id = $1::uuid`, [mixed.submissionId]))[0];
    assert.deepEqual(conflict, { contact_id: b.contactId, other_contact_id: a.contactId, reason: "phone_and_email_differ", status: "open" });
    const flagged = (await sql<{ needs_review: boolean }>(`select needs_review from leads where id = $1::uuid`, [mixed.leadId]))[0];
    assert.equal(flagged.needs_review, true);
    const emails = await sql<{ email: string | null }>(`select email from contacts where id = any ($1::uuid[]) order by created_at`, [[a.contactId, b.contactId]]);
    assert.deepEqual(emails.map((e) => e.email), [email("Person A"), email("Person B")], "contacts keep their own details");
  });

  test("an email reused by a different person (different name and phone) creates a separate contact and a conflict", async () => {
    const zoya = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Zoya`, phone: uniquePhone(), email: email("Zoya") } }));
    const vikram = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Vikram`, phone: uniquePhone(), email: email("Zoya") } }));
    assert.equal(vikram.outcome, "conflict");
    assert.notEqual(vikram.contactId, zoya.contactId);
    const reason = (await sql<{ reason: string }>(`select reason from contact_conflicts where submission_id = $1::uuid`, [vikram.submissionId]))[0].reason;
    assert.equal(reason, "shared_email");
  });

  test("a family phone used by another person with their own email creates a separate contact and a conflict", async () => {
    const familyPhone = uniquePhone();
    const mother = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Mother`, phone: familyPhone, email: email("Mother") } }));
    const daughter = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Daughter`, phone: familyPhone, email: email("Daughter") }, program: uk, intake: "Sep 2027" }));
    assert.equal(daughter.outcome, "conflict");
    assert.notEqual(daughter.contactId, mother.contactId);
    assert.equal(await count("contacts", "phone = $1", [familyPhone]), 2, "both people keep the shared number");
  });

  test("the same person with a new email (same name, same phone) stays one contact", async () => {
    const phone = uniquePhone();
    const first = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Same Person`, phone, email: email("Old") } }));
    const second = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Same Person`, phone, email: email("New") }, program: sem }));
    assert.equal(second.contactId, first.contactId);
    assert.notEqual(second.outcome, "conflict");
  });

  test("a closed case never blocks a new one", async () => {
    const contact = { name: `${RUN} Returning`, phone: uniquePhone() };
    const first = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Jan 2027" }));
    await sql(`update leads set status = 'won' where id = $1::uuid`, [first.leadId]);
    const again = await intake.ingestSubmission(submission({ contact, program: seo, intake: "Jan 2027" }));
    assert.equal(again.outcome, "new_case");
    assert.notEqual(again.leadId, first.leadId);
  });

  test("the database refuses a second open case for the same student, programme and intake", async () => {
    const result = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Unique`, phone: uniquePhone() }, program: seo, intake: "Jan 2027" }));
    await assert.rejects(
      () => sql(`insert into leads (team_id, submission_id, reference, full_name, whatsapp_number, form_status, student_id, program_kind, program, intake)
                 select team_id, gen_random_uuid(), 'DUP' || substr(md5(random()::text), 1, 5), full_name, whatsapp_number, 'complete', student_id, program_kind, program, intake
                 from leads where id = $1::uuid`, [result.leadId]),
      /leads_open_case_idx/,
    );
  });

  test("submissions are a permanent record", async () => {
    const result = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Permanent`, phone: uniquePhone() } }));
    await assert.rejects(() => sql(`update submissions set utm_source = 'edited' where id = $1::uuid`, [result.submissionId]), /CRM_APPEND_ONLY/);
    await assert.rejects(() => sql(`delete from submissions where id = $1::uuid`, [result.submissionId]), /CRM_APPEND_ONLY/);
  });

  test("invalid input is refused by the database and leaves nothing behind", async () => {
    const before = await count("contacts", "full_name like $1", [`${RUN} Invalid%`]);
    await assert.rejects(() => intake.ingestSubmission(submission({ contact: { name: `${RUN} Invalid`, phone: "12" } })), /contact phone/);
    await assert.rejects(() => sql(`select * from crm_ingest_submission($1::jsonb)`, [JSON.stringify({ site: "xx", submission_id: randomUUID(), contact: { name: "x", phone: "+919876543210" } })]), /CRM_INTAKE: site/);
    assert.equal(await count("contacts", "full_name like $1", [`${RUN} Invalid%`]), before);
  });

  test("stages: a stage sets the phase; a phase change picks that phase's first stage; SA keeps its finer stages", async () => {
    const lead = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Staged`, phone: uniquePhone() }, program: uk, intake: "Sep 2027" }));
    const read = async () => (await sql<{ stage_key: string; status: string }>(`select stage_key, status::text from leads where id = $1::uuid`, [lead.leadId]))[0];
    assert.deepEqual(await read(), { stage_key: "new", status: "new" });
    await sql(`update leads set stage_key = 'offer_received' where id = $1::uuid`, [lead.leadId]);
    assert.deepEqual(await read(), { stage_key: "offer_received", status: "proposal_sent" });
    await sql(`update leads set lead_quality = 'hot' where id = $1::uuid`, [lead.leadId]);
    assert.deepEqual(await read(), { stage_key: "offer_received", status: "proposal_sent" }, "an unrelated edit keeps the finer stage");
    const version = (await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [lead.leadId]))[0].v;
    await w.changeStatusRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, status: "lost", note: "", dealValue: null, closedAt: null, lostReason: "Not interested", expectedVersion: version });
    assert.deepEqual(await read(), { stage_key: "closed", status: "lost" });
    await assert.rejects(() => sql(`update leads set stage_key = 'demo_booked' where id = $1::uuid`, [lead.leadId]), /leads_stage_fk|CRM_STAGE/, "another team's stage is refused");
  });

  test("incoming call: international numbers, and a parent's number finds the child's case only within the caller's teams", async () => {
    const counsellor = randomUUID();
    await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, 'sales_associate')`, [counsellor, `SA ${RUN}`, `sa-${RUN.toLowerCase()}@people-qa.example.com`]);
    await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'sa')`, [counsellor]);
    const abroad = `+44770090${String(Date.now() % 10000).padStart(4, "0")}`;
    const uk1 = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Abroad`, phone: abroad }, program: uk, intake: "Sep 2027" }));
    assert.deepEqual([(await own.phoneLookup(counsellor, abroad)).outcome, (await own.phoneLookup(counsellor, abroad)).leadId], ["pool", uk1.leadId]);

    // A student who applied with their own number; later the parent fills a form for the same student with the parent's number.
    const studentPhone = uniquePhone();
    const parentPhone = uniquePhone();
    const child = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Child`, phone: studentPhone }, program: canada, intake: "Jan 2028" }));
    await sql(`insert into contacts (id, full_name, phone) values (gen_random_uuid(), $1, $2)`, [`${RUN} Parent`, parentPhone]);
    await sql(`insert into student_contacts (student_id, contact_id, relationship) select $1::uuid, id, 'parent' from contacts where phone = $2`, [child.studentId, parentPhone]);
    const byParent = await own.phoneLookup(counsellor, parentPhone);
    assert.equal(byParent.outcome, "pool");
    assert.equal(byParent.leadId, child.leadId);

    // The same parent's number on a Digital Marketing case stays invisible to a Study Abroad counsellor.
    const dmOnly = uniquePhone();
    await intake.ingestSubmission(submission({ site: "dm", contact: { name: `${RUN} DM only`, phone: dmOnly }, program: seo, intake: "Jan 2027" }));
    assert.equal((await own.phoneLookup(counsellor, dmOnly)).outcome, "none");
    assert.equal((await own.phoneLookup(counsellor, "+44 77")).outcome, "invalid");
  });

  async function person(role: "sales_manager" | "sales_associate", team: "dm" | "sa", grants: string[] = []) {
    const id = randomUUID();
    await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4)`, [id, `${role} ${team} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@people-qa.example.com`, role]);
    await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
    for (const key of grants) await sql(`insert into crm_user_permissions (user_id, key, granted, updated_by) values ($1::uuid, $2, true, $3::uuid)`, [id, key, FOUNDER]);
    return id;
  }

  test("lead detail: the case, its contacts, submissions and family, scoped to what the viewer may see", async () => {
    const parent = { name: `${RUN} Detail Parent`, phone: uniquePhone(), email: email("Detail Parent") };
    const first = await intake.ingestSubmission(submission({ site: "sa", contact: parent, student: { name: `${RUN} Detail Kid`, relationship: "parent" }, program: uk, intake: "Sep 2027", attribution: { utm_source: "google", gclid: "g-detail" } }));
    await intake.ingestSubmission(submission({ site: "sa", contact: parent, student: { name: `${RUN} Detail Kid`, relationship: "parent" }, program: uk, intake: "Sep 2027", attribution: { utm_source: "instagram" } }));
    const sibling = await intake.ingestSubmission(submission({ site: "sa", contact: parent, student: { name: `${RUN} Detail Sibling`, relationship: "parent" }, program: canada, intake: "Jan 2028" }));
    const detail = await data.getLead(first.leadId, FOUNDER);
    assert.equal(detail.access, "full");
    assert.equal(detail.caseInfo.team?.id, "sa");
    assert.equal(detail.caseInfo.studentName, `${RUN} Detail Kid`);
    assert.deepEqual(detail.caseInfo.contacts.map((c) => [c.name, c.relationship, c.primary]), [[parent.name, "parent", true]]);
    assert.deepEqual(detail.caseInfo.submissions.map((sub) => sub.attribution.utm_source).sort(), ["google", "instagram"]);
    assert.ok(detail.caseInfo.stages.some((stage) => stage.key === "visa"), "the team's own stages");
    assert.deepEqual(detail.caseInfo.otherCases.map((c) => [c.id, c.studentName]), [[sibling.leadId, `${RUN} Detail Sibling`]]);

    // Summary access: no contacts, submissions or conflicts leave the database.
    const summaryViewer = await person("sales_manager", "sa", ["team.view_summary"]);
    const summary = await data.getLead(first.leadId, summaryViewer);
    assert.equal(summary.access, "summary");
    assert.deepEqual([summary.caseInfo.contacts, summary.caseInfo.submissions, summary.caseInfo.conflicts], [[], [], []]);
    assert.ok(!JSON.stringify(summary).includes(parent.phone) && !JSON.stringify(summary).includes("g-detail"));

    // Another team: nothing at all.
    const dmManager = await person("sales_manager", "dm", ["team.view_full", "team.edit"]);
    const other = await data.getLead(first.leadId, dmManager);
    assert.equal(other.access, "none");
    assert.deepEqual(other.caseInfo.submissions, []);
  });

  test("a conflict with a contact in another team never names that person", async () => {
    const shared = email("Cross Team");
    await intake.ingestSubmission(submission({ site: "dm", contact: { name: `${RUN} DM Learner`, phone: uniquePhone(), email: shared }, program: seo, intake: "Jan 2027" }));
    const sa = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} SA Student`, phone: uniquePhone(), email: shared }, program: uk, intake: "Sep 2027" }));
    assert.equal(sa.outcome, "conflict");
    const saManager = await person("sales_manager", "sa", ["team.view_full", "team.edit"]);
    const detail = await data.getLead(sa.leadId, saManager);
    assert.equal(detail.caseInfo.conflicts.length, 1);
    assert.deepEqual([detail.caseInfo.conflicts[0].otherName, detail.caseInfo.conflicts[0].otherLeadId, detail.caseInfo.conflicts[0].own], [null, null, true]);
    assert.ok(!JSON.stringify(detail).includes(`${RUN} DM Learner`));
    const founderView = await data.getLead(sa.leadId, FOUNDER);
    assert.equal(founderView.caseInfo.conflicts[0].otherName, `${RUN} DM Learner`, "someone who works in both teams sees who it clashes with");
  });

  test("recording a conflict review: only someone who may edit the case, nothing merged, flag cleared", async () => {
    const zoyaEmail = email("Review Zoya");
    const zoya = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Review Zoya`, phone: uniquePhone(), email: zoyaEmail } }));
    const vikram = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Review Vikram`, phone: uniquePhone(), email: zoyaEmail } }));
    const conflictId = (await sql<{ id: string }>(`select id::text from contact_conflicts where submission_id = $1::uuid`, [vikram.submissionId]))[0].id;
    const counsellor = await person("sales_associate", "sa");
    const dmManager = await person("sales_manager", "dm", ["team.view_full", "team.edit"]);
    const saManager = await person("sales_manager", "sa", ["team.view_full", "team.edit"]);
    const resolve = (actor: string, decision: "same_person" | "different_people") => w.resolveConflictRecord({ conflictId, actor: { id: actor }, decision, note: "" });
    assert.equal(await resolve(counsellor, "different_people"), "not_found", "a counsellor who does not own the case");
    assert.equal(await resolve(dmManager, "different_people"), "not_found", "another team's manager");
    assert.equal(await resolve(saManager, "different_people"), "resolved");
    assert.equal(await resolve(saManager, "same_person"), "already");
    const after = (await sql<{ needs_review: boolean; status: string; contacts: number }>(
      `select l.needs_review, cc.status, (select count(*)::int from contacts where id in ($2::uuid, $3::uuid)) as contacts
       from leads l, contact_conflicts cc where l.id = $1::uuid and cc.id = $4::uuid`, [vikram.leadId, vikram.contactId, zoya.contactId, conflictId]))[0];
    assert.deepEqual(after, { needs_review: false, status: "different_people", contacts: 2 });
    assert.equal(await count("lead_activities", "lead_id = $1::uuid and activity_type = 'contact_conflict_resolved'", [vikram.leadId]), 1);
  });

  test("team stages through the status change: same-phase moves, undo, and another team's stage refused", async () => {
    const lead = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Stage Flow`, phone: uniquePhone() }, program: uk, intake: "Sep 2027" }));
    const v = async () => (await sql<{ v: string; stage_key: string; status: string }>(`select updated_at::text as v, stage_key, status::text from leads where id = $1::uuid`, [lead.leadId]))[0];
    const toApplying = await w.changeStatusRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, status: "proposal_sent", stageKey: "applying", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: (await v()).v });
    assert.deepEqual([(await v()).stage_key, (await v()).status], ["applying", "proposal_sent"]);
    assert.equal(toApplying.previous.stageKey, "new");
    await w.changeStatusRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, status: "proposal_sent", stageKey: "offer_received", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: (await v()).v });
    const types = await sql<{ activity_type: string; previous_value: string; new_value: string }>(
      `select activity_type::text, previous_value, new_value from lead_activities where lead_id = $1::uuid and activity_type in ('status_changed', 'stage_changed') order by created_at`, [lead.leadId]);
    // A phase change logs the status line and the stage line; a move within the phase logs the stage line alone.
    assert.deepEqual(types.map((t) => [t.activity_type, t.previous_value, t.new_value].join(" ")).sort(), [
      "stage_changed applying offer_received", "stage_changed new applying", "status_changed new proposal_sent",
    ]);
    const before = await v();
    await assert.rejects(async () => {
      await w.changeStatusRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, status: "interested", stageKey: "demo_booked", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: before.v });
    });
    assert.equal((await v()).stage_key, "offer_received", "a Digital Marketing stage never lands on a Study Abroad case");
    assert.equal(await w.stagePhaseRecord(lead.leadId, "visa", FOUNDER), "proposal_sent");
    const dmCounsellor = await person("sales_associate", "dm");
    assert.equal(await w.stagePhaseRecord(lead.leadId, "visa", dmCounsellor), null, "stage lookups stay inside the actor's teams");
  });

  test("the Team filter narrows a cross-team list and never widens a single-team one", async () => {
    const saCase = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Filter SA`, phone: uniquePhone() }, program: uk, intake: "Sep 2027" }));
    const dmCase = await intake.ingestSubmission(submission({ site: "dm", contact: { name: `${RUN} Filter DM`, phone: uniquePhone() }, program: seo, intake: "Jan 2027" }));
    // Only these two cases count: the search term's digits can also match phones of cases other suites create meanwhile.
    const mine = new Set([saCase.leadId, dmCase.leadId]);
    const ids = async (viewer: string, team: string) =>
      (await data.listLeads(data.normaliseLeadFilters({ team, q: `${RUN} Filter` }), viewer)).rows.map((row) => row.id).filter((id) => mine.has(id));
    assert.deepEqual(await ids(FOUNDER, "sa"), [saCase.leadId]);
    assert.deepEqual(await ids(FOUNDER, "dm"), [dmCase.leadId]);
    const dmManager = await person("sales_manager", "dm", ["team.view_full"]);
    assert.deepEqual(await ids(dmManager, "sa"), [], "asking for the other team returns nothing");
    assert.deepEqual(await ids(dmManager, ""), [dmCase.leadId]);
  });

  test("logging a call can move a case to one of its team's stages, in the same statement; another team's stage is refused", async () => {
    const lead = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Call Stage`, phone: uniquePhone() }, program: uk, intake: "Sep 2027" }));
    await own.claimLeadRecord(lead.leadId, FOUNDER);
    const v = async () => (await sql<{ v: string; stage_key: string; status: string; last: string | null }>(`select updated_at::text as v, stage_key, status::text, last_contacted_at::text as last from leads where id = $1::uuid`, [lead.leadId]))[0];
    await w.logContactRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, kind: "spoke_to_prospect", note: "Counselled on UK options", dueAt: null, followUpNote: "", status: "contacting", stageKey: "counselled", expectedVersion: (await v()).v });
    const after = await v();
    assert.deepEqual([after.stage_key, after.status, after.last !== null], ["counselled", "contacting", true]);
    const acts = await sql<{ t: string }>(`select activity_type::text as t from lead_activities where lead_id = $1::uuid and activity_type in ('spoke_to_prospect', 'stage_changed', 'status_changed') order by 1`, [lead.leadId]);
    assert.deepEqual(acts.map((a) => a.t), ["spoke_to_prospect", "stage_changed", "status_changed"]);
    // A Digital Marketing stage on a Study Abroad case: nothing is written, not even the call.
    const before = await v();
    await assert.rejects(() => w.logContactRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, kind: "contact_other", note: "", dueAt: null, followUpNote: "", status: "interested", stageKey: "demo_booked", expectedVersion: before.v }));
    assert.deepEqual(await v(), before);
  });

  test("an ingested case works with claim, follow-up and versioned edits", async () => {
    const lead = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Workflow`, phone: uniquePhone() }, program: seo, intake: "Jan 2027" }));
    assert.equal((await own.claimLeadRecord(lead.leadId, FOUNDER)).outcome, "claimed");
    await w.scheduleFollowUpRecord({ leadId: lead.leadId, actor: { id: FOUNDER }, assigneeId: null, dueAt: new Date(Date.now() + 3600000).toISOString(), note: "Call" });
    const stale = (await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [lead.leadId]))[0].v;
    await w.setQualityRecord({ leadId: lead.leadId, quality: "warm", actor: { id: FOUNDER }, expectedVersion: stale });
    await assert.rejects(() => w.setQualityRecord({ leadId: lead.leadId, quality: "hot", actor: { id: FOUNDER }, expectedVersion: stale }), /changed|conflict/i);
  });
});
