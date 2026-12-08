import { createHash, randomBytes } from "node:crypto";
import { query } from "@/lib/db/client";
import type { PermissionKey, Role } from "@/lib/crm/access";

/*
 * Team administration. Every function is a database function (migrations 0001, 0010) that checks who may do it (a Founder
 * for anyone; a Manager with team.manage_counsellors for Counsellors in their own teams), refuses self-changes, enforces the
 * locks and writes crm_permission_changes in the same transaction. Invitation tokens are random, shown once, and stored
 * only as a SHA-256 hash.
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

/** An open invitation's details for someone allowed to resend it (checked in SQL). */
export async function invitationForResend(actorId: string, invitationId: string): Promise<{ email: string; name: string; role: Role; teams: string[] } | null> {
  const rows = await query<{ email: string; name: string; role: Role; teams: string[] }>(
    `select email, name, crm_role::text as role, team_ids as teams from crm_invitations
     where id = $2::uuid and crm_can_manage_invitation($1::uuid, $2::uuid)`,
    [actorId, invitationId],
  );
  return rows[0] ?? null;
}

/** The invitation's email could not be sent: it stays listed as not delivered, so it can be resent (decision F10). */
export async function markInvitationEmailFailed(actorId: string, invitationId: string) {
  await query(`select crm_invitation_email_failed($1::uuid, $2::uuid)`, [actorId, invitationId]);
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

type Simple = "saved" | "forbidden" | "self" | "not_found" | "unchanged" | "last_founder" | "invalid" | "unknown" | "locked" | "teams" | "moves" | "target_team" | "scope" | "capacity";

async function call(sql: string, params: unknown[]): Promise<Simple> {
  const rows = await query<{ outcome: Simple }>(sql, params);
  return rows[0]?.outcome ?? "invalid";
}

export function setMemberRole(actorId: string, targetId: string, role: Role) {
  return call(`select crm_set_member_role($1::uuid, $2::uuid, $3::crm_role) as outcome`, [actorId, targetId, role]);
}

/**
 * Deactivate or restore. Deactivating someone who owns open cases needs `moves`: for each team where they own cases, a new
 * owner's ID or "pool" (the team's unclaimed queue). Refused ("moves") until every such team has one (decision Q05).
 */
export function setMemberActive(actorId: string, targetId: string, active: boolean, moves: Record<string, string> = {}) {
  return call(`select crm_set_member_active($1::uuid, $2::uuid, $3, $4::jsonb) as outcome`, [actorId, targetId, active, JSON.stringify(moves)]);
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

/** The CRM-wide default case limit per team (Founders). Null = no limit. */
export function setCapacity(actorId: string, capacity: number | null) {
  return call(`select crm_set_capacity($1::uuid, $2::int) as outcome`, [actorId, capacity]);
}

export type CaseLimitKind = "default" | "custom" | "unlimited";

/**
 * Case limits for Counsellors in one team: the people listed, or (targets null) every active Counsellor the actor may
 * administer there. Founders anywhere; Managers in their own teams (decision Q01).
 */
export async function setCaseLimits(actorId: string, team: string, targets: string[] | null, kind: CaseLimitKind, limit: number | null): Promise<{ outcome: string; changed: number }> {
  const rows = await query<{ o_outcome: string; o_changed: number }>(
    `select o_outcome, o_changed from crm_set_case_limits($1::uuid, $2, $3::uuid[], $4, $5::int)`,
    [actorId, team, targets, kind, limit],
  );
  return { outcome: rows[0]?.o_outcome ?? "invalid", changed: Number(rows[0]?.o_changed ?? 0) };
}

/* Reads for Team & Permissions --------------------------------------------------------------------------- */

export type TeamMembership = {
  team: string;
  /** Open cases they own in this team. */
  openCases: number;
  limitKind: CaseLimitKind;
  limit: number | null;
  /** The limit that applies now (null = none). */
  effectiveLimit: number | null;
};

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
  /** EduVert teams the person belongs to, with their open cases and case limit in each. */
  teams: string[];
  memberships: TeamMembership[];
  /** Whether the viewer may administer this person (a Founder: anyone else; a Manager: Counsellors in their teams). */
  manageable: boolean;
};

export type TeamAdminData = {
  /** The viewer is a Founder (admin.team): roles, role defaults, the CRM-wide limit, stages and the course list. */
  founder: boolean;
  people: TeamPerson[];
  roleDefaults: Record<Role, Partial<Record<PermissionKey, boolean>>>;
  invitations: { id: string; email: string; name: string; role: Role; created_at: string; expires_at: string; created_by_name: string; state: "open" | "expired"; teams: string[]; emailFailed: boolean }[];
  /** Teams the viewer may put people into. */
  teams: { id: string; name: string }[];
  history: { id: string; created_at: string; actor_name: string; change_kind: string; target_name: string | null; target_role: string | null; permission_key: string | null; old_value: string | null; new_value: string | null; invitation_email: string | null; team_id: string | null }[];
  /** CRM-wide default case limit per team; null = no limit. */
  capacity: number | null;
};

/**
 * What Team & Permissions shows the viewer. A Founder sees everyone and every change. A Manager sees the people in their
 * teams (and may administer only the Counsellors among them), the invitations they may manage, and the changes about those
 * people or made by themselves.
 */
export async function teamAdminData(viewerId: string): Promise<TeamAdminData> {
  const [payload] = await query<{ data: Record<string, unknown> }>(
    `with me as (select $1::uuid as id, crm_is_admin($1::uuid) as founder)
     select json_build_object(
       'founder', (select founder from me),
       'people', coalesce((
         select json_agg(json_build_object(
           'id', p.id::text, 'name', p.name, 'email', p.email, 'role', p.crm_role::text, 'is_active', p.is_active, 'deactivated_at', p.deactivated_at,
           'open_leads', crm_open_owned(p.id),
           'overrides', coalesce((select json_object_agg(o.key, o.granted) from crm_user_permissions o where o.user_id = p.id), '{}'::json),
           'effective', coalesce((select json_object_agg(e.key, e.granted) from crm_effective_permissions(p.id) e), '{}'::json),
           'teams', array(select pt.team_id from profile_teams pt where pt.profile_id = p.id order by pt.team_id),
           'memberships', coalesce((select json_agg(json_build_object('team', pt.team_id, 'openCases', crm_open_owned(p.id, pt.team_id),
               'limitKind', pt.case_limit_kind, 'limit', pt.case_limit, 'effectiveLimit', crm_case_limit(p.id, pt.team_id)) order by pt.team_id)
             from profile_teams pt where pt.profile_id = p.id), '[]'::json),
           'manageable', crm_can_manage((select id from me), p.id)
         ) order by p.is_active desc, case p.crm_role when 'founder' then 0 when 'sales_manager' then 1 else 2 end, p.name)
         from profiles p
         where not p.hidden and ((select founder from me) or p.id = (select id from me)
           or exists (select 1 from profile_teams pt where pt.profile_id = p.id and crm_in_team((select id from me), pt.team_id)))
       ), '[]'::json),
       'roleDefaults', coalesce((select json_object_agg(role, grants) from (
         select r.role::text as role, json_object_agg(r.key, r.granted) as grants from crm_role_permissions r group by r.role
       ) g), '{}'::json),
       'invitations', coalesce((
         select json_agg(json_build_object('id', i.id::text, 'email', i.email, 'name', i.name, 'role', i.crm_role::text, 'created_at', i.created_at,
           'expires_at', i.expires_at, 'created_by_name', coalesce(cp.name, 'Setup'), 'state', case when i.expires_at <= now() then 'expired' else 'open' end,
           'teams', coalesce(i.team_ids, '{}'), 'emailFailed', i.email_failed_at is not null) order by i.created_at desc)
         from crm_invitations i left join profiles cp on cp.id = i.created_by and not cp.hidden
         where i.revoked_at is null and i.accepted_at is null and crm_can_manage_invitation((select id from me), i.id)
       ), '[]'::json),
       'history', coalesce((
         select json_agg(h order by h.created_at desc) from (
           select c.id::text, c.created_at, coalesce(a.name, 'Setup') as actor_name, c.change_kind, t.name as target_name, c.target_role::text as target_role,
             c.permission_key, c.old_value, c.new_value, i.email as invitation_email, c.team_id
           from crm_permission_changes c
           left join profiles a on a.id = c.actor_id and not a.hidden
           left join profiles t on t.id = c.target_user_id and not t.hidden
           left join crm_invitations i on i.id = c.target_invitation_id
           where not exists (select 1 from profiles h where h.id = c.target_user_id and h.hidden)
             and ((select founder from me) or c.actor_id = (select id from me) or (c.target_user_id is not null and crm_can_manage((select id from me), c.target_user_id)))
           order by c.created_at desc
           limit 100
         ) h
       ), '[]'::json),
       'capacity', (select associate_capacity from crm_settings where id = 1),
       'teams', coalesce((select json_agg(json_build_object('id', t.id, 'name', t.name) order by t.sort, t.id) from teams t
         where (select founder from me) or crm_can_staff_teams((select id from me), array[t.id])), '[]'::json)
     ) as data`,
    [viewerId],
  );
  const data = payload?.data ?? {};
  const list = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : []);
  return {
    founder: data.founder === true,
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
      memberships: list(row.memberships).map((m) => ({
        team: String(m.team),
        openCases: Number(m.openCases ?? 0),
        limitKind: m.limitKind === "custom" || m.limitKind === "unlimited" ? m.limitKind : "default",
        limit: m.limit == null ? null : Number(m.limit),
        effectiveLimit: m.effectiveLimit == null ? null : Number(m.effectiveLimit),
      })),
      manageable: row.manageable === true,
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
      emailFailed: row.emailFailed === true,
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
      team_id: row.team_id == null ? null : String(row.team_id),
    })),
    capacity: data.capacity == null ? null : Number(data.capacity),
  };
}


/** Replace a person's teams (at least one, decision Q06). Refused while they own open cases in a team they would leave. */
export async function setMemberTeams(actorId: string, targetId: string, teams: string[]): Promise<"saved" | "forbidden" | "not_found" | "invalid" | "owns_leads" | "teams" | "self" | "unchanged"> {
  const rows = await query<{ outcome: "saved" | "forbidden" | "not_found" | "invalid" | "owns_leads" | "teams" | "self" | "unchanged" }>(
    `select crm_set_member_teams($1::uuid, $2::uuid, $3::text[]) as outcome`,
    [actorId, targetId, teams],
  );
  return rows[0]?.outcome ?? "invalid";
}
