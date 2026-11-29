import type { Actor } from "@/lib/crm/rules";
import { CrmConflictError, CrmWriteError, query } from "@/lib/db/client";
import { parseInrAmount, paymentReference } from "@/lib/crm/payment";
import { describeActivity } from "@/lib/crm/activity-text";

/*
 * Ownership and versions
 * ----------------------
 * Every lead mutation takes an `actor` and runs the ownership predicate INSIDE the statement that writes
 * (`crm_can_edit(actor, assigned_to)`: the active owner, or an active person holding team.edit), so a reassignment that commits a moment earlier is honoured: Postgres
 * re-evaluates the UPDATE's WHERE against the newest row version after waiting on its lock. Writes that do not
 * update the lead row (notes, follow-ups) lock it with `for share` for the same reason.
 *
 * Field-overwriting mutations also carry the version the user saw (`updated_at` as text, microsecond precision;
 * never a JS Date, which truncates to milliseconds). On zero affected rows the same statement returns the
 * pre-write state of the lead, which tells "not found", "not permitted" and "version conflict" apart.
 */

export type { Actor };

type Diag = {
  found: string | null;
  owner: string | null;
  owner_name: string | null;
  current_version: string | null;
  was_owner: boolean | null;
  status: string | null;
  quality: string | null;
  qualified: boolean | null;
  paid: boolean | null;
  lost_reason: string | null;
  closed_at: string | null;
  deal_value: string | null;
  stage_key: string | null;
  can_edit: boolean | null;
  access: string | null;
};

/** A CTE named `cur`: the lead as it was when the statement started, plus who owns it and whether the actor used to. */
function leadDiag(lead: string, actor: string): string {
  return `cur as (
      select ld.id, ld.assigned_to, ld.updated_at, ld.status::text as status, ld.lead_quality::text as quality,
        ld.qualified_at is not null as qualified, ld.revenue_received is not null as paid,
        ld.lost_reason, ld.closed_at::text as closed_at, ld.deal_value::text as deal_value, ld.stage_key, owner.name as owner_name,
        exists (
          select 1 from lead_activities a
          where a.lead_id = ld.id and a.activity_type = 'lead_reassigned' and a.previous_value = ${actor}::uuid::text
        ) as was_owner,
        public.crm_can_edit(${actor}::uuid, ld.assigned_to, ld.team_id) as can_edit,
        (select public.crm_access_level(v.id, v.team_full, v.team_summary, v.pool, ld.assigned_to, ld.status, v.teams, ld.team_id) from public.crm_viewer(${actor}::uuid) v) as access
      from leads ld left join profiles owner on owner.id = ld.assigned_to
      where ld.id = ${lead}::uuid
    )`;
}

const DIAG_COLUMNS = `(select id::text from cur) as found,
      (select assigned_to::text from cur) as owner,
      (select owner_name from cur) as owner_name,
      (select updated_at::text from cur) as current_version,
      (select was_owner from cur) as was_owner,
      (select status from cur) as status,
      (select quality from cur) as quality,
      (select qualified from cur) as qualified,
      (select paid from cur) as paid,
      (select lost_reason from cur) as lost_reason,
      (select closed_at from cur) as closed_at,
      (select deal_value from cur) as deal_value,
      (select stage_key from cur) as stage_key,
      (select can_edit from cur) as can_edit,
      (select access from cur) as access`;

/**
 * Why the actor may not change this lead, or null when they may. The database decided `can_edit` and `access` in the same
 * statement. Someone who cannot see the lead at all is told it does not exist, exactly as for a missing id, so a refusal
 * never reveals who owns a lead or that it exists.
 */
function denial(diag: Pick<Diag, "found" | "owner" | "owner_name" | "was_owner" | "can_edit" | "access">, actor: Actor): CrmWriteError | null {
  void actor;
  if (!diag.found || !diag.access || diag.access === "none") return new CrmWriteError("Lead not found.");
  if (diag.can_edit) return null;
  if (!diag.owner) return new CrmWriteError("Claim this lead first to change it.");
  if (diag.was_owner) return new CrmWriteError("You no longer own this lead.");
  return new CrmWriteError(`Only ${diag.owner_name ?? "its owner"} can change this lead.`);
}

/**
 * The latest change made to a lead after the version the user was looking at, as a sentence. This is what tells a user
 * "Priya set quality to Hot" when the field they tried to change is unchanged but something else moved the version on.
 * Failure path only: one extra read, after the write was already refused.
 */
async function changedSince(leadId: string, expectedVersion: string): Promise<string | null> {
  try {
    const rows = await query<{ activity_type: string; previous_value: string | null; new_value: string | null; note: string | null; actor_user_id: string | null; actor_name: string | null }>(
      `select a.activity_type::text, a.previous_value, a.new_value, a.note, a.actor_user_id::text, p.name as actor_name
       from lead_activities a left join profiles p on p.id = a.actor_user_id
       where a.lead_id = $1::uuid and a.created_at > $2::timestamptz
         and a.activity_type not in ('whatsapp_opened', 'dialler_opened')
       order by a.created_at desc limit 1`,
      [leadId, expectedVersion],
    );
    const row = rows[0];
    if (!row) return null;
    const names = new Map<string, string>(row.actor_user_id ? [[row.actor_user_id, row.actor_name ?? "A teammate"]] : []);
    return describeActivity(row, names).text;
  } catch {
    return null;
  }
}

async function freshDiag(leadId: string, actorId: string): Promise<Diag> {
  const rows = await query<Diag>(`with ${leadDiag("$1", "$2")} select ${DIAG_COLUMNS}`, [leadId, actorId]);
  return rows[0];
}

/**
 * The write affected no rows. Decide why and throw. `describe` names the field in the conflict, what is saved
 * now and what the user tried to save.
 */
async function failLead(
  diag: Diag,
  actor: Actor,
  leadId: string,
  expectedVersion: string,
  describe: (state: Diag) => { field: string; current: string; attempted: string },
): Promise<never> {
  const denied = denial(diag, actor);
  if (denied) throw denied;
  let state = diag;
  if (diag.current_version === expectedVersion) {
    // The snapshot looks fine, so the lead changed between the snapshot and the write. Read it again.
    state = await freshDiag(leadId, actor.id);
    const deniedNow = denial(state, actor);
    if (deniedNow) throw deniedNow;
  }
  // `current` is read from the database row (the snapshot taken with the refused write, or a fresh read when the snapshot
  // looked unchanged), never from what the browser believed.
  throw new CrmConflictError("This lead was changed by someone else.", {
    ...describe(state),
    version: state.current_version ?? "",
    summary: await changedSince(leadId, expectedVersion),
  });
}

export type StatusSnapshot = { status: string; stageKey: string | null; lostReason: string | null; closedAt: string | null; dealValue: number | null };

function snapshotOf(diag: Diag): StatusSnapshot {
  return {
    status: diag.status ?? "new",
    stageKey: diag.stage_key,
    lostReason: diag.lost_reason,
    closedAt: diag.closed_at,
    dealValue: diag.deal_value == null ? null : Number(diag.deal_value),
  };
}

/**
 * Changes the sales stage. Returns the new version and the stage as it was, which is exactly what an Undo needs:
 * run this again with `status = previous.status`, `lostReason`/`closedAt` from `previous`, `restoreDealValue`
 * with `dealValue = previous.dealValue`, and the version returned here.
 */
export async function changeStatusRecord(input: {
  leadId: string;
  actor: Actor;
  status: string;
  note: string;
  dealValue: number | null;
  closedAt: string | null;
  lostReason: string;
  expectedVersion: string;
  restoreDealValue?: boolean;
  /** Undo uses this: a lead with a recorded payment is never moved back by an undo. */
  forbidPaid?: boolean;
  /**
   * EduVert: the team's pipeline stage within `status`. Must be an active stage of the case's team whose phase is `status`
   * (the caller derives `status` from it). Omitted, the database moves to the phase's first stage when the phase changes.
   */
  stageKey?: string | null;
}): Promise<{ version: string; previous: StatusSnapshot }> {
  const rows = await query<Diag & { new_version: string | null }>(
    `with ${leadDiag("$1", "$7")},
    updated as (
      update leads set
        status = $2::lead_status,
        deal_value = case when $2 = 'won' or $9::boolean then $3::numeric else deal_value end,
        lost_reason = case
          when $2 = 'lost' then nullif(btrim($4), '')
          when $2 not in ('won', 'lost') then null
          else lost_reason
        end,
        closed_at = case
          when $2 in ('won', 'lost') then coalesce($5::timestamptz, now())
          else null
        end,
        stage_key = coalesce($12::text, stage_key)
      where id = $1::uuid
        and public.crm_can_edit($8::uuid, assigned_to, team_id)
        and updated_at = $6::timestamptz
        and (not $11::boolean or revenue_received is null)
        and ($12::text is null or exists (
          select 1 from pipeline_stages s where s.team_id = leads.team_id and s.key = $12::text and s.phase = $2::lead_status and s.active))
      returning id, updated_at::text as version, stage_key
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
      select cur.id, $7::uuid,
        case
          when cur.status in ('won', 'lost') and $2 not in ('won', 'lost') then 'lead_reopened'::activity_type
          when $2 = 'won' then 'deal_won'::activity_type
          when $2 = 'lost' then 'deal_lost'::activity_type
          else 'status_changed'::activity_type
        end,
        cur.status, $2::text, nullif(btrim($10), '')
      from cur
      where exists (select 1 from updated) and (cur.status <> $2::text or $12::text is null)
      returning id
    ),
    -- The finer stage, whenever it moved (alone when the phase did not change, so the timeline shows one line).
    stage_logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
      select cur.id, $7::uuid, 'stage_changed'::activity_type, cur.stage_key, u.stage_key,
        case when cur.status = $2::text then nullif(btrim($10), '') end
      from cur, updated u
      where u.stage_key is distinct from cur.stage_key and $12::text is not null
      returning id
    )
    select ${DIAG_COLUMNS}, (select version from updated) as new_version`,
    [input.leadId, input.status, input.dealValue, input.lostReason, input.closedAt, input.expectedVersion, input.actor.id, input.actor.id, input.restoreDealValue === true, input.note, input.forbidPaid === true, input.stageKey ?? null],
  );
  const row = rows[0];
  if (row?.new_version) return { version: row.new_version, previous: snapshotOf(row) };
  if (!row) throw new CrmWriteError("Lead not found.");
  const denied = denial(row, input.actor);
  if (denied) throw denied;
  if (input.forbidPaid && row.paid) throw new CrmWriteError("A recorded payment cannot be undone.");
  return failLead(row, input.actor, input.leadId, input.expectedVersion, (state) => ({ field: "status", current: state.status ?? "", attempted: input.status }));
}

/**
 * EduVert: the phase of one of a case's team stages, or null. Only for cases in the actor's teams, so a stage lookup never
 * tells anyone about a case in a team they are not in (the write that follows re-checks everything).
 */
export async function stagePhaseRecord(leadId: string, stageKey: string, actorId: string): Promise<string | null> {
  const rows = await query<{ phase: string }>(
    `select s.phase::text as phase
     from leads l join pipeline_stages s on s.team_id = l.team_id and s.key = $2 and s.active
     where l.id = $1::uuid
       and (public.crm_viewer_teams($3::uuid) is null or l.team_id = any (public.crm_viewer_teams($3::uuid)))`,
    [leadId, stageKey, actorId],
  );
  return rows[0]?.phase ?? null;
}

export async function setQualityRecord(input: { leadId: string; quality: string; actor: Actor; expectedVersion: string }): Promise<{ version: string; previous: string }> {
  const rows = await query<Diag & { new_version: string | null }>(
    `with ${leadDiag("$1", "$4")},
    updated as (
      update leads set lead_quality = $2::lead_quality
      where id = $1::uuid
        and public.crm_can_edit($5::uuid, assigned_to, team_id)
        and updated_at = $3::timestamptz
      returning id, updated_at::text as version
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
      select id, $4::uuid, 'quality_changed', quality, $2::text from cur
      where exists (select 1 from updated)
      returning id
    )
    select ${DIAG_COLUMNS}, (select version from updated) as new_version`,
    [input.leadId, input.quality, input.expectedVersion, input.actor.id, input.actor.id],
  );
  const row = rows[0];
  if (row?.new_version) return { version: row.new_version, previous: row.quality ?? "unrated" };
  if (!row) throw new CrmWriteError("Lead not found.");
  return failLead(row, input.actor, input.leadId, input.expectedVersion, (state) => ({ field: "quality", current: state.quality ?? "", attempted: input.quality }));
}

/** Append-only: checks ownership, never conflicts. */
export async function addNoteRecord(leadId: string, note: string, actor: Actor): Promise<void> {
  const rows = await query<Diag & { logged: string | null }>(
    `with ${leadDiag("$1", "$2")},
    lead as materialized (
      select id from leads where id = $1::uuid and public.crm_can_edit($4::uuid, assigned_to, team_id) for share
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, note)
      select id, $2::uuid, 'note_added', $3 from lead
      returning id
    )
    select ${DIAG_COLUMNS}, (select id::text from logged) as logged`,
    [leadId, actor.id, note, actor.id],
  );
  const row = rows[0];
  if (row?.logged) return;
  const denied = row ? denial(row, actor) : new CrmWriteError("Lead not found.");
  throw denied ?? new CrmWriteError("That change could not be saved. Try again.");
}

/**
 * One outcome write: the call result, an optional stage change and an optional follow-up land together or not at all.
 * - "No answer" needs `dueAt` (checked here and again inside the statement).
 * - With `status`, the lead's version must match (`expectedVersion`); a mismatch writes nothing at all.
 * - Without `status` it is append-only: ownership is checked, the version is not.
 * - With `completeFollowUp` ("Log & done" from Follow-ups) the call and the completion of that follow-up land together:
 *   the follow-up row is locked and re-checked (pending, this lead, the version the user saw) inside the statement, so a
 *   stale or already-completed follow-up writes nothing at all.
 * - Approved product rule (final release review): logging a real call outcome also completes every pending follow-up on
 *   the lead that is due by the end of today (IST), i.e. due today or overdue. Future follow-ups stay open. This happens only
 *   when the call itself is written, in the same statement, so a refused write (permission, version, No answer without a
 *   time, a follow-up that cannot be created) completes nothing and the lead keeps its actionable follow-up. The row is
 *   re-read under the update, so a follow-up someone just moved to a later day is left alone. Opening the dialler does not
 *   go through here and never completes anything.
 * - The follow-up goes to the lead's owner (the actor when the lead is unassigned). Only someone holding team.edit may pick `assigneeId`.
 */
export async function logContactRecord(input: {
  leadId: string;
  actor: Actor;
  kind: string;
  note: string;
  dueAt: string | null;
  followUpNote: string;
  assigneeId?: string | null;
  status?: string | null;
  expectedVersion?: string | null;
  lostReason?: string;
  dealValue?: number | null;
  closedAt?: string | null;
  completeFollowUp?: { id: string; version: string } | null;
  /** The team's stage within `status` (the caller derives `status` from it); checked against the case's team. */
  stageKey?: string | null;
}): Promise<{ version: string; followUpId: string | null; followUpVersion: string | null; completedFollowUp: boolean; completedCount: number }> {
  if (input.kind === "no_answer" && !input.dueAt) throw new CrmWriteError("No answer needs a follow-up time.");
  const status = input.status ?? null;
  if (status && !input.expectedVersion) throw new CrmWriteError("This lead was changed by someone else.");
  const change = `($9::text is not null and $9::text <> status::text)`;
  const rows = await query<Diag & { new_version: string | null; follow_id: string | null; follow_version: string | null; assignee_ok: boolean; done_count: number; fu_status: string | null; fu_version: string | null; fu_lead: string | null }>(
    `with ${leadDiag("$1", "$2")},
    assignee as (
      select p.id from profiles p
      where p.is_active
        and p.id = case
          when public.crm_perm($3::uuid, 'team.edit') then coalesce($8::uuid, (select assigned_to from cur), $2::uuid)
          else coalesce((select assigned_to from cur), $2::uuid)
        end
        -- The follow-up's owner must work in the lead's team.
        and public.crm_in_team(p.id, (select team_id from leads where id = $1::uuid))
    ),
    fu as materialized (
      select id, note from follow_ups
      where id = $14::uuid and lead_id = $1::uuid and status = 'pending' and updated_at = $15::timestamptz
      for update
    ),
    touched as (
      update leads set
        last_contacted_at = now(),
        reached_at = case when $4::text = 'spoke_to_prospect' then coalesce(reached_at, now()) else reached_at end,
        status = case when ${change} then $9::lead_status else status end,
        deal_value = case when ${change} and $9::text = 'won' then $12::numeric else deal_value end,
        lost_reason = case
          when not ${change} then lost_reason
          when $9::text = 'lost' then nullif(btrim($11), '')
          when $9::text not in ('won', 'lost') then null
          else lost_reason
        end,
        closed_at = case
          when not ${change} then closed_at
          when $9::text in ('won', 'lost') then coalesce($13::timestamptz, now())
          else null
        end,
        stage_key = coalesce($16::text, stage_key)
      where id = $1::uuid
        and public.crm_can_edit($3::uuid, assigned_to, team_id)
        and ($9::text is null or updated_at = $10::timestamptz)
        and ($16::text is null or exists (
          select 1 from pipeline_stages s where s.team_id = leads.team_id and s.key = $16::text and s.phase = $9::lead_status and s.active))
        and ($4::text <> 'no_answer' or $6::timestamptz is not null)
        and ($6::timestamptz is null or exists (select 1 from assignee))
        and ($14::uuid is null or exists (select 1 from fu))
      returning id, updated_at::text as version
    ),
    done as (
      update follow_ups set status = 'completed', completed_at = now(), completed_by = $2::uuid
      where exists (select 1 from touched)
        and (
          id in (select id from fu)
          or (
            lead_id = $1::uuid
            and status = 'pending'
            and due_at < (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata'
          )
        )
      returning id, lead_id, note
    ),
    done_log as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, note)
      select lead_id, $2::uuid, 'follow_up_completed', nullif(note, '') from done
      returning id
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, note)
      select id, $2::uuid, $4::text::activity_type, nullif(btrim($5), '') from touched
      returning id
    ),
    stage_log as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
      select cur.id, $2::uuid,
        case
          when cur.status in ('won', 'lost') and $9::text not in ('won', 'lost') then 'lead_reopened'::activity_type
          when $9::text = 'won' then 'deal_won'::activity_type
          when $9::text = 'lost' then 'deal_lost'::activity_type
          else 'status_changed'::activity_type
        end,
        cur.status, $9::text
      from cur
      where exists (select 1 from touched) and $9::text is not null and $9::text <> cur.status
      returning id
    ),
    stage_moved as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
      select cur.id, $2::uuid, 'stage_changed', cur.stage_key, $16::text
      from cur
      where exists (select 1 from touched) and $16::text is not null and $16::text is distinct from cur.stage_key
      returning id
    ),
    follow as (
      insert into follow_ups (lead_id, assigned_to, due_at, note)
      select $1::uuid, assignee.id, $6::timestamptz, left(btrim($7), 2000)
      from assignee
      where $6::timestamptz is not null and exists (select 1 from touched)
      returning id, updated_at::text as version
    ),
    follow_log as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
      select $1::uuid, $2::uuid, 'follow_up_scheduled', $6::timestamptz::text, nullif(btrim($7), '')
      where exists (select 1 from follow)
      returning id
    )
    select ${DIAG_COLUMNS},
      (select version from touched) as new_version,
      (select id::text from follow) as follow_id,
      (select version from follow) as follow_version,
      exists (select 1 from assignee) as assignee_ok,
      (select count(*)::int from done) as done_count,
      (select status::text from follow_ups where id = $14::uuid) as fu_status,
      (select updated_at::text from follow_ups where id = $14::uuid) as fu_version,
      (select lead_id::text from follow_ups where id = $14::uuid) as fu_lead`,
    [
      input.leadId,
      input.actor.id,
      input.actor.id,
      input.kind,
      input.note,
      input.dueAt,
      input.followUpNote,
      input.assigneeId ?? null,
      status,
      input.expectedVersion ?? null,
      input.lostReason ?? "",
      input.dealValue ?? null,
      input.closedAt ?? null,
      input.completeFollowUp?.id ?? null,
      input.completeFollowUp?.version ?? null,
      input.stageKey ?? null,
    ],
  );
  const row = rows[0];
  if (row?.new_version) {
    const completedCount = Number(row.done_count) || 0;
    return { version: row.new_version, followUpId: row.follow_id, followUpVersion: row.follow_version, completedFollowUp: completedCount > 0, completedCount };
  }
  if (!row) throw new CrmWriteError("Lead not found.");
  const denied = denial(row, input.actor);
  if (denied) throw denied;
  if (input.completeFollowUp) {
    if (!row.fu_status || row.fu_lead !== input.leadId) throw new CrmWriteError("This follow-up no longer exists.");
    if (row.fu_status !== "pending" || row.fu_version !== input.completeFollowUp.version) {
      throw new CrmConflictError("This follow-up was changed by someone else.", { field: "follow_up", current: row.fu_status, attempted: "completed", version: row.fu_version ?? "" });
    }
  }
  if (input.dueAt && !row.assignee_ok) throw new CrmWriteError("Choose an active teammate.");
  if (!status) throw new CrmWriteError("That change could not be saved. Try again.");
  return failLead(row, input.actor, input.leadId, input.expectedVersion ?? "", (state) => ({ field: "status", current: state.status ?? "", attempted: status }));
}

/** Records that Call or WhatsApp was opened. Silently skipped when the actor may not change the lead. */
export async function recordChannel(leadId: string, actor: Actor, channel: "phone" | "whatsapp"): Promise<void> {
  const kind = channel === "whatsapp" ? "whatsapp_opened" : "dialler_opened";
  await query(
    `with lead as materialized (
       select id from leads where id = $1::uuid and public.crm_can_edit($4::uuid, assigned_to, team_id) for share
     )
     insert into lead_activities (lead_id, actor_user_id, activity_type)
     select id, $2::uuid, $3::activity_type from lead`,
    [leadId, actor.id, kind, actor.id],
  );
}

/**
 * Append-only: ownership only. The follow-up goes to the lead's owner (the actor when unassigned);
 * only someone holding team.edit may choose another active teammate with `assigneeId`.
 */
export async function scheduleFollowUpRecord(input: {
  leadId: string;
  actor: Actor;
  assigneeId: string | null;
  dueAt: string;
  note: string;
}): Promise<{ followUpId: string; followUpVersion: string }> {
  const rows = await query<Diag & { created_id: string | null; created_version: string | null; assignee_ok: boolean }>(
    `with ${leadDiag("$1", "$2")},
    lead as materialized (
      select id, assigned_to from leads where id = $1::uuid and public.crm_can_edit($3::uuid, assigned_to, team_id) for share
    ),
    assignee as (
      select p.id from profiles p
      where p.is_active
        and p.id = case
          when public.crm_perm($3::uuid, 'team.edit') then coalesce($4::uuid, (select assigned_to from lead), $2::uuid)
          else coalesce((select assigned_to from lead), $2::uuid)
        end
        -- The follow-up's owner must work in the lead's team.
        and public.crm_in_team(p.id, (select team_id from leads where id = $1::uuid))
    ),
    created as (
      insert into follow_ups (lead_id, assigned_to, due_at, note)
      select lead.id, assignee.id, $5::timestamptz, left(btrim($6), 2000)
      from lead, assignee
      returning id, lead_id, updated_at::text as version
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
      select lead_id, $2::uuid, 'follow_up_scheduled', $5::timestamptz::text, nullif(btrim($6), '') from created
      returning id
    )
    select ${DIAG_COLUMNS},
      (select id::text from created) as created_id,
      (select version from created) as created_version,
      exists (select 1 from assignee) as assignee_ok`,
    [input.leadId, input.actor.id, input.actor.id, input.assigneeId, input.dueAt, input.note],
  );
  const row = rows[0];
  if (row?.created_id && row.created_version) return { followUpId: row.created_id, followUpVersion: row.created_version };
  if (!row) throw new CrmWriteError("Lead not found.");
  const denied = denial(row, input.actor);
  if (denied) throw denied;
  if (!row.assignee_ok) throw new CrmWriteError("Choose an active teammate.");
  throw new CrmWriteError("Choose a follow-up time.");
}

type FollowDiag = {
  found: string | null;
  lead_id: string | null;
  owner: string | null;
  owner_name: string | null;
  was_owner: boolean | null;
  status: string | null;
  due_at: string | null;
  note: string | null;
  current_version: string | null;
  can_edit: boolean | null;
  access: string | null;
};

function followDiag(followUp: string, actor: string): string {
  return `cur as (
      select f.id, f.lead_id, f.status::text as status, f.due_at::text as due_at, f.note, f.updated_at,
        l.assigned_to, owner.name as owner_name,
        exists (
          select 1 from lead_activities a
          where a.lead_id = f.lead_id and a.activity_type = 'lead_reassigned' and a.previous_value = ${actor}::uuid::text
        ) as was_owner,
        public.crm_can_edit(${actor}::uuid, l.assigned_to, l.team_id) as can_edit,
        (select public.crm_access_level(v.id, v.team_full, v.team_summary, v.pool, l.assigned_to, l.status, v.teams, l.team_id) from public.crm_viewer(${actor}::uuid) v) as access
      from follow_ups f
      join leads l on l.id = f.lead_id
      left join profiles owner on owner.id = l.assigned_to
      where f.id = ${followUp}::uuid
    ),
    own as materialized (
      select l.id from leads l
      where l.id = (select lead_id from follow_ups where id = ${followUp}::uuid)
        and public.crm_can_edit($3::uuid, l.assigned_to, l.team_id)
      for share
    )`;
}

const FOLLOW_DIAG_COLUMNS = `(select id::text from cur) as found,
      (select lead_id::text from cur) as lead_id,
      (select assigned_to::text from cur) as owner,
      (select owner_name from cur) as owner_name,
      (select was_owner from cur) as was_owner,
      (select status from cur) as status,
      (select due_at from cur) as due_at,
      (select note from cur) as note,
      (select updated_at::text from cur) as current_version,
      (select can_edit from cur) as can_edit,
      (select access from cur) as access`;

async function failFollowUp(
  diag: FollowDiag | undefined,
  actor: Actor,
  describe: (state: FollowDiag) => { field: string; current: string; attempted: string },
): Promise<never> {
  if (!diag?.found) throw new CrmWriteError("This follow-up no longer exists.");
  const denied = denial({ found: diag.lead_id, owner: diag.owner, owner_name: diag.owner_name, was_owner: diag.was_owner, can_edit: diag.can_edit, access: diag.access }, actor);
  if (denied) throw denied.message === "Lead not found." ? new CrmWriteError("This follow-up no longer exists.") : denied;
  throw new CrmConflictError("This follow-up was changed by someone else.", { ...describe(diag), version: diag.current_version ?? "" });
}

/** Marks a pending follow-up done. Needs the follow-up's version and ownership of the lead. */
export async function completeFollowUpRecord(input: { followUpId: string; actor: Actor; expectedVersion: string }): Promise<{ followUpVersion: string }> {
  const rows = await query<FollowDiag & { new_version: string | null }>(
    `with ${followDiag("$1", "$2")},
    done as (
      update follow_ups
      set status = 'completed', completed_at = now(), completed_by = $2::uuid
      where id = $1::uuid and status = 'pending' and updated_at = $4::timestamptz and exists (select 1 from own)
      returning lead_id, note, updated_at::text as version
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, note)
      select lead_id, $2::uuid, 'follow_up_completed', nullif(note, '') from done
      returning id
    )
    select ${FOLLOW_DIAG_COLUMNS}, (select version from done) as new_version`,
    [input.followUpId, input.actor.id, input.actor.id, input.expectedVersion],
  );
  if (rows[0]?.new_version) return { followUpVersion: rows[0].new_version };
  return failFollowUp(rows[0], input.actor, (state) => ({ field: "follow_up", current: state.status ?? "", attempted: "completed" }));
}

/** Undo of Done: a completed follow-up goes back to pending. */
export async function reopenFollowUpRecord(input: { followUpId: string; actor: Actor; expectedVersion: string }): Promise<{ followUpVersion: string }> {
  const rows = await query<FollowDiag & { new_version: string | null }>(
    `with ${followDiag("$1", "$2")},
    reopened as (
      update follow_ups
      set status = 'pending', completed_at = null, completed_by = null
      where id = $1::uuid and status = 'completed' and updated_at = $4::timestamptz and exists (select 1 from own)
      returning lead_id, due_at, updated_at::text as version
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
      select lead_id, $2::uuid, 'follow_up_scheduled', due_at::text, 'Completion undone' from reopened
      returning id
    )
    select ${FOLLOW_DIAG_COLUMNS}, (select version from reopened) as new_version`,
    [input.followUpId, input.actor.id, input.actor.id, input.expectedVersion],
  );
  if (rows[0]?.new_version) return { followUpVersion: rows[0].new_version };
  return failFollowUp(rows[0], input.actor, (state) => ({ field: "follow_up", current: state.status ?? "", attempted: "pending" }));
}

/**
 * Moves a pending follow-up. Returns the time and note it had, so Undo can move it back with
 * `exactNote: true` (an empty note then means "no note", instead of "keep the current one").
 */
export async function rescheduleFollowUpRecord(input: {
  followUpId: string;
  dueAt: string;
  note: string;
  exactNote?: boolean;
  actor: Actor;
  expectedVersion: string;
}): Promise<{ followUpVersion: string; previous: { dueAt: string; note: string } }> {
  const rows = await query<FollowDiag & { new_version: string | null }>(
    `with ${followDiag("$1", "$2")},
    moved as (
      update follow_ups
      set due_at = $5::timestamptz,
          note = case when $7::boolean then left(btrim($6), 2000) else left(btrim(coalesce(nullif($6, ''), note)), 2000) end
      where id = $1::uuid and status = 'pending' and updated_at = $4::timestamptz and exists (select 1 from own)
      returning id, lead_id, updated_at::text as version
    ),
    logged as (
      insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
      select cur.lead_id, $2::uuid, 'follow_up_rescheduled', cur.due_at, $5::timestamptz::text, nullif(btrim($6), '')
      from cur
      where exists (select 1 from moved)
      returning id
    )
    select ${FOLLOW_DIAG_COLUMNS}, (select version from moved) as new_version`,
    [input.followUpId, input.actor.id, input.actor.id, input.expectedVersion, input.dueAt, input.note, input.exactNote === true],
  );
  const row = rows[0];
  if (row?.new_version) return { followUpVersion: row.new_version, previous: { dueAt: row.due_at ?? "", note: row.note ?? "" } };
  return failFollowUp(row, input.actor, (state) => ({ field: "due_at", current: state.status === "pending" ? state.due_at ?? "" : state.status ?? "", attempted: input.dueAt }));
}

/**
 * Marks a lead qualified (a person's judgement that the enquiry is serious). Qualifying again after a clear restores it
 * and is logged as such. Only a completed enquiry can be qualified.
 */
export async function qualifyLeadRecord(input: {
  leadId: string;
  actor: Actor;
  note: string;
  expectedVersion: string;
}): Promise<{ outcome: "missing" | "incomplete" | "noop" | "restore" | "saved"; version: string | null }> {
  const { leadId, actor, note, expectedVersion } = input;
  const saved = await query<Diag & { updated: string | null; restored: boolean | null; new_version: string | null; form_complete: boolean | null }>(
    `with ${leadDiag("$1", "$2")},
     updated as (
       update leads set
         qualified_at = now(),
         first_qualified_at = coalesce(first_qualified_at, now()),
         qualified_by = $2::uuid,
         qualification_note = nullif(btrim($3), ''),
         qualification_revoked_at = null
       where id = $1::uuid
         and form_status = 'complete'
         and qualified_at is null
         and public.crm_can_edit($2::uuid, assigned_to, team_id)
         and updated_at = $4::timestamptz
       returning id, updated_at::text as version
     ),
     logged as (
       insert into lead_activities (lead_id, actor_user_id, activity_type, note)
       select updated.id, $2::uuid,
         case when l.first_qualified_at < now() then 'qualification_restored'::activity_type else 'lead_qualified'::activity_type end,
         nullif(btrim($3), '')
       from updated join leads l on l.id = updated.id
       returning activity_type::text
     )
     select ${DIAG_COLUMNS},
       (select id::text from updated) as updated,
       (select activity_type = 'qualification_restored' from logged) as restored,
       (select version from updated) as new_version,
       (select form_status = 'complete' from leads where id = $1::uuid) as form_complete`,
    [leadId, actor.id, note, expectedVersion],
  );
  const result = saved[0];
  if (result?.updated) return { outcome: result.restored ? "restore" : "saved", version: result.new_version };
  if (!result?.found) throw new CrmWriteError("Lead not found.");
  const denied = denial(result, actor);
  if (denied) throw denied;
  if (result.qualified) return { outcome: "noop", version: result.current_version };
  if (!result.form_complete) return { outcome: "incomplete", version: null };
  return failLead(result, actor, leadId, expectedVersion, (state) => ({
    field: "qualification",
    current: state.qualified ? "qualified" : "not qualified",
    attempted: "qualified",
  }));
}

export async function clearQualificationRecord(input: {
  leadId: string;
  actor: Actor;
  note: string;
  expectedVersion: string;
}): Promise<{ outcome: "missing" | "cleared"; version: string | null }> {
  const { leadId, actor, note, expectedVersion } = input;
  const rows = await query<Diag & { updated: string | null; new_version: string | null }>(
    `with ${leadDiag("$1", "$2")},
     updated as (
       update leads
       set qualified_at = null, qualification_revoked_at = now()
       where id = $1::uuid
         and qualified_at is not null
         and public.crm_can_edit($4::uuid, assigned_to, team_id)
         and updated_at = $5::timestamptz
       returning id, updated_at::text as version
     ),
     logged as (
       insert into lead_activities (lead_id, actor_user_id, activity_type, note)
       select id, $2::uuid, 'qualification_cleared', nullif(btrim($3), '')
       from updated
       returning id
     )
     select ${DIAG_COLUMNS}, (select id::text from updated) as updated, (select version from updated) as new_version`,
    [leadId, actor.id, note, actor.id, expectedVersion],
  );
  const row = rows[0];
  if (row?.updated) return { outcome: "cleared", version: row.new_version };
  if (!row?.found) throw new CrmWriteError("Lead not found.");
  const denied = denial(row, actor);
  if (denied) throw denied;
  if (!row.qualified) return { outcome: "missing", version: row.current_version };
  return failLead(row, actor, leadId, expectedVersion, (state) => ({
    field: "qualification",
    current: state.qualified ? "qualified" : "not qualified",
    attempted: "not qualified",
  }));
}

/**
 * Records money received and marks the case enrolled (won). One payment per case until the fee ledger replaces this.
 */
export async function recordPaymentRecord(input: {
  leadId: string;
  actor: Actor;
  expectedVersion: string;
  amountRaw: string;
  referenceRaw: string;
  paidAt: string | null;
}): Promise<{ outcome: "missing" | "incomplete" | "recorded" | "amount" | "reference" | "date" | "saved"; version: string | null }> {
  const { actor, expectedVersion } = input;
  const amount = parseInrAmount(input.amountRaw);
  if (amount === null) return { outcome: "amount", version: null };
  const reference = paymentReference(input.referenceRaw);
  if (!reference) return { outcome: "reference", version: null };
  const paidAt = input.paidAt ? new Date(input.paidAt) : null;
  if (!paidAt || Number.isNaN(paidAt.getTime()) || paidAt.getTime() > Date.now()) return { outcome: "date", version: null };
  const saved = await query<Diag & { updated: string | null; new_version: string | null; form_complete: boolean | null }>(
    `with ${leadDiag("$1", "$5")},
     updated as (
       update leads set
         revenue_received = $2::numeric,
         revenue_currency = 'INR',
         paid_at = $3::timestamptz,
         transaction_reference = $4,
         won_by = $5::uuid,
         status = 'won',
         closed_at = coalesce(closed_at, $3::timestamptz)
       where id = $1::uuid
         and form_status = 'complete'
         and revenue_received is null
         and public.crm_can_edit($5::uuid, assigned_to, team_id)
         and updated_at = $6::timestamptz
       returning id, updated_at::text as version
     ),
     logged as (
       insert into lead_activities (lead_id, actor_user_id, activity_type, new_value)
       select id, $5::uuid, 'payment_recorded', $2::text from updated
       returning id
     ),
     won_log as (
       insert into lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value)
       select updated.id, $5::uuid, 'deal_won', cur.status, 'won'
       from updated join cur on cur.id = updated.id
       where cur.status is distinct from 'won'
       returning id
     )
     select ${DIAG_COLUMNS}, (select id::text from updated) as updated, (select version from updated) as new_version,
       (select form_status = 'complete' from leads where id = $1::uuid) as form_complete`,
    [input.leadId, amount, paidAt.toISOString(), reference, actor.id, expectedVersion],
  );
  const result = saved[0];
  if (result?.updated) return { outcome: "saved", version: result.new_version };
  if (!result?.found) throw new CrmWriteError("Lead not found.");
  const denied = denial(result, actor);
  if (denied) throw denied;
  if (result.paid) return { outcome: "recorded", version: null };
  if (!result.form_complete) return { outcome: "incomplete", version: null };
  return failLead(result, actor, input.leadId, expectedVersion, (state) => ({ field: "status", current: state.status ?? "", attempted: "won" }));
}

/**
 * EduVert: record the review of a contact conflict (migration 0016). Never merges anything. Refused, as "not found", for a
 * conflict on a case the actor may not edit.
 */
export async function resolveConflictRecord(input: { conflictId: string; actor: Actor; decision: "same_person" | "different_people"; note: string }): Promise<"resolved" | "already" | "not_found" | "invalid"> {
  const rows = await query<{ o_outcome: "resolved" | "already" | "not_found" | "invalid" }>(
    `select o_outcome from crm_resolve_conflict($1::uuid, $2::uuid, $3, $4)`,
    [input.actor.id, input.conflictId, input.decision, input.note],
  );
  return rows[0]?.o_outcome ?? "not_found";
}
