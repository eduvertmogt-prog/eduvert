import { Suspense, type ReactNode } from "react";
import Image from "next/image";
import { BottomNav, NavFallback, SideNav } from "@/components/admin/admin-nav";
import { SkipLink } from "@/components/admin/skip-link";
import { RefreshOnReturn } from "@/components/admin/refresh-on-return";
import { ToastProvider } from "@/components/admin/toast";

/**
 * Prerendered CRM frame. Nothing here waits for auth or data, so navigation chrome is
 * on screen immediately and stays responsive while page content streams.
 *
 * Phones and tablets: content, then a four-tab bar. From 1024px: a 224px ink rail with the wordmark.
 */
export function AdminShell({ profile, children, base, todayBadge, workspace, workspaceBar, notices }: { profile: ReactNode; children: ReactNode; base?: string; /** Server-rendered count of enquiries not yet handled, shown on Today. */ todayBadge?: ReactNode; /** The workspace selector, in the rail (desktop) and in a top bar (phone and tablet). */ workspace?: ReactNode; workspaceBar?: ReactNode; /** Warnings for the current workspace (stuck website delivery, enquiries needing correction). */ notices?: ReactNode }) {
  return (
    <ToastProvider>
      <SkipLink />
      <div className="min-h-dvh bg-sidebar lg:bg-card lg:grid lg:grid-cols-[14rem_minmax(0,1fr)]">
        <aside className="crm-rail hidden border-r border-line bg-sidebar text-ink lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
          <div className="flex h-16 shrink-0 items-center px-5">
            <Image src="/logo.png" alt="EduVert Admissions CRM" width={1080} height={316} className="h-auto w-[112px]" priority />
          </div>
          {workspace ? <div className="shrink-0 border-b border-line pb-1">{workspace}</div> : null}
          <nav className="grid gap-0.5 p-2" aria-label="CRM">
            <Suspense fallback={<NavFallback variant="side" />}>
              <SideNav base={base} todayBadge={todayBadge} />
            </Suspense>
          </nav>
          <div className="mt-auto h-16 shrink-0 border-t border-line">{profile}</div>
        </aside>
        <div className="min-w-0 overflow-x-clip pb-[calc(3.5rem+env(safe-area-inset-bottom))] lg:pb-10">
          {workspaceBar ? <div className="sticky top-0 z-30 border-b border-line bg-card lg:hidden">{workspaceBar}</div> : null}
          {notices}
          {children}
        </div>
        <Suspense fallback={<NavFallback variant="bottom" />}>
          <BottomNav base={base} todayBadge={todayBadge} />
        </Suspense>
        <Suspense fallback={null}>
          <RefreshOnReturn />
        </Suspense>
      </div>
    </ToastProvider>
  );
}
