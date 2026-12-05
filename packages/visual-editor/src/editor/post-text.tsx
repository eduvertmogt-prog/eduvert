"use client"

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react"
import { linkAddress, lines, numberedStart, parseInline, partsToMarkup, safeHref, tableRows, type Inline } from "../post"

/**
 * Formatting controls for blog post text: bold, italic and links, shown as formatted words (never as **codes**), plus
 * list and table editors. Everything is written back as the post's small markup (post.ts), so imported formatting and
 * links survive editing exactly. The canvas next to the panel is the live, readable preview. Staff who prefer it can
 * still edit the formatting codes directly ("Edit formatting codes").
 */

const ZWSP = /​/g

/** Post markup → formatted words in an editable box (DOM calls only, never HTML strings). */
function fill(el: HTMLElement, markup: string) {
  const doc = el.ownerDocument
  el.replaceChildren()
  for (const part of parseInline(markup)) {
    if (part.type === "text") el.appendChild(doc.createTextNode(part.text))
    else if (part.type === "br") el.appendChild(doc.createElement("br"))
    else if (part.type === "link") {
      const a = doc.createElement("a")
      a.setAttribute("href", part.href)
      if (part.strong) {
        const b = doc.createElement("strong")
        b.textContent = part.text
        a.appendChild(b)
      } else a.textContent = part.text
      el.appendChild(a)
    } else {
      const node = doc.createElement(part.type === "strong" ? "strong" : "em")
      node.textContent = part.text
      el.appendChild(node)
    }
  }
}

/** The formatted words in an editable box → inline parts (whatever markup the browser produced while typing). */
export function readInline(root: HTMLElement): Inline[] {
  const out: Inline[] = []
  const push = (p: Inline) => {
    const last = out[out.length - 1]
    const same =
      last &&
      p.type !== "br" &&
      last.type === p.type &&
      (p.type !== "link" || (last.type === "link" && last.href === p.href && Boolean(last.strong) === Boolean(p.strong)))
    if (same) last.text += p.text
    else out.push(p)
  }
  const walk = (node: Node, fmt: { strong: boolean; em: boolean; href: string | null }) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? "").replace(ZWSP, "")
      if (!text) return
      if (fmt.href) push({ type: "link", text, href: fmt.href, ...(fmt.strong ? { strong: true } : {}) })
      else push({ type: fmt.strong ? "strong" : fmt.em ? "em" : "text", text })
      return
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return
    const el = node as HTMLElement
    const tag = el.tagName
    if (tag === "BR") return push({ type: "br", text: "" })
    // Some browsers wrap a new line in a <div> or <p> instead of a <br>.
    if ((tag === "DIV" || tag === "P") && out.length && out[out.length - 1].type !== "br") push({ type: "br", text: "" })
    const weight = el.style?.fontWeight ?? ""
    const next = {
      strong: fmt.strong || tag === "B" || tag === "STRONG" || weight === "bold" || Number(weight) >= 600,
      em: fmt.em || tag === "I" || tag === "EM" || el.style?.fontStyle === "italic",
      href: tag === "A" ? (safeHref(el.getAttribute("href") ?? "") ?? fmt.href) : fmt.href,
    }
    el.childNodes.forEach((child) => walk(child, next))
  }
  root.childNodes.forEach((child) => walk(child, { strong: false, em: false, href: null }))
  // The browser keeps a <br> at the end so the caret can sit on an empty last line.
  while (out.length && out[out.length - 1].type === "br") out.pop()
  return out
}

/** A line break at the caret (Firefox has no insertLineBreak command: insert the <br> by hand). */
function insertBreak(field: HTMLElement | null) {
  if (document.execCommand("insertLineBreak")) return
  const selection = document.getSelection()
  if (!field || !selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  range.deleteContents()
  const br = document.createElement("br")
  range.insertNode(br)
  range.setStartAfter(br)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  field.dispatchEvent(new Event("input", { bubbles: true }))
}

/* ---------- one editable box of formatted words ---------- */

interface FieldProps {
  value: string
  onChange(markup: string): void
  /** "\n" in paragraphs and quotes; "<br>" in list items and table cells (where a new line means a new item). */
  lineBreak: "\n" | "<br>"
  label: string
  /** A table cell: "|" separates cells, so it is written as "/". */
  cell?: boolean
  /** Enter adds the next item (lists); otherwise Enter is a line break. */
  onEnter?(): void
  onBackspaceEmpty?(): void
  onTab?(shift: boolean): void
  onFocusField(el: HTMLElement): void
  fieldRef?(el: HTMLDivElement | null): void
}

function Field({ value, onChange, lineBreak, label, cell, onEnter, onBackspaceEmpty, onTab, onFocusField, fieldRef }: FieldProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const emitted = useRef<string | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || value === emitted.current) return
    // A change from outside (undo, the formatting codes, another control): show it.
    fill(el, cell ? value.replace(ZWSP, "") : value)
    emitted.current = value
  }, [value, cell])
  const emit = () => {
    const el = ref.current
    if (!el) return
    let markup = partsToMarkup(readInline(el), lineBreak)
    if (lineBreak === "<br>") markup = markup.replace(/\n/g, " ")
    if (cell) markup = markup.replace(/\|/g, "/")
    emitted.current = markup
    onChange(markup)
  }
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const mod = event.metaKey || event.ctrlKey
    if (event.key === "Enter") {
      event.preventDefault()
      if (onEnter && !event.shiftKey) onEnter()
      else insertBreak(ref.current)
    } else if (event.key === "Backspace" && onBackspaceEmpty && !(ref.current?.textContent ?? "").replace(ZWSP, "")) {
      event.preventDefault()
      onBackspaceEmpty()
    } else if (event.key === "Tab" && onTab) {
      event.preventDefault()
      onTab(event.shiftKey)
    } else if (mod && (event.key === "b" || event.key === "i")) {
      event.preventDefault()
      document.execCommand(event.key === "b" ? "bold" : "italic")
    } else if (mod && event.key === "k") {
      event.preventDefault()
      ref.current?.dispatchEvent(new CustomEvent("vex-link", { bubbles: true }))
    }
    // Keep the editor's own shortcuts (undo, save) from acting on the page while typing here.
    event.stopPropagation()
  }
  return (
    <div
      ref={(el) => {
        ref.current = el
        fieldRef?.(el)
      }}
      className={`vex-rich${cell ? " cell" : ""}`}
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline={lineBreak === "\n"}
      aria-label={label}
      spellCheck
      onInput={emit}
      onKeyDown={onKeyDown}
      onFocus={(e) => onFocusField(e.currentTarget)}
      onPaste={(event) => {
        // Pasted text arrives as plain words (no foreign styles or scripts); format it with the buttons.
        event.preventDefault()
        const text = event.clipboardData.getData("text/plain")
        const parts = lineBreak === "\n" ? text.replace(/\r/g, "").split("\n") : [text.replace(/\s*[\r\n]+\s*/g, " ")]
        parts.forEach((line, i) => {
          if (i) insertBreak(ref.current)
          if (line) document.execCommand("insertText", false, cell ? line.replace(/\|/g, "/") : line)
        })
      }}
    />
  )
}

/* ---------- toolbar: bold, italic, link ---------- */

function useActiveLink(root: HTMLElement | null) {
  const [link, setLink] = useState<HTMLAnchorElement | null>(null)
  useEffect(() => {
    if (!root) return
    const update = () => {
      const node = document.getSelection()?.anchorNode ?? null
      const el = node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null
      const a = el && root.contains(el) ? el.closest("a") : null
      setLink(a && root.contains(a) ? a : null)
    }
    document.addEventListener("selectionchange", update)
    return () => document.removeEventListener("selectionchange", update)
  }, [root])
  return link
}

function Toolbar({ root, onEdited, extra }: { root: HTMLElement | null; onEdited(field: HTMLElement): void; extra?: ReactNode }) {
  const activeLink = useActiveLink(root)
  const [linking, setLinking] = useState<{ range: Range | null; anchor: HTMLAnchorElement | null; field: HTMLElement } | null>(null)
  const [address, setAddress] = useState("")
  const [error, setError] = useState("")
  const fieldOf = (node: Node | null | undefined) => {
    const el = node ? (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement) : null
    const field = el?.closest<HTMLElement>(".vex-rich") ?? null
    return field && root?.contains(field) ? field : null
  }
  const format = (command: "bold" | "italic") => {
    const field = fieldOf(document.getSelection()?.anchorNode)
    if (!field) return
    document.execCommand(command)
    onEdited(field)
  }
  const startLink = () => {
    const selection = document.getSelection()
    const field = fieldOf(selection?.anchorNode)
    if (!field) return setError("Click in the text first, then select the words to link.")
    const range = selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null
    const anchor = activeLink && field.contains(activeLink) ? activeLink : null
    if (!anchor && (!range || range.collapsed)) return setError("Select the words to link first.")
    setError("")
    setAddress(anchor?.getAttribute("href") ?? "")
    setLinking({ range, anchor, field })
  }
  useEffect(() => {
    if (!root) return
    const handler = () => startLink()
    root.addEventListener("vex-link", handler)
    return () => root.removeEventListener("vex-link", handler)
  })
  const applyLink = () => {
    if (!linking) return
    const href = linkAddress(address)
    if (!href) return setError("Use an address on this site starting with “/” (like /contact), or a full web address (https://…).")
    if (linking.anchor?.isConnected) linking.anchor.setAttribute("href", href)
    else if (linking.range) {
      linking.field.focus()
      const selection = document.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(linking.range)
      document.execCommand("createLink", false, href)
    }
    onEdited(linking.field)
    setLinking(null)
    setError("")
  }
  const removeLink = (anchor: HTMLAnchorElement) => {
    const field = fieldOf(anchor)
    if (!field) return
    anchor.replaceWith(...Array.from(anchor.childNodes))
    onEdited(field)
    setLinking(null)
  }
  const keep = (event: { preventDefault(): void }) => event.preventDefault() // keep the text selection
  return (
    <div className="vex-rich-tools">
      <span className="vex-rich-buttons" role="toolbar" aria-label="Formatting">
        <button type="button" onMouseDown={keep} onClick={() => format("bold")} title="Bold (Ctrl/⌘ B)" aria-label="Bold">
          <strong>B</strong>
        </button>
        <button type="button" onMouseDown={keep} onClick={() => format("italic")} title="Italic (Ctrl/⌘ I)" aria-label="Italic">
          <em>I</em>
        </button>
        <button type="button" onMouseDown={keep} onClick={startLink} title="Link (Ctrl/⌘ K)">
          🔗 Link
        </button>
        {extra}
      </span>
      {activeLink && !linking ? (
        <span className="vex-rich-link">
          Link to <code>{activeLink.getAttribute("href")}</code>
          <button type="button" className="vex-link" onMouseDown={keep} onClick={startLink}>
            Change
          </button>
          <button type="button" className="vex-link danger" onMouseDown={keep} onClick={() => removeLink(activeLink)}>
            Remove link
          </button>
        </span>
      ) : null}
      {linking ? (
        <span className="vex-rich-linkform">
          <input
            className="vex-text"
            autoFocus
            value={address}
            placeholder="/contact or https://…"
            aria-label="Link address"
            onChange={(e) => setAddress(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === "Enter") {
                e.preventDefault()
                applyLink()
              } else if (e.key === "Escape") setLinking(null)
            }}
          />
          <button type="button" className="vex-btn small primary" onClick={applyLink}>
            {linking.anchor ? "Update link" : "Add link"}
          </button>
          <button type="button" className="vex-link" onClick={() => setLinking(null)}>
            Cancel
          </button>
        </span>
      ) : null}
      {error ? <span className="vex-rich-error">{error}</span> : null}
    </div>
  )
}

/** Tells a field its content changed by a toolbar action (the browser doesn't always fire input for those). */
const notify = (field: HTMLElement) => field.dispatchEvent(new Event("input", { bubbles: true }))

/* ---------- lists ---------- */

interface Row {
  id: number
  text: string
  sub: boolean
}
let rowIds = 0
function rowsOf(text: string, numbered: boolean): { start: number | undefined; rows: Row[] } {
  const { start, items } = numbered ? numberedStart(text) : { start: undefined, items: lines(text) }
  const rows = items.map((line) => {
    const sub = /^-\s+(.*)$/.exec(line)
    return { id: ++rowIds, text: sub ? sub[1] : line, sub: Boolean(sub) }
  })
  return { start, rows: rows.length ? rows : [{ id: ++rowIds, text: "", sub: false }] }
}
function listText(rows: Row[], start: number | undefined): string {
  const out = rows.filter((r) => r.text.trim()).map((r, i) => `${r.sub && i > 0 ? "- " : ""}${r.text.trim()}`)
  if (start && start > 1 && out.length) out[0] = `${start}. ${out[0]}`
  return out.join("\n")
}

function ListEditor({ value, onChange, numbered, onFocusField, register }: { value: string; onChange(text: string): void; numbered: boolean; onFocusField(el: HTMLElement): void; register(first: HTMLElement | null): void }) {
  const [state, setState] = useState(() => rowsOf(value, numbered))
  const emitted = useRef(value)
  const refs = useRef(new Map<number, HTMLDivElement>())
  const [focusId, setFocusId] = useState<number | null>(null)
  useEffect(() => {
    if (value !== emitted.current) {
      setState(rowsOf(value, numbered))
      emitted.current = value
    }
  }, [value, numbered])
  useEffect(() => {
    if (focusId === null) return
    const el = refs.current.get(focusId)
    if (el) {
      el.focus()
      const range = document.createRange()
      range.selectNodeContents(el)
      range.collapse(false)
      document.getSelection()?.removeAllRanges()
      document.getSelection()?.addRange(range)
    }
    setFocusId(null)
  }, [focusId, state])
  const commit = (next: { start: number | undefined; rows: Row[] }) => {
    setState(next)
    const text = listText(next.rows, next.start)
    emitted.current = text
    onChange(text)
  }
  const update = (i: number, patch: Partial<Row>) => commit({ ...state, rows: state.rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) })
  const insertAfter = (i: number) => {
    const row = { id: ++rowIds, text: "", sub: state.rows[i]?.sub ?? false }
    commit({ ...state, rows: [...state.rows.slice(0, i + 1), row, ...state.rows.slice(i + 1)] })
    setFocusId(row.id)
  }
  const remove = (i: number) => {
    if (state.rows.length <= 1) return
    const prev = state.rows[i - 1] ?? state.rows[i + 1]
    commit({ ...state, rows: state.rows.filter((_, j) => j !== i) })
    if (prev) setFocusId(prev.id)
  }
  const move = (i: number, delta: -1 | 1) => {
    const j = i + delta
    if (j < 0 || j >= state.rows.length) return
    const rows = [...state.rows]
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
    commit({ ...state, rows })
  }
  return (
    <div className="vex-list-editor">
      <ol className={numbered ? "numbered" : "bulleted"}>
        {state.rows.map((row, i) => (
          <li key={row.id} className={row.sub && i > 0 ? "sub" : ""}>
            <span className="vex-list-mark" aria-hidden="true">
              {row.sub && i > 0 ? "◦" : numbered ? `${(state.start ?? 1) + state.rows.slice(0, i + 1).filter((r, k) => !(r.sub && k > 0)).length - 1}.` : "•"}
            </span>
            <Field
              value={row.text}
              lineBreak="<br>"
              label={`${numbered ? "Step" : "Point"} ${i + 1}`}
              onChange={(text) => update(i, { text })}
              onEnter={() => insertAfter(i)}
              onBackspaceEmpty={() => remove(i)}
              onTab={(shift) => update(i, { sub: !shift && i > 0 })}
              onFocusField={onFocusField}
              fieldRef={(el) => {
                if (el) refs.current.set(row.id, el)
                else refs.current.delete(row.id)
                if (i === 0) register(el)
              }}
            />
            <span className="vex-list-row-tools">
              <button type="button" className="vex-icon light" disabled={i === 0} onClick={() => update(i, { sub: !row.sub })} title={row.sub ? "Make it a main point" : "Make it a sub-point of the one above"} aria-label={row.sub ? "Main point" : "Sub-point"}>
                {row.sub ? "⇤" : "⇥"}
              </button>
              <button type="button" className="vex-icon light" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                ↑
              </button>
              <button type="button" className="vex-icon light" disabled={i === state.rows.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                ↓
              </button>
              <button type="button" className="vex-icon light danger" disabled={state.rows.length <= 1} onClick={() => remove(i)} aria-label="Remove">
                ×
              </button>
            </span>
          </li>
        ))}
      </ol>
      <span className="vex-buttons">
        <button type="button" className="vex-btn small" onClick={() => insertAfter(state.rows.length - 1)}>
          + Add {numbered ? "step" : "point"}
        </button>
        {numbered ? (
          <label className="vex-inline-number">
            Start at
            <input type="number" min={1} max={999} value={state.start ?? 1} onChange={(e) => commit({ ...state, start: Math.max(1, Math.min(999, Number(e.target.value) || 1)) })} />
          </label>
        ) : null}
      </span>
      <p className="vex-muted">Enter adds the next {numbered ? "step" : "point"}; Shift+Enter is a line break inside one; Tab makes a sub-point.</p>
    </div>
  )
}

/* ---------- tables ---------- */

const EMPTY_CELL = "​" // keeps an empty cell in place (the table markup trims spaces)
function gridOf(text: string): string[][] {
  const rows = tableRows(text).map((r) => r.map((c) => c.replace(ZWSP, "")))
  const width = Math.max(1, ...rows.map((r) => r.length))
  const grid = rows.length ? rows : [[""]]
  return grid.map((r) => [...r, ...Array(width - r.length).fill("")])
}
const tableText = (grid: string[][]) =>
  grid
    .filter((r) => r.some((c) => c.trim()))
    .map((r) => r.map((c) => c.trim() || EMPTY_CELL).join(" | "))
    .join("\n")

function TableEditor({ value, onChange, onFocusField, register }: { value: string; onChange(text: string): void; onFocusField(el: HTMLElement): void; register(first: HTMLElement | null): void }) {
  const [grid, setGrid] = useState(() => gridOf(value))
  const emitted = useRef(value)
  useEffect(() => {
    if (value !== emitted.current) {
      setGrid(gridOf(value))
      emitted.current = value
    }
  }, [value])
  const commit = (next: string[][]) => {
    setGrid(next)
    const text = tableText(next)
    emitted.current = text
    onChange(text)
  }
  const cols = grid[0]?.length ?? 1
  return (
    <div className="vex-table-editor">
      <div className="vex-table-scroll">
        <table>
          <tbody>
            {grid.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) => (
                  <td key={c}>
                    <Field
                      value={cell}
                      cell
                      lineBreak="<br>"
                      label={`Row ${r + 1}, column ${c + 1}`}
                      onChange={(text) => commit(grid.map((rr, i) => (i === r ? rr.map((cc, j) => (j === c ? text : cc)) : rr)))}
                      onFocusField={onFocusField}
                      fieldRef={(el) => r === 0 && c === 0 && register(el)}
                    />
                  </td>
                ))}
                <td className="vex-table-tool">
                  <button type="button" className="vex-icon light danger" disabled={grid.length <= 1} onClick={() => commit(grid.filter((_, i) => i !== r))} aria-label={`Remove row ${r + 1}`} title="Remove this row">
                    ×
                  </button>
                </td>
              </tr>
            ))}
            <tr>
              {Array.from({ length: cols }, (_, c) => (
                <td key={c} className="vex-table-tool">
                  <button type="button" className="vex-icon light danger" disabled={cols <= 1} onClick={() => commit(grid.map((row) => row.filter((_, j) => j !== c)))} aria-label={`Remove column ${c + 1}`} title="Remove this column">
                    ×
                  </button>
                </td>
              ))}
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      <span className="vex-buttons">
        <button type="button" className="vex-btn small" onClick={() => commit([...grid, Array(cols).fill("")])}>
          + Row
        </button>
        <button type="button" className="vex-btn small" disabled={cols >= 8} onClick={() => commit(grid.map((row) => [...row, ""]))}>
          + Column
        </button>
      </span>
    </div>
  )
}

/* ---------- the editor for one post block ---------- */

export function PostTextEditor({
  format,
  numbered,
  value,
  onChange,
  max,
  focusToken,
}: {
  format: "inline" | "lines" | "table"
  numbered: boolean
  value: string
  onChange(text: string): void
  max: number | null
  /** Changes when staff ask to edit this text from the page (double-click): the first field gets the caret. */
  focusToken: number
}) {
  const [advanced, setAdvanced] = useState(false)
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const first = useRef<HTMLElement | null>(null)
  const register = (el: HTMLElement | null) => {
    if (el) first.current = el
  }
  useEffect(() => {
    if (!focusToken || advanced) return
    const el = first.current
    if (!el) return
    el.focus()
    el.scrollIntoView({ block: "nearest" })
  }, [focusToken, advanced])
  const onFocusField = () => undefined
  return (
    <div className="vex-post-text" ref={setRoot}>
      {advanced ? (
        <>
          <textarea className="vex-textarea" value={value} rows={format === "inline" ? 5 : 8} maxLength={max ?? undefined} onChange={(e) => onChange(e.target.value.replace(/[^\S\n]+/g, " "))} aria-label="Formatting codes" />
          <p className="vex-muted">
            {format === "lines" ? "One item per line; “- ” at the start makes a sub-point; <br> is a line break inside one. " : format === "table" ? "One row per line; cells separated by “ | ”. " : "A new line is a line break. "}
            **bold**, *italic*, [link words](/address).
          </p>
        </>
      ) : (
        <>
          <Toolbar root={root} onEdited={notify} />
          {format === "inline" ? (
            <Field value={value} onChange={onChange} lineBreak={"\n"} label="Text" onFocusField={onFocusField} fieldRef={(el) => register(el)} />
          ) : format === "lines" ? (
            <ListEditor value={value} onChange={onChange} numbered={numbered} onFocusField={onFocusField} register={register} />
          ) : (
            <TableEditor value={value} onChange={onChange} onFocusField={onFocusField} register={register} />
          )}
        </>
      )}
      <p className={`vex-muted${max && value.length > max * 0.9 ? " warn" : ""}`}>
        {max ? `${value.length} of ${max} characters. ` : ""}
        <button type="button" className="vex-link" onClick={() => setAdvanced((a) => !a)}>
          {advanced ? "Back to the formatting buttons" : "Edit formatting codes (advanced)"}
        </button>
      </p>
    </div>
  )
}
