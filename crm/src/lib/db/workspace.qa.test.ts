import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * The workspace selector is navigation only: narrowing to a workspace can remove cases from view, never add them, and a
 * person can only switch to a team they are in. Lists, Today, Follow-ups, Insights, the badge and the export follow it.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}
const RUN = `WS${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `+9195${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);

describe("workspaces", { skip: !enabled }, () => {
  type Data = typeof import("@/lib/crm/data");
  type Client = typeof import("@/lib/db/client");
  type Intake = typeof import("@/lib/db/intake");
  type Onboarding = typeof import("@/lib/db/onboarding");
  let data: Data;
  let c: Client;
  let intake: Intake;
  let onboarding: Onboarding;
  const P = { founder: "", dmCounsellor: "", saManager: "" };
  const cases = { dm: "", sa: "" };

  async function person(role: string, team: string | null, grants: string[] = []) {
    const id = randomUUID();
    await c.query(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4)`, [id, `${role} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@ws-qa.example.com`, role]);
    if (team) await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
    for (const key of grants) await c.query(`insert into crm_user_permissions (user_id, key, granted, updated_by) values ($1::uuid, $2, true, $1::uuid)`, [id, key]);
    return id;
  }
  const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

  before(async () => {
    data = await import("@/lib/crm/data");
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    onboarding = await import("@/lib/db/onboarding");
    P.founder = await person("founder", null);
    P.dmCounsellor = await person("sales_associate", "dm");
    P.saManager = await person("sales_manager", "sa", ["team.view_full", "reports.team", "insights.team", "leads.export"]);
    cases.dm = (await intake.ingestSubmission({ site: "dm", submissionId: randomUUID(), formId: "demo-dialog", intent: "free_demo", contact: { name: `${RUN} DM`, phone: phone() } })).leadId;
    cases.sa = (await intake.ingestSubmission({ site: "sa", submissionId: randomUUID(), formId: "booking-dialog", intent: "counselling", contact: { name: `${RUN} SA`, phone: phone() } })).leadId;
  });

  test("a founder works in one workspace at a time; the lists, Today, Follow-ups and export follow it", async () => {
    assert.equal(await onboarding.setWorkspaceRecord(P.founder, "sa"), "saved");
    const viewer = await data.loadViewer(P.founder);
    assert.deepEqual([viewer?.workspace, viewer?.workspaces], ["sa", ["all", "dm", "sa"]], "someone in both teams also has the combined workspace");
    const filters = data.normaliseLeadFilters({ q: RUN });
    const inSa = ids((await data.listLeads(filters, P.founder, data.CURRENT_WORKSPACE)).rows);
    assert.ok(inSa.includes(cases.sa) && !inSa.includes(cases.dm));
    const inDm = ids((await data.listLeads(filters, P.founder, "dm")).rows);
    assert.ok(inDm.includes(cases.dm) && !inDm.includes(cases.sa));
    const today = JSON.stringify(await data.dashboardData("all", P.founder, data.CURRENT_WORKSPACE));
    assert.ok(today.includes(cases.sa) && !today.includes(cases.dm));
    const exported = (await data.exportLeads(P.founder, data.CURRENT_WORKSPACE)).map((row) => row.id);
    assert.ok(exported.includes(cases.sa) && !exported.includes(cases.dm));
    const stages = (await data.listLeads(filters, P.founder, "sa")).stages.map((stage) => stage.id);
    assert.ok(stages.includes("visa") && !stages.includes("demo_booked"), "the Stage filter offers the workspace's own stages");
  });

  test("the selector cannot add access: another team's workspace shows nothing and cannot be chosen", async () => {
    assert.equal(await onboarding.setWorkspaceRecord(P.dmCounsellor, "sa"), "forbidden");
    assert.equal((await data.loadViewer(P.dmCounsellor))?.workspace, "dm");
    assert.deepEqual((await data.loadViewer(P.dmCounsellor))?.workspaces, ["dm"]);
    const forced = await data.listLeads(data.normaliseLeadFilters({ q: RUN }), P.dmCounsellor, "sa");
    assert.equal(forced.rows.length, 0);
    assert.deepEqual(await data.unhandledCounts(P.dmCounsellor, "sa"), { total: 0, overdue: 0 });
    // A case link to the other team is "not found", whatever the workspace.
    assert.equal((await data.getLead(cases.sa, P.dmCounsellor)).access, "none");
  });

  test("a case link opens for someone allowed to see it, whichever workspace they are in", async () => {
    await onboarding.setWorkspaceRecord(P.founder, "dm");
    assert.notEqual((await data.getLead(cases.sa, P.founder)).access, "none");
    assert.notEqual((await data.getLead(cases.sa, P.saManager)).access, "none");
  });

  test("the Today badge and Insights count only the workspace", async () => {
    await onboarding.setWorkspaceRecord(P.founder, "sa");
    const sa = await data.unhandledCounts(P.founder, "sa");
    const dm = await data.unhandledCounts(P.founder, "dm");
    const all = await data.unhandledCounts(P.founder, null);
    assert.equal(sa.total + dm.total, all.total);
    const reportSa = await data.pipelineReport("all", P.founder, "sa");
    const reportAll = await data.pipelineReport("all", P.founder, null);
    assert.equal(reportSa.error, "");
    assert.ok(reportSa.completed < reportAll.completed);
  });
});
