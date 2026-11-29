import { Suspense } from "react";
import { connection } from "next/server";
import { CalendarRange } from "lucide-react";
import { BatchManager, LiveClassManager } from "@/components/admin/schedule-manager";
import { EmptyState, Page, PageHeader, SectionLabel, SkeletonLines } from "@/components/admin/ui";
import { WORKSPACE_NAME } from "@/components/admin/workspace-switcher";
import { requireProfile } from "@/lib/crm/auth";
import { teamOperations } from "@/lib/db/operations";

/**
 * The workspace team's batches (seats, waitlist) and live-class sessions. This is what the website's batch schedule,
 * intake banner and live-class booking read, so seats left are always counted, never typed in.
 */
export default function SchedulePage() {
  return (
    <Page width="reading">
      <Suspense fallback={<SkeletonLines />}>
        <Schedule />
      </Suspense>
    </Page>
  );
}

async function Schedule() {
  await connection();
  const profile = await requireProfile();
  const workspace = profile.workspace ?? "";
  const { allowed, batches, liveClasses } = workspace ? await teamOperations(profile.id, workspace) : { allowed: false, batches: [], liveClasses: [] };
  const name = WORKSPACE_NAME[workspace] ?? workspace;
  return (
    <>
      <PageHeader icon={CalendarRange} title="Batches and live classes" meta={`${name}: what the website shows, with real seats`} />
      {!allowed ? (
        <EmptyState title="Only the team’s manager can change this">Batches and live classes are managed by the workspace team’s manager and by Founders. Counsellors seat students from the case page.</EmptyState>
      ) : (
        <>
          <SectionLabel count={batches.length}>Batches</SectionLabel>
          <BatchManager team={workspace} batches={batches} />
          {workspace === "dm" || liveClasses.length ? (
            <>
              <SectionLabel count={liveClasses.length}>Live classes</SectionLabel>
              <LiveClassManager team={workspace} sessions={liveClasses} />
            </>
          ) : null}
        </>
      )}
    </>
  );
}
