import { neon, neonConfig } from "@neondatabase/serverless"
import { env } from "cloudflare:workers"
import { cookies } from "next/headers"
import { conformDoc, DocError, emptyDoc, upgradeDoc, validateDoc, type DocRules, type PageDoc, type SectionRef } from "./schema"
import { SITE, SITE_RULES } from "../site"
import { codedPost } from "../site-server"
import { postFromDoc, POST_RULES } from "./post"
import { unfinishedContent, type Unfinished } from "./unfinished"
import { crmCheckOutcome, crmMemberActive, crmSessionStep } from "./crm-link"
import { can, ROLE_CAPS, type Capability, type Role } from "./roles"

/**
 * Visual editor, server side. Shared by both sites (packages/visual-editor).
 *
 * Documents have keys: "page:/path" for a page (coded, built from sections, or a blog post) and "template:<name>" for
 * the shared design of a template used by many pages (each page keeps its own content in its "page:" document).
 *
 * Storage (all on free plans):
 * - Postgres (Neon in production): staff and their CMS permissions, sessions, each document's draft, every saved
 *   version, publish checks, page records, uploaded-file records. Only staff actions touch it.
 * - Workers KV (`VE_PUBLISHED`): the published copy of each document. A visitor's page view reads only this.
 *   Publishing writes it; unpublishing deletes it.
 * - Uploaded images, served from /media/… with long cache headers: R2 (`VE_MEDIA`) when the account has it, otherwise
 *   a Workers KV namespace (`VE_MEDIA_KV`; free plan: 1 GB, 1,000 writes a day, 25 MB per value) so no paid service
 *   or card on file is needed.
 *
 * Access: drafts, previews, checks and every editor action need a signed-in staff session (an HttpOnly cookie with
 * a random token; only its SHA-256 is stored). Permissions are checked here, on the server, for every action.
 */

interface KV {
  get(key: string, type: "json"): Promise<unknown>
  put(key: string, value: string): Promise<void>
  delete(key: string): Promise<void>
}
interface MediaKV {
  getWithMetadata(key: string, type: "stream"): Promise<{ value: ReadableStream | null; metadata: { type?: string } | null }>
  put(key: string, value: ArrayBuffer, options: { metadata: { type: string } }): Promise<void>
  delete(key: string): Promise<void>
}
interface R2Object {
  body: ReadableStream
  httpMetadata?: { contentType?: string }
  httpEtag: string
  size: number
}
interface R2 {
  get(key: string): Promise<R2Object | null>
  put(key: string, value: ArrayBuffer, options: { httpMetadata: { contentType: string } }): Promise<unknown>
  delete(key: string): Promise<void>
}
const bindings = env as unknown as { VE_PUBLISHED?: KV; VE_MEDIA?: R2; VE_MEDIA_KV?: MediaKV }

/** Image storage: R2 if bound, else KV (see the note at the top). */
const mediaStore = {
  configured: () => Boolean(bindings.VE_MEDIA || bindings.VE_MEDIA_KV),
  async put(key: string, bytes: ArrayBuffer, type: string) {
    if (bindings.VE_MEDIA) await bindings.VE_MEDIA.put(key, bytes, { httpMetadata: { contentType: type } })
    else if (bindings.VE_MEDIA_KV) await bindings.VE_MEDIA_KV.put(`media:${key}`, bytes, { metadata: { type } })
    else throw new HttpError(503, "Image storage is not configured.")
  },
  async get(key: string): Promise<{ body: ReadableStream; type?: string; etag?: string } | null> {
    if (bindings.VE_MEDIA) {
      const object = await bindings.VE_MEDIA.get(key)
      return object ? { body: object.body, type: object.httpMetadata?.contentType, etag: object.httpEtag } : null
    }
    if (bindings.VE_MEDIA_KV) {
      const { value, metadata } = await bindings.VE_MEDIA_KV.getWithMetadata(`media:${key}`, "stream")
      // Keys are random and never reused, so the key itself is a stable validator.
      return value ? { body: value, type: metadata?.type, etag: `"${key.replace(/[^a-z0-9]/g, "")}"` } : null
    }
    return null
  },
  async delete(key: string) {
    if (bindings.VE_MEDIA) await bindings.VE_MEDIA.delete(key)
    else await bindings.VE_MEDIA_KV?.delete(`media:${key}`)
  },
}

/* ---------- staff, roles, permissions ---------- */

export { can, ROLE_CAPS, type Capability, type Role }
export interface Staff {
  id: string
  email: string
  name: string
  role: Role
  caps: Capability[]
  via: "password" | "crm"
}
/** @deprecated kept for older call sites */
export const canPublish = (staff: Staff | null) => can(staff, "publish")

const SESSION_COOKIE = "ve_session"
const SESSION_HOURS = 8
/** A publish check is only valid for this long, and only for the exact draft revision it checked. */
const CHECK_VALID_MINUTES = 60
export const CHECKER_VERSION = 8

export class HttpError extends Error {
  status: number
  extra: Record<string, unknown>
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

function publishedStore(): KV {
  if (!bindings.VE_PUBLISHED) throw new HttpError(503, "The live page store (VE_PUBLISHED) is not configured, so nothing was published.")
  return bindings.VE_PUBLISHED
}

function sql() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error("DATABASE_URL is not configured.")
  // Local testing only: a stand-in for Neon in front of a local Postgres.
  if (process.env.NEON_FETCH_ENDPOINT) neonConfig.fetchEndpoint = process.env.NEON_FETCH_ENDPOINT
  return neon(url)
}
export const query = async <T,>(text: string, params: unknown[] = []) => (await sql().query(text, params)) as T[]

/* ---------- passwords and sessions ---------- */

const encoder = new TextEncoder()
export const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
const unb64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
export const sha256 = async (text: string) => b64(await crypto.subtle.digest("SHA-256", encoder.encode(text)))

const PBKDF2_ITERATIONS = 100_000
/** A hash nobody's password matches, checked when there is no account, so every refusal costs the same. */
const DUMMY_HASH = `pbkdf2-sha256$${PBKDF2_ITERATIONS}$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256))
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(await pbkdf2(password, salt, PBKDF2_ITERATIONS))}`
}

async function passwordMatches(password: string, stored: string | null) {
  if (!stored) return false
  const [scheme, iterations, salt, hash] = stored.split("$")
  if (scheme !== "pbkdf2-sha256" || !salt || !hash) return false
  const actual = await pbkdf2(password, unb64(salt), Number(iterations))
  const expected = unb64(hash)
  if (actual.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i]
  return diff === 0
}

type StaffRow = { id: string; email: string; name: string; role: Role; crm_user_id: string | null }
const toStaff = (row: StaffRow, via: Staff["via"]): Staff => ({ id: row.id, email: row.email, name: row.name, role: row.role, caps: ROLE_CAPS[row.role] ?? [], via })

export async function createSession(staffId: string, via: Staff["via"]) {
  const token = b64(crypto.getRandomValues(new Uint8Array(32)))
  await query(`insert into ve_sessions (token_hash, staff_id, expires_at, via) values ($1, $2, now() + make_interval(hours => $3), $4)`, [await sha256(token), staffId, SESSION_HOURS, via])
  return token
}

/**
 * Local password sign-in (kept for testing). The intended production sign-in is through the CRM (`ve/core/sso.ts`),
 * which keeps password checking in one place. Same answer for an unknown email, a wrong password and a locked or
 * disabled account.
 */
export async function signIn(email: string, password: string): Promise<{ token: string; staff: Staff } | null> {
  // The attempt is counted before the password is checked, in one statement, so parallel guesses can't all slip in
  // before the lock: the fifth attempt in a row locks the account for 15 minutes; a correct password resets it.
  const [row] = await query<StaffRow & { password_hash: string | null }>(
    `update ve_staff set failed_count = failed_count + 1,
            locked_until = case when failed_count + 1 >= 5 then now() + interval '15 minutes' else locked_until end
      where lower(email) = lower($1) and active and coalesce(locked_until <= now(), true)
      returning id::text, email, name, role, crm_user_id, password_hash`,
    [email.trim()],
  )
  // Unknown, disabled and locked accounts take as long as a wrong password, so the timing doesn't reveal which exist.
  if (!(await passwordMatches(password, row?.password_hash ?? DUMMY_HASH)) || !row) return null
  await query(`update ve_staff set failed_count = 0, locked_until = null where id = $1`, [row.id])
  return { token: await createSession(row.id, "password"), staff: toStaff(row, "password") }
}

export async function signOut(token: string | undefined) {
  if (token) await query(`delete from ve_sessions where token_hash = $1`, [await sha256(token)])
}

export function sessionCookie(token: string, secure: boolean) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}${secure ? "; Secure" : ""}`
}
export const clearedSessionCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`

function tokenFromCookieHeader(header: string | null) {
  const match = header?.match(/(?:^|;\s*)ve_session=([A-Za-z0-9_-]{20,})/)
  return match?.[1]
}

async function staffForToken(token: string | undefined): Promise<Staff | null> {
  if (!token) return null
  const hash = await sha256(token)
  const [row] = await query<StaffRow & { via: Staff["via"]; checked_ago: number }>(
    `select s.id::text, s.email, s.name, s.role, s.crm_user_id, x.via, extract(epoch from now() - x.crm_checked_at)::float8 as checked_ago
       from ve_sessions x join ve_staff s on s.id = x.staff_id
      where x.token_hash = $1 and x.expires_at > now() and s.active`,
    [hash],
  )
  if (!row) return null
  // Signed in through the CRM: re-checked with the CRM at most once a minute, so deactivating someone there ends their
  // editor access here too. If the CRM can't be reached, a recently checked session carries on for a while.
  if (row.via === "crm" && crmSessionStep(row.checked_ago) === "check") {
    const active = await crmMemberActive(row.crm_user_id)
    if (crmCheckOutcome(active, row.checked_ago) === "end") {
      if (active === false) await query(`delete from ve_sessions where staff_id = $1::uuid and via = 'crm'`, [row.id])
      return null
    }
    if (active === true) await query(`update ve_sessions set crm_checked_at = now() where token_hash = $1`, [hash])
  }
  return toStaff(row, row.via)
}

export const staffForRequest = (request: Request) => staffForToken(tokenFromCookieHeader(request.headers.get("cookie")))
export const tokenForRequest = (request: Request) => tokenFromCookieHeader(request.headers.get("cookie"))

/** For server components (the page itself in edit, check or preview mode). */
export async function staffFromCookies() {
  return staffForToken((await cookies()).get(SESSION_COOKIE)?.value)
}

/* ---------- request guards ---------- */

/** Editor API calls must come from this site's own pages. */
export function assertSameOrigin(request: Request) {
  const origin = request.headers.get("origin")
  if (!origin || origin !== new URL(request.url).origin) throw new HttpError(403, "Requests must come from the editor.")
}

export async function requireStaff(request: Request, cap: Capability | boolean = "edit") {
  const staff = await staffForRequest(request)
  if (!staff) throw new HttpError(401, "Sign in to the editor.")
  const needed: Capability = cap === true ? "publish" : cap === false ? "edit" : cap
  if (!can(staff, needed)) {
    const what = { edit: "edit pages", publish: "publish", pages: "create or delete pages", staff: "manage editor access" }[needed]
    throw new HttpError(403, `Your editor role can't ${what}. Ask an editor admin.`)
  }
  return staff
}

export function errorResponse(error: unknown) {
  if (error instanceof HttpError) return Response.json({ error: error.message, ...error.extra }, { status: error.status })
  if (error instanceof DocError) return Response.json({ error: "Some changes are not allowed.", problems: error.problems }, { status: 422 })
  console.error("[ve]", error)
  return Response.json({ error: "Something went wrong. Nothing was changed." }, { status: 500 })
}

/* ---------- which documents exist ---------- */

export type DocKind = "fixed" | "template" | "composed" | "post"
/**
 * What the site shows at the address when nothing from the editor is published there: its own coded page, its own
 * coded article (posts imported from an existing article), the coded design (a shared template), or nothing at all
 * (pages and posts made in the editor: "page not found").
 */
export type Original = "page" | "article" | "design" | null
/** What visitors get right now: the version published from the editor, the site's original, or "page not found". */
export type VisitorView = "published" | "original" | "missing"
export interface DocInfo {
  key: string
  kind: DocKind
  title: string
  /** Visitor address (pages); templates list the pages that use them. */
  path: string | null
  /** For a page built on a template: the template document key. */
  template?: string
  /** Pages that share this template (template documents). */
  usedBy?: string[]
  /** The site-wide document (header and footer): every page shows it. */
  sitewide?: boolean
  rules: DocRules | undefined
  original: Original
}

const ORIGINAL_OF_KIND: Record<"fixed" | "template", Original> = { fixed: "page", template: "design" }
/** Posts live under the site's post prefix; one imported from a coded article falls back to that article. */
const originalOfPost = (key: string): Original => (codedPost(key.slice(`page:${POSTS}/`.length)) ? "article" : null)

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){0,8}$/
const POST_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){0,24}$/
export const pageKey = (path: string) => `page:${path}`

/** A document key from an API request, checked against what exists. */
export async function docInfo(key: unknown): Promise<DocInfo> {
  if (typeof key !== "string" || key.length > 200) throw new HttpError(400, "Choose a page.")
  const fixed = SITE_RULES.docs[key]
  if (fixed) return { key, ...fixed, rules: fixed.rules, original: ORIGINAL_OF_KIND[fixed.kind] }
  if (key.startsWith("page:")) {
    const [row] = await query<{ kind: DocKind; title: string; template: string | null }>(
      `select kind, title, template from ve_pages where path = $1 and kind in ('composed', 'post') and deleted_at is null`,
      [key],
    )
    if (row) {
      const path = key.slice(5)
      const rules = row.kind === "composed" ? SITE_RULES.composedRules : POST_RULES
      return { key, kind: row.kind, title: row.title, path, rules, template: row.template ?? undefined, original: row.kind === "post" ? originalOfPost(key) : null }
    }
  }
  throw new HttpError(400, "This page is not set up for the editor.")
}

export async function listDocs() {
  const extra = await query<{ path: string; kind: DocKind; title: string; published_at: string | null; draft_rev: number; published_rev: number | null }>(
    `select path, kind, title, published_at, draft_rev, published_rev from ve_pages where kind in ('composed', 'post') and deleted_at is null order by kind, title`,
  )
  const states = await query<{ path: string; draft_rev: number; published_rev: number | null; published_at: string | null }>(
    `select path, draft_rev, published_rev, published_at from ve_pages`,
  )
  const state = new Map(states.map((s) => [s.path, s]))
  const fixed = Object.entries(SITE_RULES.docs).map(([key, info]) => {
    const original = ORIGINAL_OF_KIND[info.kind]
    return { key, kind: info.kind, title: info.title, path: info.path, group: info.group ?? (info.kind === "template" ? "Shared templates" : "Pages"), original, ...stateOf(state.get(key), original) }
  })
  const made = extra.map((r) => {
    const original = r.kind === "post" ? originalOfPost(r.path) : null
    return { key: r.path, kind: r.kind, title: r.title, path: r.path.slice(5), group: r.kind === "post" ? "Blog posts" : "New pages", original, ...stateOf(r, original) }
  })
  return [...fixed, ...made]
}

/**
 * The list's state per document, from the database (one query for every document; the open page reads the live store
 * itself, see pageState). `shows`: what visitors get at the address now.
 */
function stateOf(row: { draft_rev: number; published_rev: number | null } | undefined, original: Original) {
  const shows: VisitorView = row && row.published_rev !== null ? "published" : original ? "original" : "missing"
  if (!row || row.draft_rev === 0) return { status: "untouched" as const, shows }
  if (row.published_rev === null) return { status: "draft" as const, shows }
  return { status: row.published_rev === row.draft_rev ? ("live" as const) : ("changed" as const), shows }
}

/* ---------- drafts, publishing, history ---------- */

export interface PageState {
  key: string
  kind: DocKind
  title: string
  path: string | null
  template?: string
  usedBy?: string[]
  sitewide?: boolean
  draft: PageDoc
  rev: number
  draftUpdatedAt: string | null
  draftUpdatedBy: string | null
  publishedRev: number | null
  publishedAt: string | null
  publishedBy: string | null
  published: PageDoc | null
  check: { rev: number; blocking: number; warnings: number; at: string; by: string | null; fresh: boolean } | null
  /** The other half of a template pairing, as visitors see it: the template's design for a page built on one, or the
   * sample page's own content for a template. The editor shows the edited document over it. */
  companion: PageDoc | null
  /** Edits in the stored draft that the current rules no longer allow (dropped) or that need fixing before saving. */
  draftNotes: { removed: string[]; problems: string[] }
  /** What the site shows here without a published version (see Original). */
  original: Original
  /**
   * What visitors get at this address right now, read from the live store visitors are served from (not from the
   * database's record of it). `recordMatches` is false if the two disagree (a publish that half failed).
   */
  visitor: { shows: VisitorView; recordMatches: boolean }
  /** Template words still in the saved draft (unfinished.ts). Sample text blocks publishing; starter words need a confirmation. */
  unfinished: Unfinished[]
}

export async function pageState(info: DocInfo): Promise<PageState> {
  const [row] = await query<{
    draft: PageDoc
    draft_rev: number
    draft_updated_at: string | null
    draft_by: string | null
    published: PageDoc | null
    published_rev: number | null
    published_at: string | null
    published_by: string | null
  }>(
    `select p.draft, p.draft_rev, p.draft_updated_at, d.name as draft_by, p.published, p.published_rev, p.published_at, u.name as published_by
       from ve_pages p left join ve_staff d on d.id = p.draft_updated_by left join ve_staff u on u.id = p.published_by
      where p.path = $1`,
    [info.key],
  )
  const rev = row?.draft_rev ?? 0
  const draft = conformed(row?.draft, info.rules)
  const inStore = await liveCopyExists(info.key)
  const shows: VisitorView = inStore ? "published" : info.original ? "original" : "missing"
  const [check] = await query<{ rev: number; blocking: number; warnings: number; checked_at: string; by: string | null; fresh: boolean }>(
    `select c.rev, c.blocking, c.warnings, c.checked_at, s.name as by,
            (c.checked_at > now() - make_interval(mins => $3) and c.checker_version = $4) as fresh
       from ve_checks c join ve_staff s on s.id = c.checked_by
      where c.doc_key = $1 and c.rev = $2 and s.role in ('publisher', 'admin') order by c.id desc limit 1`,
    [info.key, rev, CHECK_VALID_MINUTES, CHECKER_VERSION],
  )
  return {
    key: info.key,
    kind: info.kind,
    title: info.title,
    path: info.path,
    template: info.template,
    usedBy: info.usedBy,
    sitewide: info.sitewide,
    draft: draft.doc,
    rev,
    draftUpdatedAt: row?.draft_updated_at ?? null,
    draftUpdatedBy: row?.draft_by ?? null,
    publishedRev: row?.published_rev ?? null,
    publishedAt: row?.published_at ?? null,
    publishedBy: row?.published_by ?? null,
    published: row?.published ? conformed(row.published, info.rules).doc : null,
    check: check ? { rev: check.rev, blocking: check.blocking, warnings: check.warnings, at: check.checked_at, by: check.by, fresh: check.fresh } : null,
    draftNotes: { removed: draft.removed, problems: draft.problems },
    original: info.original,
    visitor: { shows, recordMatches: inStore === (row?.published_rev != null) },
    unfinished: unfinishedContent(info.kind, draft.doc, SITE_RULES.site, info.rules),
    companion: info.template ? await publishedDoc(`template:${info.template}`) : info.kind === "template" && info.path ? await publishedDoc(pageKey(info.path)) : null,
  }
}

/** A stored document under the current rules (see conformDoc). Unreadable documents become empty, never an error. */
function conformed(stored: unknown, rules: DocRules | undefined): { doc: PageDoc; removed: string[]; problems: string[] } {
  if (!stored) return { doc: emptyDoc(), removed: [], problems: [] }
  try {
    return conformDoc(stored, SITE_RULES.site, rules)
  } catch (error) {
    console.error("[ve] stored document unreadable", error)
    return { doc: emptyDoc(), removed: [], problems: error instanceof DocError ? error.problems : ["The stored document could not be read."] }
  }
}

const conflict = (state: PageState) =>
  new HttpError(409, "Someone else saved this page since you opened it. Reload to see their changes.", { rev: state.rev })

/** Save the draft (validated against the site's rules for this document). `expectedRev` stops silent overwrites. */
export async function saveDraft(staff: Staff, info: DocInfo, input: unknown, expectedRev: number, kind: "draft" | "restored" = "draft", note: string | null = null) {
  const doc = validateDoc(input, SITE_RULES.site, info.rules)
  const rows = await query<{ draft_rev: number }>(
    `insert into ve_pages (path, kind, title, draft, draft_rev, draft_updated_at, draft_updated_by) values ($1, $2, $3, $4::jsonb, 1, now(), $5)
     on conflict (path) do update set draft = excluded.draft, draft_rev = ve_pages.draft_rev + 1, draft_updated_at = now(),
            draft_updated_by = excluded.draft_updated_by
      where ve_pages.draft_rev = $6
     returning draft_rev`,
    [info.key, info.kind, info.title, JSON.stringify(doc), staff.id, expectedRev],
  )
  if (!rows[0]) throw conflict(await pageState(info))
  await query(`insert into ve_versions (path, kind, doc, rev, created_by, note) values ($1, $2, $3::jsonb, $4, $5, $6)`, [
    info.key,
    kind,
    JSON.stringify(doc),
    rows[0].draft_rev,
    staff.id,
    note,
  ])
  return pageState(info)
}

/**
 * Record the result of the publishing checks the editor ran (desktop, tablet and mobile). The checks need a real
 * browser layout, so they run in the editor; the server then refuses to publish any revision without a passing
 * result, and re-runs the rule checks itself.
 */
export async function recordCheck(staff: Staff, info: DocInfo, rev: number, report: unknown) {
  const r = report as { version?: unknown; devices?: unknown; issues?: unknown }
  if (r?.version !== CHECKER_VERSION || !Array.isArray(r.issues) || !Array.isArray(r.devices)) throw new HttpError(400, "Run the checks again (the checker was updated).")
  const issues = r.issues as { severity?: unknown }[]
  const blocking = issues.filter((i) => i?.severity === "block").length
  // A stored report keeps only examples of the coded design's own problems (editor/checker.ts reportForRecord).
  const omitted = Number.isInteger((r as { preexistingOmitted?: unknown }).preexistingOmitted) ? Math.max(0, (r as { preexistingOmitted: number }).preexistingOmitted) : 0
  const warnings = issues.filter((i) => i?.severity === "warn").length + omitted
  const devices = (r.devices as unknown[]).filter((d) => typeof d === "string")
  if (!["desktop", "tablet", "mobile"].every((d) => devices.includes(d))) throw new HttpError(400, "Checks must cover desktop, tablet and mobile.")
  const state = await pageState(info)
  if (state.rev !== rev) throw conflict(state)
  const body = JSON.stringify(report)
  if (body.length > 200_000) throw new HttpError(413, "The check report is too large.")
  await query(
    `insert into ve_checks (doc_key, rev, blocking, warnings, report, checked_by, checker_version) values ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
    [info.key, rev, blocking, warnings, body, staff.id, CHECKER_VERSION],
  )
  return pageState(info)
}

/** Whether the live store holds a published copy of this document (what a visitor's page view reads). */
async function liveCopyExists(key: string): Promise<boolean> {
  try {
    return Boolean(((await bindings.VE_PUBLISHED?.get(key, "json")) as { doc?: unknown } | null)?.doc)
  } catch {
    return false
  }
}

/**
 * Publish the saved draft: refused unless the exact revision passed the checks and has no template text left.
 * `keep`: the starter wording staff confirmed on purpose (keys of unfinished findings); recorded with the version.
 */
export async function publish(staff: Staff, info: DocInfo, expectedRev: number, keep: unknown = []) {
  const store = publishedStore()
  const state = await pageState(info)
  if (state.rev === 0) throw new HttpError(409, "Save a draft before publishing.")
  if (state.rev !== expectedRev) throw conflict(state)
  // Template text first: it is the reason most worth knowing, whatever the layout checks say.
  const kept = Array.isArray(keep) ? keep.filter((k): k is string => typeof k === "string" && k.length <= 400).slice(0, 200) : []
  const samples = state.unfinished.filter((u) => u.level === "sample")
  if (samples.length) {
    throw new HttpError(409, `This draft still has ${samples.length} piece${samples.length === 1 ? "" : "s"} of template text (for example ${samples[0].where}: “${samples[0].text}”). Replace ${samples.length === 1 ? "it" : "them"} with real content, then publish.`, { unfinished: state.unfinished })
  }
  if (!state.check || state.check.rev !== state.rev || !state.check.fresh) {
    throw new HttpError(409, "Run the publishing checks on this draft first (Review & publish).", { needsCheck: true })
  }
  if (state.check.blocking > 0) {
    throw new HttpError(409, `This draft has ${state.check.blocking} problem${state.check.blocking === 1 ? "" : "s"} that would break the page. Fix them, then check again.`, { blocked: true })
  }
  const unconfirmed = state.unfinished.filter((u) => u.level === "starter" && !kept.includes(u.key))
  if (unconfirmed.length) {
    throw new HttpError(409, `Confirm or change the starting wording first: ${unconfirmed.map((u) => `${u.where} (“${u.text}”)`).join("; ")}.`, { unfinished: state.unfinished, needsConfirm: true })
  }
  const confirmed = state.unfinished.filter((u) => u.level === "starter")
  const note = confirmed.length ? `Kept starting wording on purpose: ${confirmed.map((u) => `${u.where} “${u.text}”`).join("; ")}`.slice(0, 1000) : null
  const doc = validateDoc(state.draft, SITE_RULES.site, info.rules)
  // Only the revision that was checked: if someone saved a newer draft meanwhile, nothing is published.
  const marked = await query<{ path: string }>(
    `update ve_pages set published = $2::jsonb, published_rev = $4, published_at = now(), published_by = $3 where path = $1 and draft_rev = $4 returning path`,
    [info.key, JSON.stringify(doc), staff.id, state.rev],
  )
  if (!marked.length) throw conflict(await pageState(info))
  await query(`insert into ve_versions (path, kind, doc, rev, created_by, note) values ($1, 'published', $2::jsonb, $3, $4, $5)`, [info.key, JSON.stringify(doc), state.rev, staff.id, note])
  await store.put(info.key, JSON.stringify({ doc, rev: state.rev, at: new Date().toISOString() }))
  if (info.kind === "post") await writePostIndex()
  await bumpContentVersion()
  return pageState(info)
}

/**
 * Take the published version off the live site. What visitors get afterwards depends on the address (see Original):
 * coded pages and imported articles show the site's own version again; pages and posts made in the editor go offline.
 */
export async function unpublish(staff: Staff, info: DocInfo) {
  const store = publishedStore()
  // The live copy goes first: if that fails, the records still say "published" and staff can try again.
  await store.delete(info.key)
  await query(`update ve_pages set published = null, published_rev = null, published_at = null, published_by = null where path = $1`, [info.key])
  await query(
    `insert into ve_versions (path, kind, doc, rev, created_by) select $1, 'unpublished', null, coalesce((select draft_rev from ve_pages where path = $1), 0), $2
      where exists (select 1 from ve_pages where path = $1)`,
    [info.key, staff.id],
  )
  if (info.kind === "post") await writePostIndex()
  await bumpContentVersion()
  return pageState(info)
}

/**
 * Visitors' cached pages (page-cache.ts) carry the site's content version in their key: a new one after every publish
 * and unpublish, so no cached page outlives the change.
 */
async function bumpContentVersion() {
  await bindings.VE_PUBLISHED?.put("ve:version", `${Date.now()}`)
}

/* ---------- posts ---------- */

/** Where this site's blog posts live ("/blog" or "/blogs"). */
export const POSTS: string = (SITE_RULES as { postPrefix?: string }).postPrefix ?? "/blog"

export interface PostSummary {
  slug: string
  title: string
  summary: string
  category: string
  date: string
  image: { src: string; alt: string } | null
}

const POST_INDEX = "index:posts"

/**
 * The published posts made or edited in the editor, as one small KV entry the blog list reads (one read per visit).
 * Rewritten whenever a post is published or unpublished.
 */
async function writePostIndex() {
  const rows = await query<{ path: string; published: PageDoc }>(`select path, published from ve_pages where kind = 'post' and published is not null and deleted_at is null`)
  const posts: PostSummary[] = rows.map((row) => {
    const post = postFromDoc(conformDoc(row.published, SITE_RULES.site, POST_RULES).doc)
    return { slug: row.path.slice(`page:${POSTS}/`.length), title: post.title, summary: post.summary, category: post.category, date: post.date, image: post.image }
  })
  posts.sort((a, b) => b.date.localeCompare(a.date))
  await publishedStore().put(POST_INDEX, JSON.stringify(posts))
}

/** Published editor posts for the blog list (newest first). Empty if none, or if the store can't be read. */
export async function publishedPosts(): Promise<PostSummary[]> {
  try {
    return ((await bindings.VE_PUBLISHED?.get(POST_INDEX, "json")) as PostSummary[] | null) ?? []
  } catch {
    return []
  }
}

export async function versions(info: DocInfo) {
  return query<{ id: string; kind: string; rev: number; created_at: string; by: string | null; note: string | null; has_doc: boolean }>(
    `select v.id::text, v.kind, v.rev, v.created_at, s.name as by, v.note, v.doc is not null as has_doc
       from ve_versions v left join ve_staff s on s.id = v.created_by
      where v.path = $1 order by v.id desc limit 200`,
    [info.key],
  )
}

/** Copy an earlier version into the draft. It must pass the checks before it can be published. */
export async function restore(staff: Staff, info: DocInfo, versionId: string, expectedRev: number) {
  const [version] = await query<{ doc: PageDoc | null }>(`select doc from ve_versions where id = $1 and path = $2`, [versionId, info.key])
  if (!version?.doc) throw new HttpError(404, "That version has no content to restore.")
  // Restored under the current rules: edits on elements that have since been locked are left out.
  return saveDraft(staff, info, conformed(upgradeDoc(version.doc), info.rules).doc, expectedRev, "restored", `Restored version #${versionId}`)
}

/* ---------- pages built from the section library, and blog posts ---------- */

/**
 * A new page from the section library, or a new blog post. `initial` is a post's first content (an imported article):
 * it becomes version 1, which the publishing checks treat as that post's original.
 */
export async function createDoc(staff: Staff, kind: "composed" | "post", title: unknown, slug: unknown, sections: SectionRef[] = [], initial?: unknown) {
  const longest = kind === "post" ? 140 : 90
  if (typeof title !== "string" || title.trim().length < 3 || title.length > longest) throw new HttpError(400, `Give the ${kind === "post" ? "post" : "page"} a title of 3 to ${longest} characters.`)
  // Posts keep the long addresses existing articles already have (search engines know them).
  const slugOk = typeof slug === "string" && (kind === "post" ? POST_SLUG.test(slug) && slug.length <= 140 : SLUG.test(slug))
  if (!slugOk) throw new HttpError(400, "The web address can use lowercase letters, numbers and single hyphens, like summer-offer.")
  const path = kind === "post" ? `${POSTS}/${slug}` : `${SITE_RULES.composedPrefix}/${slug}`
  const reserved = kind === "composed" && SITE_RULES.reservedPaths.some((p) => path === p || path.startsWith(`${p}/`))
  if (reserved || SITE_RULES.docs[pageKey(path)]) throw new HttpError(409, "That address is already used by the site.")
  // An article in the site's code already answers at this address (importing one passes its content as `initial`).
  if (kind === "post" && initial === undefined && codedPost(slug as string)) throw new HttpError(409, "An article with that address is already on the site. Find it under Blog posts to edit it, or choose another address.")
  const key = pageKey(path)
  const [existing] = await query<{ path: string }>(`select path from ve_pages where path = $1`, [key])
  if (existing) throw new HttpError(409, "A page with that address already exists (it may be in the bin).")
  const doc = validateDoc(kind === "post" ? (initial ?? { v: 2, elements: {} }) : { v: 2, elements: {}, sections }, SITE_RULES.site, kind === "composed" ? SITE_RULES.composedRules : POST_RULES)
  await query(
    `insert into ve_pages (path, kind, title, draft, draft_rev, draft_updated_at, draft_updated_by, created_by) values ($1, $2, $3, $4::jsonb, 1, now(), $5, $5)`,
    [key, kind, title.trim(), JSON.stringify(doc), staff.id],
  )
  await query(`insert into ve_versions (path, kind, doc, rev, created_by, note) values ($1, 'draft', $2::jsonb, 1, $3, $4)`, [key, JSON.stringify(doc), staff.id, initial ? "Imported" : "Page created"])
  return docInfo(key)
}

/** Remove a built page or post. Live pages must be unpublished first, so nothing disappears by accident. */
export async function deleteDoc(staff: Staff, info: DocInfo) {
  if (info.kind !== "composed" && info.kind !== "post") throw new HttpError(400, "Only pages and posts made in the editor can be deleted.")
  const state = await pageState(info)
  if (state.publishedRev !== null || (await liveCopyExists(info.key))) throw new HttpError(409, "Unpublish this page before deleting it.")
  await query(`update ve_pages set deleted_at = now(), draft_updated_by = $2 where path = $1`, [info.key, staff.id])
}

/* ---------- what a page renders ---------- */

/** Published document for visitors: one KV read, no database. Null (the coded page) if nothing is published. */
export async function publishedDoc(key: string): Promise<PageDoc | null> {
  try {
    const stored = (await bindings.VE_PUBLISHED?.get(key, "json")) as { doc?: PageDoc } | null
    return stored?.doc ? conformDoc(stored.doc, SITE_RULES.site, (await safeRules(key)) ?? undefined).doc : null
  } catch (error) {
    // A broken or unreadable published copy must never take the page down: show the coded page instead.
    console.error("[ve] published document unreadable", key, error)
    return null
  }
}

async function safeRules(key: string) {
  const fixed = SITE_RULES.docs[key]
  if (fixed) return fixed.rules
  if (key.startsWith(`page:${SITE_RULES.composedPrefix}/`)) return SITE_RULES.composedRules
  if (key.startsWith(`page:${POSTS}/`)) return POST_RULES
  return undefined
}

type Params = Record<string, string | string[] | undefined> | undefined
export type RenderMode = "live" | "edit" | "base" | "check-draft" | "check-live" | "check-base"

/**
 * The document a page renders:
 * - visitors (and anyone without a staff session): the published copy;
 * - `?ve=edit` / `?ve=preview`: the saved draft (staff only);
 * - `?ve=base`: no edits at all (the editor reads original content from it);
 * - `?ve=check&src=draft|live|base`: the draft, the live version or the coded page with no edits, with animations
 *   settled, for the publishing checks and the review.
 */
export async function docForKey(key: string, searchParams: Params): Promise<{ doc: PageDoc | null; mode: RenderMode }> {
  const requested = searchParams?.ve
  if (typeof requested === "string" && ["edit", "preview", "base", "check"].includes(requested)) {
    const staff = await staffFromCookies().catch(() => null)
    if (staff) {
      if (requested === "base") return { doc: await baseDoc(key), mode: "base" }
      if (requested === "check" && searchParams?.src === "live") return { doc: await publishedDoc(key), mode: "check-live" }
      if (requested === "check" && searchParams?.src === "base") return { doc: await baseDoc(key), mode: "check-base" }
      const [row] = await query<{ draft: PageDoc }>(`select draft from ve_pages where path = $1`, [key])
      return { doc: conformed(row?.draft, (await safeRules(key)) ?? undefined).doc, mode: requested === "check" ? "check-draft" : "edit" }
    }
  }
  return { doc: await publishedDoc(key), mode: "live" }
}

/**
 * The design before any staff edits, which the publishing checks compare a draft with. A coded page: the page itself
 * (no document). A page built from the library: the same sections with their library defaults. A blog post: its first
 * version (the imported article, or a new post's starting layout), rendered by the same post design.
 */
async function baseDoc(key: string): Promise<PageDoc | null> {
  if (key.startsWith(`page:${SITE_RULES.composedPrefix}/`)) {
    const [row] = await query<{ draft: PageDoc }>(`select draft from ve_pages where path = $1`, [key])
    const draft = conformed(row?.draft, (await safeRules(key)) ?? undefined).doc
    return { v: 2, elements: {}, sections: draft.sections }
  }
  if (key.startsWith(`page:${POSTS}/`)) {
    const [first] = await query<{ doc: PageDoc }>(`select doc from ve_versions where path = $1 and doc is not null order by id asc limit 1`, [key])
    return first ? conformed(first.doc, POST_RULES).doc : emptyDoc()
  }
  return null
}

/** Shorthand for coded pages: the document for a visitor path. */
export const docForPage = async (path: string, searchParams: Params) => {
  const { doc, mode } = await docForKey(pageKey(path), searchParams)
  return { doc, editing: mode !== "live", mode }
}

/** Only the search and sharing fields staff set, to lay over a coded page's own metadata. */
export function seoOverrides(doc: PageDoc | null) {
  const seo = doc?.seo
  return {
    ...(seo?.title ? { title: seo.title } : {}),
    ...(seo?.description ? { description: seo.description } : {}),
    ...(seo?.image ? { openGraph: { images: [seo.image] } } : {}),
    ...(seo?.noindex ? { robots: { index: false, follow: false } } : {}),
  }
}

/** Page title and description from the published (or, for staff previews, draft) SEO fields. */
export function seoMetadata(doc: PageDoc | null, fallback: { title: string; description?: string }) {
  const seo = doc?.seo
  return {
    title: seo?.title || fallback.title,
    description: seo?.description || fallback.description,
    ...(seo?.image ? { openGraph: { images: [seo.image] } } : {}),
    ...(seo?.noindex ? { robots: { index: false, follow: false } } : {}),
  }
}

/* ---------- media ---------- */

const IMAGE_TYPES: Record<string, { ext: string; magic: (b: Uint8Array) => boolean }> = {
  "image/jpeg": { ext: "jpg", magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  "image/png": { ext: "png", magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  "image/webp": { ext: "webp", magic: (b) => b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50 },
  "image/gif": { ext: "gif", magic: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 },
}
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024

/** Stores an image (R2 or KV). SVG is not accepted (it can carry scripts). */
export async function storeImage(staff: Staff, file: File, alt = "", size?: { width?: number; height?: number }) {
  if (!mediaStore.configured()) throw new HttpError(503, "Image storage is not configured.")
  const type = IMAGE_TYPES[file.type]
  if (!type) throw new HttpError(415, "Upload a JPEG, PNG, WebP or GIF image.")
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "Images must be 5 MB or smaller.")
  const bytes = await file.arrayBuffer()
  if (!type.magic(new Uint8Array(bytes.slice(0, 16)))) throw new HttpError(415, "That file is not the image type it claims to be.")
  const stem = file.name.toLowerCase().replace(/\.[a-z0-9]+$/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image"
  const key = `${SITE.key}/${new Date().toISOString().slice(0, 7)}/${b64(crypto.getRandomValues(new Uint8Array(6))).toLowerCase().replace(/[^a-z0-9]/g, "x")}-${stem}.${type.ext}`
  await mediaStore.put(key, bytes, file.type)
  await query(`insert into ve_media (key, filename, content_type, bytes, uploaded_by, alt, width, height) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [
    key,
    file.name.slice(0, 200),
    file.type,
    file.size,
    staff.id,
    alt.slice(0, 300),
    size?.width && size.width < 20000 ? Math.round(size.width) : null,
    size?.height && size.height < 20000 ? Math.round(size.height) : null,
  ])
  return `/media/${key}`
}

/** Every uploaded image with where it is used (drafts and live copies). */
export async function listMedia() {
  const media = await query<{ key: string; filename: string; bytes: number; alt: string; width: number | null; height: number | null; created_at: string; by: string | null }>(
    `select m.key, m.filename, m.bytes, coalesce(m.alt, '') as alt, m.width, m.height, m.created_at, s.name as by
       from ve_media m left join ve_staff s on s.id = m.uploaded_by where m.deleted_at is null order by m.created_at desc limit 500`,
  )
  const docs = await usageTexts()
  return media.map((m) => {
    const src = `/media/${m.key}`
    const usedIn = docs.filter((d) => d.text.includes(src)).map((d) => ({ key: d.path, title: d.title ?? d.path }))
    return { ...m, src, usedIn }
  })
}

/** Each page's draft and live copy as one string (built once, not once per image). */
async function usageTexts() {
  const docs = await query<{ path: string; title: string | null; draft: unknown; published: unknown }>(`select path, title, draft, published from ve_pages where deleted_at is null`)
  return docs.map((d) => ({ path: d.path, title: d.title, text: JSON.stringify(d.draft) + JSON.stringify(d.published ?? null) }))
}

export async function updateMediaAlt(key: unknown, alt: unknown) {
  if (typeof key !== "string" || typeof alt !== "string" || alt.length > 300) throw new HttpError(400, "Alt text of up to 300 characters.")
  await query(`update ve_media set alt = $2 where key = $1`, [key, alt])
}

/** Delete an image only when no draft or live page uses it. */
export async function deleteMedia(key: unknown) {
  if (typeof key !== "string") throw new HttpError(400, "Choose an image.")
  const [item] = await query<{ key: string }>(`select key from ve_media where key = $1 and deleted_at is null`, [key])
  if (!item) throw new HttpError(404, "That image doesn't exist.")
  const src = `/media/${key}`
  const usedIn = (await usageTexts()).filter((d) => d.text.includes(src))
  if (usedIn.length) throw new HttpError(409, `This image is used on ${usedIn.map((u) => u.title ?? u.path).join(", ")}. Replace it there first.`)
  // Saved versions can be restored, so an image an older version uses stays too.
  const [inHistory] = await query<{ path: string }>(`select path from ve_versions where doc::text like '%' || $1 || '%' limit 1`, [src])
  if (inHistory) throw new HttpError(409, `An earlier saved version of ${inHistory.path.replace(/^page:/, "")} uses this image, and could be restored. It can't be deleted.`)
  await mediaStore.delete(key)
  await query(`update ve_media set deleted_at = now() where key = $1`, [key])
}

export async function mediaResponse(key: string) {
  if (!/^[a-z0-9][a-z0-9/._-]{0,160}$/.test(key) || key.includes("..")) return new Response("Not found", { status: 404 })
  const object = await mediaStore.get(key)
  if (!object) return new Response("Not found", { status: 404 })
  return new Response(object.body, {
    headers: {
      "content-type": object.type && IMAGE_TYPES[object.type] ? object.type : "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      ...(object.etag ? { etag: object.etag } : {}),
      "x-content-type-options": "nosniff",
    },
  })
}

/* ---------- editor access (staff admins) ---------- */

export async function listStaff() {
  return query<{ id: string; email: string; name: string; role: Role; active: boolean; crm_user_id: string | null; has_password: boolean }>(
    // `hidden` rows are a Founder's break-glass account (set only in the database); they never appear in the Access list.
    `select id::text, email, name, role, active, crm_user_id, password_hash is not null as has_password from ve_staff where not hidden order by name`,
  )
}

/** Grant or change CMS access for a CRM staff member (by email). Only editor admins can; nobody can demote themself. */
export async function setStaffAccess(actor: Staff, email: unknown, name: unknown, role: unknown, active: unknown) {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter the person's CRM email address.")
  if (role !== "editor" && role !== "publisher" && role !== "admin") throw new HttpError(400, "Choose editor, publisher or admin.")
  const [self] = await query<{ id: string }>(`select id::text from ve_staff where lower(email) = lower($1)`, [email])
  // A hidden break-glass account (set only in the database) can't be changed through the editor's Access screen.
  const [hidden] = await query<{ one: number }>(`select 1 as one from ve_staff where lower(email) = lower($1) and hidden`, [email])
  if (hidden) throw new HttpError(404, "No editor account with that email.")
  if (self?.id === actor.id && (role !== "admin" || active === false)) throw new HttpError(400, "You can't remove your own admin access.")
  await query(
    `insert into ve_staff (email, name, role, active) values ($1, $2, $3, $4)
     on conflict (lower(email)) do update set role = excluded.role, active = excluded.active, name = coalesce(nullif(excluded.name, ''), ve_staff.name)`,
    [email.trim().toLowerCase(), typeof name === "string" ? name.trim().slice(0, 80) : "", role, active !== false],
  )
  if (active === false) await query(`delete from ve_sessions where staff_id = (select id from ve_staff where lower(email) = lower($1))`, [email])
}
