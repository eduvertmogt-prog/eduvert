import { ScrollMemory } from "@/components/admin/scroll-memory";
import { Download } from "lucide-react";
import { Button } from "@/components/admin/button";
import { LeadRow } from "@/components/admin/lead-row";
import { LeadTable } from "@/components/admin/lead-table";
import { ProvideTeam, ResultsFrame, SortButton } from "@/components/admin/leads-toolbar";
import { EmptyState, ErrorState, List, SkeletonRows } from "@/components/admin/ui";
import { LEAD_PAGE_SIZE, type LeadFilters, type listLeads } from "@/lib/crm/data";
import { can, type PermissionHolder } from "@/lib/crm/rules";
import { NewEnquiryButton } from "@/components/admin/new-enquiry";
import { IncomingCallButton } from "@/components/admin/incoming-call";
import { buildFromQuery } from "@/lib/crm/source";
import type { Catalogue } from "@/lib/crm/programmes";

export type LeadResults = Awaited<ReturnType<typeof listLeads>>;

const SORT_LABEL: Record<string, string> = { newest: "Newest first", oldest: "Oldest first", followup: "Follow-up due soonest", updated: "Recently updated" };

/** The list's own URL, with any of its filters overridden. Used for the pager, sorting and the "clear" actions. */
function listHref(filters: Required<LeadFilters>, override: Partial<Record<keyof LeadFilters, string>> = {}): string {
  const merged = { ...filters, ...override };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(merged)) {
    if (!value || key === "page" || (key === "view" && value === "all") || (key === "sort" && value === "newest")) continue;
    params.set(key, value);
  }
  if (Number(merged.page) > 1) params.set("page", String(merged.page));
  const query = params.toString();
  return query ? `/admin/leads?${query}` : "/admin/leads";
}

export function LeadResultsView({
  result,
  filters,
  viewer,
  now,
  basePath,
  entryTeams = [],
  catalogue = {},
  showTeam = false,
}: {
  result: LeadResults;
  filters: Required<LeadFilters>;
  viewer: PermissionHolder;
  now: Date;
  basePath?: string;
  /** The teams this person may add enquiries to by hand from this workspace (none: no New enquiry button). */
  entryTeams?: string[];
  /** Each team's courses or destinations, for New enquiry. */
  catalogue?: Catalogue;
  /** The combined workspace: each row names its team (decision Q01). */
  showTeam?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(result.total / LEAD_PAGE_SIZE));
  const page = Math.min(result.page, pages);
  const start = result.total === 0 ? 0 : (page - 1) * LEAD_PAGE_SIZE + 1;
  const end = Math.min(result.total, page * LEAD_PAGE_SIZE);
  const hrefFor = (target: number) => listHref(filters, { page: String(target) });
  // The list the user came from travels in each link, so the lead page can later offer the next lead in it.
  const fromQuery = buildFromQuery("leads", { filters: { ...filters, page: String(page) } });
  const hasOtherFilters = Boolean(filters.status || filters.stage || filters.assigned || filters.from || filters.to || filters.view !== "all");

  return (
    <ResultsFrame>
      <ScrollMemory />
      {/* The owner filter is offered only to people who can see team leads; for anyone else it could only narrow to their own. */}
      <ProvideTeam team={can(viewer, "team.view_summary") ? result.team : []} crmTeams={result.stages} />
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 lg:min-h-10 lg:px-0">
        {/* A div, not a p: the sort button brings a sheet (a dialog) with it. Only the count text is a live region. */}
        <div className="text-[13px] leading-[18px] text-ink-2 tabular-nums">
          {result.error ? null : result.total === 0 ? (
            <span role="status">No leads</span>
          ) : (
            <>
              <span role="status">
                {start}–{end} of {result.total}
              </span>{" "}
              · <SortButton label={SORT_LABEL[filters.sort]} />
            </>
          )}
        </div>
        <div className="-mr-3 flex items-center gap-1">
          <NewEnquiryButton teams={entryTeams} catalogue={catalogue} />
          {can(viewer, "pool.view") || can(viewer, "team.view_summary") ? <IncomingCallButton canClaim={can(viewer, "leads.claim")} /> : null}
          {can(viewer, "leads.export") ? (
            <Button href="/admin/export" variant="quiet" size="s">
              <Download aria-hidden="true" className="h-4 w-4" />
              Export CSV
            </Button>
          ) : null}
        </div>
      </div>
      {result.error ? <ErrorState retryHref={hrefFor(page)}>{result.error}</ErrorState> : null}
      {!result.error && result.rows.length === 0 ? (
        filters.q ? (
          <EmptyState
            title={`No leads match “${filters.q}”`}
            action={
              <div className="flex flex-wrap gap-2">
                <Button href={listHref(filters, { q: "" })} variant="secondary">
                  Clear search
                </Button>
                {hasOtherFilters ? (
                  <Button href="/admin/leads" variant="quiet">
                    Clear all filters
                  </Button>
                ) : null}
              </div>
            }
          >
            Check the spelling, or search by phone number or course name.
          </EmptyState>
        ) : hasOtherFilters ? (
          <EmptyState
            title="No leads match these filters"
            action={
              <Button href="/admin/leads" variant="secondary">
                Clear filters
              </Button>
            }
          >
            Remove a filter to see more.
          </EmptyState>
        ) : (
          <EmptyState title="No leads yet">New enquiries from the website appear here.</EmptyState>
        )
      ) : null}
      {result.rows.length > 0 ? (
        <>
          <div className="lg:hidden">
            <List inset>
              {result.rows.map((lead) => (
                <LeadRow key={lead.id} lead={lead} now={now} basePath={basePath} fromQuery={fromQuery} canClaim={can(viewer, "leads.claim")} showTeam={showTeam} />
              ))}
            </List>
          </div>
          <div className="hidden lg:block">
            <LeadTable rows={result.rows} now={now} fromQuery={fromQuery} sort={filters.sort} sortHref={(sort) => listHref(filters, { sort, page: "1" })} canClaim={can(viewer, "leads.claim")} showTeam={showTeam} />
          </div>
        </>
      ) : null}
      {pages > 1 ? (
        <nav aria-label="Pages" className="grid min-h-16 grid-cols-[1fr_auto_1fr] items-center gap-2 border-t border-line px-4 py-3 lg:flex lg:min-h-14 lg:justify-start lg:gap-4 lg:border-t-0 lg:px-0">
          {page > 1 ? (
            <Button href={hrefFor(page - 1)} variant="secondary" className="justify-self-start">
              Previous
            </Button>
          ) : (
            <span />
          )}
          <span className="text-[13px] leading-[18px] text-ink-2 tabular-nums">
            Page {page} of {pages}
          </span>
          {page < pages ? (
            <Button href={hrefFor(page + 1)} variant="secondary" className="justify-self-end">
              Next
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </ResultsFrame>
  );
}

/** 44px count line, then rows at the real row height. The desktop table keeps its header so the frame does not jump. */
export function LeadsSkeleton() {
  return (
    <div aria-busy="true">
      <div className="flex min-h-11 items-center px-4 lg:min-h-10 lg:px-0">
        <span className="crm-skeleton h-3 w-28 rounded-sm bg-pressed" />
      </div>
      <div className="lg:hidden">
        <SkeletonRows count={8} />
      </div>
      <div className="hidden lg:block">
        <div className="crm-skeleton">
          <div className="h-9 border-y border-line bg-wash" />
          {Array.from({ length: 10 }, (_, index) => (
            <div key={index} className="flex h-11 items-center gap-4 border-b border-line px-3">
              <span className="h-3.5 w-1/4 rounded-sm bg-pressed" />
              <span className="h-3.5 w-1/6 rounded-sm bg-pressed" />
              <span className="h-3.5 w-1/6 rounded-sm bg-pressed" />
            </div>
          ))}
        </div>
      </div>
      <p className="sr-only" role="status">
        Loading leads…
      </p>
    </div>
  );
}
