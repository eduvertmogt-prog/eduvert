// Where the two vinext sites live for preview links and publish webhooks.
// PoC defaults point at local dev servers; nothing here references production hosts.
export type SiteKey = 'dm' | 'sa'

export const siteURL: Record<SiteKey, string> = {
  dm: process.env.DM_SITE_URL || 'http://localhost:4173',
  sa: process.env.SA_SITE_URL || 'http://localhost:4174',
}

/**
 * Server-to-server address for publish webhooks. Separate from `siteURL` because the browser-facing
 * host (the public domain, or localhost in the PoC) may not be reachable the same way from the CMS server.
 */
export const siteInternalURL: Record<SiteKey, string> = {
  dm: process.env.DM_SITE_INTERNAL_URL || 'http://127.0.0.1:4173',
  sa: process.env.SA_SITE_INTERNAL_URL || 'http://127.0.0.1:4174',
}

/** Shared secret the sites check on /api/preview and /api/revalidate. */
export const siteSecret = process.env.SITE_PREVIEW_SECRET || ''

/** Draft-mode entry URL on a site; the site sets the draft cookie then redirects to `path`. */
export function previewURL(site: SiteKey, path: string) {
  const url = new URL('/api/preview', siteURL[site])
  url.searchParams.set('secret', siteSecret)
  url.searchParams.set('path', path)
  return url.toString()
}
