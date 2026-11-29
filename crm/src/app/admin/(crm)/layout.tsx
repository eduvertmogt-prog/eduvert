import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { AdminShell } from "@/components/admin/admin-shell";
import { OwnerAvatar } from "@/components/admin/ui";
import { RailSignOut } from "@/components/admin/sign-out-button";
import { requireProfile } from "@/lib/crm/auth";
import { ROLE_LABEL } from "@/lib/crm/access";
import { signOut } from "@/lib/crm/actions";
import { GuidedTour } from "@/components/admin/guided-tour";
import { TOUR_VERSION, tourSteps } from "@/lib/crm/tour";
import { associateCapacity, tourRecord } from "@/lib/db/onboarding";
import { unhandledCounts, CURRENT_WORKSPACE } from "@/lib/crm/data";
import { WorkspaceSwitcher } from "@/components/admin/workspace-switcher";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
import { workspaceNotices } from "@/lib/db/held";
import { formatIst } from "@/lib/crm/time";

export default function CrmLayout({ children }: { children: ReactNode }) {
  return (
    <AdminShell
      workspace={
        <Suspense fallback={<div className="h-14" />}>
          <WorkspaceSlot variant="rail" />
        </Suspense>
      }
      workspaceBar={
        <Suspense fallback={<div className="h-12" />}>
          <WorkspaceSlot variant="bar" />
        </Suspense>
      }
      notices={
        <Suspense fallback={null}>
          <WorkspaceNotices />
        </Suspense>
      }
      todayBadge={
        <Suspense fallback={null}>
          <UnhandledBadge />
        </Suspense>
      }
      profile={<Suspense fallback={<p className="flex h-full items-center px-4 text-[12px] leading-4 text-ink-3">Checking sign-in…</p>}><SignedInProfile /></Suspense>}>
      {children}
      <Suspense fallback={null}>
        <Tour />
      </Suspense>
    </AdminShell>
  );
}

/**
 * Warnings for the current workspace: website enquiries waiting to be delivered for too long (they are safe on the
 * website), a website that has stopped reporting its queue, and (for the team's manager) enquiries needing correction.
 */
async function WorkspaceNotices() {
  await connection();
  const profile = await requireProfile();
  const notices = await workspaceNotices(profile.id).catch(() => null);
  if (!notices?.workspace) return null;
  const site = WORKSPACE_NAME[notices.workspace] ?? notices.workspace;
  const now = new Date().getTime();
  const lines: { tone: "warn" | "danger"; text: string; href?: string; cta?: string }[] = [];
  const queue = notices.queue;
  if (queue) {
    const stale = queue.reportedAt ? now - new Date(queue.reportedAt).getTime() > 20 * 60 * 1000 : true;
    const oldest = queue.oldestPendingAt ? new Date(queue.oldestPendingAt).getTime() : null;
    if (queue.pending > 0 && oldest !== null && now - oldest > 15 * 60 * 1000) {
      lines.push({ tone: "danger", text: `${queue.pending} ${site} website ${queue.pending === 1 ? "enquiry has" : "enquiries have"} not reached the CRM since ${formatIst(queue.oldestPendingAt)}. ${queue.pending === 1 ? "It is" : "They are"} saved on the website and will arrive when delivery works again.${queue.lastError ? ` Last error: ${queue.lastError}.` : ""}` });
    }
    if (stale) lines.push({ tone: "warn", text: `The ${site} website has not reported its enquiry queue since ${queue.reportedAt ? formatIst(queue.reportedAt) : "it was set up"}. Check the scheduled delivery.` });
    if (queue.rejected > 0) lines.push({ tone: "warn", text: `${queue.rejected} ${site} website ${queue.rejected === 1 ? "submission" : "submissions"} could not be sent at all (not valid as sent). Ask whoever looks after the website.` });
  }
  if (notices.canReview && notices.held > 0) {
    lines.push({ tone: "warn", text: `${notices.held} ${site} website ${notices.held === 1 ? "enquiry needs" : "enquiries need"} correcting before ${notices.held === 1 ? "it can" : "they can"} be filed.`, href: "/admin/review", cta: "Review" });
  }
  if (!lines.length) return null;
  return (
    <div className="grid gap-px border-b border-line" role="status" data-testid="workspace-notices">
      {lines.map((line, index) => (
        <p key={index} className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 text-[13px] leading-[18px] lg:px-6 ${line.tone === "danger" ? "bg-danger-soft text-danger" : "bg-warn-soft text-warn"}`}>
          <span>{line.text}</span>
          {line.href ? (
            <a href={line.href} className="font-semibold underline underline-offset-2">
              {line.cta}
            </a>
          ) : null}
        </p>
      ))}
    </div>
  );
}

/** The workspace selector for this person: only the teams they may work in. */
async function WorkspaceSlot({ variant }: { variant: "rail" | "bar" }) {
  await connection();
  const profile = await requireProfile();
  if (!profile.workspace) return null;
  return <WorkspaceSwitcher current={profile.workspace} options={profile.workspaces} variant={variant} />;
}

/**
 * Enquiries not handled yet (never called), on the Today item. Red when any has waited more than 24 hours. Nothing when
 * there are none, so the badge only appears when it means something.
 */
async function UnhandledBadge() {
  await connection();
  const profile = await requireProfile();
  const { total, overdue } = await unhandledCounts(profile.id, CURRENT_WORKSPACE);
  if (total === 0) return null;
  const label = overdue > 0 ? `${total} not yet called, ${overdue} waiting over a day` : `${total} not yet called`;
  return (
    <span
      title={label}
      aria-label={label}
      data-testid="unhandled-badge"
      className={`inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1.5 text-[11px] leading-none font-semibold tabular-nums text-white ${overdue > 0 ? "bg-danger" : "bg-brand"}`}
    >
      {total > 99 ? "99+" : total}
    </span>
  );
}

async function SignedInProfile() {
  await connection();
  const profile = await requireProfile();
  return (
    <form action={signOut} className="flex h-full items-center gap-2.5 pr-3 pl-4">
      <OwnerAvatar name={profile.name} size={28} self />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] leading-[18px] font-semibold text-ink">{profile.name}</p>
        <p className="truncate text-[12px] leading-4 text-ink-3">{ROLE_LABEL[profile.role]}</p>
      </div>
      <RailSignOut />
    </form>
  );
}

/**
 * The guided tour for this person, built from their effective permissions. It starts by itself only when nothing is saved
 * for this tour version; if the onboarding state can't be read, it doesn't start by itself (Replay still works).
 */
async function Tour() {
  await connection();
  const profile = await requireProfile();
  const [record, capacity] = await Promise.all([tourRecord(profile.id).catch(() => "unknown" as const), associateCapacity().catch(() => 20)]);
  const autoStart = record === null || (record !== "unknown" && record.version < TOUR_VERSION);
  return <GuidedTour steps={tourSteps({ role: profile.role, permissions: profile.permissions, capacity })} autoStart={autoStart} />;
}
