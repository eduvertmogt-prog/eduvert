import { connection } from "next/server";
import { crmConfigured } from "@/lib/auth/server";
import { toCsv } from "@/lib/crm/csv";
import { currentProfile } from "@/lib/crm/auth";
import { exportLeads, stageLabels, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { canExportLeads } from "@/lib/crm/permissions";
import { TEAM_NAMES } from "@/lib/crm/labels";

export async function GET() {
  await connection();
  if (!crmConfigured()) return new Response("This service is unavailable right now.", { status: 503 });
  const profile = await currentProfile();
  if (!profile) return new Response("Sign in required.", { status: 401 });
  if (!canExportLeads(profile)) return new Response("You can't export leads.", { status: 403 });

  // The database checks leads.export again and returns only leads this person may see, each at its access level.
  let rows: Awaited<ReturnType<typeof exportLeads>>;
  let stages: Map<string, string>;
  try {
    rows = await exportLeads(profile.id, CURRENT_WORKSPACE);
    stages = await stageLabels();
  } catch {
    return new Response("The export could not be created.", { status: 500 });
  }

  const header = ["Name", "WhatsApp", "Team", "Programme or destination", "Intake", "Stage", "Needs review", "Status", "Form status", "Quality", "Assigned to", "Source", "UTM source", "UTM medium", "UTM campaign", "UTM content", "UTM term", "CTA", "Landing page", "Created", "Completed", "Last contacted", "Reached", "Qualified", "Received revenue INR", "Paid on", "Payment reference", "Next follow-up", "Deal value", "Lost reason", "Reference"];
  const csv = toCsv([
    header,
    ...rows.map((lead) => [
      lead.full_name,
      lead.whatsapp_number,
      TEAM_NAMES[lead.team_id] ?? lead.team_id,
      lead.program_label,
      lead.intake,
      stages.get(`${lead.team_id}:${lead.stage_key}`) ?? lead.stage_key,
      lead.needs_review ? "yes" : "",
      lead.status,
      lead.form_status,
      lead.lead_quality,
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
      lead.completed_at,
      lead.last_contacted_at,
      lead.reached_at,
      lead.first_qualified_at,
      lead.revenue_received,
      lead.paid_at,
      lead.transaction_reference,
      lead.next_follow_up_at,
      lead.deal_value,
      lead.lost_reason,
      lead.reference,
    ]),
  ]);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": "attachment; filename=\"eduvert-leads.csv\"",
      "Cache-Control": "no-store",
    },
  });
}
