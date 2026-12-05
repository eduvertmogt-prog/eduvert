import type { Device, ElementOverride, Geometry, ListItem, LookStyle, PageDoc, SectionRef, SeoFields } from "../schema"

/** Immutable edits to a page document. Empty values remove the override, so "reset" really returns to the coded design. */

type Patch<T> = { [K in keyof T]?: T[K] | null }

function prune<T extends object>(value: T): T | undefined {
  const out = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined && v !== null && v !== "")) as T
  return Object.keys(out).length ? out : undefined
}

function withElement(doc: PageDoc, id: string, update: (element: ElementOverride) => ElementOverride): PageDoc {
  const next = update({ ...(doc.elements[id] ?? {}) })
  const elements = { ...doc.elements }
  const cleaned = prune(next)
  if (cleaned) elements[id] = cleaned
  else delete elements[id]
  return { ...doc, v: 2, elements }
}

export function setContent(doc: PageDoc, id: string, patch: Patch<Pick<ElementOverride, "text" | "src" | "alt" | "count" | "suffix">>): PageDoc {
  return withElement(doc, id, (element) => {
    const next = { ...element } as Record<string, unknown>
    for (const [key, value] of Object.entries(patch)) {
      if (value === null || value === undefined) delete next[key]
      else next[key] = value
    }
    return next as ElementOverride
  })
}

function setGroup<T extends object>(doc: PageDoc, id: string, group: "look" | "geo", device: Device, patch: Patch<T>): PageDoc {
  return withElement(doc, id, (element) => {
    const byDevice = { ...((element[group] as Record<string, T> | undefined) ?? {}) }
    const merged = { ...(byDevice[device] ?? {}), ...patch } as T
    const cleaned = prune(merged)
    if (cleaned) byDevice[device] = cleaned
    else delete byDevice[device]
    return { ...element, [group]: prune(byDevice) }
  })
}

export const setLook = (doc: PageDoc, id: string, device: Device, patch: Patch<LookStyle>) => setGroup<LookStyle>(doc, id, "look", device, patch)
export const setGeo = (doc: PageDoc, id: string, device: Device, patch: Patch<Geometry>) => setGroup<Geometry>(doc, id, "geo", device, patch)

export function resetElement(doc: PageDoc, id: string): PageDoc {
  const elements = { ...doc.elements }
  delete elements[id]
  return { ...doc, v: 2, elements }
}

/** The look value staff see for a device: mobile falls back to desktop (and says so). */
export function lookValue<K extends keyof LookStyle>(doc: PageDoc, id: string, device: Device, key: K): { value: LookStyle[K] | undefined; inherited: boolean } {
  const look = doc.elements[id]?.look
  const own = look?.[device]?.[key]
  if (own !== undefined) return { value: own, inherited: false }
  if (device === "mobile" && look?.desktop?.[key] !== undefined) return { value: look.desktop[key], inherited: true }
  return { value: undefined, inherited: false }
}

export const geoOf = (doc: PageDoc, id: string, device: Device): Geometry => doc.elements[id]?.geo?.[device] ?? {}

export const editedCount = (doc: PageDoc) => Object.keys(doc.elements).length

/* ---------- repeated blocks ---------- */


/** Element overrides that belong to one item ("<list>.<key>" and everything inside it). */
const itemPrefix = (listId: string, key: string) => `${listId}.${key}`
const belongsTo = (id: string, prefix: string) => id === prefix || id.startsWith(`${prefix}.`)

export function setListOrder(doc: PageDoc, listId: string, items: ListItem[]): PageDoc {
  return { ...doc, v: 2, lists: { ...(doc.lists ?? {}), [listId]: { items } } }
}

/** A key no item of this list has used (removed items' keys are never reused). */
export function nextNewKey(doc: PageDoc, listId: string, current: ListItem[]): string {
  let max = 0
  const consider = (key: string) => {
    const m = /^n(\d+)$/.exec(key)
    if (m) max = Math.max(max, Number(m[1]))
  }
  current.forEach((i) => consider(i.key))
  for (const id of Object.keys(doc.elements)) {
    if (id.startsWith(`${listId}.n`)) consider(id.slice(listId.length + 1).split(".")[0])
  }
  return `n${max + 1}`
}

export function moveItem(doc: PageDoc, listId: string, current: ListItem[], key: string, delta: -1 | 1): PageDoc {
  const i = current.findIndex((it) => it.key === key)
  const j = i + delta
  if (i < 0 || j < 0 || j >= current.length) return doc
  const items = [...current]
  ;[items[i], items[j]] = [items[j], items[i]]
  return setListOrder(doc, listId, items)
}

/** Removes an item and every edit made inside it. */
export function removeItem(doc: PageDoc, listId: string, current: ListItem[], key: string): PageDoc {
  const prefix = itemPrefix(listId, key)
  const elements = Object.fromEntries(Object.entries(doc.elements).filter(([id]) => !belongsTo(id, prefix)))
  const lists = Object.fromEntries(Object.entries(doc.lists ?? {}).filter(([id]) => !belongsTo(id, prefix)))
  return setListOrder({ ...doc, elements, lists }, listId, current.filter((it) => it.key !== key))
}

/** Adds a new item after `afterKey` (or at the end). */
export function addItem(doc: PageDoc, listId: string, current: ListItem[], afterKey: string | null, variant?: string): { doc: PageDoc; key: string } {
  const key = nextNewKey(doc, listId, current)
  const items = [...current]
  const at = afterKey ? items.findIndex((it) => it.key === afterKey) + 1 : items.length
  items.splice(at, 0, variant ? { key, variant } : { key })
  return { doc: setListOrder(doc, listId, items), key }
}

/**
 * Duplicates an item: a new item after it with the same words and styling. The copy's words come from the original
 * item as shown (`texts`: field ids relative to the item, e.g. "question"), since coded items keep their words in code.
 */
export function duplicateItem(doc: PageDoc, listId: string, current: ListItem[], key: string, texts: Record<string, string>): { doc: PageDoc; key: string } {
  const source = current.find((it) => it.key === key)
  const added = addItem(doc, listId, current, key, source?.variant)
  const from = itemPrefix(listId, key)
  const to = itemPrefix(listId, added.key)
  const elements = { ...added.doc.elements }
  for (const [id, override] of Object.entries(doc.elements)) {
    if (belongsTo(id, from)) elements[to + id.slice(from.length)] = override
  }
  for (const [field, text] of Object.entries(texts)) {
    const id = `${to}.${field}`
    elements[id] = { ...(elements[id] ?? {}), text }
  }
  return { doc: { ...added.doc, elements }, key: added.key }
}

/* ---------- sections of pages built from the library ---------- */

export function addSection(doc: PageDoc, type: string, afterId: string | null): { doc: PageDoc; id: string } {
  const sections = [...(doc.sections ?? [])]
  let max = 0
  for (const s of sections) max = Math.max(max, Number(s.id.slice(1)))
  for (const id of Object.keys(doc.elements)) {
    const m = /^s(\d+)\./.exec(id)
    if (m) max = Math.max(max, Number(m[1]))
  }
  const id = `s${max + 1}`
  const at = afterId ? sections.findIndex((s) => s.id === afterId) + 1 : sections.length
  sections.splice(at, 0, { id, type })
  return { doc: { ...doc, v: 2, sections }, id }
}

export function moveSection(doc: PageDoc, id: string, delta: -1 | 1): PageDoc {
  const sections = [...(doc.sections ?? [])]
  const i = sections.findIndex((s) => s.id === id)
  const j = i + delta
  if (i < 0 || j < 0 || j >= sections.length) return doc
  ;[sections[i], sections[j]] = [sections[j], sections[i]]
  return { ...doc, sections }
}

/** Removes a section and every edit made inside it. */
export function removeSection(doc: PageDoc, id: string): PageDoc {
  const elements = Object.fromEntries(Object.entries(doc.elements).filter(([eid]) => !belongsTo(eid, id)))
  const lists = Object.fromEntries(Object.entries(doc.lists ?? {}).filter(([lid]) => !belongsTo(lid, id)))
  return { ...doc, elements, lists, sections: (doc.sections ?? []).filter((s: SectionRef) => s.id !== id) }
}

export function setSeo(doc: PageDoc, patch: Partial<Record<keyof SeoFields, unknown>>): PageDoc {
  const seo = { ...(doc.seo ?? {}), ...patch } as Record<string, unknown>
  for (const k of Object.keys(seo)) if (seo[k] === null || seo[k] === "" || seo[k] === false) delete seo[k]
  const next = { ...doc, v: 2 as const }
  if (Object.keys(seo).length) next.seo = seo as SeoFields
  else delete next.seo
  return next
}

/* ---------- what changed between the live page and the draft ---------- */

export interface Change {
  id: string
  area: "Text" | "Image" | "Number" | "Look" | "Position & size" | "Visibility" | "List" | "Sections" | "Search & sharing"
  device?: "desktop" | "mobile"
  before: string
  after: string
}

const describeStyle = (s: object | undefined) =>
  s && Object.keys(s).length
    ? Object.entries(s)
        .map(([k, v]) => `${k.replace(/[A-Z]/g, (m) => ` ${m.toLowerCase()}`)} ${typeof v === "number" ? Math.round(v * 10) / 10 : v}`)
        .join(", ")
    : "as designed"

/**
 * Every difference between the live document (null: the coded page) and the draft, in plain words.
 * `original(id)` gives the coded text/image of an element, used as "before" when the live page has no edit.
 */
export function diffDocs(live: PageDoc | null, draft: PageDoc, original: (id: string) => { text?: string; src?: string } | undefined): Change[] {
  const changes: Change[] = []
  const before = live?.elements ?? {}
  const ids = new Set([...Object.keys(before), ...Object.keys(draft.elements)])
  for (const id of [...ids].sort()) {
    const a = before[id] ?? {}
    const b = draft.elements[id] ?? {}
    const orig = original(id)
    if ((a.text ?? orig?.text) !== (b.text ?? orig?.text)) changes.push({ id, area: "Text", before: a.text ?? orig?.text ?? "", after: b.text ?? orig?.text ?? "" })
    if ((a.src ?? orig?.src) !== (b.src ?? orig?.src) || a.alt !== b.alt) changes.push({ id, area: "Image", before: a.src ?? orig?.src ?? "original", after: b.src ?? orig?.src ?? "original" })
    if (a.count !== b.count || a.suffix !== b.suffix) changes.push({ id, area: "Number", before: `${a.count ?? "original"}${a.suffix ?? ""}`, after: `${b.count ?? "original"}${b.suffix ?? ""}` })
    for (const device of ["desktop", "mobile"] as const) {
      if (JSON.stringify(a.look?.[device] ?? {}) !== JSON.stringify(b.look?.[device] ?? {})) changes.push({ id, area: "Look", device, before: describeStyle(a.look?.[device]), after: describeStyle(b.look?.[device]) })
      const ga = { ...(a.geo?.[device] ?? {}) }
      const gb = { ...(b.geo?.[device] ?? {}) }
      if (Boolean(ga.hidden) !== Boolean(gb.hidden)) changes.push({ id, area: "Visibility", device, before: ga.hidden ? "hidden" : "shown", after: gb.hidden ? "hidden" : "shown" })
      delete ga.hidden
      delete gb.hidden
      if (JSON.stringify(ga) !== JSON.stringify(gb)) changes.push({ id, area: "Position & size", device, before: describeStyle(ga), after: describeStyle(gb) })
    }
  }
  const lists = new Set([...Object.keys(live?.lists ?? {}), ...Object.keys(draft.lists ?? {})])
  for (const listId of lists) {
    const a = live?.lists?.[listId]?.items
    const b = draft.lists?.[listId]?.items
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue
    changes.push({ id: listId, area: "List", before: describeList(a, a), after: describeList(b, a) })
  }
  const sa = (live?.sections ?? []).map((s) => s.type).join(" → ") || "none"
  const sb = (draft.sections ?? []).map((s) => s.type).join(" → ") || "none"
  if (sa !== sb) changes.push({ id: "sections", area: "Sections", before: sa, after: sb })
  if (JSON.stringify(live?.seo ?? {}) !== JSON.stringify(draft.seo ?? {})) changes.push({ id: "seo", area: "Search & sharing", before: describeStyle(live?.seo), after: describeStyle(draft.seo) })
  return changes
}

/**
 * A list's items in words for the review: "as designed", or "5 items: 1 new, 1 removed, order changed" compared with
 * `before` (coded items are o0, o1, …; added ones n1, n2, …).
 */
function describeList(items: ListItem[] | undefined, before: ListItem[] | undefined): string {
  if (!items) return "as designed"
  const keys = items.map((i) => i.key)
  const was = before?.map((i) => i.key) ?? null
  const added = keys.filter((k) => (was ? !was.includes(k) : k.startsWith("n"))).length
  const highest = Math.max(-1, ...keys.filter((k) => k.startsWith("o")).map((k) => Number(k.slice(1))))
  const removed = was ? was.filter((k) => !keys.includes(k)).length : Array.from({ length: highest + 1 }, (_, i) => `o${i}`).filter((k) => !keys.includes(k)).length
  const common = keys.filter((k) => (was ? was.includes(k) : k.startsWith("o")))
  const expected = was ? was.filter((k) => common.includes(k)) : [...common].sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)))
  const moved = common.join() !== expected.join()
  const notes = [added ? `${added} new` : "", removed ? `${removed} removed` : "", moved ? "order changed" : ""].filter(Boolean)
  return `${keys.length} item${keys.length === 1 ? "" : "s"}${notes.length ? `: ${notes.join(", ")}` : ""}`
}

/** Editor ids whose overrides differ between the live document and the draft. */
export function editedIds(live: PageDoc | null, draft: PageDoc): Set<string> {
  const out = new Set<string>()
  const ids = new Set([...Object.keys(live?.elements ?? {}), ...Object.keys(draft.elements)])
  for (const id of ids) if (JSON.stringify(live?.elements[id] ?? null) !== JSON.stringify(draft.elements[id] ?? null)) out.add(id)
  return out
}
