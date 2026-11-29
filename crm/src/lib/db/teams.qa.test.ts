import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * EduVert team separation (migration 0012). Runs against a throwaway database only: a local database, or the QA branch.
 * Without CRM_ROLES_TEST_DATABASE_URL the suite is skipped.
 *
 * People: a Founder (every team), a Digital Marketing manager and counsellor, a Study Abroad manager and counsellor, and a
 * manager holding "All teams". Both managers are given every team-level permission, so a refusal can only come from the
 * team rule. Every check goes through the same functions the CRM's pages, actions and export use.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

type Data = typeof import("@/lib/crm/data");
type Writes = typeof import("@/lib/db/writes");
type Ownership = typeof import("@/lib/db/ownership");
type Admin = typeof import("@/lib/db/admin");
type Client = typeof import("@/lib/db/client");

let data: Data;
let w: Writes;
let own: Ownership;
let admin: Admin;
let c: Client;

const RUN = `TM${Date.now().toString(36).toUpperCase()}`;
const P = {
  founder: randomUUID(),
  dmManager: randomUUID(),
  dmCounsellor: randomUUID(),
  saManager: randomUUID(),
  saCounsellor: randomUUID(),
  allTeamsManager: randomUUID(),
};
const FULL_MANAGER = ["team.view_summary", "team.view_full", "team.edit", "team.assign", "team.exceed_capacity", "reports.team", "insights.team", "leads.export"];

const sql = <T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) => c.query<T>(text, params);
const json = (value: unknown) => JSON.stringify(value);

let seq = 0;
const phone = () => `+9196${String(Date.now() % 100000).padStart(5, "0")}${String((seq += 1)).padStart(3, "0")}`.slice(0, 13);

async function person(id: string, label: string, role: string, teams: string[], grants: string[] = []) {
  await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4::crm_role)`, [id, `${label} ${RUN}`, `${id}@teams-qa.example.com`, role]);
  for (const team of teams) await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
  for (const key of grants) await sql(`insert into crm_user_permissions (user_id, key, granted, updated_by) values ($1::uuid, $2, true, $3::uuid)`, [id, key, P.founder]);
}

async function lead(team: string, label: string, owner: string | null, number = phone()) {
  const rows = await sql<{ id: string }>(
    `insert into leads (team_id, submission_id, reference, full_name, whatsapp_number,
       form_status, completed_at, status, assigned_to, revenue_received, revenue_currency, paid_at, transaction_reference)
     values ($1, gen_random_uuid(), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)), $2, $3,
       'complete', now(), $4::lead_status, $5::uuid, $6, 'INR', case when $6::numeric is null then null else now() end,
       case when $6::numeric is null then null else 'UTR-' || $2 end)
     returning id::text`,
    [team, `${RUN} ${label}`, number, owner ? "contacting" : "new", owner, team === "sa" ? 77777 : null],
  );
  if (team === "sa") {
    await sql(`insert into case_payments (id, lead_id, kind, amount_paise, paid_on, reference, recorded_by) values (gen_random_uuid(), $1::uuid, 'deposit', 7777700, current_date, 'UTR-QA', $2::uuid)`, [rows[0].id, P.founder]);
  }
  return { id: rows[0].id, phone: number };
}

const version = async (id: string) => (await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [id]))[0].v;
const mine = (filters: Record<string, string> = {}) => data.normaliseLeadFilters({ q: RUN, ...filters });

describe("EduVert team separation", { skip: !enabled }, () => {
  let dmOwned: { id: string; phone: string };
  let dmPool: { id: string; phone: string };
  let saOwned: { id: string; phone: string };
  let saPool: { id: string; phone: string };
  const sharedPhone = phone();
  let dmShared: { id: string; phone: string };
  let saShared: { id: string; phone: string };

  before(async () => {
    c = await import("@/lib/db/client");
    data = await import("@/lib/crm/data");
    w = await import("@/lib/db/writes");
    own = await import("@/lib/db/ownership");
    admin = await import("@/lib/db/admin");
    await person(P.founder, "Founder", "founder", []);
    await person(P.dmManager, "DM Manager", "sales_manager", ["dm"], FULL_MANAGER);
    await person(P.dmCounsellor, "DM Counsellor", "sales_associate", ["dm"]);
    await person(P.saManager, "SA Manager", "sales_manager", ["sa"], FULL_MANAGER);
    await person(P.saCounsellor, "SA Counsellor", "sales_associate", ["sa"]);
    await person(P.allTeamsManager, "All Teams Manager", "sales_manager", ["dm"], [...FULL_MANAGER, "teams.all"]);
    dmOwned = await lead("dm", "Dm Owned", P.dmCounsellor);
    dmPool = await lead("dm", "Dm Pool", null);
    saOwned = await lead("sa", "Sa Owned", P.saCounsellor);
    saPool = await lead("sa", "Sa Pool", null);
    // A parent's number used for a Digital Marketing enquiry and a Study Abroad enquiry.
    dmShared = await lead("dm", "Dm Shared Phone", null, sharedPhone);
    saShared = await lead("sa", "Sa Shared Phone", null, sharedPhone);
    for (const [leadId, owner] of [[dmOwned.id, P.dmCounsellor], [saOwned.id, P.saCounsellor]]) {
      await sql(`insert into follow_ups (lead_id, assigned_to, due_at, note) values ($1::uuid, $2::uuid, now() - interval '1 hour', $3)`, [leadId, owner, `${RUN} follow-up`]);
      await sql(`insert into lead_activities (lead_id, actor_user_id, activity_type, note) values ($1::uuid, $2::uuid, 'note_added', $3)`, [leadId, owner, `${RUN} secret note ${leadId}`]);
    }
  });

  const names = (rows: { full_name?: string | null }[]) => rows.map((row) => String(row.full_name ?? "")).filter((name) => name.startsWith(RUN));

  test("lead list: each team sees only its own leads; Founder and All-teams manager see both", async () => {
    const dm = names((await data.listLeads(mine(), P.dmManager)).rows);
    const sa = names((await data.listLeads(mine(), P.saManager)).rows);
    assert.ok(dm.length > 0 && dm.every((name) => name.includes(" Dm ")), `DM manager saw: ${dm}`);
    assert.ok(sa.length > 0 && sa.every((name) => name.includes(" Sa ")), `SA manager saw: ${sa}`);
    const dmCounsellorRows = (await data.listLeads(mine(), P.dmCounsellor)).rows;
    assert.ok(!json(dmCounsellorRows).includes("Sa Pool") && !json(dmCounsellorRows).includes(saShared.id), "DM counsellor saw an SA pool lead");
    for (const viewer of [P.founder, P.allTeamsManager]) {
      const all = names((await data.listLeads(mine(), viewer)).rows);
      assert.ok(all.some((name) => name.includes(" Dm ")) && all.some((name) => name.includes(" Sa ")), `cross-team viewer saw: ${all}`);
    }
  });

  test("lead list: an explicit search for the other team's lead finds nothing", async () => {
    const result = await data.listLeads(data.normaliseLeadFilters({ q: `${RUN} Sa Owned` }), P.dmManager);
    // The term's digits also search phone numbers, so DM cases created by suites running alongside may match; what
    // matters is that nothing from Study Abroad comes back.
    assert.ok(!json(result).includes(saOwned.id) && !json(result).includes(`${RUN} Sa `), json(result));
    const byPhone = await data.listLeads(data.normaliseLeadFilters({ q: saOwned.phone.slice(3) }), P.dmManager);
    assert.ok(!json(byPhone).includes(saOwned.id));
  });

  test("detail: the other team's lead is indistinguishable from a missing lead", async () => {
    const other = await data.getLead(saOwned.id, P.dmManager);
    const missing = await data.getLead(randomUUID(), P.dmManager);
    assert.equal(other.lead, null);
    assert.equal(other.access, "none");
    assert.deepEqual({ ...other, queue: null }, { ...missing, queue: null });
    assert.ok(!json(other).includes("secret note"));
    const own = await data.getLead(saOwned.id, P.saManager);
    assert.equal(own.access, "full");
    assert.equal(own.canEdit, true);
  });

  test("Today, Follow-ups and Insights: only the viewer's teams", async () => {
    for (const [viewer, foreign] of [[P.dmManager, saOwned], [P.saManager, dmOwned]] as const) {
      const today = await data.dashboardData("all", viewer);
      const board = await data.followUpBoard("all", viewer);
      const text = json([today, board]);
      assert.ok(!text.includes(foreign.id) && !text.includes(foreign.phone), "another team's lead leaked into Today or Follow-ups");
    }
    const dmInsights = await data.pipelineReport("all", P.dmManager);
    const saInsights = await data.pipelineReport("all", P.saManager);
    const founderInsights = await data.pipelineReport("all", P.founder);
    for (const report of [dmInsights, saInsights, founderInsights]) assert.equal(report.error, "", "Insights failed to load");
    // Only the SA leads carry payments (₹77,777 each); the DM manager's totals must not include them.
    assert.equal(dmInsights.fees.received % 7777700 === 0 && dmInsights.fees.received > 0, false, `DM insights included SA payments: ${dmInsights.fees.received}`);
    assert.ok(saInsights.fees.received >= 7777700 * 2);
    assert.ok(founderInsights.fees.received >= saInsights.fees.received);
  });

  test("export: only the exporter's teams", async () => {
    const dm = (await data.exportLeads(P.dmManager)).filter((row) => String(row.full_name ?? "").startsWith(RUN));
    assert.ok(dm.length > 0 && dm.every((row) => String(row.full_name).includes(" Dm ")));
    const all = (await data.exportLeads(P.allTeamsManager)).filter((row) => String(row.full_name ?? "").startsWith(RUN));
    assert.ok(all.some((row) => String(row.full_name).includes(" Sa ")));
  });

  test("writes: a full-permission manager of one team cannot change the other team's lead, and nothing changes", async () => {
    const before = await version(saOwned.id);
    const actor = { id: P.dmManager };
    const attempts: [string, () => Promise<unknown>][] = [
      ["status", () => w.changeStatusRecord({ leadId: saOwned.id, actor, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: before })],
      ["quality", () => w.setQualityRecord({ leadId: saOwned.id, quality: "hot", actor, expectedVersion: before })],
      ["note", () => w.addNoteRecord(saOwned.id, "intrusion", actor)],
      ["call", () => w.logContactRecord({ leadId: saOwned.id, actor, kind: "spoke_to_prospect", note: "", dueAt: null, followUpNote: "" })],
      ["follow-up", () => w.scheduleFollowUpRecord({ leadId: saOwned.id, actor, assigneeId: null, dueAt: new Date(Date.now() + 86400000).toISOString(), note: "" })],
      ["qualify", () => w.qualifyLeadRecord({ leadId: saOwned.id, actor, note: "", expectedVersion: before })],
    ];
    for (const [name, attempt] of attempts) {
      await assert.rejects(attempt, (error: Error) => {
        assert.equal(error.message, "Lead not found.", `${name}: ${error.message}`);
        return true;
      });
    }
    assert.equal(await version(saOwned.id), before);
    await w.recordChannel(saOwned.id, actor, "whatsapp");
    const logged = await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid and actor_user_id = $2::uuid`, [saOwned.id, P.dmManager]);
    assert.equal(logged[0].n, 0);
  });

  test("writes: a follow-up on a team lead cannot be given to someone outside that team", async () => {
    await assert.rejects(
      () => w.scheduleFollowUpRecord({ leadId: dmOwned.id, actor: { id: P.dmManager }, assigneeId: P.saCounsellor, dueAt: new Date(Date.now() + 86400000).toISOString(), note: "" }),
    );
  });

  test("writes: the All-teams manager and the Founder can work on both teams", async () => {
    const saved = await w.setQualityRecord({ leadId: saOwned.id, quality: "warm", actor: { id: P.allTeamsManager }, expectedVersion: await version(saOwned.id) });
    assert.ok(saved.version);
    const again = await w.setQualityRecord({ leadId: dmOwned.id, quality: "warm", actor: { id: P.founder }, expectedVersion: await version(dmOwned.id) });
    assert.ok(again.version);
  });

  test("claim: another team's unclaimed enquiry is unavailable", async () => {
    assert.equal((await own.claimLeadRecord(saPool.id, P.dmCounsellor)).outcome, "unavailable");
    assert.equal((await own.claimLeadRecord(saPool.id, P.saCounsellor)).outcome, "claimed");
  });

  test("assign: only within the lead's team", async () => {
    const base = { reason: "workload", note: "", expectedVersion: null as string | null, requestId: null as string | null };
    const crossLead = await own.assignLeadRecord({ ...base, leadId: dmPool.id, actorId: P.saManager, targetId: P.saCounsellor });
    assert.equal(crossLead.outcome, "not_found");
    const crossTarget = await own.assignLeadRecord({ ...base, leadId: dmPool.id, actorId: P.dmManager, targetId: P.saCounsellor });
    assert.equal(crossTarget.outcome, "target_team");
    const allTeams = await own.assignLeadRecord({ ...base, leadId: dmPool.id, actorId: P.allTeamsManager, targetId: P.saCounsellor });
    assert.equal(allTeams.outcome, "target_team", "even an All-teams manager cannot give a lead to someone outside its team");
    const ok = await own.assignLeadRecord({ ...base, leadId: dmPool.id, actorId: P.allTeamsManager, targetId: P.dmCounsellor });
    assert.equal(ok.outcome, "assigned");
  });

  test("phone lookup: a number known only to the other team answers 'none', like an unknown number", async () => {
    const other = await own.phoneLookup(P.dmCounsellor, saOwned.phone);
    const unknown = await own.phoneLookup(P.dmCounsellor, phone());
    assert.equal(other.outcome, "none");
    assert.deepEqual({ ...other }, { ...unknown });
    // A shared parent number finds only the viewer's own team's enquiry.
    const dmView = await own.phoneLookup(P.dmCounsellor, sharedPhone);
    const saView = await own.phoneLookup(P.saCounsellor, sharedPhone);
    assert.equal(dmView.outcome, "pool");
    assert.equal(saView.outcome, "pool");
    assert.ok(!json(dmView).includes(saShared.id) && !json(saView).includes(dmShared.id));
  });

  test("ownership requests: managers see only requests for their teams' leads", async () => {
    const requested = await own.requestOwnershipChange({ leadId: saOwned.id, actorId: P.saCounsellor, kind: "release", reason: "workload", note: "", suggestedOwner: null });
    assert.equal(requested.outcome, "requested");
    const dm = await own.pendingRequestsFor(P.dmManager);
    const sa = await own.pendingRequestsFor(P.saManager);
    assert.ok(!dm.some((request) => request.lead_id === saOwned.id));
    assert.ok(sa.some((request) => request.lead_id === saOwned.id));
    assert.equal(await own.declineOwnershipRequest(requested.requestId as string, P.dmManager, ""), "not_pending");
  });

  test("membership: a person cannot leave a team while owning open leads there", async () => {
    assert.equal(await admin.setMemberTeams(P.founder, P.saCounsellor, ["dm"]), "owns_leads");
    assert.equal(await admin.setMemberTeams(P.dmManager, P.saCounsellor, ["sa", "dm"]), "forbidden");
    assert.equal(await admin.setMemberTeams(P.founder, P.saCounsellor, ["sa", "dm"]), "saved");
    const audit = await sql<{ n: number }>(`select count(*)::int as n from crm_permission_changes where change_kind = 'user_teams' and target_user_id = $1::uuid`, [P.saCounsellor]);
    assert.equal(audit[0].n, 1);
    assert.equal(await admin.setMemberTeams(P.founder, P.saCounsellor, ["sa"]), "saved");
  });

  test("database functions: access level and edit right are 'none'/false across teams", async () => {
    const rows = await sql<{ access: string; can_edit: boolean }>(
      `select crm_access_level(v.id, v.team_full, v.team_summary, v.pool, l.assigned_to, l.status, v.teams, l.team_id) as access,
              crm_can_edit(v.id, l.assigned_to, l.team_id) as can_edit
         from leads l cross join crm_viewer($1::uuid) v where l.id = $2::uuid`,
      [P.dmManager, saOwned.id],
    );
    assert.deepEqual(rows[0], { access: "none", can_edit: false });
    await assert.rejects(() => sql(`select crm_can_edit($1::uuid, null::uuid)`, [P.dmManager]), /does not exist/, "the old two-argument check must be gone");
  });
});
