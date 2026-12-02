-- EduVert decisions (Dec 2026), part 3: stages, closing a case, and follow-ups.
--
-- Stages (Q10, Q12, Q16, D20, D21): every new enquiry starts at "Not Contacted" (the team's initial stage, key 'new').
--   "Contact Attempted" follows a call nobody answered; a logged "No answer" moves a Not Contacted case there and never
--   marks the person contacted. Both are system stages: Founders may rename them but not retire them. Founders add,
--   rename, retire, restore and reorder each team's other stages; every change is in Change history. Cases may move
--   backwards. A retired stage stays on the cases already in it but cannot be chosen again.
-- Closing (Q14, D33): a reason is required to close a case without enrolment, from the team's own list
--   (crm_close_reasons), or "Other: <what happened>".
-- Follow-ups of a closed case (Q15, D26): those already overdue when the case closes are cancelled then. Later ones stay
--   pending but hidden while the case is closed, and are cancelled if their time passes before it reopens, so reopening
--   never revives or shows them overdue. Cancelled, never "completed".

alter type public.activity_type add value if not exists 'follow_up_cancelled';

/* Stages ---------------------------------------------------------------------------------------------------------- */

alter table public.pipeline_stages add column if not exists system_role text;
alter table public.pipeline_stages drop constraint if exists pipeline_stages_system_role_check;
alter table public.pipeline_stages add constraint pipeline_stages_system_role_check check (system_role is null or system_role in ('initial', 'attempted'));
create unique index if not exists pipeline_stages_system_role_idx on public.pipeline_stages (team_id, system_role) where system_role is not null;

update public.pipeline_stages set label = 'Not Contacted', system_role = 'initial' where key = 'new';
insert into public.pipeline_stages (team_id, key, label, phase, position, active, system_role)
select t.id, 'contact_attempted', 'Contact Attempted', 'new', 15, true, 'attempted' from public.teams t
on conflict (team_id, key) do update set system_role = 'attempted', phase = 'new', active = true;

-- New cases start at the initial stage of their team (the trigger already picks the first active stage of the phase;
-- make that the initial one explicitly).
create or replace function public.crm_sync_stage()
returns trigger
language plpgsql
as $$
declare
  v_phase public.lead_status;
begin
  if tg_op = 'INSERT' and new.stage_key is null then
    select key into new.stage_key from public.pipeline_stages
    where team_id = new.team_id and phase = new.status and active
    order by (system_role = 'initial') desc nulls last, position limit 1;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.stage_key is distinct from old.stage_key then
    select phase into v_phase from public.pipeline_stages where team_id = new.team_id and key = new.stage_key;
    if v_phase is null then raise exception 'CRM_STAGE: unknown stage % for team %', new.stage_key, new.team_id; end if;
    new.status := v_phase;
  elsif new.status is distinct from old.status or new.team_id is distinct from old.team_id then
    if not exists (select 1 from public.pipeline_stages where team_id = new.team_id and key = new.stage_key and phase = new.status) then
      select key into new.stage_key from public.pipeline_stages where team_id = new.team_id and phase = new.status and active
      order by (system_role = 'initial') desc nulls last, position limit 1;
    end if;
  end if;
  return new;
end;
$$;

-- Keeps positions as 10, 20, 30... in the current order (positions are unique per team).
create or replace function public.crm_renumber_stages(p_team text)
returns void
language sql
as $$
  update public.pipeline_stages set position = position + 100000 where team_id = p_team;
  update public.pipeline_stages s set position = o.rn * 10
  from (select key, row_number() over (order by position, key) as rn from public.pipeline_stages where team_id = p_team) o
  where s.team_id = p_team and s.key = o.key;
$$;

create or replace function public.crm_log_stage_change(p_actor uuid, p_team text, p_old text, p_new text)
returns void
language sql
as $$
  insert into public.crm_permission_changes (actor_id, change_kind, team_id, old_value, new_value) values (p_actor, 'stage', p_team, p_old, p_new);
$$;

-- Add a stage at the end of its phase. Founders only.
create or replace function public.crm_add_stage(p_actor uuid, p_team text, p_label text, p_phase public.lead_status)
returns table (o_outcome text, o_key text)
language plpgsql
as $$
declare
  v_label text := regexp_replace(btrim(coalesce(p_label, '')), '\s+', ' ', 'g');
  v_base text;
  v_key text;
  v_n integer := 1;
  v_after integer;
begin
  if not public.crm_is_admin(p_actor) then return query select 'forbidden'::text, null::text; return; end if;
  if not exists (select 1 from public.teams where id = p_team) or p_phase is null then return query select 'invalid'::text, null::text; return; end if;
  if length(v_label) not between 2 and 40 then return query select 'label'::text, null::text; return; end if;
  if exists (select 1 from public.pipeline_stages where team_id = p_team and lower(label) = lower(v_label)) then
    return query select 'duplicate'::text, null::text; return;
  end if;
  perform 1 from public.pipeline_stages where team_id = p_team for update;
  v_base := left(regexp_replace(lower(v_label), '[^a-z0-9]+', '_', 'g'), 30);
  v_base := btrim(v_base, '_');
  if v_base !~ '^[a-z]' then v_base := 's_' || v_base; end if;
  if length(v_base) < 2 then v_base := 'stage'; end if;
  v_key := v_base;
  while exists (select 1 from public.pipeline_stages where team_id = p_team and key = v_key) loop
    v_n := v_n + 1;
    v_key := v_base || '_' || v_n;
  end loop;
  -- After the last stage of the same phase (or of an earlier phase), before every later phase.
  perform public.crm_renumber_stages(p_team);
  select coalesce(max(position), 0) into v_after from public.pipeline_stages where team_id = p_team and phase <= p_phase;
  update public.pipeline_stages set position = position + 100000 where team_id = p_team and position > v_after;
  insert into public.pipeline_stages (team_id, key, label, phase, position, active) values (p_team, v_key, v_label, p_phase, v_after + 5, true);
  perform public.crm_renumber_stages(p_team);
  perform public.crm_log_stage_change(p_actor, p_team, null, 'added: ' || v_label);
  return query select 'saved'::text, v_key;
end;
$$;

create or replace function public.crm_rename_stage(p_actor uuid, p_team text, p_key text, p_label text)
returns text
language plpgsql
as $$
declare
  v_label text := regexp_replace(btrim(coalesce(p_label, '')), '\s+', ' ', 'g');
  v_old text;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  select label into v_old from public.pipeline_stages where team_id = p_team and key = p_key for update;
  if not found then return 'not_found'; end if;
  if length(v_label) not between 2 and 40 then return 'label'; end if;
  if v_old = v_label then return 'unchanged'; end if;
  if exists (select 1 from public.pipeline_stages where team_id = p_team and key <> p_key and lower(label) = lower(v_label)) then return 'duplicate'; end if;
  update public.pipeline_stages set label = v_label where team_id = p_team and key = p_key;
  perform public.crm_log_stage_change(p_actor, p_team, v_old, 'renamed: ' || v_label);
  return 'saved';
end;
$$;

-- Retire (or restore) a stage. System stages, and the last active stage of a phase, cannot be retired.
create or replace function public.crm_set_stage_active(p_actor uuid, p_team text, p_key text, p_active boolean)
returns text
language plpgsql
as $$
declare
  v_stage public.pipeline_stages%rowtype;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  select * into v_stage from public.pipeline_stages where team_id = p_team and key = p_key for update;
  if not found then return 'not_found'; end if;
  if v_stage.active = p_active then return 'unchanged'; end if;
  if not p_active then
    if v_stage.system_role is not null then return 'system'; end if;
    if not exists (select 1 from public.pipeline_stages where team_id = p_team and phase = v_stage.phase and active and key <> p_key) then return 'last'; end if;
  end if;
  update public.pipeline_stages set active = p_active where team_id = p_team and key = p_key;
  perform public.crm_log_stage_change(p_actor, p_team, v_stage.label, case when p_active then 'restored' else 'retired' end);
  return 'saved';
end;
$$;

-- Move a stage one place up or down within its phase.
create or replace function public.crm_move_stage(p_actor uuid, p_team text, p_key text, p_direction text)
returns text
language plpgsql
as $$
declare
  v_stage public.pipeline_stages%rowtype;
  v_other public.pipeline_stages%rowtype;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_direction not in ('up', 'down') then return 'invalid'; end if;
  perform 1 from public.pipeline_stages where team_id = p_team for update;
  select * into v_stage from public.pipeline_stages where team_id = p_team and key = p_key;
  if not found then return 'not_found'; end if;
  if p_direction = 'up' then
    select * into v_other from public.pipeline_stages where team_id = p_team and phase = v_stage.phase and position < v_stage.position order by position desc limit 1;
  else
    select * into v_other from public.pipeline_stages where team_id = p_team and phase = v_stage.phase and position > v_stage.position order by position limit 1;
  end if;
  if not found then return 'unchanged'; end if;
  update public.pipeline_stages set position = -1 where team_id = p_team and key = v_stage.key;
  update public.pipeline_stages set position = v_stage.position where team_id = p_team and key = v_other.key;
  update public.pipeline_stages set position = v_other.position where team_id = p_team and key = v_stage.key;
  perform public.crm_log_stage_change(p_actor, p_team, v_stage.label, 'moved ' || p_direction);
  return 'saved';
end;
$$;

-- The team's stage a logged "No answer" moves a Not Contacted case to, or null when the case is elsewhere.
create or replace function public.crm_attempted_stage(p_team text, p_current text)
returns text
language sql
stable
as $$
  select a.key from public.pipeline_stages a
  where a.team_id = p_team and a.system_role = 'attempted'
    and exists (select 1 from public.pipeline_stages i where i.team_id = p_team and i.key = p_current and i.system_role = 'initial')
$$;

/* Close reasons ------------------------------------------------------------------------------------------------- */

create table if not exists public.crm_close_reasons (
  team_id text not null references public.teams (id),
  reason text not null check (length(btrim(reason)) between 2 and 80),
  position integer not null,
  active boolean not null default true,
  primary key (team_id, reason)
);

insert into public.crm_close_reasons (team_id, reason, position) values
  ('dm', 'Fees too high', 10),
  ('dm', 'Chose another institute', 20),
  ('dm', 'Course timing not suitable', 30),
  ('dm', 'Not eligible', 40),
  ('dm', 'Could not reach', 50),
  ('dm', 'Not interested', 60),
  ('sa', 'Fees too high', 10),
  ('sa', 'Chose another consultant', 20),
  ('sa', 'Not eligible', 30),
  ('sa', 'Intake or timing not suitable', 40),
  ('sa', 'Visa refused', 50),
  ('sa', 'Could not reach', 60),
  ('sa', 'Not interested', 70)
on conflict do nothing;

-- A team's reason (current or retired, so an Undo can restore what was there), or "Other: <at least 3 characters>".
create or replace function public.crm_close_reason_ok(p_team text, p_reason text)
returns boolean
language sql
stable
as $$
  select coalesce(
    exists (select 1 from public.crm_close_reasons r where r.team_id = p_team and r.reason = btrim(p_reason))
      or (btrim(p_reason) ~* '^other: ' and length(btrim(substr(btrim(p_reason), 8))) >= 3 and length(p_reason) <= 500),
    false)
$$;

-- The database's own guarantee: a case never enters the closed-without-enrolment phase without a valid reason.
create or replace function public.crm_require_close_reason()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'lost' and (tg_op = 'INSERT' or old.status is distinct from 'lost') and not public.crm_close_reason_ok(new.team_id, new.lost_reason) then
    raise exception 'CRM_CLOSE_REASON: choose why the case closed' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists leads_close_reason on public.leads;
create trigger leads_close_reason before insert or update of status, lost_reason on public.leads for each row execute function public.crm_require_close_reason();

/* Follow-ups of a closed case ----------------------------------------------------------------------------------- */

alter table public.follow_ups add column if not exists cancelled_at timestamptz;
alter table public.follow_ups add column if not exists cancel_reason text;
alter table public.follow_ups drop constraint if exists follow_ups_cancel_check;
alter table public.follow_ups add constraint follow_ups_cancel_check check ((status = 'cancelled') = (cancelled_at is not null));

-- After a case closes: cancel what is already overdue. After it reopens: cancel what fell due while it was closed, dated
-- when it lapsed. Both are written to the timeline. (An AFTER trigger sees the follow-ups the same statement completed.)
create or replace function public.crm_close_follow_ups()
returns trigger
language plpgsql
as $$
declare
  f record;
  v_closing boolean := old.status not in ('won', 'lost') and new.status in ('won', 'lost');
  v_reopening boolean := old.status in ('won', 'lost') and new.status not in ('won', 'lost');
begin
  if not (v_closing or v_reopening) then return null; end if;
  for f in
    select id, due_at, note from public.follow_ups
    where lead_id = new.id and status = 'pending' and due_at <= now()
    for update
  loop
    update public.follow_ups set status = 'cancelled',
      cancelled_at = case when v_closing then now() else greatest(f.due_at, coalesce(old.closed_at, f.due_at)) end,
      cancel_reason = case when v_closing then 'overdue_at_close' else 'lapsed_while_closed' end
    where id = f.id;
    insert into public.lead_activities (lead_id, activity_type, new_value, note)
    values (new.id, 'follow_up_cancelled', f.due_at::text,
      case when v_closing then 'Overdue when the case was closed' else 'Fell due while the case was closed' end);
  end loop;
  return null;
end;
$$;
drop trigger if exists leads_close_follow_ups on public.leads;
create trigger leads_close_follow_ups after update of status on public.leads for each row execute function public.crm_close_follow_ups();

-- Pending follow-ups of a closed case whose time has passed count as cancelled everywhere, even before the case reopens.
drop view if exists public.lead_directory;
create view public.lead_directory as
select l.id, l.submission_id, l.reference, l.full_name, l.whatsapp_number, l.status, l.assigned_to, assignee.name as assignee_name,
  l.source, l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.gclid, l.fbclid, l.landing_page_url, l.cta_source,
  l.created_at, l.updated_at, l.last_contacted_at, l.closed_at, l.lost_reason,
  next_follow.id as next_follow_up_id, next_follow.due_at as next_follow_up_at, next_follow.note as next_follow_up_note,
  next_follow.assigned_to as next_follow_up_assigned_to,
  l.qualified_at, l.first_qualified_at, l.qualified_by, l.qualification_note, l.qualification_revoked_at, l.reached_at,
  l.team_id, l.student_id, l.contact_id, l.program_kind, l.program, l.program_label, l.intake, l.stage_key,
  l.likely_duplicate, l.last_submission_at, l.incomplete
from public.leads l
left join public.profiles assignee on assignee.id = l.assigned_to
left join lateral (
  select f.id, f.due_at, f.note, f.assigned_to from public.follow_ups f
  where f.lead_id = l.id and f.status = 'pending' and (l.status not in ('won', 'lost') or f.due_at > now())
  order by f.due_at limit 1
) next_follow on true;
