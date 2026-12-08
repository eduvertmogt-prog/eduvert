"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { buildCss } from "../css"
import { mergeDocs } from "../merge"
import { convertBlockText, POST_RULES, type PostBlockKind } from "../post"
import { DocError, emptyDoc, effectiveRules, ruleFor, validateDoc, type Device, type ListItem, type PageDoc } from "../schema"
import { CSS_RULES, LIBRARY, SITE, SITE_RULES } from "../../site"
import { Canvas, friendlyLabel, type GeometryChange } from "./canvas"
import { reportForRecord, runChecks, type CheckReport, type Issue } from "./checker"
import {
  addItem,
  addSection,
  diffDocs,
  duplicateItem,
  editedCount,
  editedIds,
  geoOf,
  moveItem,
  moveSection,
  removeItem,
  removeSection,
  setContent,
  setGeo,
  setListOrder,
  setSeo,
} from "./doc-ops"
import { Inspector, type ElementInfo, type ListActions } from "./inspector"
import { MediaLibrary } from "./media-library"
import { PagePicker, type PickerDoc } from "./page-picker"
import { ORIGINAL_NAME, REACH_NOTE, unpublishConsequence, visitorSentence, when } from "./status"
import { unfinishedContent, type Unfinished } from "../unfinished"
import { ssoErrorMessage } from "../sso-messages"
import "./editor.css"

/* ---------- shapes from the API ---------- */

interface Staff {
  id: string
  email: string
  name: string
  role: "editor" | "publisher" | "admin"
  caps: ("edit" | "publish" | "pages" | "staff")[]
  via: "password" | "crm"
}
interface PageState {
  key: string
  kind: "fixed" | "template" | "composed" | "post"
  title: string
  path: string | null
  /** Built on this shared template ("course"). */
  template?: string
  /** For a template: the pages built on it. */
  usedBy?: string[]
  sitewide?: boolean
  draft: PageDoc
  rev: number
  draftUpdatedAt: string | null
  draftUpdatedBy: string | null
  publishedRev: number | null
  publishedAt: string | null
  publishedBy: string | null
  published: PageDoc | null
  check: { rev: number; blocking: number; warnings: number; at: string; by: string | null; fresh: boolean } | null
  draftNotes?: { removed: string[]; problems: string[] }
  companion?: PageDoc | null
  /** What the site shows here when nothing is published: its coded page, its coded article, the coded design, or nothing. */
  original: "page" | "article" | "design" | null
  /** What visitors get right now (read from the live store visitors are served from). */
  visitor: { shows: "published" | "original" | "missing"; recordMatches: boolean }
  /** Template words still in the saved draft. */
  unfinished: Unfinished[]
}
type DocSummary = PickerDoc
interface Version {
  id: string
  kind: string
  rev: number
  created_at: string
  by: string | null
  note: string | null
  has_doc: boolean
}
interface Original {
  text?: string
  src?: string
  alt?: string
  count?: number
  suffix?: string
  grouped: boolean
}
type View = "desktop" | "tablet" | "mobile"

const VIEW_WIDTH: Record<View, number> = { desktop: SITE.checkWidths.desktop, tablet: SITE.checkWidths.tablet, mobile: SITE.checkWidths.mobile }
/**
 * Which half of a template pairing each render shows. Editing a page built on a template: the page's draft over the
 * template's live design. Editing a template: the template's draft under the sample page's live content.
 */
function pairing(state: { kind: string; template?: string }) {
  if (state.kind === "template") return { edit: "&psrc=live&tsrc=draft", draft: "src=live&tsrc=draft", live: "src=live&tsrc=live" }
  if (state.template) return { edit: "&tsrc=live", draft: "src=draft&tsrc=live", live: "src=live&tsrc=live" }
  return { edit: "", draft: "src=draft", live: "src=live" }
}

const KIND_LABEL: Record<string, string> = { draft: "Draft saved", published: "Published", unpublished: "Unpublished", restored: "Restored to draft" }

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) }, credentials: "same-origin" })
  const body = (await response.json().catch(() => ({}))) as T & { error?: string; problems?: string[] }
  if (!response.ok) {
    const error = new Error([body.error ?? `Request failed (${response.status}).`, ...(body.problems ?? []).slice(0, 4)].join(" ")) as Error & { status?: number }
    error.status = response.status
    throw error
  }
  return body
}

/* ---------- sign-in ---------- */

function SignIn({ onSignedIn }: { onSignedIn(staff: Staff): void }) {
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  // undefined until the sign-in options are known, so the local form doesn't open and then snap shut.
  const [crm, setCrm] = useState<{ enabled: boolean; label: string; local?: boolean } | null | undefined>(undefined)
  useEffect(() => {
    api<{ enabled: boolean; label: string; local?: boolean }>("/edit/api/sso").then(setCrm, () => setCrm(null))
    const params = new URLSearchParams(window.location.search)
    if (params.get("sso_error")) setError(ssoErrorMessage(params.get("sso_error")))
  }, [])
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError("")
    try {
      const { staff } = await api<{ staff: Staff }>("/edit/api/session", { method: "POST", body: JSON.stringify({ email: form.get("email"), password: form.get("password") }) })
      onSignedIn(staff)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="vex-signin">
      <div className="vex-signin-card">
        <p className="vex-brand">{SITE.name}</p>
        <h1>Website editor</h1>
        {crm?.enabled ? (
          <>
            <a className="vex-btn primary wide" href="/edit/api/sso?start=1">
              Sign in with your {crm.label} account
            </a>
            <p className="vex-muted">Use the same email and password as the CRM. Your editor permissions are set separately by an editor admin.</p>
          </>
        ) : null}
        {error ? (
          <p className="vex-error" role="alert">
            {error}
          </p>
        ) : null}
        {crm === undefined ? <p className="vex-muted">Loading sign-in options…</p> : null}
        {/* Password sign-in only where the website allows it (off whenever the CRM sign-in is set up, unless switched on). */}
        {crm === undefined || (crm && crm.local === false) ? null : (
        <details className="vex-local" open={!crm?.enabled}>
          <summary>{crm?.enabled ? "Other sign-in (local test accounts)" : "Sign in"}</summary>
          <form onSubmit={submit}>
            <label>
              Email
              <input name="email" type="email" autoComplete="username" required />
            </label>
            <label>
              Password
              <input name="password" type="password" autoComplete="current-password" required />
            </label>
            <button className="vex-btn" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
          </form>
        </details>
        )}
      </div>
    </main>
  )
}

export function EditorApp() {
  const [staff, setStaff] = useState<Staff | null | undefined>(undefined)
  useEffect(() => {
    api<{ staff: Staff | null }>("/edit/api/session").then(({ staff }) => setStaff(staff), () => setStaff(null))
  }, [])
  if (staff === undefined) return <main className="vex-loading">Loading the editor…</main>
  if (!staff) return <SignIn onSignedIn={setStaff} />
  return <Editor staff={staff} onSignedOut={() => setStaff(null)} />
}

/* ---------- state banner ---------- */

function stateOf(state: PageState | null, dirty: boolean) {
  if (!state) return { tone: "info", title: "Loading…", detail: "" }
  const shows = state.visitor.shows
  const sentence = visitorSentence(state)
  const mismatch = state.visitor.recordMatches ? "" : " (The live store and the page's record disagree. Publish again to put them back in step.)"
  if (dirty) return { tone: "draft", title: "Unsaved changes", detail: `${sentence} Your changes are not saved yet.${mismatch}` }
  if (shows === "published") {
    if (state.rev !== state.publishedRev) return { tone: "draft", title: "Live · newer draft not published", detail: `${sentence} Your saved draft (revision ${state.rev}) is not live yet.${mismatch}` }
    return { tone: "live", title: "Live", detail: `${sentence}${mismatch}` }
  }
  if (shows === "original") {
    const name = ORIGINAL_NAME[state.original ?? "page"]
    if (state.rev === 0) return { tone: "info", title: name[0].toUpperCase() + name.slice(1), detail: `No edits yet. ${sentence}${mismatch}` }
    return { tone: "draft", title: "Draft · not published", detail: `${sentence}${mismatch}` }
  }
  return { tone: "offline", title: "Not on the website", detail: `${sentence} Review & publish to put it live.${mismatch}` }
}

/**
 * Asks the address itself, as a visitor (no staff cookie), what it shows now, and compares that with what the
 * editor says. Only pages and posts made or imported in the editor can be told apart this way: a 404 means "page not
 * found", and a post from the editor carries its own markers that the site's coded article doesn't.
 */
async function checkVisitorView(state: PageState): Promise<string> {
  if (!state.path || (state.kind !== "composed" && state.kind !== "post")) return ""
  try {
    const response = await fetch(state.path, { credentials: "omit", cache: "no-store" })
    const html = response.ok ? await response.text() : ""
    const seen = response.status === 404 ? "missing" : !response.ok ? null : state.kind === "post" && !html.includes('data-ve="post.title"') ? "original" : "published"
    if (!seen) return ` (The address answered ${response.status}; check it yourself.)`
    if (seen === state.visitor.shows) return " Checked at the address just now."
    const what = { missing: "“page not found”", original: "the original article", published: "the published version" }[seen]
    return ` Careful: the address still shows ${what}. Live changes can take up to a minute to reach every visitor; check again shortly.`
  } catch {
    return ""
  }
}

/* ---------- the editor ---------- */

function Editor({ staff, onSignedOut }: { staff: Staff; onSignedOut(): void }) {
  const canPublish = staff.caps.includes("publish")
  const [docs, setDocs] = useState<DocSummary[]>([])
  const [docsLoaded, setDocsLoaded] = useState(false)
  const [docKey, setDocKey] = useState<string | null>(null)
  const [state, setState] = useState<PageState | null>(null)
  const [doc, setDoc] = useState<PageDoc>(emptyDoc())
  const [saved, setSaved] = useState<PageDoc>(emptyDoc())
  const savedRef = useRef(saved)
  savedRef.current = saved
  const [view, setView] = useState<View>("desktop")
  const [selected, setSelected] = useState<string | null>(null)
  const [info, setInfo] = useState<ElementInfo | null>(null)
  const [past, setPast] = useState<{ doc: PageDoc; label: string; key?: string; at: number }[]>([])
  const [future, setFuture] = useState<{ doc: PageDoc; label: string }[]>([])
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "error" | "info" } | null>(null)
  const [busy, setBusy] = useState("")
  const [panel, setPanel] = useState<"elements" | "page" | "access">("elements")
  const [showHistory, setShowHistory] = useState(false)
  const [versions, setVersions] = useState<Version[]>([])
  const [frameKey, setFrameKey] = useState(0)
  const [panelOpen, setPanelOpen] = useState(true)
  const [stage, setStage] = useState({ width: 1000, height: 700 })
  const [interact, setInteract] = useState(false)
  const [nav, setNav] = useState<{ id: string; label: string; kind: string; depth: number; auto: boolean }[]>([])
  /** The frame load that `nav` was settled for. Unmatched edits are only judged against a finished, settled scan of the
   * current page: while a page loads, `nav` is empty or still the previous page's, which made every edit look unmatched. */
  const [navFor, setNavFor] = useState(-1)
  const frameKeyRef = useRef(frameKey)
  frameKeyRef.current = frameKey
  const [filter, setFilter] = useState("")
  const [review, setReview] = useState(false)
  const [picker, setPicker] = useState<null | ((src: string, alt: string) => void)>(null)
  const [newPage, setNewPage] = useState(false)
  /** Bumped when staff double-click formatted post text on the page: its formatting controls get the caret. */
  const [focusToken, setFocusToken] = useState(0)

  const iframe = useRef<HTMLIFrameElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvas = useRef<Canvas | null>(null)
  const docRef = useRef(doc)
  const stateRef = useRef(state)
  const viewRef = useRef(view)
  const originals = useRef<Map<string, Original>>(new Map())
  const restoreScroll = useRef(0)
  docRef.current = doc
  stateRef.current = state
  viewRef.current = view
  const device: Device = view === "desktop" ? "desktop" : "mobile"
  const deviceRef = useRef(device)
  deviceRef.current = device

  const dirty = useMemo(() => JSON.stringify(doc) !== JSON.stringify(saved), [doc, saved])
  const say = (text: string, tone: "ok" | "error" | "info" = "info") => setMessage({ text, tone })
  const rules = useMemo(() => effectiveRules(doc, state ? (SITE_RULES.docs[state.key]?.rules ?? (state.kind === "composed" ? SITE_RULES.composedRules : state.kind === "post" ? POST_RULES : undefined)) : undefined, SITE_RULES.site), [doc, state])
  const rulesRef = useRef(rules)
  rulesRef.current = rules

  /* ----- documents ----- */

  const loadDocs = useCallback(async () => {
    const list = (await api<{ docs: DocSummary[] }>("/edit/api/docs")).docs
    setDocs(list)
    setDocsLoaded(true)
    return list
  }, [])

  useEffect(() => {
    loadDocs()
      .then((list) => {
        const wanted = new URLSearchParams(window.location.search).get("doc")
        setDocKey(list.find((d) => d.key === wanted)?.key ?? list.find((d) => d.kind !== "template")?.key ?? list[0]?.key ?? null)
      })
      .catch((e) => ((e as { status?: number }).status === 401 ? onSignedOut() : say((e as Error).message, "error")))
  }, [loadDocs, onSignedOut])

  const loadOriginals = useCallback(async (path: string) => {
    const html = await fetch(`${path}?ve=base`, { credentials: "same-origin", cache: "no-store" }).then((r) => r.text())
    const parsed = new DOMParser().parseFromString(html, "text/html")
    const map = new Map<string, Original>()
    parsed.querySelectorAll<HTMLElement>("[data-ve]").forEach((el) => {
      const id = el.dataset.ve!
      if (map.has(id)) return
      const img = el.tagName === "IMG" ? (el as HTMLImageElement) : null
      const isCounter = el.dataset.veKind === "counter"
      const textual = el.dataset.veKind === "text" || el.dataset.veKind === "button" || el.dataset.veT !== undefined
      map.set(id, {
        text: textual ? (el.dataset.veSource ?? (el.textContent ?? "").replace(/\s+/g, " ").trim()) : undefined,
        src: img?.getAttribute("src") ?? undefined,
        alt: img?.getAttribute("alt") ?? undefined,
        count: isCounter && el.dataset.count ? Number(el.dataset.count) : undefined,
        suffix: isCounter ? el.dataset.suffix : undefined,
        grouped: el.dataset.grouped === "true",
      })
    })
    originals.current = map
  }, [])

  const openDoc = useCallback(
    async (key: string) => {
      setBusy("Opening the page…")
      try {
        const page = await api<PageState>(`/edit/api/page?key=${encodeURIComponent(key)}`)
        if (page.path) await loadOriginals(page.path)
        setState(page)
        setDoc(page.draft)
        setSaved(page.draft)
        setPast([])
        setFuture([])
        setSelected(null)
        setInfo(null)
        restoreScroll.current = 0
        touched.current = new Set()
        setFrameKey((k) => k + 1)
        const url = new URL(window.location.href)
        url.searchParams.set("doc", key)
        window.history.replaceState(null, "", url)
        const notes = page.draftNotes
        if (notes?.removed.length)
          say(
            `${notes.removed.length} earlier edit${notes.removed.length === 1 ? " was" : "s were"} left out because ${notes.removed.length === 1 ? "that part is" : "those parts are"} now locked (${notes.removed.slice(0, 3).join("; ")}${notes.removed.length > 3 ? "; …" : ""}). Save to keep the draft this way.`,
            "info",
          )
        else if (notes?.problems.length) say(`This draft needs fixing before it can be saved: ${notes.problems.slice(0, 3).join(" ")}`, "error")
      } catch (e) {
        if ((e as { status?: number }).status === 401) onSignedOut()
        else say((e as Error).message, "error")
      } finally {
        setBusy("")
      }
    },
    [loadOriginals, onSignedOut],
  )
  useEffect(() => {
    if (docKey) void openDoc(docKey)
  }, [docKey, openDoc])

  /* ----- applying the document to the canvas ----- */

  /** Elements whose content the editor changed on the canvas (so "use original" can put the coded content back). */
  const touched = useRef<Set<string>>(new Set())
  /**
   * Shows a document on the canvas: styles always; words, images and numbers where they differ from what the page
   * already shows. `rendered` is the document the server rendered the page with (on a fresh load, the saved draft):
   * content that matches it is left alone, so the page isn't changed while React is still hydrating it.
   */
  const applyToCanvas = useCallback((next: PageDoc, rendered?: PageDoc) => {
    const c = canvas.current
    if (!c) return
    const same = (a?: PageDoc["elements"][string], b?: PageDoc["elements"][string]) =>
      a?.text === b?.text && a?.src === b?.src && a?.alt === b?.alt && a?.count === b?.count && a?.suffix === b?.suffix
    // Shown over (or under) the other half of a template pairing, as visitors will see them together.
    const st = stateRef.current
    const shown = st?.kind === "template" ? mergeDocs(next, st.companion ?? null) : st?.template ? mergeDocs(st.companion ?? null, next) : next
    c.setCss(buildCss(shown, CSS_RULES))
    for (const [id, original] of originals.current) {
      const element = next.elements[id]
      const has = element?.text !== undefined || element?.src !== undefined || element?.count !== undefined || element?.suffix !== undefined || element?.alt !== undefined
      if (!has && !touched.current.has(id)) continue
      if (has) touched.current.add(id)
      else touched.current.delete(id)
      if (rendered && same(rendered.elements[id], element)) continue
      if (original.count !== undefined) c.setCounter(id, element?.count ?? original.count, element?.suffix ?? original.suffix ?? "", original.grouped)
      else if (original.src !== undefined) c.setImage(id, element?.src ?? original.src, element?.alt ?? original.alt ?? "")
      else if (original.text !== undefined) c.setText(id, element?.text ?? original.text)
    }
    // Elements added after the page loaded (new list items) have no coded original: show their typed text.
    for (const [id, element] of Object.entries(next.elements)) {
      if (element.text !== undefined && !originals.current.has(id) && !(rendered && same(rendered.elements[id], element))) c.setText(id, element.text)
    }
  }, [])
  useEffect(() => applyToCanvas(doc), [doc, applyToCanvas])

  /* ----- edits and undo ----- */

  const change = useCallback((next: PageDoc, label: string, mergeKey?: string) => {
    const current = docRef.current
    if (JSON.stringify(next) === JSON.stringify(current)) return
    setPast((stack) => {
      const last = stack[stack.length - 1]
      if (mergeKey && last?.key === mergeKey && Date.now() - last.at < 1200) return [...stack.slice(0, -1), { ...last, at: Date.now() }]
      return [...stack.slice(-99), { doc: current, label, key: mergeKey, at: Date.now() }]
    })
    setFuture([])
    setDoc(next)
  }, [])

  const undo = useCallback(() => {
    setPast((stack) => {
      const last = stack[stack.length - 1]
      if (!last) return stack
      setFuture((f) => [...f, { doc: docRef.current, label: last.label }])
      setDoc(last.doc)
      say(`Undid: ${last.label}`)
      return stack.slice(0, -1)
    })
  }, [])
  const redo = useCallback(() => {
    setFuture((stack) => {
      const last = stack[stack.length - 1]
      if (!last) return stack
      setPast((p) => [...p, { doc: docRef.current, label: last.label, at: 0 }])
      setDoc(last.doc)
      say(`Redid: ${last.label}`)
      return stack.slice(0, -1)
    })
  }, [])

  /* ----- saving ----- */

  const reloadFrame = () => {
    restoreScroll.current = iframe.current?.contentWindow?.scrollY ?? 0
    setFrameKey((k) => k + 1)
  }

  const save = useCallback(
    async (opts: { reload?: boolean; quiet?: boolean } = {}): Promise<PageState | null> => {
      const current = stateRef.current
      if (!current) return null
      if (JSON.stringify(docRef.current) === JSON.stringify(current.draft) && current.rev > 0) return current
      try {
        validateDoc(docRef.current, SITE_RULES.site, rulesRef.current)
      } catch (e) {
        say((e as DocError).problems?.join(" ") ?? (e as Error).message, "error")
        return null
      }
      setBusy("Saving draft…")
      try {
        const next = await api<PageState>("/edit/api/page", { method: "PUT", body: JSON.stringify({ key: current.key, doc: docRef.current, rev: current.rev }) })
        setState(next)
        setDoc(next.draft)
        setSaved(next.draft)
        if (!opts.quiet) say(`Draft saved at ${when(next.draftUpdatedAt)}. Drafts are never shown to visitors. ${visitorSentence(next)}`, "ok")
        if (opts.reload !== false) reloadFrame()
        void loadDocs()
        return next
      } catch (e) {
        say((e as Error).message, "error")
        return null
      } finally {
        setBusy("")
      }
    },
    [loadDocs],
  )
  const saveRef = useRef(save)
  saveRef.current = save

  /** Structural changes (list items, sections) need the page to render again: save and reload the canvas. */
  const structural = useCallback(
    async (next: PageDoc, label: string, select?: string | null) => {
      change(next, label)
      docRef.current = next
      const result = await saveRef.current({ quiet: true })
      if (result) {
        say(`${label}. Saved automatically because the page layout changed.`, "ok")
        if (select !== undefined) setSelected(select)
      }
    },
    [change],
  )

  const onKey = useCallback(
    (event: KeyboardEvent) => {
      const mod = event.metaKey || event.ctrlKey
      if (!mod) return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return
      const k = event.key.toLowerCase()
      if (k === "z") {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      } else if (k === "y") {
        event.preventDefault()
        redo()
      } else if (k === "s") {
        event.preventDefault()
        void saveRef.current()
      }
    },
    [undo, redo],
  )
  useEffect(() => {
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onKey])

  /* ----- the canvas ----- */

  const describe = useCallback((id: string | null) => {
    const facts = id ? canvas.current?.describe(id) : null
    setInfo(facts ?? null)
  }, [])

  useEffect(() => {
    canvas.current = new Canvas(() => iframe.current, {
      onSelect: (id) => {
        setSelected(id)
        describe(id)
        if (id) {
          setPanelOpen(true)
          setPanel("elements")
        }
      },
      onGeometry: (id, g: GeometryChange, final) => {
        const next = setGeo(docRef.current, id, deviceRef.current, g)
        if (!final) {
          canvas.current?.setCss(buildCss(next, CSS_RULES))
          return
        }
        change(next, "Move or resize", `${id}:${deviceRef.current}:geo`)
        describe(id)
        window.setTimeout(() => {
          const covered = canvas.current?.coveredControls(id) ?? []
          if (!covered.length) setMessage((m) => (m?.text.startsWith("Careful: this now covers") ? null : m))
          else say(`Careful: this now covers “${covered.slice(0, 2).join("”, “")}” on ${viewRef.current}. Publishing is blocked until the button is clear.`, "error")
        }, 150)
      },
      onText: (id, text) => {
        const max = canvas.current?.describe(id)?.max
        change(setContent(docRef.current, id, { text: max ? text.slice(0, max) : text }), "Edit text")
      },
      geometryOf: (id) => geoOf(docRef.current, id, deviceRef.current),
      locked: (id) => {
        const rule = ruleFor(rulesRef.current.elements, id)
        return rule?.lock ? { lock: rule.lock, why: rule.why } : null
      },
      maxText: (id) => {
        const rule = ruleFor(rulesRef.current.elements, id)?.text
        return rule?.max ?? null
      },
      onFormattedEdit: (id) => {
        setSelected(id)
        describe(id)
        setPanelOpen(true)
        setPanel("elements")
        setFocusToken((t) => t + 1)
      },
    })
    return () => canvas.current?.detach()
  }, [change, describe])

  useEffect(() => {
    if (canvas.current) canvas.current.interactive = interact
  }, [interact])

  const onFrameLoad = useCallback(() => {
    const c = canvas.current
    const frameDoc = iframe.current?.contentDocument
    if (!c || !frameDoc) return
    c.attach()
    c.interactive = interact
    frameDoc.addEventListener("keydown", onKey)
    applyToCanvas(docRef.current, savedRef.current)
    const scan = () => {
      const items: typeof nav = []
      frameDoc.querySelectorAll<HTMLElement>("[data-ve]").forEach((el) => {
        let depth = 0
        for (let p = el.parentElement?.closest("[data-ve]"); p; p = p.parentElement?.closest("[data-ve]")) depth++
        items.push({ id: el.dataset.ve!, label: friendlyLabel(el), kind: el.tagName === "IMG" ? "image" : el.dataset.veKind ?? (el.dataset.veT !== undefined ? "text" : "box"), depth, auto: el.dataset.veA !== undefined })
      })
      return items
    }
    setNav(scan())
    // Client components can add editable parts just after load: scan once more when the page has settled, and only then
    // let the panel judge which saved edits match nothing (see `orphans`). A newer load (or a closed frame) cancels this.
    const loadKey = frameKeyRef.current
    window.setTimeout(() => {
      if (frameKeyRef.current !== loadKey || iframe.current?.contentDocument !== frameDoc) return
      setNav(scan())
      setNavFor(loadKey)
    }, 700)
    if (restoreScroll.current) iframe.current?.contentWindow?.scrollTo(0, restoreScroll.current)
    // "item:<list>|<key>": a list item that was just added or duplicated: select its first text (or the item).
    if (selected?.startsWith("item:")) {
      const [listId, key] = selected.slice(5).split("|")
      const itemEl = frameDoc.querySelector<HTMLElement>(`[data-ve-list="${CSS.escape(listId)}"][data-ve-item="${CSS.escape(key)}"]`)
      const target = itemEl ? (itemEl.querySelector<HTMLElement>('[data-ve-kind="text"], [data-ve-t]') ?? (itemEl.dataset.ve ? itemEl : itemEl.querySelector<HTMLElement>("[data-ve]"))) : null
      const id = target?.dataset.ve ?? null
      setSelected(id)
      if (id) {
        c.select(id)
        c.scrollTo(id)
        describe(id)
      } else setInfo(null)
      return
    }
    if (selected && c.element(selected)) {
      c.select(selected)
      describe(selected)
    } else if (selected) {
      setSelected(null)
      setInfo(null)
    }
  }, [applyToCanvas, describe, interact, onKey, selected])

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const observer = new ResizeObserver(() => setStage({ width: el.clientWidth, height: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  const frameWidth = VIEW_WIDTH[view]
  const scale = Math.min(1, (stage.width - 24) / frameWidth)
  const frameHeight = view === "mobile" ? Math.min(844, (stage.height - 24) / scale) : Math.max(400, (stage.height - 24) / scale)
  useEffect(() => {
    const t = window.setTimeout(() => describe(selected), 350)
    return () => window.clearTimeout(t)
  }, [view, selected, describe, doc])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault()
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])

  /* ----- list and section actions ----- */

  const currentItems = (listId: string): ListItem[] => {
    const frameDoc = iframe.current?.contentDocument
    if (!frameDoc) return []
    return Array.from(frameDoc.querySelectorAll<HTMLElement>(`[data-ve-list="${CSS.escape(listId)}"][data-ve-item]`)).map((el) =>
      el.dataset.veVariant ? { key: el.dataset.veItem!, variant: el.dataset.veVariant } : { key: el.dataset.veItem! },
    )
  }
  // List buttons only where this document may change that list (a shared template's design can't add items).
  const listAllowed = (listId: string) => Boolean(ruleFor(rulesRef.current.lists, listId))
  const itemActions: ListActions | null = info?.item && listAllowed(info.item.listId)
    ? {
        move: (delta) => void structural(moveItem(docRef.current, info.item!.listId, currentItems(info.item!.listId), info.item!.key, delta), delta < 0 ? "Moved up" : "Moved down"),
        remove: () => {
          if (!window.confirm(`Remove this ${info.item!.itemLabel}? You can undo this, or restore an earlier version.`)) return
          void structural(removeItem(docRef.current, info.item!.listId, currentItems(info.item!.listId), info.item!.key), `Removed the ${info.item!.itemLabel}`, null)
        },
        add: (variant) => {
          const added = addItem(docRef.current, info.item!.listId, currentItems(info.item!.listId), info.item!.key, variant)
          void structural(added.doc, `Added a ${info.item!.itemLabel}`, `item:${info.item!.listId}|${added.key}`)
        },
        retype: (variant: PostBlockKind) => {
          const { listId, key } = info.item!
          const from = (info.item!.variant ?? "paragraph") as PostBlockKind
          if (from === variant) return
          const textId = `${listId}.${key}.text`
          const items = currentItems(listId).map((it) => (it.key === key ? { ...it, variant } : it))
          const words = docRef.current.elements[textId]?.text ?? info.text
          const next = setContent(setListOrder(docRef.current, listId, items), textId, { text: convertBlockText(from, variant, words) || null })
          void structural(next, `Changed block ${info.item!.index + 1} to a ${variant === "numbered" ? "numbered list" : variant === "list" ? "bulleted list" : variant.replace("minorheading", "smallest heading").replace("subheading", "small heading")}`, textId)
        },
        duplicate: () => {
          const frameDoc = iframe.current?.contentDocument
          const prefix = `${info.item!.listId}.${info.item!.key}.`
          const texts: Record<string, string> = {}
          frameDoc?.querySelectorAll<HTMLElement>(`[data-ve^="${CSS.escape(prefix)}"]`).forEach((el) => {
            const field = el.dataset.ve!.slice(prefix.length)
            if (!field.includes(".") && (el.dataset.veKind === "text" || el.dataset.veKind === "button")) texts[field] = (el.textContent ?? "").trim()
          })
          const copy = duplicateItem(docRef.current, info.item!.listId, currentItems(info.item!.listId), info.item!.key, texts)
          void structural(copy.doc, `Duplicated the ${info.item!.itemLabel}`, `item:${info.item!.listId}|${copy.key}`)
        },
      }
    : null
  const addToList = info?.listbox && listAllowed(info.listbox.listId)
    ? (variant?: string) => {
        const added = addItem(docRef.current, info.listbox!.listId, currentItems(info.listbox!.listId), null, variant)
        void structural(added.doc, `Added a ${info.listbox!.itemLabel}`, `item:${info.listbox!.listId}|${added.key}`)
      }
    : null

  /* ----- publishing ----- */

  const openReview = async () => {
    const result = await save({ quiet: true })
    if (result) setReview(true)
  }

  const unpublish = async () => {
    if (!state) return
    // Exactly what visitors will get afterwards: the site's own version where it has one, otherwise nothing.
    const after = unpublishConsequence(state)
    if (!window.confirm(`Unpublish? ${after} ${REACH_NOTE} Your draft is kept.`)) return
    setBusy("Unpublishing…")
    try {
      const next = await api<PageState>("/edit/api/unpublish", { method: "POST", body: JSON.stringify({ key: state.key }) })
      setState(next)
      say(`Unpublished. ${visitorSentence(next)} ${REACH_NOTE}`, "ok")
      void checkVisitorView(next).then((checked) => checked && say(`Unpublished. ${visitorSentence(next)}${checked}`, checked.startsWith(" Careful") ? "error" : "ok"))
      void openHistory()
      void loadDocs()
    } catch (e) {
      say((e as Error).message, "error")
    } finally {
      setBusy("")
    }
  }

  const openHistory = async () => {
    if (state) setShowHistory(true)
  }
  // The history follows the page that is open, and every save, publish and unpublish of it.
  const historyKey = state ? `${state.key}|${state.rev}|${state.publishedRev}|${state.publishedAt}` : ""
  useEffect(() => {
    if (!showHistory || !historyKey) return
    let cancelled = false
    api<{ versions: Version[] }>(`/edit/api/versions?key=${encodeURIComponent(historyKey.split("|")[0])}`).then(
      (r) => !cancelled && setVersions(r.versions),
      (e) => !cancelled && say((e as Error).message, "error"),
    )
    return () => {
      cancelled = true
    }
  }, [showHistory, historyKey])

  const restore = async (version: Version, thenReview: boolean) => {
    if (!state) return
    if (dirty && !window.confirm("You have unsaved changes. Restoring replaces them. Continue?")) return
    setBusy("Restoring…")
    try {
      const next = await api<PageState>("/edit/api/restore", { method: "POST", body: JSON.stringify({ key: state.key, versionId: version.id, rev: state.rev }) })
      setState(next)
      setDoc(next.draft)
      setSaved(next.draft)
      setPast([])
      setFuture([])
      say(`Version #${version.id} is now the draft.${thenReview ? " Checking it before publishing…" : " Review & publish when ready."}`, "ok")
      reloadFrame()
      void openHistory()
      if (thenReview) setReview(true)
    } catch (e) {
      say((e as Error).message, "error")
    } finally {
      setBusy("")
    }
  }

  const signOut = async () => {
    if (dirty && !window.confirm("You have unsaved changes. Sign out anyway?")) return
    await api("/edit/api/session", { method: "DELETE" }).catch(() => null)
    onSignedOut()
  }

  const selectId = (id: string | null) => {
    setSelected(id)
    canvas.current?.select(id)
    describe(id)
    if (id) canvas.current?.scrollTo(id)
  }

  const locate = (issue: Issue) => {
    setReview(false)
    const target: View = issue.device
    setView(target)
    window.setTimeout(() => {
      if (issue.id && canvas.current?.element(issue.id)) selectId(issue.id)
      else if (issue.rect) iframe.current?.contentWindow?.scrollTo(0, Math.max(0, issue.rect.y - 120))
      say(`${issue.label}: ${issue.message} ${issue.fix}`, "error")
    }, 500)
  }

  /** Takes staff to an unfinished part of the page from the review or the Page panel. */
  const locateUnfinished = (u: Unfinished) => {
    setReview(false)
    window.setTimeout(() => {
      if (canvas.current?.element(u.id)) {
        selectId(u.id)
        setPanelOpen(true)
        setPanel("elements")
      }
      say(`${u.where}: ${u.message} ${u.fix}`, u.level === "sample" ? "error" : "info")
    }, 300)
  }
  const liveUnfinished = useMemo(() => (state ? unfinishedContent(state.kind, doc, SITE_RULES.site, rules) : []), [state, doc, rules])

  const banner = stateOf(state, dirty)
  const orphans = useMemo(() => {
    // Only once the current page has loaded and settled, and only if it rendered editable parts at all (a page that
    // failed to load says nothing about which edits still match).
    if (navFor !== frameKey || nav.length === 0) return []
    const present = new Set(nav.map((n) => n.id))
    return Object.keys(doc.elements).filter((id) => !present.has(id))
  }, [doc, nav, navFor, frameKey])
  const shownNav = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return nav.filter((n) => (q ? n.label.toLowerCase().includes(q) : !n.auto || n.kind === "text" || n.kind === "image")).slice(0, 400)
  }, [nav, filter])

  return (
    <div className={`vex-app${panelOpen ? "" : " panel-closed"}`}>
      <header className="vex-bar">
        <div className="vex-bar-group">
          <span className="vex-logo" title={SITE.name}>
            {SITE.key.toUpperCase()}
          </span>
          <PagePicker docs={docs} loading={!docsLoaded} current={docKey} onPick={(key) => (!dirty || window.confirm("Leave without saving?")) && setDocKey(key)} />
          {staff.caps.includes("pages") ? (
            <button type="button" className="vex-btn ghost" onClick={() => setNewPage(true)}>
              + New page
            </button>
          ) : null}
        </div>
        <div className="vex-bar-group vex-devices" role="group" aria-label="Device">
          {(["desktop", "tablet", "mobile"] as const).map((d) => (
            <button key={d} type="button" className={view === d ? "on" : ""} onClick={() => setView(d)} aria-pressed={view === d}>
              {d === "desktop" ? "🖥" : d === "tablet" ? "▭" : "📱"}
              <span className="vex-wide-only"> {d === "desktop" ? "Desktop" : d === "tablet" ? "Tablet" : "Mobile"}</span>
            </button>
          ))}
        </div>
        <div className="vex-bar-group">
          <button type="button" className="vex-icon" onClick={undo} disabled={!past.length} title={past.length ? `Undo: ${past[past.length - 1].label}` : "Nothing to undo"} aria-label="Undo">
            ↶
          </button>
          <button type="button" className="vex-icon" onClick={redo} disabled={!future.length} title="Redo" aria-label="Redo">
            ↷
          </button>
          <button type="button" className={`vex-btn ghost${interact ? " on" : ""}`} onClick={() => setInteract((v) => !v)} aria-pressed={interact} title="Let clicks reach the page (open questions, tabs). Turn off to select again.">
            {interact ? "Interacting" : "Interact"}
          </button>
          <button type="button" className="vex-btn ghost vex-wide-only" onClick={() => (showHistory ? setShowHistory(false) : void openHistory())}>
            History
          </button>
          <button type="button" className="vex-btn" onClick={() => void save()} disabled={!!busy || !dirty}>
            {dirty ? "Save draft" : "Saved"}
          </button>
          <button type="button" className="vex-btn primary" onClick={() => void openReview()} disabled={!!busy || !state || (!dirty && state.rev === 0)} title="Check the draft at every screen size, see what changed, then publish">
            Review &amp; publish
          </button>
          <button type="button" className="vex-btn ghost vex-wide-only" onClick={() => void signOut()} title={`${staff.name} (${staff.role}${staff.via === "crm" ? ", signed in through the CRM" : ""})`}>
            Sign out
          </button>
        </div>
      </header>

      <div className={`vex-status tone-${banner.tone}`} aria-live="polite">
        <span className="vex-state">
          <strong>{busy || banner.title}</strong>
          {busy ? null : <span>{banner.detail}</span>}
          {!busy && state?.path ? (
            <a className="vex-visitor-link" href={state.path} target="_blank" rel="noreferrer" title="Opens the address as visitors see it (drafts are never shown there)">
              View as visitor ↗
            </a>
          ) : null}
          {dirty ? <span className="vex-count">{editedCount(doc)} edited elements</span> : null}
        </span>
        {message ? (
          <span className={`vex-msg ${message.tone}`}>
            {message.text}
            <button type="button" aria-label="Dismiss" onClick={() => setMessage(null)}>
              ×
            </button>
          </span>
        ) : null}
      </div>

      <aside className="vex-panel" aria-label="Editor panel">
        <button type="button" className="vex-panel-toggle" onClick={() => setPanelOpen((o) => !o)}>
          {panelOpen ? "Hide panel ▾" : selected ? `Edit: ${info?.label ?? selected} ▴` : "Panel ▴"}
        </button>
        <div className="vex-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={panel === "elements"} className={panel === "elements" ? "on" : ""} onClick={() => setPanel("elements")}>
            {selected ? "Element" : "Elements"}
          </button>
          <button type="button" role="tab" aria-selected={panel === "page"} className={panel === "page" ? "on" : ""} onClick={() => setPanel("page")}>
            Page
          </button>
          {staff.caps.includes("staff") ? (
            <button type="button" role="tab" aria-selected={panel === "access"} className={panel === "access" ? "on" : ""} onClick={() => setPanel("access")}>
              Access
            </button>
          ) : null}
        </div>

        {panel === "elements" && selected && info ? (
          <>
            <button type="button" className="vex-back" onClick={() => selectId(null)}>
              ← All elements
            </button>
            <Inspector
              doc={doc}
              device={device}
              view={view}
              id={selected}
              info={info}
              change={change}
              pickImage={(apply) => setPicker(() => apply)}
              selectParent={() => info.parent && selectId(info.parent)}
              startTyping={() => {
                const el = canvas.current?.element(selected)
                if (el) canvas.current?.startEditing(el)
              }}
              itemActions={itemActions}
              addToList={addToList}
              focusToken={focusToken}
            />
          </>
        ) : null}

        {panel === "elements" && !selected ? (
          <div className="vex-nav">
            <h2>Page elements</h2>
            <p className="vex-muted">Click anything on the page, or find it here. Double-click text to type. Use Interact to open questions and tabs.</p>
            <input className="vex-text" placeholder="Search elements…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            {orphans.length ? (
              <div className="vex-note">
                {orphans.length} edit{orphans.length === 1 ? "" : "s"} no longer match{orphans.length === 1 ? "es" : ""} anything on this page (the page's code changed).{" "}
                <button
                  type="button"
                  className="vex-link"
                  onClick={() => {
                    // Check each one against the page as it is now: only edits with no element on the loaded page go.
                    const frameDoc = iframe.current?.contentDocument
                    if (!frameDoc || navFor !== frameKey) return
                    const gone = orphans.filter((id) => !frameDoc.querySelector(`[data-ve="${CSS.escape(id)}"]`))
                    if (!gone.length) return
                    const elements = { ...doc.elements }
                    gone.forEach((id) => delete elements[id])
                    change({ ...doc, elements }, "Removed edits that no longer match")
                  }}
                >
                  Remove them
                </button>
              </div>
            ) : null}
            <ul>
              {shownNav.map((item, i) => (
                <li key={`${item.id}-${i}`}>
                  <button type="button" style={{ paddingLeft: 8 + Math.min(item.depth, 6) * 12 }} onClick={() => selectId(item.id)}>
                    <span>{item.label}</span>
                    <em>
                      {doc.elements[item.id] ? "● " : ""}
                      {item.kind}
                    </em>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {panel === "page" && state ? (
          <PagePanel
            state={state}
            doc={doc}
            staff={staff}
            change={change}
            structural={structural}
            pickImage={(apply) => setPicker(() => apply)}
            onUnpublish={unpublish}
            unfinished={liveUnfinished}
            onLocate={locateUnfinished}
            onDeleted={async () => {
              const list = await loadDocs()
              setDocKey(list[0]?.key ?? null)
            }}
            say={say}
          />
        ) : null}

        {panel === "access" ? <AccessPanel staff={staff} say={say} /> : null}
      </aside>

      <section className={`vex-stage ${view}`} ref={stageRef} aria-label="Page canvas">
        {state?.path ? (
          <div className="vex-frame-wrap" style={{ width: frameWidth * scale, height: frameHeight * scale }}>
            <iframe
              key={frameKey}
              ref={iframe}
              title="Page being edited"
              src={`${state.path}?ve=edit${pairing(state).edit}&f=${frameKey}`}
              onLoad={onFrameLoad}
              style={{ width: frameWidth, height: frameHeight, transform: `scale(${scale})` }}
            />
          </div>
        ) : (
          <p className="vex-muted">Choose a page to edit.</p>
        )}
      </section>

      {showHistory && state ? (
        <aside className="vex-history" aria-label="History">
          <div className="vex-history-head">
            <h2>History</h2>
            <button type="button" className="vex-icon" onClick={() => setShowHistory(false)} aria-label="Close history">
              ×
            </button>
          </div>
          <span className="vex-buttons vex-narrow-only">
            {state.path ? (
              <a className="vex-btn" href={`${state.path}?ve=preview`} target="_blank" rel="noreferrer">
                Preview draft
              </a>
            ) : null}
            <button type="button" className="vex-btn" onClick={() => void signOut()}>
              Sign out ({staff.name})
            </button>
          </span>
          {canPublish && state.publishedRev !== null ? (
            <button type="button" className="vex-btn danger" onClick={() => void unpublish()}>
              Unpublish this page
            </button>
          ) : null}
          <ol>
            {versions.map((v) => (
              <li key={v.id}>
                <p>
                  <strong>{KIND_LABEL[v.kind] ?? v.kind}</strong> · #{v.id}
                  {state.publishedRev === v.rev && v.kind === "published" ? <span className="vex-pill live">live</span> : null}
                </p>
                <p className="vex-muted">
                  {when(v.created_at)} · {v.by ?? "staff"}
                  {v.note ? ` · ${v.note}` : ""}
                </p>
                {v.has_doc ? (
                  <span className="vex-buttons">
                    <button type="button" className="vex-link" onClick={() => void restore(v, false)}>
                      Restore as draft
                    </button>
                    {canPublish ? (
                      <button type="button" className="vex-link" onClick={() => void restore(v, true)}>
                        Restore &amp; review
                      </button>
                    ) : null}
                  </span>
                ) : null}
              </li>
            ))}
            {!versions.length ? <li className="vex-muted">No history yet.</li> : null}
          </ol>
        </aside>
      ) : null}

      {review && state ? (
        <ReviewPanel
          state={state}
          canPublish={canPublish}
          original={(id) => originals.current.get(id)}
          labelFor={(id) => {
            const el = canvas.current?.element(id)
            return el ? friendlyLabel(el) : id
          }}
          onClose={() => setReview(false)}
          onLocate={locate}
          onLocateUnfinished={locateUnfinished}
          onState={(next) => {
            setState(next)
            void loadDocs()
          }}
          say={say}
        />
      ) : null}

      {picker ? (
        <MediaLibrary
          canDelete={canPublish}
          onClose={() => setPicker(null)}
          onPick={(src, alt) => {
            picker(src, alt)
            setPicker(null)
          }}
        />
      ) : null}

      {newPage ? (
        <NewPageDialog
          onClose={() => setNewPage(false)}
          onCreated={async (key) => {
            setNewPage(false)
            await loadDocs()
            setDocKey(key)
          }}
        />
      ) : null}
    </div>
  )
}

/* ---------- review & publish ---------- */

function ReviewPanel({
  state,
  canPublish,
  original,
  labelFor,
  onClose,
  onLocate,
  onLocateUnfinished,
  onState,
  say,
}: {
  state: PageState
  canPublish: boolean
  original(id: string): { text?: string; src?: string } | undefined
  labelFor(id: string): string
  onClose(): void
  onLocate(issue: Issue): void
  onLocateUnfinished(u: Unfinished): void
  onState(next: PageState): void
  say(text: string, tone?: "ok" | "error" | "info"): void
}) {
  const [progress, setProgress] = useState("Starting the checks…")
  const [report, setReport] = useState<CheckReport | null>(null)
  const [error, setError] = useState("")
  const [tab, setTab] = useState<"checks" | "changes" | "compare">("checks")
  const [compareView, setCompareView] = useState<View>("desktop")
  const [publishing, setPublishing] = useState(false)
  const changes = useMemo(() => diffDocs(state.published, state.draft, original), [state, original])
  const blocking = report?.issues.filter((i) => i.severity === "block") ?? []
  const warnings = report?.issues.filter((i) => i.severity === "warn") ?? []
  // Template words still in this draft (worked out by the server for exactly this revision).
  const samples = state.unfinished.filter((u) => u.level === "sample")
  const starters = state.unfinished.filter((u) => u.level === "starter")
  const [keep, setKeep] = useState<Set<string>>(new Set())
  const unconfirmed = starters.filter((u) => !keep.has(u.key))
  const toFix = blocking.length + samples.length
  const liveRef = useRef<HTMLIFrameElement>(null)
  const draftRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    let cancelled = false
    if (!state.path) return
    // A template changes every page built on it: check each of them, not just the sample.
    const paths = state.kind === "template" && state.usedBy?.length ? state.usedBy : [state.path]
    const run = async () => {
      const reports = []
      for (const path of paths) {
        const r = await runChecks({ path, draftQuery: pairing(state).draft, widths: SITE.checkWidths, draft: state.draft, live: state.published, edited: editedIds(null, state.draft), declared: state.kind === "post" ? Object.keys(POST_RULES.elements ?? {}) : [], onProgress: (t) => !cancelled && setProgress(paths.length > 1 ? `${path}: ${t}` : t) })
        reports.push(paths.length > 1 ? { ...r, issues: r.issues.map((i) => ({ ...i, label: `${i.label} (on ${path})` })) } : r)
      }
      const [first, ...rest] = reports
      return rest.reduce((all, r) => ({ ...all, issues: [...all.issues, ...r.issues.filter((i) => i.kind !== "orphan")], durationMs: all.durationMs + r.durationMs, stats: { texts: all.stats.texts + r.stats.texts, controls: all.stats.controls + r.stats.controls, boxes: all.stats.boxes + r.stats.boxes } }), first)
    }
    run()
      .then(async (r) => {
        if (cancelled) return
        setReport(r)
        const next = await api<PageState>("/edit/api/check", { method: "POST", body: JSON.stringify({ key: state.key, rev: state.rev, report: reportForRecord(r) }) })
        onState(next)
      })
      .catch((e) => !cancelled && setError((e as Error).message))
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.key, state.rev])

  // Scroll the two compare views together.
  useEffect(() => {
    if (tab !== "compare") return
    const a = liveRef.current
    const b = draftRef.current
    if (!a || !b) return
    let lock = false
    const sync = (from: HTMLIFrameElement, to: HTMLIFrameElement) => () => {
      if (lock) return
      lock = true
      const y = from.contentWindow?.scrollY ?? 0
      to.contentWindow?.scrollTo(0, y)
      requestAnimationFrame(() => (lock = false))
    }
    const bind = () => {
      a.contentWindow?.addEventListener("scroll", sync(a, b))
      b.contentWindow?.addEventListener("scroll", sync(b, a))
    }
    a.addEventListener("load", bind)
    b.addEventListener("load", bind)
    return () => {
      a.removeEventListener("load", bind)
      b.removeEventListener("load", bind)
    }
  }, [tab, compareView])

  const publish = async () => {
    setPublishing(true)
    try {
      const next = await api<PageState>("/edit/api/publish", { method: "POST", body: JSON.stringify({ key: state.key, rev: state.rev, keep: starters.filter((u) => keep.has(u.key)).map((u) => u.key) }) })
      onState(next)
      const done = `Published. ${visitorSentence(next)} ${REACH_NOTE}${starters.length ? " The wording you kept on purpose is recorded in the history." : ""}`
      say(done, "ok")
      onClose()
      void checkVisitorView(next).then((checked) => checked && say(`${done}${checked}`, checked.startsWith(" Careful") ? "error" : "ok"))
    } catch (e) {
      say((e as Error).message, "error")
    } finally {
      setPublishing(false)
    }
  }

  const width = SITE.checkWidths[compareView]
  const compareScale = Math.min(1, 520 / width)
  return (
    <div className="vex-modal" role="dialog" aria-modal="true" aria-label="Review and publish">
      <div className="vex-modal-card wide">
        <div className="vex-modal-head">
          <div>
            <h2>Review &amp; publish</h2>
            <p className="vex-muted">
              Draft revision {state.rev} of “{state.title}”. {state.publishedRev !== null ? `Live now: revision ${state.publishedRev}.` : "Nothing of this page is live yet."}
            </p>
          </div>
          <button type="button" className="vex-icon light" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="vex-tabs inline" role="tablist">
          <button type="button" className={tab === "checks" ? "on" : ""} onClick={() => setTab("checks")}>
            Checks {report ? `(${toFix} to fix, ${warnings.filter((i) => !i.preexisting).length + unconfirmed.length} to look at)` : ""}
          </button>
          <button type="button" className={tab === "changes" ? "on" : ""} onClick={() => setTab("changes")}>
            What changed ({changes.length})
          </button>
          <button type="button" className={tab === "compare" ? "on" : ""} onClick={() => setTab("compare")}>
            Live vs draft
          </button>
        </div>

        {tab === "checks" ? (
          <div className="vex-modal-body">
            {!report && !error ? <p className="vex-progress">{progress}</p> : null}
            {error ? <p className="vex-error">The checks could not run: {error}</p> : null}
            {report ? (
              <>
                <p className={toFix ? "vex-verdict bad" : unconfirmed.length ? "vex-verdict warn" : "vex-verdict good"}>
                  {toFix
                    ? [
                        samples.length ? `${samples.length} piece${samples.length === 1 ? "" : "s"} of template text ${samples.length === 1 ? "is" : "are"} still on the page.` : "",
                        blocking.length ? `${blocking.length} problem${blocking.length === 1 ? "" : "s"} would break the page for visitors.` : "",
                        `Publishing is blocked until ${toFix === 1 ? "it is" : "they are"} fixed.`,
                      ].filter(Boolean).join(" ")
                    : unconfirmed.length
                      ? `Checked at every width and nothing is broken, but ${unconfirmed.length} part${unconfirmed.length === 1 ? " still has" : "s still have"} the wording ${unconfirmed.length === 1 ? "its" : "their"} section started with. Change ${unconfirmed.length === 1 ? "it" : "them"}, or confirm below that you mean to keep ${unconfirmed.length === 1 ? "it" : "them"}.`
                      : `Checked at desktop (${report.widths.desktop}px), tablet (${report.widths.tablet}px) and phone (${report.widths.mobile}px): nothing blocks publishing.`}
                </p>
                <UnfinishedList
                  title="Template text to replace"
                  intro="These parts still show the template's sample words, which visitors would see as they are. They can't be published."
                  items={samples}
                  onLocate={onLocateUnfinished}
                />
                <UnfinishedList
                  title="Starting wording to confirm"
                  intro="These parts still have the generic wording their section came with. Change them, or keep them on purpose: your choice is saved in the page history."
                  items={starters}
                  onLocate={onLocateUnfinished}
                  keep={keep}
                  onKeep={(key, on) => setKeep((set) => {
                    const next = new Set(set)
                    if (on) next.add(key)
                    else next.delete(key)
                    return next
                  })}
                />
                <IssueList title="Must fix before publishing" issues={blocking} onLocate={onLocate} />
                <IssueList title="Worth a look (not blocking)" issues={warnings.filter((i) => !i.preexisting)} onLocate={onLocate} />
                {warnings.some((i) => i.preexisting) ? (
                  <details className="vex-preexisting">
                    <summary>Already on the coded page, not caused by edits ({warnings.filter((i) => i.preexisting).length}) — for the developers</summary>
                    <IssueList title="" issues={warnings.filter((i) => i.preexisting)} onLocate={onLocate} />
                  </details>
                ) : null}
                <p className="vex-muted">
                  {report.stats.texts} pieces of text, {report.stats.controls} buttons and links and {report.stats.boxes} boxes checked in {Math.round(report.durationMs / 100) / 10} s.
                </p>
              </>
            ) : null}
          </div>
        ) : null}

        {tab === "changes" ? (
          <div className="vex-modal-body">
            {changes.length ? (
              <table className="vex-diff">
                <thead>
                  <tr>
                    <th>Element</th>
                    <th>What</th>
                    <th>Live</th>
                    <th>Draft</th>
                  </tr>
                </thead>
                <tbody>
                  {changes.map((c, i) => (
                    <tr key={`${c.id}-${c.area}-${c.device ?? ""}-${i}`}>
                      <td>{labelFor(c.id)}</td>
                      <td>
                        {c.area}
                        {c.device ? ` · ${c.device === "desktop" ? "desktop" : "tablet & phone"}` : ""}
                      </td>
                      <td>{c.area === "Image" && c.before.startsWith("/") ? <img src={c.before} alt="" className="vex-diff-img" /> : <span className="vex-before">{c.before}</span>}</td>
                      <td>{c.area === "Image" && c.after.startsWith("/") ? <img src={c.after} alt="" className="vex-diff-img" /> : <span className="vex-after">{c.after}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="vex-muted">The draft is the same as the live version.</p>
            )}
          </div>
        ) : null}

        {tab === "compare" && state.path ? (
          <div className="vex-modal-body">
            <div className="vex-devices light" role="group" aria-label="Width">
              {(["desktop", "tablet", "mobile"] as const).map((d) => (
                <button key={d} type="button" className={compareView === d ? "on" : ""} onClick={() => setCompareView(d)}>
                  {d === "desktop" ? "Desktop" : d === "tablet" ? "Tablet" : "Phone"} ({SITE.checkWidths[d]}px)
                </button>
              ))}
            </div>
            <div className="vex-compare">
              {(["live", "draft"] as const).map((which) => (
                <figure key={which}>
                  <figcaption>{which === "live" ? (state.visitor.shows === "published" ? "Live now (published version)" : state.visitor.shows === "original" ? `Live now (${ORIGINAL_NAME[state.original ?? "page"]})` : "Live now: “page not found”") : "Your draft"}</figcaption>
                  <div className="vex-frame-wrap" style={{ width: width * compareScale, height: 640 }}>
                    <iframe
                      ref={which === "live" ? liveRef : draftRef}
                      key={`${which}-${compareView}`}
                      title={which === "live" ? "Live page" : "Draft"}
                      src={`${state.path}?ve=check&${pairing(state)[which]}&w=${width}`}
                      style={{ width, height: 640 / compareScale, transform: `scale(${compareScale})` }}
                    />
                  </div>
                </figure>
              ))}
            </div>
          </div>
        ) : null}

        <div className="vex-modal-foot">
          {!canPublish ? <span className="vex-muted">Your role can save drafts but not publish. A publisher can publish this draft.</span> : null}
          <button type="button" className="vex-btn" onClick={onClose}>
            Back to editing
          </button>
          <button type="button" className="vex-btn primary" disabled={!canPublish || !report || toFix > 0 || unconfirmed.length > 0 || publishing || !!error} onClick={() => void publish()}>
            {publishing ? "Publishing…" : samples.length && !blocking.length ? "Replace the template text to publish" : toFix ? "Fix the problems to publish" : unconfirmed.length ? "Confirm or change the wording to publish" : "Publish now"}
          </button>
        </div>
      </div>
    </div>
  )
}

function UnfinishedList({
  title,
  intro,
  items,
  onLocate,
  keep,
  onKeep,
}: {
  title: string
  intro: string
  items: Unfinished[]
  onLocate(u: Unfinished): void
  keep?: Set<string>
  onKeep?(key: string, on: boolean): void
}) {
  if (!items.length) return null
  return (
    <section className={`vex-issues vex-unfinished ${onKeep ? "starter" : "sample"}`}>
      <h3>
        {title} ({items.length})
      </h3>
      <p className="vex-muted">{intro}</p>
      <ul>
        {items.map((u) => (
          <li key={u.key} className={u.level === "sample" ? "block" : "warn"}>
            <div>
              <strong>{u.where}</strong>
            </div>
            <p>{u.message}</p>
            <p className="vex-muted">How to fix: {u.fix}</p>
            <span className="vex-buttons">
              <button type="button" className="vex-link" onClick={() => onLocate(u)}>
                Show me
              </button>
              {onKeep && keep ? (
                <label className="vex-check">
                  <input type="checkbox" checked={keep.has(u.key)} onChange={(e) => onKeep(u.key, e.target.checked)} />
                  Keep this wording: it's intended
                </label>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function IssueList({ title, issues, onLocate }: { title: string; issues: Issue[]; onLocate(issue: Issue): void }) {
  if (!issues.length) return null
  // One entry per element and kind of problem, listing every screen width it happens at.
  const groups = new Map<string, Issue[]>()
  for (const issue of issues) {
    const k = `${issue.kind}|${issue.id ?? issue.label}|${issue.message.replace(/[\d.]+:1/g, "")}`
    groups.set(k, [...(groups.get(k) ?? []), issue])
  }
  return (
    <section className="vex-issues">
      {title ? (
        <h3>
          {title} ({groups.size})
        </h3>
      ) : null}
      <ul>
        {[...groups.values()].map((group, i) => {
          const issue = group[0]
          return (
            <li key={i} className={issue.severity}>
              <div>
                <strong>{issue.label}</strong>
                {group.map((g) => (
                  <button key={g.device} type="button" className="vex-pill" onClick={() => onLocate(g)} title={`Show me at ${g.width}px`}>
                    {g.device === "mobile" ? "phone" : g.device} · {g.width}px
                  </button>
                ))}
              </div>
              <p>{issue.message}</p>
              <p className="vex-muted">How to fix: {issue.fix}</p>
              <button type="button" className="vex-link" onClick={() => onLocate(issue)}>
                Show me
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/* ---------- page settings: search & sharing, sections, state ---------- */

function PagePanel({
  state,
  doc,
  staff,
  change,
  structural,
  pickImage,
  onUnpublish,
  unfinished,
  onLocate,
  onDeleted,
  say,
}: {
  state: PageState
  doc: PageDoc
  staff: Staff
  change(next: PageDoc, label: string, mergeKey?: string): void
  structural(next: PageDoc, label: string, select?: string | null): Promise<void>
  pickImage(apply: (src: string, alt: string) => void): void
  onUnpublish(): void
  /** Template words in the draft as it is now (including unsaved changes). */
  unfinished: Unfinished[]
  onLocate(u: Unfinished): void
  onDeleted(): void
  say(text: string, tone?: "ok" | "error" | "info"): void
}) {
  const seo = doc.seo ?? {}
  const library = LIBRARY
  const [adding, setAdding] = useState(false)
  const built = state.kind === "composed"
  return (
    <div className="vex-page-panel">
      <section>
        <h2>{state.title}</h2>
        <p className="vex-muted">{state.path ? `Address: ${state.path}` : "Shared template"}</p>
        <p className={`vex-visitor ${state.visitor.shows}`}>
          <strong>What visitors see now</strong>
          {visitorSentence(state)}
          {state.path ? (
            <a href={state.path} target="_blank" rel="noreferrer">
              View as visitor ↗
            </a>
          ) : null}
        </p>
        {(state.publishedRev !== null || state.visitor.shows === "published") && staff.caps.includes("publish") ? (
          <button type="button" className="vex-btn danger small" onClick={onUnpublish}>
            Unpublish
          </button>
        ) : null}
        {(state.kind === "composed" || state.kind === "post") && state.publishedRev === null && staff.caps.includes("pages") ? (
          <button
            type="button"
            className="vex-btn danger small"
            onClick={async () => {
              const what =
                state.original === "article"
                  ? "Delete this editor copy of the article? Nothing changes for visitors: they keep seeing the original article from the site's code."
                  : "Delete this page? It is not on the website, so visitors notice nothing. An admin can bring it back from the database if needed."
              if (!window.confirm(what)) return
              try {
                await api("/edit/api/docs", { method: "DELETE", body: JSON.stringify({ key: state.key }) })
                say("Page deleted.", "ok")
                onDeleted()
              } catch (e) {
                say((e as Error).message, "error")
              }
            }}
          >
            Delete page
          </button>
        ) : null}
      </section>

      {unfinished.length ? (
        <section className="vex-unfinished-panel">
          <h3>Still to finish ({unfinished.length})</h3>
          <p className="vex-muted">Template words still on this page. Sample text can't be published; starting wording can be kept if you confirm it when publishing.</p>
          <ul>
            {unfinished.map((u) => (
              <li key={u.key} className={u.level}>
                <button type="button" onClick={() => onLocate(u)}>
                  <span>{u.where}</span>
                  <em>
                    {u.level === "sample" ? "replace" : "check"} “{u.text.length > 40 ? `${u.text.slice(0, 40)}…` : u.text}”
                  </em>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {built ? (
        <section>
          <h3>Sections</h3>
          <p className="vex-muted">Each section uses this site's own design. Add, remove and reorder them here; edit what's inside on the page.</p>
          <ol className="vex-sections">
            {(doc.sections ?? []).map((s, i, all) => (
              <li key={s.id}>
                <span>
                  {i + 1}. {library[s.type]?.label ?? s.type}
                </span>
                <span className="vex-buttons">
                  <button type="button" className="vex-icon light" disabled={i === 0} onClick={() => void structural(moveSection(doc, s.id, -1), "Moved a section up")} aria-label="Move up">
                    ↑
                  </button>
                  <button type="button" className="vex-icon light" disabled={i === all.length - 1} onClick={() => void structural(moveSection(doc, s.id, 1), "Moved a section down")} aria-label="Move down">
                    ↓
                  </button>
                  <button
                    type="button"
                    className="vex-icon light danger"
                    onClick={() => window.confirm("Remove this section and everything in it? You can undo.") && void structural(removeSection(doc, s.id), "Removed a section", null)}
                    aria-label="Remove"
                  >
                    ×
                  </button>
                </span>
              </li>
            ))}
          </ol>
          {adding ? (
            <ul className="vex-library">
              {Object.entries(library).map(([type, def]) => (
                <li key={type}>
                  <button
                    type="button"
                    onClick={() => {
                      setAdding(false)
                      void structural(addSection(doc, type, null).doc, `Added “${def.label}”`)
                    }}
                  >
                    <strong>{def.label}</strong>
                    <span>{def.description}</span>
                    <em>Design: {def.basedOn}</em>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <button type="button" className="vex-btn small" onClick={() => setAdding(true)}>
              + Add a section
            </button>
          )}
        </section>
      ) : null}

      <section>
        <h3>Search &amp; sharing</h3>
        <label className="vex-row">
          <span className="vex-row-label">
            Page title in search results <em>{(seo.title ?? "").length}/70</em>
          </span>
          <input className="vex-text" maxLength={70} value={seo.title ?? ""} placeholder="Uses the page's own title" onChange={(e) => change(setSeo(doc, { title: e.target.value }), "SEO title", "seo:title")} />
        </label>
        <label className="vex-row">
          <span className="vex-row-label">
            Description <em>{(seo.description ?? "").length}/170</em>
          </span>
          <textarea className="vex-textarea" rows={3} maxLength={170} value={seo.description ?? ""} placeholder="Uses the page's own description" onChange={(e) => change(setSeo(doc, { description: e.target.value }), "SEO description", "seo:description")} />
        </label>
        <div className="vex-row">
          <span className="vex-row-label">Image when shared</span>
          <span className="vex-buttons">
            {seo.image ? <img src={seo.image} alt="" className="vex-diff-img" /> : null}
            <button type="button" className="vex-btn small" onClick={() => pickImage((src) => change(setSeo(doc, { image: src }), "Sharing image"))}>
              {seo.image ? "Replace…" : "Choose…"}
            </button>
            {seo.image ? (
              <button type="button" className="vex-link" onClick={() => change(setSeo(doc, { image: null }), "Removed sharing image")}>
                Remove
              </button>
            ) : null}
          </span>
        </div>
        <label className="vex-check">
          <input type="checkbox" checked={Boolean(seo.noindex)} onChange={(e) => change(setSeo(doc, { noindex: e.target.checked }), e.target.checked ? "Hidden from search engines" : "Shown in search engines")} />
          Hide this page from search engines
        </label>
        <div className="vex-serp">
          <span className="vex-serp-title">{seo.title || state.title}</span>
          <span className="vex-serp-url">{state.path}</span>
          <span className="vex-serp-desc">{seo.description || "The page's own description."}</span>
        </div>
      </section>
    </div>
  )
}

/* ---------- new page ---------- */

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60)

function NewPageDialog({ onClose, onCreated }: { onClose(): void; onCreated(key: string): void }) {
  const [title, setTitle] = useState("")
  const [slug, setSlug] = useState("")
  const [touched, setTouched] = useState(false)
  const [starter, setStarter] = useState<"landing" | "blank" | "post">("landing")
  const [error, setError] = useState("")
  const isPost = starter === "post"
  const create = async (event: FormEvent) => {
    event.preventDefault()
    setError("")
    const types = starter === "landing" ? ["hero", "text", "cards", "faq", "cta"] : ["hero"]
    try {
      const body = isPost ? { kind: "post", title, slug } : { kind: "composed", title, slug, sections: types.map((type, i) => ({ id: `s${i + 1}`, type })) }
      const { key } = await api<{ key: string }>("/edit/api/docs", { method: "POST", body: JSON.stringify(body) })
      onCreated(key)
    } catch (e) {
      setError((e as Error).message)
    }
  }
  return (
    <div className="vex-modal" role="dialog" aria-modal="true" aria-label="New page">
      <form className="vex-modal-card" onSubmit={create}>
        <div className="vex-modal-head">
          <h2>New page</h2>
          <button type="button" className="vex-icon light" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="vex-modal-body">
          <label className="vex-row">
            <span className="vex-row-label">Title (for staff)</span>
            <input
              className="vex-text"
              required
              minLength={3}
              maxLength={90}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value)
                if (!touched) setSlug(slugify(e.target.value))
              }}
            />
          </label>
          <label className="vex-row">
            <span className="vex-row-label">Web address</span>
            <span className="vex-prefix">
              {isPost ? (SITE_RULES as { postPrefix?: string }).postPrefix ?? "/blog" : SITE_RULES.composedPrefix}/
              <input
                className="vex-text"
                required
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                value={slug}
                onChange={(e) => {
                  setTouched(true)
                  setSlug(e.target.value.toLowerCase())
                }}
              />
            </span>
          </label>
          <fieldset className="vex-row">
            <legend className="vex-row-label">Start with</legend>
            <label className="vex-check">
              <input type="radio" checked={starter === "landing"} onChange={() => setStarter("landing")} /> A landing page (hero, text, cards, questions, call to action)
            </label>
            <label className="vex-check">
              <input type="radio" checked={starter === "blank"} onChange={() => setStarter("blank")} /> Just a hero section
            </label>
            <label className="vex-check">
              <input type="radio" checked={isPost} onChange={() => setStarter("post")} /> A blog post (in the site's article design)
            </label>
          </fieldset>
          <p className="vex-muted">Nothing is on the website until it is reviewed and published. Until then visitors get “page not found” at this address.</p>
          {error ? <p className="vex-error">{error}</p> : null}
        </div>
        <div className="vex-modal-foot">
          <button type="button" className="vex-btn" onClick={onClose}>
            Cancel
          </button>
          <button className="vex-btn primary">Create page</button>
        </div>
      </form>
    </div>
  )
}

/* ---------- editor access (admins) ---------- */

function AccessPanel({ staff, say }: { staff: Staff; say(text: string, tone?: "ok" | "error" | "info"): void }) {
  const [people, setPeople] = useState<{ id: string; email: string; name: string; role: Staff["role"]; active: boolean; crm_user_id: string | null; has_password: boolean }[]>([])
  const [email, setEmail] = useState("")
  const [role, setRole] = useState<Staff["role"]>("editor")
  useEffect(() => {
    api<{ staff: typeof people }>("/edit/api/staff").then((r) => setPeople(r.staff), (e) => say((e as Error).message, "error"))
  }, [say])
  const update = async (body: Record<string, unknown>) => {
    try {
      setPeople((await api<{ staff: typeof people }>("/edit/api/staff", { method: "POST", body: JSON.stringify(body) })).staff)
      say("Access updated. It applies at the person's next action.", "ok")
    } catch (e) {
      say((e as Error).message, "error")
    }
  }
  return (
    <div className="vex-page-panel">
      <section>
        <h2>Editor access</h2>
        <p className="vex-muted">Staff sign in with their CRM account. Here you decide what each person can do in the website editor; CRM roles are not affected.</p>
        <ul className="vex-people">
          {people.map((p) => (
            <li key={p.id}>
              <span>
                <strong>{p.name || p.email}</strong>
                <span className="vex-muted">
                  {p.email} · {p.crm_user_id ? "CRM account linked" : p.has_password ? "local test account" : "not signed in yet"}
                </span>
              </span>
              <select className="vex-select" value={p.active ? p.role : "none"} disabled={p.id === staff.id} onChange={(e) => update({ email: p.email, name: p.name, role: e.target.value === "none" ? p.role : e.target.value, active: e.target.value !== "none" })}>
                <option value="editor">Editor (drafts)</option>
                <option value="publisher">Publisher</option>
                <option value="admin">Admin</option>
                <option value="none">No access</option>
              </select>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h3>Give someone access</h3>
        <label className="vex-row">
          <span className="vex-row-label">Their CRM email</span>
          <input className="vex-text" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <select className="vex-select" value={role} onChange={(e) => setRole(e.target.value as Staff["role"])}>
          <option value="editor">Editor (drafts)</option>
          <option value="publisher">Publisher</option>
          <option value="admin">Admin</option>
        </select>{" "}
        <button type="button" className="vex-btn small" disabled={!email} onClick={() => update({ email, name: "", role, active: true })}>
          Give access
        </button>
      </section>
    </div>
  )
}
