/**
 * Visitor page cache, so a page view usually costs no rendering CPU (Workers Free allows 10 ms of CPU per request;
 * rendering a page takes 20–200 ms). Each site's Worker entry (worker.ts) wraps vinext's handler with this.
 *
 * - Only plain visitor page loads are cached: GET, no editor session cookie, no query string other than ad-tracking
 *   parameters, none of vinext's navigation headers (RSC and friends), and only 200 HTML answers without cookies.
 *   The editor, previews, checks, APIs, uploaded images and client-side navigations always render.
 * - The key holds the site's content version (`ve:version` in VE_PUBLISHED). Every publish or unpublish changes it
 *   (server.ts), so a cached page is never older than what KV itself serves (KV reads may lag up to about a minute).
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
  const id = `${key}?ve-cache=${encodeURIComponent(`${await contentVersion(env.VE_PUBLISHED)}.${build}`)}`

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
