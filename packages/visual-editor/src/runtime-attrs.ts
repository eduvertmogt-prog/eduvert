import type { PageDoc } from "./schema"

/**
 * The attributes the build plugin gives an automatically prepared element (see vite-plugin.ts). In the editor, the
 * review and the checks every element carries them; visitors get them only on elements with a published edit (the
 * edit's styles target [data-ve="…"]). Everything else is rendered exactly as coded, without editor markers.
 */
export function autoAttrs(state: { doc: PageDoc | null; editing: boolean }, id: string, text?: string, kind?: string): Record<string, string> | undefined {
  if (!state.editing && !state.doc?.elements[id]) return undefined
  const attrs: Record<string, string> = { "data-ve": id, "data-ve-a": "" }
  if (text) attrs["data-ve-t"] = text
  if (kind) attrs["data-ve-kind"] = kind
  return attrs
}
