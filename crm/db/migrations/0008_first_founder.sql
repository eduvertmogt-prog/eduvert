-- The first Founder of a new CRM database. Invitations normally come from a Founder, so an empty database needs one
-- invitation created by an operator. crm_first_founder_invitation works only while no active Founder exists; after that it
-- refuses, and every further person is invited from the CRM. The invitee still chooses their own password.
alter table public.crm_invitations alter column created_by drop not null;

create or replace function public.crm_first_founder_invitation(p_email text, p_name text, p_token_hash text, p_days integer)
returns text
language plpgsql
as $$
begin
  perform pg_advisory_xact_lock(hashtext('crm_first_founder'));
  if exists (select 1 from public.profiles where crm_role = 'founder' and is_active) then return 'founders_exist'; end if;
  update public.crm_invitations set revoked_at = now() where created_by is null and accepted_at is null and revoked_at is null;
  insert into public.crm_invitations (email, name, crm_role, token_hash, created_by, expires_at, team_ids)
  values (lower(btrim(p_email)), btrim(p_name), 'founder', p_token_hash, null, now() + make_interval(days => p_days), '{}');
  return 'invited';
end;
$$;
