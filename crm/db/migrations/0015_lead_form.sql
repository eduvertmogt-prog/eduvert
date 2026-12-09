-- The two-step lead form (2026-12-09) ------------------------------------------------------------------------------
--
-- The websites' new enquiry form asks for a name and WhatsApp number (step 1, saved at once), then a few questions
-- (step 2). It sends `form_complete` (whether step 2 was finished) and its answers; the answers are kept in
-- submissions.raw. This migration:
--   1. Incomplete (F18, amended): for a form that sends form_complete, Incomplete means step 2 was not finished. A
--      finished one is not Incomplete for lacking an email (the form asks for none). Other forms keep the original rule,
--      and existing cases keep their label.
--   2. One case per filled-in form: a step 2 sent after its step 1 had already reached the CRM names step 1
--      (continues_submission, kept on the submission) and joins step 1's case, whatever course it names; a step 1 that
--      arrives after its step 2 joins step 2's case. Both orders are serialised by one lock.
--   3. A finished step 2 clears Incomplete on a case that a lead form's step 1 opened.
--   4. Staff complete a lead form's Incomplete case without an email (one given must be valid).
-- The functions are 0012's otherwise. Additive column; idempotent: safe to run more than once.

alter table public.submissions add column if not exists continues_submission uuid;
create index if not exists submissions_continues_idx on public.submissions (site, continues_submission) where continues_submission is not null;

create or replace function public.crm_ingest_submission(p jsonb)
returns table (o_outcome text, o_submission uuid, o_lead uuid, o_reference text, o_contact uuid, o_student uuid)
language plpgsql
as $$
declare
  v_site text := p->>'site';
  v_sid uuid := nullif(p->>'submission_id', '')::uuid;
  v_name text := nullif(regexp_replace(btrim(coalesce(p#>>'{contact,name}', '')), '\s+', ' ', 'g'), '');
  v_phone text := nullif(btrim(coalesce(p#>>'{contact,phone}', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p#>>'{contact,email}', ''))), '');
  v_student_name text := nullif(regexp_replace(btrim(coalesce(p#>>'{student,name}', '')), '\s+', ' ', 'g'), '');
  v_relationship text := coalesce(nullif(p#>>'{student,relationship}', ''), 'self');
  v_kind text := nullif(p#>>'{program,kind}', '');
  v_program text := nullif(p#>>'{program,slug}', '');
  v_label text;
  v_intake_text text := nullif(btrim(coalesce(p->>'intake', '')), '');
  v_intake date;
  v_submitted timestamptz := coalesce(nullif(p->>'submitted_at', '')::timestamptz, now());
  v_channel text := coalesce(nullif(p->>'channel', ''), 'website');
  v_entered_by uuid := nullif(p->>'entered_by', '')::uuid;
  v_incomplete boolean;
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
  v_new_case boolean := false;
  -- The two-step lead form: whether the visitor finished its last step (null: a form that does not say), and, for a
  -- step 2 sent after its step 1 had already gone, step 1's submission ID.
  v_complete boolean := case jsonb_typeof(p->'form_complete') when 'boolean' then (p->>'form_complete')::boolean end;
  v_continues uuid := nullif(p->>'continues_submission', '')::uuid;
begin
  -- Validation (the intake API and the CRM screens check first; this is the database's own guarantee).
  if v_site not in ('dm', 'sa') then raise exception 'CRM_INTAKE: site'; end if;
  if v_sid is null then raise exception 'CRM_INTAKE: submission_id'; end if;
  if v_name is not null and length(v_name) > 120 then raise exception 'CRM_INTAKE: contact name'; end if;
  -- Every enquiry has an Indian mobile number (Q20).
  if v_phone is null then raise exception 'CRM_INTAKE: contact phone missing'; end if;
  if v_phone !~ '^\+91[6-9][0-9]{9}$' then raise exception 'CRM_INTAKE: contact phone'; end if;
  if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'CRM_INTAKE: contact email'; end if;
  if v_relationship not in ('self', 'parent', 'guardian', 'sibling', 'other') then raise exception 'CRM_INTAKE: relationship'; end if;
  if v_student_name is not null and length(v_student_name) > 120 then raise exception 'CRM_INTAKE: student'; end if;
  if v_program is not null and v_program !~ '^[a-z0-9][a-z0-9-]{0,79}$' then raise exception 'CRM_INTAKE: program'; end if;
  if (v_kind is null) <> (v_program is null) then raise exception 'CRM_INTAKE: program kind and slug go together'; end if;
  if v_channel not in ('website', 'phone_call', 'walk_in', 'whatsapp', 'email', 'referral', 'event', 'other') then raise exception 'CRM_INTAKE: channel'; end if;
  if (v_channel = 'website') <> (v_entered_by is null) then raise exception 'CRM_INTAKE: website enquiries have no staff author; manual ones must'; end if;
  -- Only courses and destinations in the team's catalogue (F07). The catalogue's own label is used.
  if v_program is not null then
    select label into v_label from public.crm_programmes where team_id = v_site and slug = v_program and active and kind = v_kind;
    if v_label is null then raise exception 'CRM_INTAKE: program unknown'; end if;
  end if;
  -- The intake: a month chosen by staff, or a start month the Digital Marketing website asked for. The Study Abroad
  -- website never sets one (D39); whatever it sent stays on the submission.
  if not (v_site = 'sa' and v_channel = 'website') then v_intake := public.crm_parse_intake(v_intake_text); end if;
  -- Incomplete (F18, amended 2026-12-09): a form that says whether its last step was finished (the two-step lead form)
  -- is Incomplete only when it was not: a name and WhatsApp number, without the answers. It asks for no email, so a
  -- finished one is complete without it. Every other form keeps the original rule: the name or the email is missing.
  v_incomplete := case when v_complete is not null then v_name is null or not v_complete else v_name is null or v_email is null end;

  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- The two steps of one lead form are serialised first, whatever order they arrive in, so they can never both create.
  if v_continues is not null or v_complete is not null then
    perform pg_advisory_xact_lock(hashtext('lead-form:' || v_site || ':' || coalesce(v_continues, v_sid)::text));
  end if;
  -- Serialise intakes for the same family (phone and email), so two near-simultaneous submissions cannot both create.
  perform pg_advisory_xact_lock(hashtext('contact-phone:' || v_phone));
  if v_email is not null then perform pg_advisory_xact_lock(hashtext('contact-email:' || v_email)); end if;
  perform pg_advisory_xact_lock(hashtext('submission:' || v_site || ':' || v_sid::text));
  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- Contacts. A phone can belong to several contacts (families); prefer the one with the same name, then the oldest.
  select id into v_phone_contact from public.contacts where phone = v_phone
    order by (v_name is not null and public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  if v_email is not null then
    select id into v_email_contact from public.contacts where email = v_email
      order by (v_name is not null and public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  end if;
  if v_phone_contact is not null and v_email_contact is not null and v_phone_contact <> v_email_contact then
    -- The phone and the email belong to two different contacts: kept with the phone's contact, labelled.
    v_contact := v_phone_contact;
    v_conflict := true;
    v_other := v_email_contact;
    v_reason := 'phone_and_email_differ';
  elsif v_phone_contact is not null then
    select * into v_known from public.contacts where id = v_phone_contact;
    if v_name is not null and v_known.full_name is not null and public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name) then
      -- A different name on a known phone (Q23): a contact of its own, nothing overwritten, labelled.
      v_other := v_phone_contact;
      v_reason := 'shared_phone';
    else
      v_contact := v_phone_contact;
    end if;
  elsif v_email_contact is not null then
    select * into v_known from public.contacts where id = v_email_contact;
    if v_known.phone is not null and v_known.phone <> v_phone
       and (v_name is null or v_known.full_name is null or public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name)) then
      v_other := v_email_contact;
      v_reason := 'shared_email';
    else
      v_contact := v_email_contact;
    end if;
  end if;
  if v_contact is null then
    -- A new contact. A shared email stays only on the submission (a reused email is usually a mistake).
    insert into public.contacts (full_name, phone, email)
    values (v_name, v_phone, case when v_reason in ('shared_email', 'shared_phone') and exists (select 1 from public.contacts where email = v_email) then null else v_email end)
    returning id into v_contact;
    if v_reason is not null then v_conflict := true; end if;
  elsif not v_conflict then
    -- Fill only what is missing; never overwrite a detail the contact already has.
    update public.contacts c set
      full_name = coalesce(c.full_name, v_name),
      phone = coalesce(c.phone, v_phone),
      email = coalesce(c.email, case when not exists (select 1 from public.contacts o where o.email = v_email) then v_email end)
    where c.id = v_contact;
  end if;

  -- Student: the contact themself, or the named person they are enquiring for.
  if v_student_name is null then
    v_student_name := v_name;
    v_relationship := 'self';
  end if;
  if v_student_name is not null then
    select s.id into v_student from public.students s join public.student_contacts sc on sc.student_id = s.id
      where sc.contact_id = v_contact and public.crm_norm_name(s.full_name) = public.crm_norm_name(v_student_name)
      order by s.created_at limit 1;
  end if;
  if v_student is null and v_relationship = 'self' then
    -- The contact's own student record, named or not (an earlier phone-only enquiry).
    select s.id into v_student from public.students s join public.student_contacts sc on sc.student_id = s.id
      where sc.contact_id = v_contact and sc.relationship = 'self' and (v_student_name is null or s.full_name is null)
      order by s.created_at limit 1;
    if v_student is not null and v_student_name is not null then
      update public.students set full_name = v_student_name where id = v_student and full_name is null;
    end if;
  end if;
  if v_student is null then
    insert into public.students (full_name) values (v_student_name) returning id into v_student;
    insert into public.student_contacts (student_id, contact_id, relationship) values (v_student, v_contact, v_relationship);
  end if;

  -- The two-step lead form (2026-12-09): both steps of one filled-in form belong to one case, whichever arrives first
  -- and whatever course step 2 names. A step 2 sent after its step 1 names it (continues_submission); a step 1 that
  -- arrives after such a step 2 finds it the other way round. A closed case is not reopened: the usual matching applies.
  if v_continues is not null then
    select l.id, l.reference into v_lead, v_reference from public.submissions s join public.leads l on l.id = s.lead_id
      where s.site = v_site and s.source_submission_id = v_continues and l.status not in ('won', 'lost')
      limit 1 for update of l;
  elsif v_complete is not null then
    select l.id, l.reference into v_lead, v_reference from public.submissions s join public.leads l on l.id = s.lead_id
      where s.site = v_site and s.continues_submission = v_sid and l.status not in ('won', 'lost')
      limit 1 for update of l;
  end if;

  -- Case. Study Abroad: one per student and intake, whatever the destination. Digital Marketing: per course and intake.
  -- An enquiry without an intake joins the student's case without one; failing that, their latest open case.
  if v_lead is null then
    select id, reference into v_lead, v_reference from public.leads
      where student_id = v_student and team_id = v_site and status not in ('won', 'lost')
        and (v_site = 'sa' or program is not distinct from v_program)
        and intake_month is not distinct from v_intake
      order by created_at desc limit 1
      for update;
  end if;
  if v_lead is null and v_intake is null then
    select id, reference into v_lead, v_reference from public.leads
      where student_id = v_student and team_id = v_site and status not in ('won', 'lost')
        and (v_site = 'sa' or program is not distinct from v_program)
      order by created_at desc limit 1
      for update;
  end if;
  if v_lead is not null then
    v_outcome := case when v_conflict then 'conflict' else 'existing_case' end;
    update public.leads l set
      last_submission_at = greatest(coalesce(l.last_submission_at, v_submitted), v_submitted),
      likely_duplicate = l.likely_duplicate or v_conflict,
      full_name = coalesce(l.full_name, v_student_name),
      -- Study Abroad: a new destination joins the case's list.
      programmes = case when v_program is not null and not exists (select 1 from jsonb_array_elements(l.programmes) e where e->>'slug' = v_program)
                        then l.programmes || jsonb_build_array(jsonb_build_object('slug', v_program, 'label', v_label)) else l.programmes end,
      program = coalesce(l.program, v_program),
      program_kind = coalesce(l.program_kind, v_kind),
      -- A finished lead form completes a case that a lead form's unfinished step 1 opened. Other cases keep their label.
      incomplete = case when v_complete and l.incomplete and l.cta_source = 'lead-form' then false else l.incomplete end
    where id = v_lead;
    update public.leads l set program_label = public.crm_programmes_label(l.programmes) where id = v_lead;
  else
    v_new_case := true;
    v_outcome := case when v_conflict then 'conflict' else 'new_case' end;
    loop
      v_reference := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      exit when not exists (select 1 from public.leads where reference = v_reference);
    end loop;
    insert into public.leads (
      team_id, submission_id, reference, full_name, whatsapp_number, created_at,
      source, utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid, fbclid, landing_page_url, cta_source, meta_fbp, meta_fbc,
      student_id, contact_id, program_kind, program, program_label, programmes, intake_month, likely_duplicate, incomplete, last_submission_at
    ) values (
      v_site, v_sid, v_reference, v_student_name, v_phone, v_submitted,
      case v_channel
        when 'website' then case v_site when 'dm' then 'Digital Marketing website' else 'Study Abroad website' end
        when 'phone_call' then 'Phone call' when 'walk_in' then 'Walk-in' when 'whatsapp' then 'WhatsApp' when 'email' then 'Email'
        when 'referral' then 'Referral' when 'event' then 'Event' else 'Other' end,
      p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
      p#>>'{attribution,utm_term}', p#>>'{attribution,gclid}', p#>>'{attribution,fbclid}', left(p#>>'{attribution,page_url}', 500),
      left(p->>'form_id', 60), p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
      v_student, v_contact, v_kind, v_program, v_label,
      case when v_program is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('slug', v_program, 'label', v_label)) end,
      v_intake, v_conflict, v_incomplete, v_submitted
    ) returning id into v_lead;
    insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, created_at) values (v_lead, v_entered_by, 'lead_submitted', p->>'intent', v_submitted);
  end if;

  insert into public.submissions (
    site, source_submission_id, team_id, form_id, form_version, intent, submitted_at,
    contact_name, contact_phone, contact_email, student_name, relationship, program_kind, program, program_label, intake,
    message, preferred_time,
    page_url, referrer, cta, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, gclid, gbraid, wbraid, fbclid, fbp, fbc,
    consent, consent_text_version, ip_hash, user_agent, raw, contact_id, student_id, lead_id, outcome, channel, entered_by,
    continues_submission
  ) values (
    v_site, v_sid, v_site, coalesce(nullif(p->>'form_id', ''), 'unknown'), p->>'form_version', coalesce(nullif(p->>'intent', ''), 'enquiry'), v_submitted,
    v_name, v_phone, v_email, nullif(btrim(coalesce(p#>>'{student,name}', '')), ''), v_relationship, v_kind, v_program, v_label, v_intake_text,
    left(p->>'message', 2000), p->>'preferred_time',
    left(p#>>'{attribution,page_url}', 500), left(p#>>'{attribution,referrer}', 500), p#>>'{attribution,cta}',
    p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
    p#>>'{attribution,utm_term}', p#>>'{attribution,utm_id}', p#>>'{attribution,gclid}', p#>>'{attribution,gbraid}', p#>>'{attribution,wbraid}',
    p#>>'{attribution,fbclid}', p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
    (p#>>'{consent,given}')::boolean, p#>>'{consent,text_version}', p#>>'{client,ip_hash}', left(p#>>'{client,user_agent}', 300), p,
    v_contact, v_student, v_lead, v_outcome, v_channel, v_entered_by,
    v_continues
  ) returning id into v_submission;

  if not v_new_case then
    insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note) values (v_lead, v_entered_by, 're_enquired', p->>'intent', left(p->>'message', 2000));
  end if;
  if v_conflict then
    insert into public.contact_conflicts (submission_id, contact_id, other_contact_id, reason) values (v_submission, v_contact, v_other, v_reason);
    insert into public.lead_activities (lead_id, activity_type, new_value, note)
    values (v_lead, 'contact_conflict_flagged', v_reason, case v_reason
      when 'phone_and_email_differ' then 'This enquiry''s phone and email are on two different contacts. Nothing was merged.'
      when 'shared_phone' then 'This phone number is already on a contact with a different name. The enquiry was kept separately; nothing was merged or overwritten.'
      else 'This email is already on a contact with a different name and phone. The enquiry was kept separately; nothing was merged.' end);
  end if;
  if v_new_case then perform public.crm_flag_duplicate_cases(v_lead); end if;

  return query select v_outcome, v_submission, v_lead, v_reference, v_contact, v_student;
end;
$$;

create or replace function public.crm_complete_details(p_actor uuid, p_lead uuid, p_name text, p_email text, p_student_name text, p_expected text)
returns table (o_outcome text, o_version text)
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_contact public.contacts%rowtype;
  v_student public.students%rowtype;
  v_relationship text;
  v_name text := nullif(regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g'), '');
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_student_name text := nullif(regexp_replace(btrim(coalesce(p_student_name, '')), '\s+', ' ', 'g'), '');
  v_new text;
begin
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_in_team(p_actor, v_lead.team_id) then return query select 'not_found'::text, null::text; return; end if;
  if v_lead.assigned_to is distinct from p_actor then return query select 'not_owner'::text, v_lead.updated_at::text; return; end if;
  if not v_lead.incomplete then return query select 'already'::text, v_lead.updated_at::text; return; end if;
  if p_expected is not null and v_lead.updated_at <> p_expected::timestamptz then return query select 'conflict'::text, v_lead.updated_at::text; return; end if;
  select * into v_contact from public.contacts where id = v_lead.contact_id for update;
  select * into v_student from public.students where id = v_lead.student_id for update;
  select relationship into v_relationship from public.student_contacts where student_id = v_lead.student_id and contact_id = v_lead.contact_id;
  v_name := coalesce(v_contact.full_name, v_name);
  v_email := coalesce(v_contact.email, v_email);
  if v_name is null or length(v_name) not between 2 and 120 then return query select 'name'::text, v_lead.updated_at::text; return; end if;
  -- The two-step lead form asks for no email: its cases complete without one (an email given must still be valid).
  if (v_email is null and coalesce(v_lead.cta_source, '') <> 'lead-form')
     or (v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
    return query select 'email'::text, v_lead.updated_at::text; return;
  end if;
  if v_student.full_name is null and coalesce(v_relationship, 'self') = 'self' then v_student_name := v_name; end if;
  v_student_name := coalesce(v_student.full_name, v_student_name);
  if v_student_name is null or length(v_student_name) not between 2 and 120 then return query select 'student'::text, v_lead.updated_at::text; return; end if;
  update public.contacts set full_name = v_name, email = v_email where id = v_contact.id;
  update public.students set full_name = v_student_name where id = v_student.id;
  update public.leads set incomplete = false, details_completed_at = now(), details_completed_by = p_actor, full_name = coalesce(full_name, v_student_name)
  where id = p_lead returning updated_at::text into v_new;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, note) values (p_lead, p_actor, 'details_completed', null);
  return query select 'completed'::text, v_new;
end;
$$;
