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
    assert.deepEqual(validateSubmission(body("dm"), "sa"), { ok: false, field: "site" });
    assert.deepEqual(validateSubmission({ ...body("sa"), contact: { name: "A", phone: "12" } }, "sa"), { ok: false, field: "contact.phone" });
    assert.deepEqual(validateSubmission({ ...body("sa"), submittedAt: new Date(Date.now() + 3600_000).toISOString() }, "sa"), { ok: false, field: "submittedAt" });
    assert.deepEqual(validateSubmission({ ...body("sa"), attribution: { utm_source: "x".repeat(501) } }, "sa"), { ok: false, field: "attribution.utm_source" });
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
    const payload = body("dm", { program: { kind: "course", slug: "seo-course", label: "SEO" } });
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
    assert.equal((await post(signed({ ...payload, contact: { name: "X", phone: "12" } }))).status, 422, "invalid phone: never retried");
    assert.equal((await post(signed(payload, { raw: JSON.stringify({ ...payload, message: "x".repeat(40 * 1024) }) }))).status, 413, "too large");
    const tampered = signed(payload);
    const forged = new Request(tampered.url, { method: "POST", headers: tampered.headers, body: JSON.stringify({ ...payload, contact: { ...payload.contact, name: "Someone else" } }) });
    assert.equal((await post(forged)).status, 401, "body changed after signing");
    const [{ count }] = await c.query<{ count: number }>(`select count(*)::int as count from submissions where source_submission_id = $1::uuid`, [payload.submissionId]);
    assert.equal(count, 0);
    assert.ok((await post(signed(payload))).status === 201, "the genuine request still goes through afterwards");
  });

  test("the intake log holds outcomes only, never personal details", async () => {
    const columns = await c.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = 'intake_log' order by 1`);
    assert.deepEqual(columns.map((r) => r.column_name), ["detail", "http_status", "id", "outcome", "received_at", "site", "submission_id", "submission_row"]);
    await assert.rejects(() => c.query(`delete from intake_log where true`), /CRM_APPEND_ONLY/);
  });
});
