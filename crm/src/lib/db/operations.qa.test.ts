import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { before, describe, test } from "node:test";
import { assertTestDatabase } from "@/lib/db/local";

/**
 * Fees and payments (decisions Q27-Q30, D34, D52-D59, F01, F11, F12): the agreed fee per case from ₹0 with no cap; one Token
 * Deposit and one Complete Payment per case; a payment saved once per ID; unique references; corrections kept with their
 * history; voiding by Managers and Founders only; refunds and discounts as adjustments; Insights totals that agree.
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

describe("fees and payments", { skip: !enabled }, () => {
  type Ops = typeof import("@/lib/db/operations");
  type Client = typeof import("@/lib/db/client");
  type Intake = typeof import("@/lib/db/intake");
  type Writes = typeof import("@/lib/db/writes");
  type Data = typeof import("@/lib/crm/data");
  let ops: Ops;
  let c: Client;
  let intake: Intake;
  let w: Writes;
  let data: Data;
  const P = { founder: "", dmManager: "", dmCounsellor: "", otherCounsellor: "", saManager: "" };

  async function person(role: string, team: string | null) {
    const id = randomUUID();
    await c.query(`insert into profiles (id, name, email, crm_role) values ($1::uuid, $2, $3, $4)`, [id, `${role} ${RUN}`, `${id.slice(0, 8)}-${RUN.toLowerCase()}@ops-qa.example.com`, role]);
    for (const t of team ? [team] : ["dm", "sa"]) await c.query(`insert into profile_teams (profile_id, team_id) values ($1::uuid, $2)`, [id, t]);
    return id;
  }
  async function dmCase(owner: string | null) {
    const result = await intake.ingestSubmission({ site: "dm", submissionId: randomUUID(), formId: "demo-dialog", intent: "free_demo", contact: { name: `${RUN} Student ${(n += 1)}`, phone: phone(), email: `s${n}-${RUN.toLowerCase()}@example.test` } });
    if (owner) await c.query(`update leads set assigned_to = $2::uuid where id = $1::uuid`, [result.leadId, owner]);
    return result.leadId;
  }
  const pay = (actorId: string, leadId: string, kind: string, amountPaise: number, reference = "") => ({ actorId, paymentId: randomUUID(), leadId, kind, amountPaise, paidOn: inDays(-1), reference });

  before(async () => {
    ops = await import("@/lib/db/operations");
    c = await import("@/lib/db/client");
    intake = await import("@/lib/db/intake");
    w = await import("@/lib/db/writes");
    data = await import("@/lib/crm/data");
    P.founder = await person("founder", null);
    P.dmManager = await person("sales_manager", "dm");
    P.dmCounsellor = await person("sales_associate", "dm");
    P.otherCounsellor = await person("sales_associate", "dm");
    P.saManager = await person("sales_manager", "sa");
  });

  test("the agreed fee: per case, ₹0 allowed, no cap, negative refused, revisioned and in the timeline (Q27, D54)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    assert.equal(await ops.setCaseFeeRecord(P.dmCounsellor, lead, 0, 0), "saved", "a free place");
    assert.equal(await ops.setCaseFeeRecord(P.dmCounsellor, lead, 0, 1), "unchanged");
    assert.equal(await ops.setCaseFeeRecord(P.dmCounsellor, lead, -100, 1), "amount");
    assert.equal(await ops.setCaseFeeRecord(P.dmCounsellor, lead, 50_000_000_00, 1), "saved", "₹5 crore: there is no fixed cap");
    assert.equal(await ops.setCaseFeeRecord(P.founder, lead, 4_500_000, 1), "conflict", "a stale revision cannot overwrite the fee");
    assert.equal(await ops.setCaseFeeRecord(P.otherCounsellor, lead, 1, 2), "not_found", "a Counsellor who does not own the case changes nothing");
    assert.equal(await ops.setCaseFeeRecord(P.dmManager, lead, 4_500_000, 2), "saved", "a Manager works on the team's cases (Q03)");
    const history = await c.query<{ previous_value: string | null; new_value: string }>(`select previous_value, new_value from lead_activities where lead_id = $1::uuid and activity_type = 'fee_agreed' order by created_at`, [lead]);
    assert.deepEqual(history.map((row) => row.new_value), ["0", "5000000000", "4500000"]);
  });

  test("one Token Deposit and one Complete Payment per case, each saved once per ID (D55, F11)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    await ops.setCaseFeeRecord(P.dmCounsellor, lead, 4_000_000, 0);
    const deposit = pay(P.dmCounsellor, lead, "token_deposit", 1_000_000);
    assert.equal(await ops.recordCasePaymentRecord(deposit), "saved");
    assert.equal(await ops.recordCasePaymentRecord(deposit), "duplicate", "pressing Save twice, or a retry, records it once");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "token_deposit", 500_000)), "kind_taken", "a reopened sheet cannot add a second deposit");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "instalment", 500_000)), "kind", "no instalments");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "refund", 500_000)), "kind", "a refund is not a payment kind");
    assert.equal(await ops.recordCasePaymentRecord({ ...pay(P.dmCounsellor, lead, "complete_payment", 1), paidOn: inDays(3) }), "date");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.otherCounsellor, lead, "complete_payment", 1)), "not_found");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "complete_payment", 3_000_000)), "saved");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "complete_payment", 1)), "kind_taken");
    const view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.paidPaise, 4_000_000);
    assert.equal(view.balancePaise, 0);
  });

  test("a UTR is optional, but never on two live payments, and the warning names no case (D56)", async () => {
    const dm = await dmCase(P.dmCounsellor);
    const other = await dmCase(P.otherCounsellor);
    const utr = `UTR${RUN}`;
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, dm, "token_deposit", 100_000, utr)), "saved");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.otherCounsellor, other, "token_deposit", 100_000, utr.toLowerCase())), "reference", "compared without case");
    assert.equal(await ops.recordCasePaymentRecord(pay(P.otherCounsellor, other, "token_deposit", 100_000)), "saved", "no reference is fine");
  });

  test("a payment is corrected, not entered twice; the previous and new values are kept (F11)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    const deposit = pay(P.dmCounsellor, lead, "token_deposit", 1_000_000, `UTR-C-${RUN}`);
    await ops.recordCasePaymentRecord(deposit);
    const version = (await ops.caseOperations(P.dmCounsellor, lead)).payments[0].version;
    const correct = { actorId: P.dmCounsellor, paymentId: deposit.paymentId, kind: "token_deposit", amountPaise: 1_200_000, paidOn: inDays(-2), reference: `UTR-C-${RUN}`, expectedVersion: version };
    assert.equal(await ops.correctCasePaymentRecord({ ...correct, actorId: P.otherCounsellor }), "not_found");
    assert.equal(await ops.correctCasePaymentRecord(correct), "saved");
    assert.equal(await ops.correctCasePaymentRecord(correct), "conflict", "the version it was made from has moved on");
    const view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.payments[0].amountPaise, 1_200_000);
    assert.equal(view.payments[0].changes.length, 1);
    assert.equal(Number(view.payments[0].changes[0].old.amount_paise), 1_000_000);
    assert.equal(Number(view.payments[0].changes[0].new.amount_paise), 1_200_000);
    await assert.rejects(c.query(`update case_payments set amount_paise = 1 where id = $1::uuid`, [deposit.paymentId]), /CRM_APPEND_ONLY/, "only through the logged correction");
    await assert.rejects(c.query(`delete from case_payments where id = $1::uuid`, [deposit.paymentId]), /CRM_APPEND_ONLY/);
  });

  test("only Managers and Founders void, with a reason; a Counsellor owner cannot; the ledger keeps it (Q28, D58)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    const deposit = pay(P.dmCounsellor, lead, "token_deposit", 1_000_000);
    await ops.recordCasePaymentRecord(deposit);
    assert.equal(await ops.voidCasePaymentRecord(P.dmCounsellor, deposit.paymentId, "Entered twice"), "forbidden");
    assert.equal(await ops.voidCasePaymentRecord(P.saManager, deposit.paymentId, "Entered twice"), "not_found", "another team's Manager");
    assert.equal(await ops.voidCasePaymentRecord(P.dmManager, deposit.paymentId, "x"), "reason");
    assert.equal(await ops.voidCasePaymentRecord(P.dmManager, deposit.paymentId, "Entered on the wrong case"), "voided");
    assert.equal(await ops.voidCasePaymentRecord(P.founder, deposit.paymentId, "Again"), "already");
    const view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.payments.length, 1, "a voided payment stays in the ledger");
    assert.equal(view.paidPaise, 0);
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "token_deposit", 900_000)), "saved", "after a void, the kind is free again");
  });

  test("a Manager cannot void or record on a Founder's case (Q04)", async () => {
    const lead = await dmCase(P.founder);
    assert.equal(await ops.recordCasePaymentRecord(pay(P.dmManager, lead, "token_deposit", 100_000)), "not_found");
    const deposit = pay(P.founder, lead, "token_deposit", 100_000);
    assert.equal(await ops.recordCasePaymentRecord(deposit), "saved");
    assert.equal(await ops.voidCasePaymentRecord(P.dmManager, deposit.paymentId, "Not allowed"), "not_found");
  });

  test("refunds and discounts are adjustments: they change the balance and are voided only by Managers or Founders (Q28)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    await ops.setCaseFeeRecord(P.dmCounsellor, lead, 5_000_000, 0);
    await ops.recordCasePaymentRecord(pay(P.dmCounsellor, lead, "token_deposit", 2_000_000));
    const discount = { actorId: P.dmCounsellor, adjustmentId: randomUUID(), leadId: lead, kind: "discount", amountPaise: 500_000, onDate: inDays(0), note: "Sibling discount" };
    assert.equal(await ops.recordAdjustmentRecord(discount), "saved");
    assert.equal(await ops.recordAdjustmentRecord(discount), "duplicate");
    const refund = { ...discount, adjustmentId: randomUUID(), kind: "refund", amountPaise: 300_000, note: "Overcharged" };
    assert.equal(await ops.recordAdjustmentRecord(refund), "saved");
    assert.equal(await ops.recordAdjustmentRecord({ ...refund, adjustmentId: randomUUID(), kind: "cashback" }), "kind");
    let view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.balancePaise, 5_000_000 - 500_000 - 2_000_000 + 300_000);
    assert.equal(await ops.voidAdjustmentRecord(P.dmCounsellor, refund.adjustmentId, "Wrong amount"), "forbidden");
    assert.equal(await ops.voidAdjustmentRecord(P.dmManager, refund.adjustmentId, "Wrong amount"), "voided");
    view = await ops.caseOperations(P.dmCounsellor, lead);
    assert.equal(view.refundsPaise, 0);
    assert.equal(view.adjustments.length, 2);
  });

  test("Undo can't move an Enrolled case back while a payment stands; a voided one doesn't block it (D34, F01)", async () => {
    const lead = await dmCase(P.dmCounsellor);
    const actor = { id: P.dmCounsellor };
    const before = (await c.query<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [lead]))[0].v;
    const won = await w.changeStatusRecord({ leadId: lead, actor, status: "won", note: "", closedAt: null, lostReason: "", expectedVersion: before, stageKey: "enrolled" });
    const deposit = pay(P.dmCounsellor, lead, "token_deposit", 100_000);
    await ops.recordCasePaymentRecord(deposit);
    const now = (await c.query<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [lead]))[0].v;
    await assert.rejects(
      w.changeStatusRecord({ leadId: lead, actor, status: won.previous.status, note: "[undo]", closedAt: null, lostReason: "", expectedVersion: now, forbidPaid: true }),
      /payment/,
    );
    await ops.voidCasePaymentRecord(P.dmManager, deposit.paymentId, "Recorded by mistake");
    const undone = await w.changeStatusRecord({ leadId: lead, actor, status: won.previous.status, note: "[undo]", closedAt: null, lostReason: "", expectedVersion: now, forbidPaid: true });
    assert.ok(undone.version);
  });

  test("Insights: active totals agree; closed cases and payments without a fee are kept apart (Q30, F12)", async () => {
    const reviewer = await person("founder", null);
    const open = await dmCase(reviewer);
    await ops.setCaseFeeRecord(reviewer, open, 4_000_000, 0);
    await ops.recordCasePaymentRecord(pay(reviewer, open, "token_deposit", 1_000_000));
    const closed = await dmCase(reviewer);
    await ops.setCaseFeeRecord(reviewer, closed, 2_000_000, 0);
    const v = (await c.query<{ v: string }>(`select updated_at::text as v from leads where id = $1::uuid`, [closed]))[0].v;
    await w.changeStatusRecord({ leadId: closed, actor: { id: reviewer }, status: "lost", note: "", closedAt: null, lostReason: "Fees too high", expectedVersion: v, stageKey: "not_enrolled" });
    const unfeed = await dmCase(reviewer);
    await ops.recordCasePaymentRecord(pay(reviewer, unfeed, "token_deposit", 250_000));
    const report = await data.pipelineReport("mine", reviewer, "dm");
    assert.deepEqual(report.fees.active, { cases: 1, agreed: 4_000_000, received: 1_000_000, outstanding: 3_000_000, overpaid: 0 });
    assert.equal(report.fees.active.agreed - report.fees.active.received, report.fees.active.outstanding - report.fees.active.overpaid);
    assert.deepEqual(report.fees.closed, { cases: 1, agreed: 2_000_000, received: 0, outstanding: 2_000_000, overpaid: 0 }, "a closed case's unpaid balance is not outstanding");
    assert.deepEqual(report.fees.noFee, { cases: 1, received: 250_000 });
  });
});
