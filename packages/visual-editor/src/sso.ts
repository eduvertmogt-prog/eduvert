import { b64, createSession, errorResponse, query, sessionCookie } from "./server"
import { SITE } from "../site"
import type { SsoError } from "./sso-messages"

/**
 * Sign-in to the editor with a CRM account (the CRM side is crm/src/lib/cms/sso.ts in the eduvert repository).
 *
 *   /edit/api/sso            → { enabled, label } for the sign-in screen
 *   /edit/api/sso?start=1    → to the CRM, with a random `state` remembered in a short-lived cookie
 *   /edit/api/sso?code&state ← back from the CRM: the code is exchanged server to server for the member, then the
 *                              member's editor access is looked up here (ve_staff), and an editor session starts
 *
 * The CRM checks the password and that the person is an active member; this website decides what they may do in the
 * editor (role in ve_staff, managed under Access). No cookie is shared between the CRM and the websites, and the
 * website never sees or checks a password, so sign-in costs this Worker one database query and one fetch.
 *
 * Settings (secrets, never in the repository): CRM_SSO_URL (the CRM's address) and CRM_SSO_SECRET (this website's
 * secret, the same value as in the CRM's CMS_SITES). Without them the CRM button is hidden.
 */
const STATE_COOKIE = "ve_sso_state"

/**
 * The editor's own email + password sign-in: only where the CRM sign-in isn't set up (local development), or where
 * VE_LOCAL_SIGNIN=1 says so on purpose. With the CRM configured it is off, so an editor account that the CRM has
 * deactivated can't come back in with an old local password, and no password hashing runs on the Worker.
 */
export const localSignInAllowed = () => process.env.VE_LOCAL_SIGNIN?.trim() === "1" || !crm()


function crm(): { origin: string; secret: string } | null {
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

const back = (request: Request, code?: SsoError, cookies: string[] = []) => {
  const url = new URL("/edit", request.url)
  if (code) url.searchParams.set("sso_error", code)
  const headers = new Headers({ location: url.toString(), "cache-control": "no-store" })
  for (const cookie of cookies) headers.append("set-cookie", cookie)
  return new Response(null, { status: 303, headers })
}

export const ssoRoute = {
  GET: async (request: Request) => {
    try {
      const url = new URL(request.url)
      const config = crm()
      const secure = url.protocol === "https:"
      const clearState = `${STATE_COOKIE}=; Path=/edit/api/sso; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`

      if (url.searchParams.has("start")) {
        if (!config) return back(request, "not-set-up")
        const state = b64(crypto.getRandomValues(new Uint8Array(24)))
        const to = new URL("/admin/cms-sign-in", config.origin)
        to.searchParams.set("site", SITE.key)
        to.searchParams.set("state", state)
        return new Response(null, {
          status: 303,
          headers: {
            location: to.toString(),
            "cache-control": "no-store",
            // Lax: sent when the CRM sends the browser back here (a top-level navigation), never on other sites' requests.
            "set-cookie": `${STATE_COOKIE}=${state}; Path=/edit/api/sso; HttpOnly; SameSite=Lax; Max-Age=600${secure ? "; Secure" : ""}`,
          },
        })
      }

      if (url.searchParams.has("code")) {
        if (!config) return back(request, "not-set-up", [clearState])
        const state = url.searchParams.get("state") ?? ""
        const remembered = request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${STATE_COOKIE}=([A-Za-z0-9_-]+)`))?.[1]
        // The state must be the one this browser started with: stops a sign-in link from someone else being used here.
        if (!remembered || remembered !== state) return back(request, "not-started-here", [clearState])
        const reply = await fetch(new URL("/api/cms/exchange", config.origin), {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${config.secret}` },
          body: JSON.stringify({ site: SITE.key, code: url.searchParams.get("code") }),
        })
        const body = (await reply.json().catch(() => null)) as { member?: { id: string; email: string; name: string }; error?: string } | null
        const member = body?.member
        if (!reply.ok || !member) {
          console.error("[ve] CRM sign-in not confirmed", reply.status, body?.error)
          return back(request, "not-confirmed", [clearState])
        }
        // Editor access is this website's own: a CRM member without an editor account can't sign in.
        const [staff] = await query<{ id: string; crm_user_id: string | null }>(
          `select id::text, crm_user_id from ve_staff
            where active and (crm_user_id = $1 or (crm_user_id is null and lower(email) = lower($2)))
            order by (crm_user_id = $1) desc nulls last limit 1`,
          [member.id, member.email],
        )
        if (!staff) return back(request, "no-access", [clearState])
        // The first sign-in links the editor account to the CRM member, so a later email change in the CRM still matches.
        if (!staff.crm_user_id) await query(`update ve_staff set crm_user_id = $1, name = coalesce(nullif(name, ''), $3) where id = $2`, [member.id, staff.id, member.name])
        const token = await createSession(staff.id, "crm")
        const headers = new Headers({ location: new URL("/edit", request.url).toString(), "cache-control": "no-store" })
        headers.append("set-cookie", sessionCookie(token, secure))
        headers.append("set-cookie", clearState)
        return new Response(null, { status: 303, headers })
      }

      return Response.json({ enabled: Boolean(config), label: "CRM", local: localSignInAllowed() }, { headers: { "cache-control": "no-store" } })
    } catch (error) {
      return errorResponse(error)
    }
  },
}
