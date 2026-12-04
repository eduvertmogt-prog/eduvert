import { cache, type ReactNode } from "react"
import { SITE_RULES } from "../site"
import { VeSharedProvider } from "./runtime-client"
import { getVeShared, setVeShared } from "./runtime-server"
import type { PageDoc } from "./schema"
import { publishedDoc } from "./server"
import { VeStyles } from "./styles"

/** The site-wide document's published copy: one KV read per page view, however many shared parts the page has. */
const published = cache(async (key: string) => publishedDoc(key))
/** Its stylesheet goes on the page once, however many shared parts the page has. */
const styled = cache(() => ({ done: false }))

/**
 * The header and footer read the site-wide document (SITE_RULES.shared), not the page's: wrap them in this.
 * - Anywhere on the site: the published copy, so a change reaches every page at once.
 * - The header and footer preview page passes the document it is editing (`doc`, `editing`, `mode`): that wins for
 *   the whole request, and its styles are already on the page (it is that page's own document).
 */
export async function VeShared({ children, doc, editing = false }: { children: ReactNode; doc?: PageDoc | null; editing?: boolean }) {
  const key = (SITE_RULES as { shared?: { key: string } }).shared?.key
  if (!key) return <>{children}</>
  if (doc !== undefined) {
    setVeShared(doc, editing, true)
    return (
      <VeSharedProvider doc={doc} editing={editing}>
        {children}
      </VeSharedProvider>
    )
  }
  if (getVeShared().pinned) {
    // Inside the preview page: the edited document is already in place (an outer VeShared set it).
    return <>{children}</>
  }
  const live = await published(key)
  if (!setVeShared(live, false)) return <>{children}</>
  const firstStyles = !styled().done
  styled().done = true
  return (
    <VeSharedProvider doc={live} editing={false}>
      {firstStyles ? <VeStyles doc={live} id="ve-shared-styles" /> : null}
      {children}
    </VeSharedProvider>
  )
}
