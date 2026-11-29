import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Website → CRM request signing. Each site has its own secret (INTAKE_SECRET_DM, INTAKE_SECRET_SA). A request carries:
 *   X-EduVert-Site       dm | sa
 *   X-EduVert-Timestamp  milliseconds since 1970 (when the site signed it)
 *   X-EduVert-Signature  hex HMAC-SHA256 of `${timestamp}.${body}` with that site's secret
 * A signature proves which site sent the exact body; the timestamp limits replays to a few minutes (replays inside that
 * window are harmless anyway: the submission ID makes them duplicates).
 */
export const INTAKE_MAX_SKEW_MS = 5 * 60 * 1000;
export const INTAKE_SITES = ["dm", "sa"] as const;
export type IntakeSite = (typeof INTAKE_SITES)[number];

export function intakeSecret(site: string, env: Record<string, string | undefined> = process.env): string | null {
  if (!(INTAKE_SITES as readonly string[]).includes(site)) return null;
  const value = env[`INTAKE_SECRET_${site.toUpperCase()}`]?.trim() ?? "";
  return value.length >= 32 ? value : null;
}

export function signIntake(secret: string, timestamp: string, body: string): string {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

export function verifyIntake(input: { secret: string; timestamp: string | null; signature: string | null; body: string; now?: number }): "ok" | "stale" | "bad_signature" {
  const { secret, timestamp, signature, body } = input;
  if (!timestamp || !/^\d{12,14}$/.test(timestamp) || !signature || !/^[0-9a-f]{64}$/.test(signature)) return "bad_signature";
  const expected = Buffer.from(signIntake(secret, timestamp, body), "hex");
  const given = Buffer.from(signature, "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "bad_signature";
  const now = input.now ?? Date.now();
  return Math.abs(now - Number(timestamp)) > INTAKE_MAX_SKEW_MS ? "stale" : "ok";
}
