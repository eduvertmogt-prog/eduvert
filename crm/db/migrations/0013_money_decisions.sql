-- EduVert decisions (Dec 2026), part 5: fees and payments.
--
-- Agreed fee (Q27, D52, D54): per case, any amount from ₹0 (a free place) upward, with no fixed cap. Amounts are paise.
-- Payments (Q28, D55, D56, D58, F11): exactly two kinds, at most one of each per case while not voided: one Token Deposit and
--   one Complete Payment. A UTR or reference is optional; when given, it must not already be on another payment that is not
--   voided (the warning never names another workspace's case). The screen chooses each payment's ID, so pressing Save twice
--   or retrying records it once. Whoever may record a payment may also correct it; every correction keeps the previous and
--   new values, who and when (case_payment_changes). Only Managers and Founders may void a payment, with a reason.
--   Nothing in the ledger is ever deleted.
-- Refunds and discounts (Q28) are adjustments of their own (case_adjustments), never payment kinds.
--   Balance = agreed fee - discounts - payments + refunds.
-- Undo (D34, F01): an Enrolled case with a payment that is not voided is never moved back by an Undo.

alter type public.activity_type add value if not exists 'payment_corrected';
alter type public.activity_type add value if not exists 'adjustment_recorded';
alter type public.activity_type add value if not exists 'adjustment_voided';

/* Agreed fee ---------------------------------------------------------------------------------------------------- */

alter table public.case_fees alter column agreed_paise type bigint;
alter table public.case_fees drop constraint if exists case_fees_agreed_paise_check;
alter table public.case_fees add constraint case_fees_agreed_paise_check check (agreed_paise >= 0);

create or replace function public.crm_set_case_fee(p_actor uuid, p_lead uuid, p_agreed bigint, p_revision integer)
returns text
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_fee public.case_fees%rowtype;
begin
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if p_agreed is null or p_agreed < 0 then return 'amount'; end if;
  select * into v_fee from public.case_fees where lead_id = p_lead;
  if coalesce(v_fee.revision, 0) <> coalesce(p_revision, 0) then return 'conflict'; end if;
  if v_fee.agreed_paise is not distinct from p_agreed then return 'unchanged'; end if;
  insert into public.case_fees (lead_id, agreed_paise, set_by) values (p_lead, p_agreed, p_actor)
  on conflict (lead_id) do update set agreed_paise = excluded.agreed_paise, set_by = excluded.set_by, set_at = now(),
    revision = public.case_fees.revision + 1;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
  values (p_lead, p_actor, 'fee_agreed', v_fee.agreed_paise::text, p_agreed::text);
  return 'saved';
end;
$$;
drop function if exists public.crm_set_case_fee(uuid, uuid, integer, integer);

/* Payments ------------------------------------------------------------------------------------------------------ */

drop trigger if exists case_payments_guard on public.case_payments;
alter table public.case_payments alter column amount_paise type bigint;
alter table public.case_payments drop constraint if exists case_payments_amount_paise_check;
alter table public.case_payments add constraint case_payments_amount_paise_check check (amount_paise > 0);
alter table public.case_payments drop constraint if exists case_payments_kind_check;
-- Earlier kinds become the two EduVert kinds. Where that would leave two live payments of one kind on a case, the later ones
-- are voided with a reason (staging data only; nothing is deleted).
update public.case_payments set kind = case kind when 'deposit' then 'token_deposit' when 'instalment' then 'complete_payment' else kind end;
update public.case_payments p set voided_at = now(), voided_by = p.recorded_by,
  void_reason = 'Only one payment of each kind is kept per case (Dec 2026 rule).'
where p.voided_at is null and exists (
  select 1 from public.case_payments o where o.lead_id = p.lead_id and o.kind = p.kind and o.voided_at is null
    and (o.recorded_at, o.id) < (p.recorded_at, p.id)
);
alter table public.case_payments add constraint case_payments_kind_check check (kind in ('token_deposit', 'complete_payment'));
create unique index if not exists case_payments_one_kind_idx on public.case_payments (lead_id, kind) where voided_at is null;
-- A reference may be on one live payment only (compared without case or spaces).
create unique index if not exists case_payments_reference_idx on public.case_payments (lower(reference)) where reference is not null and voided_at is null;
alter table public.case_payments add column if not exists updated_at timestamptz;

create table if not exists public.case_payment_changes (
  id bigint generated always as identity primary key,
  payment_id uuid not null references public.case_payments (id),
  changed_by uuid not null references public.profiles (id),
  changed_at timestamptz not null default now(),
  old_values jsonb not null,
  new_values jsonb not null
);
create index if not exists case_payment_changes_payment_idx on public.case_payment_changes (payment_id, changed_at);
drop trigger if exists case_payment_changes_append_only on public.case_payment_changes;
create trigger case_payment_changes_append_only before update or delete on public.case_payment_changes for each row execute function public.crm_append_only();

-- Payments are never deleted. A voided one never changes again. Any other change must come with its record in
-- case_payment_changes, written by crm_correct_case_payment in the same transaction (it sets crm.payment_change).
create or replace function public.crm_payment_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then raise exception 'CRM_APPEND_ONLY: payments are voided, never deleted'; end if;
  if old.voided_at is not null then raise exception 'CRM_APPEND_ONLY: a voided payment cannot change'; end if;
  if (new.id, new.lead_id, new.recorded_by, new.recorded_at) is distinct from (old.id, old.lead_id, old.recorded_by, old.recorded_at) then
    raise exception 'CRM_APPEND_ONLY: a payment keeps its case and who recorded it';
  end if;
  if (new.kind, new.amount_paise, new.paid_on, new.reference) is distinct from (old.kind, old.amount_paise, old.paid_on, old.reference)
     and coalesce(current_setting('crm.payment_change', true), '') <> old.id::text then
    raise exception 'CRM_APPEND_ONLY: payments are corrected through crm_correct_case_payment';
  end if;
  return new;
end;
$$;
create trigger case_payments_guard before update or delete on public.case_payments for each row execute function public.crm_payment_guard();

-- The case's payment of a kind that is not voided, if any.
create or replace function public.crm_live_payment(p_lead uuid, p_kind text)
returns uuid
language sql
stable
as $$ select id from public.case_payments where lead_id = p_lead and kind = p_kind and voided_at is null limit 1 $$;

drop function if exists public.crm_record_case_payment(uuid, uuid, uuid, text, integer, date, text);
create or replace function public.crm_record_case_payment(p_actor uuid, p_id uuid, p_lead uuid, p_kind text, p_amount bigint, p_paid_on date, p_reference text)
returns text
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_reference text := nullif(regexp_replace(btrim(coalesce(p_reference, '')), '\s+', '', 'g'), '');
  v_existing public.case_payments%rowtype;
begin
  -- The same payment ID again (a second press, a retry): recorded once.
  select * into v_existing from public.case_payments where id = p_id;
  if found then return case when v_existing.lead_id = p_lead then 'duplicate' else 'not_found' end; end if;
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if p_kind not in ('token_deposit', 'complete_payment') then return 'kind'; end if;
  if p_amount is null or p_amount <= 0 then return 'amount'; end if;
  if p_paid_on is null or p_paid_on > (now() at time zone 'Asia/Kolkata')::date then return 'date'; end if;
  if v_reference is not null and length(v_reference) not between 2 and 80 then return 'reference_invalid'; end if;
  -- One of each kind (D55): a second one is corrected, not added.
  if public.crm_live_payment(p_lead, p_kind) is not null then return 'kind_taken'; end if;
  if v_reference is not null and exists (select 1 from public.case_payments where lower(reference) = lower(v_reference) and voided_at is null) then
    return 'reference';
  end if;
  insert into public.case_payments (id, lead_id, kind, amount_paise, paid_on, reference, recorded_by)
  values (p_id, p_lead, p_kind, p_amount, p_paid_on, v_reference, p_actor);
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (p_lead, p_actor, 'payment_recorded', (p_amount / 100.0)::text, p_kind);
  return 'saved';
end;
$$;

-- Correct a payment's kind, amount, date or reference. Same people as recording one. The previous and new values are kept.
create or replace function public.crm_correct_case_payment(p_actor uuid, p_payment uuid, p_kind text, p_amount bigint, p_paid_on date, p_reference text, p_expected timestamptz)
returns text
language plpgsql
as $$
declare
  v_payment public.case_payments%rowtype;
  v_lead public.leads%rowtype;
  v_reference text := nullif(regexp_replace(btrim(coalesce(p_reference, '')), '\s+', '', 'g'), '');
begin
  select * into v_payment from public.case_payments where id = p_payment for update;
  if not found then return 'not_found'; end if;
  select * into v_lead from public.leads where id = v_payment.lead_id for update;
  if not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if v_payment.voided_at is not null then return 'voided'; end if;
  if p_expected is not null and coalesce(v_payment.updated_at, v_payment.recorded_at) <> p_expected then return 'conflict'; end if;
  if p_kind not in ('token_deposit', 'complete_payment') then return 'kind'; end if;
  if p_amount is null or p_amount <= 0 then return 'amount'; end if;
  if p_paid_on is null or p_paid_on > (now() at time zone 'Asia/Kolkata')::date then return 'date'; end if;
  if v_reference is not null and length(v_reference) not between 2 and 80 then return 'reference_invalid'; end if;
  if (p_kind, p_amount, p_paid_on, v_reference) is not distinct from (v_payment.kind, v_payment.amount_paise, v_payment.paid_on, v_payment.reference) then
    return 'unchanged';
  end if;
  if p_kind <> v_payment.kind and public.crm_live_payment(v_payment.lead_id, p_kind) is not null then return 'kind_taken'; end if;
  if v_reference is not null and exists (
    select 1 from public.case_payments where lower(reference) = lower(v_reference) and voided_at is null and id <> p_payment
  ) then
    return 'reference';
  end if;
  perform set_config('crm.payment_change', p_payment::text, true);
  update public.case_payments set kind = p_kind, amount_paise = p_amount, paid_on = p_paid_on, reference = v_reference, updated_at = now()
  where id = p_payment;
  perform set_config('crm.payment_change', '', true);
  insert into public.case_payment_changes (payment_id, changed_by, old_values, new_values)
  values (p_payment, p_actor,
    jsonb_build_object('kind', v_payment.kind, 'amount_paise', v_payment.amount_paise, 'paid_on', v_payment.paid_on, 'reference', v_payment.reference),
    jsonb_build_object('kind', p_kind, 'amount_paise', p_amount, 'paid_on', p_paid_on, 'reference', v_reference));
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
  values (v_payment.lead_id, p_actor, 'payment_corrected', (v_payment.amount_paise / 100.0)::text, (p_amount / 100.0)::text, p_kind);
  return 'saved';
end;
$$;

-- Only Managers and Founders void, with a reason, and never on a case they may not work on (a Manager and a Founder's case).
create or replace function public.crm_void_case_payment(p_actor uuid, p_payment uuid, p_reason text)
returns text
language plpgsql
as $$
declare
  v_payment public.case_payments%rowtype;
  v_lead public.leads%rowtype;
begin
  select * into v_payment from public.case_payments where id = p_payment for update;
  if not found then return 'not_found'; end if;
  select * into v_lead from public.leads where id = v_payment.lead_id;
  if not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if (select crm_role from public.profiles where id = p_actor) not in ('founder', 'sales_manager') then return 'forbidden'; end if;
  if v_payment.voided_at is not null then return 'already'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then return 'reason'; end if;
  update public.case_payments set voided_at = now(), voided_by = p_actor, void_reason = left(btrim(p_reason), 300) where id = p_payment;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (v_payment.lead_id, p_actor, 'payment_voided', (v_payment.amount_paise / 100.0)::text, left(btrim(p_reason), 300));
  return 'voided';
end;
$$;

/* Refunds and discounts ------------------------------------------------------------------------------------------- */

create table if not exists public.case_adjustments (
  id uuid primary key,
  lead_id uuid not null references public.leads (id),
  kind text not null check (kind in ('refund', 'discount')),
  amount_paise bigint not null check (amount_paise > 0),
  on_date date not null,
  note text not null check (length(btrim(note)) between 3 and 300),
  recorded_by uuid not null references public.profiles (id),
  recorded_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  void_reason text check (void_reason is null or length(btrim(void_reason)) between 3 and 300),
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index if not exists case_adjustments_lead_idx on public.case_adjustments (lead_id, on_date desc);

create or replace function public.crm_adjustment_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then raise exception 'CRM_APPEND_ONLY: adjustments are voided, never deleted'; end if;
  if old.voided_at is not null
     or (new.id, new.lead_id, new.kind, new.amount_paise, new.on_date, new.note, new.recorded_by, new.recorded_at)
        is distinct from (old.id, old.lead_id, old.kind, old.amount_paise, old.on_date, old.note, old.recorded_by, old.recorded_at) then
    raise exception 'CRM_APPEND_ONLY: an adjustment can only be voided, once';
  end if;
  return new;
end;
$$;
drop trigger if exists case_adjustments_guard on public.case_adjustments;
create trigger case_adjustments_guard before update or delete on public.case_adjustments for each row execute function public.crm_adjustment_guard();

create or replace function public.crm_record_adjustment(p_actor uuid, p_id uuid, p_lead uuid, p_kind text, p_amount bigint, p_on date, p_note text)
returns text
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_existing public.case_adjustments%rowtype;
begin
  select * into v_existing from public.case_adjustments where id = p_id;
  if found then return case when v_existing.lead_id = p_lead then 'duplicate' else 'not_found' end; end if;
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if p_kind not in ('refund', 'discount') then return 'kind'; end if;
  if p_amount is null or p_amount <= 0 then return 'amount'; end if;
  if p_on is null or p_on > (now() at time zone 'Asia/Kolkata')::date then return 'date'; end if;
  if length(btrim(coalesce(p_note, ''))) < 3 then return 'note'; end if;
  insert into public.case_adjustments (id, lead_id, kind, amount_paise, on_date, note, recorded_by)
  values (p_id, p_lead, p_kind, p_amount, p_on, left(btrim(p_note), 300), p_actor);
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (p_lead, p_actor, 'adjustment_recorded', (p_amount / 100.0)::text, p_kind || ': ' || left(btrim(p_note), 300));
  return 'saved';
end;
$$;

create or replace function public.crm_void_adjustment(p_actor uuid, p_adjustment uuid, p_reason text)
returns text
language plpgsql
as $$
declare
  v_adj public.case_adjustments%rowtype;
  v_lead public.leads%rowtype;
begin
  select * into v_adj from public.case_adjustments where id = p_adjustment for update;
  if not found then return 'not_found'; end if;
  select * into v_lead from public.leads where id = v_adj.lead_id;
  if not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if (select crm_role from public.profiles where id = p_actor) not in ('founder', 'sales_manager') then return 'forbidden'; end if;
  if v_adj.voided_at is not null then return 'already'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then return 'reason'; end if;
  update public.case_adjustments set voided_at = now(), voided_by = p_actor, void_reason = left(btrim(p_reason), 300) where id = p_adjustment;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (v_adj.lead_id, p_actor, 'adjustment_voided', (v_adj.amount_paise / 100.0)::text, v_adj.kind || ': ' || left(btrim(p_reason), 300));
  return 'voided';
end;
$$;

/* One case's money, and the totals Insights shows ------------------------------------------------------------ */

-- Per case: agreed fee, discounts, payments, refunds and the balance (agreed - discounts - payments + refunds).
create or replace view public.case_money as
select l.id as lead_id, l.team_id, l.status, l.assigned_to, l.created_at,
  f.agreed_paise,
  coalesce((select sum(a.amount_paise) from public.case_adjustments a where a.lead_id = l.id and a.kind = 'discount' and a.voided_at is null), 0)::bigint as discounts_paise,
  coalesce((select sum(p.amount_paise) from public.case_payments p where p.lead_id = l.id and p.voided_at is null), 0)::bigint as paid_paise,
  coalesce((select sum(a.amount_paise) from public.case_adjustments a where a.lead_id = l.id and a.kind = 'refund' and a.voided_at is null), 0)::bigint as refunds_paise
from public.leads l
left join public.case_fees f on f.lead_id = l.id;
