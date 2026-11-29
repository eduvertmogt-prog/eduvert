"use client";

import { useEffect } from "react";

/*
 * The lead page has its own fixed action bar, so the tab bar steps aside while it is on screen.
 *
 * This is a flag set from an effect, not a CSS :has() on the bar. Next keeps visited routes mounted but hidden
 * (React Activity), so a bar element left in a hidden lead page would keep matching :has() and hide the tab bar on
 * every other screen. Effects are cleaned up when a route is hidden and run again when it is shown, so the flag is only
 * ever set by the lead page the user is looking at. A counter covers two lead pages briefly overlapping.
 */
let active = 0;

export function LeadBarFlag() {
  useEffect(() => {
    const root = document.documentElement;
    active += 1;
    root.dataset.leadBar = "1";
    return () => {
      active -= 1;
      if (active <= 0) {
        active = 0;
        delete root.dataset.leadBar;
      }
    };
  }, []);
  return null;
}
