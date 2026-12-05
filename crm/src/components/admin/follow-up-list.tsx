"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, Check, ClockAlert, Clock } from "lucide-react";
import { Button } from "@/components/admin/button";
import { ContactIcons } from "@/components/admin/channel-link";
import { ConflictBanner } from "@/components/admin/conflict-banner";
import { visibleMain } from "@/components/admin/visible";
import { MoveSheet, OutcomeSheet, type Call, type TeamStage } from "@/components/admin/lead-sheets";
import { useToast } from "@/components/admin/toast";
import { StageTag, toneText } from "@/components/admin/ui";
import { completeFollowUp, reopenFollowUp, rescheduleFollowUp, type ActionResult, type Conflict } from "@/lib/crm/actions";
import type { Tone } from "@/lib/crm/present";

export type FollowItem = {
  id: string;
  /** follow_ups.updated_at as text: the version Done and Reschedule must carry. */
  version: string;
  /** Only the lead's owner, or someone holding team.edit, may change a follow-up. */
  canEdit: boolean;
  leadOwner: string | null;
  leadId: string;
  /** leads.updated_at as text: Log & done can change the stage, which carries the lead's version. */
  leadVersion: string;
  name: string;
  /** Programme · intake. */
  programme: string;
  note: string;
  /** Who is following up. */
  owner: string;
  status: string;
  /** EduVert: the team's name for the stage. */
  stageLabel?: string | null;
  /** EduVert: the case's stage and its team's open stages, for the call sheet behind "Log & done". */
  stageKey?: string;
  stages?: TeamStage[];
  /** Null when the viewer does not see this lead in full: no Call or WhatsApp then. */
  whatsapp: string | null;
  /** Short due text for the row ("Overdue 1d", "Today 5 pm") and the fuller one for the Reschedule sheet. */
  due: { text: string; tone: Tone };
  dueFull: string;
  /** The Mine scope already says who it is for. */
  hideOwner?: boolean;
};

type RowConflict = { conflict: Conflict; retry: (version: string) => void };

/**
 * One follow-up per row (76px on a phone, a table-like grid from 1024px):
 *   [check]  name                [Reschedule] [Call] [WhatsApp]
 *            Overdue 1d · note
 *            stage · who
 * The check is the primary path, "Log & done": it opens the same outcome sheet as the lead page, and saving records the call
 * and completes this follow-up in one statement. "Done, no call" and Reschedule offer an 8-second Undo. Rows for leads you do
 * not own are read-only and say who owns them.
 */
export function FollowUpList({ items, fromQuery = "from=followups" }: { items: FollowItem[]; fromQuery?: string }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [conflicts, setConflicts] = useState<Record<string, RowConflict>>({});
  const [moving, setMoving] = useState<FollowItem | null>(null);
  const [logging, setLogging] = useState<FollowItem | null>(null);

  const hide = (id: string) => {
    // Focus moves to the next row (or the one above, or the page) so a keyboard user is not dropped at the top.
    const visible = items.filter((entry) => !gone.has(entry.id));
    const index = visible.findIndex((entry) => entry.id === id);
    const target = visible[index + 1] ?? visible[index - 1];
    setGone((previous) => new Set(previous).add(id));
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const next = target ? document.getElementById(`fu-check-${target.id}`) ?? document.getElementById(`fu-link-${target.id}`) : visibleMain();
        next?.focus({ preventScroll: true });
      }),
    );
  };
  const show = (id: string) =>
    setGone((previous) => {
      const next = new Set(previous);
      next.delete(id);
      return next;
    });

  /** A server action for one row's lead. The lead version goes along for stage changes; `fields.version` overrides it. */
  const callFor =
    (item: FollowItem): Call =>
    async (action, fields) => {
      const formData = new FormData();
      formData.set("leadId", item.leadId);
      formData.set("version", item.leadVersion);
      for (const [key, value] of Object.entries(fields)) {
        if (Array.isArray(value)) for (const entry of value) formData.append(key, entry);
        else formData.set(key, value);
      }
      try {
        const result = await action(formData);
        // The action replies as soon as the change is saved; the page refreshes in the background.
        if (result.ok) router.refresh();
        return result;
      } catch {
        return { ok: false, error: "Connection lost. Nothing was saved. Try again." } satisfies ActionResult;
      }
    };

  const clearConflict = (id: string) =>
    setConflicts((previous) => {
      const next = { ...previous };
      delete next[id];
      return next;
    });

  function raise(item: FollowItem, conflict: Conflict, retry: (version: string) => void) {
    setConflicts((previous) => ({ ...previous, [item.id]: { conflict, retry } }));
    router.refresh();
  }

  /** Done without a call. */
  function completeItem(item: FollowItem, version = item.version) {
    if (busy) return;
    setBusy(item.id);
    setLogging(null);
    void (async () => {
      const result = await callFor(item)(completeFollowUp, { followUpId: item.id, version });
      setBusy("");
      if (!result.ok) {
        if (result.conflict) raise(item, result.conflict, (fresh) => completeItem(item, fresh));
        else toast.show({ text: result.error, tone: "error", action: { label: "Retry", onClick: () => completeItem(item, version) } });
        return;
      }
      clearConflict(item.id);
      hide(item.id);
      const from = result.followUpVersion;
      toast.show({
        text: `Follow-up with ${item.name} marked done.`,
        action: from
          ? {
              label: "Undo",
              onClick: () =>
                void (async () => {
                  const undone = await callFor(item)(reopenFollowUp, { followUpId: item.id, version: from });
                  if (!undone.ok) return toast.show({ text: undone.error, tone: "error" });
                  show(item.id);
                  toast.show({ text: "Change undone." });
                })(),
            }
          : undefined,
      });
    })();
  }

  function onMoved(item: FollowItem, result: ActionResult) {
    setMoving(null);
    const previous = result.previous;
    const from = result.followUpVersion;
    toast.show({
      text: `Follow-up with ${item.name} rescheduled.`,
      action:
        previous?.dueAt !== undefined && from
          ? {
              label: "Undo",
              onClick: () =>
                void (async () => {
                  const undone = await callFor(item)(rescheduleFollowUp, { followUpId: item.id, dueAt: previous.dueAt ?? "", note: previous.note ?? "", exactNote: "1", version: from });
                  if (!undone.ok) return toast.show({ text: undone.error, tone: "error" });
                  toast.show({ text: "Change undone." });
                })(),
            }
          : undefined,
    });
  }

  return (
    <>
      <ul className="border-b border-line">
        {items
          .filter((item) => !gone.has(item.id))
          .map((item) => {
            const conflict = conflicts[item.id];
            return (
              <li key={item.id} className="relative after:absolute after:right-0 after:bottom-0 after:left-8 after:h-px after:bg-line last:after:hidden">
                <div className="flex min-h-[76px] items-center lg:min-h-[52px]">
                  {item.canEdit ? (
                    <button
                      type="button"
                      id={`fu-check-${item.id}`}
                      aria-label={`Log and finish the follow-up with ${item.name}`}
                      disabled={busy !== ""}
                      onClick={() => setLogging(item)}
                      className="group ml-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md hover:bg-rail active:bg-pressed disabled:opacity-60"
                    >
                      <span className="flex h-6 w-6 items-center justify-center rounded-full border-[1.5px] border-control text-ink-3 group-hover:text-ink group-active:border-ink group-active:bg-ink group-active:text-white">
                        {busy === item.id ? <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-line-strong border-t-ink" /> : <Check aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={3} />}
                      </span>
                    </button>
                  ) : (
                    <span aria-hidden="true" className="ml-1 inline-flex h-11 w-11 shrink-0 items-center justify-center text-ink-3">
                      <CalendarClock className="h-5 w-5" strokeWidth={1.75} />
                    </span>
                  )}
                  <Link id={`fu-link-${item.id}`} href={`/admin/leads/${item.leadId}?${fromQuery}`} className="grid min-w-0 flex-1 gap-0.5 py-[9px] pr-1 pl-1 active:bg-rail lg:grid-cols-[minmax(8rem,1.3fr)_7rem_minmax(0,1.2fr)_12rem] xl:grid-cols-[minmax(0,1.3fr)_7rem_minmax(0,1.2fr)_15rem] lg:items-center lg:gap-4 lg:py-2 lg:hover:bg-rail">
                    <span className="t-row truncate">{item.name}</span>
                    <span className="flex min-w-0 items-center gap-1.5 text-[12px] leading-4 lg:contents">
                      <span className={`inline-flex shrink-0 items-center gap-1 font-medium whitespace-nowrap ${item.due.tone === "neutral" ? "text-ink-2" : toneText[item.due.tone]}`}>
                        {item.due.tone === "danger" ? <ClockAlert aria-hidden="true" className="h-3 w-3" strokeWidth={2} /> : item.due.tone === "warn" ? <CalendarClock aria-hidden="true" className="h-3 w-3" strokeWidth={2} /> : null}
                        {item.due.text}
                      </span>
                      {item.note ? <span className="min-w-0 truncate text-ink-2 before:mr-1.5 before:content-['·'] lg:before:content-none">{item.note}</span> : <span className="hidden lg:block" />}
                    </span>
                    <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[12px] leading-4 text-ink-3 lg:mt-0">
                      <StageTag status={item.status} label={item.stageLabel} />
                      {item.canEdit && item.hideOwner ? null : <span className="min-w-0 truncate">{item.canEdit ? item.owner : item.leadOwner ? `Owned by ${item.leadOwner}` : "Unassigned"}</span>}
                    </span>
                  </Link>
                  {item.canEdit ? (
                    <Button variant="quiet" onClick={() => setMoving(item)} disabled={busy !== ""} aria-label={`Reschedule follow-up for ${item.name}`} className="w-11 shrink-0 px-0 min-[400px]:w-auto min-[400px]:min-w-16 min-[400px]:px-2.5">
                      <Clock aria-hidden="true" className="h-[18px] w-[18px] text-ink-2 min-[400px]:hidden" strokeWidth={1.75} />
                      <span className="hidden min-[400px]:inline">Reschedule</span>
                    </Button>
                  ) : (
                    <span aria-hidden="true" className="hidden w-16 shrink-0 lg:block" />
                  )}
                  {item.whatsapp ? <ContactIcons leadId={item.leadId} whatsapp={item.whatsapp} name={item.name} whatsAppFromWide /> : <span aria-hidden="true" className="w-11 shrink-0" />}
                </div>
                {conflict ? (
                  <div className="px-4 pb-3">
                    <ConflictBanner
                      conflict={conflict.conflict}
                      busy={busy === item.id}
                      onRetry={() => conflict.retry(conflict.conflict.version)}
                      onKeep={() => clearConflict(item.id)}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
      </ul>
      {logging ? (
        <OutcomeSheet
          open
          onClose={() => setLogging(null)}
          leadId={logging.leadId}
          status={logging.status}
          stages={logging.stages ?? []}
          stageKey={logging.stageKey ?? ""}
          initialKind=""
          nextHref={null}
          call={callFor(logging)}
          completes={{ id: logging.id, version: logging.version, title: logging.name }}
          onDoneOnly={() => completeItem(logging)}
          onSaved={(result, info) => {
            const item = logging;
            setLogging(null);
            hide(item.id);
            toast.show({ text: info.followUp ? "Call logged, follow-up done, next one scheduled." : "Call logged and follow-up done." });
            void result;
          }}
        />
      ) : null}
      <MoveSheet
        open={moving !== null}
        onClose={() => setMoving(null)}
        call={moving ? callFor(moving) : async () => ({ ok: false, error: "" })}
        item={moving ? { id: moving.id, version: moving.version, note: moving.note, dueLabel: moving.dueFull, name: moving.name } : null}
        onSaved={(result) => {
          if (moving) onMoved(moving, result);
        }}
      />
    </>
  );
}
