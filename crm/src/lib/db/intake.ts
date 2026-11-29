import { query } from "@/lib/db/client";
import { normalisePhone } from "@/lib/crm/phone";

export { normalisePhone };

/**
 * One website submission, as the EduVert websites send it. Matching rules live in crm_ingest_submission (migration 0014);
 * this module only normalises phone and email and calls it. The HTTP intake (signed, per website) is the next slice.
 */
export type SubmissionInput = {
  site: "dm" | "sa";
  submissionId: string;
  formId: string;
  formVersion?: string;
  intent: string;
  submittedAt?: string;
  /** A phone, a valid email, or both. */
  contact: { name: string; phone?: string | null; email?: string | null };
  student?: { name: string; relationship: "parent" | "guardian" | "sibling" | "other" } | null;
  program?: { kind: "course" | "destination"; slug: string; label?: string } | null;
  intake?: string | null;
  message?: string | null;
  preferredTime?: string | null;
  liveClassSessionId?: string | null;
  attribution?: Partial<Record<
    "page_url" | "referrer" | "cta" | "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term" | "utm_id"
    | "gclid" | "gbraid" | "wbraid" | "fbclid" | "fbp" | "fbc", string
  >>;
  consent?: { given: boolean; textVersion?: string } | null;
  client?: { ipHash?: string; userAgent?: string } | null;
};

export type IngestOutcome = "new_case" | "existing_case" | "conflict" | "duplicate";
export type IngestResult = { outcome: IngestOutcome; submissionId: string; leadId: string; reference: string; contactId: string; studentId: string };

export function normaliseEmail(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

export async function ingestSubmission(input: SubmissionInput): Promise<IngestResult> {
  const phoneRaw = (input.contact.phone ?? "").trim();
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (phoneRaw && !phone) throw new Error("CRM_INTAKE: contact phone");
  const email = normaliseEmail(input.contact.email);
  if (!phone && !email) throw new Error("CRM_INTAKE: contact phone or email");
  const payload = {
    site: input.site,
    submission_id: input.submissionId,
    form_id: input.formId,
    form_version: input.formVersion ?? null,
    intent: input.intent,
    submitted_at: input.submittedAt ?? new Date().toISOString(),
    contact: { name: input.contact.name, phone, email },
    student: input.student ?? null,
    program: input.program ? { kind: input.program.kind, slug: input.program.slug, label: input.program.label ?? null } : null,
    intake: input.intake ?? null,
    message: input.message ?? null,
    preferred_time: input.preferredTime ?? null,
    live_class_session_id: input.liveClassSessionId ?? null,
    attribution: input.attribution ?? {},
    consent: input.consent ? { given: input.consent.given, text_version: input.consent.textVersion ?? null } : null,
    client: input.client ? { ip_hash: input.client.ipHash ?? null, user_agent: input.client.userAgent ?? null } : null,
  };
  const rows = await query<{ o_outcome: IngestOutcome; o_submission: string; o_lead: string; o_reference: string; o_contact: string; o_student: string }>(
    `select o_outcome, o_submission::text, o_lead::text, o_reference, o_contact::text, o_student::text from crm_ingest_submission($1::jsonb)`,
    [JSON.stringify(payload)],
  );
  const row = rows[0];
  return { outcome: row.o_outcome, submissionId: row.o_submission, leadId: row.o_lead, reference: row.o_reference, contactId: row.o_contact, studentId: row.o_student };
}

export type ManualOutcome = IngestOutcome | "forbidden";

/**
 * An enquiry entered by staff (a call, a walk-in). Goes through crm_manual_enquiry, which checks the person may take
 * enquiries in that team, then applies the website matching rules. The payload uses the database's (snake_case) shape.
 */
export async function manualEnquiryRecord(actorId: string, payload: Record<string, unknown>): Promise<{ outcome: ManualOutcome; leadId: string | null; reference: string | null }> {
  const rows = await query<{ o_outcome: ManualOutcome; o_lead: string | null; o_reference: string | null }>(
    `select o_outcome, o_lead::text, o_reference from crm_manual_enquiry($1::uuid, $2::jsonb)`,
    [actorId, JSON.stringify(payload)],
  );
  const row = rows[0];
  return { outcome: row?.o_outcome ?? "forbidden", leadId: row?.o_lead ?? null, reference: row?.o_reference ?? null };
}
