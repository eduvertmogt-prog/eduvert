import type { SubmissionInput } from "@/lib/db/intake";
import { normaliseEmail, normalisePhone } from "@/lib/db/intake";

/**
 * The website submission as it arrives over the intake API (JSON, camelCase), checked field by field. Only the fields
 * listed here are passed on; anything else in the body is ignored. Returns the first problem as a short field name.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ATTRIBUTION_KEYS = ["page_url", "referrer", "cta", "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid", "fbp", "fbc"] as const;
const RELATIONSHIPS = ["parent", "guardian", "sibling", "other"] as const;

/**
 * `hold`: the request is a genuine submission for this site whose details need correcting; the CRM keeps it in Needs
 * correction (a bad or missing submission ID included: the intake gives it a stable one). Without `hold`, the request is not
 * a submission for this site at all and is refused.
 */
type Result = { ok: true; value: SubmissionInput } | { ok: false; field: string; hold: boolean };
const HARD = new Set(["body", "site"]);

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

export function validateSubmission(raw: unknown, site: "dm" | "sa", now = Date.now()): Result {
  const result = check(raw, site, now);
  return result.ok ? result : { ok: false, field: result.field, hold: !HARD.has(result.field) };
}

function check(raw: unknown, site: "dm" | "sa", now: number): { ok: true; value: SubmissionInput } | { ok: false; field: string } {
  const body = record(raw);
  if (!body) return { ok: false, field: "body" };
  if (body.site !== site) return { ok: false, field: "site" };
  const submissionId = str(body.submissionId).toLowerCase();
  if (!UUID.test(submissionId)) return { ok: false, field: "submissionId" };
  const formId = str(body.formId);
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._:-]{0,59}$/.test(formId)) return { ok: false, field: "formId" };
  const formVersion = str(body.formVersion);
  if (formVersion.length > 40) return { ok: false, field: "formVersion" };
  const intent = str(body.intent);
  if (!/^[a-z][a-z_]{1,39}$/.test(intent)) return { ok: false, field: "intent" };
  const submittedAt = str(body.submittedAt);
  const at = Date.parse(submittedAt);
  // Websites may hold a submission for a while if the CRM is down; refuse only the impossible.
  if (!submittedAt || Number.isNaN(at) || at > now + 5 * 60 * 1000 || at < now - 90 * 86400 * 1000) return { ok: false, field: "submittedAt" };

  const contact = record(body.contact);
  if (!contact) return { ok: false, field: "contact" };
  const name = str(contact.name).replace(/\s+/g, " ");
  if (name.length > 120) return { ok: false, field: "contact.name" };
  // An Indian mobile number always (Q20). Without the name or the email the enquiry is saved as Incomplete (F18); a detail
  // that was typed must be valid, so a wrong value is never silently dropped.
  const phoneRaw = str(contact.phone);
  if (!phoneRaw) return { ok: false, field: "contact.phone_missing" };
  const phone = normalisePhone(phoneRaw);
  if (!phone) return { ok: false, field: "contact.phone" };
  const emailRaw = str(contact.email);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, field: "contact.email" };

  let student: SubmissionInput["student"] = null;
  if (body.student != null) {
    const s = record(body.student);
    const studentName = str(s?.name).replace(/\s+/g, " ");
    const relationship = str(s?.relationship) as (typeof RELATIONSHIPS)[number];
    if (!s || studentName.length < 1 || studentName.length > 120 || !RELATIONSHIPS.includes(relationship)) return { ok: false, field: "student" };
    student = { name: studentName, relationship };
  }

  let program: SubmissionInput["program"] = null;
  if (body.program != null) {
    const p = record(body.program);
    const kind = str(p?.kind);
    const slug = str(p?.slug);
    const label = str(p?.label);
    if (!p || (kind !== "course" && kind !== "destination") || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug) || label.length > 120) return { ok: false, field: "program" };
    program = { kind, slug, label: label || undefined };
  }

  const intake = str(body.intake);
  if (intake.length > 40) return { ok: false, field: "intake" };
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (message.length > 2000) return { ok: false, field: "message" };
  const preferredTime = str(body.preferredTime);
  if (preferredTime.length > 40) return { ok: false, field: "preferredTime" };

  const attribution: NonNullable<SubmissionInput["attribution"]> = {};
  const a = body.attribution == null ? {} : record(body.attribution);
  if (!a) return { ok: false, field: "attribution" };
  for (const key of ATTRIBUTION_KEYS) {
    const value = str(a[key]);
    if (value.length > 500) return { ok: false, field: `attribution.${key}` };
    if (value) attribution[key] = value;
  }

  // The two-step lead form: each step 2 question with the answers chosen, as the visitor saw them, and whether the
  // visitor finished step 2 (false: they gave a name and number, then left).
  let answers: SubmissionInput["answers"] = null;
  if (body.answers != null) {
    if (!Array.isArray(body.answers) || body.answers.length > 12) return { ok: false, field: "answers" };
    answers = [];
    for (const item of body.answers) {
      const a = record(item);
      const question = str(a?.question).replace(/\s+/g, " ");
      const answer = str(a?.answer).replace(/\s+/g, " ");
      if (!a || !question || !answer || question.length > 120 || answer.length > 300) return { ok: false, field: "answers" };
      answers.push({ question, answer });
    }
  }
  if (body.formComplete != null && typeof body.formComplete !== "boolean") return { ok: false, field: "formComplete" };
  const formComplete = typeof body.formComplete === "boolean" ? body.formComplete : null;
  // A step 2 sent after its step 1 had already gone names step 1, so the CRM files both on one case.
  let continuesSubmission: string | null = null;
  if (body.continuesSubmissionId != null) {
    continuesSubmission = str(body.continuesSubmissionId).toLowerCase();
    if (!UUID.test(continuesSubmission) || continuesSubmission === submissionId) return { ok: false, field: "continuesSubmissionId" };
  }

  let consent: SubmissionInput["consent"] = null;
  if (body.consent != null) {
    const c = record(body.consent);
    if (!c || typeof c.given !== "boolean" || str(c.textVersion).length > 40) return { ok: false, field: "consent" };
    consent = { given: c.given, textVersion: str(c.textVersion) || undefined };
  }
  let client: SubmissionInput["client"] = null;
  if (body.client != null) {
    const c = record(body.client);
    if (!c || str(c.ipHash).length > 128 || str(c.userAgent).length > 300) return { ok: false, field: "client" };
    client = { ipHash: str(c.ipHash) || undefined, userAgent: str(c.userAgent) || undefined };
  }

  return {
    ok: true,
    value: {
      site,
      submissionId,
      formId,
      formVersion: formVersion || undefined,
      intent,
      submittedAt: new Date(at).toISOString(),
      contact: { name: name || null, phone, email },
      student,
      program,
      intake: intake || null,
      message: message || null,
      preferredTime: preferredTime || null,
      attribution,
      answers,
      formComplete,
      continuesSubmission,
      consent,
      client,
    },
  };
}
