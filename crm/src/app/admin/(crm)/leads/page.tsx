import { Suspense } from "react";
import { Users } from "lucide-react";
import { connection } from "next/server";
import { LeadsFilterProvider, LeadsToolbar, LeadsToolbarFallback } from "@/components/admin/leads-toolbar";
import { LeadResultsView, LeadsSkeleton } from "@/components/admin/views/leads-view";
import { can } from "@/lib/crm/rules";
import { Page, PageHeader } from "@/components/admin/ui";
import { requireProfile, viewerIdForRead } from "@/lib/crm/auth";
import { LEAD_PAGE_SIZE, listLeads, normaliseLeadFilters, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { programmeCatalogue } from "@/lib/db/catalogue";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function LeadsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <LeadsFilterProvider>
      <Page width="table">
        <PageHeader title="Leads" sticky={false} icon={Users} toolbar>
          <Suspense fallback={<LeadsToolbarFallback />}>
            <LeadsToolbar />
          </Suspense>
        </PageHeader>
        <Suspense fallback={<LeadsSkeleton />}>
          <LeadResults searchParams={searchParams} />
        </Suspense>
      </Page>
    </LeadsFilterProvider>
  );
}

async function LeadResults({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const filters = normaliseLeadFilters(await searchParams);
  // Visibility is resolved inside the query from the session's user id, so the profile check and the query run together.
  const viewerId = await viewerIdForRead();
  const [profile, result, catalogue] = await Promise.all([requireProfile(), listLeads(filters, viewerId, CURRENT_WORKSPACE), programmeCatalogue().catch(() => ({}))]);
  // A page past the end (an old link, a shrinking list) shows the last page instead of an empty range.
  const pages = Math.max(1, Math.ceil(result.total / LEAD_PAGE_SIZE));
  const clamped =
    !result.error && result.total > 0 && result.rows.length === 0 && result.page > pages
      ? await listLeads({ ...filters, page: String(pages) }, profile.id, CURRENT_WORKSPACE)
      : result;
  // New enquiries go to the current team; in the combined workspace the sheet asks which of the person's teams.
  const mayEnter = can(profile, "leads.claim") || can(profile, "team.edit");
  const entryTeams = !mayEnter || !profile.workspace ? [] : profile.workspace === "all" ? profile.workspaces.filter((item) => item !== "all") : [profile.workspace];
  return <LeadResultsView result={clamped} filters={filters} viewer={{ id: profile.id, role: profile.role, permissions: profile.permissions }} entryTeams={entryTeams} catalogue={catalogue} showTeam={profile.workspace === "all"} now={new Date()} />;
}
