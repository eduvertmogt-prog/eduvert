import { Suspense } from "react";
import { connection } from "next/server";
import { Workflow } from "lucide-react";
import { BackButton } from "@/components/admin/back-button";
import { ProgrammeEditor, StageEditor } from "@/components/admin/pipeline-settings";
import { ErrorState, Page, PageHeader, SkeletonLines } from "@/components/admin/ui";
import { requirePermission } from "@/lib/crm/auth";
import { programmeCatalogue, teamStages } from "@/lib/db/catalogue";

/** Settings → Stages and courses. Founders only (admin.team); anyone else is sent back to Today. */
export default function PipelinePage() {
  return (
    <Page width="reading">
      <div className="flex min-h-11 items-center px-1">
        <BackButton fallback="/admin/settings" label="Settings" />
      </div>
      <PageHeader title="Stages and courses" icon={Workflow} meta="Founders only. Each workspace has its own stages and its own list. Every change is recorded." />
      <Suspense fallback={<SkeletonLines count={8} />}>
        <Pipeline />
      </Suspense>
    </Page>
  );
}

async function Pipeline() {
  await connection();
  await requirePermission("admin.team");
  const loaded = await Promise.all([teamStages(), programmeCatalogue()]).catch(() => null);
  if (!loaded) return <ErrorState retryHref="/admin/settings/pipeline">Stages and courses could not be loaded.</ErrorState>;
  const [stages, catalogue] = loaded;
  return (
    <div className="pb-6">
      {Object.entries(stages).map(([team, list]) => (
        <StageEditor key={team} team={team} stages={list} />
      ))}
      {["dm", "sa"].map((team) => (
        <ProgrammeEditor key={team} team={team} catalogue={catalogue} />
      ))}
    </div>
  );
}
