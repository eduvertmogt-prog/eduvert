"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

const AWAY_MS = 2 * 60 * 1000;
const LIST_ROUTES = new Set(["/admin", "/admin/leads", "/admin/follow-ups"]);

/**
 * Today, Leads and Follow-ups are snapshots. When the tab has been hidden for more than two minutes
 * (a call, another app, a locked phone) the data is refreshed as the user comes back. No polling.
 */
export function RefreshOnReturn() {
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const active = LIST_ROUTES.has(pathname);
  useEffect(() => {
    if (!active) return;
    let hiddenAt = 0;
    const onChange = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
        return;
      }
      if (hiddenAt && Date.now() - hiddenAt > AWAY_MS) router.refresh();
      hiddenAt = 0;
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [active, router]);
  return null;
}
