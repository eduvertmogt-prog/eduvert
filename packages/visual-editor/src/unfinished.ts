import { lines, POST_BLOCKS, POST_DEFAULTS, POST_STARTER, POST_STARTER_LEGACY, tableRows, type PostBlockKind } from "./post"
import { ruleFor, type DocRules, type PageDoc, type SiteRules, type StartingWords } from "./schema"

/**
 * Unfinished content: template words still on a page when it goes to Review & publish. Shared by the server (which
 * refuses to publish) and the editor (which lists each finding and takes staff to it).
 *
 * - Pages built from the section library: every part still showing the words its section started with. The site's
 *   library says which of those words are "sample" text (never real content: blocks publishing) and which are generic
 *   "starter" wording (may be kept, but only through an explicit confirmation that is recorded).
 * - Blog posts: the starter words of new posts and new blocks ("A new post", "Write the paragraph here."), list and
 *   table lines still reading "First point" or "Column one", and image blocks without an image.
 * - Coded pages: items staff added to a list whose words nobody has typed yet (they show the list's starter words).
 * - Any page: edited text that is exactly one of those sample texts, or still contains a long sample sentence.
 *
 * Words are compared case-insensitively, ignoring punctuation, spacing and formatting marks, so "card name." and
 * "Card Name" are both caught, and typing the sample back in is caught too.
 */
export interface Unfinished {
  /** The element and its words: a confirmation covers exactly this wording on exactly this element. */
  key: string
  /** Editor id of the element (to select it on the page). */
  id: string
  level: "sample" | "starter"
  /** Where it is, in staff words: "Section 3 · Cards: card 2, card name". */
  where: string
  /** The words found. */
  text: string
  message: string
  fix: string
}

type Kind = "fixed" | "template" | "composed" | "post"

/** Words for comparing: lower case, no formatting marks, link addresses, punctuation or extra spaces. */
export const normalWords = (text: string) =>
  text
    .replace(/\]\([^)]*\)/g, " ")
    .replace(/<br\s*\/?>/gi, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()

const quote = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim()
  return `“${flat.length > 70 ? `${flat.slice(0, 70)}…` : flat}”`
}

/** Every sample text the site and the post design start with (for catching sample words typed anywhere). */
export function sampleTexts(site: SiteRules): string[] {
  const out = new Set<string>()
  const add = (words: StartingWords | undefined) => words?.level === "sample" && out.add(normalWords(words.text))
  for (const def of Object.values(site.sectionTypes ?? {})) {
    Object.values(def.copy?.words ?? {}).forEach(add)
    for (const list of Object.values(def.copy?.lists ?? {})) {
      list.coded.forEach((item) => Object.values(item).forEach(add))
      Object.values(list.added).forEach(add)
    }
  }
  for (const kind of POST_BLOCKS) {
    const starter = POST_STARTER[kind]
    if (!starter) continue
    out.add(normalWords(starter))
    for (const line of postLines(kind, starter)) out.add(normalWords(line))
  }
  POST_STARTER_LEGACY.forEach((t) => out.add(normalWords(t)))
  out.add(normalWords(POST_DEFAULTS.title))
  out.add(normalWords(POST_DEFAULTS.summary))
  out.delete("")
  return [...out]
}

/** The separate lines (lists) or cells (tables) of a post block, for finding starter lines left among real ones. */
function postLines(kind: PostBlockKind, text: string): string[] {
  if (kind === "list" || kind === "numbered") return lines(text).map((l) => l.replace(/^(-|\d{1,3}\.)\s+/, ""))
  if (kind === "table") return tableRows(text).flat()
  return []
}

/** `rules`: the document's own rules (coded pages), to find the fields of items staff added to its lists. */
export function unfinishedContent(kind: Kind, doc: PageDoc, site: SiteRules, rules?: DocRules): Unfinished[] {
  const samples = new Set(sampleTexts(site))
  // Long sample sentences are also caught when staff typed around them instead of replacing them.
  const sentences = [...samples].filter((s) => s.length >= 24)
  const out: Unfinished[] = []
  const seen = new Set<string>()
  const push = (id: string, level: Unfinished["level"], where: string, text: string, message: string, fix: string) => {
    const key = `${id}=${normalWords(text)}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ key, id, level, where, text, message, fix })
  }

  /** `own`: the words this part started with, if it is a library or post part. */
  const check = (id: string, text: string, own: StartingWords | undefined, where: string, part: string) => {
    const words = normalWords(text)
    if (!words) return // empty text is caught by the publishing checks
    if (own && words === normalWords(own.text)) {
      if (own.level === "sample")
        push(id, "sample", where, text, `${quote(text)} is the template's sample text, not real content. Visitors would see it exactly like this.`, `Select it on the page and type the real ${part}.`)
      else
        push(
          id,
          "starter",
          where,
          text,
          `${quote(text)} is the wording this section starts with, and nobody has changed it yet. It may be fine as it is.`,
          `Change it, or tick “Keep this wording” to publish it as it is. Your choice is recorded in the page history.`,
        )
      return
    }
    if (samples.has(words)) {
      push(id, "sample", where, text, `${quote(text)} is one of the template's sample texts, not real content.`, `Select it on the page and type the real ${part}.`)
      return
    }
    const inside = sentences.find((s) => words.includes(s))
    if (inside) push(id, "sample", where, text, `This still contains the template's sample sentence ${quote(inside)}.`, `Select it on the page and replace that sentence with real words.`)
  }

  if (kind === "composed") {
    ;(doc.sections ?? []).forEach((section, n) => {
      const def = site.sectionTypes?.[section.type]
      const copy = def?.copy
      if (!copy) return
      const where = `Section ${n + 1} · ${def.label ?? section.type}`
      for (const [field, words] of Object.entries(copy.words ?? {})) {
        const id = `${section.id}.${field}`
        check(id, doc.elements[id]?.text ?? words.text, words, `${where}: ${words.label.toLowerCase()}`, words.label.toLowerCase())
      }
      for (const [listName, list] of Object.entries(copy.lists ?? {})) {
        const listId = `${section.id}.${listName}`
        const items = doc.lists?.[listId]?.items ?? list.coded.map((_, i) => ({ key: `o${i}` }))
        items.forEach((item, i) => {
          const own = item.key.startsWith("n") ? list.added : list.coded[Number(item.key.slice(1))]
          if (!own) return
          for (const [field, words] of Object.entries(own)) {
            const id = `${listId}.${item.key}.${field}`
            check(id, doc.elements[id]?.text ?? words.text, words, `${where}: ${list.itemLabel} ${i + 1}, ${words.label.toLowerCase()}`, words.label.toLowerCase())
          }
        })
      }
    })
    // Text typed into parts the library doesn't list (none today), and every other edited text.
    for (const [id, element] of Object.entries(doc.elements)) if (element.text !== undefined && !seen.has(`${id}=${normalWords(element.text)}`)) check(id, element.text, undefined, "Edited text", "words")
    return dedupe(out)
  }

  if (kind === "post") {
    const el = doc.elements
    const starter = (text: string, level: StartingWords["level"], label: string): StartingWords => ({ text, level, label })
    check("post.title", el["post.title"]?.text ?? POST_DEFAULTS.title, starter(POST_DEFAULTS.title, "sample", "Title"), "Post title", "title")
    check("post.summary", el["post.summary"]?.text ?? POST_DEFAULTS.summary, starter(POST_DEFAULTS.summary, "sample", "Summary"), "Post summary", "summary")
    check("post.category", el["post.category"]?.text ?? POST_DEFAULTS.category, starter(POST_DEFAULTS.category, "starter", "Category"), "Post category", "category")
    const items = doc.lists?.["post.body"]?.items ?? [{ key: "n1", variant: "paragraph" }]
    items.forEach((item, i) => {
      const blockKind = ((POST_BLOCKS as readonly string[]).includes(item.variant ?? "") ? item.variant : "paragraph") as PostBlockKind
      const where = `Block ${i + 1} · ${blockKind === "numbered" ? "numbered list" : blockKind === "list" ? "bulleted list" : blockKind === "subheading" ? "small heading" : blockKind === "minorheading" ? "smallest heading" : blockKind}`
      if (blockKind === "spacer") return
      if (blockKind === "image") {
        const image = el[`post.body.${item.key}.image`]
        if (!image?.src)
          push(`post.body.${item.key}.image`, "sample", where, "(no image)", "This image block has no image yet. Visitors would see an empty box saying “Choose an image”.", "Select the block and choose an image, or remove the block.")
        return
      }
      const id = `post.body.${item.key}.text`
      const text = el[id]?.text ?? POST_STARTER[blockKind]
      const label = blockKind.includes("heading") ? "heading" : blockKind === "table" ? "table" : blockKind === "quote" ? "quote" : blockKind === "paragraph" ? "paragraph" : "list"
      const parts = postLines(blockKind, text)
      if (parts.length) {
        const left = parts.filter((p) => samples.has(normalWords(p)))
        if (left.length)
          push(
            id,
            "sample",
            where,
            left.join(", "),
            `${left.length === parts.length ? "Every" : `${left.length} of ${parts.length}`} ${blockKind === "table" ? "cell" : "line"}${left.length === 1 && left.length !== parts.length ? " is" : "s are"} still the starter words: ${left.map(quote).join(", ")}.`,
            `Select the ${label} and replace ${left.length === 1 ? "it" : "them"} with real words, or remove the block.`,
          )
        return
      }
      check(id, text, starter(POST_STARTER[blockKind], "sample", label), where, label)
    })
    for (const [id, element] of Object.entries(el)) if (element.text !== undefined && !id.startsWith("post.")) check(id, element.text, undefined, "Edited text", "words")
    return dedupe(out)
  }

  // Coded pages and shared designs: items staff added whose words were never typed, and text staff typed.
  for (const [listId, state] of Object.entries(doc.lists ?? {})) {
    const rule = ruleFor(rules?.lists, listId)
    if (!rule?.fields || listId === "post.body") continue
    const name = listId.split(".").pop()!.replace(/[-_]+/g, " ")
    state.items.forEach((item, i) => {
      if (!item.key.startsWith("n")) return
      for (const field of Object.keys(rule.fields!)) {
        const id = `${listId}.${item.key}.${field}`
        if (doc.elements[id]?.text !== undefined) continue
        push(id, "sample", `List “${name}”, item ${i + 1}: ${field}`, "(starter words)", `This item was added to the list, but nobody has typed its ${field} yet, so it still shows the list's starter words.`, `Select it on the page and type the real ${field}, or remove the item.`)
      }
    })
  }
  for (const [id, element] of Object.entries(doc.elements)) if (element.text !== undefined) check(id, element.text, undefined, "Edited text", "words")
  return dedupe(out)
}

/** One finding per element: a sample-text finding wins over a starter one. */
function dedupe(list: Unfinished[]): Unfinished[] {
  const byId = new Map<string, Unfinished>()
  for (const u of list) {
    const had = byId.get(u.id)
    if (!had || (had.level === "starter" && u.level === "sample")) byId.set(u.id, u)
  }
  return [...byId.values()]
}
