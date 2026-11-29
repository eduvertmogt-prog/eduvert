import { query } from "@/lib/db/client";
import { intakeSecret, verifyIntake } from "@/lib/intake/signature";

/**
 * A website reports its own retry queue (signed with its intake key): how many enquiries are waiting, since when, and how
 * many the CRM could not accept at all. The CRM shows staff when one is stuck, or when a website stops reporting.
 */
export async function receiveQueueStatus(request: Request, env: Record<string, string | undefined> = process.env): Promise<Response> {
  const site = request.headers.get("x-eduvert-site") ?? "";
  const secret = intakeSecret(site, env);
  if (!secret) return Response.json({ ok: false }, { status: 401 });
  const text = await request.text();
  if (text.length > 4096) return Response.json({ ok: false }, { status: 413 });
  const verdict = verifyIntake({ secret, timestamp: request.headers.get("x-eduvert-timestamp"), signature: request.headers.get("x-eduvert-signature"), body: text });
  if (verdict !== "ok") return Response.json({ ok: false }, { status: 401 });
  let body: { site?: unknown; pending?: unknown; oldestPendingAt?: unknown; rejected?: unknown; lastError?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
  const pending = Number(body.pending);
  const rejected = Number(body.rejected);
  const oldest = typeof body.oldestPendingAt === "string" && !Number.isNaN(Date.parse(body.oldestPendingAt)) ? body.oldestPendingAt : null;
  if (body.site !== site || !Number.isInteger(pending) || pending < 0 || !Number.isInteger(rejected) || rejected < 0) return Response.json({ ok: false }, { status: 400 });
  const lastError = typeof body.lastError === "string" ? body.lastError.slice(0, 200) : null;
  try {
    await query(
      `insert into website_queue_status (site, reported_at, pending, oldest_pending_at, rejected, last_error)
       values ($1, now(), $2, $3::timestamptz, $4, $5)
       on conflict (site) do update set reported_at = now(), pending = excluded.pending, oldest_pending_at = excluded.oldest_pending_at,
         rejected = excluded.rejected, last_error = excluded.last_error`,
      [site, pending, oldest, rejected, lastError],
    );
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
