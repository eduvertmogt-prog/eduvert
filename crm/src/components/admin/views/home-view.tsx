import Link from "next/link";
import { ChevronRight, House } from "lucide-react";
import { LeadRow } from "@/components/admin/lead-row";
import { ScrollMemory } from "@/components/admin/scroll-memory";
import { Dot, EmptyState, ErrorState, List, PageHeader, Segmented, SkeletonRows } from "@/components/admin/ui";
import type { AttentionItem, AttentionReason, dashboardData } from "@/lib/crm/data";
import { dueShort, relativeAge, type Tone } from "@/lib/crm/present";
import { buildFromQuery } from "@/lib/crm/source";
import { CRM_TIME_ZONE } from "@/lib/crm/time";

export type HomeData = Awaited<ReturnType<typeof dashboardData>>;

/**
 * The queue, in the order the work happens. This is the order the data layer ranks leads in, and each lead appears in
 * exactly one group (its highest-priority reason):
 *   Overdue, No answer · no follow-up, Not yet called, Due today, No next step, Incomplete.
 * "No answer" stays second because Phase A makes its follow-up a required next step. "No next step" is the safety net:
 * a quiet lead with nothing scheduled always lands somewhere.
 */
const GROUPS: { reason: AttentionReason; label: string; summary: string; short: string; tone: Tone }[] = [
  { reason: "overdue", label: "Overdue", summary: "overdue", short: "overdue", tone: "danger" },
  { reason: "no_answer", label: "No answer · no follow-up", summary: "no answer", short: "no ans.", tone: "warn" },
  { reason: "uncontacted", label: "Not yet called", summary: "to call", short: "to call", tone: "warn" },
  { reason: "due_today", label: "Due today", summary: "due", short: "due", tone: "warn" },
  { reason: "no_next_step", label: "No next step", summary: "no next step", short: "no next", tone: "neutral" },
  { reason: "incomplete", label: "Incomplete", summary: "incomplete", short: "incompl.", tone: "neutral" },
];

const dateFormat = new Intl.DateTimeFormat("en-IN", { timeZone: CRM_TIME_ZONE, weekday: "short", day: "numeric", month: "short" });

const groupColour: Record<Tone, string> = { neutral: "text-ink", accent: "text-ink", ok: "text-ok", warn: "text-warn", danger: "text-danger" };

export function HomeView({ data, mine, profileId, canClaim = false, showTeam = false }: { data: HomeData; mine: boolean; profileId: string; canClaim?: boolean; showTeam?: boolean }) {
  const now = new Date(data.now);
  const shown = new Map<AttentionReason, AttentionItem[]>();
  for (const item of data.attention) shown.set(item.reason, [...(shown.get(item.reason) ?? []), item]);
  const fromQuery = buildFromQuery("home", { scope: mine ? "mine" : "all" });
  const summary = GROUPS.filter((group) => data.attentionCounts[group.reason] > 0);
  const firstQueued = GROUPS.map((group) => shown.get(group.reason)?.[0]?.lead.id).find(Boolean);

  return (
    <>
      <ScrollMemory />
      <PageHeader
        title="Today"
        icon={House}
        meta={dateFormat.format(now)}
        actions={
          <Segmented
            label="Scope"
            tour="scope"
            items={[
              { href: "/admin", label: "All", active: !mine },
              { href: "/admin?scope=mine", label: "Mine", active: mine },
            ]}
          />
        }
      />
      {data.error ? (
        <ErrorState retryHref={mine ? "/admin?scope=mine" : "/admin"}>{data.error}</ErrorState>
      ) : summary.length === 0 ? (
        <EmptyState title="Nothing to call">New enquiries and due follow-ups appear here.</EmptyState>
      ) : (
        <>
          {/* One line, not tiles: each number is the size of the group below it, and links to it. */}
          <nav aria-label="Queue summary" className="crm-scroll-x crm-fade-x flex min-h-11 items-center overflow-x-auto px-4 lg:px-0">
            {summary.map((group, index) => (
              <a key={group.reason} href={`#group-${group.reason}`} className="t-secondary inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm pr-1.5 text-ink-2 hover:text-ink">
                {group.reason === "uncontacted" ? <Dot /> : null}
                <span className={`font-semibold tabular-nums ${group.reason === "overdue" ? "text-danger" : "text-ink"}`}>{data.attentionCounts[group.reason]}</span>
                <span className="min-[380px]:hidden">{group.short}</span>
                <span className="hidden min-[380px]:inline">{group.summary}</span>
                {index < summary.length - 1 ? <span aria-hidden="true" className="text-ink-3">·</span> : null}
              </a>
            ))}
          </nav>
          {/* 8 within a group, 24 between groups: the first group sits close under the summary line. */}
          <div className="grid [&>section:first-child>div]:pt-3">
            {GROUPS.map((group) => {
              const items = shown.get(group.reason);
              if (!items?.length) return null;
              const total = data.attentionCounts[group.reason];
              const more = total - items.length;
              return (
                <section key={group.reason} id={`group-${group.reason}`} aria-labelledby={`heading-${group.reason}`} className="scroll-mt-16">
                  <div className="flex min-h-10 items-center px-4 pt-4 lg:px-0 lg:pt-6">
                    <h2 id={`heading-${group.reason}`} className={`t-section ${groupColour[group.tone]}`}>
                      {group.label}
                      <span className="ml-1.5 font-medium text-ink-3 tabular-nums">{total}</span>
                    </h2>
                  </div>
                  <List inset>
                    {items.map((item) => (
                      <LeadRow
                        key={item.lead.id}
                        lead={item.lead}
                        now={now}
                        context={reasonContext(item, now)}
                        fromQuery={fromQuery}
                        canClaim={canClaim}
                        showTeam={showTeam}
                        wide
                        // The tour's Today step points at the most urgent row, not the whole queue.
                        tour={item.lead.id === firstQueued ? "queue" : undefined}
                      />
                    ))}
                    {more > 0 ? (
                      <li>
                        <MoreLink href={moreHref(group.reason, mine, profileId)}>
                          See all {total} {group.label.toLowerCase()}
                        </MoreLink>
                      </li>
                    ) : null}
                  </List>
                </section>
              );
            })}
          </div>
        </>
      )}
    </>
  );
}

/** One phrase per state, short enough never to truncate: "Overdue 1d", "Today 5 pm", "No answer 23h", "Not called · 3h". */
function reasonContext(item: AttentionItem, now: Date): { text: string; tone: Tone } {
  if ((item.reason === "overdue" || item.reason === "due_today") && item.dueAt) return dueShort(item.dueAt, now);
  if (item.reason === "no_answer") return { text: `No answer ${relativeAge(item.lead.last_contacted_at, now)}`, tone: "warn" };
  if (item.reason === "uncontacted") {
    // Amber when new, red once it has waited more than a day.
    const received = item.lead.completed_at ?? item.lead.created_at;
    const late = now.getTime() - new Date(received).getTime() > 24 * 3600 * 1000;
    return { text: `${late ? "Waiting" : "Not called"} · ${relativeAge(received, now)}`, tone: late ? "danger" : "warn" };
  }
  if (item.reason === "no_next_step") {
    return item.lead.last_contacted_at
      ? { text: `Last touch ${relativeAge(item.lead.last_contacted_at, now)}`, tone: "neutral" }
      : { text: `Not called · ${relativeAge(item.lead.completed_at ?? item.lead.created_at, now)}`, tone: "warn" };
  }
  return { text: "Form incomplete", tone: "neutral" };
}

function moreHref(reason: AttentionReason, mine: boolean, profileId: string): string {
  const assigned = mine ? `&assigned=${profileId}` : "";
  if (reason === "uncontacted") return `/admin/leads?view=new${assigned}`;
  if (reason === "incomplete") return `/admin/leads?view=incomplete${assigned}`;
  if (reason === "no_answer") return `/admin/leads?view=no_answer${assigned}`;
  if (reason === "no_next_step") return `/admin/leads?view=no_next_step${assigned}`;
  return mine ? "/admin/follow-ups?scope=mine" : "/admin/follow-ups";
}

function MoreLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="flex min-h-12 items-center justify-between px-4 text-[14px] leading-5 font-medium text-ink hover:bg-rail active:bg-rail lg:px-0">
      <span>{children}</span>
      <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
    </Link>
  );
}

/** Title row (52px) with the All/Mine control's 44px slot, the one-line summary, then a group heading and rows at the real row height. */
export function HomeSkeleton() {
  return (
    <div aria-busy="true">
      <PageHeader
        title="Today"
        icon={House}
        meta={<span className="crm-skeleton inline-block h-3 w-20 rounded-sm bg-pressed align-middle" />}
        actions={<span aria-hidden="true" className="crm-skeleton block h-11 w-[6.75rem] rounded-lg bg-pressed" />}
      />
      <div className="px-4 lg:px-0" aria-hidden="true">
        <div className="crm-skeleton flex min-h-11 items-center">
          <span className="h-3.5 w-64 max-w-full rounded-sm bg-pressed" />
        </div>
      </div>
      <div className="flex min-h-10 items-center px-4 pt-3 lg:px-0" aria-hidden="true">
        <span className="crm-skeleton block h-3.5 w-24 rounded-sm bg-pressed" />
      </div>
      <SkeletonRows count={6} />
      <p className="sr-only" role="status">
        Loading today’s queue…
      </p>
    </div>
  );
}
