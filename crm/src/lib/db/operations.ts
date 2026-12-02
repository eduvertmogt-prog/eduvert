import { query } from "@/lib/db/client";

/**
 * Fees and payments on a case. Amounts are whole paise. Every rule (who may change what, one Token Deposit and one Complete
 * Payment per case, unique references, logged corrections, voiding by Managers and Founders only, refunds and discounts as
 * adjustments) is enforced by the SQL functions in migration 0013; these wrappers only pass values in and outcomes out.
 */

export type PaymentKind = "token_deposit" | "complete_payment";

export const PAYMENT_KINDS: { value: PaymentKind; label: string }[] = [
  { value: "token_deposit", label: "Token Deposit" },
  { value: "complete_payment", label: "Complete Payment" },
];

export function paymentKindLabel(kind: string): string {
  return PAYMENT_KINDS.find((item) => item.value === kind)?.label ?? (kind === "deposit" ? "Deposit" : kind === "instalment" ? "Instalment" : "Payment");
}

export type CasePaymentChange = { changedAt: string; changedBy: string | null; old: Record<string, unknown>; new: Record<string, unknown> };

export type CasePayment = {
  id: string;
  kind: PaymentKind;
  amountPaise: number;
  paidOn: string;
  reference: string | null;
  recordedBy: string | null;
  recordedAt: string;
  /** The version a correction must carry (last corrected, or recorded). */
  version: string;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
  changes: CasePaymentChange[];
};

export type CaseAdjustment = {
  id: string;
  kind: "refund" | "discount";
  amountPaise: number;
  onDate: string;
  note: string;
  recordedBy: string | null;
  recordedAt: string;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
};

export type CaseOperations = {
  fee: { agreedPaise: number; revision: number; setBy: string | null; setAt: string } | null;
  payments: CasePayment[];
  adjustments: CaseAdjustment[];
  /** Payments not voided. */
  paidPaise: number;
  /** Refunds and discounts not voided. */
  refundsPaise: number;
  discountsPaise: number;
  /** Agreed - discounts - payments + refunds; null with no agreed fee. Negative = paid more than agreed. */
  balancePaise: number | null;
};

const EMPTY: CaseOperations = { fee: null, payments: [], adjustments: [], paidPaise: 0, refundsPaise: 0, discountsPaise: 0, balancePaise: null };

/** Only drawn for someone with full access to the case; the SQL returns nothing otherwise. */
export async function caseOperations(viewerId: string, leadId: string): Promise<CaseOperations> {
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) return EMPTY;
  const rows = await query<{ ops: Record<string, unknown> | null }>(
    `with v as (select * from crm_viewer($1::uuid)),
       one as (
         select d.id, d.team_id from lead_directory d, v
         where d.id = $2::uuid and crm_access_level(v.id, v.team_full, v.team_summary, v.pool, d.assigned_to, d.status, v.teams, d.team_id) = 'full'
       ),
       m as (select * from case_money where lead_id = (select id from one))
     select case when not exists (select 1 from one) then null else json_build_object(
       'fee', (select json_build_object('agreedPaise', f.agreed_paise, 'revision', f.revision, 'setBy', p.name, 'setAt', f.set_at)
               from case_fees f left join profiles p on p.id = f.set_by where f.lead_id = (select id from one)),
       'payments', coalesce((select json_agg(json_build_object('id', c.id, 'kind', c.kind, 'amountPaise', c.amount_paise, 'paidOn', c.paid_on,
           'reference', c.reference, 'recordedBy', rp.name, 'recordedAt', c.recorded_at, 'version', coalesce(c.updated_at, c.recorded_at)::text,
           'voidedAt', c.voided_at, 'voidedBy', vp.name, 'voidReason', c.void_reason,
           'changes', coalesce((select json_agg(json_build_object('changedAt', h.changed_at, 'changedBy', hp.name, 'old', h.old_values, 'new', h.new_values) order by h.changed_at)
             from case_payment_changes h left join profiles hp on hp.id = h.changed_by where h.payment_id = c.id), '[]'::json))
           order by c.paid_on desc, c.recorded_at desc)
         from case_payments c left join profiles rp on rp.id = c.recorded_by left join profiles vp on vp.id = c.voided_by
         where c.lead_id = (select id from one)), '[]'::json),
       'adjustments', coalesce((select json_agg(json_build_object('id', a.id, 'kind', a.kind, 'amountPaise', a.amount_paise, 'onDate', a.on_date,
           'note', a.note, 'recordedBy', rp.name, 'recordedAt', a.recorded_at, 'voidedAt', a.voided_at, 'voidedBy', vp.name, 'voidReason', a.void_reason)
           order by a.on_date desc, a.recorded_at desc)
         from case_adjustments a left join profiles rp on rp.id = a.recorded_by left join profiles vp on vp.id = a.voided_by
         where a.lead_id = (select id from one)), '[]'::json),
       'paidPaise', (select paid_paise from m),
       'refundsPaise', (select refunds_paise from m),
       'discountsPaise', (select discounts_paise from m),
       'balancePaise', (select (agreed_paise - discounts_paise) - (paid_paise - refunds_paise) from m)
     ) end as ops`,
    [viewerId, leadId],
  );
  const ops = rows[0]?.ops;
  if (!ops) return EMPTY;
  const num = (value: unknown) => Number(value ?? 0);
  return {
    fee: ops.fee ? { ...(ops.fee as CaseOperations["fee"] & object), agreedPaise: num((ops.fee as Record<string, unknown>).agreedPaise) } : null,
    payments: ((ops.payments as CasePayment[]) ?? []).map((payment) => ({ ...payment, amountPaise: num(payment.amountPaise), changes: payment.changes ?? [] })),
    adjustments: ((ops.adjustments as CaseAdjustment[]) ?? []).map((item) => ({ ...item, amountPaise: num(item.amountPaise) })),
    paidPaise: num(ops.paidPaise),
    refundsPaise: num(ops.refundsPaise),
    discountsPaise: num(ops.discountsPaise),
    balancePaise: ops.balancePaise == null ? null : num(ops.balancePaise),
  };
}

export async function setCaseFeeRecord(actorId: string, leadId: string, agreedPaise: number, revision: number): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_set_case_fee($1::uuid, $2::uuid, $3::bigint, $4::int) as outcome`, [actorId, leadId, agreedPaise, revision]);
  return rows[0]?.outcome ?? "not_found";
}

export async function recordCasePaymentRecord(input: {
  actorId: string;
  paymentId: string;
  leadId: string;
  kind: string;
  amountPaise: number;
  paidOn: string;
  reference: string;
}): Promise<string> {
  const rows = await query<{ outcome: string }>(
    `select crm_record_case_payment($1::uuid, $2::uuid, $3::uuid, $4, $5::bigint, $6::date, $7) as outcome`,
    [input.actorId, input.paymentId, input.leadId, input.kind, input.amountPaise, input.paidOn, input.reference],
  );
  return rows[0]?.outcome ?? "not_found";
}

export async function correctCasePaymentRecord(input: {
  actorId: string;
  paymentId: string;
  kind: string;
  amountPaise: number;
  paidOn: string;
  reference: string;
  expectedVersion: string | null;
}): Promise<string> {
  const rows = await query<{ outcome: string }>(
    `select crm_correct_case_payment($1::uuid, $2::uuid, $3, $4::bigint, $5::date, $6, $7::timestamptz) as outcome`,
    [input.actorId, input.paymentId, input.kind, input.amountPaise, input.paidOn, input.reference, input.expectedVersion],
  );
  return rows[0]?.outcome ?? "not_found";
}

export async function voidCasePaymentRecord(actorId: string, paymentId: string, reason: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_void_case_payment($1::uuid, $2::uuid, $3) as outcome`, [actorId, paymentId, reason]);
  return rows[0]?.outcome ?? "not_found";
}

export async function recordAdjustmentRecord(input: { actorId: string; adjustmentId: string; leadId: string; kind: string; amountPaise: number; onDate: string; note: string }): Promise<string> {
  const rows = await query<{ outcome: string }>(
    `select crm_record_adjustment($1::uuid, $2::uuid, $3::uuid, $4, $5::bigint, $6::date, $7) as outcome`,
    [input.actorId, input.adjustmentId, input.leadId, input.kind, input.amountPaise, input.onDate, input.note],
  );
  return rows[0]?.outcome ?? "not_found";
}

export async function voidAdjustmentRecord(actorId: string, adjustmentId: string, reason: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_void_adjustment($1::uuid, $2::uuid, $3) as outcome`, [actorId, adjustmentId, reason]);
  return rows[0]?.outcome ?? "not_found";
}

/** Per case, for the CSV export: agreed fee, discounts, payments and refunds (paise), only for cases the person sees in full. */
export async function feeTotals(viewerId: string, leadIds: string[]): Promise<Map<string, { agreed: number | null; paid: number; refunds: number; discounts: number; balance: number | null }>> {
  if (!leadIds.length) return new Map();
  const rows = await query<{ id: string; agreed: string | null; paid: string; refunds: string; discounts: string }>(
    `with v as (select * from crm_viewer($1::uuid))
     select m.lead_id::text as id, m.agreed_paise::text as agreed, m.paid_paise::text as paid, m.refunds_paise::text as refunds, m.discounts_paise::text as discounts
     from case_money m join lead_directory d on d.id = m.lead_id cross join v
     where m.lead_id = any($2::uuid[])
       and crm_access_level(v.id, v.team_full, v.team_summary, v.pool, d.assigned_to, d.status, v.teams, d.team_id) = 'full'
       and (m.agreed_paise is not null or m.paid_paise > 0 or m.refunds_paise > 0 or m.discounts_paise > 0)`,
    [viewerId, leadIds],
  );
  return new Map(
    rows.map((row) => {
      const agreed = row.agreed == null ? null : Number(row.agreed);
      const paid = Number(row.paid);
      const refunds = Number(row.refunds);
      const discounts = Number(row.discounts);
      return [row.id, { agreed, paid, refunds, discounts, balance: agreed == null ? null : agreed - discounts - paid + refunds }];
    }),
  );
}
