-- Email-only enquiries, a queue for website enquiries that need correcting, and website queue health.
--
-- Email-only: an enquiry with a valid email and no phone is accepted (contacts already allow either). Matching and its
--   locks use whichever details are present.
-- intake_held: a signed website submission whose details the CRM cannot file (an invalid phone, a malformed email, an
--   unknown programme) is held here instead of being refused, so it never disappears. It keeps the submission exactly as
--   received and the reasons. The team's manager corrects it and files it under the same submission ID, or discards it
--   with a reason. intake_held_events is its history (append-only).
-- website_queue_status: each website reports its own retry queue (how many are waiting, the oldest, how many failed), so
--   the CRM can warn staff when an enquiry is stuck or a website has stopped reporting.

alter table public.leads alter column whatsapp_number drop not null;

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

  return query select v_outcome, v_submission, v_lead, v_reference, v_contact, v_student;
end;
$function$;

create table if not exists public.intake_held (
  id uuid primary key default gen_random_uuid(),
  site text not null check (site in ('dm', 'sa')),
  team_id text not null references public.teams (id),
  submission_id uuid not null,
  received_at timestamptz not null default now(),
  raw jsonb not null,
  problems jsonb not null,
  status text not null default 'open' check (status in ('open', 'filed', 'discarded')),
  corrected jsonb,
  lead_id uuid references public.leads (id),
  resolved_by uuid references public.profiles (id),
  resolved_at timestamptz,
  resolution_note text check (resolution_note is null or length(resolution_note) <= 500),
  unique (site, submission_id),
  check ((status = 'open') = (resolved_at is null))
);
create index if not exists intake_held_open_idx on public.intake_held (team_id, received_at) where status = 'open';

create table if not exists public.intake_held_events (
  id bigint generated always as identity primary key,
  held_id uuid not null references public.intake_held (id),
  at timestamptz not null default now(),
  actor uuid references public.profiles (id),
  kind text not null check (kind in ('received', 'filed', 'discarded')),
  detail jsonb
);
drop trigger if exists intake_held_events_append_only on public.intake_held_events;
create trigger intake_held_events_append_only before update or delete on public.intake_held_events for each row execute function public.crm_append_only();

-- Hold a website submission for correction. The same submission again (a retry) changes nothing.
create or replace function public.crm_hold_submission(p_site text, p_submission uuid, p_raw jsonb, p_problems jsonb)
returns table (o_held uuid, o_new boolean)
language plpgsql
as $$
declare
  v_id uuid;
begin
  if p_site not in ('dm', 'sa') or p_submission is null then raise exception 'CRM_INTAKE: site or submission_id'; end if;
  insert into public.intake_held (site, team_id, submission_id, raw, problems)
  values (p_site, p_site, p_submission, p_raw, p_problems)
  on conflict (site, submission_id) do nothing
  returning id into v_id;
  if v_id is not null then
    insert into public.intake_held_events (held_id, kind, detail) values (v_id, 'received', p_problems);
    return query select v_id, true;
  else
    return query select id, false from public.intake_held where site = p_site and submission_id = p_submission;
  end if;
end;
$$;

-- Who may correct a team's held enquiries: an active person in that team who may assign its leads (managers, Founders).
create or replace function public.crm_can_review_held(p_actor uuid, p_team text)
returns boolean
language sql
stable
as $$
  select public.crm_in_team(p_actor, p_team) and public.crm_perm(p_actor, 'team.assign')
$$;

-- File a held submission with corrected details, under its original submission ID. The original stays in intake_held.
create or replace function public.crm_file_held(p_actor uuid, p_held uuid, p_corrected jsonb)
returns table (o_outcome text, o_lead uuid, o_reference text)
language plpgsql
as $$
declare
  v_held public.intake_held%rowtype;
  r record;
begin
  select * into v_held from public.intake_held where id = p_held for update;
  if not found or not public.crm_can_review_held(p_actor, v_held.team_id) then
    return query select 'not_found'::text, null::uuid, null::text; return;
  end if;
  if v_held.status <> 'open' then
    return query select 'already'::text, v_held.lead_id, (select reference from public.leads where id = v_held.lead_id); return;
  end if;
  select * into r from public.crm_ingest_submission(p_corrected || jsonb_build_object('site', v_held.site, 'submission_id', v_held.submission_id));
  update public.intake_held set status = 'filed', corrected = p_corrected, lead_id = r.o_lead, resolved_by = p_actor, resolved_at = now()
  where id = p_held;
  insert into public.intake_held_events (held_id, actor, kind, detail)
  values (p_held, p_actor, 'filed', jsonb_build_object('outcome', r.o_outcome, 'lead', r.o_lead, 'corrected', p_corrected));
  return query select r.o_outcome, r.o_lead, r.o_reference;
end;
$$;

create or replace function public.crm_discard_held(p_actor uuid, p_held uuid, p_reason text)
returns text
language plpgsql
as $$
declare
  v_held public.intake_held%rowtype;
begin
  if length(btrim(coalesce(p_reason, ''))) < 3 then return 'reason'; end if;
  select * into v_held from public.intake_held where id = p_held for update;
  if not found or not public.crm_can_review_held(p_actor, v_held.team_id) then return 'not_found'; end if;
  if v_held.status <> 'open' then return 'already'; end if;
  update public.intake_held set status = 'discarded', resolved_by = p_actor, resolved_at = now(), resolution_note = left(btrim(p_reason), 500)
  where id = p_held;
  insert into public.intake_held_events (held_id, actor, kind, detail) values (p_held, p_actor, 'discarded', jsonb_build_object('reason', left(btrim(p_reason), 500)));
  return 'discarded';
end;
$$;

create table if not exists public.website_queue_status (
  site text primary key check (site in ('dm', 'sa')),
  reported_at timestamptz not null,
  pending integer not null check (pending >= 0),
  oldest_pending_at timestamptz,
  rejected integer not null check (rejected >= 0),
  last_error text check (last_error is null or length(last_error) <= 200)
);
