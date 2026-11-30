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
 * `hold`: the request is a genuine submission (right site, a submission ID) whose details need correcting; the CRM keeps it
 * in the correction queue. Without `hold`, the request itself cannot be processed and is refused.
 */
type Result = { ok: true; value: SubmissionInput } | { ok: false; field: string; hold: boolean };
const HARD = new Set(["body", "site", "submissionId"]);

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
  if (name.length < 1 || name.length > 120) return { ok: false, field: "contact.name" };
  // A phone, a valid email, or both. A phone that was typed must be valid, so a wrong number is never silently dropped.
  const phoneRaw = str(contact.phone);
  const phone = phoneRaw ? normalisePhone(phoneRaw) : null;
  if (phoneRaw && !phone) return { ok: false, field: "contact.phone" };
  const emailRaw = str(contact.email);
  const email = emailRaw ? normaliseEmail(emailRaw) : null;
  if (emailRaw && !email) return { ok: false, field: "contact.email" };
  if (!phone && !email) return { ok: false, field: "contact.phone_or_email" };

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
  const liveClassSessionId = str(body.liveClassSessionId);
  if (liveClassSessionId && !UUID.test(liveClassSessionId)) return { ok: false, field: "liveClassSessionId" };

  const attribution: NonNullable<SubmissionInput["attribution"]> = {};
  const a = body.attribution == null ? {} : record(body.attribution);
  if (!a) return { ok: false, field: "attribution" };
  for (const key of ATTRIBUTION_KEYS) {
    const value = str(a[key]);
    if (value.length > 500) return { ok: false, field: `attribution.${key}` };
    if (value) attribution[key] = value;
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
      contact: { name, phone, email },
      student,
      program,
      intake: intake || null,
      message: message || null,
      preferredTime: preferredTime || null,
      liveClassSessionId: liveClassSessionId || null,
      attribution,
      consent,
      client,
    },
  };
}
