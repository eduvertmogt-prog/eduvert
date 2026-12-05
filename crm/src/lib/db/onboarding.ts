import { query } from "@/lib/db/client";

/*
 * Guided-tour state, one row per person (db/migrations/0010_crm_onboarding.sql). Only ever read or written for the
 * signed-in person's own id. No lead data.
 */

export type TourRecord = { status: "completed" | "dismissed"; version: number } | null;

export async function tourRecord(profileId: string): Promise<TourRecord> {
  const rows = await query<{ tour_status: "completed" | "dismissed"; tour_version: number }>(
    `select tour_status, tour_version from crm_onboarding where profile_id = $1::uuid`,
    [profileId],
  );
  return rows[0] ? { status: rows[0].tour_status, version: Number(rows[0].tour_version) } : null;
}

export async function saveTourRecord(profileId: string, status: "completed" | "dismissed", version: number): Promise<void> {
  await query(
    `insert into crm_onboarding (profile_id, tour_version, tour_status) values ($1::uuid, $2, $3)
     on conflict (profile_id) do update set tour_version = excluded.tour_version, tour_status = excluded.tour_status, updated_at = now()`,
    [profileId, version, status],
  );
}

/** The CRM-wide default case limit per team for Counsellors; null = no limit. */
export async function associateCapacity(): Promise<number | null> {
  const rows = await query<{ cap: number | null }>(`select associate_capacity as cap from crm_settings where id = 1`);
  return rows[0]?.cap == null ? null : Number(rows[0].cap);
}

/** Saves the person's workspace (a team, or "all"); "forbidden" for one they cannot use. */
export async function setWorkspaceRecord(userId: string, team: string): Promise<"saved" | "forbidden"> {
  const rows = await query<{ outcome: "saved" | "forbidden" }>(`select crm_set_workspace($1::uuid, $2) as outcome`, [userId, team]);
  return rows[0]?.outcome ?? "forbidden";
}
