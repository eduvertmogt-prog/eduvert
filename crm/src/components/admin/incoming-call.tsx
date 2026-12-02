"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PhoneIncoming } from "lucide-react";
import { Button } from "@/components/admin/button";
import { InputField } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { claimLead, lookupIncomingCall, type LookupResponse } from "@/lib/crm/actions";
import { formatIst } from "@/lib/crm/time";
import { PHONE_MESSAGE } from "@/lib/crm/phone";

/**
 * Someone calls a member of staff directly. They type the caller's full mobile number. The result is itself the way into
 * the case, opened at the level that person may see it (decision D30): an unclaimed enquiry shows its enquiry ID,
 * programme and intake, source and time received (nothing identifying), plus Claim for people who may claim; the caller's
 * own case, or a team case for someone who sees the team's cases, opens directly. A case nobody here may see looks
 * exactly like no match. Partial numbers are refused and lookups are rate-limited on the server.
 */
export function IncomingCallButton({ canClaim }: { canClaim: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" size="s" onClick={() => setOpen(true)}>
        <PhoneIncoming aria-hidden="true" className="h-4 w-4" />
        Incoming call
      </Button>
      {open ? <IncomingCallSheet canClaim={canClaim} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function IncomingCallSheet({ canClaim, onClose }: { canClaim: boolean; onClose: () => void }) {
  const router = useRouter();
  const toast = useToast();
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState<"find" | "claim" | null>(null);
  const [error, setError] = useState("");
  const [found, setFound] = useState<LookupResponse | null>(null);

  async function find() {
    setBusy("find");
    setError("");
    setFound(null);
    const formData = new FormData();
    formData.set("phone", phone);
    const result = await lookupIncomingCall(formData).catch(() => ({ ok: false, error: "Connection lost. Try again." }) as LookupResponse);
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setFound(result);
  }

  async function claim() {
    if (!found?.leadId) return;
    setBusy("claim");
    setError("");
    const formData = new FormData();
    formData.set("leadId", found.leadId);
    const result = await claimLead(formData).catch(() => ({ ok: false, error: "Connection lost. Nothing was changed. Try again." }));
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      setFound(null);
      return;
    }
    toast.show({ text: "Claimed. It’s yours.", tone: "ok" });
    onClose();
    router.push(`/admin/leads/${found.leadId}`);
  }

  return (
    <Sheet
      title="Incoming call"
      open
      onClose={onClose}
      footer={
        found?.outcome === "pool" && canClaim ? (
          <Button variant="primary" size="l" block className="lg:w-auto" pending={busy === "claim"} onClick={() => void claim()}>
            Claim this enquiry
          </Button>
        ) : (
          <Button variant="primary" size="l" block className="lg:w-auto" pending={busy === "find"} type="submit" form="incoming-form">
            Find enquiry
          </Button>
        )
      }
    >
      <form
        id="incoming-form"
        className="grid gap-4"
        aria-describedby={error ? "incoming-error" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void find();
        }}
      >
        <InputField
          name="phone"
          label="Caller’s mobile number"
          hint={`${PHONE_MESSAGE} Only a case you may see, with exactly this number, is found.`}
          inputMode="tel"
          autoComplete="off"
          value={phone}
          onChange={(event) => {
            setPhone(event.currentTarget.value);
            setFound(null);
          }}
          required
        />
        {found?.outcome === "pool" ? (
          <Link
            href={`/admin/leads/${found.leadId}`}
            onClick={onClose}
            className="grid gap-1 rounded-lg border border-line bg-sidebar p-3 text-[14px] leading-5 hover:border-ink-3 active:bg-rail"
            data-testid="lookup-result"
          >
            <span className="font-semibold text-ink">
              Enquiry {found.reference}
              {found.incomplete ? <span className="font-normal text-ink-3"> · Incomplete</span> : null}
            </span>
            <span className="text-ink-2">{found.programme || "General enquiry"}</span>
            <span className="text-[13px] leading-[18px] text-ink-3">
              {found.source ? `via ${found.source} · ` : ""}received {found.receivedAt ? formatIst(found.receivedAt) : "—"}
            </span>
            <span className="mt-1 text-[13px] leading-[18px] text-ink-2">
              {canClaim ? "Open it, or claim it to see the name and details. If someone else claims it first, you’ll be told." : "Unclaimed. Open it to see what you may."}
            </span>
          </Link>
        ) : null}
        {found?.outcome === "yours" || found?.outcome === "visible" ? (
          <Link
            href={`/admin/leads/${found.leadId}`}
            onClick={onClose}
            className="grid gap-1 rounded-lg border border-line bg-sidebar p-3 text-[14px] leading-5 hover:border-ink-3 active:bg-rail"
            data-testid="lookup-result"
          >
            <span className="font-semibold text-ink">{found.outcome === "yours" ? "Your case" : "A case in your team"} · {found.reference}</span>
            <span className="text-[13px] leading-[18px] text-ink-2">Tap to open it.</span>
          </Link>
        ) : null}
        {found?.outcome === "none" ? <p className="text-[14px] leading-5 text-ink-2">No case you can see has this number. Check the digits, or add it under New enquiry.</p> : null}
        {error ? (
          <p id="incoming-error" role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
