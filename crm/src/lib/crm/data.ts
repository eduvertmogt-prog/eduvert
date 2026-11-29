import { query } from "@/lib/db/client";
import { blankHidden, isRole, tierSql, type Access, type PermissionKey, type Role } from "@/lib/crm/access";
import type { DetailSource, SourceKind } from "@/lib/crm/source";
import { istDateBound, istDayRange } from "@/lib/crm/time";

export const LEAD_PAGE_SIZE = 25;
const UNAVAILABLE = "This service is unavailable right now.";

const STATUSES = new Set(["new", "contacting", "interested", "proposal_sent", "won", "lost"]);
const QUALITIES = new Set(["unrated", "hot", "warm", "cold"]);

/**
 * A lead as one viewer may see it. Fields above the viewer's access level for this lead are null (see access.ts for the
 * allowlists); `access` says which level applied.
 */
export type LeadDirectoryRow = {
  id: string;
  access: Access;
  reference: string;
  full_name: string | null;
  whatsapp_number: string | null;
  form_status: "incomplete" | "complete";
  completed_at: string | null;
  status: string;
  lead_quality: string;
  assigned_to: string | null;
  assignee_name: string | null;
  source: string;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  utm_term: string | null;
  gclid: string | null;
  fbclid: string | null;
  landing_page_url: string | null;
  cta_source: string | null;
  created_at: string;
  updated_at: string;
  last_contacted_at: string | null;
  closed_at: string | null;
  deal_value: number | null;
  lost_reason: string | null;
  qualified_at: string | null;
  first_qualified_at: string | null;
  qualified_by: string | null;
  qualification_note: string | null;
  qualification_revoked_at: string | null;
  reached_at: string | null;
  revenue_received: number | null;
  paid_at: string | null;
  transaction_reference: string | null;
  won_by: string | null;
  next_follow_up_id: string | null;
  next_follow_up_at: string | null;
  next_follow_up_note: string | null;
  /* EduVert case */
  team_id: string;
  student_id: string | null;
  contact_id: string | null;
  program_kind: string | null;
  program: string | null;
  program_label: string | null;
  intake: string | null;
  stage_key: string;
  needs_review: boolean | null;
  last_submission_at: string | null;
};

const DIRECTORY_COLUMNS = [
  "id", "reference", "full_name", "whatsapp_number", "status", "lead_quality", "assigned_to", "assignee_name", "source", "utm_source", "utm_medium",
  "utm_campaign", "utm_content", "utm_term", "gclid", "fbclid", "landing_page_url", "cta_source", "created_at", "updated_at",
  "last_contacted_at", "closed_at", "deal_value", "lost_reason", "next_follow_up_id", "next_follow_up_at", "next_follow_up_note",
  "form_status", "completed_at", "qualified_at", "first_qualified_at", "qualified_by", "qualification_note", "qualification_revoked_at",
  "reached_at", "revenue_received", "paid_at", "transaction_reference", "won_by",
  "team_id", "student_id", "contact_id", "program_kind", "program", "program_label", "intake", "stage_key", "needs_review", "last_submission_at",
];

/** Every lead_directory column, each at the row's access level, plus `access`. `alias` must carry an `access` column. */
function directorySelect(alias = "d") {
  return [...DIRECTORY_COLUMNS.map((column) => tierSql(column, alias)), `${alias}.access`].join(", ");
}

/**
 * "Never called", from the recorded call history: no call outcome was ever logged on the lead. last_contacted_at is set by
 * every logged call in the same statement; the activity check makes the rule independent of that denormalised column and of
 * who owns the lead now.
 */
function NEVER_CALLED(alias: string) {
  return `${alias}.last_contacted_at is null and not exists (
           select 1 from lead_activities nc where nc.lead_id = ${alias}.id
             and nc.activity_type in ('no_answer', 'spoke_to_prospect', 'call_back_requested', 'contact_other'))`;
}

/*
 * Visibility. `v` is the viewer, resolved inside the same statement (no row for a missing or inactive profile), and `dir`
 * is lead_directory with each row's access level for that viewer. Rows at access 'none' are never selected, and every
 * column above the row's level is selected as null, so a hidden value never leaves the database.
 */
/** A team ID, the person's saved workspace ("current"), or null for every team the person may see (a single case). */
export type Workspace = string | null;
export const CURRENT_WORKSPACE = "current";

/**
 * The viewer, resolved inside the statement. With a workspace, the viewer is narrowed to that team (crm_viewer_in): lists,
 * counts and reports then cover only that team. Narrowing can only remove access. The workspace is a team ID, checked
 * here before it is written into the SQL.
 */
function viewerCte(param: string, workspace: Workspace = null) {
  if (workspace == null) return `v as (select * from crm_viewer(${param}::uuid))`;
  // The person's own saved workspace, resolved in the same statement (no extra round trip).
  if (workspace === CURRENT_WORKSPACE) return `v as (select * from crm_viewer_in(${param}::uuid, crm_workspace(${param}::uuid)))`;
  if (!/^[a-z][a-z0-9_]{1,15}$/.test(workspace)) throw new Error("Invalid workspace.");
  return `v as (select * from crm_viewer_in(${param}::uuid, '${workspace}'))`;
}
const DIR_CTE = `dir as (
         select d.*, crm_access_level(v.id, v.team_full, v.team_summary, v.pool, d.assigned_to, d.status, v.teams, d.team_id) as access
         from lead_directory d left join v on true
       )`;

/** EduVert: the case around a lead. Contacts, submissions and conflicts need full access; the rest follows the row. */
export type CaseStage = { key: string; label: string; phase: string; active: boolean };
export type CaseContact = { id: string; name: string; phone: string | null; email: string | null; relationship: string; primary: boolean };
export type CaseSubmission = {
  id: string;
  site: string;
  formId: string;
  intent: string;
  submittedAt: string;
  outcome: string;
  contactName: string;
  contactPhone: string | null;
  contactEmail: string | null;
  studentName: string | null;
  relationship: string;
  programLabel: string | null;
  intake: string | null;
  message: string | null;
  preferredTime: string | null;
  attribution: Record<string, string>;
  consent: boolean | null;
  /** website, or how staff say it reached them (phone_call, walk_in, ...), with who entered it. */
  channel: string;
  enteredBy: string | null;
};
export type CaseConflict = {
  id: string;
  reason: "phone_and_email_differ" | "shared_phone" | "shared_email";
  status: string;
  createdAt: string;
  /** The other person's name, only when the viewer may see one of their cases in full. */
  otherName: string | null;
  /** The other person has a case the viewer can open. */
  otherLeadId: string | null;
  /** Raised by this case's own submission: it is reviewed here (the other side only sees it). */
  own: boolean;
};
export type CaseInfo = {
  team: { id: string; name: string } | null;
  studentName: string | null;
  stages: CaseStage[];
  contacts: CaseContact[];
  submissions: CaseSubmission[];
  conflicts: CaseConflict[];
  /** Other cases of this student or of a student sharing a contact (a sibling) that the viewer may see. */
  otherCases: { id: string; reference: string; programLabel: string | null; intake: string | null; stageLabel: string | null; studentName: string | null }[];
};

const ATTRIBUTION_KEYS = ["page_url", "referrer", "cta", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid"] as const;

function caseInfoOf(value: unknown): CaseInfo {
  const record = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const team = record.team && typeof record.team === "object" ? (record.team as Record<string, unknown>) : null;
  return {
    team: team ? { id: String(team.id), name: String(team.name) } : null,
    studentName: nullableText(record.student_name),
    stages: asRecords(record.stages).map((row) => ({ key: String(row.key), label: String(row.label), phase: String(row.phase), active: row.active !== false })),
    contacts: asRecords(record.contacts).map((row) => ({
      id: String(row.id),
      name: String(row.name ?? ""),
      phone: nullableText(row.phone),
      email: nullableText(row.email),
      relationship: String(row.relationship ?? "self"),
      primary: row.primary === true,
    })),
    submissions: asRecords(record.submissions).map((row) => {
      const attribution: Record<string, string> = {};
      for (const key of ATTRIBUTION_KEYS) if (row[key] != null && String(row[key]) !== "") attribution[key] = String(row[key]);
      return {
        id: String(row.id),
        site: String(row.site),
        formId: String(row.form_id),
        intent: String(row.intent),
        submittedAt: text(row.submitted_at) ?? "",
        outcome: String(row.outcome),
        contactName: String(row.contact_name ?? ""),
        contactPhone: nullableText(row.contact_phone),
        contactEmail: nullableText(row.contact_email),
        studentName: nullableText(row.student_name),
        relationship: String(row.relationship ?? "self"),
        programLabel: nullableText(row.program_label),
        intake: nullableText(row.intake),
        message: nullableText(row.message),
        preferredTime: nullableText(row.preferred_time),
        attribution,
        consent: row.consent == null ? null : row.consent === true,
        channel: String(row.channel ?? "website"),
        enteredBy: nullableText(row.entered_by_name),
      };
    }),
    conflicts: asRecords(record.conflicts).map((row) => ({
      id: String(row.id),
      reason: (["phone_and_email_differ", "shared_phone", "shared_email"].includes(String(row.reason)) ? String(row.reason) : "phone_and_email_differ") as CaseConflict["reason"],
      status: String(row.status),
      createdAt: text(row.created_at) ?? "",
      otherName: nullableText(row.other_name),
      otherLeadId: nullableText(row.other_lead_id),
      own: row.own === true,
    })),
    otherCases: asRecords(record.other_cases).map((row) => ({
      id: String(row.id),
      reference: String(row.reference),
      programLabel: nullableText(row.program_label),
      intake: nullableText(row.intake),
      stageLabel: nullableText(row.stage_label),
      studentName: nullableText(row.student_name),
    })),
  };
}

const EMPTY_CASE: CaseInfo = { team: null, studentName: null, stages: [], contacts: [], submissions: [], conflicts: [], otherCases: [] };

export type LeadFilters = {
  q?: string;
  view?: string;
  status?: string;
  /** EduVert team (dm, sa); only meaningful for someone who works across teams. */
  team?: string;
  /** A stage of the current workspace's pipeline. */
  stage?: string;
  quality?: string;
  assigned?: string;
  from?: string;
  to?: string;
  sort?: string;
  page?: string;
};

function cleanTerm(value: string): string {
  return value.replace(/[%_,.()]/g, " ").trim().slice(0, 80);
}

function text(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function countOf(value: unknown): number {
  const count = Number(value);
  return Number.isFinite(count) ? count : 0;
}

function asRecords(value: unknown): Record<string, unknown>[] {
  const parsed = typeof value === "string" ? JSON.parse(value) as unknown : value;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object");
}

function accessOf(value: unknown): Access {
  return value === "full" || value === "summary" || value === "pool" ? value : "none";
}

function nullableText(value: unknown): string | null {
  return value == null ? null : String(value);
}

function leadRow(row: Record<string, unknown>): LeadDirectoryRow {
  const access = accessOf(row.access);
  return blankHidden({
    ...(row as LeadDirectoryRow),
    access,
    full_name: nullableText(row.full_name),
    whatsapp_number: nullableText(row.whatsapp_number),
    form_status: row.form_status === "incomplete" ? "incomplete" : "complete",
    completed_at: text(row.completed_at),
    deal_value: row.deal_value == null ? null : Number(row.deal_value),
    qualified_at: text(row.qualified_at),
    first_qualified_at: text(row.first_qualified_at),
    qualified_by: row.qualified_by == null ? null : String(row.qualified_by),
    qualification_note: row.qualification_note == null ? null : String(row.qualification_note),
    qualification_revoked_at: text(row.qualification_revoked_at),
    reached_at: text(row.reached_at),
    revenue_received: row.revenue_received == null ? null : Number(row.revenue_received),
    paid_at: text(row.paid_at),
    transaction_reference: row.transaction_reference == null ? null : String(row.transaction_reference),
    won_by: row.won_by == null ? null : String(row.won_by),
    created_at: text(row.created_at) ?? "",
    updated_at: text(row.updated_at) ?? "",
    last_contacted_at: text(row.last_contacted_at),
    closed_at: text(row.closed_at),
    next_follow_up_at: text(row.next_follow_up_at),
    assigned_to: row.assigned_to == null ? null : String(row.assigned_to),
    assignee_name: row.assignee_name == null ? null : String(row.assignee_name),
    team_id: String(row.team_id ?? ""),
    student_id: nullableText(row.student_id),
    contact_id: nullableText(row.contact_id),
    program_kind: nullableText(row.program_kind),
    program: nullableText(row.program),
    program_label: nullableText(row.program_label),
    intake: nullableText(row.intake),
    stage_key: String(row.stage_key ?? ""),
    needs_review: row.needs_review == null ? null : row.needs_review === true,
    last_submission_at: text(row.last_submission_at),
  }, access);
}

/*
 * Read queries for the CRM screens.
 *
 * Query execution is sub-millisecond at this data size; nearly all latency is the HTTP round trip to Neon.
 * Each screen therefore issues exactly one SQL statement and builds its payload with json_build_object.
 *
 * Timestamps come back from json as ISO strings with full microsecond precision. That matters: lead
 * updated_at is the optimistic-concurrency token for status changes, and a JS Date (millisecond precision)
 * never matches the stored value.
 */

export type LeadListRow = {
  id: string;
  access: Access;
  /** The enquiry ID. The only identifier a pool row has. */
  reference: string;
  full_name: string | null;
  whatsapp_number: string | null;
  form_status: "incomplete" | "complete";
  status: string;
  lead_quality: string | null;
  assigned_to: string | null;
  assignee_name: string | null;
  created_at: string;
  completed_at: string | null;
  last_contacted_at: string | null;
  reached_at: string | null;
  next_follow_up_at: string | null;
  qualified_at: string | null;
  revenue_received: number | null;
  source: string | null;
  utm_source: string | null;
  /* EduVert case */
  team_id: string;
  program_label: string | null;
  intake: string | null;
  stage_key: string;
  /** The team's name for the stage (pipeline_stages), shown in place of the phase name. */
  stage_label: string | null;
  needs_review: boolean | null;
};

/** The list columns of a row that carries `access` (alias d), each at that row's level. */
function listColumns(alias = "d") {
  return [
    `${alias}.id::text as id`,
    `${alias}.access`,
    `${alias}.reference`,
    tierSql("full_name", alias),
    tierSql("whatsapp_number", alias),
    `${alias}.form_status::text as form_status`,
    `${alias}.status::text as status`,
    `case when ${alias}.access in ('full', 'summary') then ${alias}.lead_quality::text end as lead_quality`,
    `case when ${alias}.access in ('full', 'summary') then ${alias}.assigned_to::text end as assigned_to`,
    tierSql("assignee_name", alias),
    `${alias}.created_at`,
    `${alias}.completed_at`,
    tierSql("last_contacted_at", alias),
    tierSql("reached_at", alias),
    tierSql("next_follow_up_at", alias),
    tierSql("qualified_at", alias),
    tierSql("revenue_received", alias),
    `${alias}.source`,
    `${alias}.utm_source`,
    `${alias}.team_id`,
    `${alias}.program_label`,
    `${alias}.intake`,
    `${alias}.stage_key`,
    `(select ps.label from pipeline_stages ps where ps.team_id = ${alias}.team_id and ps.key = ${alias}.stage_key) as stage_label`,
    tierSql("needs_review", alias),
  ].join(", ");
}

function listRow(row: Record<string, unknown>): LeadListRow {
  const access = accessOf(row.access);
  return blankHidden({
    id: String(row.id),
    access,
    reference: String(row.reference ?? ""),
    full_name: nullableText(row.full_name),
    whatsapp_number: nullableText(row.whatsapp_number),
    form_status: row.form_status === "incomplete" ? "incomplete" : "complete",
    status: String(row.status ?? "new"),
    lead_quality: row.lead_quality == null ? null : String(row.lead_quality),
    assigned_to: row.assigned_to == null ? null : String(row.assigned_to),
    assignee_name: row.assignee_name == null ? null : String(row.assignee_name),
    created_at: text(row.created_at) ?? "",
    completed_at: text(row.completed_at),
    last_contacted_at: text(row.last_contacted_at),
    reached_at: text(row.reached_at),
    next_follow_up_at: text(row.next_follow_up_at),
    qualified_at: text(row.qualified_at),
    revenue_received: row.revenue_received == null ? null : Number(row.revenue_received),
    source: nullableText(row.source),
    utm_source: nullableText(row.utm_source),
    team_id: String(row.team_id ?? ""),
    program_label: nullableText(row.program_label),
    intake: nullableText(row.intake),
    stage_key: String(row.stage_key ?? ""),
    stage_label: nullableText(row.stage_label),
    needs_review: row.needs_review == null ? null : row.needs_review === true,
  } satisfies LeadListRow, access);
}

export type Member = { id: string; name: string };

function members(value: unknown): Member[] {
  return asRecords(value).map((item) => ({ id: String(item.id), name: String(item.name) }));
}

/* Lead list ---------------------------------------------------------------------------------------- */

export const LEAD_VIEWS = ["all", "new", "due", "incomplete", "mine", "unassigned", "no_answer", "no_next_step"] as const;
export type LeadView = (typeof LEAD_VIEWS)[number];

export function normaliseLeadFilters(raw: Record<string, string | string[] | undefined>): Required<LeadFilters> {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] ?? "" : value ?? "");
  const view = one(raw.view);
  return {
    q: one(raw.q).slice(0, 80),
    view: (LEAD_VIEWS as readonly string[]).includes(view) ? view : "all",
    status: STATUSES.has(one(raw.status)) ? one(raw.status) : "",
    team: /^[a-z][a-z0-9_]{1,15}$/.test(one(raw.team)) ? one(raw.team) : "",
    stage: /^[a-z][a-z0-9_]{1,39}$/.test(one(raw.stage)) ? one(raw.stage) : "",
    quality: QUALITIES.has(one(raw.quality)) ? one(raw.quality) : "",
    assigned: /^[0-9a-f-]{36}$/i.test(one(raw.assigned)) ? one(raw.assigned) : "",
    from: /^\d{4}-\d{2}-\d{2}$/.test(one(raw.from)) ? one(raw.from) : "",
    to: /^\d{4}-\d{2}-\d{2}$/.test(one(raw.to)) ? one(raw.to) : "",
    sort: ["oldest", "followup", "updated"].includes(one(raw.sort)) ? one(raw.sort) : "newest",
    page: String(Math.max(1, Math.min(400, Number(one(raw.page)) || 1))),
  };
}

/**
 * The WHERE clause and ORDER BY behind a lead list, over the `dir` CTE (rows carry `access`). `offset` shifts the $n
 * placeholders when the caller already uses some.
 *
 * Confidentiality: rows at access 'none' are never matched. A search matches names and programmes only where the viewer may
 * see them, phone digits only on leads the viewer sees in full, and a pool row only by its exact enquiry ID. Filters and
 * sort orders that depend on a field a pool row hides leave pool rows out (or sort them by receipt time), so membership and
 * order never reveal a hidden value.
 */
export function leadQuerySql(filters: Required<LeadFilters>, userId: string, offset = 0) {
  const where: string[] = ["dir.access <> 'none'"];
  const params: unknown[] = [];
  const add = (sql: string, ...values: unknown[]) => {
    let next = sql;
    for (const value of values) {
      params.push(value);
      next = next.replace("$#", `$${offset + params.length}`);
    }
    where.push(next);
  };
  const NOT_POOL = "dir.access <> 'pool'";
  const term = cleanTerm(filters.q);
  if (term) {
    const digits = term.replace(/\D/g, "");
    const reference = term.replace(/[^0-9A-Za-z]/g, "").toUpperCase();
    const phone = digits.length >= 3 ? " or dir.whatsapp_number like $#" : "";
    const values: unknown[] = [`%${term}%`, `%${term}%`];
    if (phone) values.push(`%${digits}%`);
    values.push(`%${term}%`, `%${term}%`, reference);
    add(
      `(case dir.access
          when 'full' then (dir.full_name ilike $# or dir.program_label ilike $#${phone})
          when 'summary' then (dir.full_name ilike $# or dir.program_label ilike $#)
          when 'pool' then upper(dir.reference) = $#
          else false end)`,
      ...values,
    );
  }
  // Each view matches the Home counter that links to it.
  // "Not yet called": the list behind the Today group of that name. Decided by recorded call history only (no call outcome
  // has ever been logged), never by ownership: an unclaimed enquiry nobody has called is included; a lead that was called and
  // then released back to the pool is not. Pool rows may appear.
  if (filters.view === "new") add(`dir.status = 'new' and dir.form_status = 'complete' and ${NEVER_CALLED("dir")}`);
  if (filters.view === "incomplete") add(`dir.form_status = 'incomplete' and dir.status not in ('won', 'lost')`);
  if (filters.view === "mine") add(`dir.assigned_to = $#::uuid`, userId);
  if (filters.view === "unassigned") add(`dir.assigned_to is null and dir.status not in ('won', 'lost')`);
  // Open leads whose latest call result is No answer and that have no pending follow-up (the Home group of the same name).
  if (filters.view === "no_answer") {
    add(`${NOT_POOL} and dir.status not in ('won', 'lost') and dir.last_contacted_at is not null
      and not exists (select 1 from follow_ups f where f.lead_id = dir.id and f.status = 'pending')
      and (select a.activity_type::text from lead_activities a
           where a.lead_id = dir.id and a.activity_type in ('no_answer', 'spoke_to_prospect', 'call_back_requested', 'contact_other')
           order by a.created_at desc, a.id limit 1) = 'no_answer'`);
  }
  // "No next step": open, completed enquiries with nothing scheduled that went quiet (last touch over 24h ago, or never
  // called although they have moved past New). The Today group of the same name; No answer leads have their own group.
  if (filters.view === "no_next_step") {
    add(`${NOT_POOL} and dir.status not in ('won', 'lost') and dir.form_status = 'complete' and dir.next_follow_up_at is null
      and ((dir.last_contacted_at is not null and dir.last_contacted_at < now() - interval '24 hours') or (dir.last_contacted_at is null and dir.status <> 'new'))
      and coalesce((select a.activity_type::text from lead_activities a
           where a.lead_id = dir.id and a.activity_type in ('no_answer', 'spoke_to_prospect', 'call_back_requested', 'contact_other')
           order by a.created_at desc, a.id limit 1), '') <> 'no_answer'`);
  }
  if (filters.view === "due") add(`${NOT_POOL} and dir.next_follow_up_at < $#::timestamptz and dir.status not in ('won', 'lost')`, istDayRange().end.toISOString());
  if (filters.status) add(`dir.status = $#::lead_status`, filters.status);
  // Narrows within what the viewer may already see (access is decided per row above); never widens it.
  if (filters.team) add(`dir.team_id = $#`, filters.team);
  if (filters.stage) add(`dir.stage_key = $#`, filters.stage);
  if (filters.quality) add(`${NOT_POOL} and dir.lead_quality = $#::lead_quality`, filters.quality);
  if (filters.assigned) add(`${NOT_POOL} and dir.assigned_to = $#::uuid`, filters.assigned);
  const fromBound = filters.from ? istDateBound(filters.from) : null;
  const toBound = filters.to ? istDateBound(filters.to, true) : null;
  if (fromBound) add(`dir.created_at >= $#::timestamptz`, fromBound);
  if (toBound) add(`dir.created_at <= $#::timestamptz`, toBound);
  const clause = `where ${where.join(" and ")}`;
  // Unqualified: these run over a CTE built from `dir` (it keeps `access`).
  const sort =
    filters.sort === "oldest"
      ? "created_at asc, id"
      : filters.sort === "followup"
        ? "case when access <> 'pool' then next_follow_up_at end asc nulls last, created_at desc, id"
        : filters.sort === "updated"
          ? "case when access <> 'pool' then updated_at else created_at end desc, id"
          : "created_at desc, id";
  return { clause, params, sort };
}

/** One page of the lead list for one viewer. Only rows the viewer may see, each at its access level. */
export async function listLeads(filters: Required<LeadFilters>, viewerId: string, workspace: Workspace) {
  const page = Number(filters.page) || 1;
  const { clause, params, sort } = leadQuerySql(filters, viewerId, 1);
  try {
    const [payload] = await query<{ total: number; rows: unknown; team: unknown; stages: unknown }>(
      `with ${viewerCte("$1", workspace)}, ${DIR_CTE},
       filtered as (select * from dir ${clause})
       select
         (select count(*)::int from filtered) as total,
         coalesce((
           select json_agg(row_to_json(p) order by p.position)
           from (
             select ${listColumns("filtered")}, row_number() over (order by ${sort}) as position
             from filtered order by ${sort}
             limit ${LEAD_PAGE_SIZE} offset ${(page - 1) * LEAD_PAGE_SIZE}
           ) p
         ), '[]'::json) as rows,
         coalesce((select json_agg(json_build_object('id', id::text, 'name', name) order by name) from member_names m where exists (select 1 from v)
           and ((select teams from v) is null or crm_viewer_teams(m.id) is null or crm_viewer_teams(m.id) && (select teams from v))), '[]'::json) as team,
         -- The workspace's stages, for the Stage filter (only when the list covers exactly one team).
         coalesce((select json_agg(json_build_object('id', ps.key, 'name', ps.label) order by ps.position) from pipeline_stages ps
           where ps.active and cardinality((select teams from v)) = 1 and ps.team_id = (select teams[1] from v)), '[]'::json) as stages`,
      [viewerId, ...params],
    );
    return {
      rows: asRecords(payload?.rows).map(listRow),
      total: countOf(payload?.total),
      team: members(payload?.team),
      stages: members(payload?.stages),
      page,
      error: "",
    };
  } catch {
    return { rows: [] as LeadListRow[], total: 0, team: [] as Member[], stages: [] as Member[], page, error: "The lead list could not be loaded." };
  }
}

/* Lead details ------------------------------------------------------------------------------------- */

export type LeadActivity = {
  id: string;
  activity_type: string;
  previous_value: string | null;
  new_value: string | null;
  note: string | null;
  created_at: string;
  actor_user_id: string | null;
};

export type LeadFollowUp = {
  id: string;
  /** follow_ups.updated_at as text (microseconds): the token a Done, Move or Undo must carry. */
  version: string;
  due_at: string;
  note: string;
  status: string;
  assigned_to: string;
  completed_at: string | null;
};

export type TeamMember = { id: string; name: string; role: Role };

export type PendingRequest = {
  id: string;
  kind: "reassign" | "release";
  reason_code: string;
  reason_note: string | null;
  requested_by: string;
  requested_by_name: string;
  suggested_owner: string | null;
  created_at: string;
};

export type OwnershipEvent = {
  kind: string;
  previous_owner: string | null;
  new_owner: string | null;
  actor_id: string;
  reason_code: string | null;
  reason_note: string | null;
  created_at: string;
};

const ACTIVITY_LIMIT = 200;

/** Where the lead sits in the list it was opened from, and which lead comes next in that same list. */
export type LeadQueue = { kind: SourceKind; position: number | null; total: number; nextId: string | null };

/**
 * Today and Follow-ups see the team only with reports.team. Without it: the viewer's own leads and unclaimed ones.
 * `vis` gives each lead its access level for these team views (needs `v`).
 */
const VIS_CTE = `vis as (
         select l.id as lead_id,
           case when v.reports_team or l.assigned_to = v.id or l.assigned_to is null
             then crm_access_level(v.id, v.team_full, v.team_summary, v.pool, l.assigned_to, l.status, v.teams, l.team_id) else 'none' end as access
         from leads l left join v on true
       )`;

/**
 * The source list as a `ranked (lead_id, position)` CTE, so the lead page can resolve "3 of 12" and the next lead in the
 * same statement as the lead itself. Only leads the viewer may see are ranked, so the next-lead link and the count never
 * point at, or count, a hidden lead. `$1` is the lead id and `$2` the viewer; these placeholders start at `$3`.
 */
function queueSql(source: DetailSource, viewerId: string): { cte: string; params: unknown[] } {
  const scopedUser = source.scope === "mine" ? viewerId : null;
  if (source.kind === "home") {
    const end = istDayRange().end.toISOString();
    return { cte: attentionCtes({ now: "$3", end: "$4", assignee: "$5" }), params: [new Date().toISOString(), end, scopedUser] };
  }
  if (source.kind === "followups") {
    return {
      cte: `follow_queue as (
        select af.lead_id, min(af.due_at) as due from active_follow_ups af join vis on vis.lead_id = af.lead_id
        where vis.access in ('full', 'summary') and ($3::uuid is null or af.assigned_to = $3::uuid) group by af.lead_id
      ),
      ranked as (select lead_id, row_number() over (order by due, lead_id) as position from follow_queue)`,
      params: [scopedUser],
    };
  }
  const filters = normaliseLeadFilters(source.filters);
  const { clause, params, sort } = leadQuerySql(filters, viewerId, 2);
  return { cte: `queue_rows as (select * from dir ${clause}), ranked as (select id as lead_id, row_number() over (order by ${sort}) as position from queue_rows)`, params };
}

/**
 * One lead for one viewer. `access` is 'none' (and `lead` null) for a lead the viewer may not see, exactly as for a lead
 * that does not exist. Activity, follow-ups and Meta events are returned only with full access; summary gets the allowlisted
 * fields, the ownership history and any pending request; pool gets the enquiry fields only.
 * `version` is leads.updated_at as text with full microsecond precision: the token every lead mutation carries.
 * `canEdit` is decided by the database (crm_can_edit) for this viewer.
 */
export async function getLead(id: string, viewerId: string, queue: { source: DetailSource; userId: string | null } | null = null) {
  const empty = {
    access: "none" as Access,
    canEdit: false,
    queue: null as LeadQueue | null,
    lead: null as LeadDirectoryRow | null,
    version: null as string | null,
    owner: null as { id: string; name: string } | null,
    activities: [] as LeadActivity[],
    followUps: [] as LeadFollowUp[],
    names: [] as Member[],
    team: [] as TeamMember[],
    pendingRequest: null as PendingRequest | null,
    ownership: [] as OwnershipEvent[],
    caseInfo: EMPTY_CASE,
  };
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(viewerId)) return { ...empty, error: "" };
  try {
    const ranked = queue ? queueSql(queue.source, viewerId) : null;
    const [payload] = await query<{
      lead: unknown;
      access: string | null;
      can_edit: boolean | null;
      version: string | null;
      activities: unknown;
      follow_ups: unknown;
      names: unknown;
      team: unknown;
      pending: unknown;
      ownership: unknown;
      case_info: unknown;
      q_position: number | null;
      q_total: number | null;
      q_next: string | null;
    }>(
      `with ${viewerCte("$2")}, ${DIR_CTE}, ${VIS_CTE},
       one as (select * from dir where id = $1::uuid and access <> 'none')${ranked ? `,\n       ${ranked.cte}` : ""}
       select
         (select row_to_json(x) from (select ${directorySelect("one")} from one) x) as lead,
         (select access from one) as access,
         (select crm_can_edit(v.id, one.assigned_to, one.team_id) from one, v) as can_edit,
         (select l.updated_at::text from leads l join one on one.id = l.id where one.access in ('full', 'summary')) as version,
         coalesce((
           select json_agg(a order by a.created_at desc)
           from (
             select id::text, activity_type::text, previous_value, new_value, note, created_at, actor_user_id::text
             from lead_activities where lead_id = $1::uuid and exists (select 1 from one where access = 'full')
             order by created_at desc limit ${ACTIVITY_LIMIT}
           ) a
         ), '[]'::json) as activities,
         coalesce((
           select json_agg(f order by f.due_at asc)
           from (
             select id::text, updated_at::text as version, due_at, note, status::text, assigned_to::text, completed_at
             from follow_ups where lead_id = $1::uuid and exists (select 1 from one where access = 'full')
           ) f
         ), '[]'::json) as follow_ups,
         coalesce((select json_agg(json_build_object('id', id::text, 'name', name) order by name) from profiles where exists (select 1 from one)), '[]'::json) as names,
         coalesce((
           select json_agg(json_build_object('id', id::text, 'name', name, 'role', crm_role::text) order by name)
           from profiles where is_active and exists (select 1 from one where access in ('full', 'summary'))
             and crm_in_team(profiles.id, (select team_id from one))
         ), '[]'::json) as team,
         (
           select json_build_object('id', r.id::text, 'kind', r.kind, 'reason_code', r.reason_code, 'reason_note', r.reason_note,
             'requested_by', r.requested_by::text, 'requested_by_name', p.name, 'suggested_owner', r.suggested_owner::text, 'created_at', r.created_at)
           from lead_ownership_requests r join profiles p on p.id = r.requested_by
           where r.lead_id = $1::uuid and r.status = 'pending' and exists (select 1 from one where access in ('full', 'summary'))
         ) as pending,
         coalesce((
           select json_agg(e order by e.created_at desc)
           from (
             select kind, previous_owner::text, new_owner::text, actor_id::text, reason_code, reason_note, created_at
             from lead_ownership_events where lead_id = $1::uuid and exists (select 1 from one where access in ('full', 'summary'))
             order by created_at desc limit 20
           ) e
         ), '[]'::json) as ownership,
         (select json_build_object(
           'team', (select json_build_object('id', t.id, 'name', t.name) from teams t where t.id = one.team_id),
           'student_name', case when one.access in ('full', 'summary') then (select st.full_name from students st where st.id = one.student_id) end,
           'stages', (select json_agg(json_build_object('key', ps.key, 'label', ps.label, 'phase', ps.phase::text, 'active', ps.active) order by ps.position)
                      from pipeline_stages ps where ps.team_id = one.team_id),
           'contacts', case when one.access = 'full' then (
             select json_agg(json_build_object('id', c.id::text, 'name', c.full_name, 'phone', c.phone, 'email', c.email,
               'relationship', sc.relationship, 'primary', c.id = one.contact_id) order by c.id = one.contact_id desc, sc.created_at)
             from student_contacts sc join contacts c on c.id = sc.contact_id where sc.student_id = one.student_id) end,
           'submissions', case when one.access = 'full' then (
             select json_agg(sub order by sub.submitted_at desc)
             from (
               select id::text, site, form_id, intent, submitted_at, outcome, contact_name, contact_phone, contact_email, student_name, channel,
                 (select p.name from profiles p where p.id = submissions.entered_by) as entered_by_name,
                 relationship, program_label, intake, message, preferred_time, consent, page_url, referrer, cta, utm_source, utm_medium,
                 utm_campaign, utm_content, utm_term, utm_id, gclid, gbraid, wbraid, fbclid
               from submissions where lead_id = one.id order by submitted_at desc limit 50
             ) sub) end,
           -- Raised by this case's submissions, or by a later submission that clashed with this case's contact. The other
           -- person is named only when the viewer may open one of their cases in full (never across teams).
           'conflicts', case when one.access = 'full' then (
             select json_agg(json_build_object('id', cc.id::text, 'reason', cc.reason, 'status', cc.status, 'created_at', cc.created_at,
               'own', exists (select 1 from submissions s2 where s2.id = cc.submission_id and s2.lead_id = one.id),
               'other_name', case when ol.id is not null then oc.full_name end, 'other_lead_id', ol.id::text) order by cc.created_at desc)
             from contact_conflicts cc
             join contacts oc on oc.id = case when cc.contact_id = one.contact_id then cc.other_contact_id else cc.contact_id end
             left join lateral (
               select od.id from dir od where od.contact_id = oc.id and od.access = 'full' order by od.created_at desc limit 1
             ) ol on true
             where cc.submission_id in (select s.id from submissions s where s.lead_id = one.id)
                or cc.other_contact_id = one.contact_id) end,
           'other_cases', case when one.access in ('full', 'summary') then (
             select json_agg(json_build_object('id', od.id::text, 'reference', od.reference, 'program_label', od.program_label, 'intake', od.intake,
               'student_name', case when od.student_id <> one.student_id then od.full_name end,
               'stage_label', (select ps.label from pipeline_stages ps where ps.team_id = od.team_id and ps.key = od.stage_key)) order by od.created_at desc)
             from dir od
             where od.id <> one.id and od.access in ('full', 'summary')
               and od.student_id in (
                 -- this student, and any other student who shares a contact with them (a parent's other children)
                 select sc2.student_id from student_contacts sc1 join student_contacts sc2 on sc2.contact_id = sc1.contact_id
                 where sc1.student_id = one.student_id
                 union select one.student_id)) end
         ) from one) as case_info${
           ranked
             ? `,
         (select position::int from ranked where lead_id = $1::uuid) as q_position,
         (select count(*)::int from ranked) as q_total,
         (select lead_id::text from ranked where position = coalesce((select position from ranked where lead_id = $1::uuid), 0) + 1) as q_next`
             : ""
         }`,
      [id, viewerId, ...(ranked?.params ?? [])],
    );
    const leadRecord = asRecords(payload?.lead == null ? [] : [payload.lead])[0];
    const access = accessOf(payload?.access);
    if (!leadRecord || access === "none") return { ...empty, error: "" };
    const lead = leadRow(leadRecord);
    const pending = payload?.pending == null ? null : (asRecords([payload.pending])[0] ?? null);
    return {
      access,
      canEdit: payload?.can_edit === true,
      queue:
        queue && ranked
          ? ({ kind: queue.source.kind, position: payload?.q_position ?? null, total: countOf(payload?.q_total), nextId: payload?.q_next ?? null } satisfies LeadQueue)
          : null,
      lead,
      version: payload?.version ?? null,
      owner: lead.assigned_to ? { id: lead.assigned_to, name: lead.assignee_name ?? "Teammate" } : null,
      activities: asRecords(payload?.activities).map((row) => ({
        id: String(row.id),
        activity_type: String(row.activity_type),
        previous_value: row.previous_value == null ? null : String(row.previous_value),
        new_value: row.new_value == null ? null : String(row.new_value),
        note: row.note == null ? null : String(row.note),
        created_at: text(row.created_at) ?? "",
        actor_user_id: row.actor_user_id == null ? null : String(row.actor_user_id),
      })),
      followUps: asRecords(payload?.follow_ups).map((row) => ({
        id: String(row.id),
        version: String(row.version ?? ""),
        due_at: text(row.due_at) ?? "",
        note: String(row.note ?? ""),
        status: String(row.status),
        assigned_to: String(row.assigned_to),
        completed_at: text(row.completed_at),
      })),
      names: members(payload?.names),
      team: asRecords(payload?.team)
        .filter((row) => isRole(row.role))
        .map((row) => ({ id: String(row.id), name: String(row.name), role: row.role as Role })),
      pendingRequest: pending
        ? {
            id: String(pending.id),
            kind: pending.kind === "release" ? ("release" as const) : ("reassign" as const),
            reason_code: String(pending.reason_code),
            reason_note: nullableText(pending.reason_note),
            requested_by: String(pending.requested_by),
            requested_by_name: String(pending.requested_by_name ?? "Teammate"),
            suggested_owner: nullableText(pending.suggested_owner),
            created_at: text(pending.created_at) ?? "",
          }
        : null,
      ownership: asRecords(payload?.ownership).map((row) => ({
        kind: String(row.kind),
        previous_owner: nullableText(row.previous_owner),
        new_owner: nullableText(row.new_owner),
        actor_id: String(row.actor_id),
        reason_code: nullableText(row.reason_code),
        reason_note: nullableText(row.reason_note),
        created_at: text(row.created_at) ?? "",
      })),
      caseInfo: caseInfoOf(payload?.case_info),
      error: "",
    };
  } catch {
    return { ...empty, error: "This lead could not be loaded." };
  }
}

/**
 * Enquiries nobody has handled yet, for the Today badge: complete, still New and never called (the same rule as Today's
 * "Not yet called"), among the cases this person may see at all (their own, unclaimed ones in their teams, and team cases
 * when they see the team). `overdue` counts those waiting more than 24 hours.
 */
export async function unhandledCounts(viewerId: string, workspace: Workspace): Promise<{ total: number; overdue: number }> {
  if (!/^[0-9a-f-]{36}$/i.test(viewerId)) return { total: 0, overdue: 0 };
  try {
    const [row] = await query<{ total: number; overdue: number }>(
      `with ${viewerCte("$1", workspace)}, ${VIS_CTE}
       select count(*)::int as total,
              count(*) filter (where coalesce(l.completed_at, l.created_at) < now() - interval '24 hours')::int as overdue
       from leads l join vis on vis.lead_id = l.id
       where vis.access <> 'none' and l.status = 'new' and l.form_status = 'complete' and ${NEVER_CALLED("l")}`,
      [viewerId],
    );
    return { total: row?.total ?? 0, overdue: row?.overdue ?? 0 };
  } catch {
    return { total: 0, overdue: 0 };
  }
}

/* Home ------------------------------------------------------------------------------------------------ */

export type AttentionReason = "overdue" | "no_answer" | "uncontacted" | "due_today" | "no_next_step" | "incomplete";

export type AttentionItem = {
  reason: AttentionReason;
  dueAt: string | null;
  followUpNote: string | null;
  lead: LeadListRow;
};

export const ATTENTION_LIMIT = 30;

/**
 * The Today queue as CTEs (follow, scoped, candidates, best, ranked). Shared by the Home screen and the lead page,
 * so "the next lead" is resolved with exactly the ordering Home shows. `now`, `end` and `assignee` are $n placeholders.
 * Needs `v` and `vis`: only leads the viewer may see take part. Follow-up groups and the call-history groups need summary
 * or full access (a pool row has no history to show); follow-up notes are kept only with full access.
 */
function attentionCtes({ now, end, assignee }: { now: string; end: string; assignee: string }): string {
  return `follow as (
         select af.lead_id, af.due_at, case when vis.access = 'full' then af.note end as note
         from active_follow_ups af join vis on vis.lead_id = af.lead_id
         where vis.access in ('full', 'summary') and (${assignee}::uuid is null or af.assigned_to = ${assignee}::uuid)
       ),
       scoped as (
         select l.*, vis.access from leads l join vis on vis.lead_id = l.id
         where vis.access <> 'none' and (${assignee}::uuid is null or l.assigned_to = ${assignee}::uuid)
       ),
       candidates as (
         select lead_id, 1 as rank, due_at as sort_at, due_at, note from follow where due_at < ${now}::timestamptz
         union all
         select s.id, 2, last.created_at, null, null from scoped s
           cross join lateral (
             select a.activity_type::text as activity_type, a.created_at from lead_activities a
             where a.lead_id = s.id and a.activity_type in ('no_answer', 'spoke_to_prospect', 'call_back_requested', 'contact_other')
             order by a.created_at desc, a.id limit 1
           ) last
           where s.access <> 'pool' and s.last_contacted_at is not null and s.status not in ('won', 'lost') and last.activity_type = 'no_answer'
             and not exists (select 1 from follow_ups f where f.lead_id = s.id and f.status = 'pending')
         union all
         select id, 3, coalesce(completed_at, created_at), null, null from scoped
           where form_status = 'complete' and status = 'new' and ${NEVER_CALLED("scoped")}
         union all
         select lead_id, 4, due_at, due_at, note from follow where due_at >= ${now}::timestamptz and due_at < ${end}::timestamptz
         union all
         select s.id, 5, coalesce(s.last_contacted_at, s.created_at), null, null from scoped s
           where s.access <> 'pool' and s.form_status = 'complete' and s.status not in ('won', 'lost')
             and not exists (select 1 from follow_ups f where f.lead_id = s.id and f.status = 'pending')
             and ((s.last_contacted_at is not null and s.last_contacted_at < ${now}::timestamptz - interval '24 hours')
               or (s.last_contacted_at is null and s.status <> 'new'))
         union all
         select id, 6, created_at, null, null from scoped
           where form_status = 'incomplete' and last_contacted_at is null and status not in ('won', 'lost')
       ),
       best as (
         select distinct on (lead_id) * from candidates order by lead_id, rank, sort_at
       ),
       ranked as (
         select best.*, row_number() over (
           order by rank,
             case when rank in (1, 2, 4, 5) then sort_at end asc,
             case when rank in (3, 6) then sort_at end desc
         ) as position
         from best
       )`;
}

/**
 * One statement for the whole Home screen, for one viewer.
 *
 * Needs Attention priority, one entry per lead (the highest-priority reason wins):
 *   1. Overdue follow-ups            — oldest due time first
 *   2. "No answer · no follow-up"    — open leads whose latest call result (among No answer, Spoke, Call back,
 *      Other) is No answer and that have no pending follow-up. Longest waiting first.
 *   3. Completed enquiries awaiting first contact (status New, never logged as contacted) — newest first.
 *      Unclaimed ones appear at pool level for people who may only see the pool.
 *   4. Follow-ups due later today    — earliest due time first
 *   5. "No next step"                — open, completed enquiries with nothing scheduled that went quiet. Longest idle first.
 *   6. Incomplete enquiries never contacted, still open — newest first
 *
 * Only leads the viewer may see take part (team leads only with reports.team), so every count is a count of visible leads.
 */
export async function dashboardData(scope: "all" | "mine", viewerId: string, workspace: Workspace) {
  const now = new Date();
  const today = istDayRange(now);
  const assignee = scope === "mine" ? viewerId : null;
  try {
    const [payload] = await query<{ snapshot: Record<string, unknown> }>(
      `with ${viewerCte("$4", workspace)}, ${VIS_CTE}, ${attentionCtes({ now: "$1", end: "$2", assignee: "$3" })}
       select json_build_object(
         'newLeads', (select count(*)::int from scoped where status = 'new' and form_status = 'complete'),
         'incomplete', (select count(*)::int from scoped where form_status = 'incomplete' and status not in ('won', 'lost')),
         'dueToday', (select count(*)::int from follow where due_at < $2::timestamptz),
         'overdue', (select count(*)::int from follow where due_at < $1::timestamptz),
         'attentionTotal', (select count(*)::int from best),
         'attentionCounts', (select coalesce(json_object_agg(rank, total), '{}'::json) from (select rank, count(*)::int as total from best group by rank) c),
         'attention', coalesce((
           select json_agg(json_build_object('rank', r.rank, 'due_at', r.due_at, 'note', r.note, 'lead', row_to_json(l)) order by r.position)
           from ranked r
           join lateral (
             select ${listColumns("d")}
             from (select dd.*, vis.access from lead_directory dd join vis on vis.lead_id = dd.id where dd.id = r.lead_id) d
           ) l on true
           where r.position <= ${ATTENTION_LIMIT}
         ), '[]'::json)
       ) as snapshot`,
      [now.toISOString(), today.end.toISOString(), assignee, viewerId],
    );
    const snapshot = payload?.snapshot ?? {};
    const reasons: Record<string, AttentionReason> = { "1": "overdue", "2": "no_answer", "3": "uncontacted", "4": "due_today", "5": "no_next_step", "6": "incomplete" };
    const counts = (snapshot.attentionCounts ?? {}) as Record<string, unknown>;
    return {
      error: "",
      now: now.toISOString(),
      metrics: {
        newLeads: countOf(snapshot.newLeads),
        incomplete: countOf(snapshot.incomplete),
        dueToday: countOf(snapshot.dueToday),
        overdue: countOf(snapshot.overdue),
      },
      attentionTotal: countOf(snapshot.attentionTotal),
      attentionCounts: {
        overdue: countOf(counts["1"]),
        no_answer: countOf(counts["2"]),
        uncontacted: countOf(counts["3"]),
        due_today: countOf(counts["4"]),
        no_next_step: countOf(counts["5"]),
        incomplete: countOf(counts["6"]),
      } satisfies Record<AttentionReason, number>,
      attention: asRecords(snapshot.attention).map((item) => ({
        reason: reasons[String(item.rank)] ?? "incomplete",
        dueAt: text(item.due_at),
        followUpNote: item.note == null || item.note === "" ? null : String(item.note),
        lead: listRow((item.lead ?? {}) as Record<string, unknown>),
      })) satisfies AttentionItem[],
    };
  } catch {
    return {
      error: "Today's queue could not be loaded.",
      now: now.toISOString(),
      metrics: { newLeads: 0, incomplete: 0, dueToday: 0, overdue: 0 },
      attentionTotal: 0,
      attentionCounts: { overdue: 0, no_answer: 0, uncontacted: 0, due_today: 0, no_next_step: 0, incomplete: 0 },
      attention: [] as AttentionItem[],
    };
  }
}

/* Follow-ups -------------------------------------------------------------------------------------------- */

function teamStagesOf(value: unknown): Record<string, { key: string; label: string; phase: string }[]> {
  const out: Record<string, { key: string; label: string; phase: string }[]> = {};
  if (!value || typeof value !== "object") return out;
  for (const [team, list] of Object.entries(value as Record<string, unknown>)) {
    out[team] = asRecords(list).map((row) => ({ key: String(row.key), label: String(row.label), phase: String(row.phase) }));
  }
  return out;
}

export type FollowUpRow = {
  id: string;
  lead_id: string;
  access: Access;
  due_at: string;
  /** Empty unless the viewer sees the lead in full. */
  note: string;
  full_name: string;
  lead_status: string;
  /** EduVert: the team's stage name, and programme · intake. */
  stage_label: string | null;
  programme: string;
  team_id: string;
  stage_key: string;
  assignee_name: string | null;
  /** Null unless the viewer sees the lead in full. */
  whatsapp_number: string | null;
  completed_at: string | null;
  /** follow_ups.updated_at as text (microseconds): the token Done, Move and Undo must carry. Empty without full access. */
  version: string;
  /** Who owns the lead; only that person or someone with team.edit may change this follow-up. */
  lead_assigned_to: string | null;
  lead_owner_name: string | null;
  /** leads.updated_at as text: "Log & done" can change the stage, which needs the lead's version. Empty without full access. */
  lead_version: string;
};

function followRow(row: Record<string, unknown>): FollowUpRow {
  const access = accessOf(row.access);
  const full = access === "full";
  return {
    id: String(row.id),
    lead_id: String(row.lead_id),
    access,
    due_at: text(row.due_at) ?? "",
    note: full ? String(row.note ?? "") : "",
    full_name: String(row.full_name ?? ""),
    lead_status: String(row.lead_status ?? "new"),
    stage_label: nullableText(row.stage_label),
    programme: String(row.programme ?? ""),
    team_id: String(row.team_id ?? ""),
    stage_key: String(row.stage_key ?? ""),
    assignee_name: row.assignee_name == null ? null : String(row.assignee_name),
    whatsapp_number: full && row.whatsapp_number != null ? String(row.whatsapp_number) : null,
    completed_at: text(row.completed_at),
    version: full ? String(row.version ?? "") : "",
    lead_assigned_to: row.lead_assigned_to == null ? null : String(row.lead_assigned_to),
    lead_owner_name: row.lead_owner_name == null ? null : String(row.lead_owner_name),
    lead_version: full ? String(row.lead_version ?? "") : "",
  };
}

const FOLLOW_COLUMNS = `id::text, lead_id::text, access, due_at, case when access = 'full' then note end as note, full_name,
  lead_status::text, assignee_name, case when access = 'full' then whatsapp_number end as whatsapp_number,
  case when access = 'full' then version end as version, lead_assigned_to::text as lead_assigned_to, lead_owner_name,
  case when access = 'full' then lead_version end as lead_version, stage_label, programme, team_id, stage_key`;

/**
 * Overdue = pending and due before now. Today = due from now until the end of the IST day.
 * Upcoming = due after today. Completed = finished in the last 7 days.
 * Pending follow-ups on won or lost leads are excluded, matching the active_follow_ups view.
 * Only follow-ups on leads the viewer sees in full or summary (team leads only with reports.team); notes, phone numbers and
 * versions only with full access.
 */
export async function followUpBoard(scope: "all" | "mine", viewerId: string, workspace: Workspace) {
  const now = new Date();
  const today = istDayRange(now);
  const assignee = scope === "mine" ? viewerId : null;
  try {
    const [payload] = await query<{ board: Record<string, unknown> }>(
      `with ${viewerCte("$4", workspace)}, ${VIS_CTE},
       follow as (
         select af.*, vis.access, f.updated_at::text as version, lo.name as lead_owner_name, ld.updated_at::text as lead_version,
           (select ps.label from pipeline_stages ps where ps.team_id = ld.team_id and ps.key = ld.stage_key) as stage_label,
           concat_ws(' · ', ld.program_label, ld.intake) as programme, ld.team_id, ld.stage_key
         from active_follow_ups af
         join vis on vis.lead_id = af.lead_id
         join follow_ups f on f.id = af.id
         join leads ld on ld.id = af.lead_id
         left join profiles lo on lo.id = af.lead_assigned_to
         where vis.access in ('full', 'summary') and ($3::uuid is null or af.assigned_to = $3::uuid)
       )
       select json_build_object(
         'overdue', coalesce((select json_agg(x order by x.due_at) from (select ${FOLLOW_COLUMNS} from follow where due_at < $1::timestamptz order by due_at limit 100) x), '[]'::json),
         'today', coalesce((select json_agg(x order by x.due_at) from (select ${FOLLOW_COLUMNS} from follow where due_at >= $1::timestamptz and due_at < $2::timestamptz order by due_at limit 100) x), '[]'::json),
         'upcoming', coalesce((select json_agg(x order by x.due_at) from (select ${FOLLOW_COLUMNS} from follow where due_at >= $2::timestamptz order by due_at limit 60) x), '[]'::json),
         'upcomingTotal', (select count(*)::int from follow where due_at >= $2::timestamptz),
         -- Each team's open stages, for "Log & done" (the call sheet offers the case's own team's stages).
         'stages', (select json_object_agg(team_id, stages) from (
           select team_id, json_agg(json_build_object('key', key, 'label', label, 'phase', phase::text) order by position) as stages
           from pipeline_stages where active and phase not in ('won', 'lost') group by team_id) t),
         'completed', coalesce((
           select json_agg(x order by x.completed_at desc)
           from (
             select f.id::text, f.lead_id::text, vis.access, f.due_at, case when vis.access = 'full' then f.note end as note, l.full_name,
               l.status::text as lead_status, p.name as assignee_name,
               (select ps.label from pipeline_stages ps where ps.team_id = l.team_id and ps.key = l.stage_key) as stage_label,
               concat_ws(' · ', l.program_label, l.intake) as programme,
               case when vis.access = 'full' then l.whatsapp_number end as whatsapp_number, f.completed_at,
               case when vis.access = 'full' then f.updated_at::text end as version, l.assigned_to::text as lead_assigned_to, lo.name as lead_owner_name
             from follow_ups f
             join leads l on l.id = f.lead_id
             join vis on vis.lead_id = f.lead_id
             left join profiles p on p.id = f.assigned_to
             left join profiles lo on lo.id = l.assigned_to
             where f.status = 'completed' and f.completed_at >= $1::timestamptz - interval '7 days'
               and vis.access in ('full', 'summary')
               and ($3::uuid is null or f.assigned_to = $3::uuid)
             order by f.completed_at desc
             limit 30
           ) x
         ), '[]'::json)
       ) as board`,
      [now.toISOString(), today.end.toISOString(), assignee, viewerId],
    );
    const board = payload?.board ?? {};
    return {
      error: "",
      now: now.toISOString(),
      overdue: asRecords(board.overdue).map(followRow),
      today: asRecords(board.today).map(followRow),
      upcoming: asRecords(board.upcoming).map(followRow),
      upcomingTotal: countOf(board.upcomingTotal),
      completed: asRecords(board.completed).map(followRow),
      stages: teamStagesOf(board.stages),
    };
  } catch {
    return { error: "Follow-ups could not be loaded.", now: now.toISOString(), overdue: [], today: [], upcoming: [], upcomingTotal: 0, completed: [] as FollowUpRow[], stages: {} as Record<string, { key: string; label: string; phase: string }[]> };
  }
}

/* Viewer ------------------------------------------------------------------------------------------------ */

export type Viewer = {
  id: string;
  name: string;
  email: string;
  role: Role;
  permissions: PermissionKey[];
  /** EduVert teams the person works in; null with teams.all (every team). */
  teams: string[] | null;
  /** The workspace (team) the person is working in now, and every team they may switch to, in display order. */
  workspace: string | null;
  workspaces: string[];
};

/** The signed-in person and their effective permissions, or null for a missing or inactive profile. One statement. */
export async function loadViewer(userId: string): Promise<Viewer | null> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return null;
  const rows = await query<{ id: string; name: string; email: string; role: string; permissions: string[] | null; teams: string[] | null; workspace: string | null; workspaces: string[] | null }>(
    `select p.id::text, p.name, p.email, p.crm_role::text as role,
       array(select e.key from crm_effective_permissions(p.id) e where e.granted) as permissions,
       crm_viewer_teams(p.id) as teams,
       crm_workspace(p.id) as workspace,
       array(select t.id from teams t where crm_in_team(p.id, t.id) order by t.sort, t.id) as workspaces
     from profiles p where p.id = $1::uuid and p.is_active`,
    [userId],
  );
  const row = rows[0];
  if (!row || !isRole(row.role)) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    permissions: (row.permissions ?? []) as PermissionKey[],
    teams: Array.isArray(row.teams) ? row.teams.map(String) : null,
    workspace: row.workspace ?? null,
    workspaces: Array.isArray(row.workspaces) ? row.workspaces.map(String) : [],
  };
}

/* Export and Insights ---------------------------------------------------------------------------------- */

/** Leads the viewer may see, each at its access level. Refused without leads.export. */
export async function exportLeads(viewerId: string, workspace: Workspace) {
  const allowed = await query<{ ok: boolean }>(`select crm_perm($1::uuid, 'leads.export') as ok`, [viewerId]);
  if (!allowed[0]?.ok) throw new Error("Export not permitted.");
  const rows: LeadDirectoryRow[] = [];
  for (let offset = 0; offset < 10000; offset += 500) {
    const page = await query<Record<string, unknown>>(
      `with ${viewerCte("$1", workspace)}, ${DIR_CTE}
       select ${directorySelect("dir")} from dir where dir.access <> 'none' order by dir.created_at desc limit 500 offset $2`,
      [viewerId, offset],
    );
    rows.push(...page.map(leadRow));
    if (page.length < 500) break;
  }
  return rows;
}

/** EduVert: every team's stage names, keyed "team:stage". Not confidential (the same for everyone). */
export async function stageLabels(): Promise<Map<string, string>> {
  const rows = await query<{ team_id: string; key: string; label: string }>(`select team_id, key, label from pipeline_stages`);
  return new Map(rows.map((row) => [`${row.team_id}:${row.key}`, row.label]));
}

/** Pipeline totals. "all" is the whole pipeline only with insights.team; otherwise it is the viewer's own leads. */
export type CountRow = { key: string; label: string; total: number };
export type PipelineReport = {
  error: string;
  teamAllowed: boolean;
  /** Every enquiry in scope (cases), then how many are open, enrolled, or closed without enrolling. */
  completed: number;
  open: number;
  enrolled: number;
  closed: number;
  qualified: number;
  stages: CountRow[];
  programmes: CountRow[];
  sources: CountRow[];
  campaigns: { campaign: string; total: number }[];
  /** Fees in paise: agreed on cases, received (payments not voided), outstanding (positive balances only). */
  fees: { cases: number; agreed: number; received: number; outstanding: number };
};

const EMPTY_REPORT: Omit<PipelineReport, "error" | "teamAllowed"> = {
  completed: 0, open: 0, enrolled: 0, closed: 0, qualified: 0, stages: [], programmes: [], sources: [], campaigns: [],
  fees: { cases: 0, agreed: 0, received: 0, outstanding: 0 },
};

/**
 * Insights for the workspace: cases by the team's own stages, by programme and by source, and the fees ledger. Without
 * insights.team (or with "mine") only the person's own cases are counted. Nothing here is a sales metric.
 */
export async function pipelineReport(scope: "all" | "mine", viewerId: string, workspace: Workspace = null): Promise<PipelineReport> {
  const params = [viewerId, scope === "all"];
  const scoped = `scoped as (
         select l.* from leads l
         where exists (select 1 from v) and ((select teams from v) is null or l.team_id = any (coalesce((select teams from v), '{}'::text[])))
           and (($2::boolean and (select insights_team from v)) or l.assigned_to = (select id from v))
       )`;
  try {
    const [rows, team] = await Promise.all([
      query<{ report: Omit<PipelineReport, "error" | "teamAllowed"> }>(
        `with ${viewerCte("$1", workspace)}, ${scoped},
           paid as (select p.lead_id, sum(p.amount_paise) filter (where p.voided_at is null)::bigint as received
                    from case_payments p where p.lead_id in (select id from scoped) group by p.lead_id),
           fees as (select f.lead_id, f.agreed_paise, coalesce(paid.received, 0) as received
                    from case_fees f left join paid on paid.lead_id = f.lead_id where f.lead_id in (select id from scoped))
         select json_build_object(
           'completed', (select count(*) from scoped),
           'open', (select count(*) from scoped where status not in ('won', 'lost')),
           'enrolled', (select count(*) from scoped where status = 'won'),
           'closed', (select count(*) from scoped where status = 'lost'),
           'qualified', (select count(*) from scoped where first_qualified_at is not null),
           'stages', coalesce((select json_agg(json_build_object('key', ps.key, 'label', ps.label, 'total', coalesce(x.total, 0)) order by ps.team_id, ps.position)
               from pipeline_stages ps
               left join (select team_id, stage_key, count(*)::int as total from scoped group by 1, 2) x on x.team_id = ps.team_id and x.stage_key = ps.key
               where ps.active and ((select teams from v) is null or ps.team_id = any (coalesce((select teams from v), '{}'::text[])))), '[]'::json),
           'programmes', coalesce((select json_agg(json_build_object('key', k, 'label', label, 'total', total) order by total desc, label)
               from (select coalesce(program, '') as k, coalesce(nullif(program_label, ''), 'Not chosen yet') as label, count(*)::int as total
                     from scoped group by 1, 2 order by 3 desc limit 12) p), '[]'::json),
           'sources', coalesce((select json_agg(json_build_object('key', k, 'label', k, 'total', total) order by total desc, k)
               from (select coalesce(nullif(s.channel, 'website'), nullif(l.utm_source, ''), 'website (no UTM)') as k, count(*)::int as total
                     from scoped l left join submissions s on s.id = l.submission_id group by 1 order by 2 desc limit 10) q), '[]'::json),
           'campaigns', coalesce((select json_agg(json_build_object('campaign', campaign, 'total', total) order by total desc, campaign)
               from (select coalesce(nullif(utm_campaign, ''), 'Not captured') as campaign, count(*)::int as total from scoped group by 1 order by 2 desc limit 8) c), '[]'::json),
           'fees', json_build_object(
             'cases', (select count(*) from fees),
             'agreed', (select coalesce(sum(agreed_paise), 0) from fees),
             'received', (select coalesce(sum(received), 0) from paid),
             'outstanding', (select coalesce(sum(greatest(agreed_paise - received, 0)), 0) from fees))
         ) as report`,
        params,
      ),
      query<{ ok: boolean }>(`select crm_perm($1::uuid, 'insights.team') as ok`, [viewerId]),
    ]);
    const report = rows[0]?.report ?? EMPTY_REPORT;
    const fees = report.fees ?? EMPTY_REPORT.fees;
    return {
      ...report,
      fees: { cases: Number(fees.cases), agreed: Number(fees.agreed), received: Number(fees.received), outstanding: Number(fees.outstanding) },
      error: "",
      teamAllowed: team[0]?.ok === true,
    };
  } catch {
    return { ...EMPTY_REPORT, error: "Insights could not be loaded.", teamAllowed: false };
  }
}

export { UNAVAILABLE };
