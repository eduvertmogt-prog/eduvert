"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/admin/button";
import { fieldClass, labelClass } from "@/components/admin/field";

export { fieldClass, labelClass };

const FIRST_FIELD = "input:not([type=hidden]):not([type=radio]):not([type=checkbox]):not(:disabled), select:not(:disabled), textarea:not(:disabled), input[type=radio]:checked, input[type=radio]:not(:disabled)";

/**
 * Bottom sheet on phones (with a grabber), centred dialog from 640px up. Uses the native <dialog> so focus trapping,
 * Escape and the platform back gesture work without extra code.
 *
 * - Opening remembers what had focus and closing (or unmounting, since sheets mount only while open) puts it back.
 * - Focus starts on the first field, not on Close, when the sheet has fields.
 * - The page behind does not scroll while a sheet is open.
 * - Dirty-aware: once anything inside has been typed or changed, a backdrop tap does not close the sheet, and Close or
 *   Escape ask "Discard changes?" first instead of silently throwing the input away.
 * - `destructive` marks a sheet whose title states a consequence: it is an alert dialog described by its first paragraph,
 *   and its confirming button should be <Button variant="danger">.
 * - `subtitle` names what the action applies to (a lead), so the title can stay the action.
 */
export function Sheet({
  title,
  subtitle,
  open,
  onClose,
  children,
  footer,
  destructive = false,
  dirty,
  variant = "modal",
}: {
  title: string;
  subtitle?: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  destructive?: boolean;
  /** Overrides the built-in detection when the parent holds the draft itself. */
  dirty?: boolean;
  /** "anchored" only changes position from 1024px (a panel under its opener); it is still the same modal dialog. */
  variant?: "modal" | "anchored";
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const touched = useRef(false);
  const pressedBackdrop = useRef(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!open) {
      if (dialog.open) dialog.close();
      return;
    }
    touched.current = false;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.documentElement;
    const previousOverflow = root.style.overflow;
    root.style.overflow = "hidden";
    if (!dialog.open) dialog.showModal();
    const first = body.current?.querySelector<HTMLElement>(FIRST_FIELD);
    if (first) first.focus({ preventScroll: true });
    const returnTo = opener.current;
    return () => {
      root.style.overflow = previousOverflow;
      if (dialog.open) dialog.close();
      // The opener can be gone (a row that just completed); the caller then moves focus to a sensible neighbour.
      if (returnTo && returnTo.isConnected) returnTo.focus({ preventScroll: true });
    };
  }, [open]);

  // The consequence text describes an alert dialog to screen readers. Separate from the open effect so toggling
  // `destructive` (Close deal: Won to Lost) never re-opens the dialog.
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    if (!destructive) {
      dialog.removeAttribute("aria-describedby");
      return;
    }
    const consequence = body.current?.querySelector("p");
    if (consequence) {
      consequence.id ||= "sheet-consequence";
      dialog.setAttribute("aria-describedby", consequence.id);
    }
  }, [open, destructive, children]);

  const isDirty = dirty ?? touched.current;
  const requestClose = () => {
    if (isDirty) setConfirmDiscard(true);
    else onClose();
  };
  const markTouched = () => {
    touched.current = true;
  };

  return (
    <dialog
      ref={ref}
      aria-label={title}
      role={destructive ? "alertdialog" : undefined}
      className={`crm-sheet m-0 mt-auto w-full max-w-none flex-col overflow-hidden rounded-t-xl border-0 bg-card p-0 text-ink open:flex sm:m-auto sm:w-[min(100%-2rem,30rem)] sm:rounded-xl ${variant === "anchored" ? "crm-sheet-anchored" : ""}`}
      onClose={() => {
        // The close event is delivered asynchronously. If the dialog has been opened again meanwhile (React runs effects
        // twice in development, closing and reopening it), this event is stale: ignore it.
        if (ref.current?.open) return;
        setConfirmDiscard(false);
        onClose();
      }}
      onCancel={(event) => {
        // Escape: ask before discarding typed input.
        if (isDirty && !confirmDiscard) {
          event.preventDefault();
          setConfirmDiscard(true);
        }
      }}
      onInput={markTouched}
      onChange={markTouched}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        const backdrop = event.target === event.currentTarget && pressedBackdrop.current;
        pressedBackdrop.current = false;
        if (backdrop && !isDirty) onClose();
      }}
    >
      <div aria-hidden="true" className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-[2px] bg-line-strong sm:hidden" />
      <div className="flex min-h-[52px] shrink-0 items-center justify-between py-1 pr-1 pl-4 lg:min-h-14 lg:pl-5">
        <div className="min-w-0">
          <h2 className="t-sheet">{title}</h2>
          {subtitle ? <p className="truncate text-[13px] leading-[18px] text-ink-2">{subtitle}</p> : null}
        </div>
        <button type="button" onClick={requestClose} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-2 hover:bg-rail active:bg-rail" aria-label="Close">
          <X aria-hidden="true" className="h-5 w-5 text-ink-2" />
        </button>
      </div>
      {confirmDiscard ? (
        <div role="alert" className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-warn-line bg-warn-soft px-4 py-2 text-[14px] leading-5 text-ink">
          <span className="font-semibold">Discard changes?</span>
          <span className="flex gap-1">
            <Button variant="quiet" onClick={() => setConfirmDiscard(false)}>
              Keep editing
            </Button>
            <Button variant="secondary" onClick={onClose}>
              Discard
            </Button>
          </span>
        </div>
      ) : null}
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-4 lg:px-5 lg:pb-5">
        {children}
      </div>
      {footer ? <div className="shrink-0 border-t border-line bg-wash px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:px-5 lg:py-3">{footer}</div> : null}
    </dialog>
  );
}

/** Sheet footer button. Full width on a phone, content width on a wide screen. Pass `form` to make Enter submit that form. */
export function PrimaryButton({ children, pending = false, disabled = false, type = "submit", className = "", onClick, form }: { children: ReactNode; pending?: boolean; disabled?: boolean; type?: "submit" | "button"; className?: string; onClick?: () => void; form?: string }) {
  return (
    <Button type={type} form={form} onClick={onClick} pending={pending} disabled={disabled} variant="primary" size="l" className={`w-full lg:w-auto ${className}`}>
      {children}
    </Button>
  );
}

export function SecondaryButton({ children, onClick, type = "button", disabled = false, className = "" }: { children: ReactNode; onClick?: () => void; type?: "submit" | "button"; disabled?: boolean; className?: string }) {
  return (
    <Button type={type} onClick={onClick} disabled={disabled} variant="secondary" size="m" className={className}>
      {children}
    </Button>
  );
}
