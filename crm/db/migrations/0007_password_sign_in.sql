-- Invite-only email and password sign-in (replaces Google sign-in).
--
-- crm_accept_invitation_password: the invited person opens the emailed link and sets their own password. In one
--   transaction: the sign-in identity (auth_user, email marked verified because the link reached that mailbox), its
--   password account (auth_account, provider "credential", hash computed by the app with Better Auth's hasher), the CRM
--   profile with the invited role and teams, and the invitation marked used. Admins never see or set a password.
-- crm_auth_throttle: attempt limits per account (email), on top of Better Auth's per-IP limits. Keys hold a hash of the
--   email, never the email itself.
-- crm_revoke_sessions / crm_password_reset_target: admin actions, recorded in crm_permission_changes.
-- mail_capture: outgoing mail kept in the database instead of being sent. Used only when EMAIL_PROVIDER=capture, which
--   the app refuses outside local development and staging. Production never writes here.

alter table public.crm_permission_changes drop constraint if exists crm_permission_changes_change_kind_check;
alter table public.crm_permission_changes add constraint crm_permission_changes_change_kind_check check (change_kind = any (array[
  'role_default', 'user_override', 'user_role', 'user_active', 'user_name', 'capacity', 'invite_created', 'invite_revoked',
  'invite_accepted', 'user_teams', 'sessions_revoked', 'password_reset_sent', 'invite_sent'
]::text[]));

create or replace function public.crm_accept_invitation_password(p_token_hash text, p_user uuid, p_password_hash text)
returns table (o_outcome text, o_email text)
language plpgsql
as $$
declare
  v_inv public.crm_invitations%rowtype;
begin
  select * into v_inv from public.crm_invitations where token_hash = p_token_hash for update;
  if not found then return query select 'invalid'::text, null::text; return; end if;
  if v_inv.accepted_at is not null then return query select 'used'::text, null::text; return; end if;
  if v_inv.revoked_at is not null then return query select 'revoked'::text, null::text; return; end if;
  if v_inv.expires_at <= now() then return query select 'expired'::text, null::text; return; end if;
  if coalesce(length(p_password_hash), 0) < 20 then return query select 'invalid'::text, null::text; return; end if;
  if exists (select 1 from public.profiles where lower(email) = v_inv.email)
     or exists (select 1 from public.auth_user where lower(email) = v_inv.email) then
    return query select 'email_in_use'::text, null::text; return;
  end if;
  insert into public.auth_user (id, name, email, "emailVerified", "createdAt", "updatedAt") values (p_user, v_inv.name, v_inv.email, true, now(), now());
  insert into public.auth_account ("accountId", "providerId", "userId", password, "createdAt", "updatedAt")
  values (p_user::text, 'credential', p_user, p_password_hash, now(), now());
  insert into public.profiles (id, name, email, crm_role, is_active) values (p_user, v_inv.name, v_inv.email, v_inv.crm_role, true);
  insert into public.profile_teams (profile_id, team_id, added_by)
  select p_user, t, v_inv.created_by from unnest(v_inv.team_ids) t on conflict do nothing;
  update public.crm_invitations set accepted_at = now(), accepted_profile_id = p_user where id = v_inv.id;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, target_invitation_id, target_role, new_value)
  values (p_user, 'invite_accepted', p_user, v_inv.id, v_inv.crm_role, v_inv.email);
  return query select 'accepted'::text, v_inv.email;
end;
$$;

/* Attempt limits per account ------------------------------------------------------------------------------- */

create table if not exists public.crm_auth_throttle (
  key text primary key check (key ~ '^[a-z_]+:[0-9a-f]{64}$'),
  failures integer not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);

-- Seconds until the key may try again (0 = now).
create or replace function public.crm_auth_wait(p_key text)
returns integer
language sql
stable
as $$
  select coalesce((select greatest(ceil(extract(epoch from (locked_until - now())))::int, 0) from public.crm_auth_throttle where key = p_key), 0)
$$;

-- Counts one attempt. After p_max attempts inside p_window seconds, the key is locked for p_lock seconds.
create or replace function public.crm_auth_count(p_key text, p_max integer, p_window integer, p_lock integer)
returns integer
language plpgsql
as $$
declare
  v public.crm_auth_throttle%rowtype;
begin
  insert into public.crm_auth_throttle (key, failures, window_start) values (p_key, 0, now()) on conflict (key) do nothing;
  select * into v from public.crm_auth_throttle where key = p_key for update;
  if v.window_start < now() - make_interval(secs => p_window) then
    v.failures := 0;
    v.window_start := now();
  end if;
  v.failures := v.failures + 1;
  update public.crm_auth_throttle set failures = v.failures, window_start = v.window_start,
    locked_until = case when v.failures >= p_max then now() + make_interval(secs => p_lock) else locked_until end
  where key = p_key;
  return v.failures;
end;
$$;

create or replace function public.crm_auth_clear(p_key text)
returns void
language sql
as $$ delete from public.crm_auth_throttle where key = p_key $$;

/* Admin actions -------------------------------------------------------------------------------------------- */

-- Signs a person out everywhere without disabling them (a lost phone, a shared computer).
create or replace function public.crm_revoke_sessions(p_actor uuid, p_target uuid)
returns text
language plpgsql
as $$
declare
  v_count integer;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if not exists (select 1 from public.profiles where id = p_target) then return 'not_found'; end if;
  delete from public.auth_session where "userId" = p_target;
  get diagnostics v_count = row_count;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, new_value) values (p_actor, 'sessions_revoked', p_target, v_count::text);
  return 'saved';
end;
$$;

-- The email to send an admin-requested reset link to: only an active member, only by an admin. Recorded.
create or replace function public.crm_password_reset_target(p_actor uuid, p_target uuid)
returns table (o_outcome text, o_email text)
language plpgsql
as $$
declare
  v_email text;
begin
  if not public.crm_is_admin(p_actor) then return query select 'forbidden'::text, null::text; return; end if;
  select u.email into v_email from public.profiles p join public.auth_user u on u.id = p.id where p.id = p_target and p.is_active;
  if v_email is null then return query select 'not_found'::text, null::text; return; end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id) values (p_actor, 'password_reset_sent', p_target);
  return query select 'saved'::text, v_email;
end;
$$;

/* Mail capture (local development and staging only) -------------------------------------------------------- */

create table if not exists public.mail_capture (
  id uuid primary key default gen_random_uuid(),
  sent_at timestamptz not null default now(),
  to_address text not null,
  kind text not null,
  subject text not null,
  body_text text not null
);
create index if not exists mail_capture_to_idx on public.mail_capture (to_address, sent_at desc);
