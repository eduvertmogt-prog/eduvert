"use client";

import { useRouter } from "next/navigation";
import { ChevronLeft } from "lucide-react";

let depth = 0;

/** Called by the persistent nav on each pathname change. Resets on a full page load. */
export function markNavigation() {
  depth += 1;
}

/**
 * Back uses browser history when the user arrived from inside the CRM, so the previous list keeps its
 * filters and scroll position. A lead opened directly (shared link, new tab) falls back to the parent.
 */
export function BackButton({ fallback, label }: { fallback: string; label: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => {
        if (depth > 1 && window.history.length > 1) router.back();
        else router.push(fallback);
      }}
      className="inline-flex min-h-11 items-center gap-0.5 rounded-md pr-3 pl-1 text-[15px] leading-5 font-medium text-ink active:bg-rail lg:-ml-2 lg:min-h-9 lg:text-[13px] lg:leading-[18px] lg:text-ink-2 lg:hover:bg-rail"
    >
      <ChevronLeft aria-hidden="true" className="h-5 w-5 lg:h-4 lg:w-4" />
      {label}
    </button>
  );
}
