import { Suspense } from "react";
import { connection } from "next/server";
import { UsersRound } from "lucide-react";
import { BackButton } from "@/components/admin/back-button";
import { TeamPermissions } from "@/components/admin/team-settings";
import { ErrorState, Page, PageHeader, SkeletonLines } from "@/components/admin/ui";
import { requirePermission } from "@/lib/crm/auth";
import { teamAdminData } from "@/lib/db/admin";
import { pendingRequestsFor } from "@/lib/db/ownership";

/** Settings → Team & Permissions. Founders only (admin.team); anyone else is sent back to Today. */
export default function TeamPage() {
  return (
    <Page width="reading">
      <div className="flex min-h-11 items-center px-1">
        <BackButton fallback="/admin/settings" label="Settings" />
      </div>
      <PageHeader title="Team & Permissions" icon={UsersRound} meta="Founders only. Every change applies on the person’s next action and is recorded." />
      <Suspense fallback={<SkeletonLines count={8} />}>
        <Team />
      </Suspense>
    </Page>
  );
}

async function Team() {
  await connection();
  const profile = await requirePermission("admin.team");
  const loaded = await Promise.all([teamAdminData(), pendingRequestsFor(profile.id)]).catch(() => null);
  if (!loaded) return <ErrorState retryHref="/admin/settings/team">Team & Permissions could not be loaded.</ErrorState>;
  return <TeamPermissions data={loaded[0]} requests={loaded[1]} selfId={profile.id} />;
}
