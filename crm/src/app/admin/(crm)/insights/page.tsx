import { Suspense } from "react";
import { ChartColumn } from "lucide-react";
import { connection } from "next/server";
import { BackButton } from "@/components/admin/back-button";
import { ErrorState, Page, PageHeader, SectionLabel, Segmented, SkeletonLines } from "@/components/admin/ui";
import { requireProfile } from "@/lib/crm/auth";
import { pipelineReport, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { formatInr } from "@/lib/crm/labels";
import { qualificationRate } from "@/lib/crm/payment";
import { CHANNELS } from "@/lib/crm/programmes";
import { WORKSPACE_NAME } from "@/components/admin/workspace-switcher";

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
  const workspace = WORKSPACE_NAME[profile.workspace ?? ""] ?? "";
  const channel = new Map<string, string>(CHANNELS.map((item) => [item.value, item.label]));
  const fees = pipeline.fees;
  return (
    <>
      <PageHeader
        title="Insights"
        icon={ChartColumn}
        meta={`${workspace ? `${workspace} · ` : ""}${team && scope === "all" ? "all cases since the CRM started" : "your cases since the CRM started"}`}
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
          {/* One figure per row, right-aligned and tabular. */}
          <ul className="divide-y divide-line border-b border-line">
            <li className="flex min-h-[72px] items-center justify-between gap-4 px-4 lg:px-0">
              <span className="t-body text-ink-2">Cases</span>
              <span className="t-numeral">{pipeline.completed}</span>
            </li>
            <LedgerRow label="Open" value={String(pipeline.open)} />
            <LedgerRow label="Enrolled" value={String(pipeline.enrolled)} />
            <LedgerRow label="Closed without enrolling" value={String(pipeline.closed)} />
            <LedgerRow label="Qualified at least once" value={String(pipeline.qualified)} note={rate ? `${rate} of cases. What “qualified” means is still to be agreed per team.` : null} />
          </ul>
          <Breakdown title="By stage" rows={pipeline.stages} />
          <SectionLabel>Fees</SectionLabel>
          <ul className="divide-y divide-line border-b border-line">
            <LedgerRow label="Cases with an agreed fee" value={String(fees.cases)} />
            <LedgerRow label="Agreed" value={formatInr(fees.agreed / 100)} />
            <LedgerRow label="Received" value={formatInr(fees.received / 100)} note="Deposits and instalments recorded, not counting voided payments." />
            <LedgerRow label="Outstanding" value={formatInr(fees.outstanding / 100)} />
          </ul>
          <Breakdown title={profile.workspace === "sa" ? "By destination" : "By course"} rows={pipeline.programmes} />
          <Breakdown title="By source" rows={pipeline.sources.map((row) => ({ ...row, label: channel.get(row.key) ?? row.label }))} />
          {pipeline.campaigns.length > 0 ? <Breakdown title="By campaign" rows={pipeline.campaigns.map((item) => ({ key: item.campaign, label: item.campaign, total: item.total }))} /> : null}
          <div className="grid gap-1.5 px-4 pt-6 pb-6 lg:px-0">
            <h2 className="t-section text-ink">What these numbers mean</h2>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-3">Figures cover the selected workspace only. A stage count is where each case is now. Received is money recorded on the case’s Fees ledger; Outstanding adds up the unpaid balance of cases that have an agreed fee.</p>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-3">Source is how the enquiry reached EduVert: the website’s UTM source, or the channel entered for a call or walk-in.</p>
          </div>
        </>
      )}
    </>
  );
}

function Breakdown({ title, rows }: { title: string; rows: { key: string; label: string; total: number }[] }) {
  if (!rows.length) return null;
  return (
    <>
      <SectionLabel>{title}</SectionLabel>
      <ul className="divide-y divide-line border-b border-line">
        {rows.map((row) => (
          <li key={row.key || row.label} className="flex min-h-[52px] items-center justify-between gap-4 px-4 lg:px-0">
            <span className="t-body min-w-0 truncate text-ink-2">{row.label}</span>
            <span className="shrink-0 text-[15px] leading-5 font-semibold tabular-nums lg:text-[14px]">{row.total}</span>
          </li>
        ))}
      </ul>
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
      <PageHeader title="Insights" icon={ChartColumn} meta="Loading…" />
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
