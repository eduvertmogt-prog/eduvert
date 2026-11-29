import { Suspense } from "react";
import { connection } from "next/server";
import { Inbox } from "lucide-react";
import { HeldList } from "@/components/admin/held-list";
import { EmptyState, Page, PageHeader, SectionLabel, SkeletonLines } from "@/components/admin/ui";
import { WORKSPACE_NAME } from "@/components/admin/workspace-switcher";
import { requireProfile } from "@/lib/crm/auth";
import { heldEnquiries } from "@/lib/db/held";

/** Website enquiries the CRM could not file as received (for the workspace team's manager and Founders). */
export default function ReviewPage() {
  return (
    <Page width="reading">
      <Suspense fallback={<SkeletonLines />}>
        <Review />
      </Suspense>
    </Page>
  );
}

async function Review() {
  await connection();
  const profile = await requireProfile();
  const workspace = profile.workspace ?? "";
  const { open, recent, allowed } = workspace ? await heldEnquiries(profile.id, workspace) : { open: [], recent: [], allowed: false };
  return (
    <>
      <PageHeader icon={Inbox} title="Needs correction" meta={`${WORKSPACE_NAME[workspace] ?? workspace} website enquiries the CRM could not file as received`} />
      {!allowed ? (
        <EmptyState title="Only the team’s manager can see this">Website enquiries that need correcting are shown to the workspace team’s manager and to Founders.</EmptyState>
      ) : (
        <>
          <SectionLabel count={open.length} tone={open.length ? "warn" : "neutral"}>Waiting</SectionLabel>
          {open.length === 0 ? <EmptyState>Nothing is waiting. Every website enquiry was filed.</EmptyState> : <HeldList items={open} team={workspace} />}
          {recent.length ? (
            <>
              <SectionLabel count={recent.length}>Handled in the last 14 days</SectionLabel>
              <HeldList items={recent} team={workspace} />
            </>
          ) : null}
        </>
      )}
    </>
  );
}
