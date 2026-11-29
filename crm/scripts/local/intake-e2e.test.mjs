// LOCAL END-TO-END CHECK of website → CRM intake, through the real website routes and the real CRM server.
//
// Needs, all on this machine: the CRM (npm run dev:local, port 3100), the Study Abroad site (port 5174) and the Digital
// Marketing site (port 5175) running against local databases, and the local Postgres. Fictional data only.
//   SA_DRAIN_TOKEN=... DM_DRAIN_TOKEN=... node --test scripts/local/intake-e2e.test.mjs
//
// It stops and restarts the CRM dev server to simulate the CRM being down.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { runDrains } from "../../../scheduler/src/index.mjs";

const CRM = "http://localhost:3100";
const SA = "http://127.0.0.1:5174";
const DM = "http://127.0.0.1:5175";
const db = (name) => new pg.Client({ connectionString: `postgresql://eduvert:eduvert@127.0.0.1:54330/${name}` });
const crmDb = db(process.env.CRM_DB ?? "eduvert_crm_dev");
const saDb = db("sa_site_dev");
const dmDb = db("dm_site_dev");
const RUN = `E2E${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `9${String(Date.now()).slice(-7)}${String((n += 1) % 100).padStart(2, "0")}`;

const crmDir = fileURLToPath(new URL("../..", import.meta.url));
const crmUp = async () => fetch(`${CRM}/admin/login`).then((r) => r.ok).catch(() => false);
async function stopCrm() {
  try {
    execSync("kill $(lsof -tiTCP:3100 -sTCP:LISTEN)");
  } catch {}
  for (let i = 0; i < 40 && (await crmUp()); i += 1) await new Promise((r) => setTimeout(r, 250));
  assert.equal(await crmUp(), false, "CRM stopped");
}
async function startCrm() {
  // The Next.js dev server sometimes exits once after printing an upgrade notice; start it again if so.
  for (let attempt = 0; attempt < 3 && !(await crmUp()); attempt += 1) {
    spawn("npm", ["run", "dev:local"], { cwd: crmDir, detached: true, stdio: "ignore" }).unref();
    for (let i = 0; i < 80 && !(await crmUp()); i += 1) await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(await crmUp(), "CRM started");
}

const drain = (site) =>
  fetch(`${site === "sa" ? SA : DM}/api/crm-outbox/drain`, {
    method: "POST",
    headers: { authorization: `Bearer ${site === "sa" ? process.env.SA_DRAIN_TOKEN : process.env.DM_DRAIN_TOKEN}` },
  }).then((r) => r.json());

const attribution = (page) => ({ page_url: page, utm_source: "google", utm_medium: "cpc", utm_campaign: `${RUN}-camp`, gclid: `gclid-${RUN}`, fbclid: `fbclid-${RUN}`, referrer: "https://www.google.com/" });

function saEnquiry(overrides = {}) {
  return {
    submissionId: randomUUID(),
    formId: "booking-dialog",
    name: `${RUN} SA Visitor ${(n += 1)}`,
    email: `sa${n}.${RUN.toLowerCase()}@example.test`,
    mobile: phone(),
    destination: "Canada",
    course: "Data science",
    message: "Fictional enquiry from the end-to-end check.",
    attribution: attribution("/study-in-canada?utm_source=google"),
    ...overrides,
  };
}
function dmEnquiry(overrides = {}) {
  return {
    submissionId: randomUUID(),
    fullName: `${RUN} DM Visitor ${(n += 1)}`,
    email: `dm${n}.${RUN.toLowerCase()}@example.test`,
    phone: phone(),
    intent: "course_enquiry",
    courseSlug: "seo-course-in-navi-mumbai",
    courseLabel: "Advanced SEO Course",
    originPage: "/seo-course-in-navi-mumbai",
    attribution: attribution("/seo-course-in-navi-mumbai?utm_source=google"),
    ...overrides,
  };
}
const postSa = (body) => fetch(`${SA}/api/enquiries`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const postDm = (body) => fetch(`${DM}/api/demo`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

const outbox = async (client, submissionId) => (await client.query(`select status, attempts, last_status, last_error, crm_outcome, next_attempt_at > now() as waiting from crm_outbox where submission_id = $1`, [submissionId])).rows[0];
const crmSubmissions = async (submissionId) =>
  (await crmDb.query(
    `select s.site, s.form_id, s.intent, s.page_url, s.referrer, s.utm_source, s.utm_medium, s.utm_campaign, s.gclid, s.fbclid, s.program, l.team_id
     from submissions s join leads l on l.id = s.lead_id where s.source_submission_id = $1`,
    [submissionId],
  )).rows;
const due = (client) => client.query(`update crm_outbox set next_attempt_at = now() where status = 'pending'`); // "time passes"

describe("website → CRM intake, end to end", () => {
  before(async () => {
    await Promise.all([crmDb.connect(), saDb.connect(), dmDb.connect()]);
    assert.ok(await crmUp(), "start the CRM first");
  });
  after(async () => {
    if (!(await crmUp())) await startCrm();
    await Promise.all([crmDb.end(), saDb.end(), dmDb.end()]);
  });

  test("success: each site saves, the CRM files it under the right team with its form, page, UTMs and click IDs", async () => {
    const sa = saEnquiry();
    const saReply = await postSa(sa);
    assert.equal(saReply.status, 201);
    assert.equal((await outbox(saDb, sa.submissionId)).status, "sent");
    assert.deepEqual(await crmSubmissions(sa.submissionId), [{
      site: "sa", form_id: "booking-dialog", intent: "counselling", page_url: "/study-in-canada?utm_source=google", referrer: "https://www.google.com/",
      utm_source: "google", utm_medium: "cpc", utm_campaign: `${RUN}-camp`, gclid: `gclid-${RUN}`, fbclid: `fbclid-${RUN}`, program: "study-in-canada", team_id: "sa",
    }]);

    const dm = dmEnquiry();
    const dmReply = await postDm(dm);
    assert.equal((await dmReply.json()).ok, true);
    assert.equal((await outbox(dmDb, dm.submissionId)).status, "sent");
    assert.deepEqual(await crmSubmissions(dm.submissionId), [{
      site: "dm", form_id: "demo-dialog", intent: "course_enquiry", page_url: "/seo-course-in-navi-mumbai?utm_source=google", referrer: "https://www.google.com/",
      utm_source: "google", utm_medium: "cpc", utm_campaign: `${RUN}-camp`, gclid: `gclid-${RUN}`, fbclid: `fbclid-${RUN}`, program: "seo-course-in-navi-mumbai", team_id: "dm",
    }]);
    // The DM site no longer writes its old Admissions CRM tables; its own copy is the outbox row, kept after sending.
    const [{ count }] = (await dmDb.query(`select count(*)::int as count from enquiries where submission_id = $1`, [dm.submissionId])).rows;
    assert.equal(count, 0);
    const [copy] = (await dmDb.query(`select payload from crm_outbox where submission_id = $1`, [dm.submissionId])).rows;
    assert.equal(copy.payload.contact.email, dm.email);
    assert.deepEqual(copy.payload.consent, { given: true, textVersion: "respond-only-v1" });
  });

  test("duplicates: the same submission sent five times at once is saved once on the site and once in the CRM", async () => {
    const sa = saEnquiry();
    const saReplies = await Promise.all(Array.from({ length: 5 }, () => postSa(sa)));
    assert.ok(saReplies.every((r) => r.status === 201));
    const dm = dmEnquiry();
    const dmReplies = await Promise.all(Array.from({ length: 5 }, () => postDm(dm).then((r) => r.json())));
    assert.ok(dmReplies.every((r) => r.ok));
    await drain("sa");
    await drain("dm");
    for (const [client, table, id] of [[saDb, "enquiries", sa.submissionId], [saDb, "crm_outbox", sa.submissionId], [dmDb, "crm_outbox", dm.submissionId]]) {
      const [{ count }] = (await client.query(`select count(*)::int as count from ${table} where submission_id = $1`, [id])).rows;
      assert.equal(count, 1, `${table} ${id}`);
    }
    assert.equal((await crmSubmissions(sa.submissionId)).length, 1);
    assert.equal((await crmSubmissions(dm.submissionId)).length, 1);
  });

  test("CRM down: visitors still succeed, nothing is lost, retries back off, and everything arrives once when it is back", async () => {
    await stopCrm();
    const sa = saEnquiry();
    const dm = dmEnquiry({ intent: "counsellor_callback", courseSlug: undefined, courseLabel: undefined });
    assert.equal((await postSa(sa)).status, 201, "the visitor is told it was received");
    assert.equal((await postDm(dm).then((r) => r.json())).ok, true);
    for (const [client, id] of [[saDb, sa.submissionId], [dmDb, dm.submissionId]]) {
      const row = await outbox(client, id);
      assert.deepEqual([row.status, row.attempts, row.last_status, row.last_error, row.waiting], ["pending", 1, null, "network", true]);
    }
    // A scheduled drain before the backoff has passed does not hammer the CRM.
    assert.equal((await drain("sa")).retried, 0);
    // Time passes; the CRM is still down: a second failed attempt, a longer wait.
    await due(saDb);
    await drain("sa");
    assert.equal((await outbox(saDb, sa.submissionId)).attempts, 2);
    assert.equal((await crmSubmissions(sa.submissionId)).length, 0);

    await startCrm();
    await due(saDb);
    await due(dmDb);
    // Recovery is driven by the scheduled Worker's own code, calling both sites with their own tokens.
    const [saResult, dmResult] = await runDrains({ SA_DRAIN_URL: `${SA}/api/crm-outbox/drain`, SA_DRAIN_TOKEN: process.env.SA_DRAIN_TOKEN, DM_DRAIN_URL: `${DM}/api/crm-outbox/drain`, DM_DRAIN_TOKEN: process.env.DM_DRAIN_TOKEN });
    assert.ok(saResult.ok && dmResult.ok && saResult.sent >= 1 && dmResult.sent >= 1, JSON.stringify({ saResult, dmResult }));
    assert.equal((await outbox(saDb, sa.submissionId)).status, "sent");
    assert.equal((await outbox(dmDb, dm.submissionId)).status, "sent");
    assert.equal((await crmSubmissions(sa.submissionId)).length, 1);
    assert.equal((await crmSubmissions(dm.submissionId)).length, 1);
  });

  test("lost reply: the CRM saved it but the site never heard back; sending again is recognised, not duplicated", async () => {
    const sa = saEnquiry();
    await postSa(sa);
    assert.equal((await crmSubmissions(sa.submissionId)).length, 1);
    await saDb.query(`update crm_outbox set status = 'pending', next_attempt_at = now() where submission_id = $1`, [sa.submissionId]);
    await drain("sa");
    const row = await outbox(saDb, sa.submissionId);
    assert.deepEqual([row.status, row.crm_outcome], ["sent", "duplicate"]);
    assert.equal((await crmSubmissions(sa.submissionId)).length, 1);
  });

  test("team isolation: each site's enquiries land in its own team, and the other team cannot see them", async () => {
    const sa = saEnquiry();
    const dm = dmEnquiry();
    await postSa(sa);
    await postDm(dm);
    const visible = async (email, submissionId) =>
      (await crmDb.query(
        `select crm_access_level(v.id, v.team_full, v.team_summary, v.pool, l.assigned_to, l.status, v.teams, l.team_id) as access
         from submissions s join leads l on l.id = s.lead_id, crm_viewer((select id from profiles where email = $1)) v
         where s.source_submission_id = $2`,
        [email, submissionId],
      )).rows[0].access;
    assert.equal(await visible("sa.counsellor@eduvert.test", sa.submissionId), "pool");
    assert.equal(await visible("sa.counsellor@eduvert.test", dm.submissionId), "none");
    assert.equal(await visible("dm.counsellor@eduvert.test", dm.submissionId), "pool");
    assert.equal(await visible("dm.counsellor@eduvert.test", sa.submissionId), "none");
  });

  test("bad details on the site: the visitor is told which field, nothing is saved, nothing is sent", async () => {
    const sa = saEnquiry({ mobile: "12345" });
    const reply = await postSa(sa);
    assert.equal(reply.status, 400);
    assert.deepEqual(await reply.json(), { error: "Enter a 10-digit Indian mobile number, or an international number starting with + and the country code.", field: "mobile" });
    assert.equal(await outbox(saDb, sa.submissionId), undefined);
  });

  test("refused by the CRM: held for correction (not retried, not lost), then filed by the manager under the same submission ID", async () => {
    // The DM site accepts any 10 digits; the CRM wants an Indian mobile, so it holds this one for a person.
    const dm = dmEnquiry({ phone: "1234567890" });
    assert.equal((await postDm(dm).then((r) => r.json())).ok, true);
    const row = await outbox(dmDb, dm.submissionId);
    assert.deepEqual([row.status, row.last_status, row.crm_outcome], ["sent", 202, "held:contact.phone"]);
    const [held] = (await crmDb.query(`select id, status, team_id, raw->'attribution'->>'utm_campaign' as campaign from intake_held where submission_id = $1`, [dm.submissionId])).rows;
    assert.deepEqual([held.status, held.team_id, held.campaign], ["open", "dm", `${RUN}-camp`]);
    // Another team's manager cannot touch it; the DM manager files it with a corrected number.
    const who = async (email) => (await crmDb.query(`select id from profiles where email = $1`, [email])).rows[0].id;
    const corrected = { form_id: "demo-dialog", intent: "course_enquiry", submitted_at: new Date().toISOString(), contact: { name: dm.fullName, phone: `+91${phone()}`, email: dm.email }, attribution: { utm_campaign: `${RUN}-camp` } };
    const [refused] = (await crmDb.query(`select o_outcome from crm_file_held($1::uuid, $2::uuid, $3::jsonb)`, [await who("sa.manager@eduvert.test"), held.id, corrected])).rows;
    assert.equal(refused.o_outcome, "not_found");
    const [filed] = (await crmDb.query(`select o_outcome from crm_file_held($1::uuid, $2::uuid, $3::jsonb)`, [await who("dm.manager@eduvert.test"), held.id, corrected])).rows;
    assert.ok(["new_case", "existing_case", "conflict"].includes(filed.o_outcome), filed.o_outcome);
    assert.equal((await crmSubmissions(dm.submissionId))[0].team_id, "dm");
    // A drain afterwards does not resend it.
    await drain("dm");
    assert.equal((await crmDb.query(`select count(*)::int as c from intake_held where submission_id = $1`, [dm.submissionId])).rows[0].c, 1);
  });

  test("queue health: after a drain each site reports its queue to the CRM", async () => {
    await drain("sa");
    await drain("dm");
    const rows = (await crmDb.query(`select site, pending, reported_at > now() - interval '1 minute' as fresh from website_queue_status order by site`)).rows;
    assert.deepEqual(rows.map((r) => [r.site, r.fresh]), [["dm", true], ["sa", true]]);
  });

  test("schedule: live classes and the intake banner come from the CRM; a booking past capacity is kept and flagged", async () => {
    const founder = (await crmDb.query(`select id from profiles where email = 'founder@eduvert.test'`)).rows[0].id;
    const startsAt = new Date(Date.now() + (3 + (Date.now() % 50)) * 86400000);
    startsAt.setUTCMinutes(0, 0, 0);
    const [session] = (await crmDb.query(`select o_session from crm_save_live_class($1::uuid, 'dm', $2::timestamptz, 'online', 1)`, [founder, startsAt.toISOString()])).rows;
    const [batch] = (await crmDb.query(
      `select o_batch from crm_save_batch($1::uuid, null, 'dm', 'digital-marketing', $2, current_date + 20, null, current_date + 15, 'classroom', 12, true, 0)`,
      [founder, `${RUN} batch`],
    )).rows;
    assert.ok(session.o_session && batch.o_batch);
    // The site caches the schedule for a minute; wait it out so the new session and batch are visible.
    let listed = [];
    for (let i = 0; i < 20 && !listed.some((s) => s.id === session.o_session); i += 1) {
      listed = (await fetch(`${DM}/api/live-classes`).then((r) => r.json())).sessions ?? [];
      if (!listed.some((s) => s.id === session.o_session)) await new Promise((r) => setTimeout(r, 5000));
    }
    assert.ok(listed.some((s) => s.id === session.o_session), "the DM site lists the CRM's live class");
    const banner = (await fetch(`${DM}/api/intake`).then((r) => r.json())).intake;
    assert.ok(banner && banner.seatsRemaining > 0, "the banner shows counted seats from a real batch");

    const first = dmEnquiry({ intent: "free_demo", source: "contact-live-class", liveClassSessionId: session.o_session, courseSlug: undefined, courseLabel: undefined });
    const second = dmEnquiry({ intent: "free_demo", source: "contact-live-class", liveClassSessionId: session.o_session, courseSlug: undefined, courseLabel: undefined });
    assert.equal((await postDm(first).then((r) => r.json())).ok, true);
    const secondReply = await postDm(second);
    // Either the site already knows the session is full (409, nothing saved) or the CRM keeps the booking and flags it.
    if (secondReply.status === 409) {
      assert.equal(await outbox(dmDb, second.submissionId), undefined);
    } else {
      const [state] = (await crmDb.query(
        `select k.state, l.needs_review from live_class_bookings k join submissions s on s.lead_id = k.lead_id join leads l on l.id = k.lead_id where s.source_submission_id = $1`,
        [second.submissionId],
      )).rows;
      assert.deepEqual([state.state, state.needs_review], ["over_capacity", true]);
    }
    const [ok] = (await crmDb.query(`select k.state from live_class_bookings k join submissions s on s.lead_id = k.lead_id where s.source_submission_id = $1`, [first.submissionId])).rows;
    assert.equal(ok.state, "booked");
  });

  test("schedule endpoint carries no personal data", async () => {
    const text = await fetch(`${CRM}/api/public/v1/schedule/dm`).then((r) => r.text());
    assert.ok(!text.includes("@") && !text.includes(RUN + " DM Visitor"), "no emails or names");
    assert.equal((await fetch(`${CRM}/api/public/v1/schedule/xx`)).status, 404);
  });
});
