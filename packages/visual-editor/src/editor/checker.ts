import { contrast, gradientColors, hex, lowPercentile, over, parseColor, requiredContrast, WHITE, type RGBA } from "../color"
import type { PageDoc } from "../schema"

/**
 * Publishing checks. Run in the editor (they need a real browser layout) on the saved draft and on the original coded
 * page (no edits at all), side by side, at desktop, tablet and mobile widths, with animations settled (`?ve=check`).
 * Anything edits make worse than the coded design blocks publishing, including problems an earlier publish already
 * put live: the live version is never trusted as the baseline. Problems the coded design itself has are warnings.
 *
 * - Contrast: text against what is really behind it (background colours, gradients and pixels of background images).
 * - Overlap: text, images, buttons and cards that now overlap other content.
 * - Covered buttons and links: hit-tested at their centre, as a visitor's tap would be.
 * - Sideways scrolling: content pushed past the screen edge.
 * - Clipped or empty text.
 * The server refuses to publish a revision without a passing result for exactly that revision.
 */

export const CHECKER_VERSION = 8
export type CheckDevice = "desktop" | "tablet" | "mobile"
export type IssueKind = "contrast" | "overlap" | "covered" | "overflow" | "clipped" | "empty" | "orphan" | "load" | "unverifiable" | "wording"

export interface Issue {
  severity: "block" | "warn"
  kind: IssueKind
  device: CheckDevice
  width: number
  /** Editor id of the element to select (closest prepared element), if any. */
  id: string | null
  label: string
  message: string
  fix: string
  /** Page coordinates of the problem, for highlighting. */
  rect?: { x: number; y: number; w: number; h: number }
  /** The coded page already has this problem: not caused by an edit (shown apart, for the developers). */
  preexisting?: boolean
}

export interface CheckReport {
  version: number
  devices: CheckDevice[]
  widths: Record<CheckDevice, number>
  issues: Issue[]
  ranAt: string
  durationMs: number
  stats: { texts: number; controls: number; boxes: number }
  /** In a stored report only: the coded design's own problems left out of `issues` (see reportForRecord). */
  preexistingOmitted?: number
}

/** How many of the coded design's own problems a stored report keeps as examples. */
export const RECORD_PREEXISTING_EXAMPLES = 40

/**
 * The report as stored with the publishing record (the editor still shows the full report). Every issue an edit causes
 * is kept; the coded design's own problems are kept as a few examples and a count. A shared design checked on every
 * page that uses it (7 country pages: hundreds of those) otherwise made the record too large to store, and a design
 * that can't record its check can never be published.
 */
export function reportForRecord(report: CheckReport): CheckReport {
  const trim = (i: Issue): Issue => ({ ...i, label: i.label.slice(0, 200), message: i.message.slice(0, 400), fix: i.fix.slice(0, 400) })
  const own = report.issues.filter((i) => !i.preexisting)
  const old = report.issues.filter((i) => i.preexisting)
  const examples = old.slice(0, RECORD_PREEXISTING_EXAMPLES)
  const omitted = old.length - examples.length
  return { ...report, issues: [...own, ...examples].map(trim), ...(omitted > 0 ? { preexistingOmitted: omitted } : {}) }
}

const HEIGHTS: Record<CheckDevice, number> = { desktop: 900, tablet: 1180, mobile: 844 }
const DEVICE_LABEL: Record<CheckDevice, string> = { desktop: "desktop", tablet: "tablet", mobile: "phone" }

type Box = { x: number; y: number; w: number; h: number }
interface TextInfo {
  key: string
  el: HTMLElement
  box: Box
  ratio: number | null
  required: number
  clipped: boolean
}
interface Leaf {
  key: string
  el: Element
  kind: "text" | "image" | "control" | "card"
  box: Box
}
interface Snapshot {
  texts: Map<string, TextInfo>
  leaves: Leaf[]
  controlsCovered: Map<string, { el: Element; by: Element }>
  controlCount: number
  overflowX: boolean
  overflowCulprits: Element[]
  ids: Set<string>
  win: Window
}

/* ---------- loading the two versions ---------- */

function loadFrame(src: string, width: number, height: number): Promise<HTMLIFrameElement> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe")
    frame.setAttribute("aria-hidden", "true")
    frame.tabIndex = -1
    frame.style.cssText = `position:fixed;left:-30000px;top:0;width:${width}px;height:${height}px;border:0;opacity:0;pointer-events:none`
    const timer = window.setTimeout(() => reject(new Error(`The page took too long to load at ${width}px.`)), 45_000)
    frame.onload = async () => {
      window.clearTimeout(timer)
      try {
        const doc = frame.contentDocument!
        await doc.fonts?.ready
        // Load every image now (lazy images only load near the viewport).
        const images = Array.from(doc.images)
        images.forEach((img) => (img.loading = "eager"))
        await Promise.race([Promise.all(images.map((img) => img.decode().catch(() => undefined))), new Promise((r) => setTimeout(r, 4000))])
        await new Promise((r) => setTimeout(r, 500))
        resolve(frame)
      } catch (error) {
        reject(error)
      }
    }
    frame.src = src
    document.body.appendChild(frame)
  })
}

/* ---------- keys, labels, geometry ---------- */

function keyOf(el: Element, counts: Map<string, number>): string {
  const id = (el as HTMLElement).dataset?.ve
  if (id) {
    const n = (counts.get(id) ?? 0) + 1
    counts.set(id, n)
    return `ve:${id}#${n}`
  }
  const parts: string[] = []
  for (let n: Element | null = el; n && n.tagName !== "BODY"; n = n.parentElement) {
    let i = 1
    for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName) i++
    parts.unshift(`${n.tagName.toLowerCase()}${i}`)
  }
  return `p:${parts.join("/")}`
}

const TAG_NAMES: Record<string, string> = { H1: "Heading", H2: "Heading", H3: "Heading", H4: "Heading", P: "Text", A: "Link", BUTTON: "Button", IMG: "Image", LI: "List item", SPAN: "Text", LABEL: "Label" }
function labelOf(el: Element): string {
  const own = (el as HTMLElement).dataset?.veLabel
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim()
  const snippet = text ? ` “${text.slice(0, 40)}${text.length > 40 ? "…" : ""}”` : ""
  if (own) return `${own}${snippet}`
  if (el.tagName === "IMG") return `Image${(el as HTMLImageElement).alt ? ` “${(el as HTMLImageElement).alt.slice(0, 40)}”` : ""}`
  return `${TAG_NAMES[el.tagName] ?? "Element"}${snippet}`
}
const editorId = (el: Element) => ((el.closest("[data-ve]") as HTMLElement | null)?.dataset.ve ?? null)

function boxOf(el: Element, win: Window): Box {
  const r = el.getBoundingClientRect()
  return { x: r.left + win.scrollX, y: r.top + win.scrollY, w: r.width, h: r.height }
}
function textBox(el: Element, win: Window): Box | null {
  const range = el.ownerDocument.createRange()
  let box: DOMRect | null = null
  for (const node of Array.from(el.childNodes)) {
    if (node.nodeType !== Node.TEXT_NODE || !node.textContent?.trim()) continue
    range.selectNodeContents(node)
    const r = range.getBoundingClientRect()
    if (!r.width || !r.height) continue
    box = box ? new DOMRect(Math.min(box.left, r.left), Math.min(box.top, r.top), Math.max(box.right, r.right) - Math.min(box.left, r.left), Math.max(box.bottom, r.bottom) - Math.min(box.top, r.top)) : r
  }
  return box ? { x: box.left + win.scrollX, y: box.top + win.scrollY, w: box.width, h: box.height } : null
}
const area = (b: Box) => Math.max(0, b.w) * Math.max(0, b.h)
function intersection(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 ? w * h : 0
}

function visible(el: Element, win: Window): boolean {
  // Content folded away (a closed <details>, content-visibility: hidden) is not rendered for visitors at all.
  const check = (el as Element & { checkVisibility?: (o?: Record<string, boolean>) => boolean }).checkVisibility
  if (check && !check.call(el, { contentVisibilityAuto: false, opacityProperty: false, visibilityProperty: true })) return false
  const folded = el.closest("details:not([open])")
  if (folded && !el.closest("summary")) return false
  const cs = win.getComputedStyle(el)
  if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false
  let opacity = 1
  for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(win.getComputedStyle(n).opacity || 1)
  if (opacity < 0.1) return false
  const r = el.getBoundingClientRect()
  return r.width > 1 && r.height > 1
}

/* ---------- contrast ---------- */

const imageCache = new Map<string, Promise<{ data: ImageData; scale: number; width: number; height: number } | null>>()
function loadPixels(url: string) {
  if (!imageCache.has(url)) {
    imageCache.set(
      url,
      new Promise((resolve) => {
        const img = new Image()
        img.onload = () => {
          try {
            const scale = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight))
            const canvas = document.createElement("canvas")
            canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
            canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
            const ctx = canvas.getContext("2d", { willReadFrequently: true })!
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
            resolve({ data: ctx.getImageData(0, 0, canvas.width, canvas.height), scale, width: img.naturalWidth, height: img.naturalHeight })
          } catch {
            resolve(null) // another site's image: pixels can't be read
          }
        }
        img.onerror = () => resolve(null)
        img.src = url
      }),
    )
  }
  return imageCache.get(url)!
}

/**
 * What is painted under a text box, top to bottom: the browser's own paint order at a few points across the text
 * (elementsFromPoint), so a panel positioned behind the text counts even when it is not one of its parents (the
 * Study Abroad hero's white title sits on a separately positioned blue panel). Elements above the text are skipped.
 */
function paintedBelow(el: Element, text: Box, win: Window): Element[][] {
  const doc = el.ownerDocument
  const top = text.y - win.scrollY
  if (top < 0 || top + Math.min(text.h, 40) > win.innerHeight) win.scrollTo(0, Math.max(0, text.y - win.innerHeight / 2))
  const y = text.y - win.scrollY + text.h / 2
  const stacks: Element[][] = []
  for (const fx of [0.2, 0.5, 0.8]) {
    const stack = doc.elementsFromPoint(text.x - win.scrollX + text.w * fx, y)
    const at = stack.findIndex((n) => n === el || el.contains(n))
    stacks.push(at < 0 ? [] : stack.slice(at).filter((n) => !(el !== n && el.contains(n))))
  }
  return stacks
}

/** Colours behind a text box: background colours, gradients and background-image pixels of what is painted below it. */
async function backgroundSamples(el: Element, text: Box, win: Window): Promise<RGBA[] | null> {
  const stacks = paintedBelow(el, text, win).filter((stack) => stack.length)
  if (!stacks.length) return layerSamples(ancestors(el), text, win)
  const all: RGBA[] = []
  for (const stack of stacks) {
    const samples = await layerSamples(stack, text, win)
    if (!samples) return null
    all.push(...samples)
  }
  return all
}
const ancestors = (el: Element) => {
  const out: Element[] = []
  for (let n: Element | null = el; n; n = n.parentElement) out.push(n)
  return out
}

async function layerSamples(below: Element[], text: Box, win: Window): Promise<RGBA[] | null> {
  type Layer = { colors: RGBA[] } | { image: string; owner: Element }
  const layers: Layer[] = []
  for (const n of below) {
    const cs = win.getComputedStyle(n)
    // Invisible layers paint nothing (hit-testing still finds them).
    if (n !== below[0] && (Number(cs.opacity) < 0.05 || cs.visibility !== "visible")) continue
    const bgImage = cs.backgroundImage
    let opaque = false
    if (bgImage && bgImage !== "none") {
      const url = /url\(["']?([^"')]+)["']?\)/.exec(bgImage)?.[1]
      if (url) {
        layers.push({ image: new URL(url, n.ownerDocument.baseURI).href, owner: n })
        opaque = true
      } else if (/gradient/.test(bgImage)) {
        const stops = gradientColors(bgImage)
        if (stops.length) {
          layers.push({ colors: stops })
          opaque = stops.every((c) => c.a >= 0.99)
        }
      }
    }
    if (opaque) break
    const color = parseColor(cs.backgroundColor)
    if (color && color.a > 0) {
      layers.push({ colors: [color] })
      if (color.a >= 0.99) break
    }
  }
  // Composite from the bottom (an opaque layer, or the white page) up to the text.
  let samples: RGBA[] = [WHITE]
  for (const layer of layers.reverse()) {
    if ("colors" in layer) {
      samples = layer.colors.flatMap((c) => samples.map((s) => over(c, s)))
    } else {
      const pixels = await loadPixels(layer.image)
      if (!pixels) return null
      const ownerBox = boxOf(layer.owner, win)
      const cs = win.getComputedStyle(layer.owner)
      const size = cs.backgroundSize
      let scale = 1
      if (size.includes("cover")) scale = Math.max(ownerBox.w / pixels.width, ownerBox.h / pixels.height)
      else if (size.includes("contain")) scale = Math.min(ownerBox.w / pixels.width, ownerBox.h / pixels.height)
      else if (/^[\d.]+px/.test(size)) scale = parseFloat(size) / pixels.width
      const [px, py] = cs.backgroundPosition.split(" ")
      const offset = (pos: string | undefined, free: number) => (pos?.endsWith("%") ? (free * parseFloat(pos)) / 100 : parseFloat(pos ?? "0") || 0)
      const offX = offset(px, ownerBox.w - pixels.width * scale)
      const offY = offset(py ?? px, ownerBox.h - pixels.height * scale)
      const out: RGBA[] = []
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 3; j++) {
          const x = text.x + ((i + 0.5) / 6) * text.w - ownerBox.x
          const y = text.y + ((j + 0.5) / 3) * text.h - ownerBox.y
          const ix = Math.floor(((x - offX) / scale) * pixels.scale)
          const iy = Math.floor(((y - offY) / scale) * pixels.scale)
          if (ix < 0 || iy < 0 || ix >= pixels.data.width || iy >= pixels.data.height) continue
          const k = (iy * pixels.data.width + ix) * 4
          const d = pixels.data.data
          out.push(over({ r: d[k], g: d[k + 1], b: d[k + 2], a: d[k + 3] / 255 }, samples[0]))
        }
      }
      if (out.length) samples = out
    }
  }
  return samples
}

/* ---------- one version at one width ---------- */

async function snapshot(frame: HTMLIFrameElement, device: CheckDevice): Promise<Snapshot> {
  const win = frame.contentWindow!
  const doc = frame.contentDocument!
  const counts = new Map<string, number>()
  const keys = new Map<Element, string>()
  const all = Array.from(doc.body.querySelectorAll("*"))
  for (const el of all) keys.set(el, keyOf(el, counts))
  const key = (el: Element) => keys.get(el) ?? keyOf(el, counts)
  const ids = new Set(all.map((el) => (el as HTMLElement).dataset?.ve).filter((id): id is string => Boolean(id)))

  const texts = new Map<string, TextInfo>()
  const leaves: Leaf[] = []
  const viewportArea = win.innerWidth * win.innerHeight
  // Fixed and sticky bars (call buttons, booking bars) float over the page by design: leave them out of overlap tests.
  const floating = new Map<Element, boolean>()
  const isFloating = (el: Element | null): boolean => {
    if (!el || el === doc.body) return false
    if (floating.has(el)) return floating.get(el)!
    const position = win.getComputedStyle(el).position
    const result = position === "fixed" || position === "sticky" || isFloating(el.parentElement)
    floating.set(el, result)
    return result
  }
  // Decorative layers often ignore the pointer (pointer-events: none) but still paint behind text: make every
  // element hit-testable while measuring contrast. Removed again before buttons are checked for being covered.
  const hitAll = doc.createElement("style")
  hitAll.textContent = "*{pointer-events:auto!important}"
  doc.head.appendChild(hitAll)
  for (const el of all) {
    if (el.closest("svg, script, style, noscript, template")) continue
    if (isFloating(el)) continue
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim())
    const tag = el.tagName
    const isImage = tag === "IMG" || tag === "VIDEO"
    const isControl = (tag === "A" && el.hasAttribute("href")) || tag === "BUTTON" || el.getAttribute("role") === "button"
    if (!hasText && !isImage && !isControl) {
      // Cards: boxes with their own background or border, smaller than a full-width section.
      const cs = win.getComputedStyle(el)
      const bg = parseColor(cs.backgroundColor)
      const bordered = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none"
      if (!((bg && bg.a > 0.2) || cs.backgroundImage !== "none" || bordered)) continue
      if (!visible(el, win)) continue
      const box = boxOf(el, win)
      if (area(box) < 1600 || box.w > win.innerWidth * 0.92 || area(box) > viewportArea * 0.7) continue
      leaves.push({ key: key(el), el, kind: "card", box })
      continue
    }
    if (!visible(el, win)) continue
    if (hasText) {
      const box = textBox(el, win)
      if (!box) continue
      const html = el as HTMLElement
      const cs = win.getComputedStyle(html)
      let ratio: number | null = null
      const fill = cs.getPropertyValue("-webkit-text-fill-color")
      const textColor = parseColor(fill && !/currentcolor/i.test(fill) ? fill : cs.color)
      if (textColor && textColor.a > 0.05) {
        const bgs = await backgroundSamples(el, box, win)
        if (bgs) ratio = lowPercentile(bgs.map((bg) => contrast(over(textColor, bg), bg)))
      }
      const clipsY = /hidden|clip/.test(cs.overflowY) || /hidden|clip/.test(cs.overflow)
      const clipsX = /hidden|clip/.test(cs.overflowX) || /hidden|clip/.test(cs.overflow)
      const clipped = (clipsY && html.scrollHeight > html.clientHeight + 2) || (clipsX && html.scrollWidth > html.clientWidth + 2)
      texts.set(key(el), { key: key(el), el: html, box, ratio, required: requiredContrast(parseFloat(cs.fontSize), Number(cs.fontWeight) || 400), clipped })
      leaves.push({ key: key(el), el, kind: isControl ? "control" : "text", box })
    } else {
      leaves.push({ key: key(el), el, kind: isImage ? "image" : "control", box: boxOf(el, win) })
    }
  }

  hitAll.remove()
  win.scrollTo(0, 0)

  // Covered buttons and links: scroll through the page and hit-test each control in the middle of the screen
  // (fixed headers and bottom bars are left out of the band, as visitors scroll them away).
  const controls = leaves.filter((l) => l.kind === "control")
  const controlsCovered = new Map<string, { el: Element; by: Element }>()
  const height = Math.max(doc.documentElement.scrollHeight, doc.body.scrollHeight)
  const tested = new Set<string>()
  for (let y = 0; y < height; y += Math.round(win.innerHeight * 0.5)) {
    win.scrollTo(0, y)
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    for (const c of controls) {
      if (tested.has(c.key)) continue
      const r = c.el.getBoundingClientRect()
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      if (cy < win.innerHeight * 0.18 || cy > win.innerHeight * 0.82 || cx < 0 || cx > win.innerWidth) continue
      tested.add(c.key)
      const hit = doc.elementFromPoint(cx, cy)
      if (hit && !c.el.contains(hit) && !hit.contains(c.el)) controlsCovered.set(c.key, { el: c.el, by: hit })
    }
  }
  win.scrollTo(0, 0)

  const overflowX = doc.documentElement.scrollWidth > win.innerWidth + 1
  const overflowCulprits = overflowX
    ? all.filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && (r.right > win.innerWidth + 1 || r.left < -1) && visible(el, win)
      })
    : []
  void device
  return { texts, leaves, controlsCovered, controlCount: controls.length, overflowX, overflowCulprits, ids, win }
}

/* ---------- comparing draft and live ---------- */

/** Moved by the editor (it uses the CSS translate property) or by its own code. */
function moved(el: Element, win: Window): boolean {
  for (let n: Element | null = el; n; n = n.parentElement) {
    const cs = win.getComputedStyle(n)
    if (!cs.display.startsWith("inline")) return false
    if ((cs.translate && cs.translate !== "none") || cs.position === "relative" || cs.position === "absolute") return true
  }
  return false
}

/** The nearest element that lays text out as a block (the paragraph an inline phrase sits in). */
function textBlock(el: Element, win: Window): Element {
  for (let n: Element | null = el; n; n = n.parentElement) {
    if (!win.getComputedStyle(n).display.startsWith("inline")) return n
  }
  return el
}

function overlapPairs(snap: Snapshot): Map<string, [Leaf, Leaf, number]> {
  const pairs = new Map<string, [Leaf, Leaf, number]>()
  const leaves = [...snap.leaves].sort((a, b) => a.box.y - b.box.y)
  for (let i = 0; i < leaves.length; i++) {
    const a = leaves[i]
    for (let j = i + 1; j < leaves.length; j++) {
      const b = leaves[j]
      if (b.box.y > a.box.y + a.box.h) break
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue
      // Words in the same paragraph (a bold phrase and a link, say) share line boxes and can't cover each other; an
      // inline phrase that wraps onto two lines has a box spanning both, which would look like an overlap.
      // (Unless one was moved: a moved phrase landing on its own paragraph's words is a real overlap.)
      if (!moved(a.el, snap.win) && !moved(b.el, snap.win) && textBlock(a.el, snap.win) === textBlock(b.el, snap.win)) continue
      const inter = intersection(a.box, b.box)
      if (!inter) continue
      const ratio = inter / Math.max(1, Math.min(area(a.box), area(b.box)))
      const textual = a.kind === "text" || b.kind === "text" || a.kind === "control" || b.kind === "control"
      if (ratio < (textual ? 0.12 : 0.25)) continue
      // Only content in different places of the page: skip text inside a card overlapping that card's own siblings
      // in the same text block (a heading and its own underline, say), which share their nearest prepared element.
      const pairKey = [a.key, b.key].sort().join(" | ")
      pairs.set(pairKey, [a, b, ratio])
    }
  }
  return pairs
}

const fixFor: Record<IssueKind, string> = {
  contrast: "Change the text colour or the background so they differ more (the site's dark text on a light background always passes), or remove the background image.",
  overlap: "Move it back (Position & size → Reset position), make it smaller, or move it on this device only.",
  covered: "Move or resize the element on top so the button or link is clear on this device.",
  overflow: "Make it narrower or move it back inside the screen on this device (Reset size / Reset position).",
  clipped: "Make the box taller, use fewer words, or reset its size.",
  empty: "Type the text again, or reset the element to the original.",
  orphan: "This edit belongs to an element the page no longer has (the code changed). Remove the edit.",
  load: "Reload the editor. If it keeps happening, the page itself has an error.",
  unverifiable: "Check by eye that the text is easy to read at this width.",
  wording: "Read the whole sentence and fix the part you edited (or use “Use the original text”).",
}

/**
 * Repeated words in text staff edited, read as visitors read it: headings split into parts (data-ve-group) are joined
 * first, because a part can be fine alone and wrong in the sentence ("A clearer" + "a clear plan."). The same word
 * twice in a row blocks; a word followed closely by a shorter or longer form of itself ("clearer … clear") is flagged.
 */
const SAME_WORD_OK = new Set(["had", "that", "is", "do", "very", "really", "so", "no", "bye"])
export function wordingProblems(sentence: string): { severity: "block" | "warn"; message: string }[] {
  const words = sentence.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  const out: { severity: "block" | "warn"; message: string }[] = []
  for (let i = 1; i < words.length; i++) {
    const [a, b] = [words[i - 1], words[i]]
    if (a === b && a.length > 1 && !SAME_WORD_OK.has(a)) out.push({ severity: "block", message: `“${a} ${b}”: the same word twice in a row in “${sentence}”.` })
  }
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= i + 3 && j < words.length; j++) {
      const [a, b] = [words[i], words[j]]
      if (a === b || a.length < 4 || b.length < 4) continue
      if (a.startsWith(b) || b.startsWith(a)) out.push({ severity: "warn", message: `“${a}” and “${b}” sit close together in “${sentence}”. Is a word repeated?` })
    }
  }
  return out
}

export async function runChecks(options: {
  path: string
  /** Extra query for the draft render (template pairings: which half is the draft). */
  draftQuery?: string
  widths: Record<CheckDevice, number>
  draft: PageDoc
  live: PageDoc | null
  /** Which editor ids have edits (problems on them are attributed to the edit). */
  edited: Set<string>
  /** Fields the document's own rules define (a post's title, summary, category, date). They are part of the document,
   * not of the page's code, and a site may show some only while editing (the summary feeds the blog list and search),
   * so not finding one on the published page never means the edit is unmatched. */
  declared?: string[]
  onProgress?: (text: string) => void
}): Promise<CheckReport> {
  const started = performance.now()
  const issues: Issue[] = []
  const stats = { texts: 0, controls: 0, boxes: 0 }
  const devices: CheckDevice[] = ["desktop", "tablet", "mobile"]
  const seenIds = new Set<string>()
  const sep = options.path.includes("?") ? "&" : "?"

  for (const device of devices) {
    const width = options.widths[device]
    options.onProgress?.(`Checking ${DEVICE_LABEL[device]} (${width}px)…`)
    let draftFrame: HTMLIFrameElement | null = null
    let liveFrame: HTMLIFrameElement | null = null
    try {
      ;[draftFrame, liveFrame] = await Promise.all([
        loadFrame(`${options.path}${sep}ve=check&${options.draftQuery ?? "src=draft"}&w=${width}`, width, HEIGHTS[device]),
        loadFrame(`${options.path}${sep}ve=check&src=base&w=${width}`, width, HEIGHTS[device]),
      ])
      const draft = await snapshot(draftFrame, device)
      const live = await snapshot(liveFrame, device) // the original coded page
      draft.ids.forEach((id) => seenIds.add(id))
      stats.texts += draft.texts.size
      stats.controls += draft.controlCount
      stats.boxes += draft.leaves.length
      const push = (issue: Omit<Issue, "device" | "width">) => issues.push({ ...issue, device, width })
      if (device === "desktop") {
        // Wording of edited text, once: whole sentences for split headings, the element's own text otherwise.
        const doc = draftFrame.contentDocument!
        const done = new Set<string>()
        for (const id of options.edited) {
          if (options.draft.elements[id]?.text === undefined) continue
          const el = doc.querySelector<HTMLElement>(`[data-ve="${CSS.escape(id)}"]`)
          if (!el) continue
          const group = el.dataset.veGroup
          if (group && done.has(group)) continue
          if (group) done.add(group)
          const parts = group ? Array.from(doc.querySelectorAll<HTMLElement>(`[data-ve-group="${CSS.escape(group)}"]`)) : [el]
          const sentence = parts.map((p) => (p.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ")
          for (const problem of wordingProblems(sentence)) push({ severity: problem.severity, kind: "wording", id, label: labelOf(el), message: problem.message, fix: fixFor.wording, rect: boxOf(el, draft.win) })
        }
      }
      const isEdited = (el: Element) => {
        for (let n: Element | null = el; n; n = n.parentElement) {
          const id = (n as HTMLElement).dataset?.ve
          if (id && options.edited.has(id)) return true
        }
        return false
      }

      // Contrast.
      for (const t of draft.texts.values()) {
        if (t.ratio === null) {
          if (isEdited(t.el)) push({ severity: "warn", kind: "unverifiable", id: editorId(t.el), label: labelOf(t.el), message: "The checker can't measure the contrast of this text (it sits on an image or video it can't read).", fix: fixFor.unverifiable, rect: t.box })
          continue
        }
        if (t.ratio >= t.required) continue
        const before = live.texts.get(t.key)
        const worse = !before || before.ratio === null || before.ratio >= before.required || t.ratio < before.ratio - 0.2
        push({
          severity: worse ? "block" : "warn",
          kind: "contrast",
          id: editorId(t.el),
          label: labelOf(t.el),
          message: `Hard to read: contrast ${t.ratio.toFixed(1)}:1, needs at least ${t.required}:1${worse ? "" : " (the original coded page already has this problem)"}.`,
          fix: fixFor.contrast,
          rect: t.box,
          ...(worse ? {} : { preexisting: true }),
        })
      }

      // Clipped text.
      for (const t of draft.texts.values()) {
        if (!t.clipped || live.texts.get(t.key)?.clipped) continue
        push({ severity: "block", kind: "clipped", id: editorId(t.el), label: labelOf(t.el), message: "Some of this text is cut off.", fix: fixFor.clipped, rect: t.box })
      }

      // Overlaps that the live page doesn't have.
      const livePairs = overlapPairs(live)
      for (const [pairKey, [a, b]] of overlapPairs(draft)) {
        if (livePairs.has(pairKey)) continue
        if (a.kind === "card" && b.kind === "card") continue
        const mover = isEdited(a.el) ? a : isEdited(b.el) ? b : a
        const other = mover === a ? b : a
        push({
          severity: "block",
          kind: "overlap",
          id: editorId(mover.el),
          label: labelOf(mover.el),
          message: `Overlaps ${labelOf(other.el)}.`,
          fix: fixFor.overlap,
          rect: mover.box,
        })
      }

      // Covered buttons and links.
      for (const [k, { el, by }] of draft.controlsCovered) {
        if (live.controlsCovered.has(k)) continue
        push({
          severity: "block",
          kind: "covered",
          id: editorId(by) ?? editorId(el),
          label: labelOf(by),
          message: `Covers ${labelOf(el)}, so visitors can't tap it.`,
          fix: fixFor.covered,
          rect: boxOf(el, draft.win),
        })
      }

      // Sideways scrolling.
      if (draft.overflowX && !live.overflowX) {
        const culprit = draft.overflowCulprits.find((el) => isEdited(el)) ?? draft.overflowCulprits[draft.overflowCulprits.length - 1]
        push({
          severity: "block",
          kind: "overflow",
          id: culprit ? editorId(culprit) : null,
          label: culprit ? labelOf(culprit) : "Page",
          message: `The page now scrolls sideways at ${width}px: something reaches past the edge of the screen.`,
          fix: fixFor.overflow,
          rect: culprit ? boxOf(culprit, draft.win) : undefined,
        })
      }
    } catch (error) {
      issues.push({ severity: "block", kind: "load", device, width, id: null, label: "Page", message: `The draft could not be checked: ${(error as Error).message}`, fix: fixFor.load })
    } finally {
      draftFrame?.remove()
      liveFrame?.remove()
    }
  }

  // Empty text and edits that no longer match anything (checked once, not per device).
  const declared = new Set(options.declared ?? [])
  for (const [id, element] of Object.entries(options.draft.elements)) {
    if (element.text !== undefined && !element.text.trim()) {
      issues.push({ severity: "block", kind: "empty", device: "desktop", width: options.widths.desktop, id, label: id, message: "This text is empty.", fix: fixFor.empty })
    }
    if (!seenIds.has(id) && !declared.has(id)) {
      issues.push({ severity: "warn", kind: "orphan", device: "desktop", width: options.widths.desktop, id, label: id, message: "This edit no longer matches anything on the page.", fix: fixFor.orphan })
    }
  }

  // One line per problem per device: repeated hits on the same element collapse.
  const unique = new Map<string, Issue>()
  for (const issue of issues) {
    const k = `${issue.device}|${issue.kind}|${issue.id ?? ""}|${issue.message}`
    if (!unique.has(k)) unique.set(k, issue)
  }
  const sorted = [...unique.values()].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "block" ? -1 : 1))
  return { version: CHECKER_VERSION, devices, widths: options.widths, issues: sorted, ranAt: new Date().toISOString(), durationMs: Math.round(performance.now() - started), stats }
}

export const describeColor = hex
