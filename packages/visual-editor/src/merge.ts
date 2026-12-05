import type { ElementOverride, PageDoc } from "./schema"

/**
 * A template's shared design under a page's own document. The page wins: its text, images and lists replace the
 * template's; its look and position settings are applied on top of the template's, per device and per property.
 */
export function mergeDocs(template: PageDoc | null, page: PageDoc | null): PageDoc | null {
  if (!template) return page
  if (!page) return template
  const elements: Record<string, ElementOverride> = { ...template.elements }
  for (const [id, own] of Object.entries(page.elements)) {
    const base = elements[id]
    if (!base) {
      elements[id] = own
      continue
    }
    elements[id] = {
      ...base,
      ...own,
      look: mergeDevices(base.look, own.look),
      geo: mergeDevices(base.geo, own.geo),
    }
  }
  return { ...page, v: 2, elements, lists: { ...(template.lists ?? {}), ...(page.lists ?? {}) } }
}

function mergeDevices<T extends object>(base?: Partial<Record<string, T>>, own?: Partial<Record<string, T>>) {
  if (!base) return own
  if (!own) return base
  const out: Partial<Record<string, T>> = { ...base }
  for (const [device, value] of Object.entries(own)) out[device] = { ...(base[device] ?? {}), ...value } as T
  return out
}
