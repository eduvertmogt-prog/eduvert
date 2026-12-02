import { query } from "@/lib/db/client";
import { siteHealth, type QueueHealth, type SiteHealth } from "@/lib/crm/health";

export { siteHealth, type QueueHealth, type SiteHealth };


/**
 * Website enquiries held for correction (intake_held) and the websites' delivery health (website_queue_status).
 * Every read is limited in SQL to what the person may review: their workspace's team, with team.assign.
 */
export type HeldEnquiry = {
  id: string;
  site: string;
  submissionId: string;
  receivedAt: string;
  status: "open" | "filed" | "discarded";
  problems: { field: string; message: string }[];
  raw: Record<string, unknown>;
  leadId: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  events: { at: string; kind: string; actor: string | null; detail: unknown }[];
};

/** Held enquiries of the teams in this workspace that the viewer may review (a team, or "all" for each of their teams). */
export async function heldEnquiries(viewerId: string, workspace: string): Promise<{ open: HeldEnquiry[]; recent: HeldEnquiry[]; allowed: boolean }> {
  const rows = await query<{ allowed: boolean; held: unknown }>(
    `with t as (
       select id from teams where ($2 = 'all' and crm_in_team($1::uuid, id)) or id = $2
     )
     select exists (select 1 from t where crm_can_review_held($1::uuid, t.id)) as allowed,
       coalesce((
         select json_agg(json_build_object(
           'id', h.id::text, 'site', h.site, 'submissionId', h.submission_id::text, 'receivedAt', h.received_at, 'status', h.status,
           'problems', h.problems, 'raw', h.raw, 'leadId', h.lead_id::text, 'resolvedBy', p.name, 'resolvedAt', h.resolved_at,
           'resolutionNote', h.resolution_note,
           'events', (select json_agg(json_build_object('at', e.at, 'kind', e.kind, 'actor', ep.name, 'detail', e.detail) order by e.at)
                      from intake_held_events e left join profiles ep on ep.id = e.actor where e.held_id = h.id)
         ) order by h.received_at desc)
         from intake_held h left join profiles p on p.id = h.resolved_by
         where h.team_id in (select id from t) and crm_can_review_held($1::uuid, h.team_id)
           and (h.status = 'open' or h.resolved_at > now() - interval '14 days')
       ), '[]'::json) as held`,
    [viewerId, workspace],
  );
  const all = ((rows[0]?.held as HeldEnquiry[] | null) ?? []).map((item) => ({ ...item, events: item.events ?? [] }));
  return { open: all.filter((item) => item.status === "open"), recent: all.filter((item) => item.status !== "open"), allowed: rows[0]?.allowed === true };
}

export type TeamNotice = { team: string; held: number; canReview: boolean; health: SiteHealth };

/**
 * For each team of the current workspace (one, or both in the combined workspace): its website's delivery health and how
 * many of its enquiries wait for correction. Only people who may review a team's held enquiries (its Managers and the
 * Founders) get that team's notices.
 */
export async function workspaceNotices(viewerId: string): Promise<{ workspace: string | null; teams: TeamNotice[] }> {
  const rows = await query<{ workspace: string | null; team: string | null; can_review: boolean; held: number; queue: QueueHealth | null }>(
    `with w as (select crm_workspace($1::uuid) as ws),
       t as (select tm.id from teams tm, w where (w.ws = 'all' and crm_in_team($1::uuid, tm.id)) or tm.id = w.ws)
     select (select ws from w) as workspace, t.id as team,
       crm_can_review_held($1::uuid, t.id) as can_review,
       (select count(*)::int from intake_held h where h.team_id = t.id and h.status = 'open') as held,
       (select json_build_object('site', s.site, 'reportedAt', s.reported_at, 'pending', s.pending, 'oldestPendingAt', s.oldest_pending_at,
          'rejected', s.rejected, 'lastError', s.last_error) from website_queue_status s where s.site = t.id) as queue
     from t order by t.id`,
    [viewerId],
  );
  const workspace = rows[0]?.workspace ?? null;
  return {
    workspace,
    teams: rows
      .filter((row) => row.team && row.can_review)
      .map((row) => ({ team: String(row.team), held: Number(row.held ?? 0), canReview: true, health: siteHealth(String(row.team), row.queue) })),
  };
}

/** Every website's health, for Settings (Founders and Managers). */
export async function websiteHealth(): Promise<SiteHealth[]> {
  const rows = await query<{ team: string; queue: QueueHealth | null }>(
    `select t.id as team, (select json_build_object('site', s.site, 'reportedAt', s.reported_at, 'pending', s.pending, 'oldestPendingAt', s.oldest_pending_at,
        'rejected', s.rejected, 'lastError', s.last_error) from website_queue_status s where s.site = t.id) as queue
     from teams t order by t.sort, t.id`,
  );
  return rows.map((row) => siteHealth(row.team, row.queue));
}

export async function fileHeldRecord(actorId: string, heldId: string, corrected: Record<string, unknown>) {
  const rows = await query<{ o_outcome: string; o_lead: string | null; o_reference: string | null }>(
    `select o_outcome, o_lead::text, o_reference from crm_file_held($1::uuid, $2::uuid, $3::jsonb)`,
    [actorId, heldId, JSON.stringify(corrected)],
  );
  return { outcome: rows[0]?.o_outcome ?? "not_found", leadId: rows[0]?.o_lead ?? null, reference: rows[0]?.o_reference ?? null };
}

export async function discardHeldRecord(actorId: string, heldId: string, reason: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_discard_held($1::uuid, $2::uuid, $3) as outcome`, [actorId, heldId, reason]);
  return rows[0]?.outcome ?? "not_found";
}
