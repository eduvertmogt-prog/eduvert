import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * Fees, batches and live classes, ported from the old Admissions CRM: the payment ledger is append-only (void once,
 * never delete), the balance is derived, seats are limited by capacity with a waitlist, live-class bookings that cannot
 * be honoured are kept and flagged, and the website schedule carries counted seats and no personal data.
 */
const url = process.env.CRM_ROLES_TEST_DATABASE_URL?.trim() ?? "";
const enabled = url.length > 0;
if (enabled) {
  assertTestDatabase(url);
  process.env.DATABASE_URL = url;
}
const RUN = `OP${Date.now().toString(36).toUpperCase()}`;
let n = 0;
const phone = () => `+9194${String(Date.now() % 1000000).padStart(6, "0")}${String((n += 1) % 100).padStart(2, "0")}`.slice(0, 13);
const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

describe("fees, batches and live classes", { skip: !enabled }, () => {
  type Ops = typeof import("@/lib/db/operations");
  type Client = typeof import("@/lib/db/client");
  type Intake = typeof import("@/lib/db/intake");
  let ops: Ops;
  let c: Client;
  let intake: Intake;
  const P = { founder: "", dmManager: "", dmCounsellor: "", otherCounsellor: "", saManager: "" };

  async function person(role: string, team: string | null) {
    const id = randomUUID();
    await c.query(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4)`, [id, `${role} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@ops-qa.example.com`, role]);
    if (team) await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, team]);
    return id;
  }
  async function dmCase(owner: string | null, extra: Record<string, unknown> = {}) {
    const result = await intake.ingestSubmission({ site: "dm", submissionId: randomUUID(), formId: "demo-dialog", intent: "free_demo", contact: { name: `${RUN} Student ${n}`, phone: phone() }, ...extra });
    if (owner) await c.query(`update leads set assigned_to = $2::uuid where id = $1::uuid`, [result.leadId, owner]);
    return result.leadId;
  }

  before(async () => {
    ops = await import("@/lib/db/operations");
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    P.founder = await person("founder", null);
    P.dmManager = await person("sales_manager", "dm");
    P.dmCounsellor = await person("sales_associate", "dm");
    P.otherCounsellor = await person("sales_associate", "dm");
    P.saManager = await person("sales_manager", "sa");
  });

  test("the ledger: agreed fee with a revision, payments once per ID, void once with a reason, never deleted; balance follows", async () => {
    const lead = await dmCase(P.dmCounsellor);
    assert.equal(await ops.setCaseFeeRecord(P.dmCounsellor, lead, 4_000_000, 0), "saved");
    assert.equal(await ops.setCaseFeeRecord(P.founder, lead, 4_500_000, 0), "conflict", "a stale revision cannot overwrite the fee");
    assert.equal(await ops.setCaseFeeRecord(P.otherCounsellor, lead, 1, 1), "not_found", "a counsellor who does not own the case changes nothing");
    assert.equal(await ops.setCaseFeeRecord(P.founder, lead, 4_500_000, 1), "saved");

    const deposit = randomUUID();
    const first = { actorId: P.dmCounsellor, paymentId: deposit, leadId: lead, kind: "deposit", amountPaise: 1_000_000, paidOn: inDays(-1), reference: "UTR-QA-1" };
    assert.equal(await ops.recordCasePaymentRecord(first), "saved");
    assert.equal(await ops.recordCasePaymentRecord(first), "duplicate", "pressing Save twice records it once");
    assert.equal(await ops.recordCasePaymentRecord({ ...first, paymentId: randomUUID(), paidOn: inDays(3) }), "date");
    assert.equal(await ops.recordCasePaymentRecord({ ...first, paymentId: randomUUID(), kind: "refund" }), "kind");
    assert.equal(await ops.recordCasePaymentRecord({ ...first, paymentId: randomUUID(), actorId: P.otherCounsellor }), "not_found");
    const mistake = randomUUID();
    assert.equal(await ops.recordCasePaymentRecord({ ...first, paymentId: mistake, kind: "instalment", amountPaise: 999_900 }), "saved");

    let view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.receivedPaise, 1_999_900);
    assert.equal(view.balancePaise, 4_500_000 - 1_999_900);

    assert.equal(await ops.voidCasePaymentRecord(P.dmCounsellor, mistake, "x"), "reason");
    assert.equal(await ops.voidCasePaymentRecord(P.dmCounsellor, mistake, "Entered twice"), "voided");
    assert.equal(await ops.voidCasePaymentRecord(P.dmCounsellor, mistake, "Entered twice"), "already");
    view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.payments.length, 2, "a voided payment stays in the ledger");
    assert.equal(view.receivedPaise, 1_000_000);
    assert.equal(view.balancePaise, 3_500_000);

    await assert.rejects(c.query(`delete from case_payments where id = $1::uuid`, [deposit]), /CRM_APPEND_ONLY/);
    await assert.rejects(c.query(`update case_payments set amount_paise = 1 where id = $1::uuid`, [deposit]), /CRM_APPEND_ONLY/);
    await assert.rejects(c.query(`update case_payments set void_reason = 'changed' where id = $1::uuid`, [mistake]), /CRM_APPEND_ONLY/);

    const [stage] = await c.query<{ status: string }>(`select status::text from leads where id = $1::uuid`, [lead]);
    assert.notEqual(stage.status, "won", "recording money does not change the stage");
    const activity = await c.query<{ activity_type: string }>(`select activity_type::text from lead_activities where lead_id = $1::uuid order by created_at`, [lead]);
    const kinds = activity.map((row) => row.activity_type);
    assert.equal(kinds.filter((kind) => kind === "fee_agreed").length, 2);
    assert.equal(kinds.filter((kind) => kind === "payment_recorded").length, 2);
    assert.equal(kinds.filter((kind) => kind === "payment_voided").length, 1);

    assert.deepEqual(await ops.caseOperations(P.otherCounsellor, lead), { fee: null, payments: [], receivedPaise: 0, balancePaise: null, batches: [], liveClasses: [] }, "no fees without full access");
    assert.equal((await ops.caseOperations(P.saManager, lead)).fee, null, "another team sees nothing");
  });

  test("batches: only the team's manager or a Founder edits them; seats stop at capacity, the waitlist is promoted when a seat frees", async () => {
    const base = { batchId: null, team: "dm", program: "digital-marketing", name: `${RUN} Weekend`, startsOn: inDays(30), endsOn: inDays(120), closesOn: inDays(25), mode: "classroom", capacity: 2, accepting: true, revision: 0 };
    assert.equal((await ops.saveBatchRecord({ ...base, actorId: P.dmCounsellor })).outcome, "forbidden");
    assert.equal((await ops.saveBatchRecord({ ...base, actorId: P.saManager })).outcome, "forbidden", "another team's manager cannot add a DM batch");
    const created = await ops.saveBatchRecord({ ...base, actorId: P.dmManager });
    assert.equal(created.outcome, "saved");
    const batch = created.batchId as string;

    const [a, b, d] = [await dmCase(P.dmCounsellor), await dmCase(P.dmCounsellor), await dmCase(P.dmCounsellor)];
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, a, "seat"), "saved");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, a, "seat"), "already");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, b, "seat"), "saved");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, d, "seat"), "full");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, d, "waitlist"), "saved");
    assert.equal(await ops.placeInBatchRecord(P.otherCounsellor, batch, d, "remove"), "not_found", "only someone who may work on the case");
    assert.equal((await ops.saveBatchRecord({ ...base, actorId: P.dmManager, batchId: batch, capacity: 1, revision: 1 })).outcome, "capacity", "capacity cannot drop below seats taken");
    assert.equal((await ops.saveBatchRecord({ ...base, actorId: P.founder, batchId: batch, capacity: 3, revision: 0 })).outcome, "conflict");

    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, d, "promote"), "full");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, a, "remove"), "saved");
    assert.equal(await ops.placeInBatchRecord(P.dmCounsellor, batch, d, "promote"), "saved");
    const view = (await ops.caseOperations(P.dmCounsellor, d)).batches.find((row) => row.id === batch);
    assert.deepEqual([view?.state, view?.seated, view?.waitlisted], ["seated", 2, 0]);

    // Seats are counted under a row lock: ten people seating at once never overfill the batch.
    const big = (await ops.saveBatchRecord({ ...base, actorId: P.dmManager, name: `${RUN} Rush`, capacity: 3 })).batchId as string;
    const rush = await Promise.all(Array.from({ length: 6 }, () => dmCase(P.dmCounsellor)));
    const outcomes = await Promise.all(rush.map((lead) => ops.placeInBatchRecord(P.dmCounsellor, big, lead, "seat")));
    assert.equal(outcomes.filter((outcome) => outcome === "saved").length, 3);
    assert.equal(outcomes.filter((outcome) => outcome === "full").length, 3);
  });

  test("live classes: website bookings take a seat; full, cancelled or past sessions are kept and flagged for review", async () => {
    const at = (hours: number) => new Date(Date.now() + hours * 3600000).toISOString();
    assert.equal((await ops.saveLiveClassRecord(P.dmCounsellor, "dm", at(48), "online", 1)).outcome, "forbidden");
    assert.equal((await ops.saveLiveClassRecord(P.dmManager, "dm", at(-1), "online", 1)).outcome, "past");
    const session = (await ops.saveLiveClassRecord(P.dmManager, "dm", at(48 + (n % 24)), "online", 1)).sessionId as string;
    assert.ok(session);

    const first = await dmCase(null, { liveClassSessionId: session });
    const second = await dmCase(null, { liveClassSessionId: session });
    const states = await c.query<{ lead_id: string; state: string }>(`select lead_id::text, state from live_class_bookings where session_id = $1::uuid`, [session]);
    assert.equal(states.find((row) => row.lead_id === first)?.state, "booked");
    assert.equal(states.find((row) => row.lead_id === second)?.state, "over_capacity");
    const flags = await c.query<{ id: string; needs_review: boolean }>(`select id::text, needs_review from leads where id = any($1::uuid[])`, [[first, second]]);
    assert.equal(flags.find((row) => row.id === first)?.needs_review, false);
    assert.equal(flags.find((row) => row.id === second)?.needs_review, true, "a booking that could not be honoured is flagged, not dropped");

    assert.equal(await ops.cancelLiveClassRecord(P.dmCounsellor, session), "not_found");
    assert.equal(await ops.cancelLiveClassRecord(P.dmManager, session), "cancelled");
    const late = await dmCase(null, { liveClassSessionId: session });
    const [lateState] = await c.query<{ state: string }>(`select state from live_class_bookings where session_id = $1::uuid and lead_id = $2::uuid`, [session, late]);
    assert.equal(lateState.state, "session_closed");
  });

  test("the website schedule: counted seats, the intake banner from the next batch with seats, no personal data", async () => {
    const program = "performance-marketing";
    const full = (await ops.saveBatchRecord({ actorId: P.dmManager, batchId: null, team: "dm", program, name: `${RUN} Full`, startsOn: inDays(10), endsOn: null, closesOn: null, mode: "online", capacity: 1, accepting: true, revision: 0 })).batchId as string;
    const next = (await ops.saveBatchRecord({ actorId: P.dmManager, batchId: null, team: "dm", program, name: `${RUN} Next`, startsOn: inDays(40), endsOn: null, closesOn: inDays(35), mode: "online", capacity: 20, accepting: true, revision: 0 })).batchId as string;
    await ops.saveBatchRecord({ actorId: P.dmManager, batchId: null, team: "dm", program, name: `${RUN} Paused`, startsOn: inDays(20), endsOn: null, closesOn: null, mode: "online", capacity: 20, accepting: false, revision: 0 });
    const student = await dmCase(P.dmCounsellor);
    await ops.placeInBatchRecord(P.dmCounsellor, full, student, "seat");

    const schedule = await ops.publicSchedule("dm");
    const listed = schedule.batches.filter((batch) => batch.name.startsWith(RUN));
    assert.deepEqual(listed.find((batch) => batch.id === full)?.seatsLeft, 0);
    assert.deepEqual(listed.find((batch) => batch.id === next)?.seatsLeft, 20);
    assert.ok(!listed.some((batch) => batch.name.endsWith("Paused")), "a batch not accepting applications is not shown");
    const banner = schedule.intakes.find((intakeRow) => intakeRow.program === program);
    assert.ok(banner && banner.startsOn <= inDays(40) && banner.seatsLeft > 0, "the banner never points at a full batch");

    const text = JSON.stringify(schedule);
    assert.ok(!text.includes(RUN + " Student") && !/\+91\d{6,}/.test(text) && !text.includes("@"), "no names, phones or emails");
    assert.deepEqual((await ops.publicSchedule("sa")).batches.filter((batch) => batch.name.startsWith(RUN)), [], "each team's schedule is its own");
  });
});
