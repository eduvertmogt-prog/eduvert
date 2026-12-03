import type { ReactNode } from "react"
import { setVeDoc } from "./runtime-server"
import { VeProvider } from "./runtime-client"
import { mergeDocs } from "./merge"
import { docForKey, pageKey, type RenderMode } from "./server"
import { VeStyles } from "./styles"
import type { PageDoc } from "./schema"

type Params = Record<string, string | string[] | undefined>
type RouteProps = { params?: Promise<Params>; searchParams?: Promise<Params> }

/**
 * Makes a coded page editable. Its document (published for visitors; the draft for signed-in staff in the editor)
 * is loaded once, given to every prepared element (server and client components), and its styles are added.
 * Pages built on a shared template also load the template's document: the template holds the shared design, the
 * page holds its own content, and the page's own edits win.
 *
 *   export default vePage({ path: "/about" }, AboutPage)
 *   export default vePage({ path: (p) => `/${p.slug}`, template: "country" }, CountryPage)
 */
export function vePage<P extends RouteProps>(spec: { path: string | ((params: Params) => string); template?: string }, Page: (props: P) => ReactNode | Promise<ReactNode>) {
  return async function EditablePage(props: P) {
    const params = (await props.params) ?? {}
    const searchParams = (await props.searchParams) ?? {}
    const path = typeof spec.path === "function" ? spec.path(params) : spec.path
    const { doc, mode } = await effectiveDoc(pageKey(path), spec.template ? `template:${spec.template}` : null, searchParams)
    setVeDoc(doc)
    return (
      <VeProvider doc={doc}>
        <VeStyles doc={doc} editing={mode !== "live"} mode={mode} />
        {await Page(props)}
      </VeProvider>
    )
  }
}

/** The page's document merged over its template's (if any), in the same mode. */
export async function effectiveDoc(key: string, templateKey: string | null, searchParams: Params): Promise<{ doc: PageDoc | null; mode: RenderMode }> {
  const own = await docForKey(key, searchParams)
  if (!templateKey) return own
  const shared = await docForKey(templateKey, searchParams)
  return { doc: mergeDocs(shared.doc, own.doc), mode: own.mode }
}
