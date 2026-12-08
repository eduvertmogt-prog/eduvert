import { POST_RULES, type PostBlock, type PostBlockKind } from "./post"
import { validateDoc, type SiteRules } from "./schema"

/**
 * Importing existing articles as editor posts (run once per site, see each site's scripts/import-posts-to-editor.ts).
 *
 * htmlToBlocks turns article HTML (WordPress output) into post blocks without any HTML surviving: paragraphs keep
 * **bold**, *italic* and [links](…) as the post markup, lists become one line per item, tables one row per line, and
 * headings h1–h2 → heading, h3 → small heading, h4–h6 → smallest heading. Wrappers (div, span, figure, section) are
 * opened up; scripts, styles and iframes are dropped. Text in anything unknown is kept as a plain paragraph.
 */
type Node = { tag: string; attrs: string; children: Node[] } | string

const VOID = new Set(["br", "img", "hr", "meta", "link", "input", "source", "wbr", "col"])
const DROP = new Set(["script", "style", "iframe", "noscript", "template", "svg", "form", "button"])

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", times: "×", copy: "©" }
export const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENTITIES[e.toLowerCase()] ?? m),
  )

function parse(html: string): Node[] {
  const root: { tag: string; attrs: string; children: Node[] } = { tag: "#root", attrs: "", children: [] }
  const stack = [root]
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (m[0].startsWith("<!--")) continue
    if (m[4] !== undefined) {
      stack[stack.length - 1].children.push(decodeEntities(m[4]))
      continue
    }
    const tag = m[2].toLowerCase()
    if (m[1]) {
      // Close the nearest matching open tag (forgiving of sloppy markup).
      const at = stack.map((n) => n.tag).lastIndexOf(tag)
      if (at > 0) stack.length = at
      continue
    }
    const node = { tag, attrs: m[3] ?? "", children: [] as Node[] }
    stack[stack.length - 1].children.push(node)
    if (!VOID.has(tag) && !m[3]?.trim().endsWith("/")) stack.push(node)
  }
  return root.children
}

const attr = (attrs: string, name: string) => decodeEntities(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs)?.slice(1).find((v) => v !== undefined) ?? "")
// Non-breaking spaces stay (they decide where lines wrap); other runs of spaces collapse as in HTML.
const squash = (text: string) => text.replace(/[ \t\r\f\v]+/g, " ").replace(/ *\n */g, "\n")

/** Bold or italic words in markup; line breaks inside the tag (<strong><br></strong>) stay outside the markers. */
function emphasis(marker: string, inner: string) {
  const core = inner.trim()
  const before = /^\s*\n/.test(inner) ? "\n" : ""
  const after = /\n\s*$/.test(inner) && core ? "\n" : ""
  return core ? `${before} ${marker}${core}${marker} ${after}` : inner.includes("\n") ? "\n" : ""
}

/** Inline content → post markup. Links outside the site's rules (javascript: etc.) keep only their words. */
function inline(nodes: Node[]): string {
  let out = ""
  for (const n of nodes) {
    // Newlines in the HTML source are just spaces; only <br> is a line break.
    if (typeof n === "string") out += n.replace(/[\r\n]+/g, " ")
    else if (DROP.has(n.tag)) continue
    else if (n.tag === "br") out += "\n"
    else if (n.tag === "strong" || n.tag === "b") out += emphasis("**", inline(n.children))
    else if (n.tag === "em" || n.tag === "i") out += emphasis("*", inline(n.children))
    else if (n.tag === "a") {
      const words = inline(n.children).trim()
      const href = attr(n.attrs, "href")
      // A link whose words are all bold stays a bold link: [**words**](address).
      const bold = /^\*\*[^*]+\*\*$/.test(words)
      const plainWords = words.replace(/\*\*/g, "")
      out += words && /^(\/(?!\/)|https?:\/\/|mailto:)/i.test(href) ? ` [${bold ? `**${plainWords}**` : plainWords}](${href}) ` : words
    } else out += inline(n.children)
  }
  // Markers were padded with spaces; tidy spaces next to punctuation and around line breaks.
  return squash(out).replace(/ +([,.;:!?)])/g, "$1").replace(/\( +/g, "(").replace(/ {2,}/g, " ")
}

const plain = (nodes: Node[]): string => nodes.map((n) => (typeof n === "string" ? n : DROP.has(n.tag) ? "" : n.tag === "br" ? " " : plain(n.children))).join("")

export function htmlToBlocks(html: string): Omit<PostBlock, "key">[] {
  const blocks: Omit<PostBlock, "key">[] = []
  const push = (kind: PostBlockKind, text: string) => {
    // Spaces are trimmed; a paragraph's own line breaks (a leading <br>) are kept.
    const t = text.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/^[ \t]+|[ \t]+$/g, "")
    if (t.trim()) blocks.push({ kind, text: kind === "paragraph" ? t : t.trim() })
  }
  const walk = (nodes: Node[]) => {
    let loose: Node[] = []
    const flush = () => {
      if (loose.length) push("paragraph", inline(loose).replace(/\n+/g, " "))
      loose = []
    }
    for (const n of nodes) {
      if (typeof n === "string" || ["strong", "b", "em", "i", "a", "span", "br", "code", "small", "sup", "sub", "u", "mark"].includes(n.tag)) {
        if (typeof n === "string" && !n.trim() && !loose.length) continue
        if (typeof n !== "string" && n.tag === "span" && n.children.some((c) => typeof c !== "string" && ["p", "ul", "ol", "table", "h2", "h3", "h4"].includes(c.tag))) {
          flush()
          walk(n.children)
        } else loose.push(n)
        continue
      }
      flush()
      if (DROP.has(n.tag)) continue
      if (/^h[1-6]$/.test(n.tag)) {
        const level = Number(n.tag[1])
        push(level <= 2 ? "heading" : level === 3 ? "subheading" : "minorheading", plain(n.children).replace(/\s+/g, " "))
      } else if (n.tag === "p") {
        const text = inline(n.children).replace(/\n{2,}/g, "\n") // a <br> stays a line break
        // A paragraph holding only a non-breaking space is a deliberate gap: keep it as an empty line.
        if (!text.trim() && /\u00a0/.test(plain(n.children))) blocks.push({ kind: "spacer", text: "" })
        else push("paragraph", text)
      }
      else if (n.tag === "ul" || n.tag === "ol") {
        // An item with a list inside: its own words, then each sub-point on a line starting with "- ".
        const items = n.children
          .filter((c): c is Exclude<Node, string> => typeof c !== "string" && c.tag === "li")
          .flatMap((li) => {
            const nested = li.children.filter((c): c is Exclude<Node, string> => typeof c !== "string" && (c.tag === "ul" || c.tag === "ol"))
            const own = inline(li.children.filter((c) => !nested.includes(c as never))).trim().replace(/\n+/g, " <br> ")
            const subs = nested.flatMap((list) => list.children.filter((c): c is Exclude<Node, string> => typeof c !== "string" && c.tag === "li").map((sub) => `- ${inline(sub.children).trim().replace(/\n+/g, " <br> ")}`))
            return [own, ...subs]
          })
        const start = Number(attr(n.attrs, "start")) || 1
        const kept = items.filter(Boolean)
        // A list that continues an earlier one keeps its numbering: the first item carries its number ("7. …").
        if (n.tag === "ol" && start > 1 && kept.length) kept[0] = `${start}. ${kept[0]}`
        push(n.tag === "ol" ? "numbered" : "list", kept.join("\n"))
      } else if (n.tag === "blockquote") push("quote", inline(n.children).replace(/\n+/g, " "))
      else if (n.tag === "table") {
        const rows: string[] = []
        const collect = (list: Node[]) => {
          for (const c of list) {
            if (typeof c === "string") continue
            if (c.tag === "tr") rows.push(c.children.filter((x): x is Exclude<Node, string> => typeof x !== "string" && (x.tag === "td" || x.tag === "th")).map((cell) => inline(cell.children).trim().replace(/\n+/g, " <br> ").replace(/\|/g, "/")).join(" | "))
            else collect(c.children)
          }
        }
        collect(n.children)
        push("table", rows.join("\n"))
      } else if (n.tag === "img") {
        const src = attr(n.attrs, "src")
        if (src) blocks.push({ kind: "image", text: "", image: { src, alt: attr(n.attrs, "alt") } })
      } else walk(n.children) // div, section, figure, article, li outside a list, …
    }
    flush()
  }
  walk(parse(html))
  return blocks
}

/** Signs in to a site's editor API (local test account) and creates posts through it, as a person would. */
export async function editorClient(base: string, email: string, password: string) {
  const origin = new URL(base).origin
  const signIn = await fetch(`${origin}/edit/api/session`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ email, password }) })
  if (!signIn.ok) throw new Error(`Sign-in failed: ${signIn.status} ${await signIn.text()}`)
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0]
  const call = async (path: string, method: string, body?: unknown) => {
    const r = await fetch(`${origin}${path}`, { method, headers: { "content-type": "application/json", origin, cookie }, body: body === undefined ? undefined : JSON.stringify(body) })
    const out = (await r.json().catch(() => ({}))) as Record<string, unknown>
    return { status: r.status, body: out }
  }
  return {
    existing: async () => new Set(((await call("/edit/api/docs", "GET")).body.docs as { key: string }[]).map((d) => d.key)),
    createPost: (title: string, slug: string, doc: unknown) => call("/edit/api/docs", "POST", { kind: "post", title, slug, doc }),
  }
}

/** The inner HTML of the first element with this class in a rendered page (used to read a site's own article body). */
export function innerHtmlByClass(html: string, className: string): string | null {
  const open = new RegExp(`<([a-z][a-z0-9]*)\\b[^>]*\\bclass="[^"]*\\b${className}\\b[^"]*"[^>]*>`, "i").exec(html)
  if (!open) return null
  const tag = open[1].toLowerCase()
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, "gi")
  re.lastIndex = open.index + open[0].length
  let depth = 1
  for (let m = re.exec(html); m; m = re.exec(html)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return html.slice(open.index + open[0].length, m.index)
  }
  return null
}

/* ---------- writing imported posts straight to a site's editor database ---------- */

const POST_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){0,24}$/

export interface ImportPost {
  slug: string
  title: string
  doc: unknown
}

export interface ImportResult {
  total: number
  /** Addresses already in the editor (including posts in the bin): left exactly as they are. */
  alreadyThere: string[]
  toImport: string[]
  imported: number
}

/**
 * Imports posts the way the editor's own "new post" does (server.ts createDoc: the same checks, `validateDoc` with the
 * post rules, the same two rows) but straight into the site's database. Production editors sign in only through the CRM,
 * so a script can't use the API route `editorClient` calls; this is the production path.
 *
 * - Every post is checked before anything is written: one invalid post stops the run and nothing changes.
 * - One transaction; an address that is already in the editor is skipped (`on conflict do nothing`), so running it again
 *   creates no duplicates and never overwrites a post staff have edited.
 * - Posts are drafts: visitors keep the coded article until staff publish an edit. `write: false` is a dry run.
 */
export async function importPostsToDatabase(options: {
  url: string
  staffEmail: string
  postPrefix: string
  posts: ImportPost[]
  rules: { site: SiteRules; docs: Record<string, unknown> }
  write: boolean
}): Promise<ImportResult> {
  const seen = new Set<string>()
  const prepared = options.posts.map((p) => {
    const key = `page:${options.postPrefix}/${p.slug}`
    if (!POST_SLUG.test(p.slug) || p.slug.length > 140) throw new Error(`${p.slug}: the address doesn't fit the editor's rules.`)
    if (p.title.trim().length < 3 || p.title.length > 140) throw new Error(`${p.slug}: the title must be 3 to 140 characters.`)
    if (options.rules.docs[key]) throw new Error(`${p.slug}: that address belongs to one of the site's fixed pages.`)
    if (seen.has(key)) throw new Error(`${p.slug}: listed twice.`)
    seen.add(key)
    try {
      return { key, title: p.title.trim(), doc: validateDoc(p.doc, options.rules.site, POST_RULES) }
    } catch (error) {
      throw new Error(`${p.slug}: ${(error as Error).message}`)
    }
  })
  const { Pool, neonConfig } = await import("@neondatabase/serverless")
  if (typeof WebSocket !== "undefined") neonConfig.webSocketConstructor = WebSocket
  const pool = new Pool({ connectionString: options.url })
  const client = await pool.connect()
  try {
    const staff = (await client.query(`select id from ve_staff where lower(email) = lower($1) and active`, [options.staffEmail])).rows[0] as { id: string } | undefined
    if (!staff) throw new Error(`No active editor account for ${options.staffEmail}.`)
    const rows = (await client.query(`select path from ve_pages where path = any($1::text[])`, [prepared.map((p) => p.key)])).rows as { path: string }[]
    const there = new Set(rows.map((r) => r.path))
    const todo = prepared.filter((p) => !there.has(p.key))
    const result: ImportResult = { total: prepared.length, alreadyThere: [...there].sort(), toImport: todo.map((p) => p.key), imported: 0 }
    if (!options.write) return result
    await client.query("begin")
    try {
      for (const p of todo) {
        const r = await client.query(
          `with made as (
             insert into ve_pages (path, kind, title, draft, draft_rev, draft_updated_at, draft_updated_by, created_by)
             values ($1, 'post', $2, $3::jsonb, 1, now(), $4, $4)
             on conflict (path) do nothing
             returning path)
           insert into ve_versions (path, kind, doc, rev, created_by, note)
           select path, 'draft', $3::jsonb, 1, $4, 'Imported' from made returning path`,
          [p.key, p.title, JSON.stringify(p.doc), staff.id],
        )
        result.imported += r.rowCount ?? 0
      }
      await client.query("commit")
    } catch (error) {
      await client.query("rollback").catch(() => undefined)
      throw error
    }
    return result
  } finally {
    client.release()
    await pool.end()
  }
}
