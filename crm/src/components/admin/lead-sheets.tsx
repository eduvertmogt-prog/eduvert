"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/admin/button";
import { ChoiceGroup } from "@/components/admin/choice";
import { ConflictBanner } from "@/components/admin/conflict-banner";
import { clearDraft, draftKey, readDraft, writeDraft } from "@/components/admin/drafts";
import { Field, InputField, inputClass, textareaClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { StageGlyph, stageHue } from "@/components/admin/stage";
import { WhenPicker, useWhenPresets, whenValue, type WhenState } from "@/components/admin/when-picker";
import {
  assignLead,
  changeLeadStatus,
  clearQualification,
  logContact,
  qualifyLead,
  recordReceivedPayment,
  requestOwnershipChangeAction,
  rescheduleFollowUp,
  scheduleFollowUp,
  type ActionResult,
  type Conflict,
} from "@/lib/crm/actions";
import { CONTACT_OPTIONS, LOST_REASONS, OPEN_STAGES, formatInr, statusLabel } from "@/lib/crm/labels";
import { istTodayDate } from "@/lib/crm/present";
import { followUpRequired } from "@/lib/crm/rules";
import { REASONS, reasonLabel } from "@/lib/crm/access";
import { formatIst } from "@/lib/crm/time";

/** Runs a server action for the open lead. Adds leadId and the current version; `fields.version` overrides the version. */
export type Call = (action: (formData: FormData) => Promise<ActionResult>, fields: Record<string, string | string[]>) => Promise<ActionResult>;

function SheetError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p id="sheet-error" role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
      {message}
    </p>
  );
}

function Notes({ children, box = false }: { children: ReactNode; box?: boolean }) {
  return <p className={box ? "crm-notice" : "text-[14px] leading-5 text-ink-2"}>{children}</p>;
}

/* Log call -------------------------------------------------------------------------------------------- */

type OutcomeDraft = { kind: string; stage: string; when: WhenState; note: string };

/** Stage choices in sheets carry their hue: glyph while unselected, check when selected. */
const STAGE_CHOICES = OPEN_STAGES.map((option) => ({ ...option, ...stageHue(option.value), glyph: <StageGlyph status={option.value} size={14} /> }));

/** A team's open pipeline stage (EduVert): stage key, its name, and the phase it belongs to. */
export type TeamStage = { key: string; label: string; phase: string };

function teamStageChoices(stages: TeamStage[]) {
  return stages.map((stage) => ({ value: stage.key, label: stage.label, ...stageHue(stage.phase), glyph: <StageGlyph status={stage.phase} size={14} /> }));
}

/** The stage a call on a New case suggests: the team's first "contacting" stage (Contacted, Counselled). */
function suggestedStage(stages: TeamStage[], current: string): string {
  return stages.find((stage) => stage.phase === "contacting")?.key ?? current;
}

const defaultWhen = (kind: string): string => (kind === "no_answer" || kind === "call_back_requested" ? "next" : "none");

/**
 * The one place a call is recorded: result, stage, follow-up and note, saved in a single statement.
 *  - No answer needs a follow-up, preselected to the next working day at 11:00 IST, and it cannot be removed.
 *  - Call back requested preselects the same follow-up, but it can be removed.
 *  - A New lead preselects Contacting (a suggestion; the rep can change it).
 * Everything typed is kept as a draft per lead. On any failure the sheet stays open with its input and shows the error.
 */
export function OutcomeSheet({
  open,
  onClose,
  leadId,
  status,
  initialKind,
  nextHref,
  call,
  onSaved,
  completes = null,
  onDoneOnly,
  existing = null,
  stages = [],
  stageKey = "",
}: {
  open: boolean;
  onClose: () => void;
  leadId: string;
  status: string;
  /** EduVert: the case's team stages (open ones). When given, the sheet offers these instead of the phases. */
  stages?: TeamStage[];
  stageKey?: string;
  initialKind: string;
  nextHref: string | null;
  call: Call;
  onSaved: (result: ActionResult, info: { kind: string; followUp: boolean; goNext: boolean }) => void;
  /** "Log & done" from Follow-ups: this follow-up is completed in the same statement as the call. */
  completes?: { id: string; version: string; title: string } | null;
  /** Complete the follow-up without logging a call (the quiet alternative in the footer). */
  onDoneOnly?: () => void;
  /**
   * The lead's earliest pending follow-up, on the lead page. When it is due today or overdue, logging the call completes it
   * on the server (approved rule), so the sheet only says so. A later follow-up stays open unless the user ticks the option.
   */
  existing?: { id: string; version: string; dueText: string; dueNow: boolean } | null;
}) {
  if (!open) return null;
  return <OutcomeInner onClose={onClose} leadId={leadId} status={status} initialKind={initialKind} nextHref={nextHref} call={call} onSaved={onSaved} completes={completes} onDoneOnly={onDoneOnly} existing={existing} stages={stages} stageKey={stageKey} />;
}

function OutcomeInner({ onClose, leadId, status, initialKind, nextHref, call, onSaved, completes, onDoneOnly, existing, stages = [], stageKey = "" }: Omit<Parameters<typeof OutcomeSheet>[0], "open">) {
  const useStages = stages.length > 0;
  const initialStage = useStages ? (status === "new" ? suggestedStage(stages, stageKey) : stageKey) : status === "new" ? "contacting" : status;
  const stageChoices = useStages ? teamStageChoices(stages) : STAGE_CHOICES;
  const key = draftKey(leadId, "outcome");
  const presets = useWhenPresets();
  const [restored] = useState(() => readDraft<OutcomeDraft>(key));
  const [form, setForm] = useState<OutcomeDraft>(() => {
    const kind = initialKind || restored?.kind || "";
    return {
      kind,
      // A draft saved before team stages (a phase name) is not a valid choice any more: fall back to the suggestion.
      stage: restored?.stage && stageChoices.some((option) => option.value === restored.stage) ? restored.stage : initialStage,
      when: restored?.when ?? { choice: defaultWhen(kind), custom: "" },
      note: restored?.note ?? "",
    };
  });
  const [hasDraft, setHasDraft] = useState(Boolean(restored && (restored.note || restored.kind)));
  const [error, setError] = useState("");
  const [whenError, setWhenError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState<"save" | "next" | null>(null);
  const [markDone, setMarkDone] = useState(false);

  function patch(change: Partial<OutcomeDraft>) {
    const next = { ...form, ...change };
    setForm(next);
    writeDraft(key, next);
  }

  function pickKind(kind: string) {
    const was = defaultWhen(form.kind);
    let choice = form.when.choice;
    if (choice === was || (followUpRequired(kind) && choice === "none")) choice = defaultWhen(kind);
    patch({ kind, when: { ...form.when, choice } });
  }

  async function submit(goNext: boolean, versionOverride?: string, followUpVersion?: string) {
    if (busy) return;
    setError("");
    setWhenError("");
    if (!form.kind) {
      setError("Choose what happened on the call.");
      return;
    }
    const due = form.when.choice === "none" ? "" : whenValue(presets, form.when);
    if (followUpRequired(form.kind) && !due) {
      setWhenError("No answer needs a follow-up. Choose when to call again.");
      return;
    }
    setBusy(goNext ? "next" : "save");
    // One note: it is the call note, and the follow-up carries it too, so whoever picks the follow-up up sees what was said.
    const fields: Record<string, string> = { kind: form.kind, note: form.note, followUpNote: form.note };
    if (due) fields.dueAt = due;
    if (useStages) {
      if (form.stage && form.stage !== stageKey) fields.stage = form.stage;
    } else if (form.stage && form.stage !== status) fields.status = form.stage;
    if (versionOverride) fields.version = versionOverride;
    // "Log & done" from Follow-ups, or the lead page's explicit option: either way the follow-up is completed in the same statement.
    // A due or overdue follow-up is completed by the server with the call, so it is not sent (a stale copy would only cause a conflict).
    const finishing = completes ?? (existing && !existing.dueNow && markDone ? existing : null);
    if (finishing) {
      fields.completeFollowUpId = finishing.id;
      fields.completeFollowUpVersion = followUpVersion ?? finishing.version;
    }
    const result = await call(logContact, fields);
    setBusy(null);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error || "That call was not saved. Nothing was written.");
      return;
    }
    clearDraft(key);
    onSaved(result, { kind: form.kind, followUp: Boolean(due), goNext });
  }

  const showFollow = Boolean(form.kind);
  const required = followUpRequired(form.kind);
  return (
    <Sheet
      title={completes ? "Log & done" : "Log call"}
      subtitle={completes?.title}
      open
      onClose={onClose}
      footer={
        <div className={`grid gap-2 ${nextHref || completes ? "grid-cols-2" : ""} lg:flex lg:justify-end`}>
          {completes ? (
            <>
              <Button variant="secondary" size="l" onClick={onDoneOnly} disabled={busy !== null}>
                Done, no call
              </Button>
              <Button variant="primary" size="l" type="submit" form="outcome-form" pending={busy === "save"}>
                Save &amp; done
              </Button>
            </>
          ) : nextHref ? (
            <>
              <Button variant="secondary" size="l" onClick={() => submit(false)} pending={busy === "save"} disabled={busy === "next"}>
                Save
              </Button>
              <Button variant="primary" size="l" type="submit" form="outcome-form" pending={busy === "next"} disabled={busy === "save"}>
                Save &amp; next
              </Button>
            </>
          ) : (
            <Button variant="primary" size="l" block type="submit" form="outcome-form" pending={busy === "save"} className="lg:w-auto">
              Save
            </Button>
          )}
        </div>
      }
    >
      <form
        id="outcome-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(Boolean(nextHref));
        }}
      >
        {hasDraft ? (
          <p className="crm-notice flex items-center justify-between gap-2 !py-2">
            Draft restored.
            <button
              type="button"
              className="min-h-11 px-2 font-semibold text-ink underline underline-offset-2"
              onClick={() => {
                clearDraft(key);
                setHasDraft(false);
                setForm({ kind: initialKind, stage: initialStage, when: { choice: defaultWhen(initialKind), custom: "" }, note: "" });
              }}
            >
              Discard
            </button>
          </p>
        ) : null}
        <ChoiceGroup legend="What happened" name="kind" options={CONTACT_OPTIONS} value={form.kind} onChange={pickKind} columns={2} />
        <ChoiceGroup
          legend="Stage"
          name="stage"
          columns={2}
          options={stageChoices}
          value={form.stage}
          onChange={(stage) => patch({ stage })}
          suffix={status === "new" ? `${stageChoices.find((option) => option.value === initialStage)?.label ?? "Contacting"} suggested` : undefined}
        />
        {showFollow ? (
          <WhenPicker
            key={required ? "required" : "optional"}
            presets={presets}
            state={form.when}
            onChange={(when) => patch({ when })}
            removable={!required}
            legend={required ? "Call again (required for No answer)" : "Follow-up"}
            error={whenError}
          />
        ) : null}
        {form.kind === "no_answer" ? (
          <p className="text-[13px] leading-[18px] text-ink-3">The lead stays active. A follow-up is required; the next working day at 11 am is suggested.</p>
        ) : null}
        {existing && !completes && existing.dueNow ? (
          <p className="crm-notice">
            <strong>Saving marks the current follow-up as done.</strong> {existing.dueText}.
          </p>
        ) : existing && !completes ? (
          <label className="flex min-h-11 items-start gap-3 text-[15px] leading-5">
            <input type="checkbox" checked={markDone} onChange={(event) => setMarkDone(event.currentTarget.checked)} className="mt-0.5 h-5 w-5 shrink-0 accent-brand" />
            <span>
              Mark the current follow-up as done
              <span className="block text-[13px] leading-[18px] text-ink-3">{`${existing.dueText}. It stays open unless you tick this.`}</span>
            </span>
          </label>
        ) : null}
        <Field label="Note" hint={showFollow && form.when.choice !== "none" ? "Optional. Also added to the follow-up." : "Optional. Budget, timing, who decides."}>
          {(control) => <textarea rows={3} maxLength={2000} value={form.note} onChange={(event) => patch({ note: event.currentTarget.value })} className={textareaClass} {...control} />}
        </Field>
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy !== null}
            onRetry={() => {
              const fresh = conflict.version;
              const followUpConflict = conflict.field === "follow_up";
              setConflict(null);
              void (followUpConflict ? submit(false, undefined, fresh) : submit(false, fresh));
            }}
            onKeep={() => {
              setConflict(null);
              patch({ stage: useStages ? (stages.find((item) => item.label === conflict.current)?.key ?? stageKey) : (OPEN_STAGES.find((option) => option.label === conflict.current)?.value ?? status) });
            }}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/* Follow-ups ------------------------------------------------------------------------------------------ */

export function ScheduleSheet({ open, onClose, call, team, selfId, canChooseAssignee, onSaved, existing = null, onMoveInstead }: { open: boolean; onClose: () => void; call: Call; team: { id: string; name: string }[]; selfId: string; canChooseAssignee: boolean; onSaved: (result: ActionResult) => void; /** The lead already has a pending follow-up: offer to move it instead of adding a second. */ existing?: { dueText: string } | null; onMoveInstead?: () => void }) {
  if (!open) return null;
  return <ScheduleInner onClose={onClose} call={call} team={team} selfId={selfId} canChooseAssignee={canChooseAssignee} onSaved={onSaved} existing={existing} onMoveInstead={onMoveInstead} />;
}

function ScheduleInner({ onClose, call, team, selfId, canChooseAssignee, onSaved, existing, onMoveInstead }: Omit<Parameters<typeof ScheduleSheet>[0], "open">) {
  const presets = useWhenPresets();
  const [adding, setAdding] = useState(!existing);
  const [when, setWhen] = useState<WhenState>({ choice: "next", custom: "" });
  const [note, setNote] = useState("");
  const [assignee, setAssignee] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    const due = whenValue(presets, when);
    if (!due) {
      setError("Choose when to follow up.");
      return;
    }
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { dueAt: due, note };
    if (canChooseAssignee && assignee) fields.assignedTo = assignee;
    const result = await call(scheduleFollowUp, fields);
    setBusy(false);
    if (!result.ok) return setError(result.error);
    onSaved(result);
  }
  // The lead already has a follow-up: the first choice is to move that one, not to pile a second on top of it.
  if (!adding && existing) {
    return (
      <Sheet
        title="Schedule follow-up"
        open
        onClose={onClose}
        footer={
          <div className="grid grid-cols-[auto_1fr] gap-2 lg:flex lg:justify-end">
            <Button variant="secondary" size="l" onClick={() => setAdding(true)}>
              Add another
            </Button>
            <Button variant="primary" size="l" onClick={onMoveInstead}>
              Move it instead
            </Button>
          </div>
        }
      >
        <p className="text-[15px] leading-[22px] text-ink-2">
          <strong className="font-semibold text-ink">Already scheduled: {existing.dueText}.</strong> Move that follow-up to a new time, or add a second one.
        </p>
      </Sheet>
    );
  }
  return (
    <Sheet title="Schedule follow-up" open onClose={onClose} footer={<Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="schedule-form">Save follow-up</Button>}>
      <form
        id="schedule-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <WhenPicker presets={presets} state={when} onChange={setWhen} />
        <InputField name="note" label="Note" hint="Optional. For example: send pricing, call after 4 pm." value={note} maxLength={2000} onChange={(event) => setNote(event.currentTarget.value)} />
        {canChooseAssignee && team.length > 1 ? (
          <Field label="Assign to" hint="Defaults to the lead's owner.">
            {(control) => (
              <select value={assignee || selfId} onChange={(event) => setAssignee(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
                {team.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                    {member.id === selfId ? " (you)" : ""}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

export function MoveSheet({ open, onClose, call, item, onSaved }: { open: boolean; onClose: () => void; call: Call; item: { id: string; version: string; note: string; dueLabel: string; name?: string } | null; onSaved: (result: ActionResult, item: { id: string }) => void }) {
  if (!open || !item) return null;
  return <MoveInner onClose={onClose} call={call} item={item} onSaved={onSaved} />;
}

function MoveInner({ onClose, call, item, onSaved }: { onClose: () => void; call: Call; item: { id: string; version: string; note: string; dueLabel: string; name?: string }; onSaved: (result: ActionResult, item: { id: string }) => void }) {
  const presets = useWhenPresets();
  // Nothing is preselected: a pre-chosen time could be earlier than the current one.
  const [when, setWhen] = useState<WhenState>({ choice: "", custom: "" });
  const [note, setNote] = useState(item.note);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  async function submit(version?: string) {
    const due = whenValue(presets, when);
    if (!due) {
      setError("Choose the new time.");
      return;
    }
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { followUpId: item.id, dueAt: due, note, version: version ?? item.version };
    const result = await call(rescheduleFollowUp, fields);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result, { id: item.id });
  }
  return (
    <Sheet title="Move follow-up" subtitle={item.name} open onClose={onClose} footer={<Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="move-form">Save new time</Button>}>
      <form
        id="move-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Notes>{item.dueLabel}.</Notes>
        <WhenPicker presets={presets} state={when} onChange={setWhen} legend="Move to" />
        <InputField name="note" label="Note" hint="Optional" value={note} maxLength={2000} onChange={(event) => setNote(event.currentTarget.value)} />
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy}
            onRetry={() => {
              const fresh = conflict.version;
              setConflict(null);
              void submit(fresh);
            }}
            onKeep={onClose}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/* Close deal and Reopen -------------------------------------------------------------------------------- */

export function CloseDealSheet({ open, onClose, call, onSaved, labels = { won: "Won", lost: "Lost" } }: { open: boolean; onClose: () => void; call: Call; onSaved: (result: ActionResult, outcome: "won" | "lost") => void; /** EduVert: the team's names for the two closing stages (Enrolled / Not enrolled, Enrolled / Closed). */ labels?: { won: string; lost: string } }) {
  if (!open) return null;
  return <CloseDealInner onClose={onClose} call={call} onSaved={onSaved} labels={labels} />;
}

function CloseDealInner({ onClose, call, onSaved, labels = { won: "Won", lost: "Lost" } }: Omit<Parameters<typeof CloseDealSheet>[0], "open">) {
  // Nothing is preselected: closing a deal is deliberate, and Lost takes the lead out of every queue.
  const [outcome, setOutcome] = useState<"" | "won" | "lost">("");
  const [reason, setReason] = useState("");
  const [other, setOther] = useState("");
  const [deal, setDeal] = useState("");
  const [closedOn, setClosedOn] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);
  const today = istTodayDate(new Date());
  async function submit(version?: string) {
    if (!outcome) return;
    const lostReason = reason === "other" ? other.trim() : reason;
    if (outcome === "lost" && !reason) {
      setError("Choose why the lead was lost.");
      return;
    }
    if (outcome === "lost" && reason === "other" && !lostReason) {
      setError("Write the reason, or choose one from the list.");
      return;
    }
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { status: outcome, note };
    if (outcome === "won") {
      if (deal.trim()) fields.dealValue = deal.replace(/,/g, "").trim();
      if (closedOn) fields.closedOn = closedOn;
    } else {
      fields.lostReason = lostReason;
    }
    if (version) fields.version = version;
    const result = await call(changeLeadStatus, fields);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result, outcome);
  }
  return (
    <Sheet
      title={outcome === "won" ? `Mark as ${labels.won}` : outcome === "lost" ? `Mark as ${labels.lost}? It leaves every queue.` : "Close this case"}
      open
      onClose={onClose}
      destructive={outcome === "lost"}
      footer={
        <Button variant={outcome === "lost" ? "danger" : "primary"} size="l" block className="lg:w-auto" pending={busy} disabled={!outcome} type="submit" form="close-form">
          {outcome === "won" ? `Mark as ${labels.won}` : outcome === "lost" ? `Mark as ${labels.lost}` : "Choose an outcome"}
        </Button>
      }
    >
      <form
        id="close-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ChoiceGroup legend="Outcome" name="outcome" columns={2} options={[{ value: "won", label: labels.won }, { value: "lost", label: labels.lost }]} value={outcome} onChange={(value) => setOutcome(value === "lost" ? "lost" : "won")} />
        {outcome === "" ? <Notes>Choose how the case ended. You can reopen it later.</Notes> : null}
        {outcome === "won" ? (
          <>
            <Notes>{`This marks the case ${labels.won}. It does not record money received; use Record payment for that (it also marks the case ${labels.won}).`}</Notes>
            <InputField name="dealValue" label="Pipeline value" hint="Optional. The expected fee, not a payment." inputMode="decimal" prefix="₹" autoComplete="off" enterKeyHint="done" value={deal} onChange={(event) => setDeal(event.currentTarget.value)} />
            <InputField name="closedOn" type="date" label="Close date" hint="Optional. Defaults to today." max={today} value={closedOn} onChange={(event) => setClosedOn(event.currentTarget.value)} />
          </>
        ) : outcome === "lost" ? (
          <>
            <Notes>The case leaves your queues and the follow-up lists. You can reopen it later.</Notes>
            <ChoiceGroup legend="Reason" name="reason" columns={2} options={[...LOST_REASONS, { value: "other", label: "Other" }]} value={reason} onChange={setReason} />
            {reason === "other" ? <InputField name="otherReason" label="Reason" maxLength={500} value={other} onChange={(event) => setOther(event.currentTarget.value)} /> : null}
          </>
        ) : null}
        <Field label="Note" hint="Optional">
          {(control) => <textarea rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.currentTarget.value)} className={textareaClass} {...control} />}
        </Field>
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy}
            onRetry={() => {
              const fresh = conflict.version;
              setConflict(null);
              void submit(fresh);
            }}
            onKeep={onClose}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

export function ReopenSheet({
  open,
  onClose,
  call,
  closed,
  onSaved,
  stages = [],
}: {
  open: boolean;
  onClose: () => void;
  call: Call;
  closed: { status: string; lostReason: string | null; closedLabel: string | null; paymentLabel: string | null };
  onSaved: (result: ActionResult) => void;
  /** EduVert: the case's team stages (open ones). When given, the case is reopened at one of these. */
  stages?: TeamStage[];
}) {
  if (!open) return null;
  return <ReopenInner onClose={onClose} call={call} closed={closed} onSaved={onSaved} stages={stages} />;
}

function ReopenInner({ onClose, call, closed, onSaved, stages = [] }: Omit<Parameters<typeof ReopenSheet>[0], "open">) {
  const useStages = stages.length > 0;
  const [stage, setStage] = useState(useStages ? suggestedStage(stages, stages[0].key) : "contacting");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(version?: string) {
    setBusy(true);
    setError("");
    const target: Record<string, string> = useStages ? { stage } : { status: stage };
    const result = await call(changeLeadStatus, version ? { ...target, version } : target);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result);
  }
  const clears = [closed.status === "lost" && closed.lostReason ? `the lost reason (“${closed.lostReason}”)` : null, closed.closedLabel ? `the close date (${closed.closedLabel})` : null].filter(Boolean);
  return (
    <Sheet title={`Reopen this ${statusLabel(closed.status).toLowerCase()} lead?`} open onClose={onClose} footer={<Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="reopen-form">Reopen lead</Button>}>
      <form
        id="reopen-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Notes>
          The lead goes back into your queues.
          {clears.length ? ` This clears ${clears.join(" and ")}. You can undo it for a few seconds afterwards.` : ""}
          {closed.paymentLabel ? ` The recorded payment (${closed.paymentLabel}) stays on the lead.` : ""}
        </Notes>
        <ChoiceGroup legend="Reopen as" name="reopen-stage" columns={2} options={useStages ? teamStageChoices(stages) : STAGE_CHOICES} value={stage} onChange={setStage} />
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy}
            onRetry={() => {
              const fresh = conflict.version;
              setConflict(null);
              void submit(fresh);
            }}
            onKeep={onClose}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/* Owner ------------------------------------------------------------------------------------------------ */

type Assignable = { id: string; name: string; role: string };
type OwnershipRequestInfo = { id: string; kind: "reassign" | "release"; reason_code: string; reason_note: string | null; requested_by_name: string; suggested_owner: string | null };

const REASON_OPTIONS = REASONS.map((reason) => ({ value: reason.code, label: reason.label }));

/**
 * Assign, reassign or release, always with a reason when the lead already has an owner. With `request`, approves that
 * pending request (its reason is prefilled). The database checks permission, scope, capacity and the version again.
 */
export function AssignSheet({
  open,
  onClose,
  call,
  team,
  ownerId,
  actorIsFounder,
  request = null,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  call: Call;
  team: Assignable[];
  ownerId: string | null;
  /** Managers cannot assign to a Founder; the list leaves Founders out for them (the database refuses it either way). */
  actorIsFounder: boolean;
  request?: OwnershipRequestInfo | null;
  onSaved: (result: ActionResult) => void;
}) {
  if (!open) return null;
  return <AssignInner onClose={onClose} call={call} team={team} ownerId={ownerId} actorIsFounder={actorIsFounder} request={request} onSaved={onSaved} />;
}

function AssignInner({ onClose, call, team, ownerId, actorIsFounder, request, onSaved }: Omit<Parameters<typeof AssignSheet>[0], "open">) {
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);
  const [userId, setUserId] = useState(request ? (request.kind === "release" ? "" : request.suggested_owner ?? "") : ownerId ?? "");
  const [reason, setReason] = useState(request?.reason_code ?? "");
  const [reasonNote, setReasonNote] = useState(request?.reason_note ?? "");
  const choices = team.filter((member) => actorIsFounder || member.role !== "founder");
  const needsReason = ownerId !== null;
  const releasing = userId === "";
  async function submit(version?: string) {
    if (needsReason && !reason) {
      setError("Choose a reason.");
      return;
    }
    if (reason === "other" && reasonNote.trim().length < 3) {
      setError("For Other, write a short explanation.");
      return;
    }
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { userId, reason, reasonNote };
    if (request) fields.requestId = request.id;
    if (version) fields.version = version;
    const result = await call(assignLead, fields);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result);
  }
  const title = request ? (request.kind === "release" ? "Approve release" : "Approve reassignment") : ownerId ? "Change owner" : "Assign lead";
  return (
    <Sheet
      title={title}
      open
      onClose={onClose}
      footer={
        <Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="assign-form">
          {releasing && ownerId ? "Release lead" : request ? "Approve" : "Save owner"}
        </Button>
      }
    >
      <form
        id="assign-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {request ? (
          <Notes box>
            {request.requested_by_name} asked to {request.kind === "release" ? "release this lead" : "hand this lead to someone else"}: {reasonLabel(request.reason_code)}
            {request.reason_note ? ` — “${request.reason_note}”` : ""}.
          </Notes>
        ) : null}
        <Field label="Owner">
          {(control) => (
            <select value={userId} onChange={(event) => setUserId(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
              <option value="">{ownerId ? "Nobody (release to unclaimed enquiries)" : "Unassigned"}</option>
              {choices.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </select>
          )}
        </Field>
        {needsReason ? (
          <>
            <Field label="Reason">
              {(control) => (
                <select value={reason} onChange={(event) => setReason(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
                  <option value="" disabled>
                    Choose a reason
                  </option>
                  {REASON_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label={reason === "other" ? "Explanation" : "Note (optional)"}>
              {(control) => <textarea value={reasonNote} maxLength={500} rows={2} onChange={(event) => setReasonNote(event.currentTarget.value)} className={textareaClass} {...control} />}
            </Field>
          </>
        ) : null}
        <Notes>
          {releasing && ownerId
            ? "The lead goes back to unclaimed enquiries. Its pending follow-ups move to you, with their times and notes. The history is kept."
            : "Pending follow-ups move to the new owner with their times and notes. The previous owner loses access straight away. The history records who changed it and why."}
        </Notes>
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy}
            onRetry={() => {
              const fresh = conflict.version;
              setConflict(null);
              void submit(fresh);
            }}
            onKeep={onClose}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/** An owner who cannot move leads asks a Founder or manager to hand the lead to someone else or release it. */
export function RequestOwnershipSheet({ open, onClose, call, team, selfId, onSaved }: { open: boolean; onClose: () => void; call: Call; team: Assignable[]; selfId: string; onSaved: (result: ActionResult) => void }) {
  if (!open) return null;
  return <RequestInner onClose={onClose} call={call} team={team} selfId={selfId} onSaved={onSaved} />;
}

function RequestInner({ onClose, call, team, selfId, onSaved }: Omit<Parameters<typeof RequestOwnershipSheet>[0], "open">) {
  const [kind, setKind] = useState<"reassign" | "release">("reassign");
  const [reason, setReason] = useState("");
  const [reasonNote, setReasonNote] = useState("");
  const [suggested, setSuggested] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit() {
    if (!reason) {
      setError("Choose a reason.");
      return;
    }
    if (reason === "other" && reasonNote.trim().length < 3) {
      setError("For Other, write a short explanation.");
      return;
    }
    setBusy(true);
    setError("");
    const result = await call(requestOwnershipChangeAction, { kind, reason, reasonNote, suggestedOwner: kind === "reassign" ? suggested : "" });
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onSaved(result);
  }
  return (
    <Sheet
      title="Ask to hand over"
      open
      onClose={onClose}
      footer={
        <Button variant="primary" size="l" block className="lg:w-auto" pending={busy} type="submit" form="request-form">
          Send request
        </Button>
      }
    >
      <form
        id="request-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <ChoiceGroup
          name="kind"
          legend="What do you need?"
          value={kind}
          onChange={(value) => setKind(value === "release" ? "release" : "reassign")}
          options={[
            { value: "reassign", label: "Give it to someone else" },
            { value: "release", label: "Return it to unclaimed enquiries" },
          ]}
        />
        {kind === "reassign" ? (
          <Field label="Suggested person (optional)">
            {(control) => (
              <select value={suggested} onChange={(event) => setSuggested(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
                <option value="">No suggestion</option>
                {team
                  .filter((member) => member.id !== selfId)
                  .map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.name}
                    </option>
                  ))}
              </select>
            )}
          </Field>
        ) : null}
        <Field label="Reason">
          {(control) => (
            <select value={reason} onChange={(event) => setReason(event.currentTarget.value)} className={`${inputClass} crm-select`} {...control}>
              <option value="" disabled>
                Choose a reason
              </option>
              {REASON_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={reason === "other" ? "Explanation" : "Note (optional)"}>
          {(control) => <textarea value={reasonNote} maxLength={500} rows={2} onChange={(event) => setReasonNote(event.currentTarget.value)} className={textareaClass} {...control} />}
        </Field>
        <Notes>A Founder or manager decides. Until then the lead stays yours, with its follow-ups.</Notes>
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/* Qualification ---------------------------------------------------------------------------------------- */

export function QualifySheet({ open, onClose, call, qualified, onSaved }: { open: boolean; onClose: () => void; call: Call; qualified: boolean; onSaved: (result: ActionResult) => void }) {
  if (!open) return null;
  return <QualifyInner onClose={onClose} call={call} qualified={qualified} onSaved={onSaved} />;
}

function QualifyInner({ onClose, call, qualified, onSaved }: Omit<Parameters<typeof QualifySheet>[0], "open">) {
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(version?: string) {
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { note };
    if (version) fields.version = version;
    const result = await call(qualified ? clearQualification : qualifyLead, fields);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result);
  }
  return (
    <Sheet
      title={qualified ? "Clear qualification?" : "Mark as qualified?"}
      open
      onClose={onClose}
      destructive={qualified}
      footer={
        <Button variant={qualified ? "danger" : "primary"} size="l" block className="lg:w-auto" pending={busy} type="submit" form="qualify-form">
          {qualified ? "Clear qualification" : "Mark as qualified"}
        </Button>
      }
    >
      <form
        id="qualify-form"
        aria-describedby={error ? "sheet-error" : undefined}
        className="grid gap-5"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {qualified ? (
          <Notes>The case stays in the pipeline; only the qualification is removed. You can qualify it again later.</Notes>
        ) : (
          <Notes>Use this once you have confirmed the student is eligible, interested in the programme, has a realistic timeline and budget, and you know who decides.</Notes>
        )}
        <Field label="Note" hint="Optional">
          {(control) => <textarea rows={3} maxLength={2000} value={note} onChange={(event) => setNote(event.currentTarget.value)} className={textareaClass} {...control} />}
        </Field>
        {conflict ? (
          <ConflictBanner
            conflict={conflict}
            busy={busy}
            onRetry={() => {
              const fresh = conflict.version;
              setConflict(null);
              void submit(fresh);
            }}
            onKeep={onClose}
          />
        ) : null}
        <SheetError message={error} />
      </form>
    </Sheet>
  );
}

/* Payment: form, then a review that states every consequence -------------------------------------------- */

type PaymentForm = { amount: string; paidOn: string; reference: string };

function parseAmount(raw: string): number | null {
  const clean = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function PaymentSheet({ open, onClose, call, onSaved }: { open: boolean; onClose: () => void; call: Call; onSaved: (result: ActionResult) => void }) {
  if (!open) return null;
  return <PaymentInner onClose={onClose} call={call} onSaved={onSaved} />;
}

function PaymentInner({ onClose, call, onSaved }: Omit<Parameters<typeof PaymentSheet>[0], "open">) {
  const today = istTodayDate(new Date());
  const [step, setStep] = useState<"form" | "review">("form");
  const [form, setForm] = useState<PaymentForm>({ amount: "", paidOn: today, reference: "" });
  const [errors, setErrors] = useState<Partial<Record<keyof PaymentForm, string>>>({});
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [busy, setBusy] = useState(false);

  function review() {
    const next: Partial<Record<keyof PaymentForm, string>> = {};
    if (parseAmount(form.amount) === null) next.amount = "Enter the amount received in rupees, for example 15000 or 15000.50.";
    if (!form.paidOn || form.paidOn > today) next.paidOn = "Choose a payment date that is not in the future.";
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{1,79}$/.test(form.reference.trim().replace(/\s+/g, ""))) next.reference = "Enter the invoice or transfer reference (2 characters or more, no spaces).";
    setErrors(next);
    if (Object.keys(next).length === 0) setStep("review");
  }

  async function confirm(version?: string) {
    setBusy(true);
    setError("");
    const fields: Record<string, string> = { amount: form.amount, paidOn: form.paidOn, reference: form.reference };
    if (version) fields.version = version;
    const result = await call(recordReceivedPayment, fields);
    setBusy(false);
    if (!result.ok) {
      setConflict(result.conflict ?? null);
      setError(result.conflict ? "" : result.error);
      return;
    }
    onSaved(result);
  }

  const amount = parseAmount(form.amount);
  return (
    <Sheet
      title={step === "form" ? "Record received payment" : "Review payment"}
      open
      onClose={onClose}
      footer={
        step === "form" ? (
          <Button variant="primary" size="l" block className="lg:w-auto" type="submit" form="payment-form">
            Review payment
          </Button>
        ) : (
          <div className="grid grid-cols-[auto_1fr] gap-2 lg:flex lg:justify-end">
            <Button variant="secondary" size="l" onClick={() => setStep("form")} disabled={busy}>
              Back to edit
            </Button>
            <Button variant="primary" size="l" pending={busy} onClick={() => confirm()}>
              Confirm payment
            </Button>
          </div>
        )
      }
    >
      {step === "form" ? (
        <form
          id="payment-form"
          className="grid gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            review();
          }}
        >
          <Notes box>Enter only money already received. You’ll review every detail next; nothing is saved until you confirm.</Notes>
          <InputField name="amount" label="Amount received" inputMode="decimal" prefix="₹" placeholder="e.g. 15,000…" autoComplete="off" enterKeyHint="next" value={form.amount} error={errors.amount} onChange={(event) => setForm({ ...form, amount: event.currentTarget.value })} />
          <InputField name="paidOn" type="date" label="Payment date" max={today} value={form.paidOn} error={errors.paidOn} onChange={(event) => setForm({ ...form, paidOn: event.currentTarget.value })} />
          <InputField name="reference" label="Payment reference" placeholder="Invoice or transfer reference" maxLength={80} autoComplete="off" spellCheck={false} enterKeyHint="done" value={form.reference} error={errors.reference} onChange={(event) => setForm({ ...form, reference: event.currentTarget.value })} />
        </form>
      ) : (
        <div className="grid gap-5">
          <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-2 text-[15px] leading-[22px]">
            <dt className="text-[13px] leading-[22px] text-ink-2">Amount</dt>
            <dd className="font-semibold">{amount !== null ? formatInr(amount) : form.amount}</dd>
            <dt className="text-[13px] leading-[22px] text-ink-2">Currency</dt>
            <dd>INR</dd>
            <dt className="text-[13px] leading-[22px] text-ink-2">Payment date</dt>
            <dd>{formatIst(`${form.paidOn}T00:00:00+05:30`, false)}</dd>
            <dt className="text-[13px] leading-[22px] text-ink-2">Reference</dt>
            <dd className="break-words">{form.reference.trim()}</dd>
          </dl>
          <ul className="crm-notice">
            <li>The case will be marked Enrolled.</li>
            <li>This can’t be edited or undone in the CRM.</li>
          </ul>
          {conflict ? (
            <ConflictBanner
              conflict={conflict}
              busy={busy}
              onRetry={() => {
                const fresh = conflict.version;
                setConflict(null);
                void confirm(fresh);
              }}
              onKeep={onClose}
            />
          ) : null}
          <SheetError message={error} />
        </div>
      )}
    </Sheet>
  );
}
