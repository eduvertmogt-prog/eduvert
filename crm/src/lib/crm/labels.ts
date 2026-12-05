/** The phases every team's stages map to. Screens show the team's own stage names; these name the phase itself. */
export const STATUS_OPTIONS = [
  { value: "new", label: "Not contacted yet" },
  { value: "contacting", label: "Contacted" },
  { value: "interested", label: "In progress" },
  { value: "proposal_sent", label: "Deciding" },
  { value: "won", label: "Enrolled" },
  { value: "lost", label: "Closed" },
] as const;

export const CONTACT_OPTIONS = [
  { value: "no_answer", label: "No answer" },
  { value: "spoke_to_prospect", label: "Spoke to them" },
  { value: "call_back_requested", label: "Call back requested" },
  { value: "contact_other", label: "Other" },
] as const;


export function labelOf(options: readonly { value: string; label: string }[], value: string | null | undefined): string {
  return options.find((option) => option.value === value)?.label ?? value ?? "—";
}


export function statusLabel(value: string): string {
  return labelOf(STATUS_OPTIONS, value);
}

/** Rupees without paise when the amount is whole (₹25,000), with two decimals otherwise (₹25,000.50). Formatting only. */
export function formatInr(value: number): string {
  const whole = Number.isInteger(value);
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(value);
}


export { formatPhone } from "@/lib/crm/phone";

export function phoneHref(whatsapp: string): string {
  return `tel:${whatsapp}`;
}

export function whatsAppHref(whatsapp: string): string {
  return `https://wa.me/${whatsapp.replace(/\D/g, "")}`;
}

/**
 * Why a case closed without enrolment: each team has its own list (crm_close_reasons, decision Q14), loaded with the case.
 * "Other" needs a few words of its own and is stored as "Other: <what happened>". A reason is always required.
 */
export function closeReasonValue(choice: string, other: string): string {
  if (choice === "other") {
    const text = other.trim().replace(/\s+/g, " ");
    return text.length >= 3 ? `Other: ${text}` : "";
  }
  return choice.trim();
}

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
  phone_and_email_differ: "Phone and email are on two different contacts",
  shared_phone: "Phone number already on a contact with a different name",
  shared_email: "Email already on a contact with a different name and phone",
};

/** Why a case is labelled Likely Duplicate. A label only: nothing is merged and nobody has to decide anything. */
export function conflictReasonLabel(value: string | null): string {
  return (value && CONFLICT_REASONS[value]) || "Details match another contact";
}

export const TEAM_NAMES: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };
export const TEAM_SHORT: Record<string, string> = { dm: "DM", sa: "SA" };

export function programmeLine(label: string | null | undefined, intake: string | null | undefined): string {
  return [label, intake].filter(Boolean).join(" · ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2027-09-01" (a stored intake month) as "Sep 2027". */
export function intakeLabel(month: string | null | undefined): string | null {
  const match = month ? /^(\d{4})-(\d{2})/.exec(month) : null;
  if (!match) return null;
  const index = Number(match[2]) - 1;
  return index >= 0 && index < 12 ? `${MONTHS[index]} ${match[1]}` : null;
}

/** The intake month from a month picker ("2027-09") as the date the database stores ("2027-09-01"), or null. */
export function intakeMonthValue(value: string): string | null {
  const match = /^(\d{4})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  return year >= 2000 && year <= 2100 && month >= 1 && month <= 12 ? `${match[1]}-${match[2]}-01` : null;
}
