"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { AssignSheet, type Call } from "@/components/admin/lead-sheets";
import { LeadBarFlag } from "@/components/admin/lead-bar-flag";
import { useToast } from "@/components/admin/toast";
import { claimLead, declineOwnershipRequestAction, type ActionResult } from "@/lib/crm/actions";

/**
 * Actions on a lead the viewer sees at pool or summary level. Claim (pool), or assign / approve / decline (summary, with
 * team.assign). Every action is decided again by the database; on success the page reloads from the server, which then
 * returns the access level the viewer now has.
 */
export function LimitedLeadActions({
  leadId,
  version,
  mode,
  team = [],
  ownerId = null,
  actorIsFounder = false,
  request = null,
  canClaim = false,
}: {
  leadId: string;
  version: string | null;
  mode: "claim" | "assign";
  team?: { id: string; name: string; role: string }[];
  ownerId?: string | null;
  actorIsFounder?: boolean;
  request?: { id: string; kind: "reassign" | "release"; reason_code: string; reason_note: string | null; requested_by_name: string; suggested_owner: string | null } | null;
  /** Summary view of an unassigned lead, for someone who may claim it (a manager). */
  canClaim?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [lost, setLost] = useState(false);
  const [sheet, setSheet] = useState<"assign" | "approve" | null>(null);

  const call: Call = async (action, fields) => {
    const formData = new FormData();
    formData.set("leadId", leadId);
    if (version) formData.set("version", version);
    for (const [key, value] of Object.entries(fields)) {
      if (Array.isArray(value)) for (const item of value) formData.append(key, item);
      else formData.set(key, value);
    }
    try {
      return await action(formData);
    } catch {
      return { ok: false, error: "Connection lost. Nothing was changed. Try again." } satisfies ActionResult;
    }
  };

  async function claim() {
    setBusy("claim");
    setError("");
    const result = await call(claimLead, {});
    setBusy(null);
    if (!result.ok) {
      // Keep the page as it is so the message stays readable; refreshing would replace it with "isn't in the CRM".
      setError(result.error);
      // On a summary page the lead stays visible: show the new owner. On an enquiry page keep the message in place.
      if (mode === "assign") router.refresh();
      else setLost(true);
      return;
    }
    toast.show({ text: "Claimed. It’s yours.", tone: "ok" });
    router.refresh();
  }

  async function decline() {
    if (!request) return;
    setBusy("decline");
    setError("");
    const result = await call(declineOwnershipRequestAction, { requestId: request.id });
    setBusy(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast.show({ text: "Request declined." });
    router.refresh();
  }

  const done = (result: ActionResult) => {
    setSheet(null);
    toast.show({ text: result.notice || "Owner saved." });
    router.refresh();
  };

  return (
    <div className="grid gap-3">
      {mode === "claim" ? (
        <>
          {/* Phones: the lead page's fixed action bar, exactly where Claim has always been; the tab bar steps aside for it. */}
          <LeadBarFlag />
          <div
            className="crm-action-bar fixed inset-x-0 bottom-0 z-30 mx-auto grid gap-2 border-t border-line bg-card px-3 pt-2 sm:max-w-[40rem] sm:border-x lg:static lg:mx-0 lg:block lg:max-w-none lg:border-0 lg:bg-transparent lg:p-0"
            style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
          >
            {lost ? (
              <Button href="/admin/leads?view=unassigned" variant="secondary" size="l" block className="lg:w-auto">
                Back to unclaimed enquiries
              </Button>
            ) : (
              <Button variant="primary" size="l" block className="lg:w-auto" pending={busy === "claim"} onClick={() => void claim()}>
                Claim this enquiry
              </Button>
            )}
          </div>
        </>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canClaim ? (
            <Button variant="primary" pending={busy === "claim"} onClick={() => void claim()}>
              Claim
            </Button>
          ) : null}
          <Button variant="secondary" onClick={() => setSheet("assign")}>
            {ownerId ? "Change owner" : "Assign"}
          </Button>
          {request ? (
            <>
              <Button variant="secondary" onClick={() => setSheet("approve")}>
                Review request
              </Button>
              <Button variant="quiet" pending={busy === "decline"} onClick={() => void decline()}>
                Decline request
              </Button>
            </>
          ) : null}
        </div>
      )}
      {error ? (
        <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
          {error}
        </p>
      ) : null}
      <AssignSheet open={sheet === "assign"} onClose={() => setSheet(null)} call={call} team={team} ownerId={ownerId} actorIsFounder={actorIsFounder} onSaved={done} />
      <AssignSheet open={sheet === "approve"} onClose={() => setSheet(null)} call={call} team={team} ownerId={ownerId} actorIsFounder={actorIsFounder} request={request} onSaved={done} />
    </div>
  );
}
