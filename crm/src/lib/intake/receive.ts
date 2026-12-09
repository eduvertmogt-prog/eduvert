import { createHash } from "node:crypto";
import { query } from "@/lib/db/client";
import { ingestSubmission } from "@/lib/db/intake";
import { intakeSecret, verifyIntake, type IntakeSite } from "@/lib/intake/signature";
import { validateSubmission } from "@/lib/intake/validate";

/**
 * Handles one signed website submission. Kept apart from the route so tests can call it with a plain Request.
 *
 * Status codes are the contract with the website outboxes:
 *   201  saved (new case, existing case or flagged for review)      → the site marks it sent
 *   200  this submission ID was already saved                       → the site marks it sent
 *   202  held for correction: the details could not be filed        → the site marks it sent; the team's Manager
 *        (no valid phone, an unknown course, a bad submission ID);       corrects it in the CRM (intake_held), and a
 *        kept as received                                               Founder adds an unknown course to the catalogue
 *   400 / 413  the request is not a submission for this site at all (wrong site, not a JSON object, not JSON, too large)
 *                                                                   → the site stops retrying and reports it
 *   401  unknown site, bad signature or stale timestamp             → the site keeps retrying (a key can be fixed)
 *   503  the CRM could not save it just now                         → the site retries later
 */
export const INTAKE_MAX_BODY = 32 * 1024;

type Reply = { status: number; outcome: string; reference?: string; field?: string };

export async function receiveSubmission(request: Request, env: Record<string, string | undefined> = process.env): Promise<Response> {
  const site = request.headers.get("x-eduvert-site") ?? "";
  let submissionId: string | null = null;
  const reply = async (r: Reply, submissionRow: string | null = null) => {
    await logIntake(site, submissionId, r, submissionRow);
    const body: Record<string, unknown> = { ok: r.status < 300, outcome: r.outcome };
    if (r.reference) body.reference = r.reference;
    if (r.field) body.field = r.field;
    return Response.json(body, { status: r.status, headers: { "cache-control": "no-store" } });
  };

  const secret = intakeSecret(site, env);
  if (!secret) return reply({ status: 401, outcome: "unknown_site" });
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > INTAKE_MAX_BODY) return reply({ status: 413, outcome: "too_large" });
  const text = await request.text();
  if (text.length > INTAKE_MAX_BODY) return reply({ status: 413, outcome: "too_large" });

  const verdict = verifyIntake({ secret, timestamp: request.headers.get("x-eduvert-timestamp"), signature: request.headers.get("x-eduvert-signature"), body: text });
  if (verdict !== "ok") return reply({ status: 401, outcome: verdict });

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return reply({ status: 400, outcome: "invalid_json" });
  }
  const checked = validateSubmission(raw, site as IntakeSite);
  if (!checked.ok) {
    if (!checked.hold) return reply({ status: 400, outcome: "invalid", field: checked.field });
    const given = String((raw as { submissionId?: unknown }).submissionId ?? "").toLowerCase();
    if (checked.field === "submissionId") {
      // Kept anyway, under a stable ID (the same request again is the same held enquiry), so nothing is lost (D45).
      submissionId = stableId(site, request.headers.get("idempotency-key"), text);
      return hold(site, submissionId, raw, checked.field, reply);
    }
    submissionId = given;
    if ((request.headers.get("idempotency-key") ?? "").toLowerCase() !== submissionId) return reply({ status: 400, outcome: "idempotency_key_mismatch" });
    return hold(site, submissionId, raw, checked.field, reply);
  }
  submissionId = checked.value.submissionId;
  if ((request.headers.get("idempotency-key") ?? "").toLowerCase() !== submissionId) return reply({ status: 400, outcome: "idempotency_key_mismatch" });

  try {
    const result = await ingestSubmission(checked.value);
    if (result.outcome === "duplicate") return reply({ status: 200, outcome: "duplicate", reference: result.reference }, result.submissionId);
    return reply({ status: 201, outcome: result.outcome, reference: result.reference }, result.submissionId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const field = /CRM_INTAKE: ([a-z_ .-]+)/i.exec(message)?.[1];
    if (field) return hold(site, checked.value.submissionId, raw, field, reply);
    console.error("intake: could not save", submissionId, message.slice(0, 200));
    return reply({ status: 503, outcome: "unavailable" });
  }
}

/** A UUID for a submission that came without a valid one: from its idempotency key, or else from the body itself. */
function stableId(site: string, key: string | null, body: string): string {
  const source = key && /^[\x21-\x7e]{8,200}$/.test(key) ? `key:${key}` : `body:${body}`;
  const hex = createHash("sha256").update(`eduvert-intake:${site}:${source}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16], 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Keeps a submission whose details need correcting (see intake_held). The same submission again changes nothing. */
async function hold(site: string, submissionId: string, raw: unknown, field: string, reply: (r: Reply) => Promise<Response>) {
  try {
    await query(`select * from crm_hold_submission($1, $2::uuid, $3::jsonb, $4::jsonb)`, [site, submissionId, JSON.stringify(raw), JSON.stringify([{ field, message: PROBLEM[field] ?? `Check ${field}.` }])]);
    return reply({ status: 202, outcome: "held", field });
  } catch {
    return reply({ status: 503, outcome: "unavailable" });
  }
}

/** What a Manager is told about each problem. */
const PROBLEM: Record<string, string> = {
  "contact.phone": "The phone number is not a 10-digit Indian mobile number starting with 6, 7, 8 or 9.",
  "contact.phone_missing": "There is no phone number. Every enquiry needs an Indian mobile number.",
  "contact.email": "The email address is not valid.",
  "contact.name": "The name is too long.",
  "contact phone": "The phone number is not a 10-digit Indian mobile number starting with 6, 7, 8 or 9.",
  "contact phone missing": "There is no phone number. Every enquiry needs an Indian mobile number.",
  "contact email": "The email address is not valid.",
  program: "The course or destination is not in the format the CRM expects.",
  "program unknown": "This course or destination is not in the CRM's list yet. A Founder must add it before this enquiry can be filed.",
  "program kind and slug go together": "The course or destination is incomplete.",
  intake: "The intake is too long.",
  submittedAt: "The submission time is missing, in the future, or more than 90 days old.",
  submissionId: "The website sent no valid submission ID; the CRM gave it one so it is not lost.",
  student: "The student's details are incomplete.",
  answers: "The form's answers are not in the format the CRM expects.",
  formComplete: "The form did not say properly whether step 2 was finished.",
  continuesSubmissionId: "The form's link to its first step is not a valid submission ID.",
};

/** Best effort: a failure to log never changes the answer. No personal data is written. */
async function logIntake(site: string, submissionId: string | null, r: Reply, submissionRow: string | null) {
  try {
    await query(
      `insert into intake_log (site, submission_id, http_status, outcome, detail, submission_row) values ($1, $2::uuid, $3, $4, $5, $6::uuid)`,
      [site.slice(0, 10) || null, submissionId, r.status, r.outcome, r.field ?? null, submissionRow],
    );
  } catch {
    // The database may be the reason for a 503; the site keeps the submission and retries.
  }
}
