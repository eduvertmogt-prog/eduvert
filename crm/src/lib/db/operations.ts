import { query } from "@/lib/db/client";

/**
 * Fees, batches and live classes: the operations EduVert ran in the old Admissions CRM. Amounts are whole paise.
 * Every rule (who may change what, capacity, the append-only payment ledger, revisions) is enforced by the SQL
 * functions in migration 0005; these wrappers only pass values in and outcomes out.
 */

export type CasePayment = {
  id: string;
  kind: "deposit" | "instalment";
  amountPaise: number;
  paidOn: string;
  reference: string | null;
  recordedBy: string | null;
  recordedAt: string;
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
};

export type CaseBatch = {
  id: string;
  program: string;
  name: string;
  startsOn: string;
  mode: string | null;
  capacity: number;
  seated: number;
  waitlisted: number;
  accepting: boolean;
  /** This case's place in the batch, if any. */
  state: "seated" | "waitlisted" | null;
};

export type CaseLiveClass = { sessionId: string; startsAt: string; mode: string; state: "booked" | "over_capacity" | "session_closed"; cancelled: boolean };

export type CaseOperations = {
  fee: { agreedPaise: number; revision: number; setBy: string | null; setAt: string } | null;
  payments: CasePayment[];
  /** Received = payments not voided. Balance = agreed - received (null with no agreed fee). */
  receivedPaise: number;
  balancePaise: number | null;
  batches: CaseBatch[];
  liveClasses: CaseLiveClass[];
};

const EMPTY: CaseOperations = { fee: null, payments: [], receivedPaise: 0, balancePaise: null, batches: [], liveClasses: [] };

/** Only drawn for someone with full access to the case; the SQL returns nothing otherwise. */
export async function caseOperations(viewerId: string, leadId: string): Promise<CaseOperations> {
  if (!/^[0-9a-f-]{36}$/i.test(leadId)) return EMPTY;
  const rows = await query<{ ops: CaseOperations | null }>(
    `with v as (select * from crm_viewer($1::uuid)),
       one as (
         select d.id, d.team_id from lead_directory d, v
         where d.id = $2::uuid and crm_access_level(v.id, v.team_full, v.team_summary, v.pool, d.assigned_to, d.status, v.teams, d.team_id) = 'full'
       ),
       paid as (select coalesce(sum(amount_paise) filter (where voided_at is null), 0)::bigint as received from case_payments where lead_id = (select id from one))
     select case when not exists (select 1 from one) then null else json_build_object(
       'fee', (select json_build_object('agreedPaise', f.agreed_paise, 'revision', f.revision, 'setBy', p.name, 'setAt', f.set_at)
               from case_fees f left join profiles p on p.id = f.set_by where f.lead_id = (select id from one)),
       'payments', coalesce((select json_agg(json_build_object('id', c.id, 'kind', c.kind, 'amountPaise', c.amount_paise, 'paidOn', c.paid_on,
           'reference', c.reference, 'recordedBy', rp.name, 'recordedAt', c.recorded_at, 'voidedAt', c.voided_at, 'voidedBy', vp.name,
           'voidReason', c.void_reason) order by c.paid_on desc, c.recorded_at desc)
         from case_payments c left join profiles rp on rp.id = c.recorded_by left join profiles vp on vp.id = c.voided_by
         where c.lead_id = (select id from one)), '[]'::json),
       'receivedPaise', (select received from paid),
       'balancePaise', (select f.agreed_paise - (select received from paid) from case_fees f where f.lead_id = (select id from one)),
       'batches', coalesce((select json_agg(json_build_object('id', b.id, 'program', b.program, 'name', b.name, 'startsOn', b.starts_on, 'mode', b.mode,
           'capacity', b.capacity,
           'seated', (select count(*) from batch_seats s where s.batch_id = b.id and s.state = 'seated'),
           'waitlisted', (select count(*) from batch_seats s where s.batch_id = b.id and s.state = 'waitlisted'),
           'accepting', b.accepting,
           'state', (select s.state from batch_seats s where s.batch_id = b.id and s.lead_id = (select id from one))) order by b.starts_on, b.name)
         from batches b
         where b.team_id = (select team_id from one)
           and (b.starts_on >= (now() at time zone 'Asia/Kolkata')::date - 60
                or exists (select 1 from batch_seats s where s.batch_id = b.id and s.lead_id = (select id from one)))), '[]'::json),
       'liveClasses', coalesce((select json_agg(json_build_object('sessionId', s.id, 'startsAt', s.starts_at, 'mode', s.mode, 'state', k.state,
           'cancelled', s.cancelled_at is not null) order by s.starts_at desc)
         from live_class_bookings k join live_class_sessions s on s.id = k.session_id where k.lead_id = (select id from one)), '[]'::json)
     ) end as ops`,
    [viewerId, leadId],
  );
  const ops = rows[0]?.ops;
  if (!ops) return EMPTY;
  return { ...ops, receivedPaise: Number(ops.receivedPaise), balancePaise: ops.balancePaise == null ? null : Number(ops.balancePaise) };
}

export async function setCaseFeeRecord(actorId: string, leadId: string, agreedPaise: number, revision: number): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_set_case_fee($1::uuid, $2::uuid, $3::int, $4::int) as outcome`, [actorId, leadId, agreedPaise, revision]);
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
    `select crm_record_case_payment($1::uuid, $2::uuid, $3::uuid, $4, $5::int, $6::date, $7) as outcome`,
    [input.actorId, input.paymentId, input.leadId, input.kind, input.amountPaise, input.paidOn, input.reference],
  );
  return rows[0]?.outcome ?? "not_found";
}

export async function voidCasePaymentRecord(actorId: string, paymentId: string, reason: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_void_case_payment($1::uuid, $2::uuid, $3) as outcome`, [actorId, paymentId, reason]);
  return rows[0]?.outcome ?? "not_found";
}

export async function placeInBatchRecord(actorId: string, batchId: string, leadId: string, action: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_place_in_batch($1::uuid, $2::uuid, $3::uuid, $4) as outcome`, [actorId, batchId, leadId, action]);
  return rows[0]?.outcome ?? "not_found";
}

/* Batches and live classes screens (a team's managers and Founders) --------------------------------------- */

export type BatchRow = {
  id: string;
  program: string;
  name: string;
  startsOn: string;
  endsOn: string | null;
  applicationsCloseOn: string | null;
  mode: string | null;
  capacity: number;
  accepting: boolean;
  revision: number;
  seats: { leadId: string; name: string; reference: string | null; state: "seated" | "waitlisted"; addedAt: string }[];
};

export type LiveClassRow = {
  id: string;
  startsAt: string;
  mode: string;
  capacity: number | null;
  cancelled: boolean;
  bookings: { leadId: string; name: string; state: string }[];
};

export async function teamOperations(viewerId: string, team: string): Promise<{ allowed: boolean; batches: BatchRow[]; liveClasses: LiveClassRow[] }> {
  const rows = await query<{ allowed: boolean; batches: BatchRow[]; live: LiveClassRow[] }>(
    `with ok as (select crm_in_team($1::uuid, $2) and crm_perm($1::uuid, 'team.assign') as allowed)
     select (select allowed from ok) as allowed,
       coalesce((select json_agg(json_build_object('id', b.id, 'program', b.program, 'name', b.name, 'startsOn', b.starts_on, 'endsOn', b.ends_on,
           'applicationsCloseOn', b.applications_close_on, 'mode', b.mode, 'capacity', b.capacity, 'accepting', b.accepting, 'revision', b.revision,
           'seats', coalesce((select json_agg(json_build_object('leadId', s.lead_id, 'name', coalesce(st.full_name, l.full_name, 'Unnamed'),
               'reference', l.reference, 'state', s.state, 'addedAt', s.added_at) order by s.state desc, s.added_at)
             from batch_seats s join leads l on l.id = s.lead_id left join students st on st.id = l.student_id
             where s.batch_id = b.id), '[]'::json)) order by b.starts_on desc, b.name)
         from batches b where b.team_id = $2 and (select allowed from ok)), '[]'::json) as batches,
       coalesce((select json_agg(json_build_object('id', s.id, 'startsAt', s.starts_at, 'mode', s.mode, 'capacity', s.capacity,
           'cancelled', s.cancelled_at is not null,
           'bookings', coalesce((select json_agg(json_build_object('leadId', k.lead_id, 'name', coalesce(l.full_name, 'Unnamed'), 'state', k.state) order by k.booked_at)
             from live_class_bookings k join leads l on l.id = k.lead_id where k.session_id = s.id), '[]'::json))
           order by s.starts_at)
         from live_class_sessions s where s.team_id = $2 and s.starts_at > now() - interval '14 days' and (select allowed from ok)), '[]'::json) as live`,
    [viewerId, team],
  );
  const row = rows[0];
  return { allowed: row?.allowed === true, batches: row?.batches ?? [], liveClasses: row?.live ?? [] };
}

export async function saveBatchRecord(input: {
  actorId: string;
  batchId: string | null;
  team: string;
  program: string;
  name: string;
  startsOn: string;
  endsOn: string | null;
  closesOn: string | null;
  mode: string | null;
  capacity: number;
  accepting: boolean;
  revision: number;
}): Promise<{ outcome: string; batchId: string | null }> {
  const rows = await query<{ o_outcome: string; o_batch: string | null }>(
    `select o_outcome, o_batch::text from crm_save_batch($1::uuid, $2::uuid, $3, $4, $5, $6::date, $7::date, $8::date, $9, $10::int, $11::boolean, $12::int)`,
    [input.actorId, input.batchId, input.team, input.program, input.name, input.startsOn, input.endsOn, input.closesOn, input.mode, input.capacity, input.accepting, input.revision],
  );
  return { outcome: rows[0]?.o_outcome ?? "not_found", batchId: rows[0]?.o_batch ?? null };
}

export async function saveLiveClassRecord(actorId: string, team: string, startsAt: string, mode: string, capacity: number | null) {
  const rows = await query<{ o_outcome: string; o_session: string | null }>(
    `select o_outcome, o_session::text from crm_save_live_class($1::uuid, $2, $3::timestamptz, $4, $5::int)`,
    [actorId, team, startsAt, mode, capacity],
  );
  return { outcome: rows[0]?.o_outcome ?? "forbidden", sessionId: rows[0]?.o_session ?? null };
}

export async function cancelLiveClassRecord(actorId: string, sessionId: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_cancel_live_class($1::uuid, $2::uuid) as outcome`, [actorId, sessionId]);
  return rows[0]?.outcome ?? "not_found";
}

/* The website schedule ----------------------------------------------------------------------------------- */

export type PublicSchedule = {
  generatedAt: string;
  batches: { id: string; program: string; name: string; startsOn: string; endsOn: string | null; applicationsCloseOn: string | null; mode: string | null; capacity: number; seatsLeft: number }[];
  liveClasses: { id: string; startsAt: string; mode: string; full: boolean }[];
  intakes: { program: string; startsOn: string; closesOn: string; seatsLeft: number }[];
};

export async function publicSchedule(team: string): Promise<PublicSchedule> {
  const rows = await query<{ schedule: PublicSchedule }>(`select crm_public_schedule($1) as schedule`, [team]);
  return rows[0].schedule;
}

/** Per case, for the CSV export: agreed fee and amount received (paise), only for cases the person sees in full. */
export async function feeTotals(viewerId: string, leadIds: string[]): Promise<Map<string, { agreed: number | null; received: number }>> {
  if (!leadIds.length) return new Map();
  const rows = await query<{ id: string; agreed: number | null; received: string }>(
    `with v as (select * from crm_viewer($1::uuid))
     select d.id::text, f.agreed_paise as agreed,
       coalesce((select sum(p.amount_paise) from case_payments p where p.lead_id = d.id and p.voided_at is null), 0)::text as received
     from lead_directory d cross join v left join case_fees f on f.lead_id = d.id
     where d.id = any($2::uuid[])
       and crm_access_level(v.id, v.team_full, v.team_summary, v.pool, d.assigned_to, d.status, v.teams, d.team_id) = 'full'
       and (f.lead_id is not null or exists (select 1 from case_payments p where p.lead_id = d.id))`,
    [viewerId, leadIds],
  );
  return new Map(rows.map((row) => [row.id, { agreed: row.agreed == null ? null : Number(row.agreed), received: Number(row.received) }]));
}
