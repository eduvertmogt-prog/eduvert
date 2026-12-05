/**
 * The editing canvas: the real page, loaded in a same-origin iframe in edit mode, with selection, inline text editing,
 * drag-to-move and resize handles drawn on top. Same file in both sites; browser only.
 *
 * It never re-renders the page itself. Changes are applied the same way visitors will receive them: CSS from the page
 * document (written into the page's <style id="ve-styles">) plus text/image/counter content on the marked elements.
 * Clicks on links and buttons are intercepted while editing, so the page's own handlers (dialogs, navigation) don't run.
 */

import { lines, listItems, numberedStart, parseInline, tableRows } from "../post"

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw"

export interface GeometryChange {
  x?: number
  y?: number
  width?: number
  height?: number
  display?: "block" | "inline-block"
}

export interface CanvasCallbacks {
  onSelect(id: string | null): void
  /** `final` is false while the pointer is still moving (live preview) and true on release (one undo step). */
  onGeometry(id: string, change: GeometryChange, final: boolean): void
  onText(id: string, text: string): void
  /** Current geometry for an element on the current device (from the page document). */
  geometryOf(id: string): GeometryChange
  /** Server rules: is this element's position/size or content locked? */
  locked(id: string): { lock: "content" | "geometry" | "all"; why?: string } | null
  /** Most characters allowed in this element's text (server rules), if limited. */
  maxText(id: string): number | null
  /**
   * Blog post text with formatting (bold, italic, links, lists, tables) is edited in the editor panel's formatting
   * controls, never as plain text on the page (plain-text editing would drop its links and formatting).
   */
  onFormattedEdit?(id: string): void
}

/** What the inspector needs to know about an element on the canvas. */
export interface ElementFacts {
  kind: string
  label: string
  auto: boolean
  lock: "content" | "geometry" | "all" | null
  /** Blog post text with formatting: "inline" (bold, italic, links), "lines" (a list), "table". */
  format: "inline" | "lines" | "table" | "date" | null
  textEditable: boolean
  note: string
  max: number | null
  text: string
  image: string
  alt: string
  count?: number
  suffix?: string
  grouped: boolean
  computed: CSSStyleDeclaration
  size: { width: number; height: number }
  parent: string | null
  /** The sentence this text is part of (headings split into several parts). */
  sentence: string | null
  /** The repeated block this element is an item of (or inside). */
  item: { listId: string; key: string; index: number; count: number; min: number; max: number; label: string; itemLabel: string; why: string; variants: string[]; variant: string | null } | null
  /** The repeated block this element is itself the container of. */
  listbox: { listId: string; count: number; min: number; max: number; label: string; itemLabel: string; why: string; variants: string[] } | null
}

const FRIENDLY: Record<string, string> = { H1: "Heading", H2: "Heading", H3: "Heading", H4: "Heading", H5: "Heading", P: "Text", A: "Link", BUTTON: "Button", IMG: "Image", LI: "List item", UL: "List", OL: "List", SPAN: "Text", SECTION: "Section", FIGURE: "Figure", NAV: "Links", HEADER: "Header", ASIDE: "Side box", LABEL: "Label", DIV: "Box", DT: "Label", DD: "Value", SUMMARY: "Summary", BLOCKQUOTE: "Quote" }

/** A plain-language name for any element (hand-prepared ones carry their own). */
export function friendlyLabel(el: HTMLElement): string {
  if (el.dataset.veLabel) return el.dataset.veLabel
  const text = (el.textContent ?? "").replace(/\s+/g, " ").trim()
  const kind = FRIENDLY[el.tagName] ?? "Element"
  if (el.tagName === "IMG") return `Image${(el as HTMLImageElement).alt ? `: ${(el as HTMLImageElement).alt.slice(0, 36)}` : ""}`
  return text ? `${kind}: “${text.slice(0, 36)}${text.length > 36 ? "…" : ""}”` : kind
}

/** Text staff may retype: hand-prepared text, or auto-prepared elements whose content is only text right now. */
/**
 * Blog post text with a little formatting (see ve/core/post.ts): shown live as the visitor page will show it, built
 * with DOM calls only (never HTML strings). The renderer marks the element with data-ve-format ("inline", "lines" for
 * a list, "table") and the classes its parts use (data-ve-cls-strong, -link, -cell).
 */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]

function renderFormatted(el: HTMLElement, text: string) {
  const doc = el.ownerDocument
  const inline = (parent: HTMLElement, source: string) => {
    for (const part of parseInline(source)) {
      if (part.type === "text") parent.appendChild(doc.createTextNode(part.text))
      else if (part.type === "br") parent.appendChild(doc.createElement("br"))
      else {
        const node = doc.createElement(part.type === "strong" ? "strong" : part.type === "em" ? "em" : "a")
        if (part.type === "link" && part.strong) {
          const b = doc.createElement("strong")
          b.textContent = part.text
          if (el.dataset.veClsStrong) b.className = el.dataset.veClsStrong
          node.appendChild(b)
        } else node.textContent = part.text
        const cls = part.type === "strong" ? el.dataset.veClsStrong : part.type === "link" ? el.dataset.veClsLink : undefined
        if (cls) node.className = cls
        if (part.type === "link") node.setAttribute("href", part.href)
        parent.appendChild(node)
      }
    }
  }
  el.dataset.veSource = text
  if (el.dataset.veFormat === "date") {
    // Stored as YYYY-MM-DD, shown written out like the page shows it: "July 11, 2025" (month-first) or "11 July 2025".
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
    const month = m ? MONTHS[Number(m[2]) - 1] : undefined
    el.textContent = m && month ? (el.dataset.veDateOrder === "dmy" ? `${Number(m[3])} ${month} ${m[1]}` : `${month} ${Number(m[3])}, ${m[1]}`) : text
    return
  }
  el.replaceChildren()
  if (el.dataset.veFormat === "lines") {
    const numbered = el.tagName === "OL" ? numberedStart(text) : null
    if (numbered?.start) el.setAttribute("start", String(numbered.start))
    else el.removeAttribute("start")
    for (const item of listItems(numbered ? numbered.items : lines(text))) {
      const li = doc.createElement("li")
      inline(li, item.text)
      if (item.sub.length) {
        const sub = doc.createElement(el.tagName === "OL" ? "ol" : "ul")
        for (const line of item.sub) {
          const subLi = doc.createElement("li")
          inline(subLi, line)
          sub.appendChild(subLi)
        }
        li.appendChild(sub)
      }
      el.appendChild(li)
    }
  } else if (el.dataset.veFormat === "table") {
    const body = doc.createElement("tbody")
    for (const row of tableRows(text)) {
      const tr = doc.createElement("tr")
      for (const cell of row) {
        const td = doc.createElement("td")
        if (el.dataset.veClsCell) td.className = el.dataset.veClsCell
        inline(td, cell)
        tr.appendChild(td)
      }
      body.appendChild(tr)
    }
    el.appendChild(body)
  } else inline(el, text)
}

function textEditable(el: HTMLElement) {
  if (el.dataset.veFormat) return el.dataset.veLock !== "content" && el.dataset.veLock !== "all"
  if (el.dataset.veLock === "content" || el.dataset.veLock === "all") return false
  const kind = el.dataset.veKind
  if (kind === "text" || kind === "button") return true
  if (el.dataset.veT === undefined) return false
  return Array.from(el.childNodes).every((n) => n.nodeType === Node.TEXT_NODE || n.nodeType === Node.COMMENT_NODE) && Boolean(el.textContent?.trim())
}

const OVERLAY_CSS = `
#vex-overlay{position:fixed;inset:0;pointer-events:none;z-index:2147483000;font:12px/1.2 system-ui,-apple-system,Segoe UI,sans-serif}
#vex-overlay .vex-box{position:fixed;box-sizing:border-box;pointer-events:none;display:none}
#vex-overlay .vex-hover{outline:1px dashed #6b8afd;outline-offset:1px}
#vex-overlay .vex-sel{outline:2px solid #3b5bfd;outline-offset:1px}
#vex-overlay .vex-tag{position:absolute;left:-2px;top:-24px;display:flex;align-items:center;gap:4px;height:20px;padding:0 6px 0 2px;border-radius:4px 4px 4px 0;background:#3b5bfd;color:#fff;white-space:nowrap;pointer-events:auto;cursor:move;touch-action:none;user-select:none}
#vex-overlay .vex-tag.below{top:auto;bottom:-24px;border-radius:0 4px 4px 4px}
#vex-overlay .vex-tag .vex-grip{display:inline-grid;place-items:center;width:16px;height:16px;border-radius:3px;background:rgba(255,255,255,.18);font-size:11px}
#vex-overlay .vex-h{position:absolute;width:12px;height:12px;margin:-6px 0 0 -6px;border:2px solid #3b5bfd;border-radius:3px;background:#fff;pointer-events:auto;touch-action:none;box-sizing:border-box}
#vex-overlay .vex-h[data-h=n],#vex-overlay .vex-h[data-h=s]{cursor:ns-resize}
#vex-overlay .vex-h[data-h=e],#vex-overlay .vex-h[data-h=w]{cursor:ew-resize}
#vex-overlay .vex-h[data-h=ne],#vex-overlay .vex-h[data-h=sw]{cursor:nesw-resize}
#vex-overlay .vex-h[data-h=nw],#vex-overlay .vex-h[data-h=se]{cursor:nwse-resize}
#vex-overlay .vex-size{position:absolute;right:0;bottom:-22px;padding:2px 6px;border-radius:4px;background:#111827;color:#fff;display:none}
[data-ve]{cursor:pointer}
[data-vex-selected]{cursor:move;touch-action:none}
[data-vex-editing]{cursor:text!important;outline:2px solid #f59e0b!important;outline-offset:2px;user-select:text!important;-webkit-user-select:text!important}
html.vex-dragging,html.vex-dragging *{user-select:none!important;-webkit-user-select:none!important}
`

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"]

export class Canvas {
  private doc!: Document
  private win!: Window
  private overlay!: HTMLElement
  private hoverBox!: HTMLElement
  private selBox!: HTMLElement
  private tag!: HTMLElement
  private sizeBadge!: HTMLElement
  private hovered: Element | null = null
  private selectedId: string | null = null
  private editing: HTMLElement | null = null
  private editingBefore = ""
  private frame = 0
  private gesture: null | {
    kind: "move" | Handle
    id: string
    el: HTMLElement
    startX: number
    startY: number
    start: Required<Pick<GeometryChange, "x" | "y">> & { width: number; height: number }
    moved: boolean
    pointerId: number
    display?: "inline-block"
  } = null
  private cleanup: Array<() => void> = []

  constructor(
    /** The iframe is re-created when a page (re)loads, so it is looked up each time. */
    private frame_: () => HTMLIFrameElement | null,
    private callbacks: CanvasCallbacks,
  ) {}

  attach() {
    this.detach()
    const iframe = this.frame_()
    const doc = iframe?.contentDocument
    const win = iframe?.contentWindow
    if (!doc || !win) return
    this.doc = doc
    this.win = win
    const style = doc.createElement("style")
    style.id = "vex-canvas-style"
    style.textContent = OVERLAY_CSS
    doc.head.appendChild(style)
    if (!doc.getElementById("ve-styles")) {
      const ve = doc.createElement("style")
      ve.id = "ve-styles"
      doc.head.appendChild(ve)
    }
    this.overlay = doc.createElement("div")
    this.overlay.id = "vex-overlay"
    this.hoverBox = this.box("vex-hover")
    this.selBox = this.box("vex-sel")
    this.tag = doc.createElement("div")
    this.tag.className = "vex-tag"
    this.tag.title = "Drag to move"
    this.selBox.appendChild(this.tag)
    for (const handle of HANDLES) {
      const h = doc.createElement("div")
      h.className = "vex-h"
      h.dataset.h = handle
      this.selBox.appendChild(h)
    }
    this.sizeBadge = doc.createElement("div")
    this.sizeBadge.className = "vex-size"
    this.selBox.appendChild(this.sizeBadge)
    doc.body.appendChild(this.overlay)

    const on = <K extends keyof DocumentEventMap>(type: K, fn: (event: DocumentEventMap[K]) => void, capture = true) => {
      doc.addEventListener(type, fn as EventListener, { capture, passive: false })
      this.cleanup.push(() => doc.removeEventListener(type, fn as EventListener, { capture }))
    }
    on("pointermove", (e) => this.pointerMove(e))
    on("pointerdown", (e) => this.pointerDown(e))
    on("pointerup", (e) => this.pointerUp(e))
    on("pointercancel", (e) => this.pointerUp(e))
    on("click", (e) => this.click(e))
    on("dblclick", (e) => this.doubleClick(e))
    on("keydown", (e) => this.keyDown(e))
    on("submit", (e) => e.preventDefault())
    on("dragstart", (e) => e.preventDefault())
    const tick = () => {
      this.paint()
      this.frame = this.win.requestAnimationFrame(tick)
    }
    this.frame = this.win.requestAnimationFrame(tick)
    if (this.selectedId) this.select(this.selectedId)
  }

  detach() {
    this.cleanup.forEach((fn) => fn())
    this.cleanup = []
    if (this.frame && this.win) this.win.cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private box(className: string) {
    const el = this.doc.createElement("div")
    el.className = `vex-box ${className}`
    this.overlay.appendChild(el)
    return el
  }

  /* ---------- content the editor pushes in ---------- */

  setCss(css: string) {
    const el = this.doc?.getElementById("ve-styles")
    if (el && el.textContent !== css) el.textContent = css
  }

  setText(id: string, text: string) {
    const el = this.element(id)
    if (!el || el === this.editing) return
    if (el.dataset.veFormat) {
      if (el.dataset.veSource !== text) renderFormatted(el, text)
      return
    }
    if (el.textContent !== text) el.textContent = text
  }

  setImage(id: string, src: string, alt: string) {
    const el = this.element(id)
    // Elements live in the iframe's window, so `instanceof` checks against this window would fail.
    const img = (el?.tagName === "IMG" ? (el as HTMLImageElement) : el?.querySelector("img"))
    if (!img) return
    if (img.getAttribute("src") !== src) {
      img.removeAttribute("srcset")
      img.setAttribute("src", src)
    }
    img.alt = alt
  }

  setCounter(id: string, count: number, suffix: string, grouped: boolean) {
    const el = this.element(id)
    if (!el) return
    el.dataset.count = String(count)
    el.dataset.suffix = suffix
    el.style.minWidth = ""
    el.textContent = (grouped ? count.toLocaleString("en-US") : String(count)) + suffix
  }

  /**
   * The element for an id. A component used several times on a page (one card design per item) gives every copy the
   * same id; the copy staff clicked is the one shown as selected.
   */
  element(id: string) {
    if (this.picked?.isConnected && this.picked.dataset.ve === id) return this.picked
    return this.doc?.querySelector<HTMLElement>(`[data-ve="${CSS.escape(id)}"]`) ?? null
  }
  private picked: HTMLElement | null = null

  /** Facts about an element the inspector shows: kind, label, lock, note and its current computed style. */
  describe(id: string): ElementFacts | null {
    const el = this.element(id)
    if (!el || !this.win) return null
    // A lock comes from the site's rules (also enforced by the server) or from the coded markup: a pinned scroll scene
    // marks its whole container, and everything inside inherits the lock and its explanation.
    const lockEl = el.closest<HTMLElement>("[data-ve-lock]")
    const lockAttr = lockEl?.dataset.veLock as ElementFacts["lock"] | undefined
    const rule = this.callbacks.locked(id)
    // Copies of one component share an id: a style change applies to every copy, but their words come from each
    // item and moving one would move all, so text and position stay as coded for these.
    const copies = this.doc.querySelectorAll(`[data-ve="${CSS.escape(id)}"]`).length
    const lock = rule?.lock ?? (lockAttr && (lockAttr === "geometry" || lockAttr === "all" || el.dataset.veLock === "content") ? lockAttr : null) ?? (copies > 1 ? "geometry" : null)
    // One explanation, the most specific: the element's own note, else the rule's reason, else the scene's note.
    const note =
      el.dataset.veNote ||
      rule?.why ||
      (lock && lockEl ? lockEl.dataset.veNote : "") ||
      (copies > 1
        ? `This part repeats ${copies} times on the page (one design used for each item). Style changes apply to all ${copies}${el.dataset.veT === "lit" ? ", and so does a change to this fixed wording" : "; each one's words come from its item"}. Position stays as designed.`
        : "")
    // A fixed label in a repeated design ("Read more") can change for every copy at once; item words can't.
    const sharedLabel = copies > 1 && el.dataset.veT === "lit"
    const editable = textEditable(el) && lock !== "content" && lock !== "all" && (copies === 1 || sharedLabel)
    const group = el.dataset.veGroup
    const sentence = group
      ? Array.from(this.doc.querySelectorAll<HTMLElement>(`[data-ve-group="${CSS.escape(group)}"]`)).map((p) => p.textContent?.trim()).filter(Boolean).join(" ")
      : null
    const itemEl = el.closest<HTMLElement>("[data-ve-item]")
    const boxOfItem = itemEl ? (itemEl.parentElement?.closest<HTMLElement>("[data-ve-listbox]") ?? null) : null
    const listFacts = (box: HTMLElement, listId: string) => ({
      listId,
      count: box.querySelectorAll(`:scope [data-ve-list="${CSS.escape(listId)}"][data-ve-item]`).length,
      min: Number(box.dataset.veListMin ?? 0),
      max: Number(box.dataset.veListMax ?? 99),
      label: box.dataset.veLabel ?? "List",
      itemLabel: box.dataset.veListItem ?? "item",
      why: box.dataset.veListWhy ?? "",
      variants: (box.dataset.veListVariants ?? "").split(",").filter(Boolean),
    })
    let item: ElementFacts["item"] = null
    if (itemEl && boxOfItem && itemEl.dataset.veList) {
      const facts = listFacts(boxOfItem, itemEl.dataset.veList)
      const siblings = Array.from(boxOfItem.querySelectorAll<HTMLElement>(`[data-ve-list="${CSS.escape(itemEl.dataset.veList)}"][data-ve-item]`))
      item = { ...facts, key: itemEl.dataset.veItem!, index: siblings.indexOf(itemEl), variant: itemEl.dataset.veVariant ?? null }
    }
    const listbox = el.dataset.veListbox ? listFacts(el, el.dataset.veListbox) : null
    return {
      kind: el.tagName === "IMG" || el.dataset.veKind === "image" ? "image" : editable ? (el.dataset.veKind === "button" ? "button" : "text") : (el.dataset.veKind ?? "box"),
      label: friendlyLabel(el),
      auto: el.dataset.veA !== undefined,
      lock,
      textEditable: editable,
      max: this.callbacks.maxText(id) ?? (el.dataset.veMax ? Number(el.dataset.veMax) : null),
      sentence: sentence && sentence !== el.textContent?.trim() ? sentence : null,
      item,
      listbox,
      note,
      text: el.dataset.veSource ?? el.textContent ?? "",
      format: (el.dataset.veFormat as ElementFacts["format"]) ?? null,
      image: (el.tagName === "IMG" ? (el as HTMLImageElement) : el.querySelector("img"))?.getAttribute("src") ?? "",
      alt: (el.tagName === "IMG" ? (el as HTMLImageElement) : el.querySelector("img"))?.alt ?? "",
      count: el.dataset.count ? Number(el.dataset.count) : undefined,
      suffix: el.dataset.suffix,
      grouped: el.dataset.grouped === "true",
      computed: this.win.getComputedStyle(el),
      size: { width: el.offsetWidth, height: el.offsetHeight },
      parent: (el.parentElement?.closest("[data-ve]") as HTMLElement | null)?.dataset.ve ?? null,
    }
  }

  private revealed: string | null = null

  select(id: string | null) {
    this.doc?.querySelectorAll("[data-vex-selected]").forEach((el) => el.removeAttribute("data-vex-selected"))
    this.selectedId = id
    const facts = id ? this.describe(id) : null
    this.geometryLocked = facts?.lock === "geometry" || facts?.lock === "all"
    if (id && id !== this.revealed && this.reveal(id)) {
      this.revealed = id
      // The answer opens over a short transition; select again once it is laid out. The guard only stops that
      // re-select from toggling again; a later click may open it (if the page wasn't ready to respond the first time).
      setTimeout(() => {
        if (this.selectedId === id) this.select(id)
        this.revealed = null
      }, 450)
    }
    const el = id ? this.element(id) : null
    if (el) {
      el.setAttribute("data-vex-selected", "")
      this.tag.innerHTML = ""
      const grip = this.doc.createElement("span")
      grip.className = "vex-grip"
      grip.textContent = "✥"
      const label = this.doc.createElement("span")
      const lock = this.describe(id!)?.lock
      label.textContent = `${friendlyLabel(el)}${lock === "content" ? " · 🔒 text" : lock === "geometry" ? " · 🔒 position" : lock === "all" ? " · 🔒 locked" : ""}`
      this.tag.appendChild(grip)
      this.tag.appendChild(label)
    }
  }

  /**
   * Links and buttons that `id` now covers, so visitors could no longer click them. Checked at each control's centre
   * with the real hit test (elementFromPoint), so it reflects stacking, transforms and the current device.
   */
  coveredControls(id: string): string[] {
    const el = this.element(id)
    if (!el || !this.doc) return []
    const covered: string[] = []
    this.doc.querySelectorAll<HTMLElement>("a[href], button, [role=button], input, select, textarea, summary").forEach((control) => {
      if (el.contains(control) || control.contains(el) || control.closest("#vex-overlay")) return
      const r = control.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > this.win.innerHeight) return
      const hit = this.doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (hit && el.contains(hit)) covered.push((control.dataset.veLabel ?? control.getAttribute("aria-label") ?? control.textContent ?? "a control").replace(/\s+/g, " ").trim().slice(0, 40))
    })
    return covered
  }

  scrollTo(id: string) {
    this.reveal(id)
    this.element(id)?.scrollIntoView({ block: "center", behavior: "smooth" })
  }

  /**
   * Opens a closed item (a question whose answer is folded away) so its hidden parts can be edited: clicks the
   * item's own toggle, exactly as a visitor would. Returns true when something was opened.
   */
  reveal(id: string): boolean {
    const el = this.element(id)
    if (!el) return false
    // Folded <details> around the element (a curriculum group) open directly.
    let opened = false
    for (let d = el.closest("details:not([open])"); d; d = d.parentElement?.closest("details:not([open])") ?? null) {
      ;(d as HTMLDetailsElement).open = true
      opened = true
    }
    // Selecting anything in a closed item (its question, say) opens it, so its answer can be clicked next.
    const toggle = el.closest<HTMLElement>("[data-ve-item]")?.querySelector<HTMLElement>('[aria-expanded="false"]')
    if (!toggle) return opened
    // The editor normally swallows clicks on the page; let this one through to the item's own toggle.
    this.passClick = true
    try {
      toggle.click()
    } finally {
      this.passClick = false
    }
    return true
  }

  /* ---------- overlay drawing ---------- */

  private place(box: HTMLElement, el: Element | null) {
    if (!el || !el.isConnected) {
      box.style.display = "none"
      return null
    }
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) {
      box.style.display = "none"
      return null
    }
    box.style.display = "block"
    box.style.left = `${r.left}px`
    box.style.top = `${r.top}px`
    box.style.width = `${r.width}px`
    box.style.height = `${r.height}px`
    return r
  }

  private geometryLocked = false

  private paint() {
    this.place(this.hoverBox, this.hovered && this.hovered !== this.element(this.selectedId ?? "") ? this.hovered : null)
    const sel = this.selectedId ? this.element(this.selectedId) : null
    const r = this.place(this.selBox, sel)
    if (!r) return
    this.tag.classList.toggle("below", r.top < 26)
    const at: Record<Handle, [number, number]> = {
      nw: [0, 0], n: [0.5, 0], ne: [1, 0], e: [1, 0.5], se: [1, 1], s: [0.5, 1], sw: [0, 1], w: [0, 0.5],
    }
    this.selBox.querySelectorAll<HTMLElement>(".vex-h").forEach((h) => {
      const [fx, fy] = at[h.dataset.h as Handle]
      h.style.left = `${fx * r.width}px`
      h.style.top = `${fy * r.height}px`
      h.style.display = this.editing || this.geometryLocked ? "none" : "block"
    })
  }

  /* ---------- pointer and keyboard ---------- */

  private target(event: Event) {
    const node = event.target as Element | null
    if (!node || (node as HTMLElement).closest?.("#vex-overlay")) return null
    return (node.closest?.("[data-ve]") as HTMLElement | null) ?? null
  }

  private pointerMove(event: PointerEvent) {
    if (this.gesture && event.pointerId === this.gesture.pointerId) {
      this.dragTo(event)
      event.preventDefault()
      return
    }
    if (event.pointerType === "mouse") this.hovered = this.target(event)
  }

  private pointerDown(event: PointerEvent) {
    if (event.button !== 0) return
    const node = event.target as HTMLElement
    const handle = node.closest?.(".vex-h") as HTMLElement | null
    const onTag = node.closest?.(".vex-tag")
    const el = this.target(event)
    const selected = this.selectedId ? this.element(this.selectedId) : null
    if (this.editing) {
      if (el === this.editing) return
      this.finishEditing(true)
    }
    if (!selected || !this.selectedId) return
    let kind: "move" | Handle | null = null
    if (handle) kind = handle.dataset.h as Handle
    else if (onTag || (el === selected && el)) kind = "move"
    if (!kind) return
    const lock = this.describe(this.selectedId)?.lock
    if (lock === "geometry" || lock === "all") return
    const geo = this.callbacks.geometryOf(this.selectedId)
    const inline = this.win.getComputedStyle(selected).display === "inline"
    this.gesture = {
      kind,
      id: this.selectedId,
      el: selected,
      startX: event.clientX,
      startY: event.clientY,
      start: { x: geo.x ?? 0, y: geo.y ?? 0, width: geo.width ?? selected.offsetWidth, height: geo.height ?? selected.offsetHeight },
      moved: false,
      pointerId: event.pointerId,
      display: kind !== "move" && inline ? "inline-block" : undefined,
    }
    try {
      ;(handle ?? onTag ?? selected).setPointerCapture?.(event.pointerId)
    } catch {
      /* capture is optional */
    }
    event.preventDefault()
  }

  private geometryFor(event: PointerEvent): GeometryChange {
    const g = this.gesture!
    const dx = Math.round(event.clientX - g.startX)
    const dy = Math.round(event.clientY - g.startY)
    if (g.kind === "move") {
      // Shift locks the move to one axis.
      if (event.shiftKey) return Math.abs(dx) > Math.abs(dy) ? { x: g.start.x + dx, y: g.start.y } : { x: g.start.x, y: g.start.y + dy }
      return { x: g.start.x + dx, y: g.start.y + dy }
    }
    let { width, height, x, y } = g.start
    if (g.kind.includes("e")) width += dx
    if (g.kind.includes("w")) {
      width -= dx
      x += dx
    }
    if (g.kind.includes("s")) height += dy
    if (g.kind.includes("n")) {
      height -= dy
      y += dy
    }
    // Shift on a corner keeps the proportions (useful for images).
    if (event.shiftKey && g.kind.length === 2) {
      const ratio = g.start.width / g.start.height
      height = Math.round(width / ratio)
    }
    width = Math.max(8, Math.round(width))
    height = Math.max(8, Math.round(height))
    const change: GeometryChange = {}
    if (g.kind.includes("e") || g.kind.includes("w")) change.width = width
    if (g.kind.includes("n") || g.kind.includes("s") || (event.shiftKey && g.kind.length === 2)) change.height = height
    if (g.kind.includes("w")) change.x = Math.round(x)
    if (g.kind.includes("n")) change.y = Math.round(y)
    if (g.display) change.display = g.display
    return change
  }

  private dragTo(event: PointerEvent) {
    const g = this.gesture!
    if (!g.moved && Math.hypot(event.clientX - g.startX, event.clientY - g.startY) < 3) return
    if (!g.moved) this.doc.documentElement.classList.add("vex-dragging")
    g.moved = true
    const change = this.geometryFor(event)
    this.callbacks.onGeometry(g.id, change, false)
    const w = change.width ?? g.el.offsetWidth
    const h = change.height ?? g.el.offsetHeight
    this.sizeBadge.style.display = "block"
    this.sizeBadge.textContent = g.kind === "move" ? `x ${change.x ?? g.start.x} · y ${change.y ?? g.start.y}` : `${w} × ${h}`
  }

  private pointerUp(event: PointerEvent) {
    const g = this.gesture
    if (!g || event.pointerId !== g.pointerId) return
    // Work out the final geometry while the gesture is still current, then end it.
    const final = g.moved ? this.geometryFor(event) : null
    this.gesture = null
    this.doc.documentElement.classList.remove("vex-dragging")
    this.sizeBadge.style.display = "none"
    if (final) {
      this.callbacks.onGeometry(g.id, final, true)
      // A drag is not also a click.
      const swallow = (e: Event) => {
        e.preventDefault()
        e.stopPropagation()
      }
      this.doc.addEventListener("click", swallow, { capture: true, once: true })
      this.win.setTimeout(() => this.doc.removeEventListener("click", swallow, { capture: true }), 0)
    }
  }

  /** "Interact" mode: clicks reach the page (open accordions, tabs) instead of selecting. */
  interactive = false
  private passClick = false

  private click(event: MouseEvent) {
    if (this.interactive || this.passClick) return
    const node = event.target as HTMLElement
    if (node.closest?.("#vex-overlay")) return
    if (this.editing && this.editing.contains(node)) return
    // While editing, the page's own links, buttons and dialogs never run.
    event.preventDefault()
    event.stopPropagation()
    const el = this.target(event)
    const id = el?.dataset.ve ?? null
    const otherCopy = Boolean(el && id === this.selectedId && el !== this.picked)
    this.picked = el
    if (id !== this.selectedId || otherCopy) {
      this.select(id)
      this.callbacks.onSelect(id)
    }
  }

  private doubleClick(event: MouseEvent) {
    const el = this.target(event)
    if (!el) return
    event.preventDefault()
    event.stopPropagation()
    const facts = this.describe(el.dataset.ve!)
    if (!facts?.textEditable) return
    this.startEditing(el)
  }

  startEditing(el: HTMLElement) {
    if (this.editing) this.finishEditing(true)
    const id = el.dataset.ve!
    if (this.selectedId !== id) {
      this.select(id)
      this.callbacks.onSelect(id)
    }
    if (el.dataset.veFormat && el.dataset.veFormat !== "date") {
      this.callbacks.onFormattedEdit?.(id)
      return
    }
    this.editing = el
    this.editingBefore = el.textContent ?? ""
    el.setAttribute("data-vex-editing", "")
    try {
      el.contentEditable = "plaintext-only"
    } catch {
      el.contentEditable = "true"
    }
    el.focus()
    const range = this.doc.createRange()
    range.selectNodeContents(el)
    const selection = this.win.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const blur = () => this.finishEditing(true)
    el.addEventListener("blur", blur, { once: true })
  }

  finishEditing(commit: boolean) {
    const el = this.editing
    if (!el) return
    this.editing = null
    el.removeAttribute("data-vex-editing")
    el.contentEditable = "inherit"
    el.removeAttribute("contenteditable")
    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim()
    if (!commit || !text) {
      el.textContent = this.editingBefore
      return
    }
    el.textContent = text
    if (text !== this.editingBefore) this.callbacks.onText(el.dataset.ve!, text)
  }

  private keyDown(event: KeyboardEvent) {
    if (this.editing) {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault()
        this.finishEditing(true)
      } else if (event.key === "Escape") {
        event.preventDefault()
        this.finishEditing(false)
      }
      return
    }
    if (!this.selectedId) return
    if (event.key === "Escape") {
      this.select(null)
      this.callbacks.onSelect(null)
      return
    }
    // Arrow keys nudge the selected element by 1px (10px with Shift).
    const step = event.shiftKey ? 10 : 1
    const delta: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
    const d = delta[event.key]
    if (d) {
      event.preventDefault()
      const lock = this.describe(this.selectedId)?.lock
      if (lock === "geometry" || lock === "all") return
      const geo = this.callbacks.geometryOf(this.selectedId)
      this.callbacks.onGeometry(this.selectedId, { x: (geo.x ?? 0) + d[0], y: (geo.y ?? 0) + d[1] }, true)
    } else if (event.key === "Enter") {
      const el = this.element(this.selectedId)
      if (el && this.describe(this.selectedId)?.textEditable) {
        event.preventDefault()
        this.startEditing(el)
      }
    }
  }
}
