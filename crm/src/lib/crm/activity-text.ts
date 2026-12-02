import { conflictReasonLabel, formatInr, intentLabel, statusLabel } from "@/lib/crm/labels";
import { UNDO_NOTE } from "@/lib/crm/rules";
import { formatIst } from "@/lib/crm/time";

/*
 * The activity timeline in plain sentences. Pure: names and the clock format come in as arguments, so it can be tested.
 * `tone` drives the dot: "state" for changes to the lead's stage, owner, qualification or payment (ink dot),
 * "plain" for everything else (neutral dot), "quiet" for taps on Call and WhatsApp (small, grey line).
 */
export type ActivityInput = {
  activity_type: string;
  previous_value: string | null;
  new_value: string | null;
  note: string | null;
  actor_user_id: string | null;
};

export type ActivityLine = { text: string; detail: string | null; tone: "state" | "plain" | "quiet" };


function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function paymentKindPhrase(kind: string | null): string {
  if (kind === "token_deposit" || kind === "deposit") return "the Token Deposit";
  if (kind === "complete_payment" || kind === "instalment") return "the Complete Payment";
  return "a payment";
}

export function describeActivity(
  activity: ActivityInput,
  names: ReadonlyMap<string, string>,
  format: (iso: string) => string = (iso) => formatIst(iso),
  /** EduVert: the case's team stages, key to label. */
  stages: ReadonlyMap<string, string> = new Map(),
): ActivityLine {
  const who = activity.actor_user_id ? names.get(activity.actor_user_id) ?? "A teammate" : "";
  const said = (text: string, tone: ActivityLine["tone"] = "plain", detail: string | null = null): ActivityLine => ({
    text: who ? `${who} ${text}` : capitalise(text),
    detail,
    tone,
  });
  const name = (value: string | null) => (value ? names.get(value) ?? "a teammate" : "nobody");
  const when = (value: string | null) => (value ? format(value.includes(" ") ? value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00") : value) : "a later time");
  const rawNote = activity.note?.trim() || null;
  const undone = rawNote === UNDO_NOTE || rawNote === "Undo";
  const note = undone ? null : rawNote;
  const previous = activity.previous_value;
  const next = activity.new_value;

  // An undone stage change is not a new decision: say what it put back.
  if (undone && ["status_changed", "lead_reopened", "deal_won", "deal_lost"].includes(activity.activity_type)) {
    return said(`undid the stage change (back to ${next ? statusLabel(next) : "the earlier stage"})`, "state");
  }
  const stage = (key: string | null) => (key ? stages.get(key) ?? key : "a new stage");
  if (undone && activity.activity_type === "stage_changed") return said(`undid the stage change (back to ${stage(next)})`, "state");

  switch (activity.activity_type) {
    case "lead_submitted":
      // Entered by a person (a call, a walk-in) or received from a website.
      if (who) return said(`entered the enquiry${next ? ` (${intentLabel(next)})` : ""}`, "plain");
      return { text: next ? `Enquiry received: ${intentLabel(next)}` : "Enquiry received", detail: null, tone: "plain" };
    case "re_enquired":
      if (who) return said(`added a new enquiry to this case${next ? ` (${intentLabel(next)})` : ""}`, "plain", note);
      return { text: next ? `Enquired again: ${intentLabel(next)}` : "Enquired again", detail: note, tone: "plain" };
    case "contact_conflict_flagged":
      return { text: `Labelled Likely Duplicate: ${conflictReasonLabel(next).toLowerCase()}`, detail: note, tone: "state" };
    case "contact_conflict_resolved":
      // Recorded before December 2026, when a review was still asked for.
      return said(next === "same_person" ? "reviewed the contact details: same person (nothing merged)" : "reviewed the contact details: different people", "plain", note);
    case "stage_changed":
      return said(`moved the stage from ${stage(previous)} to ${stage(next)}`, "state", note);
    case "status_changed":
      return said(`moved the stage from ${previous ? statusLabel(previous) : "New"} to ${next ? statusLabel(next) : "a new stage"}`, "state", note);
    case "lead_reopened":
      return said(`reopened the case as ${next ? statusLabel(next) : "open"}`, "state", note);
    case "deal_won":
      return said("marked the case Enrolled", "state", note);
    case "deal_lost":
      return said("closed the case", "state", note);
    case "lead_claimed":
      return said("claimed this case", "state");
    case "lead_assigned":
      return said(`assigned this case to ${name(next)}`, "state");
    case "lead_reassigned":
      return next ? said(`reassigned this case from ${name(previous)} to ${name(next)}`, "state", note) : said(`unassigned this case (was ${name(previous)})`, "state", note);
    case "lead_released":
      return said(`released this case to unclaimed enquiries (was ${name(previous)})`, "state", note);
    case "ownership_requested":
      return said(next === "release" ? "asked to release this lead" : "asked to hand this lead over", "plain", note);
    case "ownership_request_declined":
      return said(next === "release" ? "declined the request to release this lead" : "declined the request to hand this lead over", "plain", note);
    case "no_answer":
      return said("called: no answer", "plain", note);
    case "spoke_to_prospect":
      return said("spoke to them", "plain", note);
    case "call_back_requested":
      return said("logged a call back request", "plain", note);
    case "contact_other":
      return said("logged a contact", "plain", note);
    case "whatsapp_opened":
      return said("opened WhatsApp", "quiet");
    case "dialler_opened":
      return said("opened the phone dialler", "quiet");
    case "note_added":
      return said("added a note", "plain", note);
    case "follow_up_scheduled":
      return note === "Completion undone" ? said(`reopened a follow-up due ${when(next)}`) : said(`scheduled a follow-up for ${when(next)}`, "plain", note);
    case "follow_up_completed":
      return said("completed a follow-up", "plain", note);
    case "follow_up_rescheduled":
      return said(`rescheduled a follow-up from ${when(previous)} to ${when(next)}`, "plain", note);
    case "follow_up_cancelled":
      return { text: `Follow-up due ${when(next)} cancelled`, detail: note, tone: "plain" };
    case "details_completed":
      return said("completed the enquiry's details (no longer Incomplete)", "state", note);
    case "intake_changed":
      return said(next ? `set the intake to ${next}${previous ? ` (was ${previous})` : ""}` : `cleared the intake${previous ? ` (was ${previous})` : ""}`, "state");
    case "held_filed":
      return said("filed this enquiry from Needs correction", "plain", note);
    case "lead_qualified":
      return said("marked the case as qualified", "state", note);
    case "qualification_cleared":
      return said("cleared the qualification", "state", note);
    case "qualification_restored":
      return said("restored the qualification", "state", note);
    case "payment_recorded": {
      const amount = Number(next);
      return said(`recorded ${paymentKindPhrase(activity.note)} of ${Number.isFinite(amount) ? formatInr(amount) : "an amount"}`, "state");
    }
    case "payment_corrected": {
      const amount = Number(next);
      const was = Number(previous);
      return said(`corrected ${paymentKindPhrase(activity.note)}: now ${Number.isFinite(amount) ? formatInr(amount) : "an amount"}${Number.isFinite(was) && was !== amount ? ` (was ${formatInr(was)})` : ""}`, "state");
    }
    case "adjustment_recorded":
    case "adjustment_voided": {
      const amount = Number(next);
      const [kind, ...rest] = (activity.note ?? "").split(": ");
      const what = kind === "refund" ? "a refund" : kind === "discount" ? "a discount" : "an adjustment";
      const verb = activity.activity_type === "adjustment_recorded" ? "recorded" : "voided";
      return { ...said(`${verb} ${what} of ${Number.isFinite(amount) ? formatInr(amount) : "an amount"}`, "state"), detail: rest.join(": ") || null };
    }
    case "payment_voided": {
      const amount = Number(next);
      return said(`voided a payment of ${Number.isFinite(amount) ? formatInr(amount) : "an amount"}`, "state", note);
    }
    case "fee_agreed": {
      const amount = Number(next) / 100;
      const was = previous ? Number(previous) / 100 : null;
      return said(`set the agreed fee to ${Number.isFinite(amount) ? formatInr(amount) : "an amount"}${was != null && Number.isFinite(was) ? ` (was ${formatInr(was)})` : ""}`, "state");
    }
    default:
      return { text: capitalise(activity.activity_type.replaceAll("_", " ")), detail: note, tone: "plain" };
  }
}
