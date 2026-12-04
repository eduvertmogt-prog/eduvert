import type { DocRules, ListItem, ListRule, PageDoc } from "./schema"

/**
 * Blog posts in the editor. A post is a document (key "page:<posts prefix>/<slug>") whose content is elements and one
 * list of body blocks, edited on the canvas like any page and rendered by each site with its own article design:
 *
 *   post.title · post.summary · post.category · post.date (YYYY-MM-DD) · post.image (cover photo, src + alt)
 *   post.body — items of these kinds, each with its words in "post.body.<key>.text" (images: "post.body.<key>.image"):
 *
 * Paragraphs, list lines, table cells and quotes may use a small, safe markup — **bold**, *italic*, [words](address) —
 * so links survive import and editing without allowing any HTML. Lists: one item per line. Tables: one row per line,
 * cells separated by " | ". Anything the importer can't map becomes a paragraph of plain text (never dropped, never
 * raw HTML), so an unknown block can't break the editor or the page.
 */
export const POST_BLOCKS = ["paragraph", "heading", "subheading", "minorheading", "list", "numbered", "quote", "table", "image", "spacer"] as const
export type PostBlockKind = (typeof POST_BLOCKS)[number]

export const POST_BLOCK_LABEL: Record<PostBlockKind, string> = {
  paragraph: "paragraph",
  heading: "heading",
  subheading: "small heading",
  minorheading: "smallest heading",
  list: "bulleted list",
  numbered: "numbered list",
  quote: "quote",
  table: "table",
  image: "image",
  spacer: "empty line",
}

export const POST_BODY: ListRule = {
  min: 1,
  max: 400,
  variants: [...POST_BLOCKS],
  fields: { text: { max: 8000, required: true } },
  why: "A post needs at least one block.",
}

export const POST_RULES: DocRules = {
  elements: {
    "post.title": { text: { max: 140, required: true } },
    "post.summary": { text: { max: 320, required: true } },
    "post.category": { text: { max: 40, required: true } },
    "post.date": { text: { max: 10, required: true }, why: "Write the date as YYYY-MM-DD, for example 2026-12-03." },
  },
  lists: { "post.body": POST_BODY },
}

export interface PostBlock {
  key: string
  kind: PostBlockKind
  text: string
  image?: { src: string; alt: string }
}

export interface Post {
  title: string
  summary: string
  category: string
  date: string
  image: { src: string; alt: string } | null
  blocks: PostBlock[]
}

/** The words a new block starts with: template text staff replace (publishing is blocked while any is left). */
export const POST_STARTER: Record<PostBlockKind, string> = {
  paragraph: "Write the paragraph here.",
  heading: "A section heading",
  subheading: "A smaller heading",
  minorheading: "A minor heading",
  list: "First point\nSecond point\nThird point",
  numbered: "First step\nSecond step\nThird step",
  quote: "A short quote worth highlighting.",
  table: "Column one | Column two\nA value | Another value",
  image: "",
  spacer: "",
}
/** Starter words of earlier versions, still recognised as unfinished in older drafts. */
export const POST_STARTER_LEGACY = ["Write the paragraph here. Use **bold**, *italic* and [a link](/contact) where they help."]

/** A new post's title, summary and category before staff change them. */
export const POST_DEFAULTS = {
  title: "A new post",
  summary: "One or two sentences that tell readers what this post is about.",
  category: "Guides",
}

/** The post a document describes (new posts start with placeholder words that staff replace). */
export function postFromDoc(doc: PageDoc | null): Post {
  const el = doc?.elements ?? {}
  const text = (id: string, fallback: string) => el[id]?.text ?? fallback
  const items: ListItem[] = doc?.lists?.["post.body"]?.items ?? [{ key: "n1", variant: "paragraph" }]
  const blocks = items.map((item) => {
    const kind = (POST_BLOCKS as readonly string[]).includes(item.variant ?? "") ? (item.variant as PostBlockKind) : "paragraph"
    const image = el[`post.body.${item.key}.image`]
    return {
      key: item.key,
      kind,
      text: text(`post.body.${item.key}.text`, POST_STARTER[kind]),
      ...(kind === "image" ? { image: { src: image?.src ?? "", alt: image?.alt ?? "" } } : {}),
    }
  })
  const cover = el["post.image"]
  return {
    title: text("post.title", POST_DEFAULTS.title),
    summary: text("post.summary", POST_DEFAULTS.summary),
    category: text("post.category", POST_DEFAULTS.category),
    date: text("post.date", new Date().toISOString().slice(0, 10)),
    image: cover?.src ? { src: cover.src, alt: cover.alt ?? "" } : null,
    blocks,
  }
}

/* ---------- inline markup ---------- */

export type Inline = { type: "text" | "strong" | "em"; text: string } | { type: "link"; text: string; href: string; strong?: boolean } | { type: "br"; text: "" }

/** Only site paths and web addresses; anything else is shown as plain words. */
export function safeHref(href: string): string | null {
  const h = href.trim()
  if (h.startsWith("/") && !h.startsWith("//")) return h
  if (/^https?:\/\/[^\s"'<>]+$/i.test(h)) return h
  if (/^mailto:[^\s"'<>]+$/i.test(h)) return h
  return null
}

/** A link address as staff type it → a safe address ("www.x.com" → "https://www.x.com"), or null. */
export function linkAddress(input: string): string | null {
  const v = input.trim()
  if (!v) return null
  if (/^www\./i.test(v)) return safeHref(`https://${v}`)
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(v) && !v.startsWith("/")) return safeHref(`https://${v}`)
  if (/^[^\s@/]+@[^\s@/]+\.[^\s@/]+$/.test(v)) return safeHref(`mailto:${v}`)
  return safeHref(v)
}

/**
 * **bold**, *italic*, [words](address) and [**bold words**](address) → inline parts; a line break inside a paragraph
 * (or <br> inside a list item or table cell) stays a line break. Unmatched markers stay as typed.
 */
export function parseInline(source: string): Inline[] {
  const out: Inline[] = []
  // In a list item or table cell (one per line) a line break is written <br>; it is only ever read as a line break.
  const lines = source.split(/\n|<br\s*\/?>/i)
  if (lines.length > 1) {
    lines.forEach((line, i) => {
      if (i) out.push({ type: "br", text: "" })
      out.push(...parseInline(line))
    })
    return out
  }
  // Links first, so [**bold words**](address) is one bold link rather than bold text with brackets.
  const re = /\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g
  let last = 0
  for (let m = re.exec(source); m; m = re.exec(source)) {
    if (m.index > last) out.push({ type: "text", text: source.slice(last, m.index) })
    // Bold or italic words may contain links: the link keeps the emphasis.
    if (m[3] !== undefined) out.push(...parseInline(m[3]).map((p): Inline => (p.type === "link" ? { ...p, strong: true } : p.type === "text" || p.type === "em" ? { type: "strong", text: p.text } : p)))
    else if (m[4] !== undefined) out.push(...parseInline(m[4]).map((p): Inline => (p.type === "text" ? { type: "em", text: p.text } : p)))
    else {
      const href = safeHref(m[2])
      const bold = /^\*\*[^*]+\*\*$/.test(m[1])
      const words = bold ? m[1].slice(2, -2) : m[1]
      out.push(href ? { type: "link", text: words, href, ...(bold ? { strong: true } : {}) } : { type: "text", text: words })
    }
    last = m.index + m[0].length
  }
  if (last < source.length) out.push({ type: "text", text: source.slice(last) })
  return out
}

/**
 * Inline parts back to post markup (the formatting editor writes this): the exact reverse of parseInline. A run of
 * bold words and bold links is written once ("**see [the fees](/fees) first**"); a link that is bold on its own is
 * "[**words**](address)", as imported articles have it. Spaces at the edge of bold or italic words stay outside the
 * markers, so the markup always reads back the same. `lineBreak`: "\n" in paragraphs, "<br>" in list items and cells.
 */
export function partsToMarkup(parts: Inline[], lineBreak = "\n"): string {
  const wrap = (marker: string, inner: string) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner)!
    return m[2] ? `${m[1]}${marker}${m[2]}${marker}${m[3]}` : inner
  }
  const link = (p: Extract<Inline, { type: "link" }>, bold: boolean) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text)!
    return m[2] ? `${m[1]}[${bold ? `**${m[2]}**` : m[2]}](${p.href})${m[3]}` : p.text
  }
  const boldish = (p: Inline | undefined) => p?.type === "strong" || (p?.type === "link" && Boolean(p.strong))
  let out = ""
  for (let i = 0; i < parts.length; ) {
    const p = parts[i]
    if (p.type === "br") out += lineBreak
    else if (p.type === "text") out += p.text
    else if (p.type === "em") out += wrap("*", p.text)
    else if (p.type === "link" && !p.strong) out += link(p, false)
    if (!boldish(p)) {
      i++
      continue
    }
    const run: Inline[] = []
    while (i < parts.length && boldish(parts[i])) run.push(parts[i++])
    if (run.length === 1 && run[0].type === "link") out += link(run[0], true)
    else out += wrap("**", run.map((r) => (r.type === "link" ? link({ ...r, strong: false }, false) : r.text)).join(""))
  }
  return out
}

/** The reverse, for importing structured articles. */
export function toMarkup(parts: { type: string; text: string; href?: string }[]): string {
  return parts
    .map((p) => (p.type === "strong" ? `**${p.text}**` : p.type === "emphasis" || p.type === "em" ? `*${p.text}*` : p.type === "link" && p.href ? `[${p.text}](${p.href})` : p.text))
    .join("")
}

export const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean)

/** List items with their sub-points: a line starting with "- " belongs to the item above it. */
export function listItems(items: string[]): { text: string; sub: string[] }[] {
  const out: { text: string; sub: string[] }[] = []
  for (const line of items) {
    const sub = /^-\s+(.*)$/.exec(line)
    if (sub && out.length) out[out.length - 1].sub.push(sub[1])
    else out.push({ text: sub ? sub[1] : line, sub: [] })
  }
  return out
}

/** Words a reader reads (markup, addresses and cell separators left out), for "N min read". */
export function wordCount(blocks: { text: string }[]): number {
  return blocks
    .map((b) => b.text.replace(/\]\([^)]*\)/g, " ").replace(/\*\*|\*|\[|<br\s*\/?>|\|/gi, " ").replace(/^(-|\d+\.)\s+/gm, " "))
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length
}

/** A numbered list that continues an earlier one starts with its first number: "7. Seventh item". */
export function numberedStart(text: string): { start: number | undefined; items: string[] } {
  const items = lines(text)
  const m = /^(\d{1,3})\.\s+/.exec(items[0] ?? "")
  if (!m || m[1] === "1") return { start: undefined, items: m ? [items[0].slice(m[0].length), ...items.slice(1)] : items }
  return { start: Number(m[1]), items: [items[0].slice(m[0].length), ...items.slice(1)] }
}
export const tableRows = (text: string) => lines(text).map((row) => row.split(" | ").map((c) => c.trim()))

/** Heading anchors for a contents list: "Why it matters" → "why-it-matters" (unique within the post). */
export function headingIds(blocks: PostBlock[]): Map<string, string> {
  const ids = new Map<string, string>()
  const used = new Set<string>()
  for (const b of blocks) {
    if (b.kind !== "heading" && b.kind !== "subheading" && b.kind !== "minorheading") continue
    let id = b.text.toLowerCase().replace(/<[^>]*>|\*|\[|\]\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "section"
    for (let n = 2; used.has(id); n++) id = `${id.replace(/-\d+$/, "")}-${n}`
    used.add(id)
    ids.set(b.key, id)
  }
  return ids
}

/** The block kinds that hold words (the ones a block can be turned into). */
export const TEXT_BLOCKS: PostBlockKind[] = ["paragraph", "heading", "subheading", "minorheading", "list", "numbered", "quote", "table"]

/**
 * A block's words when staff turn it into another kind: list items become lines of a paragraph and back, table rows
 * become lines, and headings keep plain words only (a heading has no bold or links).
 */
export function convertBlockText(from: PostBlockKind, to: PostBlockKind, text: string): string {
  const plain = (t: string) => parseInline(t).map((p) => (p.type === "br" ? " " : p.text)).join("")
  const items =
    from === "list" || from === "numbered"
      ? (from === "numbered" ? numberedStart(text).items : lines(text)).map((l) => l.replace(/^-\s+/, "").replace(/<br\s*\/?>/gi, " "))
      : from === "table"
        ? tableRows(text).map((row) => row.filter((c) => c.replace(/​/g, "").trim()).join(" – "))
        : text.split("\n")
  const kept = items.map((l) => l.trim()).filter(Boolean)
  if (to === "heading" || to === "subheading" || to === "minorheading") return plain(kept.join(" ")).replace(/\s+/g, " ").trim()
  if (to === "table") return kept.map((l) => l.replace(/\|/g, "/")).join("\n")
  return kept.join("\n")
}

/** A post as a document (used by the importer). */
export function postToDoc(post: Omit<Post, "blocks"> & { blocks: Omit<PostBlock, "key">[] }): PageDoc {
  const elements: PageDoc["elements"] = {
    "post.title": { text: post.title },
    "post.summary": { text: post.summary },
    "post.category": { text: post.category },
    "post.date": { text: post.date },
    ...(post.image?.src ? { "post.image": { src: post.image.src, alt: post.image.alt } } : {}),
  }
  const items: ListItem[] = []
  post.blocks.forEach((b, i) => {
    const key = `n${i + 1}`
    items.push({ key, variant: b.kind })
    if (b.kind === "image") elements[`post.body.${key}.image`] = { src: b.image?.src ?? "", alt: b.image?.alt ?? "" }
    else if (b.kind !== "spacer") elements[`post.body.${key}.text`] = { text: b.text }
  })
  return { v: 2, elements, lists: { "post.body": { items } } }
}
