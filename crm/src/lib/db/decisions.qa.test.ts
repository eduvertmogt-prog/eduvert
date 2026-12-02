import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";
import type { SubmissionInput } from "@/lib/db/intake";

/**
 * The December 2026 decisions (eduvert-crm-decisions.md), against a real database: case limits per team, the combined
 * workspace, Managers administering Counsellors, deactivation with a hand-over, editable stages, closing reasons and
 * follow-ups, No answer, Study Abroad cases, intake months, Likely Duplicate, Incomplete, search, the caller lookup and
 * invitations. Throwaway database only (CRM_ROLES_TEST_DATABASE_URL).
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

const RUN = `DQ${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `+9193${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);
const mail = (label: string) => `${label.toLowerCase().replace(/\s/g, ".")}.${RUN.toLowerCase()}.${(n += 1)}@example.test`;

describe("December 2026 decisions", { skip: !enabled }, () => {
  type Client = typeof import("@/lib/db/client");
  let c: Client;
  let intake: typeof import("@/lib/db/intake");
  let w: typeof import("@/lib/db/writes");
  let own: typeof import("@/lib/db/ownership");
  let admin: typeof import("@/lib/db/admin");
  let data: typeof import("@/lib/crm/data");
  let catalogue: typeof import("@/lib/db/catalogue");
  let onboarding: typeof import("@/lib/db/onboarding");
  const sql = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) => c.query<T>(text, params);
  const P = { founder: "", dmManager: "", saManager: "", both: "", dmOnly: "", saOnly: "" };

  async function person(role: "founder" | "sales_manager" | "sales_associate", teams: string[], label = role) {
    const id = randomUUID();
    await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4)`, [id, `${label} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@decisions-qa.example.com`, role]);
    for (const team of teams) await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
    return id;
  }
  const submission = (overrides: Partial<SubmissionInput> & { contact: SubmissionInput["contact"] }): SubmissionInput => ({
    site: "dm", submissionId: randomUUID(), formId: "demo-dialog", intent: "free_demo", ...overrides,
  });
  async function newCase(site: "dm" | "sa" = "dm", owner: string | null = null) {
    const result = await intake.ingestSubmission(submission({ site, contact: { name: `${RUN} Case ${(n += 1)}`, phone: phone(), email: mail("case") } }));
    if (owner) await sql(`update leads set assigned_to = $2::uuid where id = $1::uuid`, [result.leadId, owner]);
    return result.leadId;
  }
  const version = async (id: string) => (await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [id]))[0].v;
  const lead = async (id: string) =>
    (await sql<{ status: string; stage_key: string; assigned_to: string | null; likely_duplicate: boolean; incomplete: boolean; intake_month: string | null; programmes: { slug: string }[]; program_label: string | null; full_name: string | null }>(
      `select status::text, stage_key, assigned_to::text, likely_duplicate, incomplete, intake_month::text, programmes, program_label, full_name from leads where id = $1::uuid`, [id]))[0];

  before(async () => {
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    w = await import("@/lib/db/writes");
    own = await import("@/lib/db/ownership");
    admin = await import("@/lib/db/admin");
    data = await import("@/lib/crm/data");
    catalogue = await import("@/lib/db/catalogue");
    onboarding = await import("@/lib/db/onboarding");
    P.founder = await person("founder", ["dm", "sa"]);
    P.dmManager = await person("sales_manager", ["dm"]);
    P.saManager = await person("sales_manager", ["sa"]);
    P.both = await person("sales_associate", ["dm", "sa"], "Both teams");
    P.dmOnly = await person("sales_associate", ["dm"], "DM only");
    P.saOnly = await person("sales_associate", ["sa"], "SA only");
  });

  /* People and access --------------------------------------------------------------------------------------- */

  test("case limits count each team separately; a Counsellor in both teams has a limit in each (Q01)", async () => {
    await admin.setCaseLimits(P.founder, "dm", [P.both], "custom", 1);
    await admin.setCaseLimits(P.founder, "sa", [P.both], "custom", 1);
    const dm1 = await newCase("dm");
    const dm2 = await newCase("dm");
    const sa1 = await newCase("sa");
    assert.equal((await own.claimLeadRecord(dm1, P.both)).outcome, "claimed");
    assert.equal((await own.claimLeadRecord(dm2, P.both)).outcome, "capacity", "the Digital Marketing limit is reached");
    assert.equal((await own.claimLeadRecord(sa1, P.both)).outcome, "claimed", "Study Abroad counts on its own");
    assert.equal((await admin.setCaseLimits(P.founder, "dm", [P.both], "unlimited", null)).outcome, "saved");
    assert.equal((await own.claimLeadRecord(dm2, P.both)).outcome, "claimed", "no limit");
    await admin.setCaseLimits(P.founder, "dm", [P.both], "default", null);
    await admin.setCaseLimits(P.founder, "sa", [P.both], "default", null);
  });

  test("Founders set the CRM default and anyone's limit; Managers only their own team's Counsellors, one or all at once (Q01, D08)", async () => {
    assert.equal(await admin.setCapacity(P.dmManager, 30), "forbidden", "the CRM-wide default is for Founders");
    assert.equal(await admin.setCapacity(P.founder, -1), "invalid");
    const original = await onboarding.associateCapacity();
    assert.equal(await admin.setCapacity(P.founder, null), "saved", "no default limit");
    assert.equal(await onboarding.associateCapacity(), null);
    await admin.setCapacity(P.founder, original ?? 20);
    assert.equal((await admin.setCaseLimits(P.dmManager, "dm", [P.dmOnly], "custom", 0)).outcome, "saved", "0 is allowed");
    assert.equal((await admin.setCaseLimits(P.dmManager, "sa", [P.saOnly], "custom", 5)).outcome, "forbidden", "another team");
    assert.equal((await admin.setCaseLimits(P.dmManager, "dm", [P.saManager], "custom", 5)).outcome, "forbidden", "not a Counsellor of this team");
    const all = await admin.setCaseLimits(P.dmManager, "dm", null, "custom", 25);
    assert.equal(all.outcome, "saved");
    assert.ok(all.changed >= 1);
    const history = await sql<{ actor: string; team: string }>(`select actor_id::text as actor, team_id as team from crm_permission_changes where change_kind = 'case_limit' and target_user_id = $1::uuid order by created_at desc limit 1`, [P.dmOnly]);
    assert.deepEqual(history[0], { actor: P.dmManager, team: "dm" }, "recorded under the Manager who did it");
    await admin.setCaseLimits(P.dmManager, "dm", [P.dmOnly], "default", null);
  });

  test("Managers administer Counsellors in their own teams, never Managers or Founders, and never roles (Q04)", async () => {
    const counsellor = await person("sales_associate", ["dm"], "Managed");
    assert.equal(await admin.setMemberName(P.dmManager, counsellor, "Renamed Counsellor"), "saved");
    assert.equal(await admin.setMemberName(P.dmManager, P.saManager, "Nope"), "forbidden");
    assert.equal(await admin.setMemberName(P.dmManager, P.saOnly, "Nope"), "forbidden", "a Counsellor of another team");
    assert.equal(await admin.setMemberRole(P.dmManager, counsellor, "sales_manager"), "forbidden");
    assert.equal(await admin.setMemberTeams(P.dmManager, counsellor, ["sa"]), "forbidden", "only into the Manager's own teams");
    assert.equal(await admin.setMemberTeams(P.dmManager, counsellor, []), "teams", "at least one team (Q06)");
    assert.equal(await admin.setMemberTeams(P.founder, P.dmManager, []), "teams");
    const invitation = await admin.createInvitation({ actorId: P.dmManager, email: mail("invite"), name: "New Counsellor", role: "sales_associate", teams: ["dm"] });
    assert.equal(invitation.outcome, "invited");
    assert.equal((await admin.createInvitation({ actorId: P.founder, email: mail("noteam"), name: "No Team", role: "founder", teams: [] })).outcome, "teams", "Founders too (Q06)");
  });

  test("deactivating someone needs a destination for each team's open cases; the cases and follow-ups move (Q05)", async () => {
    const leaver = await person("sales_associate", ["dm"], "Leaver");
    const taker = await person("sales_associate", ["dm"], "Taker");
    const a = await newCase("dm", leaver);
    const b = await newCase("dm", leaver);
    await sql(`insert into follow_ups (lead_id, assigned_to, due_at, note) values ($1::uuid, $2::uuid, now() + interval '1 day', 'next step')`, [a, leaver]);
    assert.equal(await admin.setMemberActive(P.saManager, leaver, false, { dm: taker }), "forbidden", "a Manager of another team");
    assert.equal(await admin.setMemberActive(P.dmManager, leaver, false), "moves");
    assert.equal(await admin.setMemberActive(P.dmManager, leaver, false, { dm: P.founder }), "scope", "a Manager cannot hand cases to a Founder");
    assert.equal(await admin.setMemberActive(P.dmManager, leaver, false, { dm: taker }), "saved");
    assert.deepEqual([(await lead(a)).assigned_to, (await lead(b)).assigned_to], [taker, taker]);
    const fu = await sql<{ a: string }>(`select assigned_to::text as a from follow_ups where lead_id = $1::uuid and status = 'pending'`, [a]);
    assert.deepEqual(fu.map((row) => row.a), [taker]);
    const event = await sql<{ reason: string }>(`select reason_code as reason from lead_ownership_events where lead_id = $1::uuid order by created_at desc limit 1`, [a]);
    assert.equal(event[0].reason, "team_change");
    assert.equal(await admin.setMemberActive(P.dmManager, P.saManager, false), "forbidden", "Managers never deactivate Managers");
  });

  test("someone in both teams can use the combined workspace; it lists both teams' cases (Q01)", async () => {
    assert.equal(await onboarding.setWorkspaceRecord(P.dmOnly, "all"), "forbidden", "one team: no combined workspace");
    assert.equal(await onboarding.setWorkspaceRecord(P.founder, "all"), "saved");
    const viewer = await data.loadViewer(P.founder);
    assert.equal(viewer?.workspace, "all");
    assert.ok(viewer?.workspaces.includes("all"));
    const dm = await newCase("dm");
    const sa = await newCase("sa");
    const rows = (await data.listLeads(data.normaliseLeadFilters({ q: RUN }), P.founder, data.CURRENT_WORKSPACE)).rows.map((row) => row.id);
    assert.ok(rows.includes(dm) && rows.includes(sa));
    await onboarding.setWorkspaceRecord(P.founder, "dm");
  });

  test("a Founder's case: a Manager may not work on it; the first Founder's invitation is in Change history (Q04, F19)", async () => {
    const founderCase = await newCase("dm", P.founder);
    await assert.rejects(() => w.addNoteRecord(founderCase, "manager note", { id: P.dmManager }), /can change this|not found/i);
    // The first-Founder invitation works only while no Founder is active: tried inside a transaction that is rolled back.
    const { default: pg } = await import("pg");
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query("begin");
      await client.query("set local session_replication_role = replica");
      await client.query(`update profiles set is_active = false where crm_role = 'founder'`);
      await client.query("set local session_replication_role = origin");
      const outcome = (await client.query(`select crm_first_founder_invitation($1, 'Setup Founder', $2, 3) as o`, [mail("first"), "b".repeat(64)])).rows[0].o;
      assert.equal(outcome, "invited");
      const row = (await client.query(`select c.actor_id, c.target_role::text as role, i.team_ids from crm_permission_changes c join crm_invitations i on i.id = c.target_invitation_id
        where c.change_kind = 'invite_created' and i.token_hash = $1`, ["b".repeat(64)])).rows[0];
      assert.deepEqual([row.actor_id, row.role, row.team_ids], [null, "founder", ["dm", "sa"]], "recorded, with every team");
    } finally {
      await client.query("rollback").catch(() => undefined);
      await client.end();
    }
  });

  test("an undelivered invitation stays pending, marked; a resend makes only the newest link work (F10)", async () => {
    const email = mail("resend");
    const first = await admin.createInvitation({ actorId: P.founder, email, name: "Resend Person", role: "sales_associate", teams: ["dm"] });
    await admin.markInvitationEmailFailed(P.founder, first.invitationId as string);
    const marked = await sql<{ f: boolean; open: boolean }>(`select email_failed_at is not null as f, revoked_at is null as open from crm_invitations where id = $1::uuid`, [first.invitationId]);
    assert.deepEqual(marked[0], { f: true, open: true });
    const second = await admin.createInvitation({ actorId: P.founder, email, name: "Resend Person", role: "sales_associate", teams: ["dm"] });
    assert.equal((await admin.invitationPreview(first.token as string)).state, "revoked");
    assert.equal((await admin.invitationPreview(second.token as string)).state, "open");
  });

  /* Stages, closing and follow-ups -------------------------------------------------------------------------- */

  test("Founders add, rename, retire, restore and move stages per workspace; system stages stay (Q10)", async () => {
    const label = `Demo attended ${RUN}`.slice(0, 40);
    assert.equal(await catalogue.addStageRecord(P.dmManager, "dm", label, "interested"), "forbidden");
    assert.equal(await catalogue.addStageRecord(P.founder, "dm", label, "interested"), "saved");
    const stages = (await catalogue.teamStages()).dm;
    const added = stages.find((stage) => stage.label === label);
    assert.ok(added);
    assert.ok(!(await catalogue.teamStages()).sa.some((stage) => stage.label === label), "only in that workspace");
    assert.equal(await catalogue.addStageRecord(P.founder, "dm", label.toUpperCase(), "interested"), "duplicate");
    assert.equal(await catalogue.renameStageRecord(P.founder, "dm", "new", "Not Contacted"), "unchanged");
    assert.equal(await catalogue.setStageActiveRecord(P.founder, "dm", "new", false), "system");
    assert.equal(await catalogue.setStageActiveRecord(P.founder, "dm", "contact_attempted", false), "system");
    assert.equal(await catalogue.moveStageRecord(P.founder, "dm", added.key, "up"), "saved");
    assert.equal(await catalogue.setStageActiveRecord(P.founder, "dm", added.key, false), "saved");
    assert.equal(await catalogue.setStageActiveRecord(P.founder, "dm", added.key, true), "saved");
    assert.equal(await catalogue.setStageActiveRecord(P.founder, "dm", added.key, false), "saved");
    const logged = await sql<{ n: number }>(`select count(*)::int as n from crm_permission_changes where change_kind = 'stage' and actor_id = $1::uuid`, [P.founder]);
    assert.ok(logged[0].n >= 5);
  });

  test("a new enquiry starts at Not Contacted; No answer moves it to Contact Attempted, never Contacted (Q12, Q16)", async () => {
    const id = await newCase("dm", P.dmOnly);
    assert.deepEqual([(await lead(id)).stage_key, (await lead(id)).status], ["new", "new"]);
    await w.logContactRecord({ leadId: id, actor: { id: P.dmOnly }, kind: "no_answer", note: "", dueAt: new Date(Date.now() + 86400_000).toISOString(), followUpNote: "" });
    const after = await lead(id);
    assert.deepEqual([after.stage_key, after.status], ["contact_attempted", "new"]);
    const reached = await sql<{ r: string | null }>(`select reached_at::text as r from leads where id = $1::uuid`, [id]);
    assert.equal(reached[0].r, null, "not marked contacted");
    await w.logContactRecord({ leadId: id, actor: { id: P.dmOnly }, kind: "spoke_to_prospect", note: "", dueAt: null, followUpNote: "", status: "contacting", stageKey: "contacted", expectedVersion: await version(id) });
    assert.equal((await lead(id)).stage_key, "contacted");
  });

  test("closing needs a reason from the team's own list; a blank or another team's reason is refused (Q14)", async () => {
    const id = await newCase("dm", P.dmOnly);
    const close = async (reason: string) => w.changeStatusRecord({ leadId: id, actor: { id: P.dmOnly }, status: "lost", note: "", closedAt: null, lostReason: reason, expectedVersion: await version(id), stageKey: "not_enrolled" });
    await assert.rejects(() => close(""), /Choose why the case closed/);
    await assert.rejects(() => close("Visa refused"), /Choose why the case closed/, "a Study Abroad reason on a Digital Marketing case");
    await assert.rejects(() => close("Other: x"), /Choose why/, "Other needs a few words");
    await close("Other: moved to another city");
    assert.equal((await lead(id)).status, "lost");
    const reasons = await catalogue.closeReasons();
    assert.ok(reasons.sa.includes("Visa refused") && !reasons.dm.includes("Visa refused"));
  });

  test("closing cancels overdue follow-ups; later ones lapse while closed and are cancelled, never revived (Q15)", async () => {
    const id = await newCase("dm", P.dmOnly);
    const overdue = (await sql<{ id: string }>(`insert into follow_ups (lead_id, assigned_to, due_at, note) values ($1::uuid, $2::uuid, now() - interval '1 hour', 'late') returning id::text`, [id, P.dmOnly]))[0].id;
    const later = (await sql<{ id: string }>(`insert into follow_ups (lead_id, assigned_to, due_at, note) values ($1::uuid, $2::uuid, now() + interval '2 days', 'later') returning id::text`, [id, P.dmOnly]))[0].id;
    await w.changeStatusRecord({ leadId: id, actor: { id: P.dmOnly }, status: "lost", note: "", closedAt: null, lostReason: "Not interested", expectedVersion: await version(id), stageKey: "not_enrolled" });
    const status = async (fu: string) => (await sql<{ s: string; r: string | null }>(`select status::text as s, cancel_reason as r from follow_ups where id = $1::uuid`, [fu]))[0];
    assert.deepEqual(await status(overdue), { s: "cancelled", r: "overdue_at_close" });
    assert.deepEqual(await status(later), { s: "pending", r: null }, "a future one waits while the case is closed");
    // Its time passes while the case is closed.
    await sql(`update follow_ups set due_at = now() - interval '5 minutes' where id = $1::uuid`, [later]);
    const detail = await data.getLead(id, P.dmOnly);
    assert.equal(detail.followUps.find((fu) => fu.id === later)?.status, "cancelled", "it already counts as cancelled");
    await w.changeStatusRecord({ leadId: id, actor: { id: P.dmOnly }, status: "contacting", note: "", closedAt: null, lostReason: "", expectedVersion: await version(id), stageKey: "contacted" });
    assert.deepEqual(await status(later), { s: "cancelled", r: "lapsed_while_closed" });
    const board = await data.followUpBoard("mine", P.dmOnly, "dm");
    assert.ok(![...board.overdue, ...board.today].some((fu) => fu.id === later || fu.id === overdue), "reopening shows neither as overdue");
    const cancelledLines = await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid and activity_type = 'follow_up_cancelled'`, [id]);
    assert.equal(cancelledLines[0].n, 2);
  });

  test("a follow-up goes to the case's owner even when a Founder creates it; a time in the past is refused (D23, D24)", async () => {
    const id = await newCase("dm", P.dmOnly);
    const created = await w.scheduleFollowUpRecord({ leadId: id, actor: { id: P.founder }, assigneeId: null, dueAt: new Date(Date.now() + 86400_000).toISOString(), note: "" });
    const row = await sql<{ a: string }>(`select assigned_to::text as a from follow_ups where id = $1::uuid`, [created.followUpId]);
    assert.equal(row[0].a, P.dmOnly);
    const sunday = new Date(Date.now() + 7 * 86400_000);
    sunday.setUTCDate(sunday.getUTCDate() + ((7 - sunday.getUTCDay()) % 7));
    await w.scheduleFollowUpRecord({ leadId: id, actor: { id: P.dmOnly }, assigneeId: null, dueAt: sunday.toISOString(), note: "a Sunday is fine" });
    await assert.rejects(() => w.scheduleFollowUpRecord({ leadId: id, actor: { id: P.dmOnly }, assigneeId: null, dueAt: new Date(Date.now() - 3600_000).toISOString(), note: "" }), /not in the past/);
  });

  test("Insights count only current qualifications and can be limited to a period (Q12, D37)", async () => {
    const reviewer = await person("founder", ["dm", "sa"], "Reviewer");
    const id = await newCase("dm", reviewer);
    const q = await w.qualifyLeadRecord({ leadId: id, actor: { id: reviewer }, note: "", expectedVersion: await version(id) });
    assert.equal((await data.pipelineReport("mine", reviewer, "dm")).qualified, 1);
    await w.clearQualificationRecord({ leadId: id, actor: { id: reviewer }, note: "", expectedVersion: q.version as string });
    assert.equal((await data.pipelineReport("mine", reviewer, "dm")).qualified, 0, "a cleared qualification no longer counts");
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await data.pipelineReport("mine", reviewer, "dm", { from: today, to: today })).completed, 1);
    assert.equal((await data.pipelineReport("mine", reviewer, "dm", { from: "2020-01-01", to: "2020-01-31" })).completed, 0);
  });

  /* Enquiries ------------------------------------------------------------------------------------------------ */

  test("Study Abroad: one case per student and intake, listing every destination; the website never sets the intake (Q22, D39)", async () => {
    const contact = { name: `${RUN} Multi Country`, phone: phone(), email: mail("multi") };
    const uk = await intake.ingestSubmission(submission({ site: "sa", formId: "booking-dialog", intent: "counselling", contact, program: { kind: "destination", slug: "study-in-united-kingdom", label: "UK" }, intake: "Sep 2027" }));
    const canada = await intake.ingestSubmission(submission({ site: "sa", formId: "booking-dialog", intent: "counselling", contact, program: { kind: "destination", slug: "study-in-canada", label: "Canada" } }));
    assert.equal(canada.leadId, uk.leadId);
    const row = await lead(uk.leadId);
    assert.deepEqual(row.programmes.map((p) => p.slug), ["study-in-united-kingdom", "study-in-canada"]);
    assert.equal(row.program_label, "United Kingdom, Canada");
    assert.equal(row.intake_month, null, "the website's intake stays on the submission only");
  });

  test("intake is a month: equivalent spellings are the same intake; staff set it, and possible duplicates are labelled (Q22, D49)", async () => {
    const contact = { name: `${RUN} Months`, phone: phone(), email: mail("months") };
    const course = { kind: "course" as const, slug: "sem-course", label: "SEM" };
    const a = await intake.ingestSubmission(submission({ contact, program: course, intake: "Sep 2027" }));
    const b = await intake.ingestSubmission(submission({ contact, program: course, intake: "September 2027" }));
    assert.equal(b.leadId, a.leadId);
    assert.equal((await lead(a.leadId)).intake_month, "2027-09-01");
    const other = await newCase("sa", P.saOnly);
    const set = await w.setIntakeRecord({ leadId: other, actor: { id: P.saOnly }, month: "2028-01-01", expectedVersion: await version(other) });
    assert.equal(set.outcome, "saved");
    assert.equal((await lead(other)).intake_month, "2028-01-01");
    assert.equal((await w.setIntakeRecord({ leadId: other, actor: { id: P.dmOnly }, month: null, expectedVersion: await version(other) })).outcome, "not_found");
  });

  test("a different name on a known phone keeps its own contact and details, labelled Likely Duplicate (Q23)", async () => {
    const shared = phone();
    const first = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Asha`, phone: shared, email: mail("asha") } }));
    const second = await intake.ingestSubmission(submission({ contact: { name: `${RUN} Ravi`, phone: shared } }));
    assert.notEqual(second.contactId, first.contactId);
    assert.equal((await lead(second.leadId)).likely_duplicate, true);
    const asha = await sql<{ full_name: string }>(`select full_name from contacts where id = $1::uuid`, [first.contactId]);
    assert.equal(asha[0].full_name, `${RUN} Asha`, "nothing overwritten");
  });

  test("a phone-only enquiry is Incomplete; only its owner completes it, with the name and email (F18)", async () => {
    const result = await intake.ingestSubmission(submission({ contact: { name: null, phone: phone() } }));
    assert.equal((await lead(result.leadId)).incomplete, true);
    assert.equal((await lead(result.leadId)).full_name, null);
    const complete = (actor: string, name: string, email: string) => w.completeDetailsRecord({ leadId: result.leadId, actor: { id: actor }, name, email, studentName: "", expectedVersion: "" });
    assert.equal((await w.completeDetailsRecord({ leadId: result.leadId, actor: { id: P.dmOnly }, name: "Kiran", email: mail("kiran"), studentName: "", expectedVersion: await version(result.leadId) })).outcome, "not_owner");
    await own.claimLeadRecord(result.leadId, P.dmOnly);
    assert.equal((await w.completeDetailsRecord({ leadId: result.leadId, actor: { id: P.dmManager }, name: "Kiran", email: mail("kiran"), studentName: "", expectedVersion: await version(result.leadId) })).outcome, "not_owner", "only the owner, not a Manager");
    assert.equal((await w.completeDetailsRecord({ leadId: result.leadId, actor: { id: P.dmOnly }, name: "Kiran", email: "", studentName: "", expectedVersion: await version(result.leadId) })).outcome, "email");
    const done = await w.completeDetailsRecord({ leadId: result.leadId, actor: { id: P.dmOnly }, name: `${RUN} Kiran`, email: mail("kiran"), studentName: "", expectedVersion: await version(result.leadId) });
    assert.equal(done.outcome, "completed");
    const row = await lead(result.leadId);
    assert.deepEqual([row.incomplete, row.full_name], [false, `${RUN} Kiran`]);
    const logged = await sql<{ a: string }>(`select actor_user_id::text as a from lead_activities where lead_id = $1::uuid and activity_type = 'details_completed'`, [result.leadId]);
    assert.equal(logged[0].a, P.dmOnly);
    void complete;
  });

  test("search finds a number typed with a leading 0, and a parent's number (D29); the caller lookup opens for a summary viewer (D30)", async () => {
    const studentPhone = phone();
    const parentPhone = phone();
    const child = await intake.ingestSubmission(submission({ site: "sa", contact: { name: `${RUN} Search Child`, phone: studentPhone, email: mail("child") } }));
    await sql(`insert into contacts (id, full_name, phone) values (gen_random_uuid(), $1, $2)`, [`${RUN} Search Parent`, parentPhone]);
    await sql(`insert into student_contacts (student_id, contact_id, relationship) select $1::uuid, id, 'parent' from contacts where phone = $2`, [child.studentId, parentPhone]);
    const find = async (q: string) => (await data.listLeads(data.normaliseLeadFilters({ q }), P.founder, "sa")).rows.map((row) => row.id);
    assert.ok((await find(`0${studentPhone.slice(3)}`)).includes(child.leadId), "leading 0");
    assert.ok((await find(`+91 ${studentPhone.slice(3, 8)} ${studentPhone.slice(8)}`)).includes(child.leadId), "+91 with spaces");
    assert.ok((await find(parentPhone.slice(3))).includes(child.leadId), "a parent's number");
    await own.claimLeadRecord(child.leadId, P.saOnly);
    const lookup = await own.phoneLookup(P.saManager, parentPhone);
    assert.deepEqual([lookup.outcome, lookup.leadId], ["visible", child.leadId], "the Manager opens it at the level they may see");
  });
});
