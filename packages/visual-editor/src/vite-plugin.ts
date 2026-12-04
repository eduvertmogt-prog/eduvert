import { basename, relative } from "node:path"
import { createRequire } from "node:module"
import type { Plugin } from "vite"

/**
 * Prepares coded components for the visual editor at build time, so every page does not need hand-written ids.
 *
 * For each opted-in .tsx file, every visible HTML element (not svg internals, form fields, scripts…) gets:
 * - `data-ve="<file>.<component>.<tag><n>"` (plus `.<index>` inside `.map()` loops): a stable id derived from where
 *   the element is in the code, so staff overrides (styles, position, size) find it again on every render;
 * - for elements whose content is plain text or data (no nested elements): a text hook, so staff can replace the
 *   words; `data-ve-t="lit"` (words written in the code) or `"data"` (words from data such as a course record);
 * - for <img>: hooks on src / alt / srcSet so staff can swap the image.
 * Elements that already carry hand-written editor ids keep them. Auto attributes are placed first, so editor
 * attributes passed in through `{...props}` override them.
 * The hooks read the page's document through `virtual:ve-runtime`: a per-request React cache in server components and
 * a React context in client components, so server and browser render the same text.
 *
 * Parsing uses Rolldown's parser (oxc), which ships with Vite; TypeScript 7 no longer has a JavaScript compiler API.
 * Ids change only when the element's tag, or the number of same-tag elements before it in its component, changes.
 * The editor lists edits whose element no longer exists, so a code change never silently moves an edit elsewhere.
 */

const SKIP_TAGS = new Set([
  "script", "style", "title", "meta", "link", "head", "html", "body", "template", "noscript", "option", "optgroup", "input",
  "textarea", "select", "br", "hr", "source", "track", "wbr", "col", "colgroup", "param", "iframe", "dialog", "form",
])

export interface VeAutoOptions {
  /** Project root (ids must not depend on where the repo lives). */
  root: string
  /** Which files to prepare (paths relative to root). */
  include: (file: string) => boolean
  /**
   * Files that render on every page (header, footer): their elements read the site-wide document instead of the
   * page's, so they are edited once for the whole site.
   */
  shared?: (file: string) => boolean
  /** Absolute paths of the two runtime modules. */
  runtimeServer: string
  runtimeClient: string
}

type Node = { type: string; start: number; end: number; [key: string]: unknown }
type ParseAst = (code: string, options: { lang: "tsx" }) => Node

let parser: ParseAst | null = null
async function loadParser(): Promise<ParseAst> {
  if (parser) return parser
  const require = createRequire(import.meta.url)
  const mod = (await import(require.resolve("rolldown/parseAst", { paths: [require.resolve("vite")] }))) as { parseAst: ParseAst }
  parser = mod.parseAst
  return parser
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "x"

export function veAutoPlugin(options: VeAutoOptions): Plugin {
  return {
    name: "eduvert-ve-auto",
    enforce: "pre",
    resolveId(source) {
      if (source !== "virtual:ve-runtime") return null
      const env = (this as unknown as { environment?: { name?: string } }).environment?.name
      return env === "rsc" ? options.runtimeServer : options.runtimeClient
    },
    async transform(code, id) {
      const file = id.split("?")[0]
      if (!file.endsWith(".tsx")) return null
      const rel = relative(options.root, file)
      if (rel.startsWith("..") || !options.include(rel)) return null
      const out = annotate(code, rel, await loadParser(), options.shared?.(rel) ?? false)
      return out ? { code: out, map: null } : null
    },
  }
}

const isNode = (v: unknown): v is Node => Boolean(v && typeof v === "object" && typeof (v as Node).type === "string")

function children(node: Node): Node[] {
  const out: Node[] = []
  for (const key of Object.keys(node)) {
    if (key === "parent") continue
    const v = node[key]
    if (Array.isArray(v)) {
      for (const x of v) if (isNode(x)) out.push(x)
    } else if (isNode(v)) {
      out.push(v)
    }
  }
  return out
}

function containsJsx(node: Node): boolean {
  if (node.type === "JSXElement" || node.type === "JSXFragment") return true
  return children(node).some(containsJsx)
}

/** Returns the transformed source, or null when nothing in the file needs preparing. Exported for tests. */
export function annotate(code: string, rel: string, parse: ParseAst, shared = false): string | null {
  let program: Node
  try {
    program = parse(code, { lang: "tsx" })
  } catch {
    return null // leave files the parser can't read untouched
  }
  const fileKey = slug(basename(rel).replace(/\.tsx$/, ""))
  const edits: { at: number; end?: number; text: string }[] = []
  const counters = new Map<string, number>()
  const addedIndex = new Map<Node, string>()
  const parents = new Map<Node, Node>()
  let used = false

  const componentOf = (node: Node): string => {
    for (let n = parents.get(node); n; n = parents.get(n)) {
      if (n.type === "FunctionDeclaration" && isNode(n.id) && /^[A-Z]/.test(String(n.id.name))) return String(n.id.name)
      if (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression") {
        const p = parents.get(n)
        if (p?.type === "VariableDeclarator" && isNode(p.id) && /^[A-Z]/.test(String(p.id.name))) return String(p.id.name)
      }
    }
    return "file"
  }

  /** Index expressions of the enclosing `.map(…)` callbacks, outermost first. */
  const mapIndexes = (node: Node): string[] => {
    const out: string[] = []
    for (let n = parents.get(node); n; n = parents.get(n)) {
      if (n.type !== "ArrowFunctionExpression" && n.type !== "FunctionExpression") continue
      const call = parents.get(n)
      if (!call || call.type !== "CallExpression" || (call.arguments as Node[])[0] !== n) continue
      const callee = call.callee as Node
      if (callee.type !== "MemberExpression" || (callee.property as Node)?.name !== "map") continue
      const params = n.params as Node[]
      if (params[1]?.type === "Identifier") {
        out.unshift(String(params[1].name))
        continue
      }
      let name = addedIndex.get(n)
      if (!name) {
        name = `__vei${addedIndex.size + 1}`
        addedIndex.set(n, name)
        const first = params[0]
        if (!first) {
          // `() => …`: give it parameters.
          const open = code.indexOf("(", n.start)
          edits.push({ at: open + 1, text: `_veItem, ${name}` })
        } else if (n.type === "ArrowFunctionExpression" && !code.slice(n.start, first.start).includes("(")) {
          edits.push({ at: first.start, text: "(" })
          edits.push({ at: first.end, text: `, ${name})` })
        } else {
          // After the first parameter, including any type annotation.
          const end = isNode(first.typeAnnotation) ? (first.typeAnnotation as Node).end : first.end
          edits.push({ at: end, text: `, ${name}` })
        }
      }
      out.unshift(name)
    }
    return out
  }

  const attrName = (a: Node) => {
    const name = a.name as Node
    return name.type === "JSXNamespacedName" ? `${(name.namespace as Node).name}:${(name.name as Node).name}` : String(name.name)
  }
  const hasExplicitVe = (attrs: Node[]) =>
    attrs.some((a) => (a.type === "JSXAttribute" && attrName(a).startsWith("data-ve")) || (a.type === "JSXSpreadAttribute" && /\bve[A-Z]?\w*\(|\bveAttrs\b/.test(code.slice(a.start, a.end))))

  const visit = (node: Node, parent: Node | null) => {
    if (parent) parents.set(node, parent)
    if (node.type === "JSXElement") {
      const opening = node.openingElement as Node
      const nameNode = opening.name as Node
      const tag = nameNode.type === "JSXIdentifier" ? String(nameNode.name) : ""
      if (tag === "svg") return // never descend into svg internals
      const attrs = opening.attributes as Node[]
      if (/^[a-z][a-z0-9]*$/.test(tag) && !SKIP_TAGS.has(tag) && !hasExplicitVe(attrs)) {
        const component = componentOf(node)
        const counterKey = `${component}|${tag}`
        const n = (counters.get(counterKey) ?? 0) + 1
        counters.set(counterKey, n)
        const base = `${fileKey}.${slug(component)}.${tag}${n}`
        const indexes = mapIndexes(node)
        const idExpr = indexes.length ? `\`${base}${indexes.map((i) => `.\${${i}}`).join("")}\`` : JSON.stringify(base)
        // The element's editor attributes come from the runtime: all of them in the editor and the checks, and for
        // visitors only on elements that carry a published edit (their styles target it), so visitor pages stay lean.
        let textKind = ""
        let isImage = false
        const kids = (node.children as Node[]).filter(
          (c) => !(c.type === "JSXText" && /^\s*$/.test(String(c.value))) && !(c.type === "JSXExpressionContainer" && (c.expression as Node).type === "JSXEmptyExpression"),
        )
        const textOnly = kids.length > 0 && kids.every((c) => c.type === "JSXText" || (c.type === "JSXExpressionContainer" && !containsJsx(c.expression as Node)))
        if (textOnly && !attrs.some((a) => a.type === "JSXAttribute" && attrName(a) === "dangerouslySetInnerHTML")) {
          const literal = kids.every((c) => c.type === "JSXText")
          textKind = literal ? "lit" : "data"
          const all = node.children as Node[]
          const start = all[0].start
          const end = all[all.length - 1].end
          edits.push({ at: start, end, text: `{__veT(${idExpr}) ?? <>${code.slice(start, end)}</>}` })
          used = true
        }
        if (tag === "img") {
          for (const a of attrs) {
            if (a.type !== "JSXAttribute" || !a.value) continue
            const name = attrName(a)
            const value = a.value as Node
            const expr = value.type === "Literal" ? code.slice(value.start, value.end) : value.type === "JSXExpressionContainer" ? code.slice((value.expression as Node).start, (value.expression as Node).end) : null
            const fn = name === "src" ? "__veSrc" : name === "alt" ? "__veAlt" : name === "srcSet" || name === "sizes" ? "__veSet" : null
            if (expr && fn) {
              edits.push({ at: value.start, end: value.end, text: `{${fn}(${idExpr}, ${expr})}` })
              used = true
            }
          }
          isImage = true
        }
        edits.push({ at: nameNode.end, text: ` {...__veA(${idExpr}${textKind || isImage ? `, ${JSON.stringify(textKind)}` : ""}${isImage ? `, "image"` : ""})}` })
        used = true
      }
    }
    for (const child of children(node)) visit(child, node)
  }

  visit(program, null)
  if (!edits.length) return null
  edits.sort((a, b) => b.at - a.at || (b.end ?? b.at) - (a.end ?? a.at))
  let out = code
  for (const e of edits) out = out.slice(0, e.at) + e.text + out.slice(e.end ?? e.at)
  if (used) {
    const directive = /^\s*(["'])use client\1;?[ \t]*\n?/.exec(out)
    const importLine = shared
      ? `import { __veSA as __veA, __veST as __veT, __veSSrc as __veSrc, __veSAlt as __veAlt, __veSSet as __veSet } from "virtual:ve-runtime";\n`
      : `import { __veA, __veT, __veSrc, __veAlt, __veSet } from "virtual:ve-runtime";\n`
    out = directive ? out.slice(0, directive[0].length) + importLine + out.slice(directive[0].length) : importLine + out
  }
  return out
}
