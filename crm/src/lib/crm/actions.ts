"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ADMIN_RESET_MARKER, authEnv, crmAuth } from "@/lib/auth/server";
import { hashPassword } from "better-auth/crypto";
import { passwordProblem } from "@/lib/auth/password";
import { invitationMail, sendMail } from "@/lib/email/mail";
import { WORKSPACE_NAME } from "@/lib/crm/workspaces";
import { currentProfile } from "@/lib/crm/auth";
import { qualityLabel, statusLabel } from "@/lib/crm/labels";
import { canRecordCrmOutcome } from "@/lib/crm/permissions";
import { UNDO_NOTE, actorOf, followUpRequired, type Actor } from "@/lib/crm/rules";
import { PERMISSIONS, isPermissionKey, isRole, normaliseLookupPhone, reasonOk, type Role } from "@/lib/crm/access";
import { formatIst, istDateBound, istLocalToUtc } from "@/lib/crm/time";
import { CrmConflictError, CrmWriteError } from "@/lib/db/client";
import {
  addNoteRecord,
  changeStatusRecord,
  clearQualificationRecord,
  completeFollowUpRecord,
  logContactRecord,
  qualifyLeadRecord,
  recordChannel,
  reopenFollowUpRecord,
  rescheduleFollowUpRecord,
  scheduleFollowUpRecord,
  setQualityRecord,
  stagePhaseRecord,
  resolveConflictRecord,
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
  passwordResetTarget,
  recordInviteSent,
  revokeSessionsRecord,
  revokeInvitation as revokeInvitationRecord,
  setCapacity,
  setMemberActive,
  setMemberName,
  setMemberTeams,
  setMemberRole,
  setRolePermission,
  setUserPermission,
} from "@/lib/db/admin";
import { CHANNELS, programmeFor } from "@/lib/crm/programmes";
import { manualEnquiryRecord, normaliseEmail, normalisePhone } from "@/lib/db/intake";
import { setWorkspaceRecord } from "@/lib/db/onboarding";
import { discardHeldRecord, fileHeldRecord } from "@/lib/db/held";
import {
  cancelLiveClassRecord,
  placeInBatchRecord,
  recordCasePaymentRecord,
  saveBatchRecord,
  saveLiveClassRecord,
  setCaseFeeRecord,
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
  dealValue?: number | null;
  quality?: string;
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
const QUALITIES = new Set(["unrated", "hot", "warm", "cold"]);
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
  if (field === "quality") return qualityLabel(value);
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
  capacity: "You already have the most open leads allowed. Close or hand back one before claiming another.",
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
  forbidden: "You can't reassign leads.",
  not_found: "Lead not found.",
  scope: "Only a Founder can move a Founder's lead or give a lead to a Founder.",
  target: "Choose an active teammate.",
  target_team: "Choose someone who works in this lead's team.",
  unchanged: "Nothing changed: that person already owns this lead.",
  conflict: STALE,
  reason: "Choose a reason. For Other, write a short explanation.",
  capacity: "That associate already has the most open leads allowed.",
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
    return { ok: true, error: "", notice: userId ? "Owner changed." : "Lead released to unclaimed enquiries.", ...(result.version ? { version: result.version } : {}) };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** An owner asks a Founder or manager to move or release their lead. Associates cannot move leads themselves. */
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
    if (result.outcome === "duplicate") return { ok: false, error: "There's already a pending request for this lead." };
    if (result.outcome === "reason") return { ok: false, error: ASSIGN_ERROR.reason };
    if (result.outcome !== "requested") return { ok: false, error: "Only the lead's owner can ask for this." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Request sent. A Founder or manager will decide." };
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
  /** pool: an unclaimed enquiry (fields below); yours: your own lead; visible: a lead you can open; none: no unclaimed enquiry. */
  outcome?: "pool" | "yours" | "visible" | "none";
  leadId?: string;
  reference?: string;
  /** Programme or destination and intake, when the enquiry named them. */
  programme?: string | null;
  source?: string | null;
  receivedAt?: string | null;
};

/** Incoming call: find an unclaimed enquiry by its complete number. Rate-limited; nothing identifying is returned before a claim. */
export async function lookupIncomingCall(formData: FormData): Promise<LookupResponse> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const phone = normaliseLookupPhone(text(formData, "phone", 40));
  if (!phone) return { ok: false, error: "Enter the caller's full number. Numbers outside India start with +." };
  try {
    const result = await phoneLookup(profile.id, phone);
    if (result.outcome === "rate_limited") return { ok: false, error: "Too many lookups. Wait a few minutes and try again." };
    if (result.outcome === "forbidden") return { ok: false, error: "You can't look up callers." };
    if (result.outcome === "invalid") return { ok: false, error: "Enter the caller's full number. Numbers outside India start with +." };
    if (result.outcome === "pool") {
      return {
        ok: true,
        error: "",
        outcome: "pool",
        leadId: result.leadId ?? undefined,
        reference: result.reference ?? undefined,
        programme: result.programme,
        source: result.utmSource ?? result.source,
        receivedAt: result.completedAt ?? result.createdAt,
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
  if (!leadId || !STATUSES.has(status)) return { ok: false, error: "Choose a status." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const dealRaw = text(formData, "dealValue", 20);
  const dealValue = dealRaw ? Number(dealRaw) : null;
  if (dealValue !== null && (!Number.isFinite(dealValue) || dealValue < 0)) {
    return { ok: false, error: "Enter a deal value of zero or more." };
  }
  const closedDate = text(formData, "closedOn", 10);
  return run(async (actor) => {
    const result = await changeStatusRecord({
      leadId,
      actor,
      status,
      note: text(formData, "note"),
      dealValue: status === "won" ? dealValue : null,
      closedAt: closedDate ? istDateBound(closedDate) : null,
      lostReason: status === "lost" ? text(formData, "lostReason", 500) : "",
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
 * (status, lostReason, closedAt, dealValue), so a reopen can restore its reason and close date.
 * A lead with a recorded payment is never moved back by an undo.
 */
export async function undoStatusChange(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const status = text(formData, "status", 40);
  if (!leadId || !STATUSES.has(status)) return { ok: false, error: "Nothing to undo." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  const dealRaw = text(formData, "dealValue", 20);
  const dealValue = dealRaw ? Number(dealRaw) : null;
  if (dealValue !== null && (!Number.isFinite(dealValue) || dealValue < 0)) return { ok: false, error: "Nothing to undo." };
  return run(async (actor) => {
    const result = await changeStatusRecord({
      leadId,
      actor,
      status,
      note: UNDO_NOTE,
      dealValue,
      restoreDealValue: true,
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
  noop: "This lead is already qualified.",
  restore: "Qualification restored.",
  saved: "Lead qualified.",
};

export async function qualifyLead(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile || !canRecordCrmOutcome(profile)) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Lead not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  try {
    const result = await qualifyLeadRecord({ leadId, actor: actorOf(profile), note: text(formData, "note"), expectedVersion: version });
    if (result.outcome === "missing") return { ok: false, error: "Lead not found." };
    if (result.outcome === "incomplete") return { ok: false, error: "This enquiry is not complete yet." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: QUALIFY_NOTICE[result.outcome] ?? "Lead qualified.", ...(result.version ? { version: result.version } : {}) };
  } catch (error) {
    return failure(error);
  }
}

export async function clearQualification(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile || !canRecordCrmOutcome(profile)) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  if (!leadId) return { ok: false, error: "Lead not found." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  try {
    const result = await clearQualificationRecord({ leadId, actor: actorOf(profile), note: text(formData, "note"), expectedVersion: version });
    revalidateAfterReply("/admin", "layout");
    if (result.outcome === "missing") return { ok: false, error: "This lead is not currently qualified." };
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


export async function setLeadQuality(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const quality = text(formData, "quality", 20);
  if (!leadId || !QUALITIES.has(quality)) return { ok: false, error: "Choose a lead quality." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await setQualityRecord({ leadId, quality, actor, expectedVersion: version });
    return { version: result.version, previous: { quality: result.previous } };
  });
}

/** Undo of a quality change: the previous quality, with the version the change returned. */
export async function undoQuality(formData: FormData): Promise<ActionResult> {
  const leadId = uuid(formData, "leadId");
  const quality = text(formData, "quality", 20);
  if (!leadId || !QUALITIES.has(quality)) return { ok: false, error: "Nothing to undo." };
  const version = versionOf(formData);
  if (!version) return { ok: false, error: STALE };
  return run(async (actor) => {
    const result = await setQualityRecord({ leadId, quality, actor, expectedVersion: version });
    return { version: result.version, notice: "Change undone." };
  });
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
  if (status && !STATUSES.has(status)) return { ok: false, error: "Choose a status." };
  const version = status ? versionOf(formData) : null;
  if (status && !version) return { ok: false, error: STALE };
  const dealRaw = text(formData, "dealValue", 20);
  const dealValue = dealRaw ? Number(dealRaw) : null;
  if (dealValue !== null && (!Number.isFinite(dealValue) || dealValue < 0)) return { ok: false, error: "Enter a deal value of zero or more." };
  const closedDate = text(formData, "closedOn", 10);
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
      lostReason: status === "lost" ? text(formData, "lostReason", 500) : "",
      dealValue: status === "won" ? dealValue : null,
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
    // The lead's owner gets the follow-up (the actor, if nobody owns it yet). Only someone holding team.edit may choose someone else.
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
 * Moves a follow-up. The result carries the time and note it had; Undo calls this again with that time,
 * `exactNote=1` and the version this call returned.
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

/* Team & Permissions (Founders: admin.team, checked again by every database function) ---------------------- */

const ADMIN_ERROR: Record<string, string> = {
  forbidden: "Only a Founder can manage the team.",
  self: "You can't change your own role, access or permissions. Ask the other Founder.",
  not_found: "That person no longer exists.",
  last_founder: "At least one active Founder must remain.",
  locked: "That permission is fixed for this role and can't be changed.",
  unknown: "Unknown permission.",
  invalid: "Check the details and try again.",
  email_in_use: "Someone in the CRM already uses that email. Reactivate them instead of inviting again.",
  teams: "Choose at least one team.",
  owns_leads: "They still own open leads in a team they would leave. Reassign those leads first.",
};

/** Team ids chosen in a form (checkboxes named "teams"); the database checks they exist. */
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

const EMAIL_FAILED = "The invitation email couldn’t be sent, so nothing was created. Check that email sending is set up, then try again.";

/** Emails a one-time invitation link. Only the link's hash is stored, and nobody but the invited person sees the link. */
async function sendInvitation(actor: { id: string; name: string }, input: { email: string; name: string; role: Role; teams: string[] }): Promise<InviteResult> {
  const env = authEnv();
  if (!env) return { ok: false, error: GENERIC };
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
  if (!sent.ok) {
    // An invitation nobody received is withdrawn at once, so it can't linger as "pending".
    await revokeInvitationRecord(actor.id, result.invitationId).catch(() => undefined);
    return { ok: false, error: EMAIL_FAILED };
  }
  await recordInviteSent(actor.id, result.invitationId).catch(() => undefined);
  revalidateAfterReply("/admin/settings/team");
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

/** Sends a fresh link: the old one stops working, and a new one is emailed with the same role and teams. */
export async function resendInvitation(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const id = uuid(formData, "invitationId");
  if (!id) return { ok: false, error: "That invitation is no longer open." };
  try {
    const invitation = await invitationForResend(profile.id, id);
    if (!invitation) return { ok: false, error: "That invitation is no longer open." };
    const outcome = await revokeInvitationRecord(profile.id, id);
    if (outcome !== "revoked") return { ok: false, error: outcome === "forbidden" ? ADMIN_ERROR.forbidden : "That invitation is no longer open." };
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
      headers: new Headers({ "x-eduvert-admin-reset": ADMIN_RESET_MARKER }),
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

/** Role, display name or active state for one person. Deactivation signs the person out immediately. */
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
    if (field === "teams") return adminResult(await setMemberTeams(profile.id, userId, teamIds(formData)), "Teams changed. It applies from their next action.");
    if (field === "active") {
      const active = text(formData, "active", 5) === "true";
      // Deactivation deletes the person's sessions in the same transaction (trigger in 0011), so they are signed out at once;
      // every request also reloads the profile and refuses an inactive one.
      const outcome = await setMemberActive(profile.id, userId, active);
      return adminResult(outcome, active ? "Access restored." : "Deactivated and signed out. Their history stays.");
    }
    return { ok: false, error: GENERIC };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A role default (scope=role) or one person's override (scope=user; value "role" removes the override). */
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

export async function setAssociateCapacity(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const capacity = Number(text(formData, "capacity", 4));
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) return { ok: false, error: "Enter a whole number from 1 to 500." };
  try {
    return adminResult(await setCapacity(profile.id, capacity), `Associates can now hold up to ${capacity} open leads.`);
  } catch {
    return { ok: false, error: GENERIC };
  }
}

const ACCEPT_ERROR: Record<string, string> = {
  invalid: "This invitation link isn't valid. Ask a Founder for a new one.",
  expired: "This invitation has expired. Ask a Founder for a new one.",
  revoked: "This invitation was withdrawn. Ask a Founder for a new one.",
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

/** EduVert: record what a counsellor found about a contact conflict. Nothing is merged. */
export async function resolveContactConflict(formData: FormData): Promise<ActionResult> {
  const conflictId = uuid(formData, "conflictId");
  const decision = text(formData, "decision", 20);
  if (!conflictId || (decision !== "same_person" && decision !== "different_people")) return { ok: false, error: "Choose what you found." };
  return run(async (actor) => {
    const outcome = await resolveConflictRecord({ conflictId, actor, decision, note: text(formData, "note", 500) });
    if (outcome === "not_found") throw new CrmWriteError("Lead not found.");
    if (outcome === "invalid") throw new CrmWriteError("Choose what you found.");
    return { notice: outcome === "already" ? "Someone already reviewed this." : "Review recorded. Nothing was merged." };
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
 * the websites' own: existing contacts and open cases are reused, and details that point at someone else are flagged
 * Needs review, never merged.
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
  if (name.length < 2) return { ok: false, error: "Enter the name of the person who got in touch." };
  // A mobile, a valid email, or both.
  const phoneRaw = text(formData, "contactPhone", 40);
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (phoneRaw && !phone) return { ok: false, error: "Enter a 10-digit Indian mobile number, or an international number starting with + and the country code." };
  const emailRaw = text(formData, "contactEmail", 200);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, error: "That email address doesn’t look right." };
  if (!phone && !email) return { ok: false, error: "Enter a mobile number or an email address." };
  const forOthers = text(formData, "forWhom", 10) === "other";
  const relationship = text(formData, "relationship", 20);
  if (forOthers && !["parent", "guardian", "sibling", "other"].includes(relationship)) return { ok: false, error: "Choose how they are related to the student." };

  let rows: { name: string; program: string; intake: string }[];
  try {
    rows = (JSON.parse(String(formData.get("students") ?? "[]")) as { name?: unknown; program?: unknown; intake?: unknown }[]).map((row) => ({
      name: String(row.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120),
      program: String(row.program ?? "").trim(),
      intake: String(row.intake ?? "").trim().slice(0, 40),
    }));
  } catch {
    return { ok: false, error: GENERIC };
  }
  if (!forOthers) rows = rows.slice(0, 1).map((row) => ({ ...row, name: "" }));
  if (rows.length === 0 || rows.length > MANUAL_STUDENT_LIMIT) return { ok: false, error: "Add between one and six students." };
  if (forOthers && rows.some((row) => row.name.length < 2)) return { ok: false, error: "Enter each student’s name." };
  if (rows.some((row) => row.program && !programmeFor(team, row.program))) return { ok: false, error: "Choose a course or destination from the list." };
  const message = text(formData, "note", 2000);
  const assignToMe = text(formData, "assignToMe", 5) === "true";

  const created: NonNullable<ManualEnquiryResult["created"]> = [];
  try {
    for (const [index, row] of rows.entries()) {
      const programme = row.program ? programmeFor(team, row.program) : null;
      const result = await manualEnquiryRecord(profile.id, {
        site: team,
        submission_id: derivedUuid(`${entryId}:${index}`),
        intent: channel,
        channel,
        submitted_at: new Date().toISOString(),
        contact: { name, phone, email },
        student: forOthers ? { name: row.name, relationship } : null,
        program: programme ? { kind: programme.kind, slug: programme.slug, label: programme.label } : null,
        intake: row.intake || null,
        message: message || null,
      });
      if (result.outcome === "forbidden") return { ok: false, error: "You can’t add enquiries for this team." };
      let claimed = false;
      if (assignToMe && result.leadId && result.outcome !== "duplicate") {
        const claim = await claimLeadRecord(result.leadId, profile.id).catch(() => null);
        claimed = claim?.outcome === "claimed" || claim?.outcome === "already_yours";
      }
      created.push({ leadId: result.leadId ?? "", reference: result.reference ?? "", outcome: result.outcome, student: forOthers ? row.name : name, claimed });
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
 * Switches the person's workspace (Digital Marketing or Study Abroad). Navigation only: the database refuses a team the
 * person is not in, and every screen still checks access per case.
 */
export async function switchWorkspace(team: string): Promise<{ ok: boolean; error: string }> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  if (!/^[a-z][a-z0-9_]{1,15}$/.test(team)) return { ok: false, error: "Choose a workspace." };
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
 * Files a held website enquiry with corrected details, under its original submission ID (the original is kept). Only the
 * workspace team's manager or a Founder may (checked in the database). Matching is the websites' own.
 */
export async function fileHeldEnquiry(formData: FormData): Promise<ManualEnquiryResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const heldId = uuid(formData, "heldId");
  if (!heldId) return { ok: false, error: GENERIC };
  const name = text(formData, "name", 120).replace(/\s+/g, " ");
  if (name.length < 2) return { ok: false, error: "Enter the name." };
  const phoneRaw = text(formData, "phone", 40);
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (phoneRaw && !phone) return { ok: false, error: "Enter a 10-digit Indian mobile number, or an international number starting with + and the country code." };
  const emailRaw = text(formData, "email", 200);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, error: "That email address doesn’t look right." };
  if (!phone && !email) return { ok: false, error: "Enter a mobile number or an email address." };
  const team = text(formData, "team", 10);
  const program = text(formData, "program", 80);
  const programme = program ? programmeFor(team, program) : null;
  if (program && !programme) return { ok: false, error: "Choose a course or destination from the list." };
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
      contact: { name, phone, email },
      student,
      program: programme ? { kind: programme.kind, slug: programme.slug, label: programme.label } : null,
      intake: text(formData, "intake", 40) || null,
      message: typeof original.message === "string" ? original.message.slice(0, 2000) : null,
      preferred_time: typeof original.preferredTime === "string" ? original.preferredTime.slice(0, 40) : null,
      attribution,
    });
    if (result.outcome === "not_found") return { ok: false, error: "You can’t correct this enquiry." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", created: result.leadId ? [{ leadId: result.leadId, reference: result.reference ?? "", outcome: result.outcome, student: name, claimed: false }] : [] };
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

const NOT_YOURS = "You can’t change this case. Claim it first, or ask its owner or a manager.";

function paiseOf(formData: FormData, key: string): number | null {
  const rupees = parseInrAmount(text(formData, key, 20));
  return rupees == null ? null : Math.round(rupees * 100);
}

/** The fee agreed with the family. Carries the revision the person saw: two people cannot overwrite each other. */
export async function setCaseFee(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const revision = Number(text(formData, "revision", 10) || "0");
  const agreed = paiseOf(formData, "agreed");
  if (!leadId || !Number.isInteger(revision)) return { ok: false, error: GENERIC };
  if (agreed == null || agreed > 100_000_000) return { ok: false, error: "Enter the agreed fee in rupees, up to ₹10,00,000." };
  try {
    const outcome = await setCaseFeeRecord(profile.id, leadId, agreed, revision);
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "conflict") return { ok: false, error: "Someone changed the agreed fee while you were editing. Refresh to see it." };
    if (outcome === "amount") return { ok: false, error: "Enter the agreed fee in rupees, up to ₹10,00,000." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Agreed fee saved." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A deposit or instalment received. The payment ID comes from the screen, so pressing Save twice records it once. */
export async function recordCasePayment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const leadId = uuid(formData, "leadId");
  const paymentId = uuid(formData, "paymentId");
  if (!leadId || !paymentId) return { ok: false, error: GENERIC };
  const kind = text(formData, "kind", 20);
  const amount = paiseOf(formData, "amount");
  if (amount == null || amount > 100_000_000) return { ok: false, error: "Enter the amount received in rupees." };
  const paidOn = text(formData, "paidOn", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) return { ok: false, error: "Choose the date it was paid." };
  const referenceRaw = text(formData, "reference", 80);
  const reference = referenceRaw ? paymentReference(referenceRaw) : "";
  if (reference == null) return { ok: false, error: "Use letters, numbers and - _ . : / for the reference (UTR, receipt or invoice)." };
  try {
    const outcome = await recordCasePaymentRecord({ actorId: profile.id, paymentId, leadId, kind, amountPaise: amount, paidOn, reference });
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "kind") return { ok: false, error: "Choose deposit or instalment." };
    if (outcome === "date") return { ok: false, error: "The payment date can’t be in the future." };
    if (outcome === "amount") return { ok: false, error: "Enter the amount received in rupees." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "duplicate" ? "Already recorded." : "Payment recorded." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/** A mistaken payment is voided with a reason, never deleted or edited. */
export async function voidCasePayment(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const paymentId = uuid(formData, "paymentId");
  if (!paymentId) return { ok: false, error: GENERIC };
  try {
    const outcome = await voidCasePaymentRecord(profile.id, paymentId, text(formData, "reason", 300));
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "reason") return { ok: false, error: "Say why it is being voided (for example: entered twice, wrong amount)." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "already" ? "Already voided." : "Payment voided. It stays in the ledger, struck through." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

/* Batches and live classes -------------------------------------------------------------------------------- */

const BATCH_ACTIONS = new Set(["seat", "waitlist", "promote", "remove"]);

export async function placeInBatch(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const batchId = uuid(formData, "batchId");
  const leadId = uuid(formData, "leadId");
  const action = text(formData, "action", 20);
  if (!batchId || !leadId || !BATCH_ACTIONS.has(action)) return { ok: false, error: GENERIC };
  try {
    const outcome = await placeInBatchRecord(profile.id, batchId, leadId, action);
    if (outcome === "not_found") return { ok: false, error: NOT_YOURS };
    if (outcome === "full") return { ok: false, error: "That batch is full. Add them to the waitlist instead." };
    revalidateAfterReply("/admin", "layout");
    const done = { seat: "Seat taken.", promote: "Moved from the waitlist into a seat.", waitlist: "Added to the waitlist.", remove: "Removed from the batch." }[action];
    return { ok: true, error: "", notice: outcome === "already" ? "Nothing to change." : done };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function saveBatch(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const team = text(formData, "team", 10);
  const program = text(formData, "program", 80);
  if (!programmeFor(team, program)) return { ok: false, error: "Choose the course." };
  const name = text(formData, "name", 80).replace(/\s+/g, " ");
  if (name.length < 2) return { ok: false, error: "Name the batch (for example: Weekend, Jan 2027)." };
  const startsOn = text(formData, "startsOn", 10);
  if (!DATE.test(startsOn)) return { ok: false, error: "Choose the start date." };
  const endsOn = text(formData, "endsOn", 10) || null;
  const closesOn = text(formData, "closesOn", 10) || null;
  if ((endsOn && !DATE.test(endsOn)) || (closesOn && !DATE.test(closesOn))) return { ok: false, error: "Check the dates." };
  if (endsOn && endsOn < startsOn) return { ok: false, error: "The batch can’t end before it starts." };
  const mode = text(formData, "mode", 20) || null;
  if (mode && !["classroom", "online", "hybrid"].includes(mode)) return { ok: false, error: "Choose classroom, online or hybrid." };
  const capacity = Number(text(formData, "capacity", 5));
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 500) return { ok: false, error: "Seats must be a whole number from 1 to 500." };
  const batchId = uuid(formData, "batchId");
  const revision = Number(text(formData, "revision", 10) || "0");
  try {
    const result = await saveBatchRecord({
      actorId: profile.id, batchId, team, program, name, startsOn, endsOn, closesOn, mode, capacity,
      accepting: text(formData, "accepting", 5) !== "false", revision,
    });
    if (result.outcome === "forbidden" || result.outcome === "not_found") return { ok: false, error: "Only this team’s managers and Founders can change batches." };
    if (result.outcome === "conflict") return { ok: false, error: "Someone changed this batch while you were editing. Refresh to see it." };
    if (result.outcome === "capacity") return { ok: false, error: "More students are seated than that. Move some to the waitlist first." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: batchId ? "Batch saved." : "Batch added." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function saveLiveClass(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const team = text(formData, "team", 10);
  const startsAt = istLocalToUtc(text(formData, "startsAt", 20));
  if (!startsAt) return { ok: false, error: "Choose the date and time (IST)." };
  const mode = text(formData, "mode", 20);
  if (!["classroom", "online"].includes(mode)) return { ok: false, error: "Choose classroom or online." };
  const capacityRaw = text(formData, "capacity", 5);
  const capacity = capacityRaw ? Number(capacityRaw) : null;
  if (capacity !== null && (!Number.isInteger(capacity) || capacity < 1 || capacity > 500)) return { ok: false, error: "Seats must be blank (no limit) or 1 to 500." };
  try {
    const result = await saveLiveClassRecord(profile.id, team, startsAt, mode, capacity);
    if (result.outcome === "forbidden") return { ok: false, error: "Only this team’s managers and Founders can add live classes." };
    if (result.outcome === "past") return { ok: false, error: "Choose a time in the future." };
    if (result.outcome === "exists") return { ok: false, error: "There is already a session at that time." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: "Live class added. The website shows it within a few minutes." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}

export async function cancelLiveClass(formData: FormData): Promise<ActionResult> {
  const profile = await currentProfile();
  if (!profile) return { ok: false, error: "Sign in again." };
  const sessionId = uuid(formData, "sessionId");
  if (!sessionId) return { ok: false, error: GENERIC };
  try {
    const outcome = await cancelLiveClassRecord(profile.id, sessionId);
    if (outcome === "not_found") return { ok: false, error: "Only this team’s managers and Founders can cancel live classes." };
    revalidateAfterReply("/admin", "layout");
    return { ok: true, error: "", notice: outcome === "already" ? "Already cancelled." : "Cancelled. Booked students are not told automatically; call them." };
  } catch {
    return { ok: false, error: GENERIC };
  }
}
