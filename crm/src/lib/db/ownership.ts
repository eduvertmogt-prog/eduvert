import { query } from "@/lib/db/client";

/*
 * Ownership changes. Each call is one database function (db/migrations/0008_crm_ownership.sql) that checks permission,
 * scope, capacity, reason and version, changes the lead, moves pending follow-ups and writes the audit rows in a single
 * transaction. Nothing here decides permission on its own.
 */

export type ClaimOutcome = "claimed" | "already_yours" | "unavailable" | "capacity" | "forbidden";

export async function claimLeadRecord(leadId: string, actorId: string): Promise<{ outcome: ClaimOutcome; version: string | null }> {
  const rows = await query<{ o_outcome: ClaimOutcome; o_version: string | null }>(`select * from crm_claim_lead($1::uuid, $2::uuid)`, [leadId, actorId]);
  return { outcome: rows[0]?.o_outcome ?? "unavailable", version: rows[0]?.o_version ?? null };
}

/**
 * Who owns a lead, but only for someone allowed to see it at summary or full level (Founders, permitted managers).
 * Used after a lost claim, so a Founder learns who claimed first; an associate learns nothing.
 */
export async function visibleOwner(leadId: string, actorId: string): Promise<{ id: string; name: string } | null> {
  const rows = await query<{ id: string; name: string }>(
    `select l.assigned_to::text as id, p.name
     from leads l join profiles p on p.id = l.assigned_to cross join crm_viewer($2::uuid) v
     where l.id = $1::uuid and crm_access_level(v.id, v.team_full, v.team_summary, v.pool, l.assigned_to, l.status, v.teams, l.team_id) in ('full', 'summary')`,
    [leadId, actorId],
  );
  return rows[0] ?? null;
}

export type AssignOutcome = "assigned" | "forbidden" | "not_found" | "scope" | "target" | "target_team" | "unchanged" | "conflict" | "reason" | "capacity" | "request";

/** targetId null releases the lead to the pool. A reason is required except when allocating an unassigned lead. */
export async function assignLeadRecord(input: {
  leadId: string;
  actorId: string;
  targetId: string | null;
  reason: string;
  note: string;
  expectedVersion: string | null;
  requestId: string | null;
}): Promise<{ outcome: AssignOutcome; version: string | null }> {
  const rows = await query<{ o_outcome: AssignOutcome; o_version: string | null }>(
    `select * from crm_assign_lead($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7::uuid)`,
    [input.leadId, input.actorId, input.targetId, input.reason, input.note, input.expectedVersion, input.requestId],
  );
  return { outcome: rows[0]?.o_outcome ?? "not_found", version: rows[0]?.o_version ?? null };
}

export type RequestOutcome = "requested" | "not_found" | "reason" | "duplicate" | "forbidden";

export async function requestOwnershipChange(input: {
  leadId: string;
  actorId: string;
  kind: "reassign" | "release";
  reason: string;
  note: string;
  suggestedOwner: string | null;
}): Promise<{ outcome: RequestOutcome; requestId: string | null }> {
  const rows = await query<{ o_outcome: RequestOutcome; o_request: string | null }>(
    `select o_outcome, o_request::text from crm_request_ownership_change($1::uuid, $2::uuid, $3, $4, $5, $6::uuid)`,
    [input.leadId, input.actorId, input.kind, input.reason, input.note, input.suggestedOwner],
  );
  return { outcome: rows[0]?.o_outcome ?? "not_found", requestId: rows[0]?.o_request ?? null };
}

export async function declineOwnershipRequest(requestId: string, actorId: string, note: string): Promise<"declined" | "forbidden" | "scope" | "not_pending"> {
  const rows = await query<{ outcome: "declined" | "forbidden" | "scope" | "not_pending" }>(`select crm_decline_ownership_request($1::uuid, $2::uuid, $3) as outcome`, [requestId, actorId, note]);
  return rows[0]?.outcome ?? "not_pending";
}

export async function cancelOwnershipRequest(requestId: string, actorId: string): Promise<"cancelled" | "not_pending"> {
  const rows = await query<{ outcome: "cancelled" | "not_pending" }>(`select crm_cancel_ownership_request($1::uuid, $2::uuid) as outcome`, [requestId, actorId]);
  return rows[0]?.outcome ?? "not_pending";
}

export type LookupResult = {
  outcome: "pool" | "yours" | "visible" | "none" | "invalid" | "rate_limited" | "forbidden";
  leadId: string | null;
  reference: string | null;
  /** "Canada · Jan 2028", when the enquiry named a programme or intake. */
  programme: string | null;
  source: string | null;
  utmSource: string | null;
  incomplete: boolean | null;
  createdAt: string | null;
};

/**
 * Exact, complete Indian mobile number only; rate-limited and logged in the database. Finds the person's own case, an
 * unclaimed enquiry, or (for someone who sees the team's cases) any case, so the result opens at their own access level (D30).
 */
export async function phoneLookup(actorId: string, phone: string): Promise<LookupResult> {
  const rows = await query<{
    o_outcome: LookupResult["outcome"];
    o_lead: string | null;
    o_reference: string | null;
    o_programme: string | null;
    o_source: string | null;
    o_utm_source: string | null;
    o_incomplete: boolean | null;
    o_created_at: string | Date | null;
  }>(`select o_outcome, o_lead::text, o_reference, o_programme, o_source, o_utm_source, o_incomplete, o_created_at from crm_phone_lookup($1::uuid, $2)`, [actorId, phone]);
  const row = rows[0];
  const iso = (value: string | Date | null | undefined) => (value == null ? null : value instanceof Date ? value.toISOString() : String(value));
  return {
    outcome: row?.o_outcome ?? "none",
    leadId: row?.o_lead ?? null,
    reference: row?.o_reference ?? null,
    programme: row?.o_programme ?? null,
    source: row?.o_source ?? null,
    utmSource: row?.o_utm_source ?? null,
    incomplete: row?.o_incomplete ?? null,
    createdAt: iso(row?.o_created_at),
  };
}

/* Reads for the screens ------------------------------------------------------------------------------------ */

export type OwnershipRequest = {
  id: string;
  lead_id: string;
  kind: "reassign" | "release";
  reason_code: string;
  reason_note: string | null;
  requested_by: string;
  requested_by_name: string;
  suggested_owner: string | null;
  suggested_owner_name: string | null;
  lead_name: string | null;
  lead_owner: string | null;
  created_at: string;
};

/** Pending requests a person may decide: all of them for a Founder; for a Manager with team.assign, those not from a Founder. */
export async function pendingRequestsFor(actorId: string): Promise<OwnershipRequest[]> {
  const rows = await query<Record<string, unknown>>(
    `with v as (select * from crm_viewer($1::uuid))
     select r.id::text, r.lead_id::text, r.kind, r.reason_code, r.reason_note, r.requested_by::text, rp.name as requested_by_name,
       r.suggested_owner::text, sp.name as suggested_owner_name, l.full_name as lead_name, l.assigned_to::text as lead_owner, r.created_at
     from lead_ownership_requests r
     join leads l on l.id = r.lead_id
     join profiles rp on rp.id = r.requested_by
     left join profiles sp on sp.id = r.suggested_owner
     cross join v
     where r.status = 'pending' and crm_perm(v.id, 'team.assign') and (v.crm_role = 'founder' or rp.crm_role <> 'founder')
       and (v.teams is null or l.team_id = any (v.teams))
     order by r.created_at asc
     limit 100`,
    [actorId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    lead_id: String(row.lead_id),
    kind: row.kind === "release" ? "release" : "reassign",
    reason_code: String(row.reason_code),
    reason_note: row.reason_note == null ? null : String(row.reason_note),
    requested_by: String(row.requested_by),
    requested_by_name: String(row.requested_by_name ?? "Teammate"),
    suggested_owner: row.suggested_owner == null ? null : String(row.suggested_owner),
    suggested_owner_name: row.suggested_owner_name == null ? null : String(row.suggested_owner_name),
    lead_name: row.lead_name == null ? null : String(row.lead_name),
    lead_owner: row.lead_owner == null ? null : String(row.lead_owner),
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  }));
}
