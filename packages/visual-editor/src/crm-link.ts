import { SITE } from "../site"

/**
 * The website's link to the CRM for editor sign-in (see sso.ts): its address and this website's secret, and the
 * periodic check that an editor who signed in through the CRM is still an active CRM member.
 *
 * Settings (secrets, never in the repository): CRM_SSO_URL and CRM_SSO_SECRET (the same value as this website's entry
 * in the CRM's CMS_SITES).
 */
export function crmConfig(): { origin: string; secret: string } | null {
  const url = process.env.CRM_SSO_URL?.trim()
  const secret = process.env.CRM_SSO_SECRET?.trim()
  if (!url || !secret || secret.length < 32) return null
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return null
    return { origin: parsed.origin, secret }
  } catch {
    return null
  }
}

/** How often an editor session started through the CRM is re-checked with the CRM. */
export const CRM_RECHECK_SECONDS = 60
/** If the CRM can't be reached, a session that passed a check this recently keeps working; after that it stops. */
export const CRM_GRACE_MINUTES = 15

/** Whether the CRM still counts this member as active: true, false, or null when the CRM couldn't be asked. */
export async function crmMemberActive(memberId: string | null): Promise<boolean | null> {
  const config = crmConfig()
  if (!config || !memberId) return false
  try {
    const reply = await fetch(new URL("/api/cms/member", config.origin), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.secret}` },
      body: JSON.stringify({ site: SITE.key, member: memberId }),
      signal: AbortSignal.timeout(5000),
    })
    if (!reply.ok) return null
    const body = (await reply.json().catch(() => null)) as { active?: unknown } | null
    return typeof body?.active === "boolean" ? body.active : null
  } catch {
    return null
  }
}

/**
 * What to do with a CRM session at a request: let it through, check with the CRM first, or refuse it.
 * Pure, so it is tested without a CRM: `checkedSecondsAgo` is the time since the last successful check.
 */
export function crmSessionStep(checkedSecondsAgo: number): "ok" | "check" {
  return checkedSecondsAgo < CRM_RECHECK_SECONDS ? "ok" : "check"
}
export function crmCheckOutcome(active: boolean | null, checkedSecondsAgo: number): "keep" | "end" {
  if (active === true) return "keep"
  if (active === false) return "end"
  return checkedSecondsAgo < CRM_GRACE_MINUTES * 60 ? "keep" : "end"
}
