import type { ReactNode } from "react"
import { setVeDoc } from "./runtime-server"
import { VeProvider } from "./runtime-client"
import { mergeDocs } from "./merge"
import { docForKey, pageKey, publishedDoc, type RenderMode } from "./server"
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
 *
 * A page file that imports its own stylesheet must export a function declared in that file, or the build won't attach
 * the stylesheet:  const EditablePage = vePage(…); export default async function Route(props) { return EditablePage(props) }
 */
export function vePage<P extends RouteProps>(spec: { path: string | ((params: Params) => string); template?: string }, Page: (props: P) => ReactNode | Promise<ReactNode>) {
  return async function EditablePage(props: P) {
    const params = (await props.params) ?? {}
    const searchParams = (await props.searchParams) ?? {}
    const path = typeof spec.path === "function" ? spec.path(params) : spec.path
    const { doc, mode } = await effectiveDoc(pageKey(path), spec.template ? `template:${spec.template}` : null, searchParams)
    const editing = mode !== "live"
    setVeDoc(doc, editing)
    return (
      <VeProvider doc={doc} editing={editing}>
        <VeStyles doc={doc} editing={mode !== "live"} mode={mode} />
        {await Page(props)}
      </VeProvider>
    )
  }
}

/**
 * The page's document merged over its template's (if any), in the same mode. The editor can ask for one part live
 * and the other as a draft: `psrc=live` (the page's own published document) while a template is edited, `tsrc=live`
 * (the template's published design) while a page is edited, so each review shows only its own document's changes.
 * Drafts are only ever shown to signed-in staff (docForKey checks).
 */
export async function effectiveDoc(key: string, templateKey: string | null, searchParams: Params): Promise<{ doc: PageDoc | null; mode: RenderMode }> {
  const own = await docForKey(key, searchParams)
  const staffView = own.mode !== "live"
  const ownDoc = staffView && searchParams.psrc === "live" ? await publishedDoc(key) : own.doc
  if (!templateKey) return { doc: ownDoc, mode: own.mode }
  const shared = staffView && searchParams.tsrc === "live" ? { doc: await publishedDoc(templateKey) } : staffView && searchParams.tsrc === "draft" ? await docForKey(templateKey, { ve: "edit" }) : await docForKey(templateKey, searchParams)
  return { doc: own.mode === "check-base" || own.mode === "base" ? null : mergeDocs(shared.doc, ownDoc), mode: own.mode }
}
