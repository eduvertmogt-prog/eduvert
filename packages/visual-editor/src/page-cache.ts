/**
 * Visitor page cache, so a page view usually costs no rendering CPU (Workers Free allows 10 ms of CPU per request;
 * rendering a page takes 20–200 ms). Each site's Worker entry (worker.ts) wraps vinext's handler with this.
 *
 * - Only plain visitor page loads are cached: GET, no editor session cookie, no query string other than ad-tracking
 *   parameters, none of vinext's navigation headers (RSC and friends), and only 200 HTML answers without cookies.
 *   The editor, previews, checks, APIs, uploaded images and client-side navigations always render.
 * - The key holds the site's content version (`ve:version` in VE_PUBLISHED, the time of the last publish or unpublish;
 *   server.ts). Right after a change, KV's copies can disagree for up to a minute (a new version next to an old page
 *   document), so for SETTLE_MS after a change pages are rendered but not stored; after that a render is always current.
 *   A change therefore reaches visitors as fast as KV itself (about a minute), and a stale page is never kept.
 * - Two layers: this isolate's memory (works everywhere, including workers.dev) and, on a custom domain, the data
 *   centre's Cache API (shared by every isolate there). The build id is in the key, so a deploy starts afresh.
 */

interface KVRead {
  get(key: string): Promise<string | null>
}
interface Ctx {
  waitUntil(promise: Promise<unknown>): void
}

const NAVIGATION_HEADERS = ["rsc", "next-router-state-tree", "next-router-prefetch", "next-router-segment-prefetch", "next-url"]
const TRACKING = /^(utm_[a-z]+|gclid|gbraid|wbraid|fbclid|msclkid)$/
const NEVER = /^\/(edit|api|media|_next|admin|cdn-cgi)(\/|$)/
const MAX_ENTRIES = 60
const MAX_BYTES = 1_500_000
const VERSION_MEMO_MS = 5_000
/** Longer than KV's 60 s edge cache, so a page rendered after this can't hold an older document. */
export const SETTLE_MS = 75_000

/** Whether pages rendered at `now` under this content version may be stored. Exported for tests. */
export function versionSettled(version: string, now: number): boolean {
  return !/^\d{12,14}$/.test(version) || now - Number(version) > SETTLE_MS
}

/** The cache key for a request, or null when this request must always render. Exported for tests. */
export function pageCacheKey(request: Request): string | null {
  if (request.method !== "GET") return null
  const url = new URL(request.url)
  if (NEVER.test(url.pathname)) return null
  for (const name of request.headers.keys()) if (NAVIGATION_HEADERS.includes(name) || name.startsWith("x-vinext-")) return null
  if (/(?:^|;\s*)ve_session=/.test(request.headers.get("cookie") ?? "")) return null
  for (const name of url.searchParams.keys()) if (!TRACKING.test(name)) return null
  return `${url.origin}${url.pathname}`
}

const memory = new Map<string, { body: ArrayBuffer; status: number; headers: [string, string][] }>()
let version: { value: string; at: number } | null = null

async function contentVersion(kv: KVRead | undefined): Promise<string> {
  if (version && Date.now() - version.at < VERSION_MEMO_MS) return version.value
  const value = (await kv?.get("ve:version").catch(() => null)) ?? "0"
  version = { value, at: Date.now() }
  return value
}

const fromEntry = (entry: { body: ArrayBuffer; status: number; headers: [string, string][] }, how: string) => {
  const headers = new Headers(entry.headers)
  headers.set("x-ve-cache", how)
  return new Response(entry.body, { status: entry.status, headers })
}

export async function withPageCache(
  request: Request,
  env: { VE_PUBLISHED?: KVRead },
  ctx: Ctx,
  render: (request: Request) => Promise<Response>,
  build: string,
): Promise<Response> {
  const key = pageCacheKey(request)
  if (!key) return render(request)
  const current = await contentVersion(env.VE_PUBLISHED)
  if (!versionSettled(current, Date.now())) {
    const fresh = await render(request)
    const headers = new Headers(fresh.headers)
    headers.set("x-ve-cache", "settling")
    return new Response(fresh.body, { status: fresh.status, statusText: fresh.statusText, headers })
  }
  const id = `${key}?ve-cache=${encodeURIComponent(`${current}.${build}`)}`

  const remembered = memory.get(id)
  if (remembered) {
    memory.delete(id)
    memory.set(id, remembered) // most recently used last
    return fromEntry(remembered, "memory")
  }
  const shared = (globalThis as { caches?: { default?: Cache } }).caches?.default
  const stored = await shared?.match(id).catch(() => undefined)
  if (stored) {
    const entry = { body: await stored.arrayBuffer(), status: stored.status, headers: [...stored.headers].filter(([name]) => name !== "cache-control") as [string, string][] }
    remember(id, entry)
    return fromEntry(entry, "edge")
  }

  const response = await render(request)
  if (response.status !== 200 || !(response.headers.get("content-type") ?? "").startsWith("text/html") || response.headers.has("set-cookie")) return response
  const body = await response.arrayBuffer()
  const entry = { body, status: 200, headers: [...response.headers] as [string, string][] }
  if (body.byteLength <= MAX_BYTES) {
    remember(id, entry)
    if (shared) {
      const copy = new Headers(entry.headers)
      copy.set("cache-control", "public, max-age=86400") // the version in the key retires it, not the age
      ctx.waitUntil(shared.put(id, new Response(body, { status: 200, headers: copy })).catch(() => undefined))
    }
  }
  return fromEntry(entry, "rendered")
}

function remember(id: string, entry: { body: ArrayBuffer; status: number; headers: [string, string][] }) {
  memory.set(id, entry)
  while (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value as string)
}
