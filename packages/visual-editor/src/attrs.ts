import type { Kind, ListItem, ListRule, Lock, PageDoc } from "./schema"

/**
 * How coded components expose their elements, lists and sections to the visual editor. Shared by both sites; safe in
 * server and client components. The attributes are tiny and inert for visitors; the published CSS targets them.
 *
 *   <h1 {...ve("seo.hero.title", "text", "Course title")}>{veText(doc, "seo.hero.title", course.title)}</h1>
 *
 * Options:
 * - lock "content": the words or number are fixed by the site (a fee from the fee table, a CRM course name); style,
 *   position and size can still change. "geometry": position and size are fixed (pinned scroll scenes, slots an
 *   animation measures). "all": nothing can change. Locks are also enforced on the server (the site's rules).
 * - note: a short explanation the editor shows staff for that element.
 * - max: most characters for its text (the editor stops typing there; the server refuses more).
 * - group: elements that read as one sentence (a heading split into parts); the editor shows the whole sentence.
 */
export function ve(id: string, kind: Kind, label: string, options: { lock?: Lock; note?: string; max?: number; group?: string } = {}) {
  const attrs: Record<string, string> = { "data-ve": id, "data-ve-kind": kind, "data-ve-label": label }
  if (options.lock) attrs["data-ve-lock"] = options.lock
  if (options.note) attrs["data-ve-note"] = options.note
  if (options.max) attrs["data-ve-max"] = String(options.max)
  if (options.group) attrs["data-ve-group"] = options.group
  return attrs
}

export const veText = (doc: PageDoc | null | undefined, id: string, fallback: string) => doc?.elements[id]?.text ?? fallback

export function veImage(doc: PageDoc | null | undefined, id: string, fallback: { src: string; alt: string }) {
  const element = doc?.elements[id]
  return { src: element?.src ?? fallback.src, alt: element?.alt ?? fallback.alt }
}

export function veCounter(doc: PageDoc | null | undefined, id: string, fallback: { count: number; suffix: string }) {
  const element = doc?.elements[id]
  return { count: element?.count ?? fallback.count, suffix: element?.suffix ?? fallback.suffix }
}

/** The coded items of a list, as keys: "o0", "o1", … */
export const originalItems = (count: number): ListItem[] => Array.from({ length: count }, (_, i) => ({ key: `o${i}` }))

export interface VeListEntry<T> {
  /** Stable key: element ids inside the item use it ("faqs.o2.question", "faqs.n1.answer"). */
  key: string
  /** The coded item, or the list's starter item for one staff added. */
  item: T
  isNew: boolean
  variant?: string
  /** Attributes for the item's outer element, so the editor can add, remove and reorder it on the canvas. */
  attrs: Record<string, string>
}

/**
 * A repeated block whose items staff can add, remove and reorder.
 *
 *   {veList(doc, "faqs", course.faqs, FAQ_RULE, () => ({ question: "New question", answer: "Answer" })).map(({ key, item, attrs }) => (
 *     <li key={key} {...attrs}>
 *       <h3 {...ve(`faqs.${key}.question`, "text", "Question")}>{veText(doc, `faqs.${key}.question`, item.question)}</h3>
 *     </li>
 *   ))}
 *
 * Coded items keep their content unless staff edit it; new items start from `starter`. The rule (min/max items, text
 * limits) is the same object the site's server rules use, so the editor and the server agree.
 */
export function veList<T>(
  doc: PageDoc | null | undefined,
  listId: string,
  coded: readonly T[],
  rule: ListRule,
  starter: (variant?: string) => T,
): VeListEntry<T>[] {
  const order = doc?.lists?.[listId]?.items ?? originalItems(coded.length)
  const entries: VeListEntry<T>[] = []
  for (const { key, variant } of order) {
    const isNew = key.startsWith("n")
    const item = isNew ? starter(variant) : coded[Number(key.slice(1))]
    if (item === undefined) continue
    entries.push({ key, item, isNew, variant, attrs: { "data-ve-item": key, "data-ve-list": listId, ...(variant ? { "data-ve-variant": variant } : {}) } })
  }
  return entries
}

/** Attributes for the element that holds a list, so the editor knows its rules (count limits shown to staff). */
export function veListAttrs(listId: string, label: string, rule: ListRule, itemLabel = "item") {
  return {
    "data-ve-listbox": listId,
    "data-ve-label": label,
    "data-ve-list-min": String(rule.min),
    "data-ve-list-max": String(rule.max),
    "data-ve-list-item": itemLabel,
    ...(rule.variants ? { "data-ve-list-variants": rule.variants.join(",") } : {}),
    ...(rule.why ? { "data-ve-list-why": rule.why } : {}),
  }
}
