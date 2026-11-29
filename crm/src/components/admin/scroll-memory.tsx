"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

let lastPop = 0;
if (typeof window !== "undefined") {
  window.addEventListener("popstate", () => {
    lastPop = Date.now();
  });
}

/**
 * Restores a list's scroll position after Back/Forward.
 *
 * The browser restores scroll at popstate, which only works if the list is already on screen. When the
 * page has to stream in again (cache expired, slow network) that position is lost. This remembers the
 * position per URL and reapplies it once the list has rendered. Mounted inside the streamed content.
 */
export function ScrollMemory() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  useEffect(() => {
    const key = `crm:scroll:${pathname}?${search}`;
    try {
      const saved = Number(window.sessionStorage.getItem(key));
      if (saved > 0 && Date.now() - lastPop < 15000 && Math.abs(window.scrollY - saved) > 4) {
        window.requestAnimationFrame(() => window.scrollTo({ top: saved, behavior: "instant" }));
      }
    } catch {
      // Storage unavailable: native restoration still applies.
    }
    let frame = 0;
    const remember = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        try {
          window.sessionStorage.setItem(key, String(Math.round(window.scrollY)));
        } catch {
          // Ignore: nothing to restore later.
        }
      });
    };
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      window.removeEventListener("scroll", remember);
      window.cancelAnimationFrame(frame);
    };
  }, [pathname, search]);
  return null;
}
