import { connection } from "next/server";
import { crmConfigured } from "@/lib/auth/server";
import { toCsv } from "@/lib/crm/csv";
import { currentProfile } from "@/lib/crm/auth";
import { exportLeads, stageLabels, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { canExportLeads } from "@/lib/crm/permissions";
import { TEAM_NAMES, statusLabel } from "@/lib/crm/labels";
import { feeTotals } from "@/lib/db/operations";

export async function GET() {
  await connection();
  if (!crmConfigured()) return new Response("This service is unavailable right now.", { status: 503 });
  const profile = await currentProfile();
  if (!profile) return new Response("Sign in required.", { status: 401 });
  if (!canExportLeads(profile)) return new Response("You can't export cases.", { status: 403 });

  // The database checks leads.export again and returns every case this person may see (no row limit), each at its access level.
  let rows: Awaited<ReturnType<typeof exportLeads>>;
  let stages: Map<string, string>;
  let fees: Awaited<ReturnType<typeof feeTotals>>;
  try {
    rows = await exportLeads(profile.id, CURRENT_WORKSPACE);
    stages = await stageLabels();
    fees = await feeTotals(profile.id, rows.map((row) => row.id));
  } catch {
    return new Response("The export could not be created.", { status: 500 });
  }

  const rupees = (paise: number | null | undefined) => (paise == null ? null : (paise / 100).toFixed(2));
  // Qualified counts only while it holds: a cleared qualification is not exported as qualified (decision Q12).
  const header = [
    "Reference", "Name", "Phone", "Team", "Course or destination", "Intake", "Stage", "Phase", "Incomplete", "Likely duplicate", "Assigned to", "Source",
    "UTM source", "UTM medium", "UTM campaign", "UTM content", "UTM term", "CTA", "Landing page", "Received", "Last contacted", "Reached", "Qualified",
    "Agreed fee INR", "Discounts INR", "Paid INR", "Refunds INR", "Balance INR", "Next follow-up", "Close reason",
  ];
  const csv = toCsv([
    header,
    ...rows.map((lead) => {
      const fee = fees.get(lead.id);
      return [
        lead.reference,
        lead.full_name,
        lead.whatsapp_number,
        TEAM_NAMES[lead.team_id] ?? lead.team_id,
        lead.program_label,
        lead.intake,
        stages.get(`${lead.team_id}:${lead.stage_key}`) ?? lead.stage_key,
        statusLabel(lead.status),
        lead.incomplete ? "yes" : "",
        lead.likely_duplicate ? "yes" : "",
        lead.assignee_name,
        lead.source,
        lead.utm_source,
        lead.utm_medium,
        lead.utm_campaign,
        lead.utm_content,
        lead.utm_term,
        lead.cta_source,
        lead.landing_page_url,
        lead.created_at,
        lead.last_contacted_at,
        lead.reached_at,
        lead.qualified_at,
        rupees(fee?.agreed),
        fee ? rupees(fee.discounts) : null,
        fee ? rupees(fee.paid) : null,
        fee ? rupees(fee.refunds) : null,
        rupees(fee?.balance),
        lead.next_follow_up_at,
        lead.lost_reason,
      ];
    }),
  ]);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"eduvert-cases.csv\"",
      "Cache-Control": "no-store",
    },
  });
}
