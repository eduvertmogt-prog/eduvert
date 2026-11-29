import { query } from "@/lib/db/client";
import { localTestAuthEnabled } from "@/lib/db/local";
import type { TestIdentity } from "@/components/admin/local-test-sign-in";

const ROLE_LABEL: Record<string, string> = { founder: "Founder", sales_manager: "Manager", sales_associate: "Counsellor" };

/** LOCAL DEVELOPMENT ONLY: the seeded fictional staff (emails on the reserved .test domain). Empty unless enabled. */
export async function localTestIdentities(): Promise<TestIdentity[]> {
  if (!localTestAuthEnabled()) return [];
  try {
    const rows = await query<{ email: string; name: string; crm_role: string; teams: string | null }>(
      `select u.email, p.name, p.crm_role::text as crm_role,
              (select string_agg(t.name, ' + ' order by t.name) from profile_teams pt join teams t on t.id = pt.team_id
                where pt.profile_id = p.id) as teams
         from profiles p join auth_user u on u.id = p.id
        where p.is_active and u.email like '%@eduvert.test'
        order by p.crm_role, p.name`,
    );
    return rows.map((row) => ({ email: row.email, name: row.name, role: ROLE_LABEL[row.crm_role] ?? row.crm_role, teams: row.teams ?? "All teams" }));
  } catch {
    // Before the teams migration exists the query fails; fall back to names and roles only.
    const rows = await query<{ email: string; name: string; crm_role: string }>(
      `select u.email, p.name, p.crm_role::text as crm_role from profiles p join auth_user u on u.id = p.id
        where p.is_active and u.email like '%@eduvert.test' order by p.crm_role, p.name`,
    ).catch(() => []);
    return rows.map((row) => ({ email: row.email, name: row.name, role: ROLE_LABEL[row.crm_role] ?? row.crm_role, teams: "" }));
  }
}
