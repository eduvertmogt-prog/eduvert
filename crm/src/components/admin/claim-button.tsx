"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { useToast } from "@/components/admin/toast";
import { claimLead, type ActionResult } from "@/lib/crm/actions";

/**
 * Claim an unassigned lead from a list row or the owner row of a lead. Uses the same atomic server action as everywhere else:
 * exactly one of several people pressing it at once gets the lead. Whoever loses is told who owns it (when they may see the
 * lead) and the row refreshes to show that owner; Founders keep full access either way.
 */
export function ClaimButton({ leadId, name, size = "s", className = "", dataTour }: { leadId: string; name: string; size?: "s" | "m"; className?: string; dataTour?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function claim() {
    if (busy) return;
    setBusy(true);
    const formData = new FormData();
    formData.set("leadId", leadId);
    const result: ActionResult = await claimLead(formData).catch(() => ({ ok: false, error: "Connection lost. Nothing was changed. Try again." }));
    setBusy(false);
    if (result.ok) toast.show({ text: "Claimed. It’s yours.", tone: "ok" });
    else toast.show({ text: result.error, tone: "error" });
    router.refresh();
  }
  return (
    <Button
      variant="secondary"
      size={size}
      pending={busy}
      onClick={() => void claim()}
      aria-label={`Claim ${name}`}
      data-tour={dataTour}
      className={`relative z-10 shrink-0 ${className}`}
    >
      Claim
    </Button>
  );
}
