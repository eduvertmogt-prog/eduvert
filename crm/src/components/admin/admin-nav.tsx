"use client";

import Link, { useLinkStatus } from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { markNavigation } from "@/components/admin/back-button";
import { CalendarClock, CalendarRange, ChartColumn, Ellipsis, House, Settings, Users, type LucideIcon } from "lucide-react";

type RailItem = { href: string; label: string; icon: LucideIcon };

/** Phone: four labelled tabs. "More" holds Insights, Team, Meta and Help, so it stays lit on those screens. */
const TABS: (RailItem & { also?: string[] })[] = [
  { href: "/admin", label: "Today", icon: House },
  { href: "/admin/leads", label: "Leads", icon: Users },
  { href: "/admin/follow-ups", label: "Follow-ups", icon: CalendarClock },
  { href: "/admin/settings", label: "More", icon: Ellipsis, also: ["/admin/insights", "/admin/schedule"] },
];

/** Desktop rail: Insights is listed directly. */
const RAIL: RailItem[] = [
  { href: "/admin", label: "Today", icon: House },
  { href: "/admin/leads", label: "Leads", icon: Users },
  { href: "/admin/follow-ups", label: "Follow-ups", icon: CalendarClock },
  { href: "/admin/schedule", label: "Batches", icon: CalendarRange },
  { href: "/admin/insights", label: "Insights", icon: ChartColumn },
  { href: "/admin/settings", label: "Settings", icon: Settings },
];

function isActive(pathname: string, href: string, base: string, also: string[] = []) {
  const test = (target: string) => (target === base ? pathname === base : pathname === target || pathname.startsWith(`${target}/`));
  return [href, ...also.map((item) => withBase(item, base))].some(test);
}

function withBase(href: string, base: string) {
  return base === "/admin" ? href : href.replace(/^\/admin/, base);
}

/**
 * A lead page belongs to the list it was opened from: from=home lights Today, from=followups lights Follow-ups,
 * anything else (from=leads, or opened directly) lights Leads.
 */
function sectionPath(pathname: string, from: string | null, base: string): string {
  if (!/\/leads\/[^/]+$/.test(pathname)) return pathname;
  if (from === "home") return base;
  if (from === "followups") return withBase("/admin/follow-ups", base);
  return pathname;
}

/** Lights the tapped item immediately, before the destination has rendered. */
function Pending({ variant }: { variant: "side" | "bottom" }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return variant === "bottom" ? (
    <span aria-hidden="true" className="crm-pending-bar absolute inset-x-5 top-0 h-0.5 rounded-b bg-ink-3" />
  ) : (
    <span aria-hidden="true" className="crm-pending-bar absolute inset-y-2 left-0 w-0.5 rounded-r bg-ink-3" />
  );
}

/** Guided-tour anchor for a section link: nav-today, nav-leads, nav-follow-ups, nav-insights, nav-settings. */
function tourId(target: string): string {
  return target === "/admin" ? "nav-today" : `nav-${target.split("/").pop()}`;
}

/** Desktop sidebar items. Active = brand tint, brand-ink label at 600 and a blue icon. No dot. */
export function SideNav({ base = "/admin", todayBadge }: { base?: string; todayBadge?: ReactNode }) {
  const pathname = sectionPath(usePathname() ?? "", useSearchParams().get("from"), base);
  return (
    <>
      {RAIL.map(({ href: target, label, icon: Icon }) => {
        const href = withBase(target, base);
        const active = isActive(pathname, href, base);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            data-tour={tourId(target)}
            className={`relative flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[14px] leading-5 ${active ? "bg-brand-tint font-semibold text-brand-ink" : "font-medium text-ink-2 hover:bg-rail"}`}
          >
            <Icon aria-hidden="true" className={`h-[18px] w-[18px] ${active ? "text-brand" : "text-ink-2"}`} strokeWidth={active ? 2.25 : 1.75} />
            {label}
            {target === "/admin" && todayBadge ? <span className="ml-auto">{todayBadge}</span> : null}
            <Pending variant="side" />
          </Link>
        );
      })}
    </>
  );
}

/** Phone and tablet tab bar: solid surface, blue icon and a 600 label on the active tab. */
export function BottomNav({ base = "/admin", todayBadge }: { base?: string; todayBadge?: ReactNode }) {
  const rawPath = usePathname() ?? "";
  const pathname = sectionPath(rawPath, useSearchParams().get("from"), base);
  useNavigationDepth(rawPath);
  // The lead page hides this bar through the data-lead-bar flag (see LeadBarFlag); a lead that is not found keeps it.
  return (
    <nav aria-label="CRM" className="crm-bottom-nav fixed inset-x-0 bottom-0 z-30 border-t border-line bg-card lg:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
      <div className="mx-auto grid max-w-[40rem] grid-cols-4">
        {TABS.map(({ href: target, label, icon: Icon, also }) => {
          const href = withBase(target, base);
          const active = isActive(pathname, href, base, also);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              data-tour={tourId(target)}
              className={`relative flex h-14 flex-col items-center justify-center gap-0.5 text-[11px] leading-[14px] ${active ? "font-semibold text-ink" : "font-medium text-ink-2"}`}
            >
              <Icon aria-hidden="true" className={`h-[22px] w-[22px] ${active ? "text-brand" : ""}`} strokeWidth={active ? 2.25 : 1.75} />
              {label}
              {target === "/admin" && todayBadge ? <span className="absolute top-1.5 left-[calc(50%+6px)]">{todayBadge}</span> : null}
              <Pending variant="bottom" />
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export function NavFallback({ variant }: { variant: "side" | "bottom" }) {
  if (variant === "side") {
    return (
      <>
        {RAIL.map(({ href, label, icon: Icon }) => (
          <Link key={href} href={href} className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[14px] leading-5 font-medium text-ink-2">
            <Icon aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            {label}
          </Link>
        ))}
      </>
    );
  }
  return <div aria-hidden="true" className="crm-bottom-nav fixed inset-x-0 bottom-0 z-30 h-14 border-t border-line bg-card lg:hidden" style={{ boxSizing: "content-box", paddingBottom: "env(safe-area-inset-bottom)" }} />;
}

/**
 * Counts in-app navigations for this tab so Back can use history (restoring filters and scroll)
 * when the user came from inside the CRM, and fall back to a sensible parent otherwise.
 */
function useNavigationDepth(pathname: string) {
  useEffect(() => {
    markNavigation();
  }, [pathname]);
}
