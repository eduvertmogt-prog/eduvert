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
 *   400 / 413 / 422  the request itself is wrong                    → the site stops retrying and shows it to an admin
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
  if (!checked.ok) return reply({ status: 422, outcome: "invalid", field: checked.field });
  submissionId = checked.value.submissionId;
  if ((request.headers.get("idempotency-key") ?? "").toLowerCase() !== submissionId) return reply({ status: 400, outcome: "idempotency_key_mismatch" });

  try {
    const result = await ingestSubmission(checked.value);
    if (result.outcome === "duplicate") return reply({ status: 200, outcome: "duplicate", reference: result.reference }, result.submissionId);
    return reply({ status: 201, outcome: result.outcome, reference: result.reference }, result.submissionId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const field = /CRM_INTAKE: ([a-z_ .-]+)/i.exec(message)?.[1];
    if (field) return reply({ status: 422, outcome: "invalid", field });
    console.error("intake: could not save", submissionId, message.slice(0, 200));
    return reply({ status: 503, outcome: "unavailable" });
  }
}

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
