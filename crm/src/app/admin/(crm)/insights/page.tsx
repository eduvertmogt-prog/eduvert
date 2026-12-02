import { Suspense } from "react";
import { ChartColumn } from "lucide-react";
import { connection } from "next/server";
import { BackButton } from "@/components/admin/back-button";
import { ErrorState, Page, PageHeader, SectionLabel, Segmented, SkeletonLines } from "@/components/admin/ui";
import { requireProfile } from "@/lib/crm/auth";
import { pipelineReport, CURRENT_WORKSPACE, type MoneyTotals } from "@/lib/crm/data";
import { formatInr } from "@/lib/crm/labels";
import { qualificationRate } from "@/lib/crm/payment";
import { CHANNELS } from "@/lib/crm/programmes";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
import { Button } from "@/components/admin/button";
import { inputClass } from "@/components/admin/field";

type SearchParams = Promise<{ scope?: string; from?: string; to?: string }>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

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
  const { scope: rawScope, from: rawFrom, to: rawTo } = await searchParams;
  const scope = rawScope === "mine" ? "mine" : "all";
  const from = rawFrom && DATE.test(rawFrom) ? rawFrom : "";
  const to = rawTo && DATE.test(rawTo) ? rawTo : "";
  const profile = await requireProfile();
  // Without insights.team the server returns the person's own figures whichever scope is asked for.
  const pipeline = await pipelineReport(scope, profile.id, CURRENT_WORKSPACE, { from, to });
  const team = pipeline.teamAllowed;
  const rate = qualificationRate(pipeline.completed, pipeline.qualified);
  const workspace = profile.workspace === "all" ? "Both teams" : WORKSPACE_NAME[profile.workspace ?? ""] ?? "";
  const period = from || to ? `received ${from ? `from ${from}` : ""}${from && to ? " " : ""}${to ? `to ${to}` : ""}` : "since the CRM started";
  const query = (next: Record<string, string>) => {
    const params = new URLSearchParams({ ...(scope === "mine" ? { scope: "mine" } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}), ...next });
    for (const [key, value] of [...params.entries()]) if (!value) params.delete(key);
    const text = params.toString();
    return `/admin/insights${text ? `?${text}` : ""}`;
  };
  const channel = new Map<string, string>(CHANNELS.map((item) => [item.value, item.label]));
  const fees = pipeline.fees;
  return (
    <>
      <PageHeader
        title="Insights"
        icon={ChartColumn}
        meta={`${workspace ? `${workspace} · ` : ""}${team && scope === "all" ? "all cases" : "your cases"} ${period}`}
        actions={
          !team ? undefined : <Segmented
            label="Scope"
            items={[
              { href: query({ scope: "" }), label: "All", active: scope === "all" },
              { href: query({ scope: "mine" }), label: "Mine", active: scope === "mine" },
            ]}
          />
        }
      />
      {/* A custom period (decision D37): a month is its first and last day. */}
      <form method="get" action="/admin/insights" className="flex flex-wrap items-end gap-2 border-b border-line px-4 py-3 lg:px-0" data-testid="insights-range">
        {scope === "mine" ? <input type="hidden" name="scope" value="mine" /> : null}
        <label className="grid gap-1 text-[13px] leading-[18px] font-semibold text-ink">
          From
          <input type="date" name="from" defaultValue={from} className={`${inputClass} w-auto font-normal`} />
        </label>
        <label className="grid gap-1 text-[13px] leading-[18px] font-semibold text-ink">
          To
          <input type="date" name="to" defaultValue={to} className={`${inputClass} w-auto font-normal`} />
        </label>
        <Button type="submit" variant="secondary">
          Show
        </Button>
        {from || to ? (
          <a href={query({ from: "", to: "" })} className="inline-flex min-h-11 items-center px-2 text-[14px] font-semibold text-ink-2 underline underline-offset-2">
            All time
          </a>
        ) : null}
      </form>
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
            <LedgerRow label="Qualified" value={String(pipeline.qualified)} note={rate ? `${rate} of cases. Qualified means they showed interest and the enquiry is genuine; a cleared qualification doesn’t count.` : null} />
            {pipeline.incomplete ? <LedgerRow label="Open and Incomplete" value={String(pipeline.incomplete)} note="Saved with a phone number only; the owner still has to add the name and email." /> : null}
          </ul>
          <Breakdown title="By stage" rows={pipeline.stages} />
          <SectionLabel>Fees: open and enrolled cases</SectionLabel>
          <MoneyRows money={fees.active} />
          {fees.noFee.cases > 0 ? (
            <ul className="divide-y divide-line border-b border-line">
              <LedgerRow
                label="Paid on cases with no agreed fee yet"
                value={formatInr(fees.noFee.received / 100)}
                note={`${fees.noFee.cases} ${fees.noFee.cases === 1 ? "case" : "cases"}. Counted above once its agreed fee is entered.`}
              />
            </ul>
          ) : null}
          {fees.closed.cases > 0 ? (
            <>
              <SectionLabel>Fees: closed without enrolling</SectionLabel>
              <MoneyRows money={fees.closed} closed />
            </>
          ) : null}
          <Breakdown title={profile.workspace === "sa" ? "By destination" : profile.workspace === "dm" ? "By course" : "By course or destination"} rows={pipeline.programmes} />
          <Breakdown title="By source" rows={pipeline.sources.map((row) => ({ ...row, label: channel.get(row.key) ?? row.label }))} />
          {pipeline.campaigns.length > 0 ? <Breakdown title="By campaign" rows={pipeline.campaigns.map((item) => ({ key: item.campaign, label: item.campaign, total: item.total }))} /> : null}
          <div className="grid gap-1.5 px-4 pt-6 pb-6 lg:px-0">
            <h2 className="t-section text-ink">What these numbers mean</h2>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-3">
              Figures cover the selected workspace and, if chosen, the cases received in that period. A stage count is where each case is now. Agreed is the agreed fee less
              discounts; Received is payments less refunds, not counting voided ones. Outstanding is what is still owed; Agreed minus Received always equals Outstanding minus
              any overpayment. Closed cases are kept apart so their unpaid balances don’t count as owed.
            </p>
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

function MoneyRows({ money, closed = false }: { money: MoneyTotals; closed?: boolean }) {
  return (
    <ul className="divide-y divide-line border-b border-line">
      <LedgerRow label="Cases with an agreed fee" value={String(money.cases)} />
      <LedgerRow label="Agreed" value={formatInr(money.agreed / 100)} note="Agreed fees less discounts." />
      <LedgerRow label="Received" value={formatInr(money.received / 100)} note="Token deposits and complete payments, less refunds. Voided payments don’t count." />
      <LedgerRow label={closed ? "Unpaid when closed" : "Outstanding"} value={formatInr(money.outstanding / 100)} />
      {money.overpaid > 0 ? <LedgerRow label="Paid beyond the agreed fee" value={formatInr(money.overpaid / 100)} /> : null}
    </ul>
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
