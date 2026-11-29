"use client";

import { visibleMain } from "@/components/admin/visible";

/** "Skip to content" goes to the visible screen's main, even when hidden routes also have a #crm-main. */
export function SkipLink() {
  return (
    <a
      href="#crm-main"
      onClick={(event) => {
        const main = visibleMain();
        if (!main) return;
        event.preventDefault();
        main.focus();
        main.scrollIntoView({ block: "start" });
      }}
      className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-brand focus:px-4 focus:py-3 focus:text-[15px] focus:font-semibold focus:text-white"
    >
      Skip to content
    </a>
  );
}
