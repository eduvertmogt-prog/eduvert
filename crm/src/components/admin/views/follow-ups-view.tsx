import { ScrollMemory } from "@/components/admin/scroll-memory";
import Link from "next/link";
import { Button } from "@/components/admin/button";
import { FollowUpList, type FollowItem } from "@/components/admin/follow-up-list";
import { CalendarClock } from "lucide-react";
import { EmptyState, ErrorState, PageHeader, SectionLabel, Segmented, StageTag } from "@/components/admin/ui";
import type { FollowUpRow, followUpBoard } from "@/lib/crm/data";
import { ago, dueSentence, dueShort } from "@/lib/crm/present";
import { canEditLead, type PermissionHolder } from "@/lib/crm/rules";
import { buildFromQuery } from "@/lib/crm/source";
import { TEAM_SHORT } from "@/lib/crm/labels";

export type Board = Awaited<ReturnType<typeof followUpBoard>>;

type BoardViewer = Pick<PermissionHolder, "id" | "permissions">;

function toItem(row: FollowUpRow, now: Date, viewer: BoardViewer, mine: boolean, stages: Board["stages"] = {}, showTeam = false): FollowItem {
  return {
    id: row.id,
    version: row.version,
    // Changing a follow-up needs the lead in full (its version and note) and the right to change the lead.
    canEdit: row.access === "full" && canEditLead(viewer, row.lead_assigned_to),
    leadOwner: row.lead_owner_name,
    leadId: row.lead_id,
    leadVersion: row.lead_version,
    name: row.full_name,
    // In the combined workspace each follow-up names its team (decision Q01).
    programme: showTeam ? [TEAM_SHORT[row.team_id], row.programme].filter(Boolean).join(" · ") : row.programme,
    note: row.note,
    owner: row.assignee_name ?? "Unclaimed queue",
    status: row.lead_status,
    stageLabel: row.stage_label,
    stageKey: row.stage_key,
    stages: stages[row.team_id] ?? [],
    whatsapp: row.whatsapp_number,
    due: dueShort(row.due_at, now),
    dueFull: dueSentence(row.due_at, now),
    hideOwner: mine,
  };
}

/**
 * Overdue, Later today, Upcoming, then Completed (collapsed). A section with nothing in it is not drawn at all, and a
 * heading takes its urgency colour only because it has something in it.
 */
export function BoardView({ board, mine, viewer, showTeam = false }: { board: Board; mine: boolean; viewer: BoardViewer; showTeam?: boolean }) {
  const now = new Date(board.now);
  const fromQuery = buildFromQuery("followups", { scope: mine ? "mine" : "all" });
  const pendingTotal = board.overdue.length + board.today.length + board.upcomingTotal;
  const href = mine ? "/admin/follow-ups?scope=mine" : "/admin/follow-ups";
  return (
    <>
      <ScrollMemory />
      <PageHeader
        title="Follow-ups"
        icon={CalendarClock}
        meta={board.error ? undefined : `${pendingTotal} pending · times in IST`}
        actions={
          <Segmented
            label="Scope"
            items={[
              { href: "/admin/follow-ups", label: "All", active: !mine },
              { href: "/admin/follow-ups?scope=mine", label: "Mine", active: mine },
            ]}
          />
        }
      />
      {board.error ? <ErrorState retryHref={href}>{board.error}</ErrorState> : null}
      {!board.error && pendingTotal === 0 ? (
        <EmptyState
          title={mine ? "You have no follow-ups scheduled" : "No follow-ups scheduled"}
          action={
            <Button href="/admin/leads?view=new" variant="secondary">
              Open leads to call
            </Button>
          }
        >
          Schedule one from a lead, or when you log a call.
        </EmptyState>
      ) : null}
      {board.overdue.length > 0 ? (
        <section aria-label="Overdue">
          <SectionLabel tone="danger" count={board.overdue.length}>
            Overdue
          </SectionLabel>
          <FollowUpList fromQuery={fromQuery} items={board.overdue.map((row) => toItem(row, now, viewer, mine, board.stages, showTeam))} />
        </section>
      ) : null}
      {board.today.length > 0 ? (
        <section aria-label="Later today">
          <SectionLabel tone="warn" count={board.today.length}>
            Later today
          </SectionLabel>
          <FollowUpList fromQuery={fromQuery} items={board.today.map((row) => toItem(row, now, viewer, mine, board.stages, showTeam))} />
        </section>
      ) : null}
      {board.upcoming.length > 0 ? (
        <section aria-label="Upcoming">
          <SectionLabel count={board.upcomingTotal}>Upcoming</SectionLabel>
          <FollowUpList fromQuery={fromQuery} items={board.upcoming.map((row) => toItem(row, now, viewer, mine, board.stages, showTeam))} />
          {board.upcomingTotal > board.upcoming.length ? (
            <p className="px-4 py-2 text-[13px] leading-[18px] text-ink-3 lg:px-0">Showing the next {board.upcoming.length}. Later ones appear as their dates get closer.</p>
          ) : null}
        </section>
      ) : null}
      {board.completed.length > 0 ? (
        <details className="group mt-4 lg:mt-6">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 lg:px-0">
            <h2 className="t-section text-ink">
              Completed in the last 7 days<span className="ml-1.5 font-medium text-ink-3 tabular-nums">{board.completed.length}</span>
            </h2>
            <span className="text-[13px] leading-[18px] font-medium text-ink-2 group-open:hidden">Show</span>
            <span className="hidden text-[13px] leading-[18px] font-medium text-ink-2 group-open:inline">Hide</span>
          </summary>
          <ul className="mt-1 divide-y divide-line border-b border-line">
            {board.completed.map((row) => (
              <li key={row.id}>
                <Link href={`/admin/leads/${row.lead_id}?${fromQuery}`} className="flex min-h-[52px] items-center justify-between gap-3 px-4 py-2 active:bg-rail lg:px-0 lg:hover:bg-rail">
                  <span className="min-w-0">
                    <span className="block truncate text-[15px] leading-[22px] text-ink-2 lg:text-[14px] lg:leading-5">{row.full_name}</span>
                    <span className="flex min-w-0 items-center gap-2 text-[12px] leading-4 text-ink-3">
                      <StageTag status={row.lead_status} />
                      <span className="truncate">{[row.assignee_name ?? "Unclaimed queue", row.note].filter(Boolean).join(" · ")}</span>
                    </span>
                  </span>
                  <span className="t-meta shrink-0 text-ink-3">Done {ago(row.completed_at, now)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

/** Title row, a section heading, and 76px rows with the check circle on the left and three trailing targets. */
export function BoardSkeleton() {
  return (
    <div aria-busy="true">
      <PageHeader title="Follow-ups" icon={CalendarClock} meta={<span className="crm-skeleton inline-block h-3 w-24 rounded-sm bg-pressed align-middle" />} />
      <div className="flex min-h-10 items-center px-4 pt-4 lg:px-0 lg:pt-6" aria-hidden="true">
        <span className="crm-skeleton block h-3.5 w-24 rounded-sm bg-pressed" />
      </div>
      <ul aria-hidden="true" className="crm-skeleton divide-y divide-line border-b border-line bg-card">
        {Array.from({ length: 6 }, (_, index) => (
          <li key={index} className="flex min-h-[76px] items-center pr-1 pl-1">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center">
              <div className="h-6 w-6 rounded-full bg-pressed" />
            </div>
            <div className="grid min-w-0 flex-1 gap-1.5 pl-1">
              <div className="h-3.5 w-2/5 rounded-sm bg-pressed" />
              <div className="h-3 w-3/5 rounded-sm bg-pressed" />
              <div className="h-3 w-1/3 rounded-sm bg-pressed" />
            </div>
            <div className="h-11 w-11 shrink-0" />
            <div className="flex h-11 w-11 shrink-0 items-center justify-center">
              <div className="h-5 w-5 rounded-sm bg-pressed" />
            </div>
            <div className="flex h-11 w-11 shrink-0 items-center justify-center">
              <div className="h-5 w-5 rounded-sm bg-pressed" />
            </div>
          </li>
        ))}
      </ul>
      <p className="sr-only" role="status">
        Loading follow-ups…
      </p>
    </div>
  );
}
