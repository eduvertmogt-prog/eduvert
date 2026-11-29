"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { useToast } from "@/components/admin/toast";
import { resolveContactConflict, type ActionResult } from "@/lib/crm/actions";

/**
 * EduVert: record what the counsellor found about a contact conflict. Either answer closes the flag; neither merges contacts
 * or moves enquiries. The server re-checks that this person may edit the case.
 */
export function ConflictReview({ conflictId }: { conflictId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState("");
  async function decide(decision: "same_person" | "different_people") {
    if (busy) return;
    setBusy(decision);
    const formData = new FormData();
    formData.set("conflictId", conflictId);
    formData.set("decision", decision);
    const result: ActionResult = await resolveContactConflict(formData).catch(() => ({ ok: false, error: "Connection lost. Nothing was changed. Try again." }));
    setBusy("");
    toast.show({ text: result.ok ? result.notice || "Review recorded." : result.error, tone: result.ok ? "ok" : "error" });
    router.refresh();
  }
  return (
    <span className="mt-1.5 flex flex-wrap gap-2">
      <Button size="s" variant="secondary" pending={busy === "different_people"} disabled={busy !== ""} onClick={() => void decide("different_people")}>
        Different people
      </Button>
      <Button size="s" variant="secondary" pending={busy === "same_person"} disabled={busy !== ""} onClick={() => void decide("same_person")}>
        Same person
      </Button>
    </span>
  );
}
