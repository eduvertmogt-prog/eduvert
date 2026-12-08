"use client"

import { useState, type ReactNode } from "react"
import type { Device, LookStyle, PageDoc } from "../schema"
import { parseColor } from "../color"
import { POST_BLOCK_LABEL, TEXT_BLOCKS, type PostBlockKind } from "../post"
import { SITE } from "../../site"
import type { ElementFacts } from "./canvas"
import { geoOf, lookValue, resetElement, setContent, setGeo, setLook } from "./doc-ops"
import { PostTextEditor } from "./post-text"

export type ElementInfo = ElementFacts

export interface ListActions {
  move(delta: -1 | 1): void
  remove(): void
  add(variant?: string): void
  duplicate(): void
  /** Blog post blocks: turn this block into another kind (paragraph, heading, list…), keeping its words. */
  retype?(variant: PostBlockKind): void
}

interface Props {
  doc: PageDoc
  /** Which layout settings edits go to (tablet uses the mobile settings on both sites). */
  device: Device
  /** What staff are looking at, for the explanations. */
  view: "desktop" | "tablet" | "mobile"
  id: string
  info: ElementInfo
  change(next: PageDoc, label: string, mergeKey?: string): void
  /** Opens the media library; `apply` receives the chosen image. */
  pickImage(apply: (src: string, alt: string) => void): void
  selectParent(): void
  startTyping(): void
  /** Item controls when the element is (inside) an item of a repeated block. */
  itemActions: ListActions | null
  /** Add an item, when the element is the container of a repeated block. */
  addToList: ((variant?: string) => void) | null
  /** Changes when staff double-click formatted post text on the page: its formatting controls get the caret. */
  focusToken: number
}

const toHex = (css: string) => {
  const c = parseColor(css)
  if (!c) return ""
  if (c.a === 0) return "transparent"
  return `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`
}
const pxNumber = (css: string) => {
  const n = parseFloat(css)
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : undefined
}

function Section({ title, children, open = true }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="vex-section" open={open}>
      <summary>{title}</summary>
      <div className="vex-section-body">{children}</div>
    </details>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="vex-row">
      <span className="vex-row-label">
        {label}
        {hint ? <em>{hint}</em> : null}
      </span>
      <span className="vex-row-control">{children}</span>
    </label>
  )
}

function NumberInput({ value, placeholder, onChange, step = 1, min, max, unit = "px" }: { value: number | undefined; placeholder?: number; onChange(value: number | null): void; step?: number; min?: number; max?: number; unit?: string }) {
  return (
    <span className="vex-number">
      <input
        type="number"
        inputMode="decimal"
        value={value ?? ""}
        placeholder={placeholder !== undefined ? String(placeholder) : ""}
        step={step}
        min={min}
        max={max}
        onChange={(event) => {
          const raw = event.target.value
          if (raw === "") return onChange(null)
          const n = Number(raw)
          if (Number.isFinite(n)) onChange(n)
        }}
      />
      {unit ? <i>{unit}</i> : null}
    </span>
  )
}

function ColourInput({ value, placeholder, onChange }: { value: string | undefined; placeholder: string; onChange(value: string | null): void }) {
  const shown = value ?? placeholder
  // What is being typed, until it is a whole colour: without this, "#", "#e"… were thrown away on every keystroke, so a
  // colour could only be pasted, never typed.
  const [typing, setTyping] = useState<string | null>(null)
  return (
    <span className="vex-colour">
      <span className="vex-colour-row">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(shown) ? shown : "#ffffff"} onChange={(event) => onChange(event.target.value)} aria-label="Pick a colour" />
        <input
          type="text"
          value={typing ?? value ?? ""}
          placeholder={placeholder || "none"}
          maxLength={11}
          aria-label="Colour code, for example #1769c2"
          onChange={(event) => {
            const v = event.target.value.trim().toLowerCase()
            if (v === "") {
              setTyping(null)
              onChange(null)
            } else if (/^#[0-9a-f]{6}$/.test(v) || v === "transparent") {
              setTyping(null)
              onChange(v)
            } else setTyping(event.target.value)
          }}
          onBlur={() => setTyping(null)}
        />
        {value ? (
          <button type="button" className="vex-link" onClick={() => onChange(null)}>
            Clear
          </button>
        ) : null}
      </span>
      <span className="vex-swatches">
        {SITE.palette.map((colour) => (
          <button
            key={colour.value}
            type="button"
            title={colour.name}
            aria-label={colour.name}
            className={colour.value === value ? "on" : ""}
            style={{ background: colour.value }}
            onClick={() => onChange(colour.value)}
          />
        ))}
      </span>
    </span>
  )
}

function Choice<T extends string>({ value, options, onChange }: { value: T | undefined; options: { value: T; label: string }[]; onChange(value: T | null): void }) {
  return (
    <span className="vex-choice">
      {options.map((option) => (
        <button key={option.value} type="button" className={value === option.value ? "on" : ""} onClick={() => onChange(value === option.value ? null : option.value)}>
          {option.label}
        </button>
      ))}
    </span>
  )
}

/** Plain names for item types (blog post blocks); other lists show their own words. */
const variantLabel = (v: string) => (POST_BLOCK_LABEL as Record<string, string>)[v] ?? v

const LOCK_TEXT: Record<string, string> = {
  content: "The words or number here are set by the site (for example a fee or a course name the CRM uses). You can still change its look, position and size.",
  geometry: "Position and size are locked: this element is part of a scroll animation that measures where things are. You can still change its words and look.",
  all: "This element is locked: it is part of a pinned scroll animation that would break if it changed.",
}

export function Inspector({ doc, device, view, id, info, change, pickImage, selectParent, startTyping, itemActions, addToList, focusToken }: Props) {
  const element = doc.elements[id] ?? {}
  const c = info.computed
  const isText = info.textEditable || info.kind === "counter"
  const deviceName = device === "desktop" ? "desktop" : "tablet & phone"
  const geometryLocked = info.lock === "geometry" || info.lock === "all"
  const styleLocked = info.lock === "all"

  const look = <K extends keyof LookStyle>(key: K) => lookValue(doc, id, device, key)
  const setL = (patch: Partial<Record<keyof LookStyle, unknown>>, label: string, key?: string) =>
    change(setLook(doc, id, device, patch as never), label, key ? `${id}:${device}:${key}` : undefined)
  const geo = geoOf(doc, id, device)
  const setG = (patch: Record<string, unknown>, label: string, key?: string) => change(setGeo(doc, id, device, patch as never), label, key ? `${id}:${device}:geo:${key}` : undefined)
  const inheritedHint = (inherited: boolean) => (inherited ? "from desktop" : undefined)
  const currentText = element.text ?? info.text
  const item = info.item
  const formatted = info.format === "inline" || info.format === "lines" || info.format === "table" ? info.format : null
  const blockKind = item?.listId === "post.body" && item.variant && (TEXT_BLOCKS as string[]).includes(item.variant) ? (item.variant as PostBlockKind) : null

  return (
    <div className="vex-inspector">
      <div className="vex-insp-head">
        <div>
          <p className="vex-insp-kind">
            {info.kind === "box" ? "Box" : info.kind}
            {info.auto ? " · prepared automatically" : ""}
          </p>
          <h2>{info.label}</h2>
        </div>
        <div className="vex-insp-actions">
          {info.parent ? (
            <button type="button" className="vex-link" onClick={selectParent}>
              Select parent
            </button>
          ) : null}
          {doc.elements[id] ? (
            <button type="button" className="vex-link danger" onClick={() => change(resetElement(doc, id), `Reset ${info.label}`)}>
              Reset all
            </button>
          ) : null}
        </div>
      </div>
      {info.lock ? <p className="vex-note">🔒 {info.note || LOCK_TEXT[info.lock]}</p> : info.note ? <p className="vex-note">{info.note}</p> : null}
      {view === "tablet" ? <p className="vex-note">You're looking at the tablet width. On this site tablets use the mobile layout settings, so changes here also apply on phones.</p> : null}

      {item && itemActions ? (
        <Section title={`${item.label}: ${item.itemLabel} ${item.index + 1} of ${item.count}`}>
          <span className="vex-buttons">
            <button type="button" className="vex-btn small" disabled={item.index === 0} onClick={() => itemActions.move(-1)}>
              ↑ Move up
            </button>
            <button type="button" className="vex-btn small" disabled={item.index === item.count - 1} onClick={() => itemActions.move(1)}>
              ↓ Move down
            </button>
          </span>
          <span className="vex-buttons">
            <button type="button" className="vex-btn small" disabled={item.count >= item.max} onClick={() => itemActions.duplicate()}>
              Duplicate
            </button>
            {item.variants.length > 1 ? (
              item.variants.map((v) => (
                <button key={v} type="button" className="vex-btn small" disabled={item.count >= item.max} onClick={() => itemActions.add(v)}>
                  + {variantLabel(v)}
                </button>
              ))
            ) : (
              <button type="button" className="vex-btn small" disabled={item.count >= item.max} onClick={() => itemActions.add()}>
                + Add {item.itemLabel} after
              </button>
            )}
            <button type="button" className="vex-btn small danger" disabled={item.count <= item.min} onClick={() => itemActions.remove()}>
              Remove
            </button>
          </span>
          <p className="vex-muted">
            {item.min === item.max ? `Exactly ${item.min} ${item.itemLabel}s.` : `${item.min} to ${item.max} ${item.itemLabel}s.`} {item.why}
          </p>
        </Section>
      ) : null}

      {info.listbox && addToList ? (
        <Section title={`${info.listbox.label}: ${info.listbox.count} ${info.listbox.itemLabel}s`}>
          <span className="vex-buttons">
            {info.listbox.variants.length > 1 ? (
              info.listbox.variants.map((v) => (
                <button key={v} type="button" className="vex-btn small" disabled={info.listbox!.count >= info.listbox!.max} onClick={() => addToList(v)}>
                  + {variantLabel(v)}
                </button>
              ))
            ) : (
              <button type="button" className="vex-btn small" disabled={info.listbox.count >= info.listbox.max} onClick={() => addToList()}>
                + Add {info.listbox.itemLabel}
              </button>
            )}
          </span>
          <p className="vex-muted">
            {info.listbox.min === info.listbox.max ? `Exactly ${info.listbox.min}.` : `${info.listbox.min} to ${info.listbox.max}.`} {info.listbox.why} Select an {info.listbox.itemLabel} to move or remove it.
          </p>
        </Section>
      ) : null}

      {blockKind && itemActions?.retype ? (
        <Section title="Block type">
          <select className="vex-select" value={blockKind} aria-label="Block type" onChange={(event) => itemActions.retype!(event.target.value as PostBlockKind)}>
            {TEXT_BLOCKS.map((kind) => (
              <option key={kind} value={kind}>
                {POST_BLOCK_LABEL[kind][0].toUpperCase() + POST_BLOCK_LABEL[kind].slice(1)}
              </option>
            ))}
          </select>
          <p className="vex-muted">Turning a block into another type keeps its words. Headings keep plain words only (no bold or links).</p>
        </Section>
      ) : null}

      {info.textEditable && formatted ? (
        <Section title="Text">
          <PostTextEditor
            key={id}
            format={formatted}
            numbered={item?.variant === "numbered"}
            value={currentText}
            max={info.max}
            focusToken={focusToken}
            onChange={(text) => change(setContent(doc, id, { text }), `Edit ${info.label}`, `${id}:text`)}
          />
          {element.text !== undefined ? (
            <button type="button" className="vex-link" onClick={() => change(setContent(doc, id, { text: null }), `Original text for ${info.label}`)}>
              Use the original text
            </button>
          ) : null}
        </Section>
      ) : info.textEditable ? (
        <Section title="Text">
          <textarea
            className="vex-textarea"
            value={currentText}
            maxLength={info.max ?? undefined}
            rows={3}
            onChange={(event) => change(setContent(doc, id, { text: event.target.value.replace(/\s+/g, " ") }), `Edit ${info.label}`, `${id}:text`)}
          />
          <p className={`vex-muted${info.max && currentText.length > info.max * 0.9 ? " warn" : ""}`}>
            {info.max ? `${currentText.length} of ${info.max} characters. ` : ""}
            <button type="button" className="vex-link" onClick={startTyping}>
              Type on the page
            </button>{" "}
            (or double-click it there)
          </p>
          {info.sentence ? (
            <p className="vex-note">
              Reads as: <q>{info.sentence}</q>
            </p>
          ) : null}
          {element.text !== undefined ? (
            <button type="button" className="vex-link" onClick={() => change(setContent(doc, id, { text: null }), `Original text for ${info.label}`)}>
              Use the original text
            </button>
          ) : null}
        </Section>
      ) : info.kind !== "image" && info.kind !== "counter" && info.lock !== "content" && info.text.trim() && !info.listbox ? (
        <p className="vex-muted vex-pad">This box contains other elements. Select the text itself to change the words.</p>
      ) : null}

      {info.kind === "counter" ? (
        <Section title="Counter">
          <Row label="Number">
            <NumberInput value={element.count} placeholder={info.count} unit="" min={0} max={10_000_000} onChange={(v) => change(setContent(doc, id, { count: v === null ? null : Math.round(v) }), `Change ${info.label}`, `${id}:count`)} />
          </Row>
          <Row label="After the number">
            <input
              className="vex-text"
              value={element.suffix ?? info.suffix ?? ""}
              maxLength={4}
              onChange={(event) => {
                const v = event.target.value
                if (/^[A-Za-z+%]{0,4}$/.test(v)) change(setContent(doc, id, { suffix: v }), `Change ${info.label}`, `${id}:suffix`)
              }}
            />
          </Row>
          <p className="vex-muted">The page counts up to this number as visitors scroll. The canvas shows the new number after the next save.</p>
        </Section>
      ) : null}

      {info.kind === "image" && info.lock !== "content" && info.lock !== "all" ? (
        <Section title="Image">
          {info.image ? <img className="vex-thumb" src={element.src ?? info.image} alt="" /> : null}
          <span className="vex-buttons">
            <button type="button" className="vex-btn" onClick={() => pickImage((src, alt) => change(setContent(doc, id, { src, alt: alt || element.alt || info.alt || null }), `Replace ${info.label}`))}>
              Choose or upload…
            </button>
            {element.src ? (
              <button type="button" className="vex-link" onClick={() => change(setContent(doc, id, { src: null }), `Restore ${info.label}`)}>
                Use original
              </button>
            ) : null}
          </span>
          <Row label="Alt text" hint="read aloud to blind visitors">
            <input className="vex-text" value={element.alt ?? info.alt} maxLength={300} onChange={(event) => change(setContent(doc, id, { alt: event.target.value }), `Alt text for ${info.label}`, `${id}:alt`)} />
          </Row>
          <Row label="Fit">
            <Choice value={look("objectFit").value} options={[{ value: "cover", label: "Fill" }, { value: "contain", label: "Fit" }]} onChange={(v) => setL({ objectFit: v }, "Image fit")} />
          </Row>
        </Section>
      ) : null}

      {styleLocked ? null : (
        <>
          {isText ? (
            <Section title={`Typography · ${deviceName}`}>
              <Row label="Font" hint={inheritedHint(look("fontFamily").inherited)}>
                <select className="vex-select" value={look("fontFamily").value ?? ""} onChange={(event) => setL({ fontFamily: event.target.value || null }, "Font")}>
                  <option value="">Unchanged</option>
                  {Object.keys(SITE.fonts).map((key) => (
                    <option key={key} value={key}>
                      {SITE.fontLabels[key] ?? key}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Size" hint={inheritedHint(look("fontSize").inherited)}>
                <NumberInput value={look("fontSize").value} placeholder={pxNumber(c.fontSize)} min={8} max={200} onChange={(v) => setL({ fontSize: v }, "Font size", "fontSize")} />
              </Row>
              <Row label="Weight" hint={inheritedHint(look("fontWeight").inherited)}>
                <select className="vex-select" value={look("fontWeight").value ?? ""} onChange={(event) => setL({ fontWeight: event.target.value ? Number(event.target.value) : null }, "Font weight")}>
                  <option value="">Unchanged ({c.fontWeight})</option>
                  {[300, 400, 500, 600, 700, 800].map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </Row>
              <Row label="Style">
                <Choice value={look("fontStyle").value} options={[{ value: "normal", label: "Normal" }, { value: "italic", label: "Italic" }]} onChange={(v) => setL({ fontStyle: v }, "Font style")} />
              </Row>
              <Row label="Align">
                <Choice value={look("textAlign").value} options={[{ value: "left", label: "Left" }, { value: "center", label: "Centre" }, { value: "right", label: "Right" }]} onChange={(v) => setL({ textAlign: v }, "Alignment")} />
              </Row>
              <Row label="Line height" hint={inheritedHint(look("lineHeight").inherited)}>
                <NumberInput value={look("lineHeight").value} placeholder={pxNumber(c.lineHeight) && pxNumber(c.fontSize) ? Math.round((pxNumber(c.lineHeight)! / pxNumber(c.fontSize)!) * 100) / 100 : undefined} step={0.05} min={0.8} max={3} unit="×" onChange={(v) => setL({ lineHeight: v }, "Line height", "lineHeight")} />
              </Row>
              <Row label="Letter spacing">
                <NumberInput value={look("letterSpacing").value} placeholder={c.letterSpacing === "normal" ? 0 : pxNumber(c.letterSpacing)} step={0.1} min={-5} max={20} onChange={(v) => setL({ letterSpacing: v }, "Letter spacing", "letterSpacing")} />
              </Row>
              <Row label="Text colour" hint={inheritedHint(look("color").inherited)}>
                <ColourInput value={look("color").value} placeholder={toHex(c.color)} onChange={(v) => setL({ color: v }, "Text colour", "color")} />
              </Row>
            </Section>
          ) : null}

          <Section title={`Background · ${deviceName}`} open={info.kind === "box"}>
            <Row label="Colour" hint={inheritedHint(look("backgroundColor").inherited)}>
              <ColourInput value={look("backgroundColor").value} placeholder={toHex(c.backgroundColor)} onChange={(v) => setL({ backgroundColor: v }, "Background colour", "backgroundColor")} />
            </Row>
            <Row label="Image">
              <span className="vex-buttons">
                <button type="button" className="vex-btn" onClick={() => pickImage((src) => setL({ backgroundImage: src }, "Background image"))}>
                  {look("backgroundImage").value ? "Replace…" : "Choose or upload…"}
                </button>
                {look("backgroundImage").value ? (
                  <button type="button" className="vex-link" onClick={() => setL({ backgroundImage: null }, "Remove background image")}>
                    Remove
                  </button>
                ) : null}
              </span>
            </Row>
            <p className="vex-muted">Publishing is blocked if text on top becomes hard to read.</p>
          </Section>

          <Section title={`Border & corners · ${deviceName}`} open={false}>
            <Row label="Width">
              <NumberInput value={look("borderWidth").value} placeholder={pxNumber(c.borderTopWidth)} min={0} max={40} onChange={(v) => setL({ borderWidth: v }, "Border width", "borderWidth")} />
            </Row>
            <Row label="Style">
              <Choice value={look("borderStyle").value} options={[{ value: "solid", label: "Solid" }, { value: "dashed", label: "Dashed" }, { value: "dotted", label: "Dotted" }, { value: "none", label: "None" }]} onChange={(v) => setL({ borderStyle: v }, "Border style")} />
            </Row>
            <Row label="Colour">
              <ColourInput value={look("borderColor").value} placeholder={toHex(c.borderTopColor)} onChange={(v) => setL({ borderColor: v }, "Border colour", "borderColor")} />
            </Row>
            <Row label="Rounded corners" hint={inheritedHint(look("borderRadius").inherited)}>
              <NumberInput value={look("borderRadius").value} placeholder={pxNumber(c.borderTopLeftRadius)} min={0} max={400} onChange={(v) => setL({ borderRadius: v }, "Rounded corners", "borderRadius")} />
            </Row>
          </Section>

          <Section title={`Spacing · ${deviceName}`} open={false}>
            <p className="vex-muted">Padding is space inside the element; margin is space around it.</p>
            <div className="vex-grid4">
              {(["Top", "Right", "Bottom", "Left"] as const).map((side) => (
                <Row key={`p${side}`} label={`Padding ${side.toLowerCase()}`}>
                  <NumberInput value={look(`padding${side}`).value} placeholder={pxNumber(c.getPropertyValue(`padding-${side.toLowerCase()}`))} min={0} max={400} onChange={(v) => setL({ [`padding${side}`]: v }, "Padding", `padding${side}`)} />
                </Row>
              ))}
              {(["Top", "Right", "Bottom", "Left"] as const).map((side) => (
                <Row key={`m${side}`} label={`Margin ${side.toLowerCase()}`}>
                  <NumberInput value={look(`margin${side}`).value} placeholder={pxNumber(c.getPropertyValue(`margin-${side.toLowerCase()}`))} min={-400} max={400} onChange={(v) => setL({ [`margin${side}`]: v }, "Margin", `margin${side}`)} />
                </Row>
              ))}
            </div>
          </Section>
        </>
      )}

      {geometryLocked ? null : (
        <Section title={`Position & size · ${deviceName} only`}>
          <p className="vex-muted">Drag the element or its label to move it; drag the white handles to resize. These apply to the {deviceName} layout only.</p>
          <div className="vex-grid4">
            <Row label="Move X">
              <NumberInput value={geo.x} placeholder={0} min={-2000} max={2000} onChange={(v) => setG({ x: v }, "Move", "x")} />
            </Row>
            <Row label="Move Y">
              <NumberInput value={geo.y} placeholder={0} min={-2000} max={2000} onChange={(v) => setG({ y: v }, "Move", "y")} />
            </Row>
            <Row label="Width">
              <NumberInput value={geo.width} placeholder={info.size.width} min={1} max={4000} onChange={(v) => setG({ width: v }, "Width", "width")} />
            </Row>
            <Row label="Height">
              <NumberInput value={geo.height} placeholder={info.size.height} min={1} max={4000} onChange={(v) => setG({ height: v }, "Height", "height")} />
            </Row>
          </div>
          <span className="vex-buttons">
            <button type="button" className="vex-link" disabled={geo.x === undefined && geo.y === undefined} onClick={() => setG({ x: null, y: null }, "Reset position")}>
              Reset position
            </button>
            <button type="button" className="vex-link" disabled={geo.width === undefined && geo.height === undefined} onClick={() => setG({ width: null, height: null, display: null }, "Reset size")}>
              Reset size
            </button>
          </span>
          <label className="vex-check">
            <input type="checkbox" checked={Boolean(geo.hidden)} onChange={(event) => setG({ hidden: event.target.checked || null }, event.target.checked ? `Hide on ${deviceName}` : `Show on ${deviceName}`)} />
            Hide on {deviceName}
          </label>
        </Section>
      )}
    </div>
  )
}
