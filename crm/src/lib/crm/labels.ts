export const STATUS_OPTIONS = [
  { value: "new", label: "New" },
  { value: "contacting", label: "Contacted" },
  { value: "interested", label: "In progress" },
  { value: "proposal_sent", label: "Deciding" },
  { value: "won", label: "Enrolled" },
  { value: "lost", label: "Not enrolled" },
] as const;

export const QUALITY_OPTIONS = [
  { value: "unrated", label: "Unrated" },
  { value: "hot", label: "Hot" },
  { value: "warm", label: "Warm" },
  { value: "cold", label: "Cold" },
] as const;

export const CONTACT_OPTIONS = [
  { value: "no_answer", label: "No answer" },
  { value: "spoke_to_prospect", label: "Spoke to them" },
  { value: "call_back_requested", label: "Call back requested" },
  { value: "contact_other", label: "Other" },
] as const;

const ACTIVITY_LABELS: Record<string, string> = {
  lead_submitted: "Enquiry received",
  re_enquired: "Enquired again",
  contact_conflict_flagged: "Flagged for review",
  contact_conflict_resolved: "Review recorded",
  stage_changed: "Stage changed",
  submission_received: "Submission received",
  status_changed: "Status changed",
  lead_claimed: "Claimed",
  lead_assigned: "Assigned",
  lead_reassigned: "Reassigned",
  lead_reopened: "Reopened",
  no_answer: "Called — no answer",
  spoke_to_prospect: "Called — spoke to them",
  call_back_requested: "Call back requested",
  contact_other: "Contact logged",
  whatsapp_opened: "WhatsApp opened",
  dialler_opened: "Phone dialler opened",
  note_added: "Note added",
  follow_up_scheduled: "Follow-up scheduled",
  follow_up_completed: "Follow-up completed",
  follow_up_rescheduled: "Follow-up rescheduled",
  deal_won: "Closed as enrolled",
  deal_lost: "Closed, not enrolled",
  quality_changed: "Quality changed",
  lead_qualified: "Qualified",
  qualification_cleared: "Qualification cleared",
  qualification_restored: "Qualification restored",
  payment_recorded: "Payment recorded",
  payment_voided: "Payment voided",
  fee_agreed: "Agreed fee set",
  batch_changed: "Batch changed",
  live_class_booked: "Live class booked",
};

export function labelOf(options: readonly { value: string; label: string }[], value: string | null | undefined): string {
  return options.find((option) => option.value === value)?.label ?? value ?? "—";
}

export function orNotProvided(value: string | null | undefined): string {
  const text = value?.trim();
  return text ? text : "Not provided";
}

export function statusLabel(value: string): string {
  return labelOf(STATUS_OPTIONS, value);
}

export function qualityLabel(value: string): string {
  return labelOf(QUALITY_OPTIONS, value);
}

/** Rupees without paise when the amount is whole (₹25,000), with two decimals otherwise (₹25,000.50). Formatting only. */
export function formatInr(value: number): string {
  const whole = Number.isInteger(value);
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(value);
}

export function activityLabel(value: string): string {
  return ACTIVITY_LABELS[value] ?? value;
}

export { formatPhone } from "@/lib/crm/phone";

export function phoneHref(whatsapp: string): string {
  return `tel:${whatsapp}`;
}

export function whatsAppHref(whatsapp: string): string {
  return `https://wa.me/${whatsapp.replace(/\D/g, "")}`;
}

/**
 * Why a case closed without enrolment. A fixed list keeps the pipeline comparable; "Other" lets the counsellor write their own.
 * EduVert proposal, shared by both teams until each team confirms its own list (stored as text, so changing it needs no
 * migration).
 */
export const LOST_REASONS = [
  { value: "Fees too high", label: "Fees too high" },
  { value: "Chose another institute", label: "Chose another institute" },
  { value: "Not eligible", label: "Not eligible" },
  { value: "Intake or timing not suitable", label: "Intake or timing not suitable" },
  { value: "Visa refused", label: "Visa refused" },
  { value: "Could not reach", label: "Could not reach" },
  { value: "Not interested", label: "Not interested" },
] as const;

/** The four stages a lead can be in while it is open. Won and Lost are reached through Close deal. */
export const OPEN_STAGES = STATUS_OPTIONS.filter((option) => option.value !== "won" && option.value !== "lost");

/* EduVert ------------------------------------------------------------------------------------------------ */

const INTENT_LABELS: Record<string, string> = {
  free_demo: "Free demo",
  course_enquiry: "Course enquiry",
  admission_request: "Admission request",
  counsellor_callback: "Counsellor call back",
  contact_message: "Contact message",
  counselling: "Counselling",
  landing: "Landing page form",
  contact: "Contact form",
  live_class: "Live class registration",
  phone_call: "Phone call",
  walk_in: "Walk-in",
  whatsapp: "WhatsApp",
  email: "Email",
  referral: "Referral",
  event: "Event or seminar",
  other: "Other",
};

export function intentLabel(value: string): string {
  return INTENT_LABELS[value] ?? value.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

const RELATIONSHIP_LABELS: Record<string, string> = { self: "Student", parent: "Parent", guardian: "Guardian", sibling: "Sibling", other: "Other" };

export function relationshipLabel(value: string): string {
  return RELATIONSHIP_LABELS[value] ?? value;
}

const CONFLICT_REASONS: Record<string, string> = {
  phone_and_email_differ: "Phone and email belong to two different contacts",
  shared_phone: "Phone number already on another contact",
  shared_email: "Email already on another contact",
};

export function conflictReasonLabel(value: string | null): string {
  return (value && CONFLICT_REASONS[value]) || "Contact details need checking";
}

export const TEAM_NAMES: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };
export const TEAM_SHORT: Record<string, string> = { dm: "DM", sa: "SA" };

export function programmeLine(label: string | null | undefined, intake: string | null | undefined): string {
  return [label, intake].filter(Boolean).join(" · ");
}
