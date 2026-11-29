import { createHash, randomBytes } from "node:crypto";
import { query } from "@/lib/db/client";
import type { PermissionKey, Role } from "@/lib/crm/access";

/*
 * Founder-only administration. Every function is a database function (db/migrations/0009_crm_admin.sql) that checks
 * admin.team for the actor, refuses self-changes, enforces the locks and writes crm_permission_changes in the same
 * transaction. Invitation tokens are random, shown once, and stored only as a SHA-256 hash.
 */

export const INVITATION_DAYS = 7;

export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createInvitation(input: { actorId: string; email: string; name: string; role: Role; teams: string[] }): Promise<{
  outcome: "invited" | "forbidden" | "email_in_use" | "invalid" | "teams";
  invitationId: string | null;
  token: string | null;
}> {
  const token = randomBytes(32).toString("base64url");
  const rows = await query<{ o_outcome: "invited" | "forbidden" | "email_in_use" | "invalid" | "teams"; o_invitation: string | null }>(
    `select o_outcome, o_invitation::text from crm_create_invitation($1::uuid, $2, $3, $4::crm_role, $5, $6, $7::text[])`,
    [input.actorId, input.email, input.name, input.role, hashInvitationToken(token), INVITATION_DAYS, input.teams],
  );
  const outcome = rows[0]?.o_outcome ?? "invalid";
  return { outcome, invitationId: rows[0]?.o_invitation ?? null, token: outcome === "invited" ? token : null };
}

export async function revokeInvitation(actorId: string, invitationId: string): Promise<"revoked" | "forbidden" | "not_pending"> {
  const rows = await query<{ outcome: "revoked" | "forbidden" | "not_pending" }>(`select crm_revoke_invitation($1::uuid, $2::uuid) as outcome`, [actorId, invitationId]);
  return rows[0]?.outcome ?? "not_pending";
}

export type PasswordAcceptOutcome = "accepted" | "invalid" | "expired" | "revoked" | "used" | "email_in_use";

/** Accepts an invitation with a password the person chose (already hashed). One transaction; see migration 0007. */
export async function acceptInvitationWithPasswordRecord(input: { token: string; userId: string; passwordHash: string }): Promise<{ outcome: PasswordAcceptOutcome; email: string | null }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(input.token)) return { outcome: "invalid", email: null };
  const rows = await query<{ o_outcome: PasswordAcceptOutcome; o_email: string | null }>(
    `select o_outcome, o_email from crm_accept_invitation_password($1, $2::uuid, $3)`,
    [hashInvitationToken(input.token), input.userId, input.passwordHash],
  );
  return { outcome: rows[0]?.o_outcome ?? "invalid", email: rows[0]?.o_email ?? null };
}

/** An open invitation's details for the admin who resends it (Founders only, checked in SQL). */
export async function invitationForResend(actorId: string, invitationId: string): Promise<{ email: string; name: string; role: Role; teams: string[] } | null> {
  const rows = await query<{ email: string; name: string; role: Role; teams: string[] }>(
    `select email, name, crm_role::text as role, team_ids as teams from crm_invitations
     where id = $2::uuid and accepted_at is null and revoked_at is null and crm_is_admin($1::uuid)`,
    [actorId, invitationId],
  );
  return rows[0] ?? null;
}

export async function revokeSessionsRecord(actorId: string, targetId: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_revoke_sessions($1::uuid, $2::uuid) as outcome`, [actorId, targetId]);
  return rows[0]?.outcome ?? "not_found";
}

export async function passwordResetTarget(actorId: string, targetId: string): Promise<{ outcome: string; email: string | null }> {
  const rows = await query<{ o_outcome: string; o_email: string | null }>(`select o_outcome, o_email from crm_password_reset_target($1::uuid, $2::uuid)`, [actorId, targetId]);
  return { outcome: rows[0]?.o_outcome ?? "not_found", email: rows[0]?.o_email ?? null };
}

export async function recordInviteSent(actorId: string, invitationId: string) {
  await query(`insert into crm_permission_changes (actor_id, change_kind, target_invitation_id) values ($1::uuid, 'invite_sent', $2::uuid)`, [actorId, invitationId]);
}

export async function invitationPreview(token: string): Promise<{ state: "open" | "expired" | "revoked" | "used" | "invalid"; role: Role | null; name: string | null; email: string | null; teams: string[] }> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { state: "invalid", role: null, name: null, email: null, teams: [] };
  const rows = await query<{ state: "open" | "expired" | "revoked" | "used"; role: Role; name: string; email: string; teams: string[] }>(
    `select case when accepted_at is not null then 'used' when revoked_at is not null then 'revoked' when expires_at <= now() then 'expired' else 'open' end as state,
       crm_role::text as role, name, email, team_ids as teams
     from crm_invitations where token_hash = $1`,
    [hashInvitationToken(token)],
  );
  const row = rows[0];
  if (!row) return { state: "invalid", role: null, name: null, email: null, teams: [] };
  const open = row.state === "open";
  return { state: row.state, role: row.role, name: open ? row.name : null, email: open ? row.email : null, teams: open ? row.teams : [] };
}

type Simple = "saved" | "forbidden" | "self" | "not_found" | "unchanged" | "last_founder" | "invalid" | "unknown" | "locked";

async function call(sql: string, params: unknown[]): Promise<Simple> {
  const rows = await query<{ outcome: Simple }>(sql, params);
  return rows[0]?.outcome ?? "invalid";
}

export function setMemberRole(actorId: string, targetId: string, role: Role) {
  return call(`select crm_set_member_role($1::uuid, $2::uuid, $3::crm_role) as outcome`, [actorId, targetId, role]);
}

export function setMemberActive(actorId: string, targetId: string, active: boolean) {
  return call(`select crm_set_member_active($1::uuid, $2::uuid, $3) as outcome`, [actorId, targetId, active]);
}

export function setMemberName(actorId: string, targetId: string, name: string) {
  return call(`select crm_set_member_name($1::uuid, $2::uuid, $3) as outcome`, [actorId, targetId, name]);
}

export function setRolePermission(actorId: string, role: Role, key: PermissionKey, granted: boolean) {
  return call(`select crm_set_role_permission($1::uuid, $2::crm_role, $3, $4) as outcome`, [actorId, role, key, granted]);
}

/** granted null removes the override. */
export function setUserPermission(actorId: string, targetId: string, key: PermissionKey, granted: boolean | null) {
  return call(`select crm_set_user_permission($1::uuid, $2::uuid, $3, $4) as outcome`, [actorId, targetId, key, granted]);
}

export function setCapacity(actorId: string, capacity: number) {
  return call(`select crm_set_capacity($1::uuid, $2) as outcome`, [actorId, capacity]);
}

/* Reads for Team & Permissions (callers check admin.team first) ------------------------------------------- */

export type TeamPerson = {
  id: string;
  name: string;
  email: string;
  role: Role;
  is_active: boolean;
  deactivated_at: string | null;
  open_leads: number;
  overrides: Partial<Record<PermissionKey, boolean>>;
  effective: Partial<Record<PermissionKey, boolean>>;
  /** EduVert teams the person belongs to (Founders and anyone with teams.all see every team regardless). */
  teams: string[];
};

export type TeamAdminData = {
  people: TeamPerson[];
  roleDefaults: Record<Role, Partial<Record<PermissionKey, boolean>>>;
  invitations: { id: string; email: string; name: string; role: Role; created_at: string; expires_at: string; created_by_name: string; state: "open" | "expired"; teams: string[] }[];
  teams: { id: string; name: string }[];
  history: { id: string; created_at: string; actor_name: string; change_kind: string; target_name: string | null; target_role: string | null; permission_key: string | null; old_value: string | null; new_value: string | null; invitation_email: string | null }[];
  capacity: number;
};

export async function teamAdminData(): Promise<TeamAdminData> {
  const [payload] = await query<{ data: Record<string, unknown> }>(
    `select json_build_object(
       'people', coalesce((
         select json_agg(json_build_object(
           'id', p.id::text, 'name', p.name, 'email', p.email, 'role', p.crm_role::text, 'is_active', p.is_active, 'deactivated_at', p.deactivated_at,
           'open_leads', crm_open_owned(p.id),
           'overrides', coalesce((select json_object_agg(o.key, o.granted) from crm_user_permissions o where o.user_id = p.id), '{}'::json),
           'effective', coalesce((select json_object_agg(e.key, e.granted) from crm_effective_permissions(p.id) e), '{}'::json),
           'teams', array(select pt.team_id from profile_teams pt where pt.profile_id = p.id order by pt.team_id)
         ) order by p.is_active desc, case p.crm_role when 'founder' then 0 when 'sales_manager' then 1 else 2 end, p.name)
         from profiles p
       ), '[]'::json),
       'roleDefaults', coalesce((select json_object_agg(role, grants) from (
         select r.role::text as role, json_object_agg(r.key, r.granted) as grants from crm_role_permissions r group by r.role
       ) g), '{}'::json),
       'invitations', coalesce((
         select json_agg(json_build_object('id', i.id::text, 'email', i.email, 'name', i.name, 'role', i.crm_role::text, 'created_at', i.created_at,
           'expires_at', i.expires_at, 'created_by_name', cp.name, 'state', case when i.expires_at <= now() then 'expired' else 'open' end,
           'teams', coalesce(i.team_ids, '{}')) order by i.created_at desc)
         from crm_invitations i join profiles cp on cp.id = i.created_by
         where i.revoked_at is null and i.accepted_at is null
       ), '[]'::json),
       'history', coalesce((
         select json_agg(h order by h.created_at desc) from (
           select c.id::text, c.created_at, a.name as actor_name, c.change_kind, t.name as target_name, c.target_role::text as target_role,
             c.permission_key, c.old_value, c.new_value, i.email as invitation_email
           from crm_permission_changes c
           join profiles a on a.id = c.actor_id
           left join profiles t on t.id = c.target_user_id
           left join crm_invitations i on i.id = c.target_invitation_id
           order by c.created_at desc
           limit 100
         ) h
       ), '[]'::json),
       'capacity', (select associate_capacity from crm_settings where id = 1),
       'teams', coalesce((select json_agg(json_build_object('id', t.id, 'name', t.name) order by t.id) from teams t), '[]'::json)
     ) as data`,
  );
  const data = payload?.data ?? {};
  const list = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
  return {
    people: list(data.people).map((row) => ({
      id: String(row.id),
      name: String(row.name),
      email: String(row.email),
      role: row.role as Role,
      is_active: row.is_active === true,
      deactivated_at: row.deactivated_at == null ? null : String(row.deactivated_at),
      open_leads: Number(row.open_leads ?? 0),
      overrides: (row.overrides ?? {}) as Partial<Record<PermissionKey, boolean>>,
      effective: (row.effective ?? {}) as Partial<Record<PermissionKey, boolean>>,
      teams: Array.isArray(row.teams) ? row.teams.map(String) : [],
    })),
    roleDefaults: Object.assign(
      { founder: {}, sales_manager: {}, sales_associate: {} },
      (data.roleDefaults ?? {}) as Partial<Record<Role, Partial<Record<PermissionKey, boolean>>>>,
    ),
    invitations: list(data.invitations).map((row) => ({
      id: String(row.id),
      email: String(row.email),
      name: String(row.name),
      role: row.role as Role,
      created_at: String(row.created_at),
      expires_at: String(row.expires_at),
      created_by_name: String(row.created_by_name ?? ""),
      state: row.state === "expired" ? "expired" : "open",
      teams: Array.isArray(row.teams) ? row.teams.map(String) : [],
    })),
    teams: list(data.teams).map((row) => ({ id: String(row.id), name: String(row.name) })),
    history: list(data.history).map((row) => ({
      id: String(row.id),
      created_at: String(row.created_at),
      actor_name: String(row.actor_name ?? ""),
      change_kind: String(row.change_kind),
      target_name: row.target_name == null ? null : String(row.target_name),
      target_role: row.target_role == null ? null : String(row.target_role),
      permission_key: row.permission_key == null ? null : String(row.permission_key),
      old_value: row.old_value == null ? null : String(row.old_value),
      new_value: row.new_value == null ? null : String(row.new_value),
      invitation_email: row.invitation_email == null ? null : String(row.invitation_email),
    })),
    capacity: Number(data.capacity ?? 20),
  };
}

/** Ownership history for one lead (people with full access to it). */
export async function ownershipHistory(leadId: string) {
  return query<{ kind: string; previous_name: string | null; new_name: string | null; actor_name: string; reason_code: string | null; reason_note: string | null; created_at: string }>(
    `select e.kind, pp.name as previous_name, np.name as new_name, a.name as actor_name, e.reason_code, e.reason_note, e.created_at::text
     from lead_ownership_events e
     left join profiles pp on pp.id = e.previous_owner
     left join profiles np on np.id = e.new_owner
     join profiles a on a.id = e.actor_id
     where e.lead_id = $1::uuid
     order by e.created_at desc limit 50`,
    [leadId],
  );
}

/** Replace a person's teams (Founders). Refused while they own open leads in a team they would leave. */
export async function setMemberTeams(actorId: string, targetId: string, teams: string[]): Promise<"saved" | "forbidden" | "not_found" | "invalid" | "owns_leads"> {
  const rows = await query<{ outcome: "saved" | "forbidden" | "not_found" | "invalid" | "owns_leads" }>(
    `select crm_set_member_teams($1::uuid, $2::uuid, $3::text[]) as outcome`,
    [actorId, targetId, teams],
  );
  return rows[0]?.outcome ?? "invalid";
}
