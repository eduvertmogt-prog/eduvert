import { Suspense } from "react";
import { ChartColumn } from "lucide-react";
import { connection } from "next/server";
import { BackButton } from "@/components/admin/back-button";
import { ErrorState, Page, PageHeader, SectionLabel, Segmented, SkeletonLines } from "@/components/admin/ui";
import { requireProfile } from "@/lib/crm/auth";
import { pipelineReport, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { formatInr } from "@/lib/crm/labels";
import { qualificationRate } from "@/lib/crm/payment";

type SearchParams = Promise<{ scope?: string }>;

export default function InsightsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Page width="reading">
      {/* Reached from More on a phone, so there is a way back to it. The rail lists Insights directly on a desktop. */}
      <div className="flex min-h-11 items-center px-1 lg:hidden">
        <BackButton fallback="/admin/settings" label="More" />
      </div>
      <Suspense fallback={<InsightsSkeleton />}>
        <Insights searchParams={searchParams} />
      </Suspense>
    </Page>
  );
}

async function Insights({ searchParams }: { searchParams: SearchParams }) {
  await connection();
  const { scope: rawScope } = await searchParams;
  const scope = rawScope === "mine" ? "mine" : "all";
  const profile = await requireProfile();
  // Without insights.team the server returns the person's own figures whichever scope is asked for.
  const pipeline = await pipelineReport(scope, profile.id, CURRENT_WORKSPACE);
  const team = pipeline.teamAllowed;
  const rate = qualificationRate(pipeline.completed, pipeline.qualified);
  return (
    <>
      <PageHeader
        title="Insights"
        icon={ChartColumn}
        meta={team ? "All-time pipeline totals" : "All-time totals for your leads"}
        actions={
          !team ? undefined : <Segmented
            label="Scope"
            items={[
              { href: "/admin/insights", label: "All", active: scope === "all" },
              { href: "/admin/insights?scope=mine", label: "Mine", active: scope === "mine" },
            ]}
          />
        }
      />
      {pipeline.error ? (
        <ErrorState retryHref={scope === "mine" ? "/admin/insights?scope=mine" : "/admin/insights"}>{pipeline.error}</ErrorState>
      ) : (
        <>
          {/* The pipeline as a ledger: one figure per row, right-aligned and tabular. */}
          <ul className="divide-y divide-line border-b border-line">
            <li className="flex min-h-[72px] items-center justify-between gap-4 px-4 lg:px-0">
              <span className="t-body text-ink-2">Completed enquiries</span>
              <span className="t-numeral">{pipeline.completed}</span>
            </li>
            <LedgerRow label="Qualified" value={String(pipeline.qualified)} note={rate ? `${rate} of completed enquiries` : null} />
            <LedgerRow label="Paying clients" value={String(pipeline.paying)} />
            <LedgerRow label="Revenue received" value={formatInr(pipeline.revenue)} />
            <LedgerRow label="Marked won" value={String(pipeline.won)} />
          </ul>
          {pipeline.campaigns.length > 0 ? (
            <>
              <SectionLabel>Completed enquiries by campaign</SectionLabel>
              <ul className="divide-y divide-line border-b border-line">
                {pipeline.campaigns.map((item) => (
                  <li key={item.campaign} className="flex min-h-[52px] items-center justify-between gap-4 px-4 lg:px-0">
                    <span className="t-body min-w-0 truncate text-ink-2">{item.campaign}</span>
                    <span className="shrink-0 text-[15px] leading-5 font-semibold tabular-nums lg:text-[14px]">{item.total}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="grid gap-1.5 px-4 pt-6 pb-6 lg:px-0">
            <h2 className="t-section text-ink">What these numbers mean</h2>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-3">Each row is counted on its own from the same enquiries; a row is not a part of the one above it. Qualified counts a lead the team has qualified at least once. Revenue is money recorded as received, not a fee quoted. Marked won counts cases that reached an enrolled stage.</p>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-3">These are totals since the CRM started, not today’s counts. Ad spend isn’t connected, so cost per qualified lead isn’t shown.</p>
          </div>
        </>
      )}
    </>
  );
}

function LedgerRow({ label, value, note }: { label: string; value: string; note?: string | null }) {
  return (
    <li className="px-4 lg:px-0">
      <div className="flex min-h-[52px] items-center justify-between gap-4">
        <span className="t-body text-ink-2">{label}</span>
        <span className="text-[15px] leading-5 font-semibold tabular-nums lg:text-[14px]">{value}</span>
      </div>
      {note ? <p className="-mt-2 pb-2.5 text-[12px] leading-4 font-medium text-ink-3">{note}</p> : null}
    </li>
  );
}

/** Header, then the ledger at its real row heights (a 72px first row, 52px rows), then the campaign heading and rows. */
function InsightsSkeleton() {
  return (
    <div aria-busy="true">
      <PageHeader title="Insights" icon={ChartColumn} meta="All-time pipeline totals" />
      <SkeletonLines count={5} first={72} />
      <div className="flex min-h-10 items-center px-4 pt-4 lg:px-0 lg:pt-6" aria-hidden="true">
        <span className="crm-skeleton block h-3.5 w-48 rounded-sm bg-pressed" />
      </div>
      <SkeletonLines count={3} />
      <p className="sr-only" role="status">
        Loading insights…
      </p>
    </div>
  );
}
