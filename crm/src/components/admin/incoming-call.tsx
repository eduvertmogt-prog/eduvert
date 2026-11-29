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

/**
 * A prospect calls an associate directly. The associate types the caller's full number; an unclaimed enquiry with exactly
 * that number shows its enquiry ID, programme and intake, source and time received (nothing identifying) with Claim. A lead someone
 * else owns looks exactly like no match. Partial numbers are refused and lookups are rate-limited on the server.
 */
export function IncomingCallButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" size="s" onClick={() => setOpen(true)}>
        <PhoneIncoming aria-hidden="true" className="h-4 w-4" />
        Incoming call
      </Button>
      {open ? <IncomingCallSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function IncomingCallSheet({ onClose }: { onClose: () => void }) {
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
        found?.outcome === "pool" ? (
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
          hint="All 10 digits. Only an unclaimed enquiry with exactly this number is found."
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
          <div className="grid gap-1 rounded-lg border border-line bg-sidebar p-3 text-[14px] leading-5">
            <p className="font-semibold text-ink">Enquiry {found.reference}</p>
            <p className="text-ink-2">{found.programme || "General enquiry"}</p>
            <p className="text-[13px] leading-[18px] text-ink-3">
              {found.source ? `via ${found.source} · ` : ""}received {found.receivedAt ? formatIst(found.receivedAt) : "—"}
            </p>
            <p className="mt-1 text-[13px] leading-[18px] text-ink-2">Claim it to see the name and details. If someone else claims it first, you’ll be told.</p>
          </div>
        ) : null}
        {found?.outcome === "yours" || found?.outcome === "visible" ? (
          <p className="text-[14px] leading-5 text-ink-2">
            {found.outcome === "yours" ? "This caller is already your lead. " : "This caller has a lead in the CRM. "}
            <Link href={`/admin/leads/${found.leadId}`} className="font-medium text-ink underline underline-offset-4" onClick={onClose}>
              Open it
            </Link>
          </p>
        ) : null}
        {found?.outcome === "none" ? <p className="text-[14px] leading-5 text-ink-2">No unclaimed enquiry has this number. Check the digits, or log it as a new enquiry with a Founder.</p> : null}
        {error ? (
          <p id="incoming-error" role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
