import { query } from "@/lib/db/client";

/**
 * Sign-in to the website editors (CMS) with a CRM account: a one-time code, like the authorization-code step of OAuth.
 *
 * 1. A website's editor sends the person here (/admin/cms-sign-in?site=dm&state=…). They sign in to the CRM as usual if
 *    they aren't already, so the password is only ever checked by the CRM.
 * 2. The CRM checks they are an active member and sends the browser back to that website with a code that works once,
 *    for one minute, for that website only. The code is stored hashed (in Better Auth's verification table).
 * 3. The website's server exchanges the code with the CRM directly (/api/cms/exchange) using its own secret, and gets the
 *    member's id, email and name. What they may do in the editor is decided by the website (its own CMS permissions).
 *
 * 4. While an editor session lasts, the website re-checks the member at most once a minute (/api/cms/member), so
 *    deactivating someone in the CRM ends their editor access too.
 *
 * No cookie is shared between the CRM and the websites, and nothing here changes CRM data or permissions.
 * Websites are configured in CMS_SITES (JSON): {"dm":{"origin":"https://…","secret":"…"},"sa":{…}}.
 */
export type CmsSite = { origin: string; secret: string };

export const CODE_SECONDS = 60;

export function cmsSites(): Record<string, CmsSite> {
  try {
    const raw = JSON.parse(process.env.CMS_SITES ?? "{}") as Record<string, Partial<CmsSite>>;
    const out: Record<string, CmsSite> = {};
    for (const [key, site] of Object.entries(raw)) {
      if (!/^[a-z]{2,10}$/.test(key) || typeof site.origin !== "string" || typeof site.secret !== "string" || site.secret.length < 32) continue;
      const url = new URL(site.origin);
      if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") continue;
      out[key] = { origin: url.origin, secret: site.secret };
    }
    return out;
  } catch {
    return {};
  }
}

const hex = (bytes: ArrayBuffer | Uint8Array) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

/** A new one-time code for an active member and one website. */
export async function createCode(userId: string, site: string): Promise<string> {
  const code = hex(crypto.getRandomValues(new Uint8Array(32)));
  await query(
    `insert into auth_verification (identifier, value, "expiresAt") values ($1, $2, now() + make_interval(secs => $3))`,
    [`cms-sso:${await sha256(code)}`, JSON.stringify({ userId, site }), CODE_SECONDS],
  );
  return code;
}

/**
 * Uses up a code (it is deleted whether or not it is valid) and returns the member, if the code was issued for this
 * website, has not expired, and the member is still active.
 */
export async function consumeCode(code: unknown, site: string): Promise<{ id: string; email: string; name: string } | null> {
  if (typeof code !== "string" || !/^[0-9a-f]{64}$/.test(code)) return null;
  const rows = await query<{ value: string; live: boolean }>(
    `delete from auth_verification where identifier = $1 returning value, ("expiresAt" > now()) as live`,
    [`cms-sso:${await sha256(code)}`],
  );
  const row = rows[0];
  if (!row?.live) return null;
  const issued = JSON.parse(row.value) as { userId?: string; site?: string };
  if (issued.site !== site || typeof issued.userId !== "string") return null;
  const [member] = await query<{ id: string; email: string; name: string }>(
    `select p.id::text as id, u.email, p.name from profiles p join auth_user u on u.id = p.id where p.id = $1::uuid and p.is_active`,
    [issued.userId],
  );
  return member ?? null;
}

/**
 * Whether a member may still use the website editors: the websites ask this about each editor who signed in through
 * the CRM, at most once a minute, so deactivating someone here ends their editor access without a second step.
 */
export async function memberActive(memberId: unknown): Promise<boolean> {
  if (typeof memberId !== "string" || !/^[0-9a-f-]{36}$/i.test(memberId)) return false;
  const [row] = await query<{ active: boolean }>(`select p.is_active as active from profiles p where p.id = $1::uuid`, [memberId]);
  return row?.active === true;
}

/** Compares two secrets in constant time. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** Only the editor sign-in page may be the place to go back to after signing in. */
export function safeNext(next: unknown): string | null {
  return typeof next === "string" && /^\/admin\/cms-sign-in\?[A-Za-z0-9=&%_.-]{1,300}$/.test(next) ? next : null;
}
