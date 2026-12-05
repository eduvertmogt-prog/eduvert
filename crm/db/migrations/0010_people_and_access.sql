-- EduVert decisions (Dec 2026), part 2: people and access.
--
-- Case limits (Q01, D07, D08): a Counsellor's open cases are counted per team. The CRM-wide default is 20 per team
--   (crm_settings.associate_capacity; null = no limit). A person can have their own limit in each team
--   (profile_teams.case_limit_kind: default | custom | unlimited). Founders change the default and anyone's limit;
--   Managers change the limits of Counsellors in their own teams. One person, several people, or a whole team at once.
-- Managers work on their team's cases by default (Q03): team.view_full and team.edit are on for Managers. Nobody but a
--   Founder may work on or move a case a Founder owns (Q04): crm_can_edit refuses it.
-- Managers administer Counsellors in their own teams (Q04): the new permission team.manage_counsellors lets a Manager
--   invite Counsellors into their teams, and rename, re-team, deactivate, reset, sign out and change the permissions of
--   Counsellors whose teams are all within the Manager's own. Managers never change roles, and never touch other Managers or
--   Founders. A Manager can only grant a permission they hold themselves. Founders may grant a Counsellor extra permissions
--   (D02): the Counsellor locks are lifted, except Team & Permissions, Manage Counsellors and All teams.
-- Deactivation (Q05, D12): a person with open cases is deactivated only together with a decision for each team where they
--   own cases: a new owner, or the team's unclaimed queue. Nothing stays with an inactive person.
-- Workspaces (Q06, D05): every active person belongs to at least one team. A person in more than one team may also choose
--   the combined workspace ('all'), which lists both teams' cases, each labelled with its team (Q01).
-- Releasing a case (F04): only someone who may assign cases may release one, never its Counsellor owner, and its pending
--   follow-ups go back to the team's unclaimed queue (assigned to nobody) until the next person claims the case.
-- Invitations (F10, F19): an invitation whose email could not be sent stays listed as "not delivered" so it can be resent;
--   only the newest link works. The first Founder's invitation is written to Change history.

/* Change history ------------------------------------------------------------------------------------------------- */

alter table public.crm_permission_changes alter column actor_id drop not null;
alter table public.crm_permission_changes drop constraint if exists crm_permission_changes_change_kind_check;
alter table public.crm_permission_changes add constraint crm_permission_changes_change_kind_check check (change_kind = any (array[
  'role_default', 'user_override', 'user_role', 'user_active', 'user_name', 'capacity', 'invite_created', 'invite_revoked',
  'invite_accepted', 'user_teams', 'sessions_revoked', 'password_reset_sent', 'invite_sent',
  'case_limit', 'invite_email_failed', 'cases_moved', 'stage', 'programme'
]::text[]));
alter table public.crm_permission_changes add column if not exists team_id text references public.teams (id);

/* Permissions ---------------------------------------------------------------------------------------------------- */

insert into public.crm_permission_catalog (key, label, description, sort, requires, lock_founder, lock_sales_manager, lock_sales_associate) values
  ('team.manage_counsellors', 'Manage Counsellors',
   'Invite Counsellors into their own teams, and change the teams, case limits, permissions and access of Counsellors in those teams. Never Managers or Founders, and never roles.',
   115, null, true, null, false)
on conflict (key) do update set label = excluded.label, description = excluded.description, sort = excluded.sort,
  lock_founder = excluded.lock_founder, lock_sales_manager = excluded.lock_sales_manager, lock_sales_associate = excluded.lock_sales_associate;

-- Counsellor locks lifted so a Founder can grant extras to one person (D02). The role defaults stay off.
update public.crm_permission_catalog set lock_sales_associate = null
where key in ('team.view_summary', 'team.view_full', 'team.edit', 'team.assign', 'team.exceed_capacity', 'reports.team', 'insights.team', 'leads.export');

-- EduVert wording (F17).
update public.crm_permission_catalog set description = case key
  when 'admin.team' then 'Invite and deactivate anyone, change roles, role defaults and permissions, set the CRM-wide case limit and edit stages and the course list. Founders only.'
  when 'insights.team' then 'Whole-team totals, fees and campaigns. Without it, Insights shows the person''s own cases.'
  when 'leads.claim' then 'Take an unclaimed enquiry. Counsellors are limited by their case limit in each team.'
  when 'leads.export' then 'Download a CSV of the cases the person can see, with only the fields they can see.'
  when 'pool.view' then 'Unclaimed enquiries. Counsellors see only the enquiry ID, course or destination, intake, source and time received; names appear once claimed.'
  when 'reports.team' then 'See the whole team''s Today and Follow-ups, at the case access level above.'
  when 'team.assign' then 'Assign, reassign and release cases with a reason, and decide reassignment requests. Only a Founder can move a Founder''s case or give a case to a Founder.'
  when 'team.edit' then 'Log calls, change stages, schedule follow-ups and record fees and payments on cases owned by others in the team. Never on a Founder''s case.'
  when 'team.exceed_capacity' then 'Assign a case to a Counsellor who has already reached their case limit.'
  when 'team.view_full' then 'Everything on cases owned by others, including phone, notes, activity and payments.'
  when 'team.view_summary' then 'Name, course or destination, stage, owner and dates of cases owned by others. No phone, notes or contact history.'
  when 'teams.all' then 'Apply the permissions above to every team, not only the teams the person belongs to.'
  else description end;
update public.crm_permission_catalog set label = case key
  when 'team.assign' then 'Assign and reassign cases'
  when 'team.edit' then 'Work on team cases'
  when 'team.view_full' then 'See team cases in full'
  when 'team.view_summary' then 'See team cases (summary)'
  when 'leads.export' then 'Export cases'
  else label end;

-- Managers work on their team's cases by default (Q03), and manage their Counsellors (Q04).
insert into public.crm_role_permissions (role, key, granted, updated_by) values
  ('sales_manager', 'team.view_full', true, null),
  ('sales_manager', 'team.edit', true, null),
  ('sales_manager', 'team.manage_counsellors', true, null)
on conflict (role, key) do update set granted = excluded.granted, updated_at = now();

create or replace function public.crm_is_founder(uid uuid)
returns boolean
language sql
stable
as $$ select exists (select 1 from public.profiles where id = uid and crm_role = 'founder') $$;

-- Who may change a case: its owner, or someone in the team with team.edit. Only a Founder may work on a Founder's case.
create or replace function public.crm_can_edit(actor uuid, owner uuid, lead_team text)
returns boolean
language sql
stable
as $$
  select public.crm_in_team(actor, lead_team)
    and (
      (owner is not null and owner = actor)
      or (public.crm_perm(actor, 'team.edit') and (owner is null or public.crm_is_founder(actor) or not public.crm_is_founder(owner)))
    )
$$;

/* Who may administer whom ---------------------------------------------------------------------------------------- */

-- A Founder (admin.team) may administer anyone else. A Manager with team.manage_counsellors may administer a Counsellor
-- whose teams are all within the Manager's own teams.
create or replace function public.crm_can_manage(p_actor uuid, p_target uuid)
returns boolean
language sql
stable
as $$
  select p_actor is distinct from p_target
    and exists (select 1 from public.profiles where id = p_target)
    and (
      public.crm_is_admin(p_actor)
      or (
        public.crm_perm(p_actor, 'team.manage_counsellors')
        and (select crm_role from public.profiles where id = p_target) = 'sales_associate'
        and exists (select 1 from public.profile_teams pt where pt.profile_id = p_target)
        and not exists (select 1 from public.profile_teams pt where pt.profile_id = p_target and not public.crm_in_team(p_actor, pt.team_id))
      )
    )
$$;

-- Teams an actor may put people into: every team for a Founder, otherwise the actor's own (with team.manage_counsellors).
create or replace function public.crm_can_staff_teams(p_actor uuid, p_teams text[])
returns boolean
language sql
stable
as $$
  select public.crm_valid_teams(p_teams)
    and (
      public.crm_is_admin(p_actor)
      or (public.crm_perm(p_actor, 'team.manage_counsellors') and not exists (select 1 from unnest(p_teams) t where not public.crm_in_team(p_actor, t)))
    )
$$;

/* Case limits ---------------------------------------------------------------------------------------------------- */

alter table public.crm_settings alter column associate_capacity drop not null;
alter table public.crm_settings drop constraint if exists crm_settings_associate_capacity_check;
alter table public.crm_settings add constraint crm_settings_associate_capacity_check check (associate_capacity is null or associate_capacity >= 0);

alter table public.profile_teams add column if not exists case_limit_kind text not null default 'default';
alter table public.profile_teams add column if not exists case_limit integer;
alter table public.profile_teams drop constraint if exists profile_teams_case_limit_check;
alter table public.profile_teams add constraint profile_teams_case_limit_check check (
  case_limit_kind in ('default', 'custom', 'unlimited') and (case_limit_kind = 'custom') = (case_limit is not null) and (case_limit is null or case_limit >= 0)
);

-- Open cases a person owns in one team.
create or replace function public.crm_open_owned(uid uuid, team text)
returns integer
language sql
stable
as $$ select count(*)::int from public.leads where assigned_to = uid and team_id = team and status not in ('won', 'lost') $$;

-- A person's case limit in one team, or null for no limit. Only Counsellors have one.
create or replace function public.crm_case_limit(uid uuid, team text)
returns integer
language sql
stable
as $$
  select case
    when (select crm_role from public.profiles where id = uid) is distinct from 'sales_associate' then null
    else (
      select case coalesce(pt.case_limit_kind, 'default')
        when 'unlimited' then null
        when 'custom' then pt.case_limit
        else (select associate_capacity from public.crm_settings where id = 1)
      end
      from (select 1) one left join public.profile_teams pt on pt.profile_id = uid and pt.team_id = team
    )
  end
$$;

create or replace function public.crm_at_limit(uid uuid, team text)
returns boolean
language sql
stable
as $$
  select public.crm_case_limit(uid, team) is not null and public.crm_open_owned(uid, team) >= public.crm_case_limit(uid, team)
$$;

-- The CRM-wide default (Founders). Null removes the default limit.
drop function if exists public.crm_set_capacity(uuid, integer);
create or replace function public.crm_set_capacity(p_actor uuid, p_capacity integer)
returns text
language plpgsql
as $$
declare
  v_old integer;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_capacity is not null and p_capacity < 0 then return 'invalid'; end if;
  select associate_capacity into v_old from public.crm_settings where id = 1 for update;
  if v_old is not distinct from p_capacity then return 'unchanged'; end if;
  update public.crm_settings set associate_capacity = p_capacity, updated_at = now(), updated_by = p_actor where id = 1;
  insert into public.crm_permission_changes (actor_id, change_kind, old_value, new_value)
  values (p_actor, 'capacity', coalesce(v_old::text, 'none'), coalesce(p_capacity::text, 'none'));
  return 'saved';
end;
$$;

-- Limits for Counsellors in one team: the people listed, or (p_targets null) every active Counsellor in the team.
-- p_kind: default (follow the CRM-wide default), custom (p_limit, 0 or more) or unlimited.
create or replace function public.crm_set_case_limits(p_actor uuid, p_team text, p_targets uuid[], p_kind text, p_limit integer)
returns table (o_outcome text, o_changed integer)
language plpgsql
as $$
declare
  r record;
  v_changed integer := 0;
  v_old text;
  v_new text := case p_kind when 'custom' then p_limit::text when 'unlimited' then 'none' else 'default' end;
begin
  if p_kind not in ('default', 'custom', 'unlimited') or (p_kind = 'custom') <> (p_limit is not null) or (p_limit is not null and p_limit < 0) then
    return query select 'invalid'::text, 0; return;
  end if;
  if not exists (select 1 from public.teams where id = p_team)
     or not (public.crm_is_admin(p_actor) or (public.crm_perm(p_actor, 'team.manage_counsellors') and public.crm_in_team(p_actor, p_team))) then
    return query select 'forbidden'::text, 0; return;
  end if;
  -- Every named person must be a Counsellor in this team whom the actor may administer.
  if p_targets is not null and exists (
    select 1 from unnest(p_targets) t
    where not exists (select 1 from public.profile_teams pt join public.profiles p on p.id = pt.profile_id
                      where pt.profile_id = t and pt.team_id = p_team and p.crm_role = 'sales_associate')
       or not public.crm_can_manage(p_actor, t)
  ) then
    return query select 'forbidden'::text, 0; return;
  end if;
  for r in
    select pt.profile_id, pt.case_limit_kind, pt.case_limit
    from public.profile_teams pt join public.profiles p on p.id = pt.profile_id
    where pt.team_id = p_team and p.crm_role = 'sales_associate'
      and (case when p_targets is null then p.is_active and public.crm_can_manage(p_actor, p.id) else pt.profile_id = any (p_targets) end)
    for update of pt
  loop
    if r.case_limit_kind = p_kind and r.case_limit is not distinct from p_limit then continue; end if;
    v_old := case r.case_limit_kind when 'custom' then r.case_limit::text when 'unlimited' then 'none' else 'default' end;
    update public.profile_teams set case_limit_kind = p_kind, case_limit = p_limit where profile_id = r.profile_id and team_id = p_team;
    insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, team_id, old_value, new_value)
    values (p_actor, 'case_limit', r.profile_id, p_team, v_old, v_new);
    v_changed := v_changed + 1;
  end loop;
  return query select case when v_changed = 0 then 'unchanged' else 'saved' end, v_changed;
end;
$$;

/* Claiming and assigning ----------------------------------------------------------------------------------------- */

alter table public.follow_ups alter column assigned_to drop not null;

create or replace function public.crm_claim_lead(p_lead uuid, p_actor uuid)
returns table (o_outcome text, o_version text)
language plpgsql
as $$
declare
  v_role public.crm_role;
  v_owner uuid;
  v_status public.lead_status;
  v_team text;
  v_version text;
begin
  select crm_role into v_role from public.profiles where id = p_actor and is_active for update;
  if not found or not public.crm_perm(p_actor, 'leads.claim') then
    return query select 'forbidden'::text, null::text; return;
  end if;
  select assigned_to, status, team_id into v_owner, v_status, v_team from public.leads where id = p_lead;
  -- Another team's case is reported exactly like a case that does not exist.
  if not found or not public.crm_in_team(p_actor, v_team) then return query select 'unavailable'::text, null::text; return; end if;
  if v_owner = p_actor then
    return query select 'already_yours'::text, (select updated_at::text from public.leads where id = p_lead); return;
  end if;
  if v_owner is not null or v_status in ('won', 'lost')
     or not (public.crm_perm(p_actor, 'pool.view') or public.crm_perm(p_actor, 'team.view_summary')) then
    return query select 'unavailable'::text, null::text; return;
  end if;
  -- The limit counts this team's open cases only.
  if public.crm_at_limit(p_actor, v_team) then
    return query select 'capacity'::text, null::text; return;
  end if;
  update public.leads set assigned_to = p_actor
  where id = p_lead and assigned_to is null and status not in ('won', 'lost')
  returning updated_at::text into v_version;
  if v_version is null then return query select 'unavailable'::text, null::text; return; end if;
  -- Follow-ups waiting in the unclaimed queue (or left with someone else) go to the person who claimed the case.
  update public.follow_ups set assigned_to = p_actor where lead_id = p_lead and status = 'pending';
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value) values (p_lead, p_actor, 'lead_claimed', p_actor::text);
  insert into public.lead_ownership_events (lead_id, kind, previous_owner, new_owner, actor_id) values (p_lead, 'claim', null, p_actor, p_actor);
  update public.lead_ownership_requests set status = 'superseded', decided_at = now(), decided_by = p_actor
  where lead_id = p_lead and status = 'pending';
  return query select 'claimed'::text, v_version;
end;
$$;

-- One ownership change of one case, already authorised by the caller. Shared by assigning and by deactivation.
create or replace function public.crm_move_case(p_lead uuid, p_actor uuid, p_target uuid, p_reason text, p_note text, p_request uuid)
returns text
language plpgsql
as $$
declare
  v_owner uuid;
  v_kind text;
  v_new text;
begin
  select assigned_to into v_owner from public.leads where id = p_lead for update;
  v_kind := case when p_target is null then 'release' when v_owner is null then 'assign' else 'reassign' end;
  update public.leads set assigned_to = p_target where id = p_lead returning updated_at::text into v_new;
  -- Pending follow-ups follow the case: to the new owner, or back to the unclaimed queue until someone claims it.
  update public.follow_ups set assigned_to = p_target where lead_id = p_lead and status = 'pending';
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
  values (
    p_lead, p_actor,
    case v_kind when 'assign' then 'lead_assigned'::public.activity_type when 'reassign' then 'lead_reassigned'::public.activity_type else 'lead_released'::public.activity_type end,
    v_owner::text, p_target::text, p_note
  );
  insert into public.lead_ownership_events (lead_id, kind, previous_owner, new_owner, actor_id, reason_code, reason_note, request_id)
  values (p_lead, v_kind, v_owner, p_target, p_actor, p_reason, p_note, p_request);
  update public.lead_ownership_requests set status = 'superseded', decided_by = p_actor, decided_at = now()
  where lead_id = p_lead and status = 'pending' and id is distinct from p_request;
  return v_new;
end;
$$;

create or replace function public.crm_assign_lead(p_lead uuid, p_actor uuid, p_target uuid, p_reason text, p_note text, p_expected text, p_request uuid)
returns table (o_outcome text, o_version text)
language plpgsql
as $$
declare
  v_actor_role public.crm_role;
  v_target_role public.crm_role;
  v_owner uuid;
  v_owner_role public.crm_role;
  v_team text;
  v_version text;
  v_kind text;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_req public.lead_ownership_requests%rowtype;
  v_new text;
begin
  select crm_role into v_actor_role from public.profiles where id = p_actor and is_active;
  if not found or not public.crm_perm(p_actor, 'team.assign') then
    return query select 'forbidden'::text, null::text; return;
  end if;
  select assigned_to, updated_at::text, team_id into v_owner, v_version, v_team from public.leads where id = p_lead for update;
  if not found or not public.crm_in_team(p_actor, v_team) then return query select 'not_found'::text, null::text; return; end if;
  if p_target is not null then
    select crm_role into v_target_role from public.profiles where id = p_target and is_active for update;
    if not found then return query select 'target'::text, null::text; return; end if;
    if v_actor_role <> 'founder' and v_target_role = 'founder' then return query select 'scope'::text, null::text; return; end if;
    -- The new owner must work in the case's team.
    if not public.crm_in_team(p_target, v_team) then return query select 'target_team'::text, v_version; return; end if;
  end if;
  if v_owner is not null then
    select crm_role into v_owner_role from public.profiles where id = v_owner;
    if v_actor_role <> 'founder' and v_owner_role = 'founder' then return query select 'scope'::text, null::text; return; end if;
  end if;
  -- A Counsellor never releases their own case, even with an extra permission: a Manager or Founder decides (F04).
  if p_target is null and v_owner = p_actor and v_actor_role = 'sales_associate' then
    return query select 'forbidden'::text, null::text; return;
  end if;
  if p_request is not null then
    select * into v_req from public.lead_ownership_requests where id = p_request for update;
    if not found or v_req.lead_id <> p_lead or v_req.status <> 'pending' or v_req.requested_by is distinct from v_owner
       or (v_req.kind = 'release' and p_target is not null) or (v_req.kind = 'reassign' and p_target is null) then
      return query select 'request'::text, v_version; return;
    end if;
    v_reason := coalesce(v_reason, v_req.reason_code);
    v_note := coalesce(v_note, v_req.reason_note);
  end if;
  if v_owner is not distinct from p_target then return query select 'unchanged'::text, v_version; return; end if;
  if p_expected is not null and (select updated_at from public.leads where id = p_lead) <> p_expected::timestamptz then
    return query select 'conflict'::text, v_version; return;
  end if;
  v_kind := case when p_target is null then 'release' when v_owner is null then 'assign' else 'reassign' end;
  if (v_kind <> 'assign' or v_reason is not null) and not public.crm_reason_ok(v_reason, v_note) then
    return query select 'reason'::text, v_version; return;
  end if;
  if p_target is not null and not public.crm_perm(p_actor, 'team.exceed_capacity') and public.crm_at_limit(p_target, v_team) then
    return query select 'capacity'::text, v_version; return;
  end if;

  v_new := public.crm_move_case(p_lead, p_actor, p_target, v_reason, v_note, p_request);
  if p_request is not null then
    update public.lead_ownership_requests set status = 'approved', decided_by = p_actor, decided_at = now() where id = p_request;
  end if;
  return query select 'assigned'::text, v_new;
end;
$$;

/* Administering people ------------------------------------------------------------------------------------------- */

-- Every active person must belong to at least one team (Q06). Founders without a team (created before this rule) join
-- every team; they could already see every team through "All teams".
insert into public.profile_teams (profile_id, team_id)
select p.id, t.id from public.profiles p cross join public.teams t
where p.crm_role = 'founder' and not exists (select 1 from public.profile_teams pt where pt.profile_id = p.id)
on conflict do nothing;

create or replace function public.crm_create_invitation(p_actor uuid, p_email text, p_name text, p_role crm_role, p_token_hash text, p_days integer, p_teams text[])
returns table (o_outcome text, o_invitation uuid)
language plpgsql
as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
begin
  -- Founders invite anyone; a Manager invites Counsellors into the Manager's own teams.
  if not (public.crm_is_admin(p_actor) or (public.crm_perm(p_actor, 'team.manage_counsellors') and p_role = 'sales_associate')) then
    return query select 'forbidden'::text, null::uuid; return;
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(btrim(coalesce(p_name, ''))) not between 2 and 80
     or p_token_hash !~ '^[0-9a-f]{64}$' or p_days not between 1 and 14 then
    return query select 'invalid'::text, null::uuid; return;
  end if;
  -- Everyone is invited into at least one team, Founders included (Q06).
  if not public.crm_valid_teams(p_teams) then return query select 'teams'::text, null::uuid; return; end if;
  if not public.crm_can_staff_teams(p_actor, p_teams) then return query select 'forbidden'::text, null::uuid; return; end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then
    return query select 'email_in_use'::text, null::uuid; return;
  end if;
  -- Only the newest invitation for an address works.
  update public.crm_invitations set revoked_at = now(), revoked_by = p_actor
  where email = v_email and revoked_at is null and accepted_at is null;
  insert into public.crm_invitations (email, name, crm_role, token_hash, created_by, expires_at, team_ids)
  values (v_email, btrim(p_name), p_role, p_token_hash, p_actor, now() + make_interval(days => p_days),
          coalesce((select array_agg(distinct t order by t) from unnest(p_teams) t), '{}'))
  returning id into v_id;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id, target_role, new_value)
  values (p_actor, 'invite_created', v_id, p_role, v_email);
  return query select 'invited'::text, v_id;
end;
$$;

-- Whether an actor may see, resend or withdraw an open invitation.
create or replace function public.crm_can_manage_invitation(p_actor uuid, p_invitation uuid)
returns boolean
language sql
stable
as $$
  select exists (
    select 1 from public.crm_invitations i
    where i.id = p_invitation and i.accepted_at is null and i.revoked_at is null
      and (public.crm_is_admin(p_actor)
           or (i.crm_role = 'sales_associate' and public.crm_perm(p_actor, 'team.manage_counsellors') and public.crm_can_staff_teams(p_actor, i.team_ids)))
  )
$$;

create or replace function public.crm_revoke_invitation(p_actor uuid, p_invitation uuid)
returns text
language plpgsql
as $$
begin
  if not public.crm_can_manage_invitation(p_actor, p_invitation) then
    return case when public.crm_is_admin(p_actor) or public.crm_perm(p_actor, 'team.manage_counsellors') then 'not_pending' else 'forbidden' end;
  end if;
  update public.crm_invitations set revoked_at = now(), revoked_by = p_actor
  where id = p_invitation and revoked_at is null and accepted_at is null;
  if not found then return 'not_pending'; end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id) values (p_actor, 'invite_revoked', p_invitation);
  return 'revoked';
end;
$$;

-- An invitation whose email could not be sent stays open and is listed as not delivered, so it can be resent (F10).
alter table public.crm_invitations add column if not exists email_failed_at timestamptz;

create or replace function public.crm_invitation_email_failed(p_actor uuid, p_invitation uuid)
returns text
language plpgsql
as $$
begin
  if not public.crm_can_manage_invitation(p_actor, p_invitation) then return 'forbidden'; end if;
  update public.crm_invitations set email_failed_at = now() where id = p_invitation;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id) values (p_actor, 'invite_email_failed', p_invitation);
  return 'saved';
end;
$$;

-- The first Founder's invitation (no Founder exists yet to send it): every team, and written to Change history (F19).
create or replace function public.crm_first_founder_invitation(p_email text, p_name text, p_token_hash text, p_days integer)
returns text
language plpgsql
as $$
declare
  v_id uuid;
  v_email text := lower(btrim(p_email));
begin
  perform pg_advisory_xact_lock(hashtext('crm_first_founder'));
  if exists (select 1 from public.profiles where crm_role = 'founder' and is_active) then return 'founders_exist'; end if;
  update public.crm_invitations set revoked_at = now() where created_by is null and accepted_at is null and revoked_at is null;
  insert into public.crm_invitations (email, name, crm_role, token_hash, created_by, expires_at, team_ids)
  values (v_email, btrim(p_name), 'founder', p_token_hash, null, now() + make_interval(days => p_days),
          coalesce((select array_agg(id order by sort, id) from public.teams), '{}'))
  returning id into v_id;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id, target_role, new_value)
  values (null, 'invite_created', v_id, 'founder', v_email);
  return 'invited';
end;
$$;

create or replace function public.crm_set_member_name(p_actor uuid, p_target uuid, p_name text)
returns text
language plpgsql
as $$
declare
  v_old text;
  v_name text := btrim(coalesce(p_name, ''));
begin
  -- Anyone may rename themself; otherwise only someone who may administer the person.
  if p_actor is distinct from p_target and not public.crm_can_manage(p_actor, p_target) then
    return case when exists (select 1 from public.profiles where id = p_target) then 'forbidden' else 'not_found' end;
  end if;
  if length(v_name) not between 2 and 80 then return 'invalid'; end if;
  select name into v_old from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if v_old = v_name then return 'unchanged'; end if;
  update public.profiles set name = v_name where id = p_target;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_name', p_target, v_old, v_name);
  return 'saved';
end;
$$;

create or replace function public.crm_set_member_teams(p_actor uuid, p_target uuid, p_teams text[])
returns text
language plpgsql
as $$
declare
  v_old text;
  v_new text[] := coalesce((select array_agg(distinct t order by t) from unnest(p_teams) t), '{}');
begin
  if p_actor = p_target then return 'self'; end if;
  if not exists (select 1 from public.profiles where id = p_target) then return 'not_found'; end if;
  if not public.crm_can_manage(p_actor, p_target) then return 'forbidden'; end if;
  -- At least one team (Q06), and only teams the actor may staff.
  if not public.crm_valid_teams(v_new) then return 'teams'; end if;
  if not public.crm_can_staff_teams(p_actor, v_new) then return 'forbidden'; end if;
  perform 1 from public.profiles where id = p_target for update;
  if exists (select 1 from public.leads where assigned_to = p_target and status not in ('won', 'lost') and not (team_id = any (v_new))) then
    return 'owns_leads';
  end if;
  select string_agg(team_id, ',' order by team_id) into v_old from public.profile_teams where profile_id = p_target;
  if v_old is not distinct from array_to_string(v_new, ',') then return 'unchanged'; end if;
  delete from public.profile_teams where profile_id = p_target and not (team_id = any (v_new));
  insert into public.profile_teams (profile_id, team_id, added_by) select p_target, t, p_actor from unnest(v_new) t on conflict do nothing;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_teams', p_target, v_old, array_to_string(v_new, ','));
  return 'saved';
end;
$$;

create or replace function public.crm_set_user_permission(p_actor uuid, p_target uuid, p_key text, p_granted boolean)
returns text
language plpgsql
as $$
declare
  v_role public.crm_role;
  v_old boolean;
begin
  if p_actor = p_target then return 'self'; end if;
  select crm_role into v_role from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if not public.crm_can_manage(p_actor, p_target) then return 'forbidden'; end if;
  if not exists (select 1 from public.crm_permission_catalog where key = p_key) then return 'unknown'; end if;
  if public.crm_role_lock(v_role, p_key) is not null then return 'locked'; end if;
  -- A Manager can grant only what they hold themselves.
  if coalesce(p_granted, false) and not public.crm_is_admin(p_actor) and not public.crm_perm(p_actor, p_key) then return 'forbidden'; end if;
  select granted into v_old from public.crm_user_permissions where user_id = p_target and key = p_key;
  if v_old is not distinct from p_granted then return 'unchanged'; end if;
  if p_granted is null then
    delete from public.crm_user_permissions where user_id = p_target and key = p_key;
  else
    insert into public.crm_user_permissions (user_id, key, granted, updated_at, updated_by) values (p_target, p_key, p_granted, now(), p_actor)
    on conflict (user_id, key) do update set granted = excluded.granted, updated_at = now(), updated_by = p_actor;
  end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, permission_key, old_value, new_value)
  values (p_actor, 'user_override', p_target, p_key, coalesce(v_old::text, 'role'), coalesce(p_granted::text, 'role'));
  return 'saved';
end;
$$;

-- Roles stay with Founders; a Manager never changes a role (Q04).
create or replace function public.crm_set_member_role(p_actor uuid, p_target uuid, p_role crm_role)
returns text
language plpgsql
as $$
declare
  v_old public.crm_role;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_actor = p_target then return 'self'; end if;
  select crm_role into v_old from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if v_old = p_role then return 'unchanged'; end if;
  begin
    update public.profiles set crm_role = p_role where id = p_target;
  exception when sqlstate 'P0001' then
    return 'last_founder';
  end;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_role', p_target, v_old::text, p_role::text);
  return 'saved';
end;
$$;

create or replace function public.crm_revoke_sessions(p_actor uuid, p_target uuid)
returns text
language plpgsql
as $$
declare
  v_count integer;
begin
  if not exists (select 1 from public.profiles where id = p_target) then return 'not_found'; end if;
  if p_actor is distinct from p_target and not public.crm_can_manage(p_actor, p_target) then return 'forbidden'; end if;
  delete from public.auth_session where "userId" = p_target;
  get diagnostics v_count = row_count;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, new_value) values (p_actor, 'sessions_revoked', p_target, v_count::text);
  return 'saved';
end;
$$;

create or replace function public.crm_password_reset_target(p_actor uuid, p_target uuid)
returns table (o_outcome text, o_email text)
language plpgsql
as $$
declare
  v_email text;
begin
  if not public.crm_can_manage(p_actor, p_target) then return query select 'forbidden'::text, null::text; return; end if;
  select u.email into v_email from public.profiles p join public.auth_user u on u.id = p.id where p.id = p_target and p.is_active;
  if v_email is null then return query select 'not_found'::text, null::text; return; end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id) values (p_actor, 'password_reset_sent', p_target);
  return query select 'saved'::text, v_email;
end;
$$;

-- Open cases a person owns, per team: what deactivating them must decide.
create or replace function public.crm_open_cases_by_team(p_target uuid)
returns table (team_id text, open_cases integer)
language sql
stable
as $$
  select l.team_id, count(*)::int from public.leads l where l.assigned_to = p_target and l.status not in ('won', 'lost') group by l.team_id order by l.team_id
$$;

-- Deactivate (with p_moves: {"dm": "<new owner id>" | "pool", ...} for every team where they own open cases) or restore.
drop function if exists public.crm_set_member_active(uuid, uuid, boolean);
create or replace function public.crm_set_member_active(p_actor uuid, p_target uuid, p_active boolean, p_moves jsonb default '{}'::jsonb)
returns text
language plpgsql
as $$
declare
  v_old boolean;
  v_actor_role public.crm_role;
  r record;
  v_dest text;
  v_to uuid;
  v_moved integer;
begin
  if p_actor = p_target then return 'self'; end if;
  if not exists (select 1 from public.profiles where id = p_target) then return 'not_found'; end if;
  if not public.crm_can_manage(p_actor, p_target) then return 'forbidden'; end if;
  select crm_role into v_actor_role from public.profiles where id = p_actor;
  select is_active into v_old from public.profiles where id = p_target for update;
  if v_old = p_active then return 'unchanged'; end if;

  if not p_active then
    -- Every team where they own open cases needs a destination; check them all before changing anything.
    for r in select * from public.crm_open_cases_by_team(p_target) loop
      v_dest := nullif(btrim(coalesce(p_moves ->> r.team_id, '')), '');
      if v_dest is null then return 'moves'; end if;
      if not (public.crm_is_admin(p_actor) or public.crm_in_team(p_actor, r.team_id)) then return 'forbidden'; end if;
      if v_dest <> 'pool' then
        if v_dest !~ '^[0-9a-f-]{36}$' then return 'moves'; end if;
        v_to := v_dest::uuid;
        if v_to = p_target or not exists (select 1 from public.profiles where id = v_to and is_active) or not public.crm_in_team(v_to, r.team_id) then
          return 'target_team';
        end if;
        if v_actor_role <> 'founder' and public.crm_is_founder(v_to) then return 'scope'; end if;
        if not public.crm_perm(p_actor, 'team.exceed_capacity') and public.crm_case_limit(v_to, r.team_id) is not null
           and public.crm_open_owned(v_to, r.team_id) + r.open_cases > public.crm_case_limit(v_to, r.team_id) then
          return 'capacity';
        end if;
      end if;
    end loop;
    -- Move the cases, each with its own ownership record and timeline line.
    for r in select * from public.crm_open_cases_by_team(p_target) loop
      v_dest := btrim(p_moves ->> r.team_id);
      v_to := case when v_dest = 'pool' then null else v_dest::uuid end;
      perform public.crm_move_case(l.id, p_actor, v_to, 'team_change', 'Previous owner deactivated', null)
      from public.leads l where l.assigned_to = p_target and l.team_id = r.team_id and l.status not in ('won', 'lost');
      get diagnostics v_moved = row_count;
      insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, team_id, old_value, new_value)
      values (p_actor, 'cases_moved', p_target, r.team_id, r.open_cases::text, coalesce(v_to::text, 'pool'));
    end loop;
  end if;

  begin
    update public.profiles set is_active = p_active where id = p_target;
  exception when sqlstate 'P0001' then
    return 'last_founder';
  end;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_active', p_target, v_old::text, p_active::text);
  if not p_active then
    update public.lead_ownership_requests set status = 'cancelled', decided_by = p_actor, decided_at = now()
    where requested_by = p_target and status = 'pending';
    -- Their own follow-ups on cases they did not own also go back to each case's owner (or the unclaimed queue).
    update public.follow_ups f set assigned_to = l.assigned_to
    from public.leads l where l.id = f.lead_id and f.assigned_to = p_target and f.status = 'pending';
  end if;
  return 'saved';
end;
$$;

/* Workspaces ----------------------------------------------------------------------------------------------------- */

alter table public.profiles drop constraint if exists profiles_workspace_fkey;
alter table public.profiles drop constraint if exists profiles_workspace_check;
alter table public.profiles add constraint profiles_workspace_check check (workspace is null or workspace ~ '^[a-z][a-z0-9_]{1,15}$');

-- How many teams a person can work in.
create or replace function public.crm_team_count(uid uuid)
returns integer
language sql
stable
as $$ select count(*)::int from public.teams t where public.crm_in_team(uid, t.id) $$;

-- The viewer narrowed to one team, or (workspace 'all' or null) every team they may see.
create or replace function public.crm_viewer_in(uid uuid, workspace text)
returns table (id uuid, crm_role crm_role, team_full boolean, team_summary boolean, pool boolean, reports_team boolean, insights_team boolean, teams text[])
language sql
stable
as $$
  select v.id, v.crm_role, v.team_full, v.team_summary, v.pool, v.reports_team, v.insights_team,
    case
      when workspace is null or workspace = 'all' then v.teams
      when v.teams is null or workspace = any (v.teams) then array[workspace]
      else array[]::text[]
    end
  from public.crm_viewer(uid) v
$$;

-- The person's workspace: the one they chose last if they still have it ('all' needs two or more teams), otherwise their
-- first team.
create or replace function public.crm_workspace(uid uuid)
returns text
language sql
stable
as $$
  select coalesce(
    (select p.workspace from public.profiles p where p.id = uid and p.workspace is not null
       and ((p.workspace = 'all' and public.crm_team_count(uid) > 1) or (p.workspace <> 'all' and public.crm_in_team(uid, p.workspace)))),
    (select t.id from public.teams t where public.crm_in_team(uid, t.id) order by t.sort, t.id limit 1)
  )
$$;

create or replace function public.crm_set_workspace(uid uuid, workspace text)
returns text
language plpgsql
as $$
begin
  if workspace is null then return 'forbidden'; end if;
  if workspace = 'all' then
    if public.crm_team_count(uid) < 2 then return 'forbidden'; end if;
  elsif not public.crm_in_team(uid, workspace) then
    return 'forbidden';
  end if;
  update public.profiles set workspace = crm_set_workspace.workspace where id = uid;
  return 'saved';
end;
$$;
