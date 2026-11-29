import { Suspense } from "react";
import { Users } from "lucide-react";
import { connection } from "next/server";
import { LeadsFilterProvider, LeadsToolbar, LeadsToolbarFallback } from "@/components/admin/leads-toolbar";
import { LeadResultsView, LeadsSkeleton } from "@/components/admin/views/leads-view";
import { can, worksAcrossTeams } from "@/lib/crm/rules";
import { Page, PageHeader } from "@/components/admin/ui";
import { requireProfile, viewerIdForRead } from "@/lib/crm/auth";
import { LEAD_PAGE_SIZE, listLeads, normaliseLeadFilters } from "@/lib/crm/data";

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
  const [profile, result] = await Promise.all([requireProfile(), listLeads(filters, viewerId)]);
  // A page past the end (an old link, a shrinking list) shows the last page instead of an empty range.
  const pages = Math.max(1, Math.ceil(result.total / LEAD_PAGE_SIZE));
  const clamped =
    !result.error && result.total > 0 && result.rows.length === 0 && result.page > pages
      ? await listLeads({ ...filters, page: String(pages) }, profile.id)
      : result;
  return <LeadResultsView result={clamped} filters={filters} viewer={{ id: profile.id, role: profile.role, permissions: profile.permissions }} showTeam={worksAcrossTeams(profile)} entryTeams={can(profile, "leads.claim") || can(profile, "team.edit") ? profile.teams ?? ["dm", "sa"] : []} now={new Date()} />;
}
