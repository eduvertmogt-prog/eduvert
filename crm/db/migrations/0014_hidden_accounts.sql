-- Hidden accounts -------------------------------------------------------------------------------------------------
--
-- A Founder's break-glass / test account that appears in no CRM screen and can only be changed in the database.
-- `profiles.hidden` marks such a row. The application's people, invitation and history queries leave hidden rows out
-- (src/lib/db/admin.ts, src/lib/crm/data.ts), and crm_can_manage below refuses a hidden target, so no one — not even
-- another Founder — can deactivate, rename or re-role it from the UI. Removing or revealing it is a deliberate database
-- change (set hidden = false, or delete the row). The account keeps full Founder access and its actions are still
-- written to the audit tables (crm_permission_changes, lead_activities), so the backend record stays complete.
--
-- Idempotent: safe to run more than once.

alter table public.profiles add column if not exists hidden boolean not null default false;

-- Same as 0010, with one added guard: a hidden target can never be managed through the application.
create or replace function public.crm_can_manage(p_actor uuid, p_target uuid)
returns boolean
language sql
stable
as $$
  select p_actor is distinct from p_target
    and exists (select 1 from public.profiles where id = p_target)
    and not exists (select 1 from public.profiles where id = p_target and hidden)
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
