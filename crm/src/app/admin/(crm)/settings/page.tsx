import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { ChartColumn, ChevronRight, Compass, Settings as SettingsIcon, UsersRound, CalendarRange } from "lucide-react";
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
import { checklist } from "@/lib/crm/tour";

/**
 * "More" on a phone, "Settings" in the desktop rail: the same page, in the reading frame.
 * You, Insights (phone), Team (admins), then how the CRM works.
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
  const assigner = can(profile, "team.assign");
  const [requests, capacity] = await Promise.all([
    assigner && !admin ? pendingRequestsFor(profile.id).catch(() => []) : Promise.resolve([]),
    associateCapacity().catch(() => 20),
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
        <li className="lg:hidden">
          <Link href="/admin/schedule" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail">
            <CalendarRange aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
            <span className="t-body flex-1">Batches and live classes</span>
            <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
          </Link>
        </li>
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

      {admin ? (
        <>
          <SectionLabel>Team</SectionLabel>
          <ul className="divide-y divide-line border-b border-line">
            <li>
              <Link href="/admin/settings/team" className="flex min-h-[52px] items-center gap-3 px-4 active:bg-rail lg:px-0 lg:hover:bg-rail">
                <UsersRound aria-hidden="true" className="h-5 w-5 text-ink-3" strokeWidth={1.75} />
                <span className="t-body flex-1">Team & Permissions</span>
                <ChevronRight aria-hidden="true" className="h-4 w-4 text-ink-3" strokeWidth={2} />
              </Link>
            </li>
          </ul>
        </>
      ) : null}

      {assigner && !admin ? (
        <>
          <SectionLabel count={requests.length}>Reassignment requests</SectionLabel>
          <RequestList requests={requests} />
        </>
      ) : null}

      <SectionLabel>How this CRM works</SectionLabel>
      <ul className="divide-y divide-line border-b border-line">
        <Fact>Times are shown in India Standard Time.</Fact>
        <Fact>New enquiries arrive unclaimed. Before you claim one you see only its enquiry ID, the course or destination and intake asked about, where it came from and when it arrived. Claim it to see the name and number and to work on it.</Fact>
        <Fact>You see only your own team’s enquiries (Digital Marketing or Study Abroad) unless you have been given all teams. A lead’s details, notes and history are shown to its owner and to Founders. Only the owner (or a Founder) can change it. To hand a lead over, ask from the lead page; a Founder or manager decides, with a reason that is kept.</Fact>
        <Fact>Logging “No answer” needs a follow-up time. It starts as 11 am on the next working day (Monday to Saturday), and you can pick another.</Fact>
        <Fact>Saving a call result marks the lead’s follow-ups that are due today or overdue as done. A follow-up on a later day stays open unless you tick it. Tapping Call or WhatsApp on its own doesn’t mark anything done.</Fact>
        <Fact>A lead with nothing scheduled shows under “No next step” on Today, so none gets lost between lists.</Fact>
        <Fact>Stage changes, quality, Done and Move can be undone for a few seconds. Call logs, notes, owner changes, qualification, fees and payments can’t.</Fact>
        <Fact>Payments are recorded under Fees on the case: deposits and instalments against the agreed fee. They never change the stage, and a mistake is voided with a reason, not deleted.</Fact>
        <Fact>Won and lost leads stay in the CRM and leave the follow-up lists. Reopen brings them back.</Fact>
        {admin ? <Fact>People join by invitation only. Send one under Team & Permissions: they get an email with a link to choose their own password. Nobody else ever sees it.</Fact> : null}
      </ul>
    </div>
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
