import { useEffect, useRef } from "react";
import { Button } from "@/components/admin/button";
import type { Conflict } from "@/lib/crm/actions";

/**
 * "Changed by someone else." Shown next to the control that was edited. It names what is saved now and what the user
 * tried, and never overwrites anything by itself: "Review & retry" re-runs the user's change against the fresh version
 * (the server checks permission and version again), "Keep saved" drops it.
 */
export function ConflictBanner({ conflict, onRetry, onKeep, busy = false }: { conflict: Conflict; onRetry: () => void; onKeep: () => void; busy?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // When it appears it is scrolled into view (clear of the fixed action bar) and takes focus, so it is announced and reachable.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref} tabIndex={-1} role="alert" className="grid scroll-mb-28 gap-2 rounded-lg border border-danger-line bg-danger-soft p-3 text-[14px] leading-5 text-ink outline-none focus-visible:outline-2 focus-visible:outline-brand">
      <p className="font-semibold text-danger">Changed by someone else.</p>
      <p>
        Now saved: <strong className="font-semibold">{conflict.current || "changed"}</strong>
        {conflict.attempted ? (
          <>
            {" · "}You tried: <strong className="font-semibold">{conflict.attempted}</strong>
          </>
        ) : null}
      </p>
      {conflict.summary ? <p className="text-[13px] leading-[18px] text-ink-2">{conflict.summary}.</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" size="m" onClick={onRetry} pending={busy}>
          Review &amp; retry
        </Button>
        <Button variant="quiet" size="m" onClick={onKeep} disabled={busy}>
          Keep saved
        </Button>
      </div>
    </div>
  );
}
