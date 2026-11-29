-- Workspaces: staff work in one team at a time (Digital Marketing or Study Abroad), chosen in the CRM's workspace
-- selector and remembered per person.
--
-- The selector is navigation, not access. crm_viewer_in(uid, workspace) is crm_viewer narrowed to one team: the team
-- list becomes that single team when the person may see it, and empty otherwise. It can only remove access, never add
-- it; every list, count, report and export reads through it. A single case page still uses crm_viewer, so a link to a
-- case in the other workspace opens it (and switches workspace) for someone allowed to see it, and "not found" for
-- anyone else.

alter table public.profiles add column if not exists workspace text references public.teams (id);

create or replace function public.crm_viewer_in(uid uuid, workspace text)
returns table (id uuid, crm_role crm_role, team_full boolean, team_summary boolean, pool boolean, reports_team boolean, insights_team boolean, teams text[])
language sql
stable
as $$
  select v.id, v.crm_role, v.team_full, v.team_summary, v.pool, v.reports_team, v.insights_team,
    case
      when workspace is null then v.teams
      when v.teams is null or workspace = any (v.teams) then array[workspace]
      else array[]::text[]
    end
  from public.crm_viewer(uid) v
$$;

-- The person's workspace: the one they chose last if they still have that team, otherwise their first team.
create or replace function public.crm_workspace(uid uuid)
returns text
language sql
stable
as $$
  select coalesce(
    (select p.workspace from public.profiles p where p.id = uid and p.workspace is not null and public.crm_in_team(uid, p.workspace)),
    (select t.id from public.teams t where public.crm_in_team(uid, t.id) order by t.sort, t.id limit 1)
  )
$$;

create or replace function public.crm_set_workspace(uid uuid, workspace text)
returns text
language plpgsql
as $$
begin
  if workspace is null or not public.crm_in_team(uid, workspace) then return 'forbidden'; end if;
  update public.profiles set workspace = crm_set_workspace.workspace where id = uid;
  return 'saved';
end;
$$;
