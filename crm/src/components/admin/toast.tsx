"use client";

import { CircleAlert, CircleCheck } from "lucide-react";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/*
 * One toast, one always-mounted live region.
 *   success   4s, or 8s when it carries an action such as Undo. Polite announcement.
 *   error     stays until dismissed or replaced. Announced as an alert.
 * Only the most recent message shows; a new one replaces the old one.
 */
export type ToastInput = {
  text: string;
  tone?: "ok" | "error";
  action?: { label: string; onClick: () => void };
  durationMs?: number;
};

type ToastState = { id: number; text: string; tone: "ok" | "error"; action?: ToastInput["action"] };

const ToastContext = createContext<{ show: (toast: ToastInput) => void; dismiss: () => void } | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<ToastState | null>(null);
  const timer = useRef(0);
  const counter = useRef(0);

  const dismiss = useCallback(() => {
    window.clearTimeout(timer.current);
    setToast(null);
  }, []);

  const show = useCallback(
    (input: ToastInput) => {
      window.clearTimeout(timer.current);
      const tone = input.tone ?? "ok";
      counter.current += 1;
      setToast({ id: counter.current, text: input.text, tone, action: input.action });
      if (tone === "ok") timer.current = window.setTimeout(() => setToast(null), input.durationMs ?? (input.action ? 8000 : 4000));
    },
    [],
  );

  useEffect(() => () => window.clearTimeout(timer.current), []);
  const value = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext value={value}>
      {children}
      {/* Two always-mounted sibling live regions: polite for confirmations, assertive for errors. Never nested. */}
      <div role="status" aria-live="polite" className="crm-toast-region pointer-events-none fixed inset-x-4 z-50 lg:inset-x-auto lg:right-6 lg:w-[25rem]">
        {toast && toast.tone === "ok" ? <ToastBody toast={toast} onDismiss={dismiss} /> : null}
      </div>
      <div role="alert" aria-live="assertive" className="crm-toast-region pointer-events-none fixed inset-x-4 z-50 lg:inset-x-auto lg:right-6 lg:w-[25rem]">
        {toast && toast.tone === "error" ? <ToastBody toast={toast} onDismiss={dismiss} /> : null}
      </div>
    </ToastContext>
  );
}

export function useToast() {
  const value = use(ToastContext);
  if (!value) throw new Error("ToastProvider missing");
  return value;
}

function ToastBody({ toast, onDismiss }: { toast: ToastState; onDismiss: () => void }) {
  return (
    <div key={toast.id} className={`crm-toast pointer-events-auto flex items-center gap-3 rounded-lg border px-4 py-3 text-[14px] leading-5 shadow-[var(--shadow-pop)] ${toast.tone === "error" ? "border-danger-line bg-danger-soft text-danger-ink" : "border-line bg-card text-ink"}`}>
      {toast.tone === "error" ? <CircleAlert aria-hidden="true" className="h-4 w-4 shrink-0 text-danger" strokeWidth={2} /> : <CircleCheck aria-hidden="true" className="h-4 w-4 shrink-0 text-ok" strokeWidth={2} />}
      <span className="min-w-0 flex-1">{toast.text}</span>
      {toast.action ? (
        <button
          type="button"
          onClick={() => {
            toast.action?.onClick();
            onDismiss();
          }}
          className={`-my-2 min-h-11 shrink-0 px-1 font-semibold underline underline-offset-2 ${toast.tone === "error" ? "text-danger-ink" : "text-brand-ink"}`}
        >
          {toast.action.label}
        </button>
      ) : null}
      {toast.tone === "error" ? (
        <button type="button" onClick={onDismiss} className="-my-2 min-h-11 shrink-0 px-1 font-semibold text-danger-ink underline underline-offset-2">
          Dismiss
        </button>
      ) : null}
    </div>
  );
}
