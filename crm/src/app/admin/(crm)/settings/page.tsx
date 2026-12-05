import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { ChartColumn, ChevronRight, Compass, Inbox, Settings as SettingsIcon, UsersRound, Workflow } from "lucide-react";
import { ChangePasswordForm } from "@/components/admin/auth-forms";
import { SignOutButton } from "@/components/admin/sign-out-button";
import { RequestList } from "@/components/admin/team-settings";
import { Page, PageHeader, SectionLabel, SkeletonLines } from "@/components/admin/ui";
import { signOut } from "@/lib/crm/actions";
import { requireProfile } from "@/lib/crm/auth";
import { ROLE_LABEL } from "@/lib/crm/access";
import { can } from "@/lib/crm/rules";
import { pendingRequestsFor } from "@/lib/db/ownership";
import { associateCapacity } from "@/lib/db/onboarding";
import { websiteHealth, type SiteHealth } from "@/lib/db/held";
import { checklist } from "@/lib/crm/tour";
import { formatIst } from "@/lib/crm/time";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";

/**
 * "More" on a phone, "Settings" in the desktop rail: the same page, in the reading frame.
 * You, Insights (phone), Team and stages (Founders; Managers for their Counsellors), website connections (Founders and
 * Managers), then how the CRM works.
 */
export default function SettingsPage() {
  return (
    <Page width="reading">
      <PageHeader
        icon={SettingsIcon}
        title={
          <>
            <span className="lg:hidden">More</span>
            <span className="hidden lg:inline">Settings</span>
          </>
        }
      />
      <Suspense fallback={<MoreSkeleton />}>
        <Settings />
      </Suspense>
    </Page>
  );
}

async function Settings() {
  await connection();
  const profile = await requireProfile();
  const admin = can(profile, "admin.team");
  const manager = can(profile, "team.manage_counsellors");
  const assigner = can(profile, "team.assign");
  const [requests, capacity, health] = await Promise.all([
    assigner && !admin && !manager ? pendingRequestsFor(profile.id).catch(() => []) : Promise.resolve([]),
    associateCapacity().catch(() => 20),
    admin || assigner ? websiteHealth().catch(() => null) : Promise.resolve(null),
  ]);
  const steps = checklist({ role: profile.role, permissions: profile.permissions, capacity });

  return (
    <div className="pb-6">
      <SectionLabel>You</SectionLabel>
      <ul className="divide-y divide-line border-b border-line">
        <li className="flex min-h-[72px] items-center justify-between gap-3 px-4 py-2 lg:px-0">
          <div className="min-w-0">
            <p className="t-row truncate">{profile.name}</p>
            <p className="truncate text-[13px] leading-[18px] text-ink-3">{profile.email}</p>
            <p className="text-[12px] leading-4 font-medium text-ink-3">{ROLE_LABEL[profile.role]}</p>
          </div>
          <form action={signOut}>
            <SignOutButton />
          </form>
        </li>
        <li className="lg:hidden">
          <Link href="/admin/insights" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail">
            <ChartColumn aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
            <span className="t-body flex-1">Insights</span>
            <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
          </Link>
        </li>
        {assigner ? (
          <li>
            <Link href="/admin/review" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail lg:px-0 lg:hover:bg-rail">
              <Inbox aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
              <span className="t-body flex-1">Needs correction</span>
              <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
            </Link>
          </li>
        ) : null}
      </ul>

      <SectionLabel>Password</SectionLabel>
      <div className="border-b border-line px-4 py-4 lg:px-0">
        <ChangePasswordForm email={profile.email} />
      </div>

      <SectionLabel>Getting started</SectionLabel>
      <ul className="divide-y divide-line border-b border-line">
        <li>
          {/* Replay never changes anything: the tour only moves between screens and points at controls. */}
          <Link href="/admin?tour=start" data-tour="replay" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail lg:px-0 lg:hover:bg-rail">
            <Compass aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
            <span className="t-body flex-1">Replay the guided tour</span>
            <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
          </Link>
        </li>
      </ul>
      <ol className="divide-y divide-line border-b border-line" aria-label="First sign-in checklist">
        {steps.map((item, i) => (
          <li key={item.id} className="flex gap-3 px-4 py-3 lg:px-0">
            <span aria-hidden="true" className="w-4 shrink-0 text-[13px] leading-[18px] font-semibold text-ink-3 tabular-nums">
              {i + 1}
            </span>
            <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-2">{item.text}</p>
          </li>
        ))}
      </ol>

      {admin || manager ? (
        <>
          <SectionLabel>Team</SectionLabel>
          <ul className="divide-y divide-line border-b border-line">
            <li>
              <Link href="/admin/settings/team" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail lg:px-0 lg:hover:bg-rail">
                <UsersRound aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
                <span className="t-body flex-1">{admin ? "Team & Permissions" : "Your Counsellors"}</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
              </Link>
            </li>
            {admin ? (
              <li>
                <Link href="/admin/settings/pipeline" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail lg:px-0 lg:hover:bg-rail">
                  <Workflow aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
                  <span className="t-body flex-1">Stages and courses</span>
                  <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
                </Link>
              </li>
            ) : null}
          </ul>
        </>
      ) : null}

      {health ? (
        <>
          <SectionLabel>Website connections</SectionLabel>
          <WebsiteHealth sites={health} />
        </>
      ) : null}

      {assigner && !admin && !manager ? (
        <>
          <SectionLabel count={requests.length}>Reassignment requests</SectionLabel>
          <RequestList requests={requests} />
        </>
      ) : null}

      <SectionLabel>How this CRM works</SectionLabel>
      <ul className="divide-y divide-line border-b border-line">
        <Fact>Times are shown in India Standard Time.</Fact>
        <Fact>
          You work in the teams you belong to (Digital Marketing, Study Abroad or both). Someone in both can switch to a combined view of both teams, where every case
          shows its team.
        </Fact>
        <Fact>
          Every new enquiry starts at Not Contacted and arrives unclaimed in its team’s queue. Before claiming, Counsellors see only the enquiry ID, the course or
          destination and intake, where it came from and when; Managers and Founders also see the name. Claiming makes it yours: each case has one owner.
        </Fact>
        <Fact>
          A case can be changed by its owner, by the team’s Managers (except a case a Founder owns) and by Founders. Everything is recorded under the name of the person
          who did it; working on a case never changes who owns it.
        </Fact>
        <Fact>
          Counsellors can hold up to {capacity === null ? "any number of" : capacity} open cases in each team unless they have their own limit. To hand a case over,
          ask from the case page; a Manager or Founder decides, with a reason that is kept. A case released to the queue takes its follow-ups with it, for whoever claims
          it next.
        </Fact>
        <Fact>
          Logging “No answer” needs a follow-up time (it starts at 11 am on the next working day, Monday to Saturday) and moves a Not Contacted case to Contact
          Attempted. It never counts as having spoken to them.
        </Fact>
        <Fact>Saving a call result marks the case’s follow-ups that are due today or overdue as done. A follow-up on a later day stays open. Tapping Call or WhatsApp on its own changes nothing.</Fact>
        <Fact>
          A new follow-up goes to the case’s owner unless you choose someone else. It can’t be set in the past; to correct a wrong time, reschedule it. Today shows
          overdue follow-ups, unanswered calls, enquiries not yet called (red once they have waited 24 hours, nights and weekends included), what is due today, and
          open cases that have gone quiet with nothing scheduled.
        </Fact>
        <Fact>An enquiry saved with only a phone number is labelled Incomplete. Its owner adds the name and email to complete it.</Fact>
        <Fact>Likely Duplicate is a label: the details match another contact or case. Nothing is merged and nothing has to be decided.</Fact>
        <Fact>Qualified means they have shown interest and the enquiry is genuine. Clearing it removes the case from the qualified counts; the history stays.</Fact>
        <Fact>
          Closing a case without enrolment needs a reason from your team’s list. Follow-ups that are overdue when it closes are cancelled, and later ones are cancelled
          if their time passes while it is closed. Reopening never brings them back.
        </Fact>
        <Fact>Stage changes, Done and Reschedule can be undone for a few seconds. Enrolled can’t be undone once a payment is recorded. Call logs, notes, owner changes, qualification, fees and payments can’t be undone.</Fact>
        <Fact>
          Fees are recorded on the case: the agreed fee (₹0 for a free place), one Token Deposit and one Complete Payment. A payment can be corrected, and every
          correction is kept. Refunds and discounts are recorded separately. Only a Manager or Founder can void a payment, with a reason.
        </Fact>
        {assigner ? <Fact>Website enquiries the CRM could not file wait under Needs correction for a Manager or Founder. One about a course or destination the CRM doesn’t list yet waits for a Founder to add it.</Fact> : null}
        {admin || manager ? <Fact>People join by invitation only: they get an email with a link to choose their own password. Nobody else ever sees it.</Fact> : null}
      </ul>
    </div>
  );
}

/** Each website's connection: Connected while it reports its queue every few minutes; a warning after two missed reports (D28, D46). */
function WebsiteHealth({ sites }: { sites: SiteHealth[] }) {
  return (
    <ul className="divide-y divide-line border-b border-line" data-testid="website-health">
      {sites.map((site) => (
        <li key={site.site} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 lg:px-0">
          <span className="t-row">{WORKSPACE_NAME[site.site] ?? site.site} website</span>
          <span className={`text-[13px] leading-[18px] font-semibold ${site.state === "connected" ? "text-ok" : "text-danger"}`}>
            {site.state === "connected"
              ? `Connected · last report ${formatIst(site.reportedAt)}`
              : site.state === "never"
                ? "Not connected: it has never reported"
                : `Not reporting since ${formatIst(site.reportedAt)}`}
          </span>
          {site.state === "connected" && (site.pending > 0 || site.rejected > 0) ? (
            <span className="w-full text-[12px] leading-4 text-ink-3">
              {site.pending} waiting to be delivered · {site.rejected} not accepted
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Fact({ children }: { children: ReactNode }) {
  return <li className="px-4 py-3 lg:px-0">
      <p className="max-w-[70ch] text-[13px] leading-[18px] text-ink-2">{children}</p>
    </li>;
}

/** Mirrors the real sections in order: You, Team (form and member cards), How this CRM works. */
function MoreSkeleton() {
  const heading = (width: string) => (
    <div className="flex min-h-10 items-center px-4 pt-4 lg:px-0 lg:pt-6" aria-hidden="true">
      <span className={`crm-skeleton block h-3.5 ${width} rounded-sm bg-pressed`} />
    </div>
  );
  const block = (height: string) => <div aria-hidden="true" className={`crm-skeleton ${height} border-b border-line`} />;
  return (
    <div aria-busy="true">
      {heading("w-12")}
      <SkeletonLines count={2} first={72} />
      {heading("w-14")}
      {block("h-[352px]")}
      <div className="mt-4">{block("h-[148px]")}</div>
      {heading("w-28")}
      {block("h-[262px]")}
      {heading("w-36")}
      {block("h-[420px]")}
      <p className="sr-only" role="status">
        Loading settings…
      </p>
    </div>
  );
}
