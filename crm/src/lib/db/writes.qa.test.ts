import assert from "node:assert/strict";
import { assertTestDatabase } from "@/lib/db/local";
import { after, before, describe, test } from "node:test";
import { randomUUID } from "node:crypto";

/*
 * Database regression tests for the CRM write contracts (ownership, versions, atomic outcome, undo, payments).
 *
 * They run ONLY against the throwaway QA test branch qa-roles-tests (Phase 2 schema). Without CRM_ROLES_TEST_DATABASE_URL
 * the whole suite is skipped, so `npm test` stays green offline. The guard below refuses to touch anything that looks like
 * production. Phase 2: permission is decided by the database (crm_can_edit); someone who cannot see a lead is told
 * "Lead not found.", exactly as for a lead that does not exist.
 */

const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;

if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}

// Fresh synthetic people every run (isolation: earlier runs' leads never count toward these people's capacity or queues).
const RUN_TAG = `W${Date.now().toString(36).toUpperCase()}`;
const FOUNDER_ID = randomUUID();
const A_ID = randomUUID();
const B_ID = randomUUID();
const founder = { id: FOUNDER_ID };
const salesA = { id: A_ID };
const salesB = { id: B_ID };

type Writes = typeof import("@/lib/db/writes");
type Client = typeof import("@/lib/db/client");
type Data = typeof import("@/lib/crm/data");
type Ownership = typeof import("@/lib/db/ownership");

let w: Writes;
let c: Client;
let data: Data;
let own: Ownership;
const created: string[] = [];

function sql<T extends Record<string, unknown> = Record<string, unknown>>(text: string, params: unknown[] = []) {
  return c.query<T>(text, params);
}

type LeadOptions = {
  assignedTo?: string | null;
  status?: string;
  formStatus?: "complete" | "incomplete";
  lostReason?: string | null;
  closedAt?: string | null;
};

async function makeLead(options: LeadOptions = {}): Promise<string> {
  const digits = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
  const status = options.status ?? "new";
  const rows = await sql<{ id: string }>(
    `insert into leads (
       team_id, submission_id, reference, full_name, whatsapp_number, program_kind, program, program_label, intake,
       form_status, completed_at, status, assigned_to, lost_reason, closed_at
     )
     values (
       'dm', gen_random_uuid(), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)), $1, $2, 'course', 'seo-course', 'QA SEO Course', 'Jan 2027',
       'complete', now(), $3::lead_status, $4::uuid, $5, $6::timestamptz
     )
     returning id::text`,
    [`QA Auto ${digits}`, `+91900000${digits}`, status, options.assignedTo ?? null, options.lostReason ?? null, options.closedAt ?? null],
  );
  const id = rows[0].id;
  created.push(id);
  return id;
}

async function version(leadId: string): Promise<string> {
  const rows = await sql<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [leadId]);
  return rows[0].v;
}

async function fuVersion(followUpId: string): Promise<string> {
  const rows = await sql<{ v: string }>(`select updated_at::text as v from follow_ups where id = $1::uuid`, [followUpId]);
  return rows[0].v;
}

async function leadRow(leadId: string) {
  const rows = await sql<Record<string, string | null>>(
    `select status::text, lead_quality::text, assigned_to::text, last_contacted_at::text, closed_at::text, lost_reason,
            deal_value::text, qualified_at::text, revenue_received::text, revenue_currency, paid_at::text, won_by::text,
            updated_at::text as version
     from leads where id = $1::uuid`,
    [leadId],
  );
  return rows[0];
}

async function activityCount(leadId: string, type?: string): Promise<number> {
  const rows = await sql<{ n: number }>(
    `select count(*)::int as n from lead_activities where lead_id = $1::uuid and ($2::text is null or activity_type::text = $2)`,
    [leadId, type ?? null],
  );
  return rows[0].n;
}

async function followUps(leadId: string) {
  return sql<{ id: string; status: string; assigned_to: string; due_at: string; note: string; completed_at: string | null; completed_by: string | null }>(
    `select id::text, status::text, assigned_to::text, due_at::text, note, completed_at::text, completed_by::text
     from follow_ups where lead_id = $1::uuid order by created_at`,
    [leadId],
  );
}

/** Everything a rejected write must leave untouched. */
async function snapshot(leadId: string): Promise<string> {
  const lead = await leadRow(leadId);
  const fus = await sql(`select id::text, status::text, due_at::text, note, updated_at::text as v from follow_ups where lead_id = $1::uuid order by id`, [leadId]);
  return JSON.stringify({ lead, activities: await activityCount(leadId), fus });
}

async function rejects(promise: Promise<unknown>, kind: "write" | "conflict", message?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof c.CrmWriteError, `expected CrmWriteError, got ${String(error)}`);
    if (kind === "conflict") assert.ok(error instanceof c.CrmConflictError, `expected CrmConflictError, got ${String(error)}`);
    if (message) assert.match((error as Error).message, message);
    return true;
  });
}

const FUTURE = () => new Date(Date.now() + 36 * 3600 * 1000).toISOString();

describe("CRM write contracts (QA branch)", { skip: !enabled }, () => {
  before(async () => {
    c = await import("@/lib/db/client");
    w = await import("@/lib/db/writes");
    data = await import("@/lib/crm/data");
    own = await import("@/lib/db/ownership");
    for (const [id, name, role] of [[FOUNDER_ID, "QA W Founder", "founder"], [A_ID, "QA W Sales A", "sales_associate"], [B_ID, "QA W Sales B", "sales_associate"]]) {
      await sql(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4::crm_role)`, [id, `${name} ${RUN_TAG}`, `${name.toLowerCase().replace(/\s/g, "-")}-${RUN_TAG.toLowerCase()}@roles-qa.example.com`, role]);
      // EduVert: these contracts run inside one team (Digital Marketing).
      await sql(`insert into profile_teams (profile_id, team_id) values ($1::uuid, 'dm') on conflict do nothing`, [id]);
    }
  });

  after(async () => {
    if (!enabled) return;
    // No lead's stage is changed and nothing is deleted. This run's unclaimed leads are parked on its own associate through
    // the audited assignment, then the run's people are deactivated (a real QA Founder outside the run stays active).
    const open = await sql<{ id: string }>(`select id::text from leads where id = any($1::uuid[]) and assigned_to is null and status not in ('won', 'lost')`, [created]);
    for (const { id } of open) await sql(`select * from crm_assign_lead($1::uuid, $2::uuid, $3::uuid, 'other', 'QA run teardown', null, null)`, [id, FOUNDER_ID, A_ID]);
    await sql(`update profiles set is_active = false where id = any($1::uuid[])`, [[A_ID, B_ID, FOUNDER_ID]]);
  });

  /* Ownership ------------------------------------------------------------------------------------------ */

  test("a teammate who cannot see the lead changes nothing and learns nothing; the owner and a founder can", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    // Give the lead a pending follow-up, a completed follow-up and a qualification so every operation has a target.
    const pending = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "ring back" });
    const toComplete = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "done one" });
    const completed = await w.completeFollowUpRecord({ followUpId: toComplete.followUpId, actor: salesA, expectedVersion: toComplete.followUpVersion });
    await w.qualifyLeadRecord({ leadId: id, actor: salesA, note: "", expectedVersion: await version(id) });

    const before = await snapshot(id);
    const v = await version(id);
    // Associate B cannot see Associate A's lead at all: every refusal reads like a missing record and never names the owner.
    const permission = /^(Lead not found\.|This follow-up no longer exists\.)$/;

    await rejects(w.changeStatusRecord({ leadId: id, actor: salesB, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v }), "write", permission);
    await rejects(w.setQualityRecord({ leadId: id, quality: "hot", actor: salesB, expectedVersion: v }), "write", permission);
    await rejects(w.logContactRecord({ leadId: id, actor: salesB, kind: "spoke_to_prospect", note: "hi", dueAt: null, followUpNote: "" }), "write", permission);
    await rejects(w.addNoteRecord(id, "sneaky note", salesB), "write", permission);
    await rejects(w.scheduleFollowUpRecord({ leadId: id, actor: salesB, assigneeId: null, dueAt: FUTURE(), note: "" }), "write", permission);
    await rejects(w.completeFollowUpRecord({ followUpId: pending.followUpId, actor: salesB, expectedVersion: pending.followUpVersion }), "write", permission);
    await rejects(w.rescheduleFollowUpRecord({ followUpId: pending.followUpId, dueAt: FUTURE(), note: "x", actor: salesB, expectedVersion: pending.followUpVersion }), "write", permission);
    await rejects(w.reopenFollowUpRecord({ followUpId: toComplete.followUpId, actor: salesB, expectedVersion: completed.followUpVersion }), "write", permission);
    await rejects(w.clearQualificationRecord({ leadId: id, actor: salesB, note: "", expectedVersion: v }), "write", permission);
    await rejects(w.recordPaymentRecord({ leadId: id, actor: salesB, expectedVersion: v, amountRaw: "1000", referenceRaw: "INV-B-1", paidAt: new Date(Date.now() - 3600_000).toISOString() }), "write", permission);
    assert.equal((await own.assignLeadRecord({ leadId: id, actorId: B_ID, targetId: B_ID, reason: "workload", note: "", expectedVersion: v, requestId: null })).outcome, "forbidden");
    await w.recordChannel(id, salesB, "whatsapp");
    assert.equal(await snapshot(id), before, "a rejected write must leave the lead, activities, follow-ups and events untouched");

    // The owner can.
    const owned = await w.changeStatusRecord({ leadId: id, actor: salesA, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v });
    assert.ok(owned.version && owned.version !== v);
    await w.addNoteRecord(id, "owner note", salesA);
    await w.recordChannel(id, salesA, "phone");
    assert.equal(await activityCount(id, "dialler_opened"), 1);

    // A founder can change a lead owned by someone else.
    const founderChange = await w.setQualityRecord({ leadId: id, quality: "warm", actor: founder, expectedVersion: owned.version });
    assert.ok(founderChange.version);
    await w.addNoteRecord(id, "founder note", founder);
    assert.equal((await leadRow(id)).lead_quality, "warm");
  });

  test("an unassigned lead cannot be edited by a team member until claimed; a founder can edit it", async () => {
    const id = await makeLead({ assignedTo: null });
    const before = await snapshot(id);
    await rejects(w.changeStatusRecord({ leadId: id, actor: salesB, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: await version(id) }), "write", /claim/i);
    await rejects(w.addNoteRecord(id, "n", salesB), "write", /claim/i);
    await rejects(w.logContactRecord({ leadId: id, actor: salesB, kind: "contact_other", note: "", dueAt: null, followUpNote: "" }), "write", /claim/i);
    assert.equal(await snapshot(id), before);

    const claimed = await own.claimLeadRecord(id, B_ID);
    assert.equal(claimed.outcome, "claimed");
    assert.ok(claimed.version);
    assert.equal((await leadRow(id)).assigned_to, B_ID);
    await w.addNoteRecord(id, "after claim", salesB);

    const open = await makeLead({ assignedTo: null });
    const done = await w.changeStatusRecord({ leadId: open, actor: founder, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: await version(open) });
    assert.ok(done.version);
    assert.equal((await leadRow(open)).status, "contacting");
  });

  test("two people claiming at once: exactly one wins and the other is told it is no longer available", async () => {
    const id = await makeLead({ assignedTo: null });
    const results = await Promise.all([own.claimLeadRecord(id, A_ID), own.claimLeadRecord(id, B_ID)]);
    assert.deepEqual(results.map((item) => item.outcome).sort(), ["claimed", "unavailable"]);
    const winner = (await leadRow(id)).assigned_to;
    assert.ok(winner === A_ID || winner === B_ID);
    assert.equal(await activityCount(id, "lead_claimed"), 1);
  });

  test("reassignment takes effect at once: the previous owner's stale tab writes nothing", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const seenByA = await version(id);
    const moved = await own.assignLeadRecord({ leadId: id, actorId: FOUNDER_ID, targetId: B_ID, reason: "workload", note: "", expectedVersion: seenByA, requestId: null });
    assert.equal(moved.outcome, "assigned");
    assert.ok(moved.version);
    assert.equal((await leadRow(id)).assigned_to, B_ID);
    assert.equal(await activityCount(id, "lead_reassigned"), 1);

    const before = await snapshot(id);
    // Associate A can no longer see the lead at all.
    await rejects(w.addNoteRecord(id, "late note", salesA), "write", /Lead not found/);
    await rejects(w.changeStatusRecord({ leadId: id, actor: salesA, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: seenByA }), "write", /Lead not found/);
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" }), "write", /Lead not found/);
    await rejects(w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "" }), "write", /Lead not found/);
    assert.equal(await snapshot(id), before);

    await w.addNoteRecord(id, "new owner note", salesB);
    const status = await w.changeStatusRecord({ leadId: id, actor: salesB, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: moved.version as string });
    assert.ok(status.version);

    // The founder's own reassignment is also version-checked.
    assert.equal((await own.assignLeadRecord({ leadId: id, actorId: FOUNDER_ID, targetId: A_ID, reason: "workload", note: "", expectedVersion: seenByA, requestId: null })).outcome, "conflict");
    // And releasing is an authorised, reason-logged change.
    assert.equal((await own.assignLeadRecord({ leadId: id, actorId: FOUNDER_ID, targetId: null, reason: "workload", note: "", expectedVersion: status.version, requestId: null })).outcome, "assigned");
    assert.equal((await leadRow(id)).assigned_to, null);
  });

  /* Versions -------------------------------------------------------------------------------------------- */

  test("same old version twice: the second writer gets a conflict with the saved value and nothing is overwritten", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    const first = await w.changeStatusRecord({ leadId: id, actor: salesA, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v0 });
    await assert.rejects(
      w.changeStatusRecord({ leadId: id, actor: founder, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v0 }),
      (error: unknown) => {
        assert.ok(error instanceof c.CrmConflictError);
        assert.equal(error.field, "status");
        assert.equal(error.current, "contacting");
        assert.equal(error.attempted, "interested");
        assert.equal(error.version, first.version);
        return true;
      },
    );
    assert.equal((await leadRow(id)).status, "contacting");
    assert.equal(await activityCount(id, "status_changed"), 1);

    // Review & retry: the fresh version succeeds.
    const retry = await w.changeStatusRecord({ leadId: id, actor: founder, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: first.version });
    assert.equal((await leadRow(id)).status, "interested");
    assert.notEqual(retry.version, first.version);

    // Quality is versioned the same way.
    const q0 = await version(id);
    const q1 = await w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: q0 });
    await assert.rejects(w.setQualityRecord({ leadId: id, quality: "cold", actor: salesA, expectedVersion: q0 }), (error: unknown) => {
      assert.ok(error instanceof c.CrmConflictError);
      assert.equal(error.field, "quality");
      assert.equal(error.current, "hot");
      assert.equal(error.attempted, "cold");
      return true;
    });
    assert.equal((await leadRow(id)).lead_quality, "hot");
    assert.ok(q1.version);
  });

  test("a conflict always reports the value that is stored, and names what changed when the attempted field did not", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const stale = await version(id);
    // Someone else changes only the quality: the stage is still Contacting, but the version moved on.
    await w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: stale });
    const stored1 = (await leadRow(id)).status;
    await assert.rejects(w.changeStatusRecord({ leadId: id, actor: founder, status: "proposal_sent", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: stale }), (error: unknown) => {
      assert.ok(error instanceof c.CrmConflictError);
      assert.equal(error.current, stored1);
      assert.match(error.summary ?? "", /set quality to Hot/);
      return true;
    });
    // Then the stage itself changes. The same stale version now reports the new stored stage.
    await w.changeStatusRecord({ leadId: id, actor: salesA, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: await version(id) });
    const stored2 = (await leadRow(id)).status;
    assert.equal(stored2, "interested");
    await assert.rejects(w.changeStatusRecord({ leadId: id, actor: founder, status: "proposal_sent", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: stale }), (error: unknown) => {
      assert.ok(error instanceof c.CrmConflictError);
      assert.equal(error.current, stored2);
      assert.equal(error.attempted, "proposal_sent");
      return true;
    });
    assert.equal((await leadRow(id)).status, "interested");
  });

  test("two simultaneous writers with the same version: exactly one is saved", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    const results = await Promise.allSettled([
      w.changeStatusRecord({ leadId: id, actor: salesA, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v0 }),
      w.changeStatusRecord({ leadId: id, actor: founder, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v0 }),
    ]);
    assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
    const failed = results.find((item): item is PromiseRejectedResult => item.status === "rejected");
    assert.ok(failed && failed.reason instanceof c.CrmConflictError);
    assert.equal(await activityCount(id, "status_changed"), 1);
  });

  test("retrying with the fresh version rechecks permission", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    const first = await w.changeStatusRecord({ leadId: id, actor: founder, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: v0 });
    await rejects(w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: v0 }), "conflict");
    // While A reviews the conflict panel, the founder reassigns the lead.
    const moved = await own.assignLeadRecord({ leadId: id, actorId: FOUNDER_ID, targetId: B_ID, reason: "workload", note: "", expectedVersion: first.version, requestId: null });
    const before = await snapshot(id);
    await rejects(w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: moved.version as string }), "write", /Lead not found/);
    assert.equal(await snapshot(id), before);
  });

  /* No answer ------------------------------------------------------------------------------------------- */

  test("No answer needs a follow-up time; without one nothing is written, with one the call and follow-up land together", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const before = await snapshot(id);
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: null, followUpNote: "" }), "write", /follow-up/i);
    assert.equal(await snapshot(id), before);
    assert.equal((await leadRow(id)).last_contacted_at, null);
    assert.equal(await activityCount(id, "no_answer"), 0);

    const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "rang twice", dueAt: FUTURE(), followUpNote: "try again" });
    assert.ok(result.version);
    assert.ok(result.followUpId);
    assert.ok(result.followUpVersion);
    assert.equal(await activityCount(id, "no_answer"), 1);
    assert.equal(await activityCount(id, "follow_up_scheduled"), 1);
    const rows = await followUps(id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, "pending");
    assert.equal(rows[0].assigned_to, A_ID);
    assert.notEqual((await leadRow(id)).last_contacted_at, null);
  });

  test("the call log and its follow-up are one statement: a follow-up that cannot be created writes nothing", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const before = await snapshot(id);
    const unknownTeammate = "11111111-1111-4111-8111-111111111111";
    await rejects(w.logContactRecord({ leadId: id, actor: founder, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "", assigneeId: unknownTeammate }), "write");
    assert.equal(await snapshot(id), before);
    assert.equal((await leadRow(id)).last_contacted_at, null);
  });

  test("a stage change inside the outcome write is version-checked: on conflict no call, follow-up or contact time is saved", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    await w.setQualityRecord({ leadId: id, quality: "warm", actor: salesA, expectedVersion: v0 });
    const before = await snapshot(id);
    await assert.rejects(
      w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "", status: "contacting", expectedVersion: v0 }),
      (error: unknown) => error instanceof c.CrmConflictError,
    );
    assert.equal(await snapshot(id), before);

    const ok = await w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "", status: "contacting", expectedVersion: await version(id) });
    assert.ok(ok.version);
    assert.equal((await leadRow(id)).status, "contacting");
    assert.equal(await activityCount(id, "no_answer"), 1);
    assert.equal(await activityCount(id, "status_changed"), 1);
    assert.equal((await followUps(id)).length, 1);
  });

  test("other results can be saved without a follow-up and bump the version", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "spoke_to_prospect", note: "keen", dueAt: null, followUpNote: "" });
    assert.equal(result.followUpId, null);
    assert.notEqual(result.version, v0);
    assert.equal((await followUps(id)).length, 0);
  });

  /* Needs attention ------------------------------------------------------------------------------------- */

  test("an open lead whose last result is No answer and has no pending follow-up is in the attention group", async () => {
    const baseline = await data.dashboardData("mine", A_ID);
    const before = baseline.attentionCounts.no_answer;

    const id = await makeLead({ assignedTo: A_ID });
    const logged = await w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" });
    // With a pending follow-up it is not in the group.
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, before);

    await w.completeFollowUpRecord({ followUpId: logged.followUpId as string, actor: salesA, expectedVersion: logged.followUpVersion as string });
    const inGroup = await data.dashboardData("mine", A_ID);
    assert.equal(inGroup.attentionCounts.no_answer, before + 1);
    if (inGroup.attentionTotal <= 30) {
      assert.ok(inGroup.attention.some((item) => item.reason === "no_answer" && item.lead.id === id));
    }

    // The "See all" list for the group is the Leads view of the same name.
    const name = (await sql<{ full_name: string }>(`select full_name from leads where id = $1::uuid`, [id]))[0].full_name;
    const listed = async () => (await data.listLeads(data.normaliseLeadFilters({ view: "no_answer", q: name }), A_ID)).rows.map((row) => row.id);
    assert.ok((await listed()).includes(id));

    // Scheduling a follow-up removes it.
    await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "" });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, before);
    assert.ok(!(await listed()).includes(id));
  });

  test("an open lead that went quiet with nothing scheduled is in No next step; scheduling or a recent touch removes it", async () => {
    const before = (await data.dashboardData("mine", A_ID)).attentionCounts.no_next_step;
    const quiet = await makeLead({ assignedTo: A_ID, status: "interested" });
    await sql(`update leads set last_contacted_at = now() - interval '25 hours' where id = $1::uuid`, [quiet]);
    const recent = await makeLead({ assignedTo: A_ID, status: "interested" });
    await sql(`update leads set last_contacted_at = now() - interval '2 hours' where id = $1::uuid`, [recent]);
    const stalled = await makeLead({ assignedTo: A_ID, status: "contacting" });

    const quietName = (await sql<{ full_name: string }>(`select full_name from leads where id = $1::uuid`, [quiet]))[0].full_name;
    const listed = async () => (await data.listLeads(data.normaliseLeadFilters({ view: "no_next_step", q: quietName }), A_ID)).rows.map((row) => row.id);

    // Quiet for 25h, and a lead past New that was never called, both appear; a touch two hours ago does not.
    const home = await data.dashboardData("mine", A_ID);
    assert.equal(home.attentionCounts.no_next_step, before + 2);
    if (home.attentionTotal <= 30) {
      assert.ok(home.attention.some((item) => item.reason === "no_next_step" && item.lead.id === quiet));
      assert.ok(!home.attention.some((item) => item.lead.id === recent));
    }
    assert.ok((await listed()).includes(quiet));

    // The lead page resolves the same group, so "next" stays consistent with Home.
    const page = await data.getLead(quiet, A_ID, { source: { kind: "home", scope: "mine", filters: {} }, userId: A_ID });
    assert.ok(page.queue && page.queue.position);

    // Scheduling a follow-up takes it out.
    await w.scheduleFollowUpRecord({ leadId: quiet, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "" });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_next_step, before + 1);
    assert.ok(!(await listed()).includes(quiet));
    void stalled;
  });

  test("Log & done writes the call and completes the follow-up together, or nothing at all", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "call back" });
    const before = await snapshot(id);

    // A stale follow-up version, a teammate who does not own the lead, and No answer without a time all write nothing.
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "spoke_to_prospect", note: "x", dueAt: null, followUpNote: "", completeFollowUp: { id: scheduled.followUpId, version: "2020-01-01 00:00:00+00" } }), "conflict");
    await rejects(w.logContactRecord({ leadId: id, actor: salesB, kind: "spoke_to_prospect", note: "x", dueAt: null, followUpNote: "", completeFollowUp: { id: scheduled.followUpId, version: scheduled.followUpVersion } }), "write", /Lead not found/);
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "x", dueAt: null, followUpNote: "", completeFollowUp: { id: scheduled.followUpId, version: scheduled.followUpVersion } }), "write", /follow-up/i);
    assert.equal(await snapshot(id), before);

    const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "rang", dueAt: FUTURE(), followUpNote: "rang", completeFollowUp: { id: scheduled.followUpId, version: scheduled.followUpVersion } });
    assert.equal(result.completedFollowUp, true);
    const rows = await followUps(id);
    assert.equal(rows.find((row) => row.id === scheduled.followUpId)?.status, "completed");
    assert.equal(rows.filter((row) => row.status === "pending").length, 1, "No answer still leaves a new pending follow-up");
    assert.equal(await activityCount(id, "no_answer"), 1);
    assert.equal(await activityCount(id, "follow_up_completed"), 1);

    // Done twice: the second attempt (same stale version) is a conflict and writes nothing more.
    const again = await snapshot(id);
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "spoke_to_prospect", note: "y", dueAt: null, followUpNote: "", completeFollowUp: { id: scheduled.followUpId, version: scheduled.followUpVersion } }), "conflict");
    assert.equal(await snapshot(id), again);
  });

  test("logging a call with the follow-up option finishes the overdue one in the same statement; a stale version writes nothing", async () => {
    const PAST = new Date(Date.now() - 3 * 86400_000).toISOString();
    const baseline = (await data.dashboardData("mine", A_ID)).attentionCounts.overdue;

    // With the explicit option (Log & done, or the lead page's tick-box): the old follow-up completes, the new one is pending.
    const ticked = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const old = await w.scheduleFollowUpRecord({ leadId: ticked, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.overdue, baseline + 1);
    const result = await w.logContactRecord({ leadId: ticked, actor: salesA, kind: "no_answer", note: "rang", dueAt: FUTURE(), followUpNote: "rang", completeFollowUp: { id: old.followUpId, version: old.followUpVersion } });
    assert.equal(result.completedFollowUp, true);
    assert.equal(result.completedCount, 1, "the explicit and the automatic completion are the same row, completed once");
    const rows = await followUps(ticked);
    assert.equal(rows.find((row) => row.id === old.followUpId)?.status, "completed");
    assert.equal(rows.filter((row) => row.status === "pending").length, 1);
    assert.equal(await activityCount(ticked, "follow_up_completed"), 1);
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.overdue, baseline);

    // A stale follow-up version refuses the whole thing: the call is not logged and nothing is completed.
    const stale = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const staleOld = await w.scheduleFollowUpRecord({ leadId: stale, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    const before = await snapshot(stale);
    await rejects(w.logContactRecord({ leadId: stale, actor: salesA, kind: "spoke_to_prospect", note: "x", dueAt: null, followUpNote: "", completeFollowUp: { id: staleOld.followUpId, version: "2020-01-01 00:00:00+00" } }), "conflict");
    assert.equal(await snapshot(stale), before);
  });

  /* Approved rule (final release review): a logged call outcome closes due and overdue follow-ups ---------------------- */

  async function laterToday(): Promise<string> {
    // One minute before midnight IST: always "due today", whatever time the suite runs.
    const rows = await sql<{ ms: string }>(`select (extract(epoch from (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata' - interval '1 minute') * 1000)::bigint::text as ms`);
    return new Date(Number(rows[0].ms)).toISOString();
  }

  test("a logged call outcome completes the lead's due-today and overdue follow-ups; a future one stays open", async () => {
    const PAST = new Date(Date.now() - 2 * 86400_000).toISOString();
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const overdue = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    const today = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: await laterToday(), note: "today" });
    const future = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "future" });

    const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "spoke_to_prospect", note: "keen", dueAt: null, followUpNote: "" });
    assert.equal(result.completedCount, 2);
    const rows = await followUps(id);
    assert.equal(rows.find((row) => row.id === overdue.followUpId)?.status, "completed");
    assert.equal(rows.find((row) => row.id === today.followUpId)?.status, "completed");
    assert.equal(rows.find((row) => row.id === future.followUpId)?.status, "pending", "a follow-up due on a later day is not closed");
    assert.equal(rows.find((row) => row.id === overdue.followUpId)?.completed_by, A_ID);
    assert.equal(await activityCount(id, "follow_up_completed"), 2, "each completion is in the lead history");
    assert.equal(await activityCount(id, "spoke_to_prospect"), 1);
    assert.equal((await leadRow(id)).status, "contacting", "logging a call never changes the stage by itself");
  });

  test("tapping Call or WhatsApp records the channel but never completes a follow-up", async () => {
    const PAST = new Date(Date.now() - 86400_000).toISOString();
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    await w.recordChannel(id, salesA, "phone");
    await w.recordChannel(id, salesA, "whatsapp");
    const rows = await followUps(id);
    assert.deepEqual(rows.map((row) => row.status), ["pending"]);
    assert.equal(await activityCount(id, "follow_up_completed"), 0);
    assert.equal((await leadRow(id)).last_contacted_at, null, "opening the dialler is not a call outcome");
  });

  test("No answer on an overdue lead: the call, the old follow-up's completion and the new follow-up land together, and the lead is never closed", async () => {
    const PAST = new Date(Date.now() - 86400_000).toISOString();
    const baseline = (await data.dashboardData("mine", A_ID)).attentionCounts.overdue;
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const old = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    const quality = (await leadRow(id)).lead_quality;

    // Several unanswered calls in a row: each one closes the due follow-up and leaves exactly one new pending one.
    const dueToday = await laterToday();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      // The first three retries are scheduled for later today, so the next call closes each of them; the last is tomorrow.
      const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: `attempt ${attempt + 1}`, dueAt: attempt === 3 ? FUTURE() : dueToday, followUpNote: "" });
      assert.ok(result.followUpId, "No answer always creates the next follow-up");
    }
    const rows = await followUps(id);
    assert.equal(rows.find((row) => row.id === old.followUpId)?.status, "completed");
    assert.equal(rows.filter((row) => row.status === "pending").length, 1, "exactly one actionable next step remains");
    assert.equal(await activityCount(id, "no_answer"), 4);
    assert.equal(await activityCount(id, "follow_up_scheduled"), 5, "the original plus one per No answer");
    const lead = await leadRow(id);
    assert.equal(lead.status, "contacting", "No answer never marks the lead Lost");
    assert.equal(lead.lead_quality, quality, "No answer never changes quality or qualification");
    assert.equal(lead.closed_at, null);
    assert.equal(lead.qualified_at, null);
    assert.equal(await activityCount(id, "deal_lost"), 0);
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.overdue, baseline, "the lead leaves Overdue");
  });

  test("No answer that cannot create its new follow-up writes nothing: the old follow-up stays open and the lead keeps its next step", async () => {
    const PAST = new Date(Date.now() - 86400_000).toISOString();
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const old = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    const before = await snapshot(id);

    // The new follow-up cannot be assigned (unknown teammate), no time was chosen, a teammate does not own the lead,
    // or the stage change is stale: in every case nothing at all is written, including the completion.
    const unknownTeammate = "11111111-1111-4111-8111-111111111111";
    await rejects(w.logContactRecord({ leadId: id, actor: founder, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "", assigneeId: unknownTeammate }), "write");
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: null, followUpNote: "" }), "write", /follow-up/i);
    await rejects(w.logContactRecord({ leadId: id, actor: salesB, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" }), "write");
    await rejects(w.logContactRecord({ leadId: id, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "", status: "interested", expectedVersion: "2020-01-01 00:00:00+00" }), "conflict");
    assert.equal(await snapshot(id), before);
    const rows = await followUps(id);
    assert.deepEqual(rows.map((row) => [row.id, row.status]), [[old.followUpId, "pending"]], "the overdue follow-up is still the lead's next step");
  });

  test("a follow-up moved to a later day just before the call is not closed by it", async () => {
    const PAST = new Date(Date.now() - 86400_000).toISOString();
    const id = await makeLead({ assignedTo: A_ID, status: "contacting" });
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: PAST, note: "overdue" });
    await w.rescheduleFollowUpRecord({ followUpId: scheduled.followUpId, dueAt: FUTURE(), note: "", actor: founder, expectedVersion: scheduled.followUpVersion });
    const result = await w.logContactRecord({ leadId: id, actor: salesA, kind: "spoke_to_prospect", note: "", dueAt: null, followUpNote: "" });
    assert.equal(result.completedCount, 0);
    assert.equal((await followUps(id))[0].status, "pending");
  });

  test("a later result, or closing the lead, takes it out of the attention group", async () => {
    const baseline = (await data.dashboardData("mine", A_ID)).attentionCounts.no_answer;
    const spoke = await makeLead({ assignedTo: A_ID });
    const first = await w.logContactRecord({ leadId: spoke, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" });
    await w.completeFollowUpRecord({ followUpId: first.followUpId as string, actor: salesA, expectedVersion: first.followUpVersion as string });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, baseline + 1);
    await w.logContactRecord({ leadId: spoke, actor: salesA, kind: "spoke_to_prospect", note: "", dueAt: null, followUpNote: "" });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, baseline);

    const closed = await makeLead({ assignedTo: A_ID });
    const second = await w.logContactRecord({ leadId: closed, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" });
    await w.completeFollowUpRecord({ followUpId: second.followUpId as string, actor: salesA, expectedVersion: second.followUpVersion as string });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, baseline + 1);
    await w.changeStatusRecord({ leadId: closed, actor: salesA, status: "lost", note: "", dealValue: null, closedAt: null, lostReason: "no budget", expectedVersion: await version(closed) });
    assert.equal((await data.dashboardData("mine", A_ID)).attentionCounts.no_answer, baseline);
  });

  /* Payments -------------------------------------------------------------------------------------------- */

  test("recording a payment marks the case Enrolled (won) once", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "proposal_sent" });
    const paidAt = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    const result = await w.recordPaymentRecord({ leadId: id, actor: salesA, expectedVersion: await version(id), amountRaw: "15,000.50", referenceRaw: "INV-QA-1001", paidAt });
    assert.equal(result.outcome, "saved");
    assert.ok(result.version);

    const row = await leadRow(id);
    assert.equal(row.status, "won");
    assert.equal(row.revenue_received, "15000.50");
    assert.equal(row.revenue_currency, "INR");
    assert.ok(row.paid_at);
    assert.equal(row.won_by, A_ID);
    assert.ok(row.closed_at);
    assert.equal(await activityCount(id, "payment_recorded"), 1);
    assert.equal(await activityCount(id, "deal_won"), 1);

    const again = await w.recordPaymentRecord({ leadId: id, actor: salesA, expectedVersion: await version(id), amountRaw: "100", referenceRaw: "INV-QA-1002", paidAt });
    assert.equal(again.outcome, "recorded");
  });

  test("a payment on a lead that is already Won logs the payment but not a second deal_won; stale versions conflict", async () => {
    const id = await makeLead({ assignedTo: A_ID, status: "won", closedAt: new Date(Date.now() - 86400_000).toISOString() });
    const paidAt = new Date(Date.now() - 3600_000).toISOString();
    const stale = await version(id);
    await w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: stale });
    const before = await snapshot(id);
    await rejects(w.recordPaymentRecord({ leadId: id, actor: salesA, expectedVersion: stale, amountRaw: "500", referenceRaw: "INV-QA-2001", paidAt }), "conflict");
    assert.equal(await snapshot(id), before);

    const result = await w.recordPaymentRecord({ leadId: id, actor: salesA, expectedVersion: await version(id), amountRaw: "500", referenceRaw: "INV-QA-2001", paidAt });
    assert.equal(result.outcome, "saved");
    assert.equal(await activityCount(id, "payment_recorded"), 1);
    assert.equal(await activityCount(id, "deal_won"), 0);
  });

  /* Undo ------------------------------------------------------------------------------------------------ */

  test("undo of a status change uses the returned version; a stale version is a conflict", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const changed = await w.changeStatusRecord({ leadId: id, actor: salesA, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: await version(id) });
    assert.equal(changed.previous.status, "new");
    assert.equal(changed.version, await version(id));

    const undone = await w.changeStatusRecord({ leadId: id, actor: salesA, status: changed.previous.status, note: "Undo", dealValue: null, closedAt: null, lostReason: "", expectedVersion: changed.version });
    assert.equal((await leadRow(id)).status, "new");
    assert.notEqual(undone.version, changed.version);

    // Someone else changes the lead before the undo is pressed.
    const again = await w.changeStatusRecord({ leadId: id, actor: salesA, status: "interested", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: undone.version });
    await w.setQualityRecord({ leadId: id, quality: "hot", actor: founder, expectedVersion: again.version });
    await rejects(w.changeStatusRecord({ leadId: id, actor: salesA, status: again.previous.status, note: "Undo", dealValue: null, closedAt: null, lostReason: "", expectedVersion: again.version }), "conflict");
    assert.equal((await leadRow(id)).status, "interested");
  });

  test("undo of a reopen restores the lost reason and close time", async () => {
    const closedAt = "2026-11-01T09:15:30.123456+00:00";
    const id = await makeLead({ assignedTo: A_ID, status: "lost", lostReason: "budget too small", closedAt });
    const original = await leadRow(id);
    const reopened = await w.changeStatusRecord({ leadId: id, actor: salesA, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: await version(id) });
    assert.equal(reopened.previous.status, "lost");
    assert.equal(reopened.previous.lostReason, "budget too small");
    assert.ok(reopened.previous.closedAt);
    const open = await leadRow(id);
    assert.equal(open.closed_at, null);
    assert.equal(open.lost_reason, null);

    await w.changeStatusRecord({
      leadId: id,
      actor: salesA,
      status: "lost",
      note: "Undo",
      dealValue: null,
      closedAt: reopened.previous.closedAt,
      lostReason: reopened.previous.lostReason ?? "",
      expectedVersion: reopened.version,
    });
    const restored = await leadRow(id);
    assert.equal(restored.status, "lost");
    assert.equal(restored.lost_reason, original.lost_reason);
    assert.equal(restored.closed_at, original.closed_at);
  });

  test("undo of a quality change works with the returned version and conflicts when stale", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const changed = await w.setQualityRecord({ leadId: id, quality: "hot", actor: salesA, expectedVersion: await version(id) });
    assert.equal(changed.previous, "unrated");
    await w.setQualityRecord({ leadId: id, quality: changed.previous, actor: salesA, expectedVersion: changed.version });
    assert.equal((await leadRow(id)).lead_quality, "unrated");

    const second = await w.setQualityRecord({ leadId: id, quality: "warm", actor: salesA, expectedVersion: await version(id) });
    await w.changeStatusRecord({ leadId: id, actor: founder, status: "contacting", note: "", dealValue: null, closedAt: null, lostReason: "", expectedVersion: second.version });
    await rejects(w.setQualityRecord({ leadId: id, quality: second.previous, actor: salesA, expectedVersion: second.version }), "conflict");
    assert.equal((await leadRow(id)).lead_quality, "warm");
  });

  test("follow-up Done can be undone by reopening it with the returned version; a stale version fails", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "call" });
    assert.ok(scheduled.followUpId && scheduled.followUpVersion);
    assert.equal(scheduled.followUpVersion, await fuVersion(scheduled.followUpId));

    const done = await w.completeFollowUpRecord({ followUpId: scheduled.followUpId, actor: salesA, expectedVersion: scheduled.followUpVersion });
    assert.equal(done.followUpVersion, await fuVersion(scheduled.followUpId));
    let row = (await followUps(id))[0];
    assert.equal(row.status, "completed");
    assert.ok(row.completed_at);

    const reopened = await w.reopenFollowUpRecord({ followUpId: scheduled.followUpId, actor: salesA, expectedVersion: done.followUpVersion });
    row = (await followUps(id))[0];
    assert.equal(row.status, "pending");
    assert.equal(row.completed_at, null);
    assert.equal(row.completed_by, null);
    assert.ok(reopened.followUpVersion);
    assert.match(
      (await sql<{ note: string | null }>(`select note from lead_activities where lead_id = $1::uuid and activity_type = 'follow_up_scheduled' order by created_at desc limit 1`, [id]))[0].note ?? "",
      /Completion undone/,
    );

    // Done again, then a stale undo.
    const doneAgain = await w.completeFollowUpRecord({ followUpId: scheduled.followUpId, actor: salesA, expectedVersion: reopened.followUpVersion });
    await w.reopenFollowUpRecord({ followUpId: scheduled.followUpId, actor: salesA, expectedVersion: doneAgain.followUpVersion });
    await rejects(w.reopenFollowUpRecord({ followUpId: scheduled.followUpId, actor: salesA, expectedVersion: doneAgain.followUpVersion }), "conflict");
  });

  test("follow-up Move can be undone by moving it back; completed or stale follow-ups cannot be moved", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const originalDue = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: originalDue, note: "original note" });
    const original = (await followUps(id))[0];

    const moved = await w.rescheduleFollowUpRecord({ followUpId: scheduled.followUpId, dueAt: FUTURE(), note: "", actor: salesA, expectedVersion: scheduled.followUpVersion });
    assert.equal(moved.previous.dueAt, original.due_at);
    assert.equal(moved.previous.note, "original note");
    assert.notEqual((await followUps(id))[0].due_at, original.due_at);

    await w.rescheduleFollowUpRecord({ followUpId: scheduled.followUpId, dueAt: moved.previous.dueAt, note: moved.previous.note, exactNote: true, actor: salesA, expectedVersion: moved.followUpVersion });
    const back = (await followUps(id))[0];
    assert.equal(back.due_at, original.due_at);
    assert.equal(back.note, "original note");

    // A stale version is a conflict and moves nothing.
    const before = await snapshot(id);
    await rejects(w.rescheduleFollowUpRecord({ followUpId: scheduled.followUpId, dueAt: FUTURE(), note: "", actor: salesA, expectedVersion: scheduled.followUpVersion }), "conflict");
    assert.equal(await snapshot(id), before);
  });

  /* Qualification --------------------------------------------------------------------------------------- */

  test("qualification and clearing are ownership- and version-checked; qualifying again after a clear is a restore", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const v0 = await version(id);
    await rejects(w.qualifyLeadRecord({ leadId: id, actor: salesB, note: "", expectedVersion: v0 }), "write", /Lead not found/);
    assert.equal((await leadRow(id)).qualified_at, null);

    const bump = await w.setQualityRecord({ leadId: id, quality: "warm", actor: salesA, expectedVersion: v0 });
    await rejects(w.qualifyLeadRecord({ leadId: id, actor: salesA, note: "", expectedVersion: v0 }), "conflict");
    assert.equal((await leadRow(id)).qualified_at, null);

    const qualified = await w.qualifyLeadRecord({ leadId: id, actor: salesA, note: "real need", expectedVersion: bump.version });
    assert.equal(qualified.outcome, "saved");
    assert.ok(qualified.version);
    assert.notEqual((await leadRow(id)).qualified_at, null);

    await rejects(w.clearQualificationRecord({ leadId: id, actor: salesA, note: "", expectedVersion: bump.version }), "conflict");
    const cleared = await w.clearQualificationRecord({ leadId: id, actor: salesA, note: "mistake", expectedVersion: qualified.version as string });
    assert.equal(cleared.outcome, "cleared");
    assert.equal((await leadRow(id)).qualified_at, null);
    const again = await w.qualifyLeadRecord({ leadId: id, actor: salesA, note: "", expectedVersion: cleared.version as string });
    assert.equal(again.outcome, "restore");
    assert.equal(await activityCount(id, "qualification_restored"), 1);
  });

  /* Read side ------------------------------------------------------------------------------------------- */

  test("the lead detail payload carries the exact version, owner and per-viewer edit rights", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "" });
    const asA = await data.getLead(id, A_ID);
    assert.ok(asA.lead);
    assert.equal(asA.version, await version(id), "the version must keep microsecond precision");
    assert.equal(asA.canEdit, true);
    assert.equal(asA.owner?.id, A_ID);
    assert.ok(asA.owner?.name);
    const fu = asA.followUps.find((item) => item.id === scheduled.followUpId);
    assert.equal(fu?.version, scheduled.followUpVersion);
    assert.equal((await data.getLead(id, B_ID)).canEdit, false);
    assert.equal((await data.getLead(id, B_ID)).lead, null, "another associate cannot open it at all");
    assert.equal((await data.getLead(id, FOUNDER_ID)).canEdit, true);
    const unassigned = await makeLead({ assignedTo: null });
    assert.equal((await data.getLead(unassigned, B_ID)).canEdit, false);
    assert.equal((await data.getLead(unassigned, B_ID)).access, "pool");
    assert.equal((await data.getLead(unassigned, FOUNDER_ID)).canEdit, true);
  });

  test("the lead page resolves its position and the next lead in the list it was opened from, in the same query", async () => {
    const tag = `QA Auto Q${Math.floor(Math.random() * 100000)}`;
    const first = await makeLead({ assignedTo: A_ID });
    const second = await makeLead({ assignedTo: A_ID });
    const third = await makeLead({ assignedTo: A_ID });
    await sql(`update leads set program_label = $2 where id = any($1::uuid[])`, [[first, second, third], tag]);
    const source = { kind: "leads" as const, scope: "all" as const, filters: { q: tag, sort: "oldest" } };
    const middle = await data.getLead(second, A_ID, { source, userId: A_ID });
    assert.deepEqual(middle.queue, { kind: "leads", position: 2, total: 3, nextId: third });
    assert.equal((await data.getLead(first, A_ID, { source, userId: A_ID })).queue?.nextId, second);
    assert.equal((await data.getLead(third, A_ID, { source, userId: A_ID })).queue?.nextId, null);
    // Without a source there is no queue.
    assert.equal((await data.getLead(second, A_ID)).queue, null);

    // Today: a lead that is in the queue has a position; the next lead is the following one.
    const call = await w.logContactRecord({ leadId: first, actor: salesA, kind: "no_answer", note: "", dueAt: FUTURE(), followUpNote: "" });
    await w.completeFollowUpRecord({ followUpId: call.followUpId as string, actor: salesA, expectedVersion: call.followUpVersion as string });
    const home = await data.getLead(first, A_ID, { source: { kind: "home", scope: "mine", filters: {} }, userId: A_ID });
    assert.ok(home.queue && home.queue.position && home.queue.total >= home.queue.position);
    // Follow-ups: ordered by the earliest pending follow-up.
    const pending = await w.scheduleFollowUpRecord({ leadId: second, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "" });
    assert.ok(pending.followUpId);
    const follow = await data.getLead(second, A_ID, { source: { kind: "followups", scope: "mine", filters: {} }, userId: A_ID });
    assert.ok(follow.queue && follow.queue.position && follow.queue.total >= follow.queue.position);
  });

  test("the follow-up board exposes each follow-up's version and the lead's owner", async () => {
    const id = await makeLead({ assignedTo: A_ID });
    const scheduled = await w.scheduleFollowUpRecord({ leadId: id, actor: salesA, assigneeId: null, dueAt: FUTURE(), note: "board" });
    const board = await data.followUpBoard("mine", A_ID);
    const row = [...board.overdue, ...board.today, ...board.upcoming].find((item) => item.id === scheduled.followUpId);
    assert.ok(row, "the new follow-up should be on the board (it may be beyond the first 60 upcoming; use a fresh QA lead)");
    assert.equal(row.version, scheduled.followUpVersion);
    assert.equal(row.lead_assigned_to, A_ID);
  });
});
