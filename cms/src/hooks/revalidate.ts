import type { CollectionAfterChangeHook, CollectionAfterDeleteHook, GlobalAfterChangeHook, PayloadRequest } from 'payload'
import { siteInternalURL, siteSecret, type SiteKey } from '../lib/sites'

// Publish webhook: tells a site to drop cached CMS fetches for these tags.
// Only fires for published content, so draft and autosave saves never touch the live site.
export async function notifySite(req: PayloadRequest, site: SiteKey, tags: string[]) {
  const started = Date.now()
  try {
    const res = await fetch(new URL('/api/revalidate', siteInternalURL[site]), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-cms-secret': siteSecret },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(10_000),
    })
    req.payload.logger.info(`[revalidate] ${site} ${tags.join(',')} -> ${res.status} in ${Date.now() - started}ms`)
  } catch (error) {
    // A failed webhook must not fail the editor's publish; it is logged for follow-up.
    req.payload.logger.error(`[revalidate] ${site} ${tags.join(',')} failed: ${(error as Error).message}`)
  }
}

type Tagger = (doc: Record<string, unknown>) => string[]

const isPublished = (doc: unknown) => (doc as { _status?: string } | undefined)?._status === 'published'

export function revalidateCollection(site: SiteKey, tagsFor: Tagger): CollectionAfterChangeHook {
  return async ({ doc, previousDoc, req }) => {
    // Only a publish changes what visitors see. (A draft save of a published document arrives here with
    // _status "draft" and the published previousDoc; it must not purge the cache.)
    // Not handled in the PoC: "Unpublish", which also arrives as _status "draft". Production needs it,
    // e.g. by comparing against the latest published version before deciding.
    if (isPublished(doc)) {
      const tags = new Set([...tagsFor(doc), ...(previousDoc?.slug ? tagsFor(previousDoc) : [])])
      await notifySite(req, site, [...tags])
    }
    return doc
  }
}

export function revalidateCollectionDelete(site: SiteKey, tagsFor: Tagger): CollectionAfterDeleteHook {
  return async ({ doc, req }) => {
    await notifySite(req, site, tagsFor(doc))
    return doc
  }
}

export function revalidateGlobal(site: SiteKey, tags: string[]): GlobalAfterChangeHook {
  return async ({ doc, req }) => {
    if (isPublished(doc)) await notifySite(req, site, tags)
    return doc
  }
}
