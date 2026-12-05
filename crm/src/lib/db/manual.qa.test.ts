import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * Enquiries entered by staff (calls, walk-ins): crm_manual_enquiry. Same matching as the websites; team and permission
 * checked in the database; the person who entered it is recorded.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

const RUN = `MN${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `+9196${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);

describe("enquiries entered by staff", { skip: !enabled }, () => {
  type Intake = typeof import("@/lib/db/intake");
  type Client = typeof import("@/lib/db/client");
  type Data = typeof import("@/lib/crm/data");
  let intake: Intake;
  let c: Client;
  let data: Data;
  const P = { saCounsellor: "", dmCounsellor: "", saManager: "", gone: "" };
  const sql = <T extends Record<string, unknown>>(text: string, params: unknown[] = []) => c.query<T>(text, params);

  async function person(role: string, team: string, active = true) {
    const id = randomUUID();
    await sql(`insert into profiles (id, name, email, crm_role, is_active) values ($1::uuid, $2, $3, $4, $5)`, [id, `${role} ${team} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@manual-qa.example.com`, role, active]);
    await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
    return id;
  }
  const enquiry = (team: "dm" | "sa", overrides: Record<string, unknown> = {}) => ({
    site: team,
    submission_id: randomUUID(),
    intent: "walk_in",
    channel: "walk_in",
    contact: { name: `${RUN} Parent`, phone: phone(), email: null },
    ...overrides,
  });

  before(async () => {
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    data = await import("@/lib/crm/data");
    P.saCounsellor = await person("sales_associate", "sa");
    P.dmCounsellor = await person("sales_associate", "dm");
    P.saManager = await person("sales_manager", "sa");
    P.gone = await person("sales_associate", "sa", false);
  });

  test("a walk-in parent enquiring for two children: one contact, two students, two cases, entered by the counsellor", async () => {
    const contact = { name: `${RUN} Walk-in Parent`, phone: phone(), email: `walkin.${RUN.toLowerCase()}@example.test` };
    const first = await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { contact, student: { name: `${RUN} Child One`, relationship: "parent" }, program: { kind: "destination", slug: "study-in-canada", label: "Canada" }, intake: "Sep 2027" }));
    const second = await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { contact, student: { name: `${RUN} Child Two`, relationship: "parent" }, program: { kind: "destination", slug: "study-in-canada", label: "Canada" }, intake: "Sep 2027" }));
    assert.deepEqual([first.outcome, second.outcome], ["new_case", "new_case"]);
    assert.notEqual(first.leadId, second.leadId);
    const rows = await sql<{ team_id: string; source: string; contacts: number; relationship: string; channel: string; entered_by: string; actor: string }>(
      `select l.team_id, l.source, (select count(distinct contact_id)::int from leads where id = any ($1::uuid[])) as contacts, sc.relationship,
         s.channel, s.entered_by::text, (select actor_user_id::text from lead_activities a where a.lead_id = l.id and a.activity_type = 'lead_submitted') as actor
       from leads l join submissions s on s.lead_id = l.id join student_contacts sc on sc.student_id = l.student_id where l.id = any ($1::uuid[])`,
      [[first.leadId, second.leadId]]);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.deepEqual(row, { team_id: "sa", source: "Walk-in", contacts: 1, relationship: "parent", channel: "walk_in", entered_by: P.saCounsellor, actor: P.saCounsellor });
  });

  test("saving the same entry twice (a double press, or again after a network error) creates nothing new", async () => {
    const payload = enquiry("sa", { intent: "phone_call", channel: "phone_call" });
    const first = await intake.manualEnquiryRecord(P.saCounsellor, payload);
    const again = await intake.manualEnquiryRecord(P.saCounsellor, payload);
    assert.deepEqual([first.outcome, again.outcome, again.leadId], ["new_case", "duplicate", first.leadId]);
  });

  test("the existing matching applies: a known phone with another person's name and email is labelled Likely Duplicate, not merged", async () => {
    const shared = phone();
    await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { contact: { name: `${RUN} Mother`, phone: shared, email: `mother.${RUN.toLowerCase()}@example.test` } }));
    const other = await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { intent: "phone_call", channel: "phone_call", contact: { name: `${RUN} Daughter`, phone: shared, email: `daughter.${RUN.toLowerCase()}@example.test` } }));
    assert.equal(other.outcome, "conflict");
    const [lead] = await sql<{ likely_duplicate: boolean }>(`select likely_duplicate from leads where id = $1::uuid`, [other.leadId]);
    assert.equal(lead.likely_duplicate, true);
  });

  test("a later website enquiry about the same student, programme and intake joins the case entered by hand", async () => {
    const contact = { name: `${RUN} Caller`, phone: phone(), email: null };
    const manual = await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { intent: "phone_call", channel: "phone_call", contact, program: { kind: "destination", slug: "study-in-ireland", label: "Ireland" }, intake: "Jan 2028" }));
    const web = await intake.ingestSubmission({ site: "sa", submissionId: randomUUID(), formId: "booking-dialog", intent: "counselling", contact: { name: contact.name, phone: contact.phone }, program: { kind: "destination", slug: "study-in-ireland", label: "Ireland" }, intake: "Jan 2028" });
    assert.deepEqual([web.outcome, web.leadId], ["existing_case", manual.leadId]);
  });

  test("team and permission are checked in the database", async () => {
    // A Digital Marketing counsellor cannot add a Study Abroad enquiry, and an inactive person cannot add any.
    assert.equal((await intake.manualEnquiryRecord(P.dmCounsellor, enquiry("sa"))).outcome, "forbidden");
    assert.equal((await intake.manualEnquiryRecord(P.gone, enquiry("sa"))).outcome, "forbidden");
    // Staff cannot pose as a website.
    await assert.rejects(() => intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa", { channel: "website", intent: "counselling" })), /CRM_INTAKE: channel/);
    // The case a Study Abroad counsellor entered is invisible to Digital Marketing and visible to the Study Abroad manager.
    const saCase = await intake.manualEnquiryRecord(P.saCounsellor, enquiry("sa"));
    assert.equal((await data.getLead(saCase.leadId as string, P.dmCounsellor)).access, "none");
    assert.notEqual((await data.getLead(saCase.leadId as string, P.saManager)).access, "none");
  });
});
