import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { BackButton } from "@/components/admin/back-button";
import { SourceBack } from "@/components/admin/source-back";
import { ErrorState } from "@/components/admin/ui";
import { LeadDetailView, LeadSkeleton } from "@/components/admin/views/lead-detail-view";
import { FollowWorkspace } from "@/components/admin/workspace-switcher";
import { requireProfile, viewerIdForRead } from "@/lib/crm/auth";
import { getLead } from "@/lib/crm/data";
import { parseSource } from "@/lib/crm/source";
import { caseOperations } from "@/lib/db/operations";

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function LeadDetailPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  return (
    <main id="crm-main" tabIndex={-1} className="mx-auto min-h-dvh w-full bg-card outline-none sm:max-w-[40rem] sm:border-x sm:border-line lg:relative lg:mx-0 lg:max-w-[78rem] lg:border-x-0 lg:px-8">
      <div className="crm-sticky-top sticky top-0 z-20 flex min-h-12 items-center border-b border-line bg-card px-1 pt-[env(safe-area-inset-top)] lg:static lg:-mx-8 lg:h-14 lg:px-8">
        <Suspense fallback={<BackButton fallback="/admin/leads" label="Leads" />}>
          <SourceBack />
        </Suspense>
      </div>
      <Suspense fallback={<LeadSkeleton />}>
        <LeadDetail params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function LeadDetail({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  await connection();
  const [{ id }, raw] = await Promise.all([params, searchParams]);
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first) query.set(key, first);
  }
  const source = parseSource(query);
  // The lead, its access level for this viewer and the list it was opened from are resolved in one statement.
  // A lead the viewer may not see is a 404, exactly like a lead that does not exist.
  const viewerId = await viewerIdForRead();
  const [profile, detail, ops] = await Promise.all([
    requireProfile(),
    getLead(id, viewerId, source ? { source, userId: viewerId } : null),
    // Fees and batches: returned only with full access (checked in SQL), drawn only on the full page.
    caseOperations(viewerId, id).catch(() => undefined),
  ]);
  if (detail.error) return <ErrorState retryHref={`/admin/leads/${id}`}>{detail.error}</ErrorState>;
  if (!detail.lead || detail.access === "none") notFound();
  return (
    <>
      {/* A case link opens in the case's own workspace. */}
      <FollowWorkspace team={detail.lead.team_id} current={profile.workspace} />
      <LeadDetailView detail={{ ...detail, lead: detail.lead }} profile={profile} now={new Date()} source={source} ops={detail.access === "full" ? ops : undefined} />
    </>
  );
}
