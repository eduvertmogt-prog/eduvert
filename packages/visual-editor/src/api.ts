import {
  assertSameOrigin,
  can,
  clearedSessionCookie,
  createDoc,
  deleteDoc,
  deleteMedia,
  docInfo,
  errorResponse,
  HttpError,
  listDocs,
  listMedia,
  listStaff,
  MAX_UPLOAD_BYTES,
  pageState,
  publish,
  recordCheck,
  requireStaff,
  restore,
  saveDraft,
  sessionCookie,
  setStaffAccess,
  signIn,
  signOut,
  staffForRequest,
  storeImage,
  tokenForRequest,
  unpublish,
  updateMediaAlt,
  versions,
} from "./server"
import type { SectionRef } from "./schema"
import { localSignInAllowed } from "./sso"

/**
 * The editor's HTTP API. Shared by both sites; each site's app/edit/api/<name>/route.ts re-exports one of these.
 * Every handler checks the staff session and the permission it needs on the server; state-changing calls must also
 * come from the site's own pages (Origin check).
 */

type Handler = (request: Request) => Promise<Response>
const json = (body: unknown, init: ResponseInit = {}) => Response.json(body, { ...init, headers: { "cache-control": "no-store", ...(init.headers ?? {}) } })
const wrap =
  (fn: Handler): Handler =>
  async (request) => {
    try {
      return await fn(request)
    } catch (error) {
      return errorResponse(error)
    }
  }
const bodyOf = async (request: Request) => (await request.json().catch(() => ({}))) as Record<string, unknown>
const keyParam = (request: Request) => new URL(request.url).searchParams.get("key")

export const sessionRoute = {
  /** Who is signed in. */
  GET: wrap(async (request) => json({ staff: await staffForRequest(request) })),
  /** Local password sign-in (production uses the CRM; see sso.ts). */
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    if (!localSignInAllowed()) throw new HttpError(403, "Password sign-in is switched off on this website. Use \"Sign in with your CRM account\".")
    const body = await bodyOf(request)
    if (typeof body.email !== "string" || typeof body.password !== "string" || !body.email || !body.password) throw new HttpError(400, "Enter your email and password.")
    const result = await signIn(body.email, body.password)
    if (!result) throw new HttpError(401, "That email and password don't match an active editor account. After 5 wrong tries the account waits 15 minutes.")
    const secure = new URL(request.url).protocol === "https:"
    return json({ staff: result.staff }, { headers: { "set-cookie": sessionCookie(result.token, secure) } })
  }),
  DELETE: wrap(async (request) => {
    assertSameOrigin(request)
    await signOut(tokenForRequest(request))
    return json({ ok: true }, { headers: { "set-cookie": clearedSessionCookie } })
  }),
}

export const docsRoute = {
  /** Every editable document with its state. */
  GET: wrap(async (request) => {
    await requireStaff(request)
    return json({ docs: await listDocs() })
  }),
  /** Create a page from the section library, or a blog post. */
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "pages")
    const body = await bodyOf(request)
    const kind = body.kind === "post" ? "post" : "composed"
    const sections = Array.isArray(body.sections) ? (body.sections as SectionRef[]) : []
    const info = await createDoc(staff, kind, body.title, body.slug, sections, kind === "post" ? body.doc : undefined)
    return json({ key: info.key })
  }),
  /** Delete a page or post made in the editor (must be unpublished). */
  DELETE: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "pages")
    await deleteDoc(staff, await docInfo((await bodyOf(request)).key))
    return json({ ok: true })
  }),
}

export const pageRoute = {
  GET: wrap(async (request) => {
    await requireStaff(request)
    return json(await pageState(await docInfo(keyParam(request))))
  }),
  PUT: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "edit")
    const body = await bodyOf(request)
    return json(await saveDraft(staff, await docInfo(body.key), body.doc, Number(body.rev)))
  }),
}

export const checkRoute = {
  /** Record the result of the publishing checks for one draft revision. */
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "edit")
    const body = await bodyOf(request)
    return json(await recordCheck(staff, await docInfo(body.key), Number(body.rev), body.report))
  }),
}

export const publishRoute = {
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "publish")
    const body = await bodyOf(request)
    // `keep`: starter wording staff confirmed on purpose (recorded with the published version).
    return json(await publish(staff, await docInfo(body.key), Number(body.rev), body.keep))
  }),
}

export const unpublishRoute = {
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "publish")
    return json(await unpublish(staff, await docInfo((await bodyOf(request)).key)))
  }),
}

export const versionsRoute = {
  GET: wrap(async (request) => {
    await requireStaff(request)
    return json({ versions: await versions(await docInfo(keyParam(request))) })
  }),
}

export const restoreRoute = {
  /** Copy an earlier version into the draft (it must pass the checks before publishing). */
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "edit")
    const body = await bodyOf(request)
    if (typeof body.versionId !== "string" || !/^\d{1,18}$/.test(body.versionId)) throw new HttpError(400, "Choose a version.")
    return json(await restore(staff, await docInfo(body.key), body.versionId, Number(body.rev)))
  }),
}

export const mediaRoute = {
  GET: wrap(async (request) => {
    await requireStaff(request)
    return json({ media: await listMedia() })
  }),
  /** Upload one image (multipart: file, alt, width, height). */
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const staff = await requireStaff(request, "edit")
    if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 64 * 1024) throw new HttpError(413, "Images must be 5 MB or smaller.")
    const form = await request.formData()
    const file = form.get("file")
    if (!(file instanceof File)) throw new HttpError(400, "Choose an image file.")
    const alt = typeof form.get("alt") === "string" ? String(form.get("alt")) : ""
    return json({ src: await storeImage(staff, file, alt, { width: Number(form.get("width")) || undefined, height: Number(form.get("height")) || undefined }) })
  }),
  PATCH: wrap(async (request) => {
    assertSameOrigin(request)
    await requireStaff(request, "edit")
    const body = await bodyOf(request)
    await updateMediaAlt(body.key, body.alt)
    return json({ ok: true })
  }),
  DELETE: wrap(async (request) => {
    assertSameOrigin(request)
    await requireStaff(request, "publish")
    await deleteMedia((await bodyOf(request)).key)
    return json({ ok: true })
  }),
}

export const staffRoute = {
  GET: wrap(async (request) => {
    const staff = await requireStaff(request)
    return json({ staff: can(staff, "staff") ? await listStaff() : [] })
  }),
  POST: wrap(async (request) => {
    assertSameOrigin(request)
    const actor = await requireStaff(request, "staff")
    const body = await bodyOf(request)
    await setStaffAccess(actor, body.email, body.name, body.role, body.active)
    return json({ staff: await listStaff() })
  }),
}
