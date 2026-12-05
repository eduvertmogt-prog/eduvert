"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { docStatus } from "./status"

/**
 * Finding a page or post: a search box over every editable page, shared design and blog post, grouped the way the
 * site is organised, with what visitors see at each address. Replaces a single long menu (well over a hundred posts).
 */

export interface PickerDoc {
  key: string
  kind: "fixed" | "template" | "composed" | "post"
  title: string
  path: string | null
  group: string
  status: "untouched" | "draft" | "live" | "changed"
  /** What visitors get at the address now. */
  shows: "published" | "original" | "missing"
  original: "page" | "article" | "design" | null
}

type Scope = "all" | "pages" | "posts"

const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}/]+/gu, " ").trim()

/** Every typed word must appear in the title or the address; titles that start with the search come first. */
function search(docs: PickerDoc[], q: string): PickerDoc[] {
  const terms = words(q).split(" ").filter(Boolean)
  if (!terms.length) return docs
  const scored = docs.flatMap((d) => {
    const title = words(d.title)
    const hay = `${title} ${words(d.path ?? "")} ${words(d.group)}`
    if (!terms.every((t) => hay.includes(t))) return []
    const score = (title.startsWith(terms[0]) ? 0 : title.split(" ").some((w) => w.startsWith(terms[0])) ? 1 : 2) + (d.kind === "post" ? 0.5 : 0)
    return [{ d, score }]
  })
  return scored.sort((a, b) => a.score - b.score || a.d.title.localeCompare(b.d.title)).map((x) => x.d)
}

const POSTS_PREVIEW = 6

export function PagePicker({ docs, current, onPick, loading = false }: { docs: PickerDoc[]; current: string | null; onPick(key: string): void; loading?: boolean }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const [scope, setScope] = useState<Scope>("all")
  const [active, setActive] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const currentDoc = docs.find((d) => d.key === current)

  const counts = useMemo(() => ({ all: docs.length, pages: docs.filter((d) => d.kind !== "post").length, posts: docs.filter((d) => d.kind === "post").length }), [docs])
  const results = useMemo(() => {
    const inScope = docs.filter((d) => scope === "all" || (scope === "posts" ? d.kind === "post" : d.kind !== "post"))
    return search(inScope, q)
  }, [docs, q, scope])
  const searching = Boolean(q.trim())
  // Grouped as the site is organised; while searching, best matches first in one list.
  const groups = useMemo(() => {
    if (searching) return [{ name: `${results.length} match${results.length === 1 ? "" : "es"}`, items: results, more: 0 }]
    const out = new Map<string, PickerDoc[]>()
    for (const d of results) out.set(d.group, [...(out.get(d.group) ?? []), d])
    return [...out.entries()].map(([name, items]) => {
      const collapse = scope === "all" && items[0]?.kind === "post" && items.length > POSTS_PREVIEW
      return { name, items: collapse ? items.slice(0, POSTS_PREVIEW) : items, more: collapse ? items.length - POSTS_PREVIEW : 0 }
    })
  }, [results, searching, scope])
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])

  useEffect(() => {
    if (!open) return
    setActive(Math.max(0, flat.findIndex((d) => d.key === current)))
    window.setTimeout(() => input.current?.focus(), 0)
    const away = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", away)
    return () => document.removeEventListener("pointerdown", away)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  useEffect(() => setActive(0), [q, scope])
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" })
  }, [active])

  const pick = (d: PickerDoc | undefined) => {
    if (!d) return
    setOpen(false)
    setQ("")
    if (d.key !== current) onPick(d.key)
  }
  const status = currentDoc ? docStatus(currentDoc) : null
  let index = -1
  return (
    <div className="vex-picker" ref={box}>
      <button type="button" className="vex-picker-btn" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Find a page or blog post">
        <span className="vex-picker-title">{currentDoc?.title ?? "Choose a page"}</span>
        {status ? <span className={`vex-chip ${status.tone}`}>{status.label}</span> : null}
        <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="vex-picker-pop" role="dialog" aria-label="Find a page or blog post">
          <input
            ref={input}
            className="vex-text"
            type="search"
            placeholder={loading ? "Loading pages and posts…" : `Search ${counts.all} pages and posts by title or address…`}
            value={q}
            aria-label="Search pages and posts"
            aria-controls="vex-picker-list"
            aria-activedescendant={flat[active] ? `vex-pick-${active}` : undefined}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === "ArrowDown") {
                e.preventDefault()
                setActive((a) => Math.min(flat.length - 1, a + 1))
              } else if (e.key === "ArrowUp") {
                e.preventDefault()
                setActive((a) => Math.max(0, a - 1))
              } else if (e.key === "Enter") {
                e.preventDefault()
                pick(flat[active])
              } else if (e.key === "Escape") setOpen(false)
            }}
          />
          <div className="vex-picker-scopes" role="tablist" aria-label="Show">
            {(["all", "pages", "posts"] as const).map((s) => (
              <button key={s} type="button" role="tab" aria-selected={scope === s} className={scope === s ? "on" : ""} onClick={() => setScope(s)}>
                {s === "all" ? "Everything" : s === "pages" ? "Pages" : "Blog posts"} <em>{loading ? "…" : counts[s]}</em>
              </button>
            ))}
          </div>
          <div className="vex-picker-list" id="vex-picker-list" role="listbox" aria-label="Pages and posts" aria-busy={loading} ref={list}>
            {loading ? <p className="vex-muted vex-pad">Loading pages and posts…</p> : null}
            {groups.map((g) => (
              <div key={g.name} role="group" aria-label={g.name}>
                <p className="vex-picker-group">{g.name}</p>
                {g.items.map((d) => {
                  index++
                  const i = index
                  const st = docStatus(d)
                  return (
                    <button
                      key={d.key}
                      id={`vex-pick-${i}`}
                      data-index={i}
                      type="button"
                      role="option"
                      aria-selected={d.key === current}
                      className={`vex-picker-item${i === active ? " active" : ""}${d.key === current ? " current" : ""}`}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => pick(d)}
                    >
                      <span className="vex-picker-name">
                        <strong>{d.title}</strong>
                        <small>{d.path ?? "shared design"}</small>
                      </span>
                      <span className={`vex-chip ${st.tone}`}>{st.label}</span>
                    </button>
                  )
                })}
                {g.more ? (
                  <button type="button" className="vex-link vex-picker-more" onClick={() => setScope("posts")}>
                    Show all {g.items.length + g.more} blog posts
                  </button>
                ) : null}
              </div>
            ))}
            {!flat.length && !loading ? <p className="vex-muted vex-pad">Nothing matches “{q}”. Try fewer words, or part of the address.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
