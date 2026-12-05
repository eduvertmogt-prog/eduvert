-- EduVert decisions (Dec 2026), part 4: how enquiries come in and become cases.
--
-- Phone (Q20, D41): one rule for both websites and the CRM: an Indian mobile number, stored as +91 and 10 digits starting
--   6-9. Every enquiry needs one; email-only enquiries are not accepted (Q19).
-- Incomplete (F18, Q19, D38): an enquiry with a valid phone but without the name or the email is saved and labelled
--   Incomplete (leads.incomplete), separate from its stage, Qualified and Needs correction. Only the case owner marks it
--   complete, once the name and email are there (crm_complete_details); that is written to the timeline.
-- Likely Duplicate (Q18, Q23, D35, D36, D48, D49, D51): details that point at another person are never merged and never
--   overwrite anything. The case is labelled Likely Duplicate (leads.likely_duplicate) and the finding is kept
--   (contact_conflicts); nobody has to decide anything. A different name on a known phone now gets its own contact and the
--   label. Two open cases of the same student and team that could be the same enquiry are both labelled.
-- Cases (Q22, D39, D49): Study Abroad keeps one case per student and intake, listing every destination they asked about
--   (leads.programmes). Digital Marketing keeps one case per course and intake. The intake is a month and year
--   (leads.intake_month), chosen by staff after a call; the Study Abroad website never sets one.
-- Campaigns (Q24, D50): the case keeps its first campaign; each submission keeps its own, shown with its date.
-- Courses and destinations (F07): a catalogue per team (crm_programmes). A website enquiry about an unknown one is held in
--   Needs correction until a Founder adds it to the catalogue; then it is filed. Founders add or retire entries.
-- Filing a held enquiry (F08) keeps its original notice and consent record and writes it to the case's timeline.
-- The caller lookup (D30) opens the case at the level the person may see it.

alter type public.activity_type add value if not exists 'details_completed';
alter type public.activity_type add value if not exists 'intake_changed';
alter type public.activity_type add value if not exists 'held_filed';

/* Catalogue of courses and destinations ------------------------------------------------------------------------- */

create table if not exists public.crm_programmes (
  team_id text not null references public.teams (id),
  slug text not null check (slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  kind text not null check (kind in ('course', 'destination')),
  label text not null check (length(btrim(label)) between 2 and 120),
  position integer not null default 0,
  active boolean not null default true,
  added_by uuid references public.profiles (id),
  added_at timestamptz not null default now(),
  primary key (team_id, slug)
);

insert into public.crm_programmes (team_id, slug, kind, label, position) values
  ('dm', 'digital-marketing', 'course', 'Professional Digital Marketing Program', 10),
  ('dm', 'seo-course-in-navi-mumbai', 'course', 'Advanced SEO, AEO & GEO', 20),
  ('dm', 'sem-course', 'course', 'SEM & Performance Marketing', 30),
  ('dm', 'smm-course', 'course', 'Social Media Marketing', 40),
  ('dm', 'data-analytics-python', 'course', 'Data Analytics with Python', 50),
  ('sa', 'study-in-united-kingdom', 'destination', 'United Kingdom', 10),
  ('sa', 'study-in-usa', 'destination', 'United States', 20),
  ('sa', 'study-in-canada', 'destination', 'Canada', 30),
  ('sa', 'study-in-australia', 'destination', 'Australia', 40),
  ('sa', 'study-in-ireland', 'destination', 'Ireland', 50),
  ('sa', 'study-in-france', 'destination', 'France', 60),
  ('sa', 'study-in-new-zealand', 'destination', 'New Zealand', 70)
on conflict do nothing;

create or replace function public.crm_team_programme_kind(p_team text)
returns text
language sql
immutable
as $$ select case p_team when 'sa' then 'destination' else 'course' end $$;

-- Founders add a course or destination (usually the one a held website enquiry asked about). Re-adding a retired one
-- restores it.
create or replace function public.crm_add_programme(p_actor uuid, p_team text, p_slug text, p_label text)
returns text
language plpgsql
as $$
declare
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_label text := regexp_replace(btrim(coalesce(p_label, '')), '\s+', ' ', 'g');
  v_existing public.crm_programmes%rowtype;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if not exists (select 1 from public.teams where id = p_team) or v_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then return 'invalid'; end if;
  if length(v_label) not between 2 and 120 then return 'label'; end if;
  select * into v_existing from public.crm_programmes where team_id = p_team and slug = v_slug for update;
  if found then
    if v_existing.active and v_existing.label = v_label then return 'unchanged'; end if;
    update public.crm_programmes set active = true, label = v_label where team_id = p_team and slug = v_slug;
  else
    insert into public.crm_programmes (team_id, slug, kind, label, position, added_by)
    values (p_team, v_slug, public.crm_team_programme_kind(p_team), v_label,
            coalesce((select max(position) from public.crm_programmes where team_id = p_team), 0) + 10, p_actor);
  end if;
  insert into public.crm_permission_changes (actor_id, change_kind, team_id, old_value, new_value)
  values (p_actor, 'programme', p_team, case when v_existing.slug is null then null else v_existing.label end, 'added: ' || v_label || ' (' || v_slug || ')');
  return 'saved';
end;
$$;

create or replace function public.crm_set_programme_active(p_actor uuid, p_team text, p_slug text, p_active boolean)
returns text
language plpgsql
as $$
declare
  v_existing public.crm_programmes%rowtype;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  select * into v_existing from public.crm_programmes where team_id = p_team and slug = p_slug for update;
  if not found then return 'not_found'; end if;
  if v_existing.active = p_active then return 'unchanged'; end if;
  update public.crm_programmes set active = p_active where team_id = p_team and slug = p_slug;
  insert into public.crm_permission_changes (actor_id, change_kind, team_id, old_value, new_value)
  values (p_actor, 'programme', p_team, v_existing.label, case when p_active then 'restored' else 'retired' end);
  return 'saved';
end;
$$;

/* Names may be missing (Incomplete), intakes are months, cases list their programmes ---------------------------- */

alter table public.contacts alter column full_name drop not null;
alter table public.contacts drop constraint if exists contacts_full_name_check;
alter table public.contacts add constraint contacts_full_name_check check (full_name is null or length(btrim(full_name)) between 1 and 120);
alter table public.students alter column full_name drop not null;
alter table public.students drop constraint if exists students_full_name_check;
alter table public.students add constraint students_full_name_check check (full_name is null or length(btrim(full_name)) between 1 and 120);
alter table public.leads alter column full_name drop not null;
alter table public.submissions alter column contact_name drop not null;

-- "Sep 2027", "September 2027", "sep-2027", "2027-09", "09/2027" all mean September 2027. Anything else: null.
create or replace function public.crm_parse_intake(p text)
returns date
language plpgsql
immutable
as $$
declare
  v text := lower(regexp_replace(btrim(coalesce(p, '')), '[\s,./_-]+', ' ', 'g'));
  m text[];
  v_month integer;
  v_year integer;
begin
  if v = '' then return null; end if;
  if v ~ '^\d{4} \d{1,2} 0?1$' then
    -- A stored month ("2027-09-01").
    m := regexp_match(v, '^(\d{4}) (\d{1,2}) 0?1$'); v_year := m[1]::int; v_month := m[2]::int;
  elsif v ~ '^\d{4} \d{1,2}$' then
    m := regexp_match(v, '^(\d{4}) (\d{1,2})$'); v_year := m[1]::int; v_month := m[2]::int;
  elsif v ~ '^\d{1,2} \d{4}$' then
    m := regexp_match(v, '^(\d{1,2}) (\d{4})$'); v_month := m[1]::int; v_year := m[2]::int;
  elsif v ~ '^[a-z]+ \d{4}$' then
    m := regexp_match(v, '^([a-z]+) (\d{4})$'); v_year := m[2]::int;
    v_month := case
      when m[1] in ('jan', 'january') then 1 when m[1] in ('feb', 'february') then 2 when m[1] in ('mar', 'march') then 3
      when m[1] in ('apr', 'april') then 4 when m[1] = 'may' then 5 when m[1] in ('jun', 'june') then 6
      when m[1] in ('jul', 'july') then 7 when m[1] in ('aug', 'august') then 8 when m[1] in ('sep', 'sept', 'september') then 9
      when m[1] in ('oct', 'october') then 10 when m[1] in ('nov', 'november') then 11 when m[1] in ('dec', 'december') then 12
    end;
  else
    return null;
  end if;
  if v_month is null or v_month not between 1 and 12 or v_year not between 2000 and 2100 then return null; end if;
  return make_date(v_year, v_month, 1);
end;
$$;

alter table public.leads add column if not exists intake_month date;
alter table public.leads drop constraint if exists leads_intake_month_check;
alter table public.leads add constraint leads_intake_month_check check (intake_month is null or extract(day from intake_month) = 1);
update public.leads set intake_month = public.crm_parse_intake(intake) where intake is not null and intake_month is null;

alter table public.leads add column if not exists programmes jsonb not null default '[]'::jsonb;
update public.leads set programmes = jsonb_build_array(jsonb_build_object('slug', program, 'label', coalesce(program_label, program)))
where program is not null and programmes = '[]'::jsonb;

-- Uniqueness of open cases is decided by matching (below), and possible duplicates are labelled instead of refused.
drop index if exists public.leads_open_case_idx;
create index if not exists leads_student_team_open_idx on public.leads (student_id, team_id) where status not in ('won', 'lost');

drop view if exists public.lead_directory;
alter table public.leads drop constraint if exists leads_intake_check;
alter table public.leads drop column if exists intake;

-- The display label of a case's programmes: "United Kingdom, Canada".
create or replace function public.crm_programmes_label(p jsonb)
returns text
language sql
immutable
as $$ select nullif(string_agg(e->>'label', ', ' order by ord), '') from jsonb_array_elements(coalesce(p, '[]'::jsonb)) with ordinality as x(e, ord) $$;

create view public.lead_directory as
select l.id, l.submission_id, l.reference, l.full_name, l.whatsapp_number, l.status, l.assigned_to, assignee.name as assignee_name,
  l.source, l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.gclid, l.fbclid, l.landing_page_url, l.cta_source,
  l.created_at, l.updated_at, l.last_contacted_at, l.closed_at, l.lost_reason,
  next_follow.id as next_follow_up_id, next_follow.due_at as next_follow_up_at, next_follow.note as next_follow_up_note,
  next_follow.assigned_to as next_follow_up_assigned_to,
  l.qualified_at, l.first_qualified_at, l.qualified_by, l.qualification_note, l.qualification_revoked_at, l.reached_at,
  l.team_id, l.student_id, l.contact_id, l.program_kind, l.program, l.program_label,
  to_char(l.intake_month, 'Mon YYYY') as intake, l.intake_month, l.programmes,
  l.stage_key, l.likely_duplicate, l.last_submission_at, l.incomplete
from public.leads l
left join public.profiles assignee on assignee.id = l.assigned_to
left join lateral (
  select f.id, f.due_at, f.note, f.assigned_to from public.follow_ups f
  where f.lead_id = l.id and f.status = 'pending' and (l.status not in ('won', 'lost') or f.due_at > now())
  order by f.due_at limit 1
) next_follow on true;

-- Two or more open cases of one student in one team that could be the same enquiry (Digital Marketing: the same course;
-- Study Abroad: any) are all labelled Likely Duplicate.
create or replace function public.crm_flag_duplicate_cases(p_lead uuid)
returns void
language plpgsql
as $$
declare
  v public.leads%rowtype;
begin
  select * into v from public.leads where id = p_lead;
  if v.student_id is null or v.status in ('won', 'lost') then return; end if;
  if exists (
    select 1 from public.leads o
    where o.id <> v.id and o.student_id = v.student_id and o.team_id = v.team_id and o.status not in ('won', 'lost')
      and (v.team_id = 'sa' or o.program is not distinct from v.program)
  ) then
    update public.leads o set likely_duplicate = true
    where o.student_id = v.student_id and o.team_id = v.team_id and o.status not in ('won', 'lost')
      and (v.team_id = 'sa' or o.program is not distinct from v.program) and not o.likely_duplicate;
  end if;
end;
$$;

/* The single entry point for every enquiry --------------------------------------------------------------------- */

drop function if exists public.crm_resolve_conflict(uuid, uuid, text, text);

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
  -- Incomplete: a valid phone, but the name or the email is missing (F18).
  v_incomplete := v_name is null or v_email is null;

  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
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

  -- Case. Study Abroad: one per student and intake, whatever the destination. Digital Marketing: per course and intake.
  -- An enquiry without an intake joins the student's case without one; failing that, their latest open case.
  select id, reference into v_lead, v_reference from public.leads
    where student_id = v_student and team_id = v_site and status not in ('won', 'lost')
      and (v_site = 'sa' or program is not distinct from v_program)
      and intake_month is not distinct from v_intake
    order by created_at desc limit 1
    for update;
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
      program_kind = coalesce(l.program_kind, v_kind)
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
    consent, consent_text_version, ip_hash, user_agent, raw, contact_id, student_id, lead_id, outcome, channel, entered_by
  ) values (
    v_site, v_sid, v_site, coalesce(nullif(p->>'form_id', ''), 'unknown'), p->>'form_version', coalesce(nullif(p->>'intent', ''), 'enquiry'), v_submitted,
    v_name, v_phone, v_email, nullif(btrim(coalesce(p#>>'{student,name}', '')), ''), v_relationship, v_kind, v_program, v_label, v_intake_text,
    left(p->>'message', 2000), p->>'preferred_time',
    left(p#>>'{attribution,page_url}', 500), left(p#>>'{attribution,referrer}', 500), p#>>'{attribution,cta}',
    p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
    p#>>'{attribution,utm_term}', p#>>'{attribution,utm_id}', p#>>'{attribution,gclid}', p#>>'{attribution,gbraid}', p#>>'{attribution,wbraid}',
    p#>>'{attribution,fbclid}', p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
    (p#>>'{consent,given}')::boolean, p#>>'{consent,text_version}', p#>>'{client,ip_hash}', left(p#>>'{client,user_agent}', 300), p,
    v_contact, v_student, v_lead, v_outcome, v_channel, v_entered_by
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

/* Completing an Incomplete enquiry, and setting the intake ----------------------------------------------------- */

-- Only the case's current owner marks it complete, once the contact has a name and an email (and the student a name).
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
  if v_email is null or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then return query select 'email'::text, v_lead.updated_at::text; return; end if;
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

-- Staff choose the intake (a month) after talking to the student (D39). Cases that could now be duplicates are labelled.
create or replace function public.crm_set_intake(p_actor uuid, p_lead uuid, p_month date, p_expected text)
returns table (o_outcome text, o_version text)
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_new text;
begin
  select * into v_lead from public.leads where id = p_lead for update;
  if not found or not public.crm_can_edit(p_actor, v_lead.assigned_to, v_lead.team_id) then
    return query select case when found and public.crm_in_team(p_actor, v_lead.team_id) then 'forbidden' else 'not_found' end, null::text; return;
  end if;
  if p_month is not null and (extract(day from p_month) <> 1 or extract(year from p_month) not between 2000 and 2100) then return query select 'invalid'::text, null::text; return; end if;
  if p_expected is not null and v_lead.updated_at <> p_expected::timestamptz then return query select 'conflict'::text, v_lead.updated_at::text; return; end if;
  if v_lead.intake_month is not distinct from p_month then return query select 'unchanged'::text, v_lead.updated_at::text; return; end if;
  update public.leads set intake_month = p_month where id = p_lead returning updated_at::text into v_new;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
  values (p_lead, p_actor, 'intake_changed', to_char(v_lead.intake_month, 'Mon YYYY'), to_char(p_month, 'Mon YYYY'));
  if exists (
    select 1 from public.leads o
    where o.id <> p_lead and o.student_id = v_lead.student_id and o.team_id = v_lead.team_id and o.status not in ('won', 'lost')
      and o.intake_month is not distinct from p_month and (v_lead.team_id = 'sa' or o.program is not distinct from v_lead.program)
  ) then
    perform public.crm_flag_duplicate_cases(p_lead);
    select updated_at::text into v_new from public.leads where id = p_lead;
  end if;
  return query select 'saved'::text, v_new;
end;
$$;

/* Filing a held enquiry ----------------------------------------------------------------------------------------- */

create or replace function public.crm_file_held(p_actor uuid, p_held uuid, p_corrected jsonb)
returns table (o_outcome text, o_lead uuid, o_reference text)
language plpgsql
as $$
declare
  v_held public.intake_held%rowtype;
  r record;
  v_consent jsonb;
begin
  select * into v_held from public.intake_held where id = p_held for update;
  if not found or not public.crm_can_review_held(p_actor, v_held.team_id) then
    return query select 'not_found'::text, null::uuid, null::text; return;
  end if;
  if v_held.status <> 'open' then
    return query select 'already'::text, v_held.lead_id, (select reference from public.leads where id = v_held.lead_id); return;
  end if;
  -- The notice and consent record exactly as the website sent it (F08); corrections never change it.
  v_consent := case when jsonb_typeof(v_held.raw->'consent') = 'object'
    then jsonb_build_object('given', v_held.raw#>'{consent,given}', 'text_version', coalesce(v_held.raw#>>'{consent,textVersion}', v_held.raw#>>'{consent,text_version}'))
    else null end;
  select * into r from public.crm_ingest_submission(
    (p_corrected - 'consent') || jsonb_build_object('site', v_held.site, 'submission_id', v_held.submission_id, 'consent', v_consent));
  update public.intake_held set status = 'filed', corrected = p_corrected, lead_id = r.o_lead, resolved_by = p_actor, resolved_at = now()
  where id = p_held;
  insert into public.intake_held_events (held_id, actor, kind, detail)
  values (p_held, p_actor, 'filed', jsonb_build_object('outcome', r.o_outcome, 'lead', r.o_lead, 'corrected', p_corrected));
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (r.o_lead, p_actor, 'held_filed',
    case when v_consent is null then 'none' when (v_consent->>'given')::boolean then 'given' else 'not_given' end,
    case when v_consent is null then 'The website sent no notice or consent record.'
         else 'Notice and consent as received: ' || case when (v_consent->>'given')::boolean then 'given' else 'not given' end
              || coalesce(' (' || (v_consent->>'text_version') || ')', '') || '.' end);
  return query select r.o_outcome, r.o_lead, r.o_reference;
end;
$$;

/* Incoming call lookup ------------------------------------------------------------------------------------------- */

drop function if exists public.crm_phone_lookup(uuid, text);
create or replace function public.crm_phone_lookup(p_actor uuid, p_phone text)
returns table (o_outcome text, o_lead uuid, o_reference text, o_programme text, o_source text, o_utm_source text, o_incomplete boolean, o_created_at timestamptz)
language plpgsql
as $$
declare
  v_lead public.leads%rowtype;
  v_teams text[];
  v_summary boolean;
begin
  perform 1 from public.profiles where id = p_actor and is_active for update;
  if not found or not (public.crm_perm(p_actor, 'pool.view') or public.crm_perm(p_actor, 'team.view_summary')) then
    return query select 'forbidden'::text, null::uuid, null::text, null::text, null::text, null::text, null::boolean, null::timestamptz; return;
  end if;
  if (select count(*) from public.crm_phone_lookups where actor_id = p_actor and created_at > now() - interval '10 minutes') >= 10
     or (select count(*) from public.crm_phone_lookups where actor_id = p_actor and created_at > now() - interval '1 day') >= 50 then
    return query select 'rate_limited'::text, null::uuid, null::text, null::text, null::text, null::text, null::boolean, null::timestamptz; return;
  end if;
  if p_phone is null or p_phone !~ '^\+91[6-9][0-9]{9}$' then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'invalid');
    return query select 'invalid'::text, null::uuid, null::text, null::text, null::text, null::text, null::boolean, null::timestamptz; return;
  end if;
  v_teams := public.crm_viewer_teams(p_actor);
  v_summary := public.crm_perm(p_actor, 'team.view_summary');
  -- The caller's own case first, then an unclaimed enquiry, then (for someone who sees the team's cases) any case.
  select * into v_lead from public.leads
  where (whatsapp_number = p_phone or student_id in (
    select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone))
    and assigned_to = p_actor and (v_teams is null or team_id = any (v_teams))
  order by created_at desc limit 1;
  if found then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'yours');
    return query select 'yours'::text, v_lead.id, v_lead.reference, null::text, null::text, null::text, null::boolean, null::timestamptz; return;
  end if;
  select * into v_lead from public.leads
  where (whatsapp_number = p_phone or student_id in (
    select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone))
    and assigned_to is null and status not in ('won', 'lost') and (v_teams is null or team_id = any (v_teams))
  order by created_at desc limit 1;
  if found then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'pool');
    return query select 'pool'::text, v_lead.id, v_lead.reference,
      nullif(concat_ws(' · ', public.crm_programmes_label(v_lead.programmes), to_char(v_lead.intake_month, 'Mon YYYY')), ''),
      v_lead.source, v_lead.utm_source, v_lead.incomplete, v_lead.created_at;
    return;
  end if;
  if v_summary then
    select * into v_lead from public.leads where (whatsapp_number = p_phone or student_id in (
      select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone))
      and (v_teams is null or team_id = any (v_teams))
    order by created_at desc limit 1;
    if found then
      insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'visible');
      return query select 'visible'::text, v_lead.id, v_lead.reference, null::text, null::text, null::text, null::boolean, null::timestamptz; return;
    end if;
  end if;
  insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'none');
  return query select 'none'::text, null::uuid, null::text, null::text, null::text, null::text, null::boolean, null::timestamptz;
end;
$$;
