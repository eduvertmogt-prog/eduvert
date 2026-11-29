"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Banknote, BadgeCheck, ChevronRight, CircleDashed, Flame, IndianRupee, Phone, Plus, Snowflake, Sun, UserRound, UserRoundCheck, Mail } from "lucide-react";
import { WhatsAppIcon } from "@/components/admin/whatsapp-icon";
import { Button, buttonClass } from "@/components/admin/button";
import { LeadBarFlag } from "@/components/admin/lead-bar-flag";
import { ChannelLink } from "@/components/admin/channel-link";
import { ChoiceGroup } from "@/components/admin/choice";
import { ConflictBanner } from "@/components/admin/conflict-banner";
import { clearDraft, draftKey, readDraft, takeReturnPrompt, writeDraft } from "@/components/admin/drafts";
import { Field, textareaClass } from "@/components/admin/field";
import {
  AssignSheet,
  RequestOwnershipSheet,
  CloseDealSheet,
  MoveSheet,
  OutcomeSheet,
  PaymentSheet,
  QualifySheet,
  ReopenSheet,
  ScheduleSheet,
  type Call,
} from "@/components/admin/lead-sheets";
import { StageGlyph, qualityHue, stageHue } from "@/components/admin/stage";
import { useToast } from "@/components/admin/toast";
import { OwnerAvatar, QualityMark, StageTag, toneText } from "@/components/admin/ui";
import { reasonLabel } from "@/lib/crm/access";
import {
  cancelOwnershipRequestAction,
  claimLead,
  declineOwnershipRequestAction,
  completeFollowUp,
  reopenFollowUp,
  rescheduleFollowUp,
  setLeadQuality,
  changeLeadStatus,
  addNote,
  undoQuality,
  undoStatusChange,
  type ActionResult,
  type Conflict,
  type Previous,
} from "@/lib/crm/actions";
import { CONTACT_OPTIONS, OPEN_STAGES, QUALITY_OPTIONS, phoneHref, statusLabel, whatsAppHref } from "@/lib/crm/labels";
import type { Tone } from "@/lib/crm/present";

export type WorkspaceLead = {
  id: string;
  /** leads.updated_at as text: the version every change must carry. */
  version: string;
  /** The owner, or someone holding team.edit (decided by the database). Everyone else sees the lead read-only. */
  canEdit: boolean;
  /** team.edit: may give a follow-up to someone other than the owner. */
  canChooseAssignee: boolean;
  /** team.assign, within scope (a manager cannot move a Founder's lead). */
  canAssign: boolean;
  /** Founders may assign to Founders; managers may not. */
  actorIsFounder: boolean;
  /** The viewer may claim this lead now (holds leads.claim, no owner yet, still open). */
  canClaimHere: boolean;
  /** The viewer owns the lead but cannot move it: they may ask a Founder or manager. */
  canRequest: boolean;
  pendingRequest: { id: string; kind: "reassign" | "release"; reason_code: string; reason_note: string | null; requested_by: string; requested_by_name: string; suggested_owner: string | null } | null;
  status: string;
  /** EduVert: the case's team stage, the team's open stages (in order) and the current stage's name. */
  stageKey: string;
  stages: { key: string; label: string; phase: string }[];
  stageLabel: string | null;
  /** The team's names for its closing stages, for the Close sheet. */
  closeLabels?: { won: string; lost: string };
  quality: string;
  assignedTo: string | null;
  ownerName: string | null;
  formStatus: "incomplete" | "complete";
  /** Present: this page is only drawn with full access. */
  whatsapp: string;
  phoneDisplay: string;
  /** The enquirer's email: the contact action when there is no phone (email-only enquiries). */
  email?: string | null;
  qualifiedNow: boolean;
  qualificationLabel: string;
  qualificationNote: string | null;
  paymentRecorded: boolean;
  paymentLabel: string;
  paymentDetail: string | null;
  /** "₹75,000", or null when no deal value is set. The label "Pipeline value" is drawn by the page. */
  pipelineAmount: string | null;
  closedLabel: string | null;
  lostReason: string | null;
};

export type WorkspaceFollowUp = { id: string; version: string; /** IST weekday ("THU" is drawn from "Thu") and day of month for the date tile. */ dueWeekday: string; dueDay: string; /** Overdue or due today: logging a call outcome completes it on the server. */ dueNow: boolean; dueSentence: string; dueText: string; dueTone: Tone; note: string; owner: string };

type ConflictState = { where: "stage" | "quality" | "follow"; conflict: Conflict; retry: (version: string) => void; seenVersion: string };
type MoveTarget = { id: string; version: string; note: string; dueLabel: string };
type SheetName = "outcome" | "schedule" | "move" | "close" | "reopen" | "assign" | "approve" | "request" | "qualify" | "payment" | null;

const QUALITY_ICON = { hot: Flame, warm: Sun, cold: Snowflake, unrated: CircleDashed } as const;
const STAGE_OPTIONS = OPEN_STAGES.map((option) => ({ ...option, ...stageHue(option.value), glyph: <StageGlyph status={option.value} size={14} /> }));
const QUALITY_CHOICES = QUALITY_OPTIONS.map((option) => {
  const Icon = QUALITY_ICON[option.value];
  return { ...option, ...qualityHue(option.value), glyph: <Icon className="h-3.5 w-3.5" strokeWidth={2} /> };
});
/** Date tile tones: overdue, due today, later. */
const TILE = {
  danger: "border-danger-line bg-danger-soft text-danger",
  warn: "border-warn-line bg-warn-soft text-warn",
  later: "border-line-strong bg-card text-ink",
} as const;

const NOT_PERMITTED = /no longer own|can change this lead|Claim this lead first|Lead not found|no longer exists/i;

/**
 * The interactive part of the lead page. Edits are limited to the owner and founders (the server enforces it; this
 * only decides what to offer). Every change carries the version it was made from; a conflict is shown next to the
 * control, never overwritten. Stage, quality, Done and Move offer an 8-second Undo through the shared toast.
 */
export function LeadWorkspace({
  lead,
  followUps,
  selfId,
  team,
  nextHref,
  header,
  lastTouch,
  before,
  activity,
  source,
}: {
  lead: WorkspaceLead;
  followUps: WorkspaceFollowUp[];
  selfId: string;
  team: { id: string; name: string; role: string }[];
  nextHref: string | null;
  header: ReactNode;
  lastTouch: ReactNode;
  before: ReactNode;
  activity: ReactNode;
  source: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  // Desktop right column: sticky 24px from the top while it fits the window. When it is taller (Activity expanded),
  // the offset goes negative so the column scrolls with the page until Source is in view, then sticks there.
  const asideRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = asideRef.current;
    if (!el) return;
    const place = () => el.style.setProperty("--crm-aside-top", `${Math.min(24, window.innerHeight - el.offsetHeight - 24)}px`);
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, []);
  const [sheet, setSheet] = useState<SheetName>(null);
  const [outcomeKind, setOutcomeKind] = useState("");
  const [moving, setMoving] = useState<MoveTarget | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [prompt, setPrompt] = useState(false);
  // The chip shows the new choice the moment it is tapped and keeps showing it until the refreshed page (a new version)
  // arrives or the save fails. Plain state, not a transition, so feedback never waits for the router.
  const [chosen, setChosen] = useState<{ from: string; stage?: string; quality?: string } | null>(null);
  // With team stages the picker works in stage keys; the phase (status) follows from the chosen stage.
  const useStages = lead.stages.length > 0;
  const chosenStage = chosen && chosen.from === lead.version && chosen.stage ? chosen.stage : null;
  const stageKey = useStages ? chosenStage ?? lead.stageKey : "";
  const status = useStages ? lead.stages.find((stage) => stage.key === stageKey)?.phase ?? lead.status : chosenStage ?? lead.status;
  const stageName = (key: string) => (useStages ? lead.stages.find((stage) => stage.key === key)?.label ?? statusLabel(status) : statusLabel(key));
  const quality = chosen && chosen.from === lead.version && chosen.quality ? chosen.quality : lead.quality;
  // After a save the action returns the new version. Use it until the refreshed page props catch up.
  const [versionOverride, setVersionOverride] = useState<{ from: string; value: string } | null>(null);
  const version = versionOverride && versionOverride.from === lead.version ? versionOverride.value : lead.version;
  const { canEdit } = lead;
  const closed = lead.status === "won" || lead.status === "lost";

  /** Runs a server action for this lead. Adds the lead id and the current version unless `fields.version` is given. */
  const call: Call = async (action, fields) => {
    const formData = new FormData();
    formData.set("leadId", lead.id);
    formData.set("version", version);
    for (const [key, value] of Object.entries(fields)) {
      if (Array.isArray(value)) {
        formData.delete(key);
        for (const item of value) formData.append(key, item);
      } else {
        formData.set(key, value);
      }
    }
    let result: ActionResult;
    try {
      result = await action(formData);
    } catch {
      result = { ok: false, error: "Connection lost. Nothing was saved. Try again." };
    }
    if (result.ok && result.version) setVersionOverride({ from: lead.version, value: result.version });
    // The action replies as soon as the change is saved; the page is refreshed in the background (and the router cache cleared).
    if (result.ok) router.refresh();
    // Ownership changed under this tab: refresh, so the page becomes read-only.
    if (!result.ok && NOT_PERMITTED.test(result.error)) router.refresh();
    return result;
  };

  /** A refused change: remember it, and refresh the page so "Now saved" can be read from the real, current data. */
  function raise(where: ConflictState["where"], detail: Conflict, retry: (version: string) => void) {
    setConflict({ where, conflict: detail, retry, seenVersion: lead.version });
    router.refresh();
  }

  /**
   * The conflict as the user should see it now. Once the page has refreshed (the version moved on), "Now saved" is rebuilt from
   * the fresh props instead of the value that was true when the change was refused, and a conflict whose saved value now
   * equals what the user tried disappears.
   */
  const live: ConflictState | null = (() => {
    if (!conflict) return null;
    if (conflict.seenVersion === lead.version) return conflict;
    const current = conflict.where === "stage" ? lead.stageLabel ?? statusLabel(lead.status) : conflict.where === "quality" ? (QUALITY_OPTIONS.find((item) => item.value === lead.quality)?.label ?? lead.quality) : conflict.conflict.current;
    if (conflict.where !== "follow" && current === conflict.conflict.attempted) return null;
    return { ...conflict, conflict: { ...conflict.conflict, current, version: lead.version, summary: undefined } };
  })();

  /** A refused or failed save. Anything that is not a permission problem can be retried from the toast. */
  function fail(result: ActionResult, retry?: () => void) {
    toast.show({
      text: result.error || "That change was not saved.",
      tone: "error",
      action: retry && !NOT_PERMITTED.test(result.error) ? { label: "Retry", onClick: retry } : undefined,
    });
  }

  /* Prompt after a call ---------------------------------------------------------------------------------- */
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === "visible" && takeReturnPrompt(lead.id)) setPrompt(true);
    };
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    check();
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [lead.id]);

  function openOutcome(kind = "") {
    setOutcomeKind(kind);
    setPrompt(false);
    setSheet("outcome");
  }

  /* Stage and quality (with Undo) ------------------------------------------------------------------------ */
  function undoStage(previous: Previous, from: string) {
    void (async () => {
      const result = await call(undoStatusChange, {
        status: previous.status ?? "new",
        ...(useStages && previous.stageKey ? { stage: previous.stageKey } : {}),
        lostReason: previous.lostReason ?? "",
        closedAt: previous.closedAt ?? "",
        dealValue: previous.dealValue == null ? "" : String(previous.dealValue),
        version: from,
      });
      if (!result.ok) {
        if (result.conflict) raise("stage", result.conflict, () => router.refresh());
        else fail(result);
        return;
      }
      setChosen({ from: lead.version, stage: useStages ? previous.stageKey ?? lead.stageKey : previous.status ?? "new" });
      toast.show({ text: result.notice || "Change undone." });
    })();
  }

  function offerUndo(text: string, result: ActionResult, run: () => void) {
    toast.show({ text, action: result.version || result.followUpVersion ? { label: "Undo", onClick: run } : undefined });
  }

  function changeStage(next: string, versionOverrideValue?: string) {
    if (next === (useStages ? stageKey : status) || busy) return;
    const target: Record<string, string> = useStages ? { stage: next } : { status: next };
    setBusy("stage");
    setConflict(null);
    void (async () => {
      setChosen((previous) => ({ ...(previous?.from === lead.version ? previous : {}), from: lead.version, stage: next }));
      const result = await call(changeLeadStatus, versionOverrideValue ? { ...target, version: versionOverrideValue } : target);
      setBusy(null);
      if (!result.ok) {
        setChosen(null);
        if (result.conflict) raise("stage", result.conflict, (fresh) => changeStage(next, fresh));
        else fail(result, () => changeStage(next));
        return;
      }
      const previous = result.previous;
      if (previous && !lead.paymentRecorded) offerUndo(`Stage changed to ${stageName(next)}.`, result, () => undoStage(previous, result.version ?? version));
      else toast.show({ text: `Stage changed to ${stageName(next)}.` });
    })();
  }

  function changeQuality(next: string, versionOverrideValue?: string) {
    if (next === quality || busy) return;
    setBusy("quality");
    setConflict(null);
    void (async () => {
      setChosen((previous) => ({ ...(previous?.from === lead.version ? previous : {}), from: lead.version, quality: next }));
      const result = await call(setLeadQuality, versionOverrideValue ? { quality: next, version: versionOverrideValue } : { quality: next });
      setBusy(null);
      if (!result.ok) {
        setChosen(null);
        if (result.conflict) raise("quality", result.conflict, (fresh) => changeQuality(next, fresh));
        else fail(result, () => changeQuality(next));
        return;
      }
      const previous = result.previous?.quality;
      const from = result.version ?? version;
      if (previous) {
        offerUndo("Quality saved.", result, () => {
          void (async () => {
            const undone = await call(undoQuality, { quality: previous, version: from });
            if (!undone.ok) {
              if (undone.conflict) raise("quality", undone.conflict, () => router.refresh());
              else fail(undone);
              return;
            }
            setChosen({ from: lead.version, quality: previous });
            toast.show({ text: "Change undone." });
          })();
        });
      } else {
        toast.show({ text: "Quality saved." });
      }
    })();
  }

  function decideRequest(kind: "decline" | "withdraw") {
    const request = lead.pendingRequest;
    if (busy || !request) return;
    setBusy(kind);
    void (async () => {
      const result = await call(kind === "decline" ? declineOwnershipRequestAction : cancelOwnershipRequestAction, { requestId: request.id });
      setBusy(null);
      if (!result.ok) return fail(result);
      toast.show({ text: result.notice || (kind === "decline" ? "Request declined." : "Request withdrawn.") });
      router.refresh();
    })();
  }

  function claim() {
    if (busy) return;
    setBusy("claim");
    void (async () => {
      const result = await call(claimLead, {});
      setBusy(null);
      if (!result.ok) {
        // Lost the race: say who won (when this person may see it) and show the current owner.
        toast.show({ text: result.error, tone: "error" });
        router.refresh();
        return;
      }
      toast.show({ text: "Lead claimed. It’s yours." });
      router.refresh();
    })();
  }

  /* Follow-ups (with Undo) ------------------------------------------------------------------------------- */
  function completeItem(item: WorkspaceFollowUp) {
    if (busy) return;
    setBusy(`done-${item.id}`);
    setConflict(null);
    void (async () => {
      const result = await call(completeFollowUp, { followUpId: item.id, version: item.version });
      setBusy(null);
      if (!result.ok) {
        if (result.conflict) raise("follow", result.conflict, () => router.refresh());
        else fail(result, () => completeItem(item));
        return;
      }
      const from = result.followUpVersion;
      offerUndo("Follow-up marked done.", result, () => {
        if (!from) return;
        void (async () => {
          const undone = await call(reopenFollowUp, { followUpId: item.id, version: from });
          if (!undone.ok) {
            if (undone.conflict) raise("follow", undone.conflict, () => router.refresh());
            else fail(undone);
            return;
          }
          toast.show({ text: undone.notice || "Change undone." });
        })();
      });
    })();
  }

  function onMoved(result: ActionResult, item: { id: string }) {
    setSheet(null);
    setMoving(null);
    const previous = result.previous;
    const from = result.followUpVersion;
    if (previous?.dueAt !== undefined && from) {
      offerUndo("Follow-up moved.", result, () => {
        void (async () => {
          const undone = await call(rescheduleFollowUp, { followUpId: item.id, dueAt: previous.dueAt ?? "", note: previous.note ?? "", exactNote: "1", version: from });
          if (!undone.ok) {
            if (undone.conflict) raise("follow", undone.conflict, () => router.refresh());
            else fail(undone);
            return;
          }
          toast.show({ text: "Change undone." });
        })();
      });
    } else {
      toast.show({ text: "Follow-up moved." });
    }
  }

  const pendingFollow = followUps.length > 0;
  const canLog = canEdit && !closed;
  const canQualifyOrPay = lead.formStatus === "complete";

  // Below 400px the bar buttons keep their labels but use 12px side padding, so Call, WhatsApp and Log call (or the
  // icon pair, Log call and Next) fit side by side down to 360px. Wider screens keep the standard 20px.
  const tight = "max-[399px]:px-3";
  const contact = (compact: boolean) => !lead.whatsapp ? (
    lead.email ? (
      <a href={`mailto:${lead.email}`} className={buttonClass({ variant: "secondary", size: "l", className: compact ? "px-0" : tight })} aria-label={`Email ${lead.email}`}>
        <Mail aria-hidden="true" className="h-[18px] w-[18px] shrink-0" strokeWidth={1.75} />
        {compact ? <span className="sr-only">Email</span> : "Email"}
      </a>
    ) : null
  ) : (
    <>
      <ChannelLink href={phoneHref(lead.whatsapp)} leadId={lead.id} channel="phone" label={`Call ${lead.phoneDisplay}`} className={buttonClass({ variant: "secondary", size: "l", className: compact ? "px-0" : tight })}>
        <Phone aria-hidden="true" className="h-[18px] w-[18px] shrink-0" strokeWidth={1.75} />
        {compact ? <span className="sr-only">Call</span> : "Call"}
      </ChannelLink>
      <ChannelLink href={whatsAppHref(lead.whatsapp)} leadId={lead.id} channel="whatsapp" label={`WhatsApp ${lead.phoneDisplay}`} className={buttonClass({ variant: "secondary", size: "l", className: compact ? "px-0" : tight })}>
        <WhatsAppIcon className="h-[18px] w-[18px] text-wa" />
        {compact ? <span className="sr-only">WhatsApp</span> : "WhatsApp"}
      </ChannelLink>
    </>
  );

  // A team member on an unassigned lead claims it from the bar. A closed lead has no bar action: Reopen lives in Sales.
  const claimable = !canEdit && !lead.ownerName;
  const primaryAction = canLog ? (
    <Button variant="primary" size="l" className={tight} onClick={() => openOutcome()}>
      Log call
    </Button>
  ) : claimable ? (
    <Button variant="primary" size="l" className={tight} pending={busy === "claim"} onClick={claim}>
      Claim
    </Button>
  ) : null;

  // Call and WhatsApp shrink to icons when there is a Next to make room for.
  const compact = Boolean(nextHref);
  const barColumns = [compact ? "3rem" : "1fr", compact ? "3rem" : "1fr", primaryAction ? (compact ? "minmax(0,1fr)" : "1.4fr") : null, nextHref ? (primaryAction ? "auto" : "minmax(0,1fr)") : null].filter(Boolean).join(" ");

  const nextLink = nextHref ? (
    <Link href={nextHref} className={buttonClass({ variant: "secondary", size: "l", className: tight })}>
      Next <ChevronRight aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
    </Link>
  ) : null;

  const stageOptions = useStages
    ? lead.stages.map((stage) => ({ value: stage.key, label: stage.label, ...stageHue(stage.phase), glyph: <StageGlyph status={stage.phase} size={14} /> }))
    : STAGE_OPTIONS;
  const ownerLabel = lead.ownerName ?? "Unassigned";

  return (
    <>
      <section className="border-b border-line px-4 py-4 lg:px-0 lg:py-6 xl:grid xl:grid-cols-[minmax(0,1fr)_auto] xl:items-end xl:gap-x-8">
        {header}
        <div className="mt-4 hidden flex-wrap gap-2 lg:flex xl:mt-0">
          {contact(false)}
          {primaryAction}
          {nextLink}
        </div>
      </section>

      <div className="pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-0">
        {prompt && canLog ? (
          <section aria-label="How did the call go" className="crm-prompt mx-4 my-3 grid gap-2 rounded-lg border border-brand-line bg-brand-tint p-3 lg:mx-0 lg:mt-4 lg:mb-0">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[15px] leading-5 font-semibold">How did it go?</p>
              <Button variant="quiet" size="s" className="-my-1.5 -mr-2" onClick={() => setPrompt(false)}>
                Dismiss
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2 lg:flex lg:flex-wrap">
              {CONTACT_OPTIONS.map((option) => (
                <Button key={option.value} variant="secondary" className="px-2 leading-[18px] whitespace-normal lg:px-4" onClick={() => openOutcome(option.value)}>
                  {option.label}
                </Button>
              ))}
            </div>
          </section>
        ) : null}

        {!canEdit ? (
          <p role="note" className="crm-strip mx-4 my-3 flex items-start gap-2.5 rounded-lg border border-line bg-sidebar p-3 text-[13px] leading-[18px] text-ink-2 lg:mx-0 lg:mt-4 lg:mb-0 lg:max-w-[720px]">
            <UserRound aria-hidden="true" className="mt-px h-4 w-4 shrink-0 text-ink-3" strokeWidth={1.75} />
            <span className="min-w-0">
              {lead.ownerName ? `Owned by ${lead.ownerName}. Only ${lead.ownerName} can change this lead.` : "Claim this lead to work on it."}
            </span>
          </p>
        ) : null}

        <div className="flex flex-col lg:mt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_1px_340px] lg:items-start xl:grid-cols-[minmax(0,672px)_1px_minmax(400px,1fr)]">
          <div className="crm-col contents lg:block lg:min-w-0 lg:pr-6 xl:pr-8">
            {lastTouch}
            {/* Phones read top to bottom in one column, so Before you call sits here in the DOM (and for screen readers). From 1024 the right column shows it instead. */}
            <div className="lg:hidden">{before}</div>

            <Block title="Case" className="crm-sales">
              <div className="grid gap-4">
                {closed ? (
                  <div className="crm-prow">
                    <p className="crm-prow-lab">
                      <CircleDashed aria-hidden="true" className="crm-prow-ic" strokeWidth={1.75} />
                      Stage
                    </p>
                    <div className="crm-prow-val flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <StageTag status={lead.status} label={lead.stageLabel} />
                        {lead.closedLabel ? <span className="text-[13px] leading-[18px] text-ink-2">{lead.closedLabel}</span> : null}
                      </p>
                      {canEdit ? (
                        <Button variant="secondary" onClick={() => setSheet("reopen")}>
                          Reopen
                        </Button>
                      ) : null}
                    </div>
                    {lead.lostReason ? <p className="crm-prow-sub text-[13px] leading-[18px] text-ink-2">Reason: {lead.lostReason}</p> : null}
                  </div>
                ) : canEdit ? (
                  <ChoiceGroup variant="property" legend="Stage" legendIcon={<CircleDashed aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />} name="stage" options={stageOptions} value={useStages ? stageKey : status} onChange={(next) => changeStage(next)} disabled={busy !== null} />
                ) : (
                  <div className="crm-prow">
                    <p className="crm-prow-lab">
                      <CircleDashed aria-hidden="true" className="crm-prow-ic" strokeWidth={1.75} />
                      Stage
                    </p>
                    <div className="crm-prow-val">
                      <StageTag status={status} label={useStages ? stageName(stageKey) : null} />
                    </div>
                  </div>
                )}
                {live?.where === "stage" ? (
                  <div className="crm-prow-conflict">
                    <ConflictBanner conflict={live.conflict} onRetry={() => live.retry(live.conflict.version)} onKeep={() => setConflict(null)} busy={busy !== null} />
                  </div>
                ) : null}

                {canEdit ? (
                  <ChoiceGroup variant="property" legend="Quality" legendIcon={<Flame aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />} name="quality" options={QUALITY_CHOICES} value={quality} onChange={(next) => changeQuality(next)} disabled={busy !== null} />
                ) : (
                  <div className="crm-prow">
                    <p className="crm-prow-lab">
                      <Flame aria-hidden="true" className="crm-prow-ic" strokeWidth={1.75} />
                      Quality
                    </p>
                    <div className="crm-prow-val">
                      <QualityMark quality={quality} />
                    </div>
                  </div>
                )}
                {live?.where === "quality" ? (
                  <div className="crm-prow-conflict">
                    <ConflictBanner conflict={live.conflict} onRetry={() => live.retry(live.conflict.version)} onKeep={() => setConflict(null)} busy={busy !== null} />
                  </div>
                ) : null}

                <div className="crm-prow">
                  <p className="crm-prow-lab">
                    <UserRoundCheck aria-hidden="true" className="crm-prow-ic" strokeWidth={1.75} />
                    Owner
                  </p>
                  <div className="crm-prow-val flex items-center justify-between gap-3">
                    <p className="flex min-w-0 items-center gap-2 text-[15px] leading-5 font-semibold lg:text-[14px]">
                      <OwnerAvatar name={lead.ownerName} size={20} self={lead.assignedTo === selfId} />
                      <span className={`line-clamp-2 break-words ${lead.ownerName ? "" : "font-normal text-ink-3"}`}>{ownerLabel}</span>
                    </p>
                    {lead.canClaimHere ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <Button variant="secondary" size="s" pending={busy === "claim"} onClick={claim} data-tour="claim">
                          Claim
                        </Button>
                        {lead.canAssign ? (
                          <Button variant="quiet" className="-mr-4 shrink-0 text-[13px] leading-[18px]" onClick={() => setSheet("assign")}>
                            Assign
                          </Button>
                        ) : null}
                      </span>
                    ) : lead.canAssign ? (
                      <Button variant="quiet" className="-mr-4 shrink-0 text-[13px] leading-[18px]" onClick={() => setSheet("assign")} data-tour="reassign">
                        {lead.ownerName ? "Change owner" : "Assign"}
                      </Button>
                    ) : lead.canRequest && !lead.pendingRequest ? (
                      <Button variant="quiet" className="-mr-4 shrink-0 text-[13px] leading-[18px]" onClick={() => setSheet("request")}>
                        Ask to hand over
                      </Button>
                    ) : null}
                  </div>
                  {lead.pendingRequest ? (
                    <div className="crm-prow-sub mt-2 grid gap-2 rounded-lg border border-line bg-sidebar p-3 text-[13px] leading-[18px] text-ink-2">
                      <p>
                        {lead.pendingRequest.requested_by === selfId ? "You asked" : `${lead.pendingRequest.requested_by_name} asked`} to {lead.pendingRequest.kind === "release" ? "release this lead" : "hand this lead over"}: {reasonLabel(lead.pendingRequest.reason_code)}
                        {lead.pendingRequest.reason_note ? ` — “${lead.pendingRequest.reason_note}”` : ""}.
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {lead.canAssign ? (
                          <>
                            <Button variant="secondary" size="s" onClick={() => setSheet("approve")}>
                              Review and approve
                            </Button>
                            <Button variant="quiet" size="s" pending={busy === "decline"} onClick={() => decideRequest("decline")}>
                              Decline
                            </Button>
                          </>
                        ) : lead.pendingRequest.requested_by === selfId ? (
                          <Button variant="quiet" size="s" pending={busy === "withdraw"} onClick={() => decideRequest("withdraw")}>
                            Withdraw request
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>

                {lead.pipelineAmount ? (
                  <div className="crm-prow">
                    <p className="crm-prow-lab">
                      <Banknote aria-hidden="true" className="crm-prow-ic" strokeWidth={1.75} />
                      Pipeline value
                    </p>
                    <p className="crm-prow-val text-[15px] leading-5 font-semibold tabular-nums lg:text-[14px]">{lead.pipelineAmount}</p>
                  </div>
                ) : null}

                {canEdit && !closed ? (
                  <div className="crm-prow-act">
                    <Button variant="secondary" onClick={() => setSheet("close")}>
                      Close case
                    </Button>
                  </div>
                ) : null}
              </div>
            </Block>

            <Block
              title="Follow-up"
              action={
                canEdit && !closed ? (
                  <Button variant="quiet" size="s" className="-mr-3 text-[13px] leading-[18px]" onClick={() => setSheet("schedule")}>
                    <Plus aria-hidden="true" className="h-4 w-4" strokeWidth={2} /> Schedule
                  </Button>
                ) : null
              }
            >
              {pendingFollow ? (
                <ul>
                  {followUps.map((item) => (
                    <li key={item.id} className="flex items-center gap-3 py-1">
                      <span aria-hidden="true" className={`flex h-11 w-10 shrink-0 flex-col items-center justify-center rounded-md border ${TILE[item.dueTone === "danger" ? "danger" : item.dueTone === "warn" ? "warn" : "later"]}`}>
                        <span className="text-[11px] leading-3 font-semibold tracking-[0.02em] uppercase">{item.dueWeekday}</span>
                        <span className="text-[17px] leading-5 font-semibold tabular-nums">{item.dueDay}</span>
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className={`text-[15px] leading-5 font-semibold lg:text-[14px] ${item.dueTone === "neutral" ? "text-ink" : toneText[item.dueTone]}`}>{item.dueText}</p>
                        <p className="text-[13px] leading-[18px] text-ink-2 [text-wrap:pretty]">
                          {item.owner}
                          {item.note ? ` · ${item.note}` : ""}
                        </p>
                      </div>
                      {canEdit ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            variant="quiet"
                            className="px-2 text-[13px] leading-[18px] max-[399px]:px-1.5"
                            onClick={() => {
                              setMoving({ id: item.id, version: item.version, note: item.note, dueLabel: item.dueSentence });
                              setSheet("move");
                            }}
                          >
                            Move
                          </Button>
                          <Button variant="secondary" className="max-[399px]:px-2.5 max-[399px]:text-[14px]" pending={busy === `done-${item.id}`} disabled={busy !== null} onClick={() => completeItem(item)}>
                            Done
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-[13px] leading-[18px] text-ink-3">{closed ? "No follow-up. Closed leads leave the follow-up lists." : "No follow-up scheduled."}</p>
              )}
              {live?.where === "follow" ? (
                <div className="pt-2">
                  <ConflictBanner conflict={live.conflict} onRetry={() => live.retry(live.conflict.version)} onKeep={() => setConflict(null)} />
                </div>
              ) : null}
            </Block>

            {canEdit ? (
              <Block title="Note">
                <NoteComposer
                  leadId={lead.id}
                  busy={busy === "note"}
                  disabled={busy !== null}
                  onSave={async (note) => {
                    setBusy("note");
                    const result = await call(addNote, { note });
                    setBusy(null);
                    if (!result.ok) {
                      fail(result);
                      return false;
                    }
                    toast.show({ text: "Note saved." });
                    return true;
                  }}
                />
              </Block>
            ) : null}

            <Block title="Qualification and payment" className="crm-sales">
              <dl className="grid gap-4">
                <div className="crm-qrow">
                  <dt className="crm-qrow-lab">
                    <BadgeCheck aria-hidden="true" className={`crm-prow-ic ${lead.qualifiedNow ? "!text-ok" : ""}`} strokeWidth={1.75} />
                    Qualified
                  </dt>
                  <dd className="crm-qrow-val">{lead.qualificationLabel}</dd>
                  {canQualifyOrPay && canEdit ? (
                    <dd className="crm-qrow-btn">
                      <Button variant={lead.qualifiedNow ? "destructive" : "secondary"} className="min-w-24 justify-center" onClick={() => setSheet("qualify")}>
                        {lead.qualifiedNow ? "Clear" : "Qualify"}
                      </Button>
                    </dd>
                  ) : null}
                  {lead.qualificationNote ? (
                    <dd className="crm-qrow-sub">
                      <span className="break-words">“{lead.qualificationNote}”</span>
                    </dd>
                  ) : null}
                </div>
                <div className="crm-qrow">
                  <dt className="crm-qrow-lab">
                    <IndianRupee aria-hidden="true" className={`crm-prow-ic ${lead.paymentRecorded ? "!text-ok" : ""}`} strokeWidth={1.75} />
                    Received payment
                  </dt>
                  <dd className={`crm-qrow-val ${lead.paymentRecorded ? "font-semibold tabular-nums" : ""}`}>{lead.paymentLabel}</dd>
                  {canQualifyOrPay && canEdit && !lead.paymentRecorded ? (
                    <dd className="crm-qrow-btn">
                      <Button variant="secondary" className="min-w-24 justify-center" onClick={() => setSheet("payment")}>
                        Record
                      </Button>
                    </dd>
                  ) : null}
                  <dd className="crm-qrow-sub">
                    {lead.paymentDetail ? <span className="break-words">{lead.paymentDetail}</span> : null}
                    <span className="text-[12px] leading-4 text-ink-3">Recording a payment marks the case Enrolled.</span>
                  </dd>
                </div>
              </dl>
              {!canQualifyOrPay ? <p className="mt-4 text-[13px] leading-[18px] text-ink-3 lg:mt-2">Qualification and payment open once the enquiry is complete.</p> : null}
            </Block>
          </div>

          <div aria-hidden="true" className="hidden w-px self-stretch bg-line lg:block" />

          <div ref={asideRef} className="crm-col contents lg:sticky lg:top-[var(--crm-aside-top,1.5rem)] lg:block lg:min-w-0 lg:pl-6 xl:pl-8">
            <div className="hidden lg:block">{before}</div>
            {activity}
            {source}
          </div>
        </div>
      </div>

      <LeadBarFlag />
      {/* Thumb-reach actions. One blue button: Log call, or Claim on an unassigned lead you do not own yet. */}
      <div
        className="crm-action-bar fixed inset-x-0 bottom-0 z-30 mx-auto grid gap-2 border-t border-line bg-card px-3 pt-2 sm:max-w-[40rem] sm:border-x lg:hidden"
        style={{
          paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))",
          paddingLeft: "max(0.75rem, env(safe-area-inset-left))",
          paddingRight: "max(0.75rem, env(safe-area-inset-right))",
          gridTemplateColumns: barColumns,
        }}
      >
        {contact(Boolean(nextHref))}
        {primaryAction}
        {nextLink}
      </div>

      <OutcomeSheet
        open={sheet === "outcome"}
        onClose={() => setSheet(null)}
        leadId={lead.id}
        status={status}
        stages={lead.stages}
        stageKey={useStages ? stageKey : ""}
        initialKind={outcomeKind}
        nextHref={nextHref}
        call={call}
        existing={canEdit && followUps[0] ? { id: followUps[0].id, version: followUps[0].version, dueText: followUps[0].dueSentence, dueNow: followUps[0].dueNow } : null}
        onSaved={(result, info) => {
          setSheet(null);
          toast.show({
            text: `Call logged${result.completedFollowUps ? `, ${result.completedFollowUps === 1 ? "follow-up" : `${result.completedFollowUps} follow-ups`} done` : ""}${info.followUp ? ", next follow-up scheduled" : ""}.`,
            tone: "ok",
          });
          if (info.goNext && nextHref) router.push(nextHref);
        }}
      />
      <ScheduleSheet
        open={sheet === "schedule"}
        onClose={() => setSheet(null)}
        call={call}
        existing={followUps[0] ? { dueText: followUps[0].dueText } : null}
        onMoveInstead={() => {
          const first = followUps[0];
          if (!first) return;
          setMoving({ id: first.id, version: first.version, note: first.note, dueLabel: first.dueSentence });
          setSheet("move");
        }}
        team={team}
        selfId={selfId}
        canChooseAssignee={lead.canChooseAssignee}
        onSaved={() => {
          setSheet(null);
          toast.show({ text: "Follow-up scheduled." });
        }}
      />
      <MoveSheet open={sheet === "move"} onClose={() => setSheet(null)} call={call} item={moving} onSaved={onMoved} />
      <CloseDealSheet
        labels={lead.closeLabels}
        open={sheet === "close"}
        onClose={() => setSheet(null)}
        call={call}
        onSaved={(result, outcome) => {
          setSheet(null);
          const previous = result.previous;
          const closedAs = `Marked as ${(outcome === "won" ? lead.closeLabels?.won : lead.closeLabels?.lost) ?? (outcome === "won" ? "won" : "lost")}.`;
          if (previous && result.version) offerUndo(closedAs, result, () => undoStage(previous, result.version as string));
          else toast.show({ text: closedAs });
        }}
      />
      <ReopenSheet
        open={sheet === "reopen"}
        onClose={() => setSheet(null)}
        call={call}
        closed={{ status: lead.status, lostReason: lead.lostReason, closedLabel: lead.closedLabel, paymentLabel: lead.paymentRecorded ? lead.paymentLabel : null }}
        stages={lead.stages}
        onSaved={(result) => {
          setSheet(null);
          const previous = result.previous;
          if (previous && result.version && !lead.paymentRecorded) offerUndo("Lead reopened.", result, () => undoStage(previous, result.version as string));
          else toast.show({ text: "Lead reopened." });
        }}
      />
      <AssignSheet
        open={sheet === "assign"}
        onClose={() => setSheet(null)}
        call={call}
        team={team}
        ownerId={lead.assignedTo}
        actorIsFounder={lead.actorIsFounder}
        onSaved={(result) => {
          setSheet(null);
          toast.show({ text: result.notice || "Owner saved." });
          // The owner changed: anything the browser holds for this lead is refreshed from the server.
          router.refresh();
        }}
      />
      <AssignSheet
        open={sheet === "approve"}
        onClose={() => setSheet(null)}
        call={call}
        team={team}
        ownerId={lead.assignedTo}
        actorIsFounder={lead.actorIsFounder}
        request={lead.pendingRequest}
        onSaved={(result) => {
          setSheet(null);
          toast.show({ text: result.notice || "Request approved." });
          router.refresh();
        }}
      />
      <RequestOwnershipSheet
        open={sheet === "request"}
        onClose={() => setSheet(null)}
        call={call}
        team={team}
        selfId={selfId}
        onSaved={(result) => {
          setSheet(null);
          toast.show({ text: result.notice || "Request sent." });
          router.refresh();
        }}
      />
      <QualifySheet
        open={sheet === "qualify"}
        onClose={() => setSheet(null)}
        call={call}
        qualified={lead.qualifiedNow}
        onSaved={(result) => {
          setSheet(null);
          toast.show({ text: result.notice || (lead.qualifiedNow ? "Qualification cleared." : "Lead qualified.") });
        }}
      />
      <PaymentSheet
        open={sheet === "payment"}
        onClose={() => setSheet(null)}
        call={call}
        onSaved={(result) => {
          setSheet(null);
          toast.show({ text: result.notice || "Payment recorded. The case is now Enrolled." });
        }}
      />
    </>
  );
}

/** A flat section: a 40px header row, content, a hairline. Phones pad 16; desktop columns pad nothing and add 24 below. */
function Block({ title, action, className = "", children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`crm-sec border-b border-line px-4 pb-4 lg:px-0 lg:pb-6 ${className}`}>
      <div className="flex min-h-10 items-center justify-between gap-2">
        <h2 className="t-section text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A note that survives leaving the page: what is typed is kept per lead until it is saved or discarded. */
function NoteComposer({ leadId, busy, disabled, onSave }: { leadId: string; busy: boolean; disabled: boolean; onSave: (note: string) => Promise<boolean> }) {
  const key = draftKey(leadId, "note");
  const [note, setNote] = useState("");
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    const saved = readDraft<string>(key);
    if (saved) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setNote(saved);
      setRestored(true);
    }
  }, [key]);
  function update(value: string) {
    setNote(value);
    if (value) writeDraft(key, value);
    else clearDraft(key);
  }
  return (
    <form
      className="grid gap-1.5"
      onSubmit={async (event) => {
        event.preventDefault();
        const clean = note.trim();
        if (!clean) return;
        if (await onSave(clean)) {
          clearDraft(key);
          setNote("");
          setRestored(false);
        }
      }}
    >
      <Field label="Note" hideLabel hint={restored ? "Draft restored from earlier." : "Budget, timeline, who decides."}>
        {(control) => (
          <textarea rows={note ? 3 : 2} maxLength={2000} value={note} onChange={(event) => update(event.currentTarget.value)} placeholder="What did you learn?" className={`${textareaClass} min-h-[88px] resize-y`} {...control} />
        )}
      </Field>
      {note.trim() ? (
        <div className="flex justify-end gap-2">
          <Button variant="quiet" onClick={() => { update(""); setRestored(false); }}>
            Discard
          </Button>
          <Button type="submit" variant="secondary" pending={busy} disabled={disabled}>
            Save note
          </Button>
        </div>
      ) : null}
    </form>
  );
}
