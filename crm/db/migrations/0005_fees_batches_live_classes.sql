-- Operations ported from the old Admissions CRM: fees and payments, batches with seats and a waitlist, live-class sessions
-- and bookings, and the website schedule they feed.
--
-- Fees belong to a case (one student, one programme, one intake): an agreed fee, and a ledger of payments that are never
--   edited or deleted (a mistaken payment is voided, once, with a reason). Balance = agreed fee - payments not voided.
--   Recording a payment does not change the case's stage.
-- Batches belong to a team and a programme. Seats are limited by capacity; extra students wait on the waitlist and are
--   promoted when a seat frees. Edits carry a revision so two people cannot overwrite each other.
-- Live-class sessions may have a capacity (blank = unlimited, as before). A website booking takes its seat when the
--   enquiry is filed; a booking that arrives for a full, cancelled or past session is kept and flagged for review.
-- The website schedule (crm_public_schedule) is what the Digital Marketing site shows: batches that accept applications,
--   with their real seats left, upcoming live classes, and the intake banner derived from the next batch. No personal data.

alter type public.activity_type add value if not exists 'fee_agreed';
alter type public.activity_type add value if not exists 'payment_voided';
alter type public.activity_type add value if not exists 'batch_changed';
alter type public.activity_type add value if not exists 'live_class_booked';

/* Fees ------------------------------------------------------------------------------------------------------ */

create table if not exists public.case_fees (
  lead_id uuid primary key references public.leads (id),
  agreed_paise integer not null check (agreed_paise > 0 and agreed_paise <= 100000000),
  set_by uuid not null references public.profiles (id),
  set_at timestamptz not null default now(),
  revision integer not null default 1
);

create table if not exists public.case_payments (
  id uuid primary key,
  lead_id uuid not null references public.leads (id),
  kind text not null check (kind in ('deposit', 'instalment')),
  amount_paise integer not null check (amount_paise > 0 and amount_paise <= 100000000),
  paid_on date not null,
  reference text check (reference is null or length(reference) between 2 and 80),
  recorded_by uuid not null references public.profiles (id),
  recorded_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references public.profiles (id),
  void_reason text check (void_reason is null or length(btrim(void_reason)) between 3 and 300),
  check ((voided_at is null) = (voided_by is null) and (voided_at is null) = (void_reason is null))
);
create index if not exists case_payments_lead_idx on public.case_payments (lead_id, paid_on desc);

-- A payment is never changed, except to void it once.
create or replace function public.crm_payment_guard()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then raise exception 'CRM_APPEND_ONLY: payments are voided, never deleted'; end if;
  if old.voided_at is not null
     or (new.id, new.lead_id, new.kind, new.amount_paise, new.paid_on, new.reference, new.recorded_by, new.recorded_at)
        is distinct from (old.id, old.lead_id, old.kind, old.amount_paise, old.paid_on, old.reference, old.recorded_by, old.recorded_at) then
    raise exception 'CRM_APPEND_ONLY: a payment can only be voided, once';
  end if;
  return new;
end;
$$;
drop trigger if exists case_payments_guard on public.case_payments;
create trigger case_payments_guard before update or delete on public.case_payments for each row execute function public.crm_payment_guard();

-- The agreed fee for a case. p_revision is the revision the person saw (0 when there was none).
create or replace function public.crm_set_case_fee(p_actor uuid, p_lead uuid, p_agreed integer, p_revision integer)
returns text
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_fee public.case_fees%rowtype;
begin
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if p_agreed is null or p_agreed <= 0 or p_agreed > 100000000 then return 'amount'; end if;
  select * into v_fee from public.case_fees where lead_id = p_lead;
  if coalesce(v_fee.revision, 0) <> coalesce(p_revision, 0) then return 'conflict'; end if;
  insert into public.case_fees (lead_id, agreed_paise, set_by) values (p_lead, p_agreed, p_actor)
  on conflict (lead_id) do update set agreed_paise = excluded.agreed_paise, set_by = excluded.set_by, set_at = now(),
    revision = public.case_fees.revision + 1;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
  values (p_lead, p_actor, 'fee_agreed', v_fee.agreed_paise::text, p_agreed::text);
  return 'saved';
end;
$$;

-- Record a payment. p_id is chosen by the screen, so pressing Save twice records it once.
create or replace function public.crm_record_case_payment(p_actor uuid, p_id uuid, p_lead uuid, p_kind text, p_amount integer, p_paid_on date, p_reference text)
returns text
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
begin
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  if p_kind not in ('deposit', 'instalment') then return 'kind'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then return 'amount'; end if;
  if p_paid_on is null or p_paid_on > (now() at time zone 'Asia/Kolkata')::date then return 'date'; end if;
  if exists (select 1 from public.case_payments where id = p_id) then return 'duplicate'; end if;
  insert into public.case_payments (id, lead_id, kind, amount_paise, paid_on, reference, recorded_by)
  values (p_id, p_lead, p_kind, p_amount, p_paid_on, nullif(btrim(coalesce(p_reference, '')), ''), p_actor);
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (p_lead, p_actor, 'payment_recorded', (p_amount / 100.0)::text, p_kind);
  return 'saved';
end;
$$;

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
  if v_payment.voided_at is not null then return 'already'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then return 'reason'; end if;
  update public.case_payments set voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason) where id = p_payment;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (v_payment.lead_id, p_actor, 'payment_voided', (v_payment.amount_paise / 100.0)::text, btrim(p_reason));
  return 'voided';
end;
$$;

/* Batches ---------------------------------------------------------------------------------------------------- */

create table if not exists public.batches (
  id uuid primary key default gen_random_uuid(),
  team_id text not null references public.teams (id),
  program text not null check (program ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  name text not null check (length(btrim(name)) between 2 and 80),
  starts_on date not null,
  ends_on date check (ends_on is null or ends_on >= starts_on),
  applications_close_on date,
  mode text check (mode is null or mode in ('classroom', 'online', 'hybrid')),
  capacity integer not null check (capacity between 1 and 500),
  accepting boolean not null default true,
  revision integer not null default 1,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now()
);
create index if not exists batches_team_idx on public.batches (team_id, starts_on desc);

create table if not exists public.batch_seats (
  batch_id uuid not null references public.batches (id),
  lead_id uuid not null references public.leads (id),
  state text not null check (state in ('seated', 'waitlisted')),
  added_at timestamptz not null default now(),
  added_by uuid references public.profiles (id),
  primary key (batch_id, lead_id)
);
create index if not exists batch_seats_lead_idx on public.batch_seats (lead_id);

-- Create (p_batch null) or edit a batch. Managers and Founders of the team. Capacity cannot drop below seats taken.
create or replace function public.crm_save_batch(p_actor uuid, p_batch uuid, p_team text, p_program text, p_name text, p_starts date, p_ends date,
  p_closes date, p_mode text, p_capacity integer, p_accepting boolean, p_revision integer)
returns table (o_outcome text, o_batch uuid)
language plpgsql
as $$
declare
  v_batch public.batches%rowtype;
  v_seated integer;
begin
  if not (public.crm_in_team(p_actor, p_team) and public.crm_perm(p_actor, 'team.assign')) then
    return query select 'forbidden'::text, null::uuid; return;
  end if;
  if p_batch is null then
    insert into public.batches (team_id, program, name, starts_on, ends_on, applications_close_on, mode, capacity, accepting, created_by)
    values (p_team, p_program, btrim(p_name), p_starts, p_ends, p_closes, p_mode, p_capacity, p_accepting, p_actor) returning id into p_batch;
    return query select 'saved'::text, p_batch; return;
  end if;
  select * into v_batch from public.batches where id = p_batch and team_id = p_team for update;
  if not found then return query select 'not_found'::text, null::uuid; return; end if;
  if v_batch.revision <> p_revision then return query select 'conflict'::text, p_batch; return; end if;
  select count(*) into v_seated from public.batch_seats where batch_id = p_batch and state = 'seated';
  if p_capacity < v_seated then return query select 'capacity'::text, p_batch; return; end if;
  update public.batches set program = p_program, name = btrim(p_name), starts_on = p_starts, ends_on = p_ends, applications_close_on = p_closes,
    mode = p_mode, capacity = p_capacity, accepting = p_accepting, revision = revision + 1
  where id = p_batch;
  return query select 'saved'::text, p_batch;
end;
$$;

-- Seat, waitlist, promote or remove a case in a batch of its own team. Whoever may work on the case may do it.
create or replace function public.crm_place_in_batch(p_actor uuid, p_batch uuid, p_lead uuid, p_action text)
returns text
language plpgsql
as $$
declare
  v_batch public.batches%rowtype;
  v_lead public.leads%rowtype;
  v_state text;
  v_seated integer;
begin
  select * into v_batch from public.batches where id = p_batch for update;
  select * into v_lead from public.leads where id = p_lead;
  if v_batch.id is null or v_lead.id is null or v_lead.team_id <> v_batch.team_id
     or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then return 'not_found'; end if;
  select state into v_state from public.batch_seats where batch_id = p_batch and lead_id = p_lead;
  select count(*) into v_seated from public.batch_seats where batch_id = p_batch and state = 'seated';
  if p_action = 'seat' or p_action = 'promote' then
    if v_state = 'seated' then return 'already'; end if;
    if v_seated >= v_batch.capacity then return 'full'; end if;
    insert into public.batch_seats (batch_id, lead_id, state, added_by) values (p_batch, p_lead, 'seated', p_actor)
    on conflict (batch_id, lead_id) do update set state = 'seated';
  elsif p_action = 'waitlist' then
    if v_state is not null then return 'already'; end if;
    insert into public.batch_seats (batch_id, lead_id, state, added_by) values (p_batch, p_lead, 'waitlisted', p_actor);
  elsif p_action = 'remove' then
    if v_state is null then return 'already'; end if;
    delete from public.batch_seats where batch_id = p_batch and lead_id = p_lead;
  else
    return 'invalid';
  end if;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
  values (p_lead, p_actor, 'batch_changed', v_state, p_action || ': ' || v_batch.name);
  return 'saved';
end;
$$;

/* Live classes ---------------------------------------------------------------------------------------------- */

create table if not exists public.live_class_sessions (
  id uuid primary key default gen_random_uuid(),
  team_id text not null default 'dm' references public.teams (id),
  starts_at timestamptz not null,
  mode text not null check (mode in ('classroom', 'online')),
  capacity integer check (capacity is null or capacity between 1 and 500),
  cancelled_at timestamptz,
  created_by uuid references public.profiles (id),
  created_at timestamptz not null default now(),
  unique (team_id, starts_at, mode)
);

create table if not exists public.live_class_bookings (
  session_id uuid not null references public.live_class_sessions (id),
  lead_id uuid not null references public.leads (id),
  submission_id uuid references public.submissions (id),
  state text not null check (state in ('booked', 'over_capacity', 'session_closed')),
  booked_at timestamptz not null default now(),
  primary key (session_id, lead_id)
);

-- Takes a seat for a website booking. A booking that cannot be honoured is still kept, and the case is flagged.
create or replace function public.crm_book_live_class(p_session uuid, p_lead uuid, p_submission uuid)
returns text
language plpgsql
as $$
declare
  v_session public.live_class_sessions%rowtype;
  v_booked integer;
  v_state text;
begin
  select * into v_session from public.live_class_sessions where id = p_session for update;
  if not found then v_state := 'session_closed';
  elsif v_session.cancelled_at is not null or v_session.starts_at <= now() then v_state := 'session_closed';
  else
    select count(*) into v_booked from public.live_class_bookings where session_id = p_session and state = 'booked';
    v_state := case when v_session.capacity is null or v_booked < v_session.capacity then 'booked' else 'over_capacity' end;
  end if;
  if v_session.id is null then return v_state; end if;
  insert into public.live_class_bookings (session_id, lead_id, submission_id, state) values (p_session, p_lead, p_submission, v_state)
  on conflict (session_id, lead_id) do nothing;
  insert into public.lead_activities (lead_id, activity_type, new_value, note)
  values (p_lead, 'live_class_booked', v_state, to_char(v_session.starts_at at time zone 'Asia/Kolkata', 'Dy DD Mon, HH12:MI am') || ' · ' || v_session.mode);
  if v_state <> 'booked' then update public.leads set needs_review = true where id = p_lead; end if;
  return v_state;
end;
$$;

create or replace function public.crm_save_live_class(p_actor uuid, p_team text, p_starts timestamptz, p_mode text, p_capacity integer)
returns table (o_outcome text, o_session uuid)
language plpgsql
as $$
declare
  v_id uuid;
begin
  if not (public.crm_in_team(p_actor, p_team) and public.crm_perm(p_actor, 'team.assign')) then
    return query select 'forbidden'::text, null::uuid; return;
  end if;
  if p_starts <= now() then return query select 'past'::text, null::uuid; return; end if;
  insert into public.live_class_sessions (team_id, starts_at, mode, capacity, created_by) values (p_team, p_starts, p_mode, p_capacity, p_actor)
  on conflict (team_id, starts_at, mode) do nothing returning id into v_id;
  return query select case when v_id is null then 'exists' else 'saved' end, v_id;
end;
$$;

create or replace function public.crm_cancel_live_class(p_actor uuid, p_session uuid)
returns text
language plpgsql
as $$
declare
  v_session public.live_class_sessions%rowtype;
begin
  select * into v_session from public.live_class_sessions where id = p_session for update;
  if not found or not (public.crm_in_team(p_actor, v_session.team_id) and public.crm_perm(p_actor, 'team.assign')) then return 'not_found'; end if;
  if v_session.cancelled_at is not null then return 'already'; end if;
  update public.live_class_sessions set cancelled_at = now() where id = p_session;
  return 'cancelled';
end;
$$;

/* The website schedule -------------------------------------------------------------------------------------- */

-- What a website may show: no names, no contacts. Seats left are counted, never typed in.
create or replace function public.crm_public_schedule(p_team text)
returns jsonb
language sql
stable
as $$
  with open_batches as (
    select b.*, (select count(*) from public.batch_seats s where s.batch_id = b.id and s.state = 'seated')::int as seated
    from public.batches b
    where b.team_id = p_team and b.accepting and b.starts_on >= (now() at time zone 'Asia/Kolkata')::date
      and (b.applications_close_on is null or b.applications_close_on >= (now() at time zone 'Asia/Kolkata')::date)
  )
  select jsonb_build_object(
    'generatedAt', now(),
    'batches', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'program', program, 'name', name, 'startsOn', starts_on, 'endsOn', ends_on,
        'applicationsCloseOn', applications_close_on, 'mode', mode, 'capacity', capacity, 'seatsLeft', greatest(capacity - seated, 0)) order by starts_on, name)
      from open_batches), '[]'::jsonb),
    'liveClasses', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'startsAt', s.starts_at, 'mode', s.mode,
        'full', s.capacity is not null and (select count(*) from public.live_class_bookings k where k.session_id = s.id and k.state = 'booked') >= s.capacity)
        order by s.starts_at, s.mode)
      from public.live_class_sessions s where s.team_id = p_team and s.cancelled_at is null and s.starts_at > now()), '[]'::jsonb),
    -- The banner: the next batch of each programme that still has seats, with its real close date and seats left.
    'intakes', coalesce((select jsonb_agg(x order by x->>'startsOn') from (
        select distinct on (program) jsonb_build_object('program', program, 'startsOn', starts_on,
          'closesOn', coalesce(applications_close_on, starts_on), 'seatsLeft', capacity - seated) as x
        from open_batches where capacity > seated order by program, starts_on) i), '[]'::jsonb)
  )
$$;

CREATE OR REPLACE FUNCTION public.crm_ingest_submission(p jsonb)
 RETURNS TABLE(o_outcome text, o_submission uuid, o_lead uuid, o_reference text, o_contact uuid, o_student uuid)
 LANGUAGE plpgsql
AS $function$
declare
  v_site text := p->>'site';
  v_sid uuid := nullif(p->>'submission_id', '')::uuid;
  v_name text := btrim(coalesce(p#>>'{contact,name}', ''));
  v_phone text := nullif(btrim(coalesce(p#>>'{contact,phone}', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p#>>'{contact,email}', ''))), '');
  v_student_name text := nullif(btrim(coalesce(p#>>'{student,name}', '')), '');
  v_relationship text := coalesce(nullif(p#>>'{student,relationship}', ''), 'self');
  v_kind text := nullif(p#>>'{program,kind}', '');
  v_program text := nullif(p#>>'{program,slug}', '');
  v_label text := nullif(btrim(coalesce(p#>>'{program,label}', '')), '');
  v_intake text := nullif(btrim(coalesce(p->>'intake', '')), '');
  v_submitted timestamptz := coalesce(nullif(p->>'submitted_at', '')::timestamptz, now());
  v_channel text := coalesce(nullif(p->>'channel', ''), 'website');
  v_entered_by uuid := nullif(p->>'entered_by', '')::uuid;
  v_existing public.submissions%rowtype;
  v_phone_contact uuid;
  v_email_contact uuid;
  v_contact uuid;
  v_conflict boolean := false;
  v_other uuid;
  v_reason text;
  v_known public.contacts%rowtype;
  v_student uuid;
  v_lead uuid;
  v_reference text;
  v_outcome text;
  v_submission uuid;
begin
  -- Validation (the intake API validates first; this is the database's own guarantee).
  if v_site not in ('dm', 'sa') then raise exception 'CRM_INTAKE: site'; end if;
  if v_sid is null then raise exception 'CRM_INTAKE: submission_id'; end if;
  if length(v_name) not between 1 and 120 then raise exception 'CRM_INTAKE: contact name'; end if;
  -- A phone, a valid email, or both: an enquiry with only a valid email is accepted.
  if v_phone is null and v_email is null then raise exception 'CRM_INTAKE: contact phone or email'; end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'CRM_INTAKE: contact phone'; end if;
  if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'CRM_INTAKE: contact email'; end if;
  if v_relationship not in ('self', 'parent', 'guardian', 'sibling', 'other') then raise exception 'CRM_INTAKE: relationship'; end if;
  if v_kind is not null and v_kind not in ('course', 'destination') then raise exception 'CRM_INTAKE: program kind'; end if;
  if v_program is not null and v_program !~ '^[a-z0-9][a-z0-9-]{0,79}$' then raise exception 'CRM_INTAKE: program'; end if;
  if (v_kind is null) <> (v_program is null) then raise exception 'CRM_INTAKE: program kind and slug go together'; end if;
  if v_channel not in ('website', 'phone_call', 'walk_in', 'whatsapp', 'email', 'referral', 'event', 'other') then raise exception 'CRM_INTAKE: channel'; end if;
  if (v_channel = 'website') <> (v_entered_by is null) then raise exception 'CRM_INTAKE: website enquiries have no staff author; manual ones must'; end if;

  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- Serialise intakes for the same family (phone and email), so two near-simultaneous submissions cannot both create.
  if v_phone is not null then perform pg_advisory_xact_lock(hashtext('contact-phone:' || v_phone)); end if;
  if v_email is not null then perform pg_advisory_xact_lock(hashtext('contact-email:' || v_email)); end if;
  -- The same submission arriving twice at once: the second waits here and then finds the first.
  perform pg_advisory_xact_lock(hashtext('submission:' || v_site || ':' || v_sid::text));
  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- Contacts: a phone can belong to several contacts once a person has said they are different people; prefer the one
  -- with the same name, then the oldest.
  if v_phone is not null then
    select id into v_phone_contact from public.contacts where phone = v_phone
      order by (public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  end if;
  if v_email is not null then
    select id into v_email_contact from public.contacts where email = v_email
      order by (public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  end if;
  if v_phone_contact is not null and v_email_contact is not null then
    v_contact := v_phone_contact;
    if v_phone_contact <> v_email_contact then
      v_conflict := true;
      v_other := v_email_contact;
      v_reason := 'phone_and_email_differ';
    end if;
  elsif v_phone_contact is not null then
    select * into v_known from public.contacts where id = v_phone_contact;
    if v_email is not null and v_known.email is not null and v_known.email <> v_email
       and public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name) then
      v_other := v_phone_contact;
      v_reason := 'shared_phone';
    else
      v_contact := v_phone_contact;
    end if;
  elsif v_email_contact is not null then
    select * into v_known from public.contacts where id = v_email_contact;
    if v_known.phone is not null and v_known.phone <> v_phone
       and public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name) then
      v_other := v_email_contact;
      v_reason := 'shared_email';
    else
      v_contact := v_email_contact;
    end if;
  end if;
  if v_contact is null then
    -- A new person. When one detail is shared with an existing contact, the shared value is kept on both contacts except
    -- an email, which stays only on the submission until a person decides (a reused email is usually a mistake).
    insert into public.contacts (full_name, phone, email)
    values (v_name, v_phone, case when v_reason = 'shared_email' then null else v_email end) returning id into v_contact;
    if v_reason is not null then v_conflict := true; end if;
  elsif not v_conflict then
    -- Fill a missing phone or email only when the names agree; otherwise the detail stays on the submission.
    update public.contacts c set
      phone = coalesce(c.phone, case when public.crm_norm_name(c.full_name) = public.crm_norm_name(v_name) then v_phone end),
      email = coalesce(c.email, case when public.crm_norm_name(c.full_name) = public.crm_norm_name(v_name)
                                       and not exists (select 1 from public.contacts o where o.email = v_email) then v_email end)
    where c.id = v_contact;
  end if;

  -- Student: the contact themself, or the named person they are enquiring for.
  if v_student_name is null then
    v_student_name := v_name;
    v_relationship := 'self';
  end if;
  select s.id into v_student from public.students s join public.student_contacts sc on sc.student_id = s.id
    where sc.contact_id = v_contact and public.crm_norm_name(s.full_name) = public.crm_norm_name(v_student_name)
    order by s.created_at limit 1;
  if v_student is null then
    insert into public.students (full_name) values (v_student_name) returning id into v_student;
    insert into public.student_contacts (student_id, contact_id, relationship) values (v_student, v_contact, v_relationship);
  end if;

  -- Case.
  select id, reference into v_lead, v_reference from public.leads
    where student_id = v_student and team_id = v_site and coalesce(program, '') = coalesce(v_program, '') and coalesce(intake, '') = coalesce(v_intake, '')
      and status not in ('won', 'lost')
    for update;
  if v_lead is not null then
    v_outcome := case when v_conflict then 'conflict' else 'existing_case' end;
    update public.leads set last_submission_at = greatest(coalesce(last_submission_at, v_submitted), v_submitted),
      needs_review = needs_review or v_conflict
    where id = v_lead;
  else
    v_outcome := case when v_conflict then 'conflict' else 'new_case' end;
    loop
      v_reference := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      exit when not exists (select 1 from public.leads where reference = v_reference);
    end loop;
    insert into public.leads (
      team_id, submission_id, reference, full_name, whatsapp_number, form_status, completed_at, created_at,
      source, utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid, fbclid, landing_page_url, cta_source, meta_fbp, meta_fbc,
      student_id, contact_id, program_kind, program, program_label, intake, needs_review, last_submission_at
    ) values (
      v_site, v_sid, v_reference, v_student_name, v_phone, 'complete', v_submitted, v_submitted,
      case v_channel
        when 'website' then case v_site when 'dm' then 'Digital Marketing website' else 'Study Abroad website' end
        when 'phone_call' then 'Phone call' when 'walk_in' then 'Walk-in' when 'whatsapp' then 'WhatsApp' when 'email' then 'Email'
        when 'referral' then 'Referral' when 'event' then 'Event' else 'Other' end,
      p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
      p#>>'{attribution,utm_term}', p#>>'{attribution,gclid}', p#>>'{attribution,fbclid}', left(p#>>'{attribution,page_url}', 500),
      left(p->>'form_id', 60), p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
      v_student, v_contact, v_kind, v_program, v_label, v_intake, v_conflict, v_submitted
    ) returning id into v_lead;
    insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, created_at) values (v_lead, v_entered_by, 'lead_submitted', p->>'intent', v_submitted);
  end if;

  insert into public.submissions (
    site, source_submission_id, team_id, form_id, form_version, intent, submitted_at,
    contact_name, contact_phone, contact_email, student_name, relationship, program_kind, program, program_label, intake,
    message, preferred_time, live_class_session_id,
    page_url, referrer, cta, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, gclid, gbraid, wbraid, fbclid, fbp, fbc,
    consent, consent_text_version, ip_hash, user_agent, raw, contact_id, student_id, lead_id, outcome, channel, entered_by
  ) values (
    v_site, v_sid, v_site, coalesce(nullif(p->>'form_id', ''), 'unknown'), p->>'form_version', coalesce(nullif(p->>'intent', ''), 'enquiry'), v_submitted,
    v_name, v_phone, v_email, nullif(btrim(coalesce(p#>>'{student,name}', '')), ''), v_relationship, v_kind, v_program, v_label, v_intake,
    left(p->>'message', 2000), p->>'preferred_time', nullif(p->>'live_class_session_id', '')::uuid,
    left(p#>>'{attribution,page_url}', 500), left(p#>>'{attribution,referrer}', 500), p#>>'{attribution,cta}',
    p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
    p#>>'{attribution,utm_term}', p#>>'{attribution,utm_id}', p#>>'{attribution,gclid}', p#>>'{attribution,gbraid}', p#>>'{attribution,wbraid}',
    p#>>'{attribution,fbclid}', p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
    (p#>>'{consent,given}')::boolean, p#>>'{consent,text_version}', p#>>'{client,ip_hash}', left(p#>>'{client,user_agent}', 300), p,
    v_contact, v_student, v_lead, v_outcome, v_channel, v_entered_by
  ) returning id into v_submission;

  if v_outcome = 'existing_case' or (v_outcome = 'conflict' and exists (select 1 from public.lead_activities where lead_id = v_lead and activity_type = 'lead_submitted' and created_at < v_submitted)) then
    insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note) values (v_lead, v_entered_by, 're_enquired', p->>'intent', left(p->>'message', 2000));
  end if;
  if v_conflict then
    insert into public.contact_conflicts (submission_id, contact_id, other_contact_id, reason) values (v_submission, v_contact, v_other, v_reason);
    insert into public.lead_activities (lead_id, activity_type, new_value, note)
    values (v_lead, 'contact_conflict_flagged', v_reason, case v_reason
      when 'phone_and_email_differ' then 'This enquiry''s phone and email belong to two different contacts. Check before merging anything.'
      when 'shared_phone' then 'This phone number is already on another contact with a different name and email. Check whether they are the same person or family.'
      else 'This email is already on another contact with a different name and phone. Check whether they are the same person.' end);
  end if;

  -- A live-class booking from the website: the seat is taken here, against the session's capacity (if it has one).
  if nullif(p->>'live_class_session_id', '') is not null then
    perform public.crm_book_live_class(nullif(p->>'live_class_session_id', '')::uuid, v_lead, v_submission);
  end if;

  return query select v_outcome, v_submission, v_lead, v_reference, v_contact, v_student;
end;
$function$;
