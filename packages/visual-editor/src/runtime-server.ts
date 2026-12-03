import { cache } from "react"
import type { PageDoc } from "./schema"

/**
 * Editor runtime for server components (resolved from `virtual:ve-runtime` in the React Server environment).
 * The page's document lives in a per-request React cache, set once by `VePage` before the page's content renders.
 */
const store = cache(() => ({ doc: null as PageDoc | null }))

export function setVeDoc(doc: PageDoc | null) {
  store().doc = doc
}
export const getVeDoc = () => store().doc

export const __veT = (id: string): string | undefined => store().doc?.elements[id]?.text
export const __veSrc = <T,>(id: string, value: T): T | string => store().doc?.elements[id]?.src ?? value
export const __veAlt = <T,>(id: string, value: T): T | string => store().doc?.elements[id]?.alt ?? value
/** srcSet / sizes are dropped once staff replace the image, so the browser can't pick the old file. */
export const __veSet = <T,>(id: string, value: T): T | undefined => (store().doc?.elements[id]?.src ? undefined : value)
