"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { adminResetMarker, authEnv, crmAuth } from "@/lib/auth/server";
import { hashPassword } from "better-auth/crypto";
import { passwordProblem } from "@/lib/auth/password";
import { invitationMail, sendMail } from "@/lib/email/mail";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
import { currentProfile } from "@/lib/crm/auth";
import { closeReasonValue, intakeMonthValue, statusLabel } from "@/lib/crm/labels";
import { UNDO_NOTE, actorOf, followUpRequired, type Actor } from "@/lib/crm/rules";
import { PERMISSIONS, isPermissionKey, isRole, normaliseLookupPhone, reasonOk, type Role } from "@/lib/crm/access";
import { PHONE_MESSAGE } from "@/lib/crm/phone";
import { formatIst, istDateBound, istLocalToUtc } from "@/lib/crm/time";
import { CrmConflictError, CrmWriteError } from "@/lib/db/client";
import {
  addNoteRecord,
  changeStatusRecord,
  clearQualificationRecord,
  completeDetailsRecord,
  completeFollowUpRecord,
  logContactRecord,
  qualifyLeadRecord,
  recordChannel,
  reopenFollowUpRecord,
  rescheduleFollowUpRecord,
  scheduleFollowUpRecord,
  setIntakeRecord,
  stagePhaseRecord,
} from "@/lib/db/writes";
import {
  assignLeadRecord,
  cancelOwnershipRequest,
  claimLeadRecord,
  declineOwnershipRequest,
  visibleOwner,
  phoneLookup,
  requestOwnershipChange,
  type AssignOutcome,
} from "@/lib/db/ownership";
import {
  INVITATION_DAYS,
  acceptInvitationWithPasswordRecord,
  createInvitation,
  invitationForResend,
  invitationPreview,
  markInvitationEmailFailed,
  passwordResetTarget,
  recordInviteSent,
  revokeSessionsRecord,
  revokeInvitation as revokeInvitationRecord,
  setCapacity,
  setCaseLimits,
  setMemberActive,
  setMemberName,
  setMemberTeams,
  setMemberRole,
  setRolePermission,
  setUserPermission,
} from "@/lib/db/admin";
import { CHANNELS } from "@/lib/crm/programmes";
import {
  addProgrammeRecord,
  addStageRecord,
  moveStageRecord,
  programmeFor,
  renameStageRecord,
  setProgrammeActiveRecord,
  setStageActiveRecord,
} from "@/lib/db/catalogue";
import { manualEnquiryRecord, normaliseEmail, normalisePhone } from "@/lib/db/intake";
import { setWorkspaceRecord } from "@/lib/db/onboarding";
import { discardHeldRecord, fileHeldRecord } from "@/lib/db/held";
import {
  correctCasePaymentRecord,
  recordAdjustmentRecord,
  recordCasePaymentRecord,
  setCaseFeeRecord,
  voidAdjustmentRecord,
  voidCasePaymentRecord,
} from "@/lib/db/operations";
import { parseInrAmount, paymentReference } from "@/lib/crm/payment";
import { saveTourRecord } from "@/lib/db/onboarding";
import { TOUR_VERSION } from "@/lib/crm/tour";

/** What is saved now ("current") versus what the user tried to save ("attempted"), with the record's current version for a retry. */
export type Conflict = { field: string; current: string; attempted: string; version: string; /** What changed, in a sentence, when known. */ summary?: string };

/** What an action changed from, so the screen can offer Undo with the version this result carries. */
export type Previous = {
  status?: string;
  stageKey?: string | null;
  lostReason?: string | null;
  closedAt?: string | null;
  dueAt?: string;
  note?: string;
};

export type ActionResult = {
  ok: boolean;
  error: string;
  notice?: string;
  /** The lead's new version (leads.updated_at as text). */
  version?: string;
  /** The follow-up's new version (follow_ups.updated_at as text). */
  followUpVersion?: string;
  followUpId?: string;
  /** How many due or overdue follow-ups the call outcome completed (approved rule: a logged call closes them). */
  completedFollowUps?: number;
  conflict?: Conflict;
  previous?: Previous;
  /** A lost claim, for someone allowed to see the lead: who owns it now. */
  owner?: string;
};

const STATUSES = new Set(["new", "contacting", "interested", "proposal_sent", "won", "lost"]);
const CONTACTS = new Set(["no_answer", "spoke_to_prospect", "call_back_requested", "contact_other"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Version tokens are database timestamps as text, e.g. "2026-11-11 11:28:05.379322+00". Anything else is refused before it reaches SQL.
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const GENERIC = "That change could not be saved. Try again.";
const STALE = "This page is out of date. Refresh and try again.";

/**
 * Invalidate the same paths as before (nothing is narrowed), but after the reply has gone out. Revalidating inside the
 * action makes Next render the whole revalidated page into the action's response, so the saved/not saved answer waits
 * for that render. Deferring it lets the answer arrive first; the client then calls router.refresh() (which also
 * clears its segment cache) so every screen is fresh again.
 */
function revalidateAfterReply(path: string, type?: "layout" | "page") {
  after(() => {
    revalidatePath(path, type);
  });
}

function text(formData: FormData, key: string, max = 2000): string {
  return String(formData.get(key) ?? "").trim().slice(0, max);
}

function uuid(formData: FormData, key: string): string | null {
  const value = text(formData, key, 80);
  return UUID.test(value) ? value : null;
}

/** The record version the user saw. Null when it is missing or malformed. */
function versionOf(formData: FormData, key = "version"): string | null {
  const value = text(formData, key, 64);
  return TIMESTAMP.test(value) ? value : null;
}

/** A database timestamp passed back by an Undo (kept as text so microseconds survive). */
function timestampOf(formData: FormData, key: string): string | null {
  const value = text(formData, key, 64);
  return TIMESTAMP.test(value) ? value : null;
}

/** A follow-up time: either the IST "YYYY-MM-DDTHH:mm" the pickers send, or a stored timestamp an Undo sends back. */
function dueOf(value: string): string | null {
  if (!value) return null;
  const local = istLocalToUtc(value);
  if (local) return local;
  return TIMESTAMP.test(value) ? value : null;
}

function describeValue(field: string, value: string): string {
  if (field === "status") return statusLabel(value);
  if (field === "due_at") {
    const shown = TIMESTAMP.test(value) ? formatIst(value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00")) : "";
    return shown && shown !== "—" ? shown : value;
  }
  if (field === "follow_up") return value === "completed" ? "Done" : value === "pending" ? "Pending" : value;
  return value;
}

function conflictOf(error: CrmConflictError): Conflict {
  return {
    field: error.field,
    current: describeValue(error.field, error.current),
    attempted: describeValue(error.field, error.attempted),
    version: error.version,
    ...(error.summary ? { summary: error.summary } : {}),
  };
}

function failure(error: unknown, fallback = GENERIC): ActionResult {
  if (error instanceof CrmConflictError) {
    const conflict = conflictOf(error);
    return {
      ok: false,
      error: `${error.message} Now saved: ${conflict.current || "changed"}.${conflict.attempted ? ` You tried: ${conflict.attempted}.` : ""}`,
      conflict,
    };
  }
  if (error instanceof CrmWriteError) return { ok: false, error: error.message };
  return { ok: false, error: fallback };
}

/** Signed-in check, then the action with the actor every ownership-checked write needs. */
async function run(action: (actor: Actor) => Promise<Partial<ActionResult> | void>, options: { path?: string } = {}): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  try {
    const extra = (await action(actorOf(profile))) ?? {};
    if (options.path) revalidateAfterReply(options.path);
    else revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", ...extra };
  } catch (error) {
    return failure(error);
  }
}

export async function signOut() {
  const auth = crmAuth();
  if (auth) await auth.api.signOut({ headers: await headers() }).catch(() => null);
  redirect("/admin/login");
}

const CLAIM_ERROR: Record<string, string> = {
  unavailable: "This enquiry is no longer available to claim.",
  capacity: "You already have as many open cases as your limit allows in this team. Close or hand one back before claiming another.",
  forbidden: "You can't claim enquiries. Ask a Founder.",
};

/**
 * Remember that the signed-in person finished or skipped the guided tour. Writes only their own onboarding row; it changes no
 * lead, access or permission. A failure is reported but never blocks the screen: at worst the tour is offered again.
 */
export async function saveTourStatus(status: "completed" | "dismissed"): Promise<ActionResult> {
  if (status !== "completed" && status !== "dismissed") return { ok: false, error: "Not saved." };
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  try {
    await saveTourRecord(profile.id, status, TOUR_VERSION);
    return { ok: true, error: "" };
  } catch {
    return { ok: false, error: "Couldn’t remember that the tour was seen. It may show again next time." };
  }
}

/** Atomic: exactly one of several people claiming the same enquiry gets it. Contact details are shown only after this succeeds. */
export async function claimLead(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: CLAIM_ERROR.unavailable };
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  try {
    const result = await claimLeadRecord(leadId, profile.id);
    if (result.outcome === "unavailable") {
      // Someone who may see the lead (a Founder, a permitted manager) is told who claimed it; they can still open it.
      const owner = await visibleOwner(leadId, profile.id).catch(() => null);
      if (owner && owner.id !== profile.id) {
        revalidateAfterReply("/admin", "layout");
        return { ok: false, error: `${owner.name} claimed this lead first. You can still open it.`, owner: owner.name };
      }
    }
    if (result.outcome !== "claimed" && result.outcome !== "already_yours") return { ok: false, error: CLAIM_ERROR[result.outcome] ?? CLAIM_ERROR.unavailable };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", ...(result.version ? { version: result.version } : {}) };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

const ASSIGN_ERROR: Record<AssignOutcome, string> = {
  assigned: "",
  forbidden: "You can't move this case. A Counsellor's own case is released by a Manager or Founder.",
  not_found: "Case not found.",
  scope: "Only a Founder can move a Founder's case or give a case to a Founder.",
  target: "Choose an active teammate.",
  target_team: "Choose someone who works in this case's team.",
  unchanged: "Nothing changed: that person already owns this case.",
  conflict: STALE,
  reason: "Choose a reason. For Other, write a short explanation.",
  capacity: "That Counsellor has reached their case limit in this team.",
  request: "That request was already decided. Refresh and try again.",
};

/**
 * Assign, reassign or release (empty userId) a lead. Needs team.assign; the database checks scope, capacity, the reason and
 * the version the person saw, moves pending follow-ups and writes the audit record in one transaction. A requestId approves
 * that pending request.
 */
export async function assignLead(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const requested = text(formData, "userId", 80);
  const userId = requested ? uuid(formData, "userId") : null;
  if (!leadId || (requested && !userId)) return { ok: false, error: "Choose a teammate." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const reason = text(formData, "reason", 40);
  const note = text(formData, "reasonNote", 500);
  const requestId = uuid(formData, "requestId");
  if (reason && !reasonOk(reason, note)) return { ok: false, error: ASSIGN_ERROR.reason };
  try {
    const result = await assignLeadRecord({ leadId, actorId: profile.id, targetId: userId, reason, note, expectedVersion: version, requestId });
    if (result.outcome !== "assigned") {
      return { ok: false, error: ASSIGN_ERROR[result.outcome] ?? GENERIC, ...(result.outcome === "conflict" && result.version ? { version: result.version } : {}) };
    }
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: userId ? "Owner changed." : "Released to unclaimed enquiries. Its follow-ups wait there for whoever claims it next.", ...(result.version ? { version: result.version } : {}) };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** An owner asks a Founder or Manager to move or release their case. Counsellors cannot move cases themselves. */
export async function requestOwnershipChangeAction(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const kind = text(formData, "kind", 20);
  const reason = text(formData, "reason", 40);
  const note = text(formData, "reasonNote", 500);
  if (!leadId) return { ok: false, error: "Lead not found." };
  if (kind !== "reassign" && kind !== "release") return { ok: false, error: "Choose what you're asking for." };
  if (!reasonOk(reason, note)) return { ok: false, error: ASSIGN_ERROR.reason };
  try {
    const result = await requestOwnershipChange({ leadId, actorId: profile.id, kind, reason, note, suggestedOwner: uuid(formData, "suggestedOwner") });
    if (result.outcome === "duplicate") return { ok: false, error: "There's already a pending request for this case." };
    if (result.outcome === "reason") return { ok: false, error: ASSIGN_ERROR.reason };
    if (result.outcome !== "requested") return { ok: false, error: "Only the case's owner can ask for this." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Request sent. A Founder or Manager will decide." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function declineOwnershipRequestAction(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const requestId = uuid(formData, "requestId");
  if (!requestId) return { ok: false, error: "That request was already decided." };
  try {
    const outcome = await declineOwnershipRequest(requestId, profile.id, text(formData, "note", 500));
    if (outcome === "forbidden" || outcome === "scope") return { ok: false, error: "You can't decide this request." };
    if (outcome !== "declined") return { ok: false, error: "That request was already decided." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Request declined." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function cancelOwnershipRequestAction(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const requestId = uuid(formData, "requestId");
  if (!requestId) return { ok: false, error: "That request was already decided." };
  try {
    const outcome = await cancelOwnershipRequest(requestId, profile.id);
    if (outcome !== "cancelled") return { ok: false, error: "That request was already decided." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Request withdrawn." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export type LookupResponse = {
  ok: boolean;
  error: string;
  /** pool: an unclaimed enquiry (fields below); yours: your own case; visible: a case you can open; none: nothing you can open. */
  outcome?: "pool" | "yours" | "visible" | "none";
  leadId?: string;
  reference?: string;
  /** Programme or destination and intake, when the enquiry named them. */
  programme?: string | null;
  source?: string | null;
  receivedAt?: string | null;
  incomplete?: boolean;
};

/**
 * Incoming call: find the caller's case by their complete number. The result opens the case at the level the person may
 * see it (decision D30). Rate-limited; nothing identifying is returned for an unclaimed enquiry before a claim.
 */
export async function lookupIncomingCall(formData: FormData): Promise<LookupResponse> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const phone = normaliseLookupPhone(text(formData, "phone", 40));
  if (!phone) return { ok: false, error: PHONE_MESSAGE };
  try {
    const result = await phoneLookup(profile.id, phone);
    if (result.outcome === "rate_limited") return { ok: false, error: "Too many lookups. Wait a few minutes and try again." };
    if (result.outcome === "forbidden") return { ok: false, error: "You can't look up callers." };
    if (result.outcome === "invalid") return { ok: false, error: PHONE_MESSAGE };
    if (result.outcome === "pool") {
      return {
        ok: true,
        error: "",
        outcome: "pool",
        leadId: result.leadId ?? undefined,
        reference: result.reference ?? undefined,
        programme: result.programme,
        source: result.utmSource ?? result.source,
        receivedAt: result.createdAt,
        incomplete: result.incomplete === true,
      };
    }
    if (result.outcome === "yours" || result.outcome === "visible") return { ok: true, error: "", outcome: result.outcome, leadId: result.leadId ?? undefined, reference: result.reference ?? undefined };
    return { ok: true, error: "", outcome: "none" };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function changeLeadStatus(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  // EduVert: a team stage may be given instead of a phase; its phase comes from the case's own team. Won and Lost stages
  // still go through Close (payment, reason), so they are refused here.
  const stageKey = stageKeyOf(formData);
  let status = text(formData, "status", 40);
  if (leadId && stageKey) {
    const profile = await currentProfile();
    if (!profile) return { ok: false, error: "Sign in again." };
    let phase: string | null = null;
    try {
      phase = await stagePhaseRecord(leadId, stageKey, profile.id);
    } catch {
      return { ok: false, error: GENERIC };
    }
    if (!phase) return { ok: false, error: "Choose a stage." };
    if (phase === "won" || phase === "lost") return { ok: false, error: "Use Close to mark this case enrolled or closed." };
    status = phase;
  }
  if (!leadId || !STATUSES.has(status)) return { ok: false, error: "Choose a stage." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const closedDate = text(formData, "closedOn", 10);
  // Closing without enrolment always needs a reason from the team's list, or Other with a few words (decision Q14).
  const lostReason = status === "lost" ? closeReasonValue(text(formData, "lostReason", 500), text(formData, "lostReasonOther", 400)) : "";
  if (status === "lost" && !lostReason) return { ok: false, error: "Choose why the case closed. For Other, write a few words." };
  return run(async (actor) => {
    const result = await changeStatusRecord({
      leadId,
      actor,
      status,
      note: text(formData, "note"),
      closedAt: closedDate ? istDateBound(closedDate) : null,
      lostReason,
      expectedVersion: version,
      stageKey,
    });
    return { version: result.version, previous: result.previous };
  });
}

function stageKeyOf(formData: FormData): string | null {
  const value = text(formData, "stage", 40);
  return /^[a-z][a-z0-9_]{1,39}$/.test(value) ? value : null;
}

/**
 * Undo of a stage change. Carries the version the original change returned plus the stage it replaced
 * (status, lostReason, closedAt), so a reopen can restore its reason and close date.
 * An Enrolled case with a payment that is not voided is never moved back by an Undo (decision D34).
 */
export async function undoStatusChange(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const status = text(formData, "status", 40);
  if (!leadId || !STATUSES.has(status)) return { ok: false, error: "Nothing to undo." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await changeStatusRecord({
      leadId,
      actor,
      status,
      note: UNDO_NOTE,
      closedAt: timestampOf(formData, "closedAt"),
      lostReason: status === "lost" ? text(formData, "lostReason", 500) : "",
      expectedVersion: version,
      forbidPaid: true,
      stageKey: stageKeyOf(formData),
    });
    return { version: result.version, notice: "Change undone." };
  });
}

const QUALIFY_NOTICE: Record<string, string> = {
  noop: "This case is already qualified.",
  restore: "Qualification restored.",
  saved: "Marked Qualified.",
};

export async function qualifyLead(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Lead not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  try {
    const result = await qualifyLeadRecord({ leadId, actor: actorOf(profile), note: text(formData, "note"), expectedVersion: version });
    if (result.outcome === "missing") return { ok: false, error: "Case not found." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: QUALIFY_NOTICE[result.outcome] ?? "Marked Qualified.", ...(result.version ? { version: result.version } : {}) };
  } catch (error) {
    return failure(error);
  }
}

export async function clearQualification(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Lead not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  try {
    const result = await clearQualificationRecord({ leadId, actor: actorOf(profile), note: text(formData, "note"), expectedVersion: version });
    revalidateAfterReply("/admin", "layout");
    if (result.outcome === "missing") return { ok: false, error: "This case is not currently qualified." };
    return {
      ok: true,
      error: "",
      notice: "Qualification cleared.",
      ...(result.version ? { version: result.version } : {}),
    };
  } catch (error) {
    return failure(error);
  }
}


export async function addNote(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const note = text(formData, "note");
  if (!leadId) return { ok: false, error: "Lead not found." };
  if (!note) return { ok: false, error: "Write a note before saving." };
  return run(async (actor) => {
    await addNoteRecord(leadId, note, actor);
  });
}

/**
 * The unified outcome write ("Log call", "Save & next"): the result, an optional stage change and an optional
 * follow-up are saved together or not at all. "No answer" must come with a follow-up time. A stage change
 * carries `status` and the lead `version` the user saw.
 */
export async function logContact(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const kind = text(formData, "kind", 40);
  if (!leadId || !CONTACTS.has(kind)) return { ok: false, error: "Choose a contact result." };
  const due = text(formData, "dueAt", 20);
  const dueAt = due ? istLocalToUtc(due) : null;
  if (due && !dueAt) return { ok: false, error: "Choose a follow-up time." };
  if (followUpRequired(kind) && !dueAt) return { ok: false, error: "No answer needs a follow-up time. Choose when to call again." };
  let status = text(formData, "status", 40);
  // The team's stage, when the call sheet offers them: its phase comes from the case's own team.
  const stageKey = stageKeyOf(formData);
  if (stageKey) {
    const profile = await currentProfile();
    if (!profile) return { ok: false, error: "Sign in again." };
    const phase = await stagePhaseRecord(leadId, stageKey, profile.id).catch(() => null);
    if (!phase || phase === "won" || phase === "lost") return { ok: false, error: "Choose a stage." };
    status = phase;
  }
  if (status && !STATUSES.has(status)) return { ok: false, error: "Choose a stage." };
  const version = status ? versionOf(formData) : null;
  if (status && !version) return { ok: false, error: STALE };
  const closedDate = text(formData, "closedOn", 10);
  const lostReason = status === "lost" ? closeReasonValue(text(formData, "lostReason", 500), text(formData, "lostReasonOther", 400)) : "";
  if (status === "lost" && !lostReason) return { ok: false, error: "Choose why the case closed. For Other, write a few words." };
  const requested = uuid(formData, "assignedTo");
  // "Log & done" from Follow-ups: complete this follow-up in the same statement as the call.
  const completeId = uuid(formData, "completeFollowUpId");
  const completeVersion = versionOf(formData, "completeFollowUpVersion");
  if (text(formData, "completeFollowUpId", 80) && !completeId) return { ok: false, error: "This follow-up is no longer pending." };
  if (completeId && !completeVersion) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await logContactRecord({
      leadId,
      actor,
      kind,
      note: text(formData, "note"),
      dueAt,
      followUpNote: text(formData, "followUpNote"),
      // Only someone holding team.edit may give the follow-up to another person; the database ignores it otherwise.
      assigneeId: requested,
      status: status || null,
      expectedVersion: version,
      lostReason,
      closedAt: closedDate ? istDateBound(closedDate) : null,
      completeFollowUp: completeId && completeVersion ? { id: completeId, version: completeVersion } : null,
      stageKey,
    });
    return {
      version: result.version,
      ...(result.followUpId ? { followUpId: result.followUpId } : {}),
      ...(result.followUpVersion ? { followUpVersion: result.followUpVersion } : {}),
      ...(result.completedCount ? { completedFollowUps: result.completedCount } : {}),
    };
  });
}

export async function recordChannelOpen(leadId: string, channel: "phone" | "whatsapp") {
  if (!UUID.test(leadId)) return;
  const profile = await currentProfile();
  if (!profile) return;
  try {
    await recordChannel(leadId, actorOf(profile), channel);
  } catch {
    return;
  }
}

export async function scheduleFollowUp(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const dueAt = istLocalToUtc(text(formData, "dueAt", 20));
  if (!leadId) return { ok: false, error: "Lead not found." };
  if (!dueAt) return { ok: false, error: "Choose a follow-up time." };
  const requested = uuid(formData, "assignedTo");
  return run(async (actor) => {
    // The case's owner gets the follow-up, whoever creates it (the actor, if nobody owns it yet). Only someone holding
    // team.edit may choose someone else, deliberately (decision D24).
    const result = await scheduleFollowUpRecord({ leadId, actor, assigneeId: requested, dueAt, note: text(formData, "note") });
    return { followUpId: result.followUpId, followUpVersion: result.followUpVersion };
  });
}

export async function completeFollowUp(formData: FormData): Promise<ActionResult> {
  const followUpId = uuid(formData, "followUpId");
  if (!followUpId) return { ok: false, error: "This follow-up is no longer pending." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await completeFollowUpRecord({ followUpId, actor, expectedVersion: version });
    return { followUpVersion: result.followUpVersion };
  });
}

/** Undo of Done: a completed follow-up goes back to pending. */
export async function reopenFollowUp(formData: FormData): Promise<ActionResult> {
  const followUpId = uuid(formData, "followUpId");
  if (!followUpId) return { ok: false, error: "Nothing to undo." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await reopenFollowUpRecord({ followUpId, actor, expectedVersion: version });
    return { followUpVersion: result.followUpVersion, notice: "Change undone." };
  });
}

/**
 * Reschedules a follow-up (how a mistaken time is corrected, decision D25). The result carries the time and note it had;
 * Undo calls this again with that time, `exactNote=1` and the version this call returned.
 */
export async function rescheduleFollowUp(formData: FormData): Promise<ActionResult> {
  const followUpId = uuid(formData, "followUpId");
  const dueAt = dueOf(text(formData, "dueAt", 64));
  if (!followUpId || !dueAt) return { ok: false, error: "Choose a follow-up time." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const exactNote = text(formData, "exactNote", 1) === "1";
  return run(async (actor) => {
    const result = await rescheduleFollowUpRecord({ followUpId, dueAt, note: text(formData, "note"), exactNote, actor, expectedVersion: version });
    return { followUpVersion: result.followUpVersion, previous: { dueAt: result.previous.dueAt, note: result.previous.note } };
  });
}

/* Team & Permissions ----------------------------------------------------------------------------------------
 * Founders administer anyone; a Manager with team.manage_counsellors administers Counsellors in their own teams (decision
 * Q04). Every database function checks this again.
 */

const ADMIN_ERROR: Record<string, string> = {
  forbidden: "You can't change this. Managers manage Counsellors in their own teams; everything else is for a Founder.",
  self: "You can't change your own role, teams, access or permissions. Ask a Founder.",
  not_found: "That person no longer exists.",
  last_founder: "At least one active Founder must remain.",
  locked: "That permission is fixed for this role and can't be changed.",
  unknown: "Unknown permission.",
  invalid: "Check the details and try again.",
  email_in_use: "Someone in the CRM already uses that email. Restore their access instead of inviting again.",
  teams: "Choose at least one team. Everyone must belong to a workspace.",
  owns_leads: "They still own open cases in a team they would leave. Reassign those cases first.",
  moves: "Choose who takes over their open cases in each team (a person, or the team's unclaimed queue) before deactivating them.",
  target_team: "Choose an active person who works in that team.",
  scope: "Only a Founder can give cases to a Founder.",
  capacity: "That Counsellor would go over their case limit. Choose someone else or the unclaimed queue.",
  label: "Use 2 to 40 characters.",
  duplicate: "That name is already used in this team.",
  system: "Not Contacted and Contact Attempted can be renamed but not retired.",
  last: "Each part of the pipeline needs at least one active stage. Add another before retiring this one.",
};

/** Team ids chosen in a form (checkboxes named "teams"); the database checks they exist and that the actor may use them. */
function teamIds(formData: FormData): string[] {
  return [...new Set(formData.getAll("teams").map(String).filter((id) => /^[a-z][a-z0-9_]{1,15}$/.test(id)))];
}

function adminResult(outcome: string, notice: string): ActionResult {
  if (outcome === "saved" || outcome === "unchanged") {
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "unchanged" ? "Nothing changed." : notice };
  }
  return { ok: false, error: ADMIN_ERROR[outcome] ?? GENERIC };
}

export type InviteResult = ActionResult & { email?: string };

const EMAIL_FAILED =
  "The invitation email couldn’t be sent. It is listed under Pending invitations as not delivered and nobody has a working link: press Resend once email sending works.";

/**
 * Emails a one-time invitation link. Only the link's hash is stored, and nobody but the invited person sees the link. Only
 * the newest invitation for an address works. If the email can't be sent, the invitation stays pending marked "not
 * delivered", so it can simply be resent (decision F10).
 */
async function sendInvitation(actor: { id: string; name: string }, input: { email: string; name: string; role: Role; teams: string[] }): Promise<InviteResult> {
  const env = authEnv();
  if (!env) return { ok: false, error: GENERIC };
  if (input.teams.length === 0) return { ok: false, error: ADMIN_ERROR.teams };
  const result = await createInvitation({ actorId: actor.id, email: input.email, name: input.name, role: input.role, teams: input.teams });
  if (result.outcome !== "invited" || !result.token || !result.invitationId) return { ok: false, error: ADMIN_ERROR[result.outcome] ?? GENERIC };
  const sent = await sendMail(invitationMail({
    to: input.email,
    name: input.name,
    invitedBy: actor.name,
    role: input.role,
    teams: input.teams.map((team) => WORKSPACE_NAME[team] ?? team),
    link: `${env.baseUrl}/admin/invite/${result.token}`,
    days: INVITATION_DAYS,
  }));
  revalidateAfterReply("/admin/settings/team");
  if (!sent.ok) {
    await markInvitationEmailFailed(actor.id, result.invitationId).catch(() => undefined);
    return { ok: false, error: EMAIL_FAILED };
  }
  await recordInviteSent(actor.id, result.invitationId).catch(() => undefined);
  return { ok: true, error: "", email: input.email, notice: `Invitation emailed to ${input.email}. The link works once, for ${INVITATION_DAYS} days.` };
}

export async function inviteMember(_previous: InviteResult, formData: FormData): Promise<InviteResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const email = text(formData, "email", 200).toLowerCase();
  const name = text(formData, "name", 80);
  const role = text(formData, "role", 20);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Enter a valid email." };
  if (name.length < 2) return { ok: false, error: "Enter the person's name." };
  if (!isRole(role)) return { ok: false, error: "Choose a role." };
  try {
    return await sendInvitation(profile, { email, name, role: role as Role, teams: teamIds(formData) });
  } catch {
    return { ok: false, error: "That invitation could not be created." };
  }
}

/**
 * Sends a fresh link with the same role and teams. Creating it withdraws the earlier link at once, so only the newest link
 * ever works; if the new email can't be sent, the person is told plainly and can resend again (decision F10).
 */
export async function resendInvitation(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const id = uuid(formData, "invitationId");
  if (!id) return { ok: false, error: "That invitation is no longer open." };
  try {
    const invitation = await invitationForResend(profile.id, id);
    if (!invitation) return { ok: false, error: "That invitation is no longer open, or you can't manage it." };
    return await sendInvitation(profile, invitation);
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** Emails the person a reset link (they choose the new password; nobody else sees it). Active members only. */
export async function sendPasswordReset(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const userId = uuid(formData, "userId");
  const auth = crmAuth();
  if (!userId || !auth) return { ok: false, error: GENERIC };
  try {
    const target = await passwordResetTarget(profile.id, userId);
    if (target.outcome === "forbidden") return { ok: false, error: ADMIN_ERROR.forbidden };
    if (!target.email) return { ok: false, error: "Only an active member can be sent a reset link. Restore their access first." };
    await auth.api.requestPasswordReset({
      body: { email: target.email, redirectTo: "/admin/reset-password" },
      headers: new Headers({ "x-eduvert-admin-reset": adminResetMarker() }),
    });
    return { ok: true, error: "", notice: `Reset link emailed to ${target.email}. It works once, for 1 hour.` };
  } catch (error) {
    const code = (error as { body?: { code?: string } })?.body?.code;
    if (code === "RESET_LIMIT") return { ok: false, error: "Three reset links were already sent to this person in the last hour. Try again later." };
    if (code === "EMAIL_NOT_SENT") return { ok: false, error: "The reset email couldn’t be sent. Check that email sending is set up." };
    return { ok: false, error: GENERIC };
  }
}

/** Signs the person out on every device, without disabling the account. */
export async function revokeSessions(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const userId = uuid(formData, "userId");
  if (!userId) return { ok: false, error: GENERIC };
  try {
    const outcome = await revokeSessionsRecord(profile.id, userId);
    if (outcome === "forbidden") return { ok: false, error: ADMIN_ERROR.forbidden };
    if (outcome !== "saved") return { ok: false, error: ADMIN_ERROR.not_found };
    return { ok: true, error: "", notice: userId === profile.id ? "Signed out everywhere." : "Signed out on every device. They can sign in again with their password." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function revokeInvitation(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const id = uuid(formData, "invitationId");
  if (!id) return { ok: false, error: "That invitation is no longer open." };
  try {
    const outcome = await revokeInvitationRecord(profile.id, id);
    if (outcome === "revoked") {
      revalidateAfterReply("/admin/settings/team");
      return { ok: true, error: "", notice: "Invitation withdrawn. The link no longer works." };
    }
    return { ok: false, error: outcome === "forbidden" ? ADMIN_ERROR.forbidden : "That invitation is no longer open." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/**
 * Role (Founders only), display name, teams or active state for one person. Deactivating someone who owns open cases needs,
 * for each team, who takes them over: form fields "move_<team>" with a person's ID or "pool" (decision Q05). Deactivation
 * signs the person out immediately.
 */
export async function updateMember(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const userId = uuid(formData, "userId");
  if (!userId) return { ok: false, error: ADMIN_ERROR.not_found };
  const field = text(formData, "field", 20);
  try {
    if (field === "role") {
      const role = text(formData, "role", 20);
      if (!isRole(role)) return { ok: false, error: "Choose a role." };
      return adminResult(await setMemberRole(profile.id, userId, role as Role), "Role changed. It applies from their next action.");
    }
    if (field === "name") return adminResult(await setMemberName(profile.id, userId, text(formData, "name", 80)), "Name changed.");
    if (field === "teams") {
      const teams = teamIds(formData);
      if (teams.length === 0) return { ok: false, error: ADMIN_ERROR.teams };
      return adminResult(await setMemberTeams(profile.id, userId, teams), "Teams changed. It applies from their next action.");
    }
    if (field === "active") {
      const active = text(formData, "active", 5) === "true";
      const moves: Record<string, string> = {};
      for (const [key, value] of formData.entries()) {
        const team = /^move_([a-z][a-z0-9_]{1,15})$/.exec(key)?.[1];
        const target = String(value).trim();
        if (team && (target === "pool" || UUID.test(target))) moves[team] = target;
      }
      // Deactivation deletes the person's sessions in the same transaction, so they are signed out at once; every request
      // also reloads the profile and refuses an inactive one.
      const outcome = await setMemberActive(profile.id, userId, active, moves);
      return adminResult(outcome, active ? "Access restored." : "Deactivated and signed out. Their open cases moved as chosen; their history stays.");
    }
    return { ok: false, error: GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A role default (scope=role, Founders only) or one person's override (scope=user; value "role" removes the override). */
export async function setPermission(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const key = text(formData, "key", 40);
  if (!isPermissionKey(key)) return { ok: false, error: ADMIN_ERROR.unknown };
  const value = text(formData, "value", 10);
  const label = PERMISSIONS.find((permission) => permission.key === key)?.label ?? key;
  try {
    if (text(formData, "scope", 10) === "role") {
      const role = text(formData, "role", 20);
      if (!isRole(role) || (value !== "true" && value !== "false")) return { ok: false, error: ADMIN_ERROR.invalid };
      return adminResult(await setRolePermission(profile.id, role, key, value === "true"), `${label}: role default updated.`);
    }
    const userId = uuid(formData, "userId");
    if (!userId || !["true", "false", "role"].includes(value)) return { ok: false, error: ADMIN_ERROR.invalid };
    return adminResult(await setUserPermission(profile.id, userId, key, value === "role" ? null : value === "true"), `${label}: updated for this person.`);
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** The CRM-wide default case limit per team for Counsellors (Founders). Blank = no default limit. */
export async function setAssociateCapacity(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const raw = text(formData, "capacity", 6);
  const capacity = raw === "" ? null : Number(raw);
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 0)) return { ok: false, error: "Enter a whole number of 0 or more, or leave it blank for no limit." };
  try {
    return adminResult(
      await setCapacity(profile.id, capacity),
      capacity === null ? "No default limit: Counsellors without their own limit can hold any number of open cases." : `Counsellors can now hold up to ${capacity} open cases in each team, unless they have their own limit.`,
    );
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/**
 * Case limits for Counsellors in one team: the people ticked ("userIds"), or everyone ("scope=all"). kind: default (follow
 * the CRM-wide default), custom (limit, 0 or more) or unlimited (decision Q01).
 */
export async function setCounsellorLimits(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const team = text(formData, "team", 16);
  const kind = text(formData, "kind", 12);
  if (!/^[a-z][a-z0-9_]{1,15}$/.test(team)) return { ok: false, error: "Choose a team." };
  if (kind !== "default" && kind !== "custom" && kind !== "unlimited") return { ok: false, error: "Choose a limit." };
  const limit = kind === "custom" ? Number(text(formData, "limit", 6)) : null;
  if (kind === "custom" && (!Number.isInteger(limit) || (limit ?? -1) < 0)) return { ok: false, error: "Enter a whole number of 0 or more." };
  const everyone = text(formData, "scope", 5) === "all";
  const ids = [...new Set(formData.getAll("userIds").map(String).filter((id) => UUID.test(id)))];
  if (!everyone && ids.length === 0) return { ok: false, error: "Choose at least one Counsellor." };
  try {
    const result = await setCaseLimits(profile.id, team, everyone ? null : ids, kind, limit);
    if (result.outcome === "saved") {
      revalidateAfterReply("/admin", "layout");
      return { ok: true, error: "", notice: `Case limit updated for ${result.changed} ${result.changed === 1 ? "Counsellor" : "Counsellors"}.` };
    }
    if (result.outcome === "unchanged") return { ok: true, error: "", notice: "Nothing changed." };
    return { ok: false, error: ADMIN_ERROR[result.outcome] ?? GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/* Stages and the course list (Founders) ------------------------------------------------------------------------- */

const PHASES = new Set(["new", "contacting", "interested", "proposal_sent", "won", "lost"]);

/** Add, rename, retire, restore or move one of a team's stages (decision Q10). */
export async function editStage(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const team = text(formData, "team", 16);
  const op = text(formData, "op", 10);
  const key = text(formData, "key", 40);
  const label = text(formData, "label", 60);
  if (!/^[a-z][a-z0-9_]{1,15}$/.test(team)) return { ok: false, error: GENERIC };
  try {
    if (op === "add") {
      const phase = text(formData, "phase", 20);
      if (!PHASES.has(phase)) return { ok: false, error: "Choose where the stage belongs." };
      return adminResult(await addStageRecord(profile.id, team, label, phase), `Stage “${label}” added.`);
    }
    if (!/^[a-z][a-z0-9_]{1,39}$/.test(key)) return { ok: false, error: GENERIC };
    if (op === "rename") return adminResult(await renameStageRecord(profile.id, team, key, label), "Stage renamed.");
    if (op === "retire" || op === "restore") return adminResult(await setStageActiveRecord(profile.id, team, key, op === "restore"), op === "retire" ? "Stage retired. Cases already in it keep it." : "Stage restored.");
    if (op === "up" || op === "down") return adminResult(await moveStageRecord(profile.id, team, key, op), "Stage moved.");
    return { ok: false, error: GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** Add (or restore) a course or destination to a team's catalogue, or retire one (decision F07). */
export async function editProgramme(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const team = text(formData, "team", 16);
  const slug = text(formData, "slug", 80).toLowerCase();
  const op = text(formData, "op", 10);
  if (!/^[a-z][a-z0-9_]{1,15}$/.test(team) || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) {
    return { ok: false, error: "Use the website's page name: lower-case letters, numbers and hyphens (for example: sem-course)." };
  }
  try {
    if (op === "add") {
      const label = text(formData, "label", 120);
      const outcome = await addProgrammeRecord(profile.id, team, slug, label);
      if (outcome === "label") return { ok: false, error: "Give it a name of 2 to 120 characters." };
      return adminResult(outcome, `“${label}” is in the list. Held enquiries about it can now be filed.`);
    }
    if (op === "retire" || op === "restore") return adminResult(await setProgrammeActiveRecord(profile.id, team, slug, op === "restore"), op === "retire" ? "Retired. Existing cases keep it." : "Restored.");
    return { ok: false, error: GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

const ACCEPT_ERROR: Record<string, string> = {
  invalid: "This invitation link isn't valid. Ask whoever invited you for a new one.",
  expired: "This invitation has expired. Ask whoever invited you for a new one.",
  revoked: "This invitation was replaced or withdrawn. Use the newest email, or ask whoever invited you for a new one.",
  used: "This invitation has already been used. Sign in instead.",
  email_in_use: "That email already has a CRM account. Sign in, or reset your password.",
};

/**
 * The invitation's last step: the person's own password is hashed here (Better Auth's hasher), and the identity, password
 * and CRM profile are created in one database transaction. Then the person is signed in.
 */
export async function acceptInvitationWithPassword(formData: FormData): Promise<{ ok: boolean; error: string; signedIn: boolean }> {
  const token = text(formData, "token", 120);
  const password = String(formData.get("password") ?? "");
  const preview = await invitationPreview(token).catch(() => ({ state: "invalid" as const, email: null }));
  if (preview.state !== "open" || !preview.email) return { ok: false, error: ACCEPT_ERROR[preview.state] ?? ACCEPT_ERROR.invalid, signedIn: false };
  const problem = passwordProblem(password, preview.email);
  if (problem) return { ok: false, error: problem, signedIn: false };
  const auth = crmAuth();
  if (!auth) return { ok: false, error: GENERIC, signedIn: false };
  try {
    const result = await acceptInvitationWithPasswordRecord({ token, userId: crypto.randomUUID(), passwordHash: await hashPassword(password) });
    if (result.outcome !== "accepted" || !result.email) return { ok: false, error: ACCEPT_ERROR[result.outcome] ?? ACCEPT_ERROR.invalid, signedIn: false };
    try {
      await auth.api.signInEmail({ body: { email: result.email, password, rememberMe: true }, headers: await headers() });
      return { ok: true, error: "", signedIn: true };
    } catch {
      // The account exists; signing in on the next screen works.
      return { ok: true, error: "", signedIn: false };
    }
  } catch {
    return { ok: false, error: "Your account couldn’t be created. Try again.", signedIn: false };
  }
}

/**
 * Completes an Incomplete enquiry: the owner adds the missing name and email (and the student's name when someone else
 * enquired for them). Only the case's current owner can do this (decision F18).
 */
export async function completeEnquiryDetails(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Case not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const email = text(formData, "email", 200).toLowerCase();
  if (email && !normaliseEmail(email)) return { ok: false, error: "That email address doesn’t look right." };
  const messages: Record<string, string> = {
    not_found: "Case not found.",
    not_owner: "Only the case's owner can mark it complete. Claim it first, or ask its owner.",
    already: "This enquiry is already complete.",
    conflict: STALE,
    name: "Add the name of the person who got in touch (at least 2 characters).",
    email: "Add a valid email address.",
    student: "Add the student's name.",
  };
  return run(async (actor) => {
    const result = await completeDetailsRecord({
      leadId,
      actor,
      name: text(formData, "name", 120),
      email,
      studentName: text(formData, "studentName", 120),
      expectedVersion: version,
    });
    if (result.outcome !== "completed") throw new CrmWriteError(messages[result.outcome] ?? GENERIC);
    return { version: result.version ?? undefined, notice: "Details complete. The Incomplete label is removed." };
  });
}

/** Sets the case's intake (a month and year, chosen after talking to them) or clears it (decisions Q22, D39). */
export async function setCaseIntake(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Case not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const raw = text(formData, "intake", 10);
  const month = raw ? intakeMonthValue(raw) : null;
  if (raw && !month) return { ok: false, error: "Choose the intake month and year." };
  return run(async (actor) => {
    const result = await setIntakeRecord({ leadId, actor, month, expectedVersion: version });
    if (result.outcome === "conflict") throw new CrmWriteError(STALE);
    if (result.outcome === "forbidden") throw new CrmWriteError("Only this case's owner, or someone who may work on team cases, can change it.");
    if (result.outcome !== "saved" && result.outcome !== "unchanged") throw new CrmWriteError("Case not found.");
    return { version: result.version ?? undefined, notice: result.outcome === "unchanged" ? "Nothing changed." : month ? "Intake saved." : "Intake cleared." };
  });
}

/* Enquiries entered by staff (calls, walk-ins) ----------------------------------------------------------- */

export type ManualEnquiryResult = {
  ok: boolean;
  error: string;
  created?: { leadId: string; reference: string; outcome: string; student: string; claimed: boolean }[];
};

const MANUAL_STUDENT_LIMIT = 6;

/**
 * Creates one enquiry per student from a call or walk-in: the person who got in touch, and either themselves or the
 * students they are enquiring for (a parent can add several children). Each student gets a submission ID derived from
 * the form's entry ID, so pressing Save twice (or again after a network error) cannot create a second copy. Matching is
 * the websites' own: existing contacts and open cases are reused, and details that point at someone else are labelled
 * Likely Duplicate, never merged. An Indian mobile number is always needed; without the name or the email the enquiry is
 * saved as Incomplete and its owner completes it later (decision F18).
 */
export async function createManualEnquiry(formData: FormData): Promise<ManualEnquiryResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const entryId = uuid(formData, "entryId");
  const team = text(formData, "team", 10);
  const channel = text(formData, "channel", 20);
  if (!entryId) return { ok: false, error: STALE };
  if (team !== "dm" && team !== "sa") return { ok: false, error: "Choose the team." };
  if (!CHANNELS.some((item) => item.value === channel)) return { ok: false, error: "Choose how they got in touch." };
  const name = text(formData, "contactName", 120).replace(/\s+/g, " ");
  if (name.length === 1) return { ok: false, error: "Enter the full name, or leave it empty to save an Incomplete enquiry." };
  const phoneRaw = text(formData, "contactPhone", 40);
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (!phone) return { ok: false, error: PHONE_MESSAGE };
  const emailRaw = text(formData, "contactEmail", 200);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, error: "That email address doesn’t look right." };
  const forOthers = text(formData, "forWhom", 10) === "other";
  const relationship = text(formData, "relationship", 20);
  if (forOthers && !["parent", "guardian", "sibling", "other"].includes(relationship)) return { ok: false, error: "Choose how they are related to the student." };

  let rows: { name: string; program: string; intake: string }[];
  try {
    rows = (JSON.parse(String(formData.get("students") ?? "[]")) as { name?: unknown; program?: unknown; intake?: unknown }[]).map((row) => ({
      name: String(row.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
      program: String(row.program ?? "").trim(),
      intake: String(row.intake ?? "").trim().slice(0, 10),
    }));
  } catch {
    return { ok: false, error: GENERIC };
  }
  if (!forOthers) rows = rows.slice(0, 1).map((row) => ({ ...row, name: "" }));
  if (rows.length === 0 || rows.length > MANUAL_STUDENT_LIMIT) return { ok: false, error: "Add between one and six students." };
  if (forOthers && rows.some((row) => row.name.length < 2)) return { ok: false, error: "Enter each student’s name." };
  if (rows.some((row) => row.intake && !intakeMonthValue(row.intake))) return { ok: false, error: "Choose the intake month and year." };
  const programmes = new Map<string, Awaited<ReturnType<typeof programmeFor>>>();
  for (const row of rows) if (row.program && !programmes.has(row.program)) programmes.set(row.program, await programmeFor(team, row.program).catch(() => null));
  if (rows.some((row) => row.program && !programmes.get(row.program))) return { ok: false, error: "Choose a course or destination from the list." };
  const message = text(formData, "note", 2000);
  const assignToMe = text(formData, "assignToMe", 5) === "true";

  const created: NonNullable<ManualEnquiryResult["created"]> = [];
  try {
    for (const [index, row] of rows.entries()) {
      const programme = row.program ? programmes.get(row.program) ?? null : null;
      const result = await manualEnquiryRecord(profile.id, {
        site: team,
        submission_id: derivedUuid(`${entryId}:${index}`),
        intent: channel,
        channel,
        submitted_at: new Date().toISOString(),
        contact: { name: name || null, phone, email },
        student: forOthers ? { name: row.name, relationship } : null,
        program: programme ? { kind: programme.kind, slug: programme.slug, label: programme.label } : null,
        intake: row.intake ? intakeMonthValue(row.intake) : null,
        message: message || null,
      });
      if (result.outcome === "forbidden") return { ok: false, error: "You can’t add enquiries for this team." };
      let claimed = false;
      if (assignToMe && result.leadId && result.outcome !== "duplicate") {
        const claim = await claimLeadRecord(result.leadId, profile.id).catch(() => null);
        claimed = claim?.outcome === "claimed" || claim?.outcome === "already_yours";
      }
      created.push({ leadId: result.leadId ?? "", reference: result.reference ?? "", outcome: result.outcome, student: forOthers ? row.name : name || "Name not given", claimed });
    }
  } catch (error) {
    const field = /CRM_INTAKE: ([a-z_ .-]+)/i.exec(error instanceof Error ? error.message : "")?.[1];
    return { ok: false, error: field ? `Check the ${field.replace(/_/g, " ")}.` : GENERIC, created };
  }
  revalidateAfterReply("/admin", "layout");
  return { ok: true, error: "", created };
}

/** A UUID derived from text (stable: the same text always gives the same ID). */
function derivedUuid(value: string): string {
  const hex = createHash("sha256").update(`eduvert-manual:${value}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/* Workspace ----------------------------------------------------------------------------------------------- */

/**
 * Switches the person's workspace: Digital Marketing, Study Abroad, or both together ("all", for someone in both teams,
 * decision Q01). Navigation only: the database refuses a workspace the person may not use, and every screen still checks
 * access per case.
 */
export async function switchWorkspace(team: string): Promise<{ ok: boolean; error: string }> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  if (team !== "all" && !/^[a-z][a-z0-9_]{1,15}$/.test(team)) return { ok: false, error: "Choose a workspace." };
  try {
    const outcome = await setWorkspaceRecord(profile.id, team);
    if (outcome !== "saved") return { ok: false, error: "You don’t have access to that workspace." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "" };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/* Website enquiries held for correction ------------------------------------------------------------------ */

/**
 * Files a held website enquiry with corrected details, under its original submission ID (the original is kept, and its
 * notice and consent record go with it, decision F08). Only the team's Managers and the Founders may (checked in the
 * database). Matching is the websites' own. A course or destination must be in the catalogue (a Founder adds it first).
 */
export async function fileHeldEnquiry(formData: FormData): Promise<ManualEnquiryResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const heldId = uuid(formData, "heldId");
  if (!heldId) return { ok: false, error: GENERIC };
  const name = text(formData, "name", 120).replace(/\s+/g, " ");
  if (name.length === 1) return { ok: false, error: "Enter the full name, or leave it empty to file it as Incomplete." };
  const phoneRaw = text(formData, "phone", 40);
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (!phone) return { ok: false, error: PHONE_MESSAGE };
  const emailRaw = text(formData, "email", 200);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, error: "That email address doesn’t look right." };
  const team = text(formData, "team", 10);
  const program = text(formData, "program", 80);
  const programme = program ? await programmeFor(team, program).catch(() => null) : null;
  if (program && !programme) return { ok: false, error: "That course or destination is not in the list. A Founder must add it first." };
  const intakeRaw = text(formData, "intake", 10);
  const intake = intakeRaw ? intakeMonthValue(intakeRaw) : null;
  if (intakeRaw && !intake) return { ok: false, error: "Choose the intake month and year." };
  let original: Record<string, unknown> = {};
  try {
    original = JSON.parse(String(formData.get("original") ?? "{}")) as Record<string, unknown>;
  } catch {
    original = {};
  }
  const attribution = original.attribution && typeof original.attribution === "object" ? original.attribution : {};
  const student = original.student && typeof original.student === "object" ? original.student : null;
  try {
    const result = await fileHeldRecord(profile.id, heldId, {
      form_id: String(original.formId ?? "website-form").slice(0, 60),
      form_version: typeof original.formVersion === "string" ? original.formVersion.slice(0, 40) : null,
      intent: typeof original.intent === "string" && /^[a-z][a-z_]{1,39}$/.test(original.intent) ? original.intent : "enquiry",
      submitted_at: typeof original.submittedAt === "string" && !Number.isNaN(Date.parse(original.submittedAt)) ? original.submittedAt : new Date().toISOString(),
      contact: { name: name || null, phone, email },
      student,
      program: programme ? { kind: programme.kind, slug: programme.slug, label: programme.label } : null,
      intake,
      message: typeof original.message === "string" ? original.message.slice(0, 2000) : null,
      preferred_time: typeof original.preferredTime === "string" ? original.preferredTime.slice(0, 40) : null,
      attribution,
    });
    if (result.outcome === "not_found") return { ok: false, error: "You can’t correct this enquiry." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", created: result.leadId ? [{ leadId: result.leadId, reference: result.reference ?? "", outcome: result.outcome, student: name || "Name not given", claimed: false }] : [] };
  } catch (error) {
    const field = /CRM_INTAKE: ([a-z_ .-]+)/i.exec(error instanceof Error ? error.message : "")?.[1];
    return { ok: false, error: field ? `Check the ${field.replace(/_/g, " ")}.` : GENERIC };
  }
}

export async function discardHeldEnquiry(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const heldId = uuid(formData, "heldId");
  if (!heldId) return { ok: false, error: GENERIC };
  try {
    const outcome = await discardHeldRecord(profile.id, heldId, text(formData, "reason", 500));
    if (outcome === "reason") return { ok: false, error: "Say why it is being discarded (for example: spam, test, duplicate)." };
    if (outcome === "not_found") return { ok: false, error: "You can’t change this enquiry." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "already" ? "Already handled." : "Discarded. The original is kept." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/* Fees and payments ------------------------------------------------------------------------------------- */

const NOT_YOURS = "You can’t change this case. Claim it first, or ask its owner or a Manager.";

function paiseOf(formData: FormData, key: string, allowZero = false): number | null {
  const raw = text(formData, key, 20);
  if (allowZero && /^0+(\.0{1,2})?$/.test(raw.trim())) return 0;
  const rupees = parseInrAmount(raw);
  return rupees == null ? null : Math.round(rupees * 100);
}

/**
 * The fee agreed with the family for this case: ₹0 (a free place) or more, with no fixed cap (decision Q27). Carries the
 * revision the person saw: two people cannot overwrite each other.
 */
export async function setCaseFee(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const revision = Number(text(formData, "revision", 10) || "0");
  const agreed = paiseOf(formData, "agreed", true);
  if (!leadId || !Number.isInteger(revision)) return { ok: false, error: GENERIC };
  if (agreed == null) return { ok: false, error: "Enter the agreed fee in rupees (0 for a free place)." };
  try {
    const outcome = await setCaseFeeRecord(profile.id, leadId, agreed, revision);
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "conflict") return { ok: false, error: "Someone changed the agreed fee while you were editing. Refresh to see it." };
    if (outcome === "amount") return { ok: false, error: "Enter the agreed fee in rupees (0 for a free place)." };
    if (outcome === "unchanged") return { ok: true, error: "", notice: "Nothing changed." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Agreed fee saved." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

const PAYMENT_ERROR: Record<string, string> = {
  not_found: NOT_YOURS,
  kind: "Choose Token Deposit or Complete Payment.",
  kind_taken: "This case already has that payment. Correct the one that is there instead of adding another.",
  date: "The payment date can’t be in the future.",
  amount: "Enter the amount received in rupees.",
  reference: "That UTR or reference is already recorded on another payment. Check it, or leave it empty.",
  reference_invalid: "Use 2 to 80 letters, numbers and - _ . : / for the UTR or reference.",
  voided: "A voided payment can’t be corrected. Record a new one instead.",
  conflict: "Someone changed this payment while you were editing. Refresh to see it.",
  forbidden: "Only a Manager or Founder can void a payment.",
  reason: "Say why it is being voided (for example: entered twice, wrong amount).",
};

function paymentFields(formData: FormData): { kind: string; amount: number | null; paidOn: string; reference: string | null } {
  const referenceRaw = text(formData, "reference", 80);
  return {
    kind: text(formData, "kind", 20),
    amount: paiseOf(formData, "amount"),
    paidOn: text(formData, "paidOn", 10),
    reference: referenceRaw ? paymentReference(referenceRaw) : "",
  };
}

/**
 * A Token Deposit or the Complete Payment received (one of each per case, decision D55). The payment ID comes from the
 * screen, so pressing Save twice or retrying records it once (F11). A UTR, when given, must not be on another payment (D56).
 */
export async function recordCasePayment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const paymentId = uuid(formData, "paymentId");
  if (!leadId || !paymentId) return { ok: false, error: GENERIC };
  const fields = paymentFields(formData);
  if (fields.amount == null) return { ok: false, error: PAYMENT_ERROR.amount };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.paidOn)) return { ok: false, error: "Choose the date it was paid." };
  if (fields.reference == null) return { ok: false, error: PAYMENT_ERROR.reference_invalid };
  try {
    const outcome = await recordCasePaymentRecord({ actorId: profile.id, paymentId, leadId, kind: fields.kind, amountPaise: fields.amount, paidOn: fields.paidOn, reference: fields.reference });
    if (outcome !== "saved" && outcome !== "duplicate") return { ok: false, error: PAYMENT_ERROR[outcome] ?? GENERIC };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "duplicate" ? "Already recorded." : "Payment recorded." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** Corrects a payment's kind, amount, date or UTR. The previous and new values, who and when, are kept (decision F11). */
export async function correctCasePayment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const paymentId = uuid(formData, "paymentId");
  if (!paymentId) return { ok: false, error: GENERIC };
  const fields = paymentFields(formData);
  if (fields.amount == null) return { ok: false, error: PAYMENT_ERROR.amount };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fields.paidOn)) return { ok: false, error: "Choose the date it was paid." };
  if (fields.reference == null) return { ok: false, error: PAYMENT_ERROR.reference_invalid };
  const version = text(formData, "version", 64);
  try {
    const outcome = await correctCasePaymentRecord({
      actorId: profile.id, paymentId, kind: fields.kind, amountPaise: fields.amount, paidOn: fields.paidOn, reference: fields.reference,
      expectedVersion: TIMESTAMP.test(version) ? version : null,
    });
    if (outcome === "unchanged") return { ok: true, error: "", notice: "Nothing changed." };
    if (outcome !== "saved") return { ok: false, error: PAYMENT_ERROR[outcome] ?? GENERIC };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Payment corrected. The earlier values are kept in its history." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A mistaken payment is voided with a reason, never deleted. Managers and Founders only (decision Q28). */
export async function voidCasePayment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const paymentId = uuid(formData, "paymentId");
  if (!paymentId) return { ok: false, error: GENERIC };
  try {
    const outcome = await voidCasePaymentRecord(profile.id, paymentId, text(formData, "reason", 300));
    if (outcome !== "voided" && outcome !== "already") return { ok: false, error: PAYMENT_ERROR[outcome] ?? GENERIC };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "already" ? "Already voided." : "Payment voided. It stays in the ledger, struck through." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A refund or discount, recorded as its own adjustment, never as a payment (decision Q28). */
export async function recordAdjustment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const adjustmentId = uuid(formData, "adjustmentId");
  if (!leadId || !adjustmentId) return { ok: false, error: GENERIC };
  const kind = text(formData, "kind", 20);
  const amount = paiseOf(formData, "amount");
  const onDate = text(formData, "onDate", 10);
  const note = text(formData, "note", 300);
  if (kind !== "refund" && kind !== "discount") return { ok: false, error: "Choose refund or discount." };
  if (amount == null) return { ok: false, error: "Enter the amount in rupees." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(onDate)) return { ok: false, error: "Choose the date." };
  if (note.length < 3) return { ok: false, error: "Say what it is for (a few words)." };
  try {
    const outcome = await recordAdjustmentRecord({ actorId: profile.id, adjustmentId, leadId, kind, amountPaise: amount, onDate, note });
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "date") return { ok: false, error: "The date can’t be in the future." };
    if (outcome !== "saved" && outcome !== "duplicate") return { ok: false, error: GENERIC };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "duplicate" ? "Already recorded." : kind === "refund" ? "Refund recorded." : "Discount recorded." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function voidAdjustment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const adjustmentId = uuid(formData, "adjustmentId");
  if (!adjustmentId) return { ok: false, error: GENERIC };
  try {
    const outcome = await voidAdjustmentRecord(profile.id, adjustmentId, text(formData, "reason", 300));
    if (outcome !== "voided" && outcome !== "already") return { ok: false, error: PAYMENT_ERROR[outcome] ?? GENERIC };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "already" ? "Already voided." : "Voided. It stays in the ledger, struck through." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}
