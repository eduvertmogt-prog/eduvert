/**
 * EduVert visual editor: the document model and its validation. Shared by both sites (packages/visual-editor);
 * no server or browser imports.
 *
 * A document only stores what staff changed; the coded page stays the source of the design. Every editable element
 * carries a stable `data-ve="<id>"` attribute, and the document maps ids to overrides:
 * - content: text, image (src + alt), or a counter's number and suffix;
 * - look: typography, colour, background, border, corners, padding, margin. Desktop values also apply on smaller
 *   screens unless a mobile value is set (like Elementor's responsive controls);
 * - geometry: move (x, y), size (width, height), hide. Desktop and mobile are separate.
 * Version 2 adds:
 * - lists: the order of a repeated block's items (FAQs, topics, cards), with new items and removed ones;
 * - sections: the ordered sections of a page built from the section library;
 * - seo: search and sharing fields.
 * Nothing in a document is trusted: every value is checked against allow-lists and the site's rules for that
 * document (locks, list counts, text limits) before it is stored or turned into CSS.
 */

export const DEVICES = ["desktop", "mobile"] as const
export type Device = (typeof DEVICES)[number]

export type Kind = "text" | "image" | "box" | "counter" | "button"

export interface LookStyle {
  fontFamily?: string
  fontSize?: number
  fontWeight?: number
  fontStyle?: "normal" | "italic"
  lineHeight?: number
  letterSpacing?: number
  textAlign?: "left" | "center" | "right"
  color?: string
  backgroundColor?: string
  backgroundImage?: string
  borderWidth?: number
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  borderColor?: string
  borderRadius?: number
  paddingTop?: number
  paddingRight?: number
  paddingBottom?: number
  paddingLeft?: number
  marginTop?: number
  marginRight?: number
  marginBottom?: number
  marginLeft?: number
  objectFit?: "cover" | "contain"
}

export interface Geometry {
  x?: number
  y?: number
  width?: number
  height?: number
  hidden?: boolean
  display?: "block" | "inline-block"
}

export interface ElementOverride {
  text?: string
  src?: string
  alt?: string
  count?: number
  suffix?: string
  look?: Partial<Record<Device, LookStyle>>
  geo?: Partial<Record<Device, Geometry>>
}

/** One item of a repeated block. "o3" is the coded item at index 3; "n1", "n2"… are items staff added. */
export interface ListItem {
  key: string
  /** For lists that allow several item types (e.g. blog blocks): which one. */
  variant?: string
}
export interface ListState {
  items: ListItem[]
}

/** A section on a page built from the section library. Its elements use ids starting with `<id>.`. */
export interface SectionRef {
  id: string
  type: string
}

export interface SeoFields {
  title?: string
  description?: string
  image?: string
  noindex?: boolean
}

export interface PageDoc {
  v: 2
  elements: Record<string, ElementOverride>
  lists?: Record<string, ListState>
  sections?: SectionRef[]
  seo?: SeoFields
}

export const emptyDoc = (): PageDoc => ({ v: 2, elements: {} })

/* ---------- the site's rules for a document ---------- */

export type Lock = "content" | "geometry" | "all"

export interface FieldRule {
  /** Most characters allowed. */
  max: number
  /** Text may not be emptied. */
  required?: boolean
}

export interface ListRule {
  /** Fewest and most items (the design or animation decides). */
  min: number
  max: number
  /** Item types for lists that allow several (blog blocks). The first is used when none is given. */
  variants?: string[]
  /** Per-field text limits, by the field name in `<list>.<key>.<field>`. */
  fields?: Record<string, FieldRule>
  /** Plain-language reason shown when staff hit a limit. */
  why?: string
}

export interface DocRules {
  /** Element rules by id or prefix pattern ("reach.stat*"). Patterns end in "*". */
  elements?: Record<string, { lock?: Lock; text?: FieldRule; why?: string }>
  lists?: Record<string, ListRule>
  /** Section types allowed on this page (pages built from the library only). */
  sections?: { allowed: string[]; max: number }
}

/**
 * The words a library section starts with, so unfinished pages can be caught before publishing (see unfinished.ts).
 * - "sample": template text that is never real content ("Card name", "Write the paragraph here."). Publishing is
 *   blocked while it is on the page.
 * - "starter": generic wording that may well be kept ("How it works"). Publishing asks staff to confirm it, and the
 *   confirmation is recorded in the page history.
 * Words that are real, site-wide copy (the booking button) are not listed and never flagged.
 */
export type CopyLevel = "sample" | "starter"
export interface StartingWords {
  text: string
  level: CopyLevel
  /** What staff call this part: "Heading", "Card name". */
  label: string
}
export interface SectionCopy {
  /** By field id, as in `elements` ("title"). */
  words?: Record<string, StartingWords>
  /** By list id, as in `lists` ("items"): each starting item's words, and the words of an item staff add. */
  lists?: Record<string, { itemLabel: string; coded: Record<string, StartingWords>[]; added: Record<string, StartingWords> }>
}

/** What the validator needs to know about the site. */
export interface SiteRules {
  fonts: Record<string, string>
  /** Section types and their own element and list rules (ids inside a section are relative: "title", "faqs"). */
  sectionTypes?: Record<string, { label?: string; lists?: Record<string, ListRule>; elements?: DocRules["elements"]; copy?: SectionCopy }>
  /**
   * Locks for the parts every page shares (header, footer): they belong to the site-wide document, so every other
   * document gets these rules. The site-wide document's own rules override them with the same patterns.
   */
  sharedLocks?: DocRules["elements"]
}

const ID = /^[a-z0-9][a-z0-9._-]{0,120}$/
const COLOUR = /^(#[0-9a-f]{6}|transparent)$/i
/** An uploaded file (/media/…) or a file the site already ships in /public. */
const IMAGE_SRC = /^\/(media\/[a-z0-9][a-z0-9/._-]{0,160}|[a-z0-9][a-z0-9/._-]{0,160}\.(jpe?g|png|webp|avif|gif|svg))$/i
const SUFFIX = /^[A-Za-z+%]{0,4}$/
const ITEM_KEY = /^(o\d{1,4}|n\d{1,5})$/
const SECTION_ID = /^s\d{1,5}$/
const VARIANT = /^[a-z][a-z0-9-]{0,30}$/

type Range = readonly [number, number]
const NUMBER_RANGES: Record<string, Range> = {
  fontSize: [8, 200],
  fontWeight: [100, 900],
  lineHeight: [0.8, 3],
  letterSpacing: [-5, 20],
  borderWidth: [0, 40],
  borderRadius: [0, 400],
  paddingTop: [0, 400],
  paddingRight: [0, 400],
  paddingBottom: [0, 400],
  paddingLeft: [0, 400],
  marginTop: [-400, 400],
  marginRight: [-400, 400],
  marginBottom: [-400, 400],
  marginLeft: [-400, 400],
  x: [-2000, 2000],
  y: [-2000, 2000],
  width: [1, 4000],
  height: [1, 4000],
}
const CHOICES: Record<string, readonly string[]> = {
  fontStyle: ["normal", "italic"],
  textAlign: ["left", "center", "right"],
  borderStyle: ["solid", "dashed", "dotted", "none"],
  objectFit: ["cover", "contain"],
  display: ["block", "inline-block"],
}
const LOOK_KEYS = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textAlign", "color", "backgroundColor",
  "backgroundImage", "borderWidth", "borderStyle", "borderColor", "borderRadius", "paddingTop", "paddingRight", "paddingBottom",
  "paddingLeft", "marginTop", "marginRight", "marginBottom", "marginLeft", "objectFit",
] as const
const GEO_KEYS = ["x", "y", "width", "height", "hidden", "display"] as const

export class DocError extends Error {
  problems: string[]
  constructor(problems: string[]) {
    super(problems.slice(0, 5).join(" "))
    this.problems = problems
  }
}

function cleanText(value: unknown, max: number, where: string, problems: string[]): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") return void problems.push(`${where}: text expected.`)
  // Plain text only: control characters other than line breaks are removed; React escapes the rest when rendering.
  const text = value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
  if (text.length > max) return void problems.push(`${where}: at most ${max} characters.`)
  return text
}

function cleanNumber(key: string, value: unknown, where: string, problems: string[]): number | undefined {
  const range = NUMBER_RANGES[key]
  if (typeof value !== "number" || !Number.isFinite(value)) return void problems.push(`${where}.${key}: number expected.`)
  if (value < range[0] || value > range[1]) return void problems.push(`${where}.${key}: between ${range[0]} and ${range[1]}.`)
  if (key === "fontWeight") return Math.round(value / 100) * 100
  return key === "lineHeight" ? Math.round(value * 100) / 100 : Math.round(value * 10) / 10
}

function cleanStyle<T extends object>(input: unknown, keys: readonly string[], where: string, site: SiteRules, problems: string[]): T | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input !== "object" || Array.isArray(input)) return void problems.push(`${where}: object expected.`)
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined || value === null) continue
    if (!keys.includes(key)) {
      problems.push(`${where}.${key}: not an editable property.`)
      continue
    }
    if (key in NUMBER_RANGES) {
      const number = cleanNumber(key, value, where, problems)
      if (number !== undefined) out[key] = number
    } else if (key in CHOICES) {
      if (CHOICES[key].includes(String(value))) out[key] = value
      else problems.push(`${where}.${key}: one of ${CHOICES[key].join(", ")}.`)
    } else if (key === "color" || key === "backgroundColor" || key === "borderColor") {
      if (typeof value === "string" && COLOUR.test(value)) out[key] = value.toLowerCase()
      else problems.push(`${where}.${key}: a colour like #1769c2.`)
    } else if (key === "fontFamily") {
      if (typeof value === "string" && value in site.fonts) out[key] = value
      else problems.push(`${where}.fontFamily: not one of this site's fonts.`)
    } else if (key === "backgroundImage") {
      if (typeof value === "string" && IMAGE_SRC.test(value)) out[key] = value
      else problems.push(`${where}.backgroundImage: an uploaded image is expected.`)
    } else if (key === "hidden") {
      if (typeof value === "boolean") out[key] = value
      else problems.push(`${where}.hidden: true or false.`)
    }
  }
  return Object.keys(out).length ? (out as T) : undefined
}

/** Does a rule pattern match an id? "a.*.b" matches one segment in the middle; "a.b*" matches any id starting "a.b". */
export function patternMatches(pattern: string, id: string) {
  if (pattern === id) return true
  if (!pattern.includes("*")) return false
  const inner = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern
  if (!inner.includes("*")) return id.startsWith(inner)
  const re = new RegExp(`^${inner.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[a-z0-9_-]+")}${pattern.endsWith("*") ? "" : "$"}`)
  return re.test(id)
}

/** The rule that applies to an id: exact id first, then the most specific matching pattern. */
export function ruleFor<T>(rules: Record<string, T> | undefined, id: string): T | undefined {
  if (!rules) return undefined
  if (rules[id]) return rules[id]
  let best: string | undefined
  for (const pattern of Object.keys(rules)) {
    if (pattern.includes("*") && patternMatches(pattern, id) && (!best || pattern.length > best.length)) best = pattern
  }
  return best ? rules[best] : undefined
}

/**
 * Rules for a document, including the rules of the library sections it uses (their relative ids are prefixed with
 * the section id, so "faqs" in section s3 becomes "s3.faqs").
 */
export function effectiveRules(doc: { sections?: SectionRef[] } | null | undefined, rules: DocRules | undefined, site: SiteRules): DocRules {
  const out: DocRules = { elements: { ...(site.sharedLocks ?? {}), ...(rules?.elements ?? {}) }, lists: { ...(rules?.lists ?? {}) }, sections: rules?.sections }
  for (const section of doc?.sections ?? []) {
    const type = site.sectionTypes?.[section.type]
    for (const [id, rule] of Object.entries(type?.elements ?? {})) out.elements![`${section.id}.${id}`] = rule
    for (const [id, rule] of Object.entries(type?.lists ?? {})) out.lists![`${section.id}.${id}`] = rule
  }
  return out
}

/** Returns a clean copy of `input`, or throws DocError listing every problem. Version-1 documents are upgraded. */
export function validateDoc(input: unknown, site: SiteRules, docRules?: DocRules): PageDoc {
  const problems: string[] = []
  if (!input || typeof input !== "object") throw new DocError(["The page document is missing."])
  const raw = input as { v?: unknown; elements?: unknown; lists?: unknown; sections?: unknown; seo?: unknown }
  if (raw.v !== 1 && raw.v !== 2) problems.push("Unknown document version.")
  if (!raw.elements || typeof raw.elements !== "object" || Array.isArray(raw.elements)) throw new DocError([...problems, "elements: object expected."])

  // Sections first: the rules of the sections in use apply to their elements and lists.
  let sections: SectionRef[] | undefined
  if (raw.sections !== undefined) {
    if (!Array.isArray(raw.sections)) problems.push("sections: list expected.")
    else {
      sections = []
      const seen = new Set<string>()
      for (const [i, s] of raw.sections.entries()) {
        const ref = s as Partial<SectionRef>
        if (!ref || typeof ref.id !== "string" || !SECTION_ID.test(ref.id) || seen.has(ref.id)) problems.push(`sections[${i}]: bad or repeated id.`)
        else if (typeof ref.type !== "string" || !site.sectionTypes?.[ref.type]) problems.push(`sections[${i}]: "${String(ref.type)}" is not a section in this site's library.`)
        else if (docRules?.sections && !docRules.sections.allowed.includes(ref.type)) problems.push(`sections[${i}]: "${ref.type}" is not allowed on this page.`)
        else {
          seen.add(ref.id)
          sections.push({ id: ref.id, type: ref.type })
        }
      }
      if (docRules?.sections && sections.length > docRules.sections.max) problems.push(`At most ${docRules.sections.max} sections on this page.`)
      if (!docRules?.sections && sections.length) problems.push("This page cannot have library sections.")
    }
  }
  const rules = effectiveRules({ sections }, docRules, site)

  const entries = Object.entries(raw.elements as Record<string, unknown>)
  if (entries.length > 1500) problems.push("At most 1,500 edited elements per page.")
  const elements: Record<string, ElementOverride> = {}
  for (const [id, value] of entries) {
    if (!ID.test(id)) {
      problems.push(`"${id.slice(0, 40)}": not an element id.`)
      continue
    }
    if (!value || typeof value !== "object") {
      problems.push(`${id}: object expected.`)
      continue
    }
    const item = value as Record<string, unknown>
    const out: ElementOverride = {}
    for (const key of Object.keys(item)) {
      if (!["text", "src", "alt", "count", "suffix", "look", "geo"].includes(key)) problems.push(`${id}.${key}: not editable.`)
    }
    const rule = ruleFor(rules.elements, id)
    const lock = rule?.lock
    const fieldRule = rule?.text ?? listFieldRule(rules.lists, id)
    const text = cleanText(item.text, fieldRule?.max ?? 2000, `${id}.text`, problems)
    if (text !== undefined) {
      if (fieldRule?.required && !text.trim()) problems.push(`${id}: this text can't be empty.`)
      out.text = text
    }
    if (item.src !== undefined) {
      if (typeof item.src === "string" && IMAGE_SRC.test(item.src)) out.src = item.src
      else problems.push(`${id}.src: an uploaded image is expected.`)
    }
    const alt = cleanText(item.alt, 300, `${id}.alt`, problems)
    if (alt !== undefined) out.alt = alt
    if (item.count !== undefined) {
      if (typeof item.count === "number" && Number.isInteger(item.count) && item.count >= 0 && item.count <= 10_000_000) out.count = item.count
      else problems.push(`${id}.count: a whole number from 0 to 10,000,000.`)
    }
    if (item.suffix !== undefined) {
      if (typeof item.suffix === "string" && SUFFIX.test(item.suffix)) out.suffix = item.suffix
      else problems.push(`${id}.suffix: up to 4 letters, + or %.`)
    }
    for (const group of ["look", "geo"] as const) {
      const byDevice = item[group]
      if (byDevice === undefined || byDevice === null) continue
      if (typeof byDevice !== "object") {
        problems.push(`${id}.${group}: object expected.`)
        continue
      }
      const cleaned: Partial<Record<Device, object>> = {}
      for (const [device, style] of Object.entries(byDevice as Record<string, unknown>)) {
        if (!(DEVICES as readonly string[]).includes(device)) {
          problems.push(`${id}.${group}.${device}: desktop or mobile.`)
          continue
        }
        const clean = cleanStyle(style, group === "look" ? LOOK_KEYS : GEO_KEYS, `${id}.${group}.${device}`, site, problems)
        if (clean) cleaned[device as Device] = clean
      }
      if (Object.keys(cleaned).length) (out as Record<string, unknown>)[group] = cleaned
    }
    // Locks are enforced here, on the server, not just hidden in the editor.
    if ((lock === "content" || lock === "all") && (out.text !== undefined || out.src !== undefined || out.count !== undefined || out.suffix !== undefined)) {
      problems.push(`${id}: ${rule?.why ?? "this content is set by the site and can't be changed here."}`)
    }
    if ((lock === "geometry" || lock === "all") && out.geo) problems.push(`${id}: ${rule?.why ?? "this element's position and size are locked."}`)
    if (lock === "all" && out.look) problems.push(`${id}: ${rule?.why ?? "this element is locked."}`)
    if (Object.keys(out).length) elements[id] = out
  }

  let lists: Record<string, ListState> | undefined
  if (raw.lists !== undefined) {
    if (!raw.lists || typeof raw.lists !== "object" || Array.isArray(raw.lists)) problems.push("lists: object expected.")
    else {
      lists = {}
      for (const [listId, value] of Object.entries(raw.lists as Record<string, unknown>)) {
        const rule = ruleFor(rules.lists, listId)
        if (!ID.test(listId) || !rule) {
          problems.push(`${listId.slice(0, 40)}: not an editable list on this page.`)
          continue
        }
        const items = (value as { items?: unknown })?.items
        if (!Array.isArray(items)) {
          problems.push(`${listId}: items expected.`)
          continue
        }
        const seen = new Set<string>()
        const clean: ListItem[] = []
        for (const it of items) {
          const key = (it as ListItem)?.key
          const variant = (it as ListItem)?.variant
          if (typeof key !== "string" || !ITEM_KEY.test(key) || seen.has(key)) {
            problems.push(`${listId}: bad or repeated item.`)
            continue
          }
          if (variant !== undefined && (typeof variant !== "string" || !VARIANT.test(variant) || (rule.variants && !rule.variants.includes(variant)))) {
            problems.push(`${listId}: "${String(variant)}" is not an allowed item type.`)
            continue
          }
          seen.add(key)
          clean.push(variant ? { key, variant } : { key })
        }
        if (clean.length < rule.min || clean.length > rule.max) {
          problems.push(`${listId}: ${rule.min === rule.max ? `exactly ${rule.min}` : `${rule.min} to ${rule.max}`} items. ${rule.why ?? ""}`.trim())
        }
        lists[listId] = { items: clean }
      }
    }
  }

  let seo: SeoFields | undefined
  if (raw.seo !== undefined) {
    const s = raw.seo as Record<string, unknown>
    if (!s || typeof s !== "object") problems.push("seo: object expected.")
    else {
      seo = {}
      const title = cleanText(s.title, 70, "SEO title", problems)
      if (title) seo.title = title
      const description = cleanText(s.description, 170, "SEO description", problems)
      if (description) seo.description = description
      if (s.image !== undefined && s.image !== "") {
        if (typeof s.image === "string" && IMAGE_SRC.test(s.image)) seo.image = s.image
        else problems.push("SEO image: an uploaded image is expected.")
      }
      if (s.noindex === true) seo.noindex = true
      if (!Object.keys(seo).length) seo = undefined
    }
  }

  if (problems.length) throw new DocError(problems)
  const doc: PageDoc = { v: 2, elements }
  if (lists && Object.keys(lists).length) doc.lists = lists
  if (sections) doc.sections = sections
  if (seo) doc.seo = seo
  if (JSON.stringify(doc).length > 400_000) throw new DocError(["The page document is too large."])
  return doc
}

/** The text rule for an element inside a list item ("<list>.<key>.<field>"). */
function listFieldRule(lists: Record<string, ListRule> | undefined, id: string): FieldRule | undefined {
  if (!lists) return undefined
  // An item field id is "<list id>.<item key>.<field>"; the list id may itself match a pattern.
  const parts = id.split(".")
  for (let cut = parts.length - 2; cut > 0; cut--) {
    if (!/^(o|n)\d+$/.test(parts[cut])) continue
    const rule = ruleFor(lists, parts.slice(0, cut).join("."))
    const field = parts.slice(cut + 1).join(".")
    if (rule?.fields?.[field]) return rule.fields[field]
  }
  return undefined
}

/** The override for one element, or an empty object. */
export function elementOf(doc: PageDoc | null | undefined, id: string): ElementOverride {
  return doc?.elements[id] ?? {}
}

/** Upgrade anything stored before version 2. */
export const upgradeDoc = (doc: PageDoc | { v: 1; elements: PageDoc["elements"] } | null | undefined): PageDoc | null =>
  doc ? ({ ...(doc as object), v: 2 } as PageDoc) : null

/**
 * A stored document under the site's current rules. Rules can tighten after a document was saved (a pinned scene gets
 * locked in a later release): edits the rules no longer allow on locked elements are dropped, and listed in `removed`
 * so the editor can tell staff. If something else no longer fits the rules (a list now too long, a text now too
 * long), the document is still returned (checked for safety, without the rules) so the page never breaks; the editor
 * shows the problems and saving asks staff to fix them.
 */
export function conformDoc(input: unknown, site: SiteRules, docRules?: DocRules): { doc: PageDoc; removed: string[]; problems: string[] } {
  // Safety only (values, ids, sizes), none of the page's own limits: every list and library section is accepted here.
  const types = Object.keys(site.sectionTypes ?? {})
  const permissiveSite: SiteRules = { ...site, sectionTypes: Object.fromEntries(types.map((type) => [type, {}])), sharedLocks: undefined }
  // The size cap here is generous on purpose: the page's own text limits are checked in the second pass, and a text
  // that has outgrown them must not make the whole document unreadable (visitors would lose the published page).
  const safe = validateDoc(input, permissiveSite, { elements: { "*": { text: { max: 20000 } } }, lists: { "*": { min: 0, max: 500 } }, sections: docRules?.sections ? { allowed: types, max: 500 } : undefined })
  const removed: string[] = []
  const rules = effectiveRules(safe, docRules, site)
  const elements: PageDoc["elements"] = {}
  for (const [id, override] of Object.entries(safe.elements)) {
    const lock = ruleFor(rules.elements, id)?.lock
    const out = { ...override }
    if ((lock === "content" || lock === "all") && (out.text !== undefined || out.src !== undefined || out.alt !== undefined || out.count !== undefined || out.suffix !== undefined)) {
      for (const key of ["text", "src", "alt", "count", "suffix"] as const) delete out[key]
      removed.push(`${id}: content`)
    }
    if ((lock === "geometry" || lock === "all") && out.geo) {
      delete out.geo
      removed.push(`${id}: position and size`)
    }
    if (lock === "all" && out.look) {
      delete out.look
      removed.push(`${id}: style`)
    }
    if (Object.keys(out).length) elements[id] = out
  }
  const doc = { ...safe, elements }
  try {
    return { doc: validateDoc(doc, site, docRules), removed, problems: [] }
  } catch (error) {
    if (error instanceof DocError) return { doc, removed, problems: error.problems }
    throw error
  }
}
