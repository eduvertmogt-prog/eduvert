import { Suspense } from "react";
import { connection } from "next/server";
import { HomeSkeleton, HomeView } from "@/components/admin/views/home-view";
import { worksAcrossTeams } from "@/lib/crm/rules";
import { Page } from "@/components/admin/ui";
import { requireProfile, viewerIdForRead } from "@/lib/crm/auth";
import { dashboardData } from "@/lib/crm/data";

type SearchParams = Promise<{ scope?: string }>;

export default function HomePage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Page width="wide">
      <Suspense fallback={<HomeSkeleton />}>
        <Home searchParams={searchParams} />
      </Suspense>
    </Page>
  );
}

async function Home({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { scope: rawScope } = await searchParams;
  const scope = rawScope === "mine" ? "mine" : "all";
  // Visibility is resolved inside the query from the session's user id, so the profile check and the query run together.
  const viewerId = await viewerIdForRead();
  const [profile, data] = await Promise.all([requireProfile(), dashboardData(scope, viewerId)]);
  return <HomeView data={data} mine={scope === "mine"} profileId={profile.id} canClaim={profile.permissions.includes("leads.claim")} showTeam={worksAcrossTeams(profile)} />;
}
