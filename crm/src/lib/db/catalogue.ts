import { query } from "@/lib/db/client";
import type { Catalogue, Programme } from "@/lib/crm/programmes";

/*
 * Lists a team owns and Founders edit: its stages (pipeline_stages), its courses or destinations (crm_programmes) and its
 * reasons for closing a case (crm_close_reasons). Every change is a database function that checks the actor is a Founder
 * (admin.team) and writes Change history (migrations 0011, 0012).
 */

export async function programmeCatalogue(): Promise<Catalogue> {
  const rows = await query<{ team_id: string; slug: string; kind: string; label: string; active: boolean }>(
    `select team_id, slug, kind, label, active from crm_programmes order by team_id, position, label`,
  );
  const out: Catalogue = {};
  for (const row of rows) {
    (out[row.team_id] ??= []).push({ slug: row.slug, kind: row.kind === "destination" ? "destination" : "course", label: row.label, active: row.active } satisfies Programme);
  }
  return out;
}

/** An active course or destination of a team, or null. */
export async function programmeFor(team: string, slug: string): Promise<Programme | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return null;
  const rows = await query<{ slug: string; kind: string; label: string }>(
    `select slug, kind, label from crm_programmes where team_id = $1 and slug = $2 and active`,
    [team, slug],
  );
  const row = rows[0];
  return row ? { slug: row.slug, kind: row.kind === "destination" ? "destination" : "course", label: row.label, active: true } : null;
}

export type CloseReasons = Record<string, string[]>;

/** Each team's active reasons for closing a case without enrolment, in order. */
export async function closeReasons(): Promise<CloseReasons> {
  const rows = await query<{ team_id: string; reason: string }>(`select team_id, reason from crm_close_reasons where active order by team_id, position`);
  const out: CloseReasons = {};
  for (const row of rows) (out[row.team_id] ??= []).push(row.reason);
  return out;
}

export type StageRow = { key: string; label: string; phase: string; position: number; active: boolean; systemRole: "initial" | "attempted" | null; cases: number };

/** A team's stages for the Settings editor, with how many cases are in each. */
export async function teamStages(): Promise<Record<string, StageRow[]>> {
  const rows = await query<{ team_id: string; key: string; label: string; phase: string; position: number; active: boolean; system_role: string | null; cases: number }>(
    `select s.team_id, s.key, s.label, s.phase::text as phase, s.position, s.active, s.system_role,
       (select count(*)::int from leads l where l.team_id = s.team_id and l.stage_key = s.key) as cases
     from pipeline_stages s order by s.team_id, s.position`,
  );
  const out: Record<string, StageRow[]> = {};
  for (const row of rows) {
    (out[row.team_id] ??= []).push({
      key: row.key,
      label: row.label,
      phase: row.phase,
      position: Number(row.position),
      active: row.active,
      systemRole: row.system_role === "initial" || row.system_role === "attempted" ? row.system_role : null,
      cases: Number(row.cases),
    });
  }
  return out;
}

export async function addStageRecord(actorId: string, team: string, label: string, phase: string): Promise<string> {
  const rows = await query<{ o_outcome: string }>(`select o_outcome from crm_add_stage($1::uuid, $2, $3, $4::lead_status)`, [actorId, team, label, phase]);
  return rows[0]?.o_outcome ?? "invalid";
}

export async function renameStageRecord(actorId: string, team: string, key: string, label: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_rename_stage($1::uuid, $2, $3, $4) as outcome`, [actorId, team, key, label]);
  return rows[0]?.outcome ?? "invalid";
}

export async function setStageActiveRecord(actorId: string, team: string, key: string, active: boolean): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_set_stage_active($1::uuid, $2, $3, $4) as outcome`, [actorId, team, key, active]);
  return rows[0]?.outcome ?? "invalid";
}

export async function moveStageRecord(actorId: string, team: string, key: string, direction: "up" | "down"): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_move_stage($1::uuid, $2, $3, $4) as outcome`, [actorId, team, key, direction]);
  return rows[0]?.outcome ?? "invalid";
}

export async function addProgrammeRecord(actorId: string, team: string, slug: string, label: string): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_add_programme($1::uuid, $2, $3, $4) as outcome`, [actorId, team, slug, label]);
  return rows[0]?.outcome ?? "invalid";
}

export async function setProgrammeActiveRecord(actorId: string, team: string, slug: string, active: boolean): Promise<string> {
  const rows = await query<{ outcome: string }>(`select crm_set_programme_active($1::uuid, $2, $3, $4) as outcome`, [actorId, team, slug, active]);
  return rows[0]?.outcome ?? "invalid";
}
