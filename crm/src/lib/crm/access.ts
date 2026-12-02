/*
 * Roles, permissions and lead access. Pure: no I/O.
 *
 * The database is the authority. The migrations hold the same catalog (0001, 0010), and every read and write
 * resolves permissions there (crm_perm, crm_viewer, crm_access_level, crm_can_edit) inside the statement that reads or
 * writes. This file mirrors those rules so the server can shape responses a second time (defence in depth), the screens
 * can decide what to offer, and the rules can be unit-tested. The DB test suite checks that the two catalogs match.
 */

import { normalisePhone } from "@/lib/crm/phone";

export const ROLES = ["founder", "sales_manager", "sales_associate"] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_LABEL: Record<Role, string> = {
  founder: "Founder",
  sales_manager: "Manager",
  sales_associate: "Counsellor",
};

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export type PermissionKey =
  | "teams.all"
  | "pool.view"
  | "leads.claim"
  | "team.view_summary"
  | "team.view_full"
  | "team.edit"
  | "team.assign"
  | "team.exceed_capacity"
  | "reports.team"
  | "insights.team"
  | "leads.export"
  | "team.manage_counsellors"
  | "admin.team";

export type Permission = {
  key: PermissionKey;
  label: string;
  requires: PermissionKey | null;
  /** A fixed answer per role. null = configurable by a Founder. */
  locks: Record<Role, boolean | null>;
};

const lock = (founder: boolean | null, manager: boolean | null, associate: boolean | null): Record<Role, boolean | null> => ({
  founder,
  sales_manager: manager,
  sales_associate: associate,
});

export const PERMISSIONS: readonly Permission[] = [
  { key: "teams.all", label: "All teams", requires: null, locks: lock(true, null, false) },
  { key: "pool.view", label: "See unclaimed enquiries", requires: null, locks: lock(true, null, null) },
  { key: "leads.claim", label: "Claim enquiries", requires: null, locks: lock(true, null, null) },
  { key: "team.view_summary", label: "See team cases (summary)", requires: null, locks: lock(true, null, null) },
  { key: "team.view_full", label: "See team cases in full", requires: "team.view_summary", locks: lock(true, null, null) },
  { key: "team.edit", label: "Work on team cases", requires: "team.view_full", locks: lock(true, null, null) },
  { key: "team.assign", label: "Assign and reassign cases", requires: "team.view_summary", locks: lock(true, null, null) },
  { key: "team.exceed_capacity", label: "Assign beyond capacity", requires: "team.assign", locks: lock(true, null, null) },
  { key: "reports.team", label: "Team Today and Follow-ups", requires: "team.view_summary", locks: lock(true, null, null) },
  { key: "insights.team", label: "Team Insights", requires: null, locks: lock(true, null, null) },
  { key: "leads.export", label: "Export cases", requires: null, locks: lock(true, null, null) },
  { key: "team.manage_counsellors", label: "Manage Counsellors", requires: null, locks: lock(true, null, false) },
  { key: "admin.team", label: "Team & Permissions", requires: null, locks: lock(true, false, false) },
];

const BY_KEY = new Map(PERMISSIONS.map((permission) => [permission.key, permission]));

export function isPermissionKey(value: unknown): value is PermissionKey {
  return typeof value === "string" && BY_KEY.has(value as PermissionKey);
}

/** The approved defaults for configurable entries (the database seeds the same values). Missing = off. */
export const DEFAULT_GRANTS: Record<Role, Partial<Record<PermissionKey, boolean>>> = {
  founder: {},
  sales_manager: {
    "pool.view": true,
    "leads.claim": true,
    "team.view_summary": true,
    "team.view_full": true,
    "team.edit": true,
    "team.assign": true,
    "reports.team": true,
    "team.manage_counsellors": true,
  },
  sales_associate: { "pool.view": true, "leads.claim": true },
};

export function roleLock(role: Role, key: PermissionKey): boolean | null {
  return BY_KEY.get(key)?.locks[role] ?? null;
}

type Grants = Partial<Record<PermissionKey, boolean>>;

function rawPermission(subject: { role: Role; active: boolean; roleDefaults: Grants; overrides: Grants }, key: PermissionKey): boolean {
  if (!subject.active || !BY_KEY.has(key)) return false;
  const locked = roleLock(subject.role, key);
  if (locked !== null) return locked;
  return subject.overrides[key] ?? subject.roleDefaults[key] ?? false;
}

/** Same rule as crm_perm: inactive or unknown -> no; a lock wins; then the override, then the role default; requirements must hold. */
export function effectivePermission(subject: { role: Role; active: boolean; roleDefaults: Grants; overrides: Grants }, key: PermissionKey): boolean {
  let current: PermissionKey | null = key;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (!rawPermission(subject, current)) return false;
    current = BY_KEY.get(current)?.requires ?? null;
  }
  return current === null;
}

/** Whether an override may be set at all. Never on yourself; never on a locked entry. (Who may set it is decided in SQL.) */
export function canChangeOverride(input: { actorId: string; targetId: string; targetRole: Role; key: PermissionKey }): "ok" | "self" | "locked" {
  if (input.actorId === input.targetId) return "self";
  if (roleLock(input.targetRole, input.key) !== null) return "locked";
  return "ok";
}

/* Lead access ------------------------------------------------------------------------------------------- */

export type Access = "full" | "summary" | "pool" | "none";

export type AccessViewer = { id: string; teamFull: boolean; teamSummary: boolean; pool: boolean };

/** Same rule as crm_access_level. */
export function accessLevel(viewer: AccessViewer | null, owner: string | null, status: string): Access {
  if (!viewer) return "none";
  if (owner !== null && owner === viewer.id) return "full";
  if (viewer.teamFull) return "full";
  if (viewer.teamSummary) return "summary";
  if (owner === null && viewer.pool && status !== "won" && status !== "lost") return "pool";
  return "none";
}

/**
 * Before claiming: the enquiry ID, what was asked about (team, course or destination, intake, stage), where it came from
 * and when it arrived. Nothing identifying.
 */
export const POOL_FIELDS = [
  "id", "reference", "status", "source", "utm_source", "created_at", "incomplete",
  "team_id", "program_kind", "program", "program_label", "programmes", "intake", "intake_month", "stage_key", "stage_label",
] as const;

/** Oversight: who, what stage, who owns it, and when things happened. No contact details, free text, money or click ids. */
export const SUMMARY_FIELDS = [
  "full_name",
  "assigned_to",
  "assignee_name",
  "last_contacted_at",
  "reached_at",
  "next_follow_up_at",
  "qualified_at",
  "first_qualified_at",
  "closed_at",
  "updated_at",
  "utm_medium",
  "utm_campaign",
  "likely_duplicate",
  "last_submission_at",
] as const;

/** Only with full access. Listed so the three sets can be checked for overlap. */
export const FULL_ONLY_FIELDS = [
  "whatsapp_number",
  "utm_content",
  "utm_term",
  "gclid",
  "fbclid",
  "landing_page_url",
  "cta_source",
  "lost_reason",
  "qualified_by",
  "qualification_note",
  "qualification_revoked_at",
  "next_follow_up_id",
  "next_follow_up_note",
  "next_follow_up_assigned_to",
  "submission_id",
  "student_id",
  "contact_id",
] as string[];

const POOL_SET = new Set<string>(POOL_FIELDS);
const SUMMARY_SET = new Set<string>([...POOL_FIELDS, ...SUMMARY_FIELDS]);

/**
 * Keeps only the fields the access level allows, by allowlist (a field nobody listed is dropped below full).
 * The SQL already returns null for hidden fields; this removes the keys too, so nothing hidden is serialised.
 */
export function shapeLead<T extends Record<string, unknown>>(row: T, access: Access): (Partial<T> & { access: Access }) | null {
  if (access === "none") return null;
  if (access === "full") return { ...row, access };
  const allowed = access === "pool" ? POOL_SET : SUMMARY_SET;
  const shaped: Record<string, unknown> = { access };
  for (const [key, value] of Object.entries(row)) if (allowed.has(key)) shaped[key] = value;
  return shaped as Partial<T> & { access: Access };
}

/* Ownership changes -------------------------------------------------------------------------------------- */

export const REASONS = [
  { code: "workload", label: "Workload or capacity" },
  { code: "availability", label: "Availability" },
  { code: "language_region", label: "Language or region fit" },
  { code: "expertise", label: "Expertise fit" },
  { code: "escalation", label: "Escalation" },
  { code: "team_change", label: "Team change or departure" },
  { code: "other", label: "Other" },
] as const;

export type ReasonCode = (typeof REASONS)[number]["code"];

export function reasonLabel(code: string | null | undefined): string {
  return REASONS.find((reason) => reason.code === code)?.label ?? "No reason given";
}

/** Same rule as crm_reason_ok. */
export function reasonOk(code: string, note: string): boolean {
  if (!REASONS.some((reason) => reason.code === code)) return false;
  if (note.length > 500) return false;
  return code !== "other" || note.trim().length >= 3;
}

/** A complete Indian mobile number (+91…), or null. Partial numbers are refused, so lookup cannot be used to browse. */
export function normaliseLookupPhone(input: string): string | null {
  return normalisePhone(input);
}


/**
 * Like shapeLead, but keeps every key and sets the hidden ones to null, so typed rows keep their shape. Used on every row
 * the server returns, after the SQL has already returned null for the same fields.
 */
export function blankHidden<T extends Record<string, unknown>>(row: T, access: Access): T {
  if (access === "full") return row;
  const allowed = access === "pool" ? POOL_SET : access === "summary" ? SUMMARY_SET : new Set<string>(["id"]);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    if (key === "access" || allowed.has(key)) out[key] = value;
    else out[key] = Array.isArray(value) ? [] : null;
  }
  return out as T;
}

/** The SQL expression for one lead_directory column at the row's access level (alias.access must exist). */
export function tierSql(column: string, alias = "d", as: string = column): string {
  if (POOL_SET.has(column)) return `${alias}.${column} as ${as}`;
  if (SUMMARY_SET.has(column)) return `case when ${alias}.access in ('full', 'summary') then ${alias}.${column} end as ${as}`;
  return `case when ${alias}.access = 'full' then ${alias}.${column} end as ${as}`;
}
