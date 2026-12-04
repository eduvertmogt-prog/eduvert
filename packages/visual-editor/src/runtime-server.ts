import { cache } from "react"
import { autoAttrs } from "./runtime-attrs"
import type { PageDoc } from "./schema"

/**
 * Editor runtime for server components (resolved from `virtual:ve-runtime` in the React Server environment).
 * The page's document lives in a per-request React cache, set once by `VePage` before the page's content renders.
 */
const store = cache(() => ({ doc: null as PageDoc | null, editing: false }))

/** `editing`: a staff view (editor, review, checks), where every prepared element carries its editor attributes. */
export function setVeDoc(doc: PageDoc | null, editing = false) {
  store().doc = doc
  store().editing = editing
}
export const getVeDoc = () => store().doc
export const getVeEditing = () => store().editing

/**
 * The site-wide document (header and footer) in its own slot: components the build plugin marks as shared read it,
 * whatever page they are on. `pinned`: the header and footer preview page set it to the draft being edited, and the
 * default (published) must not replace it.
 */
const shared = cache(() => ({ doc: null as PageDoc | null, editing: false, pinned: false }))
export function setVeShared(doc: PageDoc | null, editing: boolean, pin = false) {
  if (shared().pinned && !pin) return false
  Object.assign(shared(), { doc, editing, pinned: pin })
  return true
}
export const getVeShared = () => ({ doc: shared().doc, editing: shared().editing, pinned: shared().pinned })

export const __veA = (id: string, text?: string, kind?: string) => autoAttrs(store(), id, text, kind)
export const __veT = (id: string): string | undefined => store().doc?.elements[id]?.text
export const __veSrc = <T,>(id: string, value: T): T | string => store().doc?.elements[id]?.src ?? value
export const __veAlt = <T,>(id: string, value: T): T | string => store().doc?.elements[id]?.alt ?? value
/** srcSet / sizes are dropped once staff replace the image, so the browser can't pick the old file. */
export const __veSet = <T,>(id: string, value: T): T | undefined => (store().doc?.elements[id]?.src ? undefined : value)

export const __veSA = (id: string, text?: string, kind?: string) => autoAttrs(shared(), id, text, kind)
export const __veST = (id: string): string | undefined => shared().doc?.elements[id]?.text
export const __veSSrc = <T,>(id: string, value: T): T | string => shared().doc?.elements[id]?.src ?? value
export const __veSAlt = <T,>(id: string, value: T): T | string => shared().doc?.elements[id]?.alt ?? value
export const __veSSet = <T,>(id: string, value: T): T | undefined => (shared().doc?.elements[id]?.src ? undefined : value)
