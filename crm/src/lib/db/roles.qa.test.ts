import assert from "node:assert/strict";
import { assertTestDatabase, isLocalDatabaseUrl } from "@/lib/db/local";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

/*
 * Phase 2 security tests: roles, permissions, lead confidentiality, claiming, reassignment, accounts.
 *
 * Runs ONLY against the throwaway QA branch qa-roles-tests (CRM_ROLES_TEST_DATABASE_URL). Skipped otherwise.
 * Each run creates its own synthetic people (fresh ids) and leads tagged with the run id, and closes its leads at the end,
 * so runs do not change each other's results. Nothing outside this branch is touched.
 */

const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

type Client = typeof import("@/lib/db/client");
type Data = typeof import("@/lib/crm/data");
type Writes = typeof import("@/lib/db/writes");
type Ownership = typeof import("@/lib/db/ownership");
type Admin = typeof import("@/lib/db/admin");
type AccessModule = typeof import("@/lib/crm/access");

let c: Client;
let data: Data;
let w: Writes;
let own: Ownership;
let admin: Admin;
let access: AccessModule;

const RUN = `R${Date.now().toString(36).toUpperCase()}`;
const people = {
  founderA: randomUUID(),
  founderB: randomUUID(),
  manager: randomUUID(),
  assocA: randomUUID(),
  assocB: randomUUID(),
};
const leads: string[] = [];
const extraPeople: string[] = [];

function sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) {
  return c.query<T>(text, params);
}

async function person(id: string, name: string, role: string) {
  await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4::crm_role)`, [id, `${name} ${RUN}`, `${name.toLowerCase().replace(/\s/g, "-")}-${id.slice(0, 8)}@roles-qa.example.com`, role]);
  // Single-team rules are exercised inside one team (Digital Marketing); team separation has its own suite.
  await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'dm') on conflict do nothing`, [id]);
}

async function freshAssociate(label: string): Promise<string> {
  const id = randomUUID();
  await person(id, label, "sales_associate");
  extraPeople.push(id);
  return id;
}

let phoneSeq = 0;
function phone(): string {
  phoneSeq += 1;
  const base = (Date.now() % 1000000).toString().padStart(6, "0");
  return `+917${base.slice(0, 5)}${String(phoneSeq).padStart(4, "0")}`.slice(0, 13);
}

async function makeLead(name: string, owner: string | null, options: { status?: string; phone?: string } = {}): Promise<{ id: string; phone: string; reference: string }> {
  const number = options.phone ?? phone();
  const rows = await sql<{ id: string; reference: string }>(
    `insert into leads (team_id, submission_id, reference, full_name, whatsapp_number, program_kind, program, program_label, intake_month,
       status, assigned_to, lost_reason)
     values ('dm', gen_random_uuid(), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)), $1, $2, 'course', 'seo-course', $3, '2027-01-01',
       $4::lead_status, $5::uuid, 'Other: secret reason text')
     returning id::text, reference`,
    [`QA Sec ${RUN} ${name}`, number, "QA Course", options.status ?? "contacting", owner],
  );
  leads.push(rows[0].id);
  return { id: rows[0].id, phone: number, reference: rows[0].reference };
}

async function note(leadId: string, actor: string, text: string) {
  await sql(`insert into lead_activities (lead_id, actor_user_id, activity_type, note) values ($1::uuid, $2::uuid, 'note_added', $3)`, [leadId, actor, text]);
}

async function followUp(leadId: string, owner: string, text: string, due = "now() - interval '2 hours'") {
  const rows = await sql<{ id: string }>(`insert into follow_ups (lead_id, assigned_to, due_at, note) values ($1::uuid, $2::uuid, ${due}, $3) returning id::text`, [leadId, owner, text]);
  return rows[0].id;
}

async function version(leadId: string) {
  return (await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [leadId]))[0].v;
}

async function owner(leadId: string) {
  return (await sql<{ o: string | null }>(`select assigned_to::text as o from leads where id = $1::uuid`, [leadId]))[0].o;
}

async function perm(id: string, key: string) {
  return (await sql<{ ok: boolean }>(`select crm_perm($1::uuid, $2) as ok`, [id, key]))[0].ok;
}

const json = (value: unknown) => JSON.stringify(value);

describe("Phase 2 roles and confidentiality (QA branch)", { skip: !enabled }, () => {
  before(async () => {
    c = await import("@/lib/db/client");
    data = await import("@/lib/crm/data");
    w = await import("@/lib/db/writes");
    own = await import("@/lib/db/ownership");
    admin = await import("@/lib/db/admin");
    access = await import("@/lib/crm/access");
    await person(people.founderA, "Founder A", "founder");
    await person(people.founderB, "Founder B", "founder");
    await person(people.manager, "Manager", "sales_manager");
    await person(people.assocA, "Associate A", "sales_associate");
    await person(people.assocB, "Associate B", "sales_associate");
  });

  after(async () => {
    if (!enabled) return;
    // Isolation without changing any lead's stage: every run has its own people, so earlier runs cannot affect capacity,
    // queues or searches. This run's still-unclaimed leads are parked on its own associate through the normal audited
    // assignment, then the run's people are deactivated (a real Founder outside the run stays active). Nothing is deleted.
    const open = await sql<{ id: string }>(`select id::text from leads where id = any($1::uuid[]) and assigned_to is null and status not in ('won', 'lost')`, [leads]);
    for (const { id } of open) await sql(`select * from crm_assign_lead($1::uuid, $2::uuid, $3::uuid, 'other', 'QA run teardown', null, null)`, [id, people.founderA, people.assocA]);
    await sql(`update crm_settings set associate_capacity = 20 where id = 1`);
    const retire = [people.manager, people.assocA, people.assocB, people.founderB, ...extraPeople];
    await sql(`update profiles set is_active = false where id = any($1::uuid[])`, [retire]);
    await sql(`update profiles set is_active = false where id = $1::uuid`, [people.founderA]);
  });

  /* Catalog and matrix -------------------------------------------------------------------------------- */

  test("the database catalog matches the application catalog exactly", async () => {
    const rows = await sql<{ key: string; requires: string | null; lock_founder: boolean | null; lock_sales_manager: boolean | null; lock_sales_associate: boolean | null }>(
      `select key, requires, lock_founder, lock_sales_manager, lock_sales_associate from crm_permission_catalog order by sort`,
    );
    assert.deepEqual(
      rows.map((row) => [row.key, row.requires, row.lock_founder, row.lock_sales_manager, row.lock_sales_associate]),
      access.PERMISSIONS.map((p) => [p.key, p.requires, p.locks.founder, p.locks.sales_manager, p.locks.sales_associate]),
    );
  });

  test("default permission matrix: every role against every permission", async () => {
    const expected: Record<string, Record<string, boolean>> = {
      founder: Object.fromEntries(access.PERMISSIONS.map((p) => [p.key, true])),
      // Managers work on their team's cases and manage their Counsellors by default (Q03, Q04).
      sales_manager: {
        "teams.all": false, "pool.view": true, "leads.claim": true, "team.view_summary": true, "team.view_full": true, "team.edit": true, "team.assign": true,
        "team.exceed_capacity": false, "reports.team": true, "insights.team": false, "leads.export": false, "team.manage_counsellors": true, "admin.team": false,
      },
      sales_associate: {
        "teams.all": false, "pool.view": true, "leads.claim": true, "team.view_summary": false, "team.view_full": false, "team.edit": false, "team.assign": false,
        "team.exceed_capacity": false, "reports.team": false, "insights.team": false, "leads.export": false, "team.manage_counsellors": false, "admin.team": false,
      },
    };
    const subjects: [string, string][] = [
      [people.founderA, "founder"], [people.founderB, "founder"], [people.manager, "sales_manager"], [people.assocA, "sales_associate"], [people.assocB, "sales_associate"],
    ];
    for (const [id, role] of subjects) {
      for (const permission of access.PERMISSIONS) {
        assert.equal(await perm(id, permission.key), expected[role][permission.key], `${role} ${permission.key}`);
      }
    }
  });

  test("both Founders hold identical permissions", async () => {
    const a = await sql(`select key, granted from crm_effective_permissions($1::uuid)`, [people.founderA]);
    const b = await sql(`select key, granted from crm_effective_permissions($1::uuid)`, [people.founderB]);
    assert.deepEqual(a, b);
  });

  /* Overrides and escalation ----------------------------------------------------------------------------- */

  test("individual overrides work inside the boundaries and are audited", async () => {
    assert.equal(await admin.setUserPermission(people.founderA, people.manager, "leads.export", true), "saved");
    assert.equal(await perm(people.manager, "leads.export"), true);
    assert.equal(await admin.setUserPermission(people.founderB, people.manager, "leads.export", null), "saved");
    assert.equal(await perm(people.manager, "leads.export"), false);
    assert.equal(await admin.setUserPermission(people.founderA, people.manager, "team.assign", false), "saved");
    assert.equal(await perm(people.manager, "team.assign"), false, "revocation takes effect on the next statement");
    assert.equal(await admin.setUserPermission(people.founderA, people.manager, "team.assign", null), "saved");
    const history = await sql<{ n: number }>(`select count(*)::int as n from crm_permission_changes where target_user_id = $1::uuid and change_kind = 'user_override'`, [people.manager]);
    assert.equal(history[0].n, 4);
  });

  test("no override can open a protected boundary", async () => {
    for (const key of ["admin.team", "team.manage_counsellors", "teams.all"]) {
      assert.equal(await admin.setUserPermission(people.founderA, people.assocA, key as never, true), "locked", key);
    }
    assert.equal(await admin.setUserPermission(people.founderA, people.manager, "admin.team", true), "locked");
    assert.equal(await admin.setUserPermission(people.founderA, people.founderB, "leads.export", false), "locked", "Founders stay equal");
    assert.equal(await admin.setRolePermission(people.founderA, "sales_associate", "admin.team", true), "locked");
    assert.equal(await admin.setRolePermission(people.founderA, "founder", "admin.team", false), "locked");
  });

  test("a Founder can give one Counsellor an extra permission, and take it away (D02)", async () => {
    const extra = await freshAssociate("Extra");
    assert.equal(await admin.setUserPermission(people.founderA, extra, "leads.export", true), "saved");
    assert.equal(await perm(extra, "leads.export"), true);
    assert.equal(await perm(people.assocA, "leads.export"), false, "only that person");
    assert.equal(await admin.setUserPermission(people.founderA, extra, "leads.export", null), "saved");
    assert.equal(await perm(extra, "leads.export"), false);
  });

  test("privilege escalation attempts are refused", async () => {
    assert.equal(await admin.setUserPermission(people.founderA, people.founderA, "leads.export", false), "self");
    assert.equal(await admin.setUserPermission(people.manager, people.manager, "leads.export", true), "self");
    // A Manager manages their own team's Counsellors, but can only grant what they hold, and never touches a Manager or Founder.
    assert.equal(await admin.setUserPermission(people.manager, people.assocA, "leads.export", true), "forbidden", "the Manager doesn't hold export");
    assert.equal(await admin.setUserPermission(people.manager, people.assocA, "leads.claim", false), "saved");
    assert.equal(await admin.setUserPermission(people.manager, people.assocA, "leads.claim", null), "saved");
    assert.equal(await admin.setUserPermission(people.manager, people.founderB, "leads.claim", false), "forbidden");
    assert.equal(await admin.setRolePermission(people.manager, "sales_manager", "team.view_full", true), "forbidden");
    assert.equal(await admin.setMemberRole(people.manager, people.manager, "founder"), "forbidden");
    assert.equal(await admin.setMemberRole(people.assocA, people.assocA, "founder"), "forbidden");
    assert.equal(await admin.setMemberRole(people.founderA, people.founderA, "sales_manager"), "self");
    assert.equal(await admin.setMemberActive(people.founderA, people.founderA, false), "self");
    assert.equal(await admin.setCapacity(people.manager, 99), "forbidden");
    const invite = await admin.createInvitation({ actorId: people.manager, email: `x-${RUN}@roles-qa.example.com`, name: "Nope", role: "founder", teams: ["dm"] });
    assert.equal(invite.outcome, "forbidden");
    const manager = await admin.createInvitation({ actorId: people.manager, email: `y-${RUN}@roles-qa.example.com`, name: "Nope", role: "sales_manager", teams: ["dm"] });
    assert.equal(manager.outcome, "forbidden", "a Manager invites Counsellors only");
    const otherTeam = await admin.createInvitation({ actorId: people.manager, email: `z-${RUN}@roles-qa.example.com`, name: "Nope", role: "sales_associate", teams: ["sa"] });
    assert.equal(otherTeam.outcome, "forbidden", "and only into the Manager's own teams");
  });

  test("role defaults can be changed by a Founder and apply to everyone in the role", async () => {
    assert.equal(await admin.setRolePermission(people.founderA, "sales_manager", "insights.team", true), "saved");
    assert.equal(await perm(people.manager, "insights.team"), true);
    assert.equal(await admin.setRolePermission(people.founderB, "sales_manager", "insights.team", false), "saved");
    assert.equal(await perm(people.manager, "insights.team"), false);
  });

  /* Confidentiality of reads --------------------------------------------------------------------------- */

  describe("what each role can read", () => {
    let mineA: Awaited<ReturnType<typeof makeLead>>;
    let mineB: Awaited<ReturnType<typeof makeLead>>;
    let founderLead: Awaited<ReturnType<typeof makeLead>>;
    let pool: Awaited<ReturnType<typeof makeLead>>;
    let closedPool: Awaited<ReturnType<typeof makeLead>>;
    const secretNoteB = `SECRET-NOTE-B-${RUN}`;
    const secretFollowB = `SECRET-FOLLOW-B-${RUN}`;

    before(async () => {
      mineA = await makeLead("Alpha", people.assocA);
      mineB = await makeLead("Bravo", people.assocB);
      founderLead = await makeLead("Foxtrot", people.founderA);
      pool = await makeLead("Pooled", null, { status: "new" });
      closedPool = await makeLead("ClosedPool", null, { status: "lost" });
      await note(mineA.id, people.assocA, `note A ${RUN}`);
      await note(mineB.id, people.assocB, secretNoteB);
      await followUp(mineB.id, people.assocB, secretFollowB);
      await followUp(mineA.id, people.assocA, `follow A ${RUN}`);
    });

    const filters = (extra: Record<string, string> = {}) => data.normaliseLeadFilters({ q: `QA Sec ${RUN}`, ...extra });

    test("associate: list shows own leads in full and nothing owned by others", async () => {
      const result = await data.listLeads(filters(), people.assocA);
      const ids = result.rows.map((row) => row.id);
      assert.ok(ids.includes(mineA.id));
      for (const hidden of [mineB.id, founderLead.id, closedPool.id]) assert.ok(!ids.includes(hidden), "another owner's lead leaked into the list");
      assert.ok(!ids.includes(pool.id), "a pool row must not match a name search");
      const text = json(result);
      for (const secret of [mineB.phone, founderLead.phone, pool.phone, "Bravo", "Foxtrot", "Pooled"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
      assert.equal(result.rows.find((row) => row.id === mineA.id)?.whatsapp_number, mineA.phone);
    });

    test("associate: unclaimed enquiries appear at pool level only", async () => {
      const result = await data.listLeads(data.normaliseLeadFilters({ q: pool.reference }), people.assocA);
      const row = result.rows.find((item) => item.id === pool.id);
      assert.ok(row, "pool row found by its enquiry id");
      assert.equal(row.access, "pool");
      assert.equal(row.full_name, null);
      assert.equal(row.whatsapp_number, null);
      assert.ok(!json(result).includes(pool.phone) && !json(result).includes("Pooled"));
    });

    test("associate: phone digits and pool names never match a search", async () => {
      for (const term of [mineB.phone.slice(-7), pool.phone.slice(-7), "Pooled", "Bravo"]) {
        const result = await data.listLeads(data.normaliseLeadFilters({ q: term }), people.assocA);
        const ids = result.rows.map((row) => row.id);
        assert.ok(!ids.includes(mineB.id) && !ids.includes(pool.id) && !ids.includes(founderLead.id), `search "${term}" leaked`);
      }
    });

    test("associate: filters on hidden fields do not reveal pool rows or others' leads", async () => {
      for (const extra of [{ assigned: people.assocB }, { view: "due" }, { view: "no_next_step" }, { sort: "followup" }]) {
        const result = await data.listLeads(data.normaliseLeadFilters(extra), people.assocA);
        for (const row of result.rows) {
          assert.ok(row.access === "full" || (row.access === "pool" && !("assigned" in extra) && extra.view !== "due" && extra.view !== "no_next_step"), `filter ${json(extra)} returned ${row.access}`);
          if (row.access === "full") assert.equal(row.assigned_to, people.assocA);
        }
      }
    });

    test("associate: direct record access to another owner's lead is indistinguishable from a missing lead", async () => {
      const other = await data.getLead(mineB.id, people.assocA);
      const missing = await data.getLead(randomUUID(), people.assocA);
      assert.equal(other.lead, null);
      assert.equal(other.access, "none");
      assert.deepEqual({ ...other, queue: null }, { ...missing, queue: null });
      assert.ok(!json(other).includes(secretNoteB) && !json(other).includes(mineB.phone));
    });

    test("associate: a pool lead opens with pool fields only (no activity or follow-ups)", async () => {
      const detail = await data.getLead(pool.id, people.assocA);
      assert.equal(detail.access, "pool");
      assert.equal(detail.lead?.full_name, null);
      assert.equal(detail.lead?.whatsapp_number, null);
      assert.deepEqual(detail.activities, []);
      assert.deepEqual(detail.followUps, []);
      assert.ok(!json(detail).includes(pool.phone) && !json(detail).includes("Pooled"));
    });

    test("associate: own lead opens in full", async () => {
      const detail = await data.getLead(mineA.id, people.assocA);
      assert.equal(detail.access, "full");
      assert.equal(detail.lead?.whatsapp_number, mineA.phone);
      assert.ok(detail.activities.some((activity) => activity.note === `note A ${RUN}`));
    });

    test("associate: the next-lead link never points at a lead they cannot see", async () => {
      const detail = await data.getLead(mineA.id, people.assocA, { source: { kind: "leads", scope: "all", filters: {} } as never, userId: people.assocA });
      if (detail.queue?.nextId) {
        const next = await data.getLead(detail.queue.nextId, people.assocA);
        assert.notEqual(next.access, "none");
      }
      assert.ok(detail.queue && detail.queue.total <= (await data.listLeads(data.normaliseLeadFilters({}), people.assocA)).total);
    });

    test("associate: Today, Follow-ups and Insights contain only their own leads and the pool", async () => {
      const today = await data.dashboardData("all", people.assocA);
      for (const item of today.attention) {
        assert.ok(item.lead.access === "full" ? item.lead.assigned_to === people.assocA : item.lead.access === "pool", "Today leaked another owner's lead");
      }
      const board = await data.followUpBoard("all", people.assocA);
      const rows = [...board.overdue, ...board.today, ...board.upcoming, ...board.completed];
      assert.ok(rows.every((row) => row.lead_assigned_to === people.assocA), "Follow-ups leaked another owner's follow-up");
      const text = json([today, board]);
      for (const secret of [secretFollowB, secretNoteB, mineB.phone, founderLead.phone, pool.phone, "Bravo", "Foxtrot"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
      const insightsAll = await data.pipelineReport("all", people.assocA);
      const insightsMine = await data.pipelineReport("mine", people.assocA);
      assert.deepEqual(insightsAll, insightsMine, "without insights.team, All is the person's own figures");
    });

    test("associate: export is refused", async () => {
      await assert.rejects(() => data.exportLeads(people.assocA), /not permitted/i);
    });

    test("a manager whose full view is switched off sees team cases as summary only (no phone, notes, follow-up notes or activity)", async () => {
      // Managers see team cases in full by default (Q03); a Founder can turn that off for one Manager.
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", false);
      const result = await data.listLeads(filters(), people.manager);
      const rowB = result.rows.find((row) => row.id === mineB.id);
      assert.ok(rowB, "manager sees the team lead in the list");
      assert.equal(rowB.access, "summary");
      assert.equal(rowB.whatsapp_number, null);
      assert.ok(rowB.full_name?.includes("Bravo"));
      const detail = await data.getLead(mineB.id, people.manager);
      assert.equal(detail.access, "summary");
      assert.equal(detail.lead?.whatsapp_number, null);
      assert.deepEqual(detail.activities, []);
      assert.deepEqual(detail.followUps, []);
      const board = await data.followUpBoard("all", people.manager);
      const text = json([result, detail, board]);
      for (const secret of [mineB.phone, secretNoteB, secretFollowB, "secret other text", "50000-plus"]) assert.ok(!text.includes(secret), `manager saw ${secret}`);
      const phoneSearch = await data.listLeads(data.normaliseLeadFilters({ q: mineB.phone.slice(-7) }), people.manager);
      assert.ok(!phoneSearch.rows.some((row) => row.id === mineB.id), "phone search must not match summary rows");
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", null);
    });

    test("a manager sees team cases in full by default; switching it off takes effect at once", async () => {
      assert.equal((await data.getLead(mineB.id, people.manager)).lead?.whatsapp_number, mineB.phone);
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", false);
      assert.equal((await data.getLead(mineB.id, people.manager)).lead?.whatsapp_number, null);
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", null);
      assert.equal((await data.getLead(mineB.id, people.manager)).lead?.whatsapp_number, mineB.phone);
    });

    test("founders see every lead in full", async () => {
      for (const founder of [people.founderA, people.founderB]) {
        for (const lead of [mineA, mineB, founderLead, pool, closedPool]) {
          const detail = await data.getLead(lead.id, founder);
          assert.equal(detail.access, "full");
          assert.equal(detail.lead?.whatsapp_number, lead.phone);
        }
      }
      const exported = await data.exportLeads(people.founderB);
      assert.ok(exported.some((row) => row.id === mineB.id && row.whatsapp_number === mineB.phone));
    });

    test("an export by a manager granted export (full view off) contains only summary fields for team cases", async () => {
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", false);
      await admin.setUserPermission(people.founderA, people.manager, "leads.export", true);
      const exported = await data.exportLeads(people.manager);
      const row = exported.find((item) => item.id === mineB.id);
      assert.ok(row);
      assert.equal(row.whatsapp_number ?? null, null);
      assert.ok(!json(exported).includes(mineB.phone));
      await admin.setUserPermission(people.founderA, people.manager, "leads.export", null);
      await admin.setUserPermission(people.founderA, people.manager, "team.view_full", null);
    });

    test("a missing, inactive or uninvited viewer reads nothing", async () => {
      const stranger = randomUUID();
      assert.equal(await data.loadViewer(stranger), null);
      const list = await data.listLeads(data.normaliseLeadFilters({}), stranger);
      assert.equal(list.rows.length, 0);
      assert.equal((await data.getLead(pool.id, stranger)).lead, null);
      assert.equal((await data.dashboardData("all", stranger)).attention.length, 0);
    });

    /* Writes ---------------------------------------------------------------------------------------- */

    test("associate writes to another owner's lead are refused as 'Lead not found.' and change nothing", async () => {
      const before = await version(mineB.id);
      const actor = { id: people.assocA };
      const attempts: [string, () => Promise<unknown>][] = [
        ["status", () => w.changeStatusRecord({ leadId: mineB.id, actor, status: "interested", note: "", closedAt: null, lostReason: "", expectedVersion: before })],
        ["note", () => w.addNoteRecord(mineB.id, "intrusion", actor)],
        ["call", () => w.logContactRecord({ leadId: mineB.id, actor, kind: "spoke_to_prospect", note: "", dueAt: null, followUpNote: "" })],
        ["follow-up", () => w.scheduleFollowUpRecord({ leadId: mineB.id, actor, assigneeId: null, dueAt: new Date(Date.now() + 86400000).toISOString(), note: "" })],
        ["qualify", () => w.qualifyLeadRecord({ leadId: mineB.id, actor, note: "", expectedVersion: before })],
      ];
      for (const [name, attempt] of attempts) {
        await assert.rejects(attempt, (error: Error) => {
          assert.equal(error.message, "Lead not found.", `${name}: ${error.message}`);
          assert.ok(!error.message.includes("Associate B"), "the refusal must not name the owner");
          return true;
        });
      }
      assert.equal(await version(mineB.id), before);
      await w.recordChannel(mineB.id, actor, "phone");
      const opened = await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid and actor_user_id = $2::uuid`, [mineB.id, people.assocA]);
      assert.equal(opened[0].n, 0, "Call/WhatsApp is not recorded on someone else's lead");
    });

    test("a Manager works on a Counsellor's case by default, recorded under their own name, and the owner stays (Q03)", async () => {
      const before = await version(mineB.id);
      const saved = await w.qualifyLeadRecord({ leadId: mineB.id, actor: { id: people.manager }, note: "", expectedVersion: before });
      assert.ok(saved.version);
      assert.equal(await owner(mineB.id), people.assocB, "acting on a case never changes its owner");
      const by = await sql<{ a: string }>(`select actor_user_id::text as a from lead_activities where lead_id = $1::uuid and activity_type = 'lead_qualified' order by created_at desc limit 1`, [mineB.id]);
      assert.equal(by[0].a, people.manager);
      await w.clearQualificationRecord({ leadId: mineB.id, actor: { id: people.founderB }, note: "", expectedVersion: saved.version as string });
    });

    test("nobody but a Founder works on or moves a Founder's case (Q04)", async () => {
      const founderCase = await makeLead("Founder owned", people.founderA);
      const before = await version(founderCase.id);
      await assert.rejects(() => w.qualifyLeadRecord({ leadId: founderCase.id, actor: { id: people.manager }, note: "", expectedVersion: before }), /can change this|Lead not found/);
      await assert.rejects(() => w.addNoteRecord(founderCase.id, "manager note", { id: people.manager }), /can change this|Lead not found/);
      const moved = await own.assignLeadRecord({ leadId: founderCase.id, actorId: people.manager, targetId: people.assocA, reason: "workload", note: "", expectedVersion: before, requestId: null });
      assert.equal(moved.outcome, "scope");
      const saved = await w.qualifyLeadRecord({ leadId: founderCase.id, actor: { id: people.founderB }, note: "", expectedVersion: before });
      assert.ok(saved.version, "another Founder can");
    });
  });

  /* Claiming ------------------------------------------------------------------------------------------- */

  describe("atomic claiming", () => {
    test("20 people claiming one lead at once: exactly one wins", async () => {
      const lead = await makeLead("Race", null, { status: "new" });
      const claimants = await Promise.all(Array.from({ length: 20 }, (_, index) => freshAssociate(`Racer ${index}`)));
      const results = await Promise.all(claimants.map((id) => own.claimLeadRecord(lead.id, id)));
      const winners = results.filter((result) => result.outcome === "claimed");
      assert.equal(winners.length, 1, json(results.map((result) => result.outcome)));
      assert.ok(results.every((result) => result.outcome === "claimed" || result.outcome === "unavailable"));
      const events = await sql<{ n: number }>(`select count(*)::int as n from lead_ownership_events where lead_id = $1::uuid and kind = 'claim'`, [lead.id]);
      assert.equal(events[0].n, 1);
      const logged = await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid and activity_type = 'lead_claimed'`, [lead.id]);
      assert.equal(logged[0].n, 1);
      const winner = claimants[results.findIndex((result) => result.outcome === "claimed")];
      assert.equal(await owner(lead.id), winner);
      assert.equal((await data.getLead(lead.id, winner)).lead?.whatsapp_number, lead.phone, "contact details only after a successful claim");
      const loser = claimants.find((id) => id !== winner) as string;
      assert.equal((await data.getLead(lead.id, loser)).lead, null);
    });

    test("capacity holds under concurrency, and Founders can allocate past it", async () => {
      await admin.setCapacity(people.founderA, 3);
      try {
        const busy = await freshAssociate("Busy");
        await makeLead("Cap1", busy);
        await makeLead("Cap2", busy);
        const open = await Promise.all(Array.from({ length: 5 }, (_, index) => makeLead(`CapPool${index}`, null, { status: "new" })));
        const results = await Promise.all(open.map((lead) => own.claimLeadRecord(lead.id, busy)));
        assert.equal(results.filter((result) => result.outcome === "claimed").length, 1, json(results.map((r) => r.outcome)));
        assert.equal(results.filter((result) => result.outcome === "capacity").length, 4);
        const extra = await makeLead("CapExtra", null, { status: "new" });
        const byManager = await own.assignLeadRecord({ leadId: extra.id, actorId: people.manager, targetId: busy, reason: "", note: "", expectedVersion: null, requestId: null });
        assert.equal(byManager.outcome, "capacity");
        const byFounder = await own.assignLeadRecord({ leadId: extra.id, actorId: people.founderB, targetId: busy, reason: "", note: "", expectedVersion: null, requestId: null });
        assert.equal(byFounder.outcome, "assigned");
        const capRow = await sql<{ n: number }>(`select count(*)::int as n from crm_permission_changes where change_kind = 'capacity' and actor_id = $1::uuid`, [people.founderA]);
        assert.ok(capRow[0].n >= 1);
      } finally {
        await admin.setCapacity(people.founderA, 20);
      }
    });

    test("already owned, closed, retried and stale claims", async () => {
      const taken = await makeLead("Taken", people.assocB);
      assert.equal((await own.claimLeadRecord(taken.id, people.assocA)).outcome, "unavailable");
      const closed = await makeLead("Closed", null, { status: "won" });
      assert.equal((await own.claimLeadRecord(closed.id, people.assocA)).outcome, "unavailable");
      assert.equal((await own.claimLeadRecord(randomUUID(), people.assocA)).outcome, "unavailable", "a missing id looks the same as a taken one");
      const mine = await makeLead("Retry", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(mine.id, people.assocA)).outcome, "claimed");
      assert.equal((await own.claimLeadRecord(mine.id, people.assocA)).outcome, "already_yours");
      // Eligibility lost during the claim: someone closes it first.
      const closing = await makeLead("Closing", null, { status: "new" });
      await sql(`update leads set status = 'lost' where id = $1::uuid`, [closing.id]);
      assert.equal((await own.claimLeadRecord(closing.id, people.assocA)).outcome, "unavailable");
    });

    test("claim and reassignment at the same time leave one consistent owner and a consistent audit chain", async () => {
      const lead = await makeLead("ClaimVsAssign", null, { status: "new" });
      await Promise.all([
        own.claimLeadRecord(lead.id, people.assocA),
        own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: people.assocB, reason: "workload", note: "", expectedVersion: null, requestId: null }),
      ]);
      const events = await sql<{ previous_owner: string | null; new_owner: string | null }>(
        `select previous_owner::text, new_owner::text from lead_ownership_events where lead_id = $1::uuid order by created_at, id`,
        [lead.id],
      );
      assert.ok(events.length >= 1);
      let current: string | null = null;
      for (const event of events) {
        assert.equal(event.previous_owner, current, "each event starts from the previous event's owner");
        current = event.new_owner;
      }
      assert.equal(await owner(lead.id), current);
    });

    test("a claim moves pending follow-ups on that enquiry to the claimant", async () => {
      const lead = await makeLead("ClaimFollow", null, { status: "contacting" });
      const fu = await followUp(lead.id, people.founderA, "left from a release");
      assert.equal((await own.claimLeadRecord(lead.id, people.assocB)).outcome, "claimed");
      const row = await sql<{ a: string }>(`select assigned_to::text as a from follow_ups where id = $1::uuid`, [fu]);
      assert.equal(row[0].a, people.assocB);
    });

    test("an associate without leads.claim cannot claim", async () => {
      const blocked = await freshAssociate("NoClaim");
      await admin.setUserPermission(people.founderA, blocked, "leads.claim", false);
      const lead = await makeLead("NoClaimLead", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(lead.id, blocked)).outcome, "forbidden");
    });
  });

  /* Reassignment, release, requests ----------------------------------------------------------------- */

  describe("reassignment and release", () => {
    test("reassignment needs a reason, moves follow-ups, keeps history and revokes the old owner at once", async () => {
      const lead = await makeLead("Move", people.assocA);
      await note(lead.id, people.assocA, `history ${RUN}`);
      const fu = await followUp(lead.id, people.assocA, `keep this note ${RUN}`, "now() + interval '1 day'");
      const dueBefore = (await sql<{ d: string }>(`select due_at::text as d from follow_ups where id = $1::uuid`, [fu]))[0].d;
      const activitiesBefore = (await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid`, [lead.id]))[0].n;
      const staleVersion = await version(lead.id);

      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: people.assocB, reason: "", note: "", expectedVersion: staleVersion, requestId: null })).outcome, "reason");
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: people.assocB, reason: "other", note: "", expectedVersion: staleVersion, requestId: null })).outcome, "reason");
      const moved = await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: people.assocB, reason: "language_region", note: "Hindi speaker", expectedVersion: staleVersion, requestId: null });
      assert.equal(moved.outcome, "assigned");

      const event = (await sql<Record<string, string | null>>(
        `select kind, previous_owner::text, new_owner::text, actor_id::text, reason_code, reason_note, created_at::text from lead_ownership_events where lead_id = $1::uuid order by created_at desc limit 1`,
        [lead.id],
      ))[0];
      assert.deepEqual(
        { kind: event.kind, previous: event.previous_owner, next: event.new_owner, actor: event.actor_id, reason: event.reason_code, note: event.reason_note },
        { kind: "reassign", previous: people.assocA, next: people.assocB, actor: people.founderA, reason: "language_region", note: "Hindi speaker" },
      );
      assert.ok(event.created_at);

      const fuAfter = (await sql<{ a: string; d: string; n: string; s: string }>(`select assigned_to::text as a, due_at::text as d, note as n, status::text as s from follow_ups where id = $1::uuid`, [fu]))[0];
      assert.deepEqual(fuAfter, { a: people.assocB, d: dueBefore, n: `keep this note ${RUN}`, s: "pending" });
      const activitiesAfter = (await sql<{ n: number }>(`select count(*)::int as n from lead_activities where lead_id = $1::uuid`, [lead.id]))[0].n;
      assert.equal(activitiesAfter, activitiesBefore + 1, "history is kept and the move is added");

      // The previous owner loses access on the very next request, including a stale tab saving with the old version.
      assert.equal((await data.getLead(lead.id, people.assocA)).lead, null);
      await assert.rejects(() => w.qualifyLeadRecord({ leadId: lead.id, actor: { id: people.assocA }, note: "", expectedVersion: staleVersion }), /Lead not found|no longer own/);
      await assert.rejects(() => w.addNoteRecord(lead.id, "late note", { id: people.assocA }), /Lead not found|no longer own/);
      await assert.rejects(() => w.completeFollowUpRecord({ followUpId: fu, actor: { id: people.assocA }, expectedVersion: "2020-01-01 00:00:00+00" }), /no longer|not found|exist/i);
      // The new owner has exactly full access.
      const fresh = await data.getLead(lead.id, people.assocB);
      assert.equal(fresh.access, "full");
      assert.equal(fresh.lead?.whatsapp_number, lead.phone);
    });

    test("stale reassignment (version moved on) is refused", async () => {
      const lead = await makeLead("Stale", people.assocA);
      const old = await version(lead.id);
      await w.qualifyLeadRecord({ leadId: lead.id, actor: { id: people.assocA }, note: "", expectedVersion: old });
      const result = await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: people.assocB, reason: "workload", note: "", expectedVersion: old, requestId: null });
      assert.equal(result.outcome, "conflict");
      assert.equal(await owner(lead.id), people.assocA);
    });

    test("only authorised people reassign; managers stay inside their scope", async () => {
      const lead = await makeLead("Scope", people.assocA);
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.assocB, targetId: people.assocB, reason: "workload", note: "", expectedVersion: null, requestId: null })).outcome, "forbidden");
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.assocA, targetId: null, reason: "workload", note: "", expectedVersion: null, requestId: null })).outcome, "forbidden", "associates cannot release directly");
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.manager, targetId: people.founderA, reason: "workload", note: "", expectedVersion: null, requestId: null })).outcome, "scope");
      const founders = await makeLead("FounderOwned", people.founderB);
      assert.equal((await own.assignLeadRecord({ leadId: founders.id, actorId: people.manager, targetId: people.assocA, reason: "workload", note: "", expectedVersion: null, requestId: null })).outcome, "scope");
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.manager, targetId: people.assocB, reason: "availability", note: "", expectedVersion: null, requestId: null })).outcome, "assigned");
      assert.equal((await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: randomUUID(), reason: "workload", note: "", expectedVersion: null, requestId: null })).outcome, "target");
    });

    test("release returns the case to the pool, with its follow-ups waiting there for the next claimer (F04)", async () => {
      const lead = await makeLead("Release", people.assocA);
      const fu = await followUp(lead.id, people.assocA, "pending at release", "now() + interval '1 day'");
      const result = await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: null, reason: "team_change", note: "", expectedVersion: null, requestId: null });
      assert.equal(result.outcome, "assigned");
      assert.equal(await owner(lead.id), null);
      assert.equal((await sql<{ a: string | null }>(`select assigned_to::text as a from follow_ups where id = $1::uuid`, [fu]))[0].a, null, "back in the unclaimed queue");
      assert.equal((await data.getLead(lead.id, people.assocA)).access, "pool");
      const event = (await sql<{ kind: string; new_owner: string | null }>(`select kind, new_owner::text from lead_ownership_events where lead_id = $1::uuid order by created_at desc limit 1`, [lead.id]))[0];
      assert.deepEqual(event, { kind: "release", new_owner: null });
      assert.equal((await own.claimLeadRecord(lead.id, people.assocB)).outcome, "claimed");
      assert.equal((await sql<{ a: string | null }>(`select assigned_to::text as a from follow_ups where id = $1::uuid`, [fu]))[0].a, people.assocB, "the next person to claim it gets them");
    });

    test("a Counsellor never releases their own case, even with an extra permission (F04)", async () => {
      const holder = await freshAssociate("Self release");
      await admin.setUserPermission(people.founderA, holder, "team.view_summary", true);
      await admin.setUserPermission(people.founderA, holder, "team.assign", true);
      const lead = await makeLead("SelfRelease", holder);
      const result = await own.assignLeadRecord({ leadId: lead.id, actorId: holder, targetId: null, reason: "workload", note: "", expectedVersion: null, requestId: null });
      assert.equal(result.outcome, "forbidden");
      assert.equal(await owner(lead.id), holder);
    });

    test("associates request; Founders or managers decide; every step is recorded", async () => {
      const lead = await makeLead("Request", people.assocA);
      assert.equal((await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocA, kind: "release", reason: "other", note: "", suggestedOwner: null })).outcome, "reason");
      const first = await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocA, kind: "release", reason: "availability", note: "On leave", suggestedOwner: null });
      assert.equal(first.outcome, "requested");
      assert.equal((await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocA, kind: "reassign", reason: "workload", note: "", suggestedOwner: null })).outcome, "duplicate");
      assert.equal((await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocB, kind: "reassign", reason: "workload", note: "", suggestedOwner: null })).outcome, "not_found");
      assert.equal(await own.declineOwnershipRequest(first.requestId as string, people.assocB, ""), "forbidden");
      assert.equal(await own.declineOwnershipRequest(first.requestId as string, people.manager, "Please keep it this week"), "declined");
      assert.equal(await owner(lead.id), people.assocA);

      const second = await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocA, kind: "reassign", reason: "expertise", note: "", suggestedOwner: people.assocB });
      assert.equal(second.outcome, "requested");
      const approved = await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderB, targetId: people.assocB, reason: "", note: "", expectedVersion: null, requestId: second.requestId });
      assert.equal(approved.outcome, "assigned");
      const request = (await sql<{ status: string; decided_by: string }>(`select status, decided_by::text from lead_ownership_requests where id = $1::uuid`, [second.requestId]))[0];
      assert.deepEqual(request, { status: "approved", decided_by: people.founderB });
      const event = (await sql<{ reason_code: string; request_id: string }>(`select reason_code, request_id::text from lead_ownership_events where lead_id = $1::uuid order by created_at desc limit 1`, [lead.id]))[0];
      assert.deepEqual(event, { reason_code: "expertise", request_id: second.requestId });

      const third = await own.requestOwnershipChange({ leadId: lead.id, actorId: people.assocB, kind: "release", reason: "workload", note: "", suggestedOwner: null });
      assert.equal(await own.cancelOwnershipRequest(third.requestId as string, people.assocA), "not_pending", "only the requester can withdraw");
      assert.equal(await own.cancelOwnershipRequest(third.requestId as string, people.assocB), "cancelled");
    });
  });

  /* Accounts ---------------------------------------------------------------------------------------------- */

  describe("accounts and invitations", () => {
    test("invitation lifecycle: valid, used, revoked, expired", async () => {
      const email = `invitee-${RUN.toLowerCase()}@roles-qa.example.com`;
      const invite = await admin.createInvitation({ actorId: people.founderA, email, name: "Invitee", role: "sales_manager", teams: ["dm"] });
      assert.equal(invite.outcome, "invited");
      assert.ok(invite.token && invite.token.length >= 40);
      const stored = await sql<{ token_hash: string }>(`select token_hash from crm_invitations where id = $1::uuid`, [invite.invitationId]);
      assert.notEqual(stored[0].token_hash, invite.token, "only the hash is stored");
      const userId = randomUUID();
      assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: "not-a-real-token", userId, passwordHash: "x".repeat(40) })).outcome, "invalid");
      assert.equal(await data.loadViewer(userId), null, "nothing is created before a valid acceptance");
      const accepted = await admin.acceptInvitationWithPasswordRecord({ token: invite.token as string, userId, passwordHash: "x".repeat(40) });
      assert.equal(accepted.outcome, "accepted");
      extraPeople.push(userId);
      const viewer = await data.loadViewer(userId);
      assert.equal(viewer?.role, "sales_manager");
      assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: invite.token as string, userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "used");

      const revokedInvite = await admin.createInvitation({ actorId: people.founderB, email: `revoked-${RUN.toLowerCase()}@roles-qa.example.com`, name: "Revoked", role: "sales_associate", teams: ["dm"] });
      assert.equal(await admin.revokeInvitation(people.founderA, revokedInvite.invitationId as string), "revoked");
      assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: revokedInvite.token as string, userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "revoked");

      const expiredEmail = `expired-${RUN.toLowerCase()}@roles-qa.example.com`;
      const expired = await admin.createInvitation({ actorId: people.founderA, email: expiredEmail, name: "Expired", role: "sales_associate", teams: ["dm"] });
      await sql(`update crm_invitations set created_at = now() - interval '10 days', expires_at = now() - interval '1 second' where id = $1::uuid`, [expired.invitationId]);
      assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: expired.token as string, userId: randomUUID(), passwordHash: "x".repeat(40) })).outcome, "expired");

      assert.equal((await admin.createInvitation({ actorId: people.founderA, email, name: "Again", role: "founder", teams: ["dm"] })).outcome, "email_in_use");
      const audit = await sql<{ kinds: string[] }>(`select array_agg(distinct change_kind) as kinds from crm_permission_changes where target_invitation_id = any($1::uuid[])`, [[invite.invitationId, revokedInvite.invitationId]]);
      for (const kind of ["invite_created", "invite_accepted", "invite_revoked"]) assert.ok(audit[0].kinds.includes(kind), kind);
    });

    test("a Founder can invite a second Founder with equal authority", async () => {
      const email = `second-founder-${RUN.toLowerCase()}@roles-qa.example.com`;
      const invite = await admin.createInvitation({ actorId: people.founderA, email, name: "Second Founder", role: "founder", teams: ["dm"] });
      const userId = randomUUID();
      assert.equal((await admin.acceptInvitationWithPasswordRecord({ token: invite.token as string, userId, passwordHash: "x".repeat(40) })).outcome, "accepted");
      extraPeople.push(userId);
      for (const permission of access.PERMISSIONS) assert.equal(await perm(userId, permission.key), true, permission.key);
    });

    test("role changes and deactivation take effect on the next request", async () => {
      const subject = await freshAssociate("Lifecycle");
      const lead = await makeLead("LifecycleLead", subject);
      assert.equal(await admin.setMemberRole(people.founderA, subject, "sales_manager"), "saved");
      assert.equal(await perm(subject, "team.view_summary"), true);
      assert.equal(await admin.setMemberRole(people.founderB, subject, "sales_associate"), "saved");
      assert.equal(await perm(subject, "team.view_summary"), false);

      // Their open cases must go somewhere first (Q05).
      assert.equal(await admin.setMemberActive(people.founderA, subject, false), "moves");
      assert.equal(await data.loadViewer(subject) !== null, true, "nothing changed");
      assert.equal(await admin.setMemberActive(people.founderA, subject, false, { dm: "pool" }), "saved");
      assert.equal(await owner(lead.id), null, "the case went back to the team's unclaimed queue");
      assert.equal(await data.loadViewer(subject), null);
      assert.equal(await perm(subject, "leads.claim"), false);
      assert.equal((await data.getLead(lead.id, subject)).lead, null);
      await assert.rejects(() => w.addNoteRecord(lead.id, "after deactivation", { id: subject }), /Lead not found/);
      const pool = await makeLead("LifecyclePool", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(pool.id, subject)).outcome, "forbidden");
      // History stays attributed to the person.
      const named = await data.getLead(lead.id, people.founderA);
      assert.ok(named.names.some((member) => member.id === subject), "a deactivated person's name still resolves in the history");
      assert.equal(await admin.setMemberActive(people.founderA, subject, true), "saved");
      assert.ok(await data.loadViewer(subject));
    });

    test("the last active Founder cannot be removed or demoted", async () => {
      const client = isLocalDatabaseUrl(url) ? new (await import("pg")).default.Client({ connectionString: url }) : new (await import("@neondatabase/serverless")).Client(url);
      await client.connect();
      try {
        await client.query("begin");
        await assert.rejects(() => client.query(`update profiles set is_active = false where crm_role = 'founder'`), /CRM_LAST_FOUNDER/);
        await client.query("rollback");
        await client.query("begin");
        await assert.rejects(() => client.query(`update profiles set crm_role = 'sales_manager' where crm_role = 'founder'`), /CRM_LAST_FOUNDER/);
        await client.query("rollback");
      } finally {
        await client.end();
      }
    });

    test("audit tables are append-only", async () => {
      await assert.rejects(() => sql(`update lead_ownership_events set reason_note = 'edited' where id = (select id from lead_ownership_events limit 1)`), /CRM_APPEND_ONLY/);
      await assert.rejects(() => sql(`delete from lead_ownership_events where id = (select id from lead_ownership_events limit 1)`), /CRM_APPEND_ONLY/);
      await assert.rejects(() => sql(`delete from crm_permission_changes where id = (select id from crm_permission_changes limit 1)`), /CRM_APPEND_ONLY/);
      await assert.rejects(() => sql(`delete from lead_ownership_requests where id = (select id from lead_ownership_requests limit 1)`), /CRM_NO_DELETE/);
    });
  });

  /* Founders claim (14 Nov) ------------------------------------------------------------------------------- */

  describe("both Founders can claim; ownership decides Mine and follow-up responsibility, never visibility", () => {
    const inMine = async (viewer: string, lead: { name: string; id: string }) =>
      (await data.listLeads(data.normaliseLeadFilters({ view: "mine", q: lead.name }), viewer)).rows.some((row) => row.id === lead.id);
    const inAll = async (viewer: string, lead: { name: string; id: string }) =>
      (await data.listLeads(data.normaliseLeadFilters({ q: lead.name }), viewer)).rows.some((row) => row.id === lead.id);

    test("two Founders race for one lead: exactly one wins; the other is told who and keeps full access", async () => {
      const lead = await makeLead("FounderRace", null, { status: "new" });
      const fu = await followUp(lead.id, people.founderA, "existing schedule", "now() + interval '2 days'");
      await note(lead.id, people.founderB, `history ${RUN}`);
      const before = (await sql<{ status: string; acts: number }>(`select status::text, (select count(*)::int from lead_activities where lead_id = $1::uuid) acts from leads where id = $1::uuid`, [lead.id]))[0];
      const [a, b] = await Promise.all([own.claimLeadRecord(lead.id, people.founderA), own.claimLeadRecord(lead.id, people.founderB)]);
      assert.deepEqual([a.outcome, b.outcome].sort(), ["claimed", "unavailable"]);
      const winner = a.outcome === "claimed" ? people.founderA : people.founderB;
      const loser = winner === people.founderA ? people.founderB : people.founderA;
      const owner = await own.visibleOwner(lead.id, loser);
      assert.equal(owner?.id, winner, "the losing Founder learns who owns it");
      for (const founder of [winner, loser]) {
        const detail = await data.getLead(lead.id, founder);
        assert.equal(detail.access, "full");
        assert.equal(detail.lead?.whatsapp_number, lead.phone, "both Founders keep contact details");
        assert.equal(detail.canEdit, true);
        assert.ok(await inAll(founder, lead), "both see it under All");
      }
      assert.ok(await inMine(winner, lead), "the winner has it under Mine");
      assert.ok(!(await inMine(loser, lead)), "the other Founder does not");
      const after = (await sql<{ status: string; acts: number; fu_owner: string; fu_note: string }>(
        `select l.status::text, (select count(*)::int from lead_activities where lead_id = $1::uuid) acts, f.assigned_to::text fu_owner, f.note fu_note
         from leads l join follow_ups f on f.id = $2::uuid where l.id = $1::uuid`, [lead.id, fu]))[0];
      assert.equal(after.status, before.status, "stage unchanged by claiming");
      assert.equal(after.acts, before.acts + 1, "history kept; one claim entry added");
      assert.deepEqual({ owner: after.fu_owner, note: after.fu_note }, { owner: winner, note: "existing schedule" }, "pending follow-up keeps its schedule and moves to the claimant");

      // Reassign to the other Founder through the audited flow, then repeat the checks.
      const moved = await own.assignLeadRecord({ leadId: lead.id, actorId: winner, targetId: loser, reason: "workload", note: "", expectedVersion: null, requestId: null });
      assert.equal(moved.outcome, "assigned");
      assert.ok(await inMine(loser, lead) && !(await inMine(winner, lead)), "Mine follows the new owner");
      for (const founder of [winner, loser]) {
        assert.equal((await data.getLead(lead.id, founder)).lead?.whatsapp_number, lead.phone);
        assert.ok(await inAll(founder, lead));
      }
      const fuNow = (await sql<{ a: string }>(`select assigned_to::text a from follow_ups where id = $1::uuid`, [fu]))[0];
      assert.equal(fuNow.a, loser, "the pending follow-up moved with the reassignment");
      const events = await sql<{ kind: string }>(`select kind from lead_ownership_events where lead_id = $1::uuid order by created_at`, [lead.id]);
      assert.deepEqual(events.map((e) => e.kind), ["claim", "reassign"]);
    });

    test("a Founder who already owns 20 open leads can claim another; an associate at 20 cannot", async () => {
      const founder = randomUUID();
      await person(founder, "Busy Founder", "founder");
      extraPeople.push(founder);
      for (let index = 0; index < 20; index += 1) await makeLead(`FounderLoad${index}`, founder);
      const open = (await sql<{ n: number }>(`select crm_open_owned($1::uuid) n`, [founder]))[0].n;
      assert.equal(open, 20);
      const extra = await makeLead("FounderTwentyFirst", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(extra.id, founder)).outcome, "claimed");
      const associate = await freshAssociate("Busy Associate");
      for (let index = 0; index < 20; index += 1) await makeLead(`AssocLoad${index}`, associate);
      const blocked = await makeLead("AssocTwentyFirst", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(blocked.id, associate)).outcome, "capacity");
    });

    test("an associate who loses a claim learns nothing about the owner", async () => {
      const lead = await makeLead("AssocLoses", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(lead.id, people.founderA)).outcome, "claimed");
      assert.equal((await own.claimLeadRecord(lead.id, people.assocA)).outcome, "unavailable");
      assert.equal(await own.visibleOwner(lead.id, people.assocA), null);
    });
  });

  /* Not yet called (product decision, 13 Nov) -------------------------------------------------------------- */

  describe("Not yet called is decided by recorded call history, not ownership", () => {
    const inToday = async (viewer: string, leadId: string) =>
      (await data.dashboardData("all", viewer)).attention.find((item) => item.lead.id === leadId)?.reason ?? null;
    const inView = async (viewer: string, q: string, leadId: string) =>
      (await data.listLeads(data.normaliseLeadFilters({ view: "new", q }), viewer)).rows.some((row) => row.id === leadId);

    test("an unclaimed enquiry with no recorded call is included (pool level for associates)", async () => {
      const viewer = await freshAssociate("NYC viewer");
      const lead = await makeLead("NeverCalled", null, { status: "new" });
      assert.equal(await inToday(viewer, lead.id), "uncontacted");
      assert.ok(await inView(viewer, lead.reference, lead.id), "listed under Not yet called by its enquiry ID");
      assert.ok(await inView(people.founderA, lead.name, lead.id), "Founders see it under Not yet called too");
    });

    test("a lead called and then released back to the pool is excluded, and its No answer follow-up survives", async () => {
      const caller = await freshAssociate("NYC caller");
      const viewer = await freshAssociate("NYC other");
      const lead = await makeLead("CalledThenReleased", null, { status: "new" });
      assert.equal((await own.claimLeadRecord(lead.id, caller)).outcome, "claimed");
      const due = new Date(Date.now() + 26 * 3600 * 1000).toISOString();
      await assert.rejects(() => w.logContactRecord({ leadId: lead.id, actor: { id: caller }, kind: "no_answer", note: "", dueAt: null, followUpNote: "" }), /follow-up time/);
      const logged = await w.logContactRecord({ leadId: lead.id, actor: { id: caller }, kind: "no_answer", note: "rang once", dueAt: due, followUpNote: "try again" });
      assert.ok(logged.followUpId, "No answer creates the follow-up");
      const released = await own.assignLeadRecord({ leadId: lead.id, actorId: people.founderA, targetId: null, reason: "availability", note: "", expectedVersion: null, requestId: null });
      assert.equal(released.outcome, "assigned");
      const row = (await sql<{ status: string; owner: string | null }>(`select status::text, assigned_to::text as owner from leads where id = $1::uuid`, [lead.id]))[0];
      assert.deepEqual(row, { status: "new", owner: null }, "still New, unclaimed, never marked Lost");
      assert.notEqual(await inToday(viewer, lead.id), "uncontacted");
      assert.ok(!(await inView(viewer, lead.reference, lead.id)), "not listed under Not yet called");
      assert.ok(!(await inView(people.founderA, lead.name, lead.id)));
      const follow = (await sql<{ status: string; assigned_to: string | null; note: string }>(`select status::text, assigned_to::text, note from follow_ups where id = $1::uuid`, [logged.followUpId]))[0];
      assert.deepEqual(follow, { status: "pending", assigned_to: null, note: "try again" }, "the follow-up is kept, waiting in the unclaimed queue (F04)");
    });

    test("the rule follows the call log even if the contact time is missing", async () => {
      const viewer = await freshAssociate("NYC log");
      const lead = await makeLead("LoggedCallOnly", null, { status: "new" });
      await sql(`insert into lead_activities (lead_id, actor_user_id, activity_type) values ($1::uuid, $2::uuid, 'spoke_to_prospect')`, [lead.id, people.founderA]);
      assert.notEqual(await inToday(viewer, lead.id), "uncontacted");
      assert.ok(!(await inView(viewer, lead.reference, lead.id)));
    });
  });

  /* Incoming-call lookup ----------------------------------------------------------------------------------- */

  describe("incoming-call lookup", () => {
    test("exact number finds an unclaimed enquiry without identifying details; others' leads look like no match", async () => {
      const caller = await freshAssociate("Caller");
      const pool = await makeLead("LookupPool", null, { status: "new" });
      const owned = await makeLead("LookupOwned", people.assocB);
      const found = await own.phoneLookup(caller, pool.phone);
      assert.equal(found.outcome, "pool");
      assert.equal(found.leadId, pool.id);
      assert.ok(!json(found).includes("LookupPool") && !json(found).includes(pool.phone));
      const hidden = await own.phoneLookup(caller, owned.phone);
      const nothing = await own.phoneLookup(caller, "+919999999999");
      assert.equal(hidden.outcome, "none");
      assert.deepEqual({ ...hidden }, { ...nothing });
      assert.equal((await own.phoneLookup(caller, pool.phone.slice(0, 8))).outcome, "invalid");
      assert.equal((await own.claimLeadRecord(found.leadId as string, caller)).outcome, "claimed");
      assert.equal((await own.phoneLookup(caller, pool.phone)).outcome, "yours");
    });

    test("lookups are rate limited", async () => {
      const caller = await freshAssociate("Spammer");
      const outcomes: string[] = [];
      for (let index = 0; index < 11; index += 1) outcomes.push((await own.phoneLookup(caller, `+9198${String(index).padStart(8, "0")}`)).outcome);
      assert.deepEqual(outcomes.slice(0, 10).every((outcome) => outcome === "none"), true);
      assert.equal(outcomes[10], "rate_limited");
    });
  });
});
