import { Suspense } from "react";
import { connection } from "next/server";
import { Inbox } from "lucide-react";
import { HeldList } from "@/components/admin/held-list";
import { EmptyState, Page, PageHeader, SectionLabel, SkeletonLines } from "@/components/admin/ui";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
import { requireProfile } from "@/lib/crm/auth";
import { programmeCatalogue } from "@/lib/db/catalogue";
import { heldEnquiries } from "@/lib/db/held";

/**
 * Website enquiries the CRM could not file as received, for the team's Managers and the Founders. In the combined
 * workspace both teams' are listed, each labelled with its team.
 */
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
  const [{ open, recent, allowed }, catalogue] = await Promise.all([
    workspace ? heldEnquiries(profile.id, workspace) : Promise.resolve({ open: [], recent: [], allowed: false }),
    programmeCatalogue().catch(() => ({})),
  ]);
  const founder = profile.permissions.includes("admin.team");
  const where = workspace === "all" ? "Both teams’" : `${WORKSPACE_NAME[workspace] ?? workspace}`;
  return (
    <>
      <PageHeader icon={Inbox} title="Needs correction" meta={`${where} website enquiries the CRM could not file as received`} />
      {!allowed ? (
        <EmptyState title="Only the team’s Managers can see this">Website enquiries that need correcting are shown to the team’s Managers and to Founders.</EmptyState>
      ) : (
        <>
          <SectionLabel count={open.length} tone={open.length ? "warn" : "neutral"}>Waiting</SectionLabel>
          {open.length === 0 ? <EmptyState>Nothing is waiting. Every website enquiry was filed.</EmptyState> : <HeldList items={open} catalogue={catalogue} founder={founder} />}
          {recent.length ? (
            <>
              <SectionLabel count={recent.length}>Handled in the last 14 days</SectionLabel>
              <HeldList items={recent} catalogue={catalogue} founder={founder} />
            </>
          ) : null}
        </>
      )}
    </>
  );
}
