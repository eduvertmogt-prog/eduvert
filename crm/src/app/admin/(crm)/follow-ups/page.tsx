import { Suspense } from "react";
import { connection } from "next/server";
import { Page } from "@/components/admin/ui";
import { BoardSkeleton, BoardView } from "@/components/admin/views/follow-ups-view";
import { requireProfile, viewerIdForRead } from "@/lib/crm/auth";
import { followUpBoard, CURRENT_WORKSPACE } from "@/lib/crm/data";

type SearchParams = Promise<{ scope?: string }>;

export default function FollowUpsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Page width="wide">
      <Suspense fallback={<BoardSkeleton />}>
        <Board searchParams={searchParams} />
      </Suspense>
    </Page>
  );
}

async function Board({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { scope: rawScope } = await searchParams;
  const mine = rawScope === "mine";
  const viewerId = await viewerIdForRead();
  const [profile, board] = await Promise.all([requireProfile(), followUpBoard(mine ? "mine" : "all", viewerId, CURRENT_WORKSPACE)]);
  return <BoardView board={board} mine={mine} viewer={{ id: profile.id, permissions: profile.permissions }} showTeam={profile.workspace === "all"} />;
}
