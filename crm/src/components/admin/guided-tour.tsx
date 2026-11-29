"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/admin/button";
import { saveTourStatus } from "@/lib/crm/actions";
import type { TourStep } from "@/lib/crm/tour";

/**
 * The guided tour. It moves between screens and points at real controls; it never presses them. While it is open a
 * transparent shield covers the page, so a click meant for "Next" can never land on Claim, Call, WhatsApp, Log call,
 * Record payment or Invite underneath, and focus stays inside the card (Tab cycles, Esc skips).
 *
 * Starts by itself on Today the first time someone signs in (no saved completion or dismissal), and again from
 * Settings → Replay (/admin?tour=start). Finishing or skipping is saved for that person only.
 */
export function GuidedTour({ steps, autoStart }: { steps: TourStep[]; autoStart: boolean }) {
  const pathname = usePathname() ?? "";
  const params = useSearchParams();
  const router = useRouter();
  const [index, setIndex] = useState<number | null>(null);
  const started = useRef(false);
  const returnFocus = useRef<HTMLElement | null>(null);

  const open = useCallback((at: number) => {
    returnFocus.current = (document.activeElement as HTMLElement | null) ?? null;
    setIndex(at);
  }, []);

  // First sign-in: once, on Today.
  useEffect(() => {
    if (started.current || !autoStart || pathname !== "/admin") return;
    started.current = true;
    open(0);
  }, [autoStart, pathname, open]);

  // Replay from Settings.
  useEffect(() => {
    if (params.get("tour") !== "start") return;
    started.current = true;
    router.replace("/admin", { scroll: false });
    // Opened from a task, not during the effect, so the URL change and the first step don't render in one cascade.
    // Not cancelled on cleanup: removing ?tour=start re-runs this effect, and the replay must still open.
    window.setTimeout(() => open(0), 0);
  }, [params, router, open]);

  const close = useCallback(
    (status: "completed" | "dismissed") => {
      setIndex(null);
      void saveTourStatus(status).catch(() => undefined);
      const target = returnFocus.current && document.contains(returnFocus.current) ? returnFocus.current : document.getElementById("crm-main");
      target?.focus({ preventScroll: true });
    },
    [],
  );

  if (index === null || !steps[index]) return null;
  return (
    <TourCard
      key={steps[index].id}
      step={steps[index]}
      index={index}
      total={steps.length}
      pathname={pathname}
      onNavigate={(path) => router.push(path, { scroll: false })}
      onBack={() => setIndex(Math.max(0, index - 1))}
      onNext={() => (index + 1 >= steps.length ? close("completed") : setIndex(index + 1))}
      onSkip={() => close("dismissed")}
    />
  );
}

type Box = { top: number; left: number; width: number; height: number };

function visibleAnchor(id: string): HTMLElement | null {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour="${id}"]`));
  return nodes.find((node) => {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).visibility !== "hidden";
  }) ?? null;
}

function TourCard({
  step,
  index,
  total,
  pathname,
  onNavigate,
  onBack,
  onNext,
  onSkip,
}: {
  step: TourStep;
  index: number;
  total: number;
  pathname: string;
  onNavigate: (path: string) => void;
  onBack: () => void;
  onNext: () => void;
  onSkip: () => void;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [cardHeight, setCardHeight] = useState(240);
  const heading = useRef<HTMLHeadingElement>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const [box, setBox] = useState<Box | null>(null);
  const [state, setState] = useState<"finding" | "found" | "missing">(step.anchor ? "finding" : "missing");
  const [wide, setWide] = useState(false);
  const onPage = pathname === step.path;

  // Go to the step's screen first. If it never arrives (a slow or refused navigation), show the card centred anyway.
  useEffect(() => {
    if (onPage) return;
    onNavigate(step.path);
    const timer = window.setTimeout(() => setState("missing"), 6000);
    return () => window.clearTimeout(timer);
  }, [onPage, onNavigate, step.path]);

  // Find the control once the screen is there; give streamed content up to 4 seconds, then fall back to a centred card.
  useEffect(() => {
    if (!onPage || !step.anchor) return;
    let cancelled = false;
    const started = Date.now();
    const look = () => {
      if (cancelled) return;
      const node = visibleAnchor(step.anchor!);
      if (node) {
        anchorRef.current = node;
        // Instant, not smooth: the card is placed from the control's final position. "nearest" leaves an already visible
        // control (and the page header above it) where it is; a control taller than most of the screen is brought to the top.
        node.scrollIntoView({ block: node.getBoundingClientRect().height > window.innerHeight * 0.6 ? "start" : "nearest", inline: "nearest", behavior: "instant" });
        setState("found");
        return;
      }
      if (Date.now() - started > 4000) {
        setState("missing");
        return;
      }
      window.setTimeout(look, 120);
    };
    look();
    return () => {
      cancelled = true;
    };
  }, [onPage, step.anchor]);

  // Follow the control as the page scrolls or resizes.
  useLayoutEffect(() => {
    const measure = () => {
      setWide(window.matchMedia("(min-width: 1024px)").matches);
      const node = anchorRef.current;
      if (state !== "found" || !node || !document.contains(node)) {
        setBox(null);
        return;
      }
      const rect = node.getBoundingClientRect();
      setBox({ top: rect.top, left: rect.left, width: rect.width, height: rect.height });
    };
    measure();
    let frame = 0;
    const queue = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", queue, true);
    window.addEventListener("resize", queue);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", queue, true);
      window.removeEventListener("resize", queue);
    };
  }, [state]);

  // The card's real height, for placing it beside, below or above the control.
  useLayoutEffect(() => {
    if (dialog.current) setCardHeight(dialog.current.offsetHeight);
  }, [state, box?.width, wide]);

  // Phone: the card is a sheet above the tab bar. If it would cover the control, scroll the control up above it.
  useEffect(() => {
    if (wide || state !== "found" || !dialog.current) return;
    const node = anchorRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const sheetTop = dialog.current.getBoundingClientRect().top;
    const overlap = rect.bottom + 14 - sheetTop;
    if (overlap > 0) window.scrollBy({ top: Math.min(overlap, Math.max(0, rect.top - 72)), behavior: "instant" });
  }, [wide, state, cardHeight]);

  // Focus the step's heading so screen readers read it, and keep keyboard focus inside the card.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [state]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onSkip();
      return;
    }
    if (event.key !== "Tab" || !dialog.current) return;
    const items = Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not([disabled])"));
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === heading.current)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  if (typeof document === "undefined") return null;
  const missing = state === "missing" || !box;
  const body = state === "missing" && step.fallback ? step.fallback : step.body;
  const last = index + 1 >= total;
  const pad = 6;
  const cardWidth = 352;

  // Desktop: never on top of the control or what it explains. Beside it when there is room (narrow controls such as the
  // navigation, Settings rows and Team & Permissions), otherwise below it, otherwise above it, otherwise in the corner.
  // Phone: a sheet above the tab bar.
  let cardStyle: React.CSSProperties | undefined;
  if (wide && box && !missing) {
    const gap = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const clampTop = (top: number) => Math.min(Math.max(16, top), vh - cardHeight - 16);
    const alignRight = Math.min(Math.max(16, box.left + box.width - cardWidth), vw - cardWidth - 16);
    const right = box.left + box.width + pad + gap;
    const below = box.top + box.height + pad + gap;
    const above = box.top - pad - gap - cardHeight;
    if (right + cardWidth + 16 <= vw) cardStyle = { top: clampTop(box.top - pad), left: right, width: cardWidth };
    else if (below + cardHeight + 16 <= vh) cardStyle = { top: below, left: alignRight, width: cardWidth };
    else if (above >= 16) cardStyle = { top: above, left: alignRight, width: cardWidth };
    else cardStyle = { top: vh - cardHeight - 16, left: vw - cardWidth - 16, width: cardWidth };
  }

  return createPortal(
    <div className="crm-tour" onKeyDown={onKeyDown}>
      {/* Shield: nothing under the tour can be pressed. */}
      <div aria-hidden="true" className={`fixed inset-0 z-[60] ${missing ? "bg-[rgb(0_0_0/0.45)]" : ""}`} />
      {box && !missing ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed z-[61] rounded-lg ring-2 ring-brand transition-[top,left,width,height] duration-150 motion-reduce:transition-none"
          style={{ top: box.top - pad, left: box.left - pad, width: box.width + pad * 2, height: box.height + pad * 2, boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.45)" }}
        />
      ) : null}
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="crm-tour-title"
        aria-describedby="crm-tour-body"
        data-tour-card={step.id}
        className={`crm-tour-card fixed z-[62] grid gap-3 rounded-xl border border-line bg-card p-4 text-ink shadow-[0_8px_32px_rgb(0_0_0/0.18)] ${
          cardStyle ? "" : wide ? "top-1/2 left-1/2 w-[26rem] max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2" : "inset-x-4 bottom-[calc(4.25rem+env(safe-area-inset-bottom))]"
        }`}
        style={cardStyle}
      >
        <div className="flex items-baseline justify-between gap-3">
          <h2 id="crm-tour-title" ref={heading} tabIndex={-1} className="t-section text-[16px] leading-6 [text-wrap:balance]">
            {step.title}
          </h2>
          <p className="shrink-0 text-[12px] leading-4 font-medium text-ink-3 tabular-nums">
            <span className="sr-only">Step </span>
            {index + 1} of {total}
          </p>
        </div>
        <p id="crm-tour-body" className="text-[14px] leading-5 text-ink-2">
          {state === "finding" ? "…" : body}
        </p>
        <div className="flex items-center justify-between gap-2 pt-1">
          {last ? (
            <span />
          ) : (
            <Button variant="quiet" size="m" className="-ml-2" onClick={onSkip}>
              Skip tour
            </Button>
          )}
          <span className="flex gap-2">
            {index > 0 ? (
              <Button variant="secondary" size="m" onClick={onBack}>
                Back
              </Button>
            ) : null}
            <Button variant="primary" size="m" onClick={onNext} disabled={state === "finding"}>
              {last ? "Done" : "Next"}
            </Button>
          </span>
        </div>
      </div>
    </div>,
    // Inside the CRM wrapper: its colour tokens and font are scoped to .crm.
    document.querySelector(".crm") ?? document.body,
  );
}
