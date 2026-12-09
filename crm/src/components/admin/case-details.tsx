"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { InputField } from "@/components/admin/field";
import { useToast } from "@/components/admin/toast";
import { completeEnquiryDetails, setCaseIntake, type ActionResult } from "@/lib/crm/actions";
import { intakeLabel } from "@/lib/crm/labels";

const GONE: ActionResult = { ok: false, error: "Connection lost. Nothing was saved; try again." };

function useRun() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(action: (data: FormData) => Promise<ActionResult>, data: FormData): Promise<boolean> {
    setBusy(true);
    setError("");
    const result = await action(data).catch(() => GONE);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    toast.show({ text: result.notice || "Saved." });
    router.refresh();
    return true;
  }
  return { busy, error, run };
}

/**
 * An Incomplete enquiry (saved with a phone number only): its owner adds what is missing and marks it complete (decision
 * F18). Anyone else is told who can.
 */
export function CompleteDetails({
  leadId,
  version,
  isOwner,
  ownerName,
  needName,
  needEmail,
  needStudent,
  leftForm = false,
}: {
  leadId: string;
  version: string;
  isOwner: boolean;
  ownerName: string | null;
  needName: boolean;
  needEmail: boolean;
  needStudent: boolean;
  /** Opened by the website's two-step form, whose visitor left after step 1. That form asks for no email. */
  leftForm?: boolean;
}) {
  const { busy, error, run } = useRun();
  const [open, setOpen] = useState(false);
  return (
    <div role="note" className="mb-3 grid gap-2 rounded-lg border border-line-strong bg-sidebar p-3 text-[13px] leading-[18px] text-ink" data-testid="incomplete-panel">
      {leftForm ? (
        <>
          <p className="font-semibold text-ink">Incomplete: left the website form after step 1</p>
          <p className="text-ink-2">
            They gave a name and WhatsApp number but did not answer the questions.{" "}
            {isOwner ? "Ask them on the call, add an email if they give one, then mark it complete." : `${ownerName ?? "Whoever claims it"} completes it after the call.`}
          </p>
        </>
      ) : (
        <>
          <p className="font-semibold text-ink">Incomplete: saved with a phone number only</p>
          <p className="text-ink-2">
            Still needed: {[needName ? "their name" : null, needEmail ? "an email address" : null, needStudent ? "the student’s name" : null].filter(Boolean).join(", ") || "nothing"}.{" "}
            {isOwner ? "Ask on the call, then mark it complete." : `${ownerName ?? "Whoever claims it"} completes it once they have them.`}
          </p>
        </>
      )}
      {isOwner && !open ? (
        <div>
          <Button variant="secondary" size="s" onClick={() => setOpen(true)} data-testid="complete-details">
            Add details
          </Button>
        </div>
      ) : null}
      {isOwner && open ? (
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            data.set("leadId", leadId);
            data.set("version", version);
            void run(completeEnquiryDetails, data).then((ok) => {
              if (ok) setOpen(false);
            });
          }}
        >
          {needName ? <InputField name="name" label="Name of the person who got in touch" required minLength={2} maxLength={120} autoComplete="off" /> : null}
          {needEmail ? <InputField name="email" type="email" label="Email" required inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="off" /> : null}
          {leftForm && !needEmail ? <InputField name="email" type="email" label="Email (optional)" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="off" /> : null}
          {needStudent ? <InputField name="studentName" label="Student’s name" required minLength={2} maxLength={120} autoComplete="off" /> : null}
          {error ? (
            <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
              {error}
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="submit" variant="primary" pending={busy}>
              Mark complete
            </Button>
            <Button variant="quiet" onClick={() => setOpen(false)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** The case's intake as a month and year, chosen by staff after talking to them (decision D39). Empty until then. */
export function IntakeEditor({ leadId, version, intakeMonth, canEdit }: { leadId: string; version: string; intakeMonth: string | null; canEdit: boolean }) {
  const { busy, error, run } = useRun();
  const [open, setOpen] = useState(false);
  const label = intakeLabel(intakeMonth);
  const submit = (value: string) => {
    const data = new FormData();
    data.set("leadId", leadId);
    data.set("version", version);
    data.set("intake", value);
    void run(setCaseIntake, data).then((ok) => {
      if (ok) setOpen(false);
    });
  };
  if (!canEdit) return <span>{label ?? "Not chosen yet"}</span>;
  if (!open) {
    return (
      <span className="inline-flex flex-wrap items-center gap-x-2">
        <span>{label ?? "Not chosen yet"}</span>
        <button type="button" className="min-h-11 text-[13px] leading-[18px] font-semibold text-ink-2 underline underline-offset-2 lg:min-h-0" onClick={() => setOpen(true)} data-testid="edit-intake">
          {label ? "Change" : "Choose"}
        </button>
      </span>
    );
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit(String(new FormData(event.currentTarget).get("intake") ?? ""));
      }}
    >
      <InputField name="intake" type="month" label="Intake month" defaultValue={intakeMonth ? intakeMonth.slice(0, 7) : ""} required />
      {error ? (
        <p role="alert" className="text-[13px] leading-[18px] text-danger">
          {error}
        </p>
      ) : null}
      <span className="flex flex-wrap gap-2">
        <Button type="submit" variant="secondary" size="s" pending={busy}>
          Save
        </Button>
        {label ? (
          <Button variant="quiet" size="s" disabled={busy} onClick={() => submit("")}>
            Clear
          </Button>
        ) : null}
        <Button variant="quiet" size="s" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </span>
    </form>
  );
}
