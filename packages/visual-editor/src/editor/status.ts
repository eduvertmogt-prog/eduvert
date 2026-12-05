/**
 * What visitors see at each address, in staff words: the page list's status labels, the status line, and what
 * unpublishing will do. Pure functions (no React), shared by the editor and its tests.
 */

export type Shows = "published" | "original" | "missing"
export type OriginalKind = "page" | "article" | "design" | null

export const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : ""

/** A short status for the list: what visitors see, and whether a draft is waiting. */
export function docStatus(d: { status: "untouched" | "draft" | "live" | "changed"; shows: Shows; original: OriginalKind; kind: string }): { label: string; tone: "live" | "draft" | "original" | "offline" } {
  if (d.shows === "published") return d.status === "changed" ? { label: "Published · newer draft", tone: "draft" } : { label: "Published", tone: "live" }
  if (d.shows === "original") {
    const what = d.original === "article" ? "Original article" : d.original === "design" ? "Coded design" : "Original page"
    return d.status === "untouched" ? { label: what, tone: "original" } : { label: `${what} · draft`, tone: "draft" }
  }
  return { label: "Not on the site · draft", tone: "offline" }
}

/** What the site shows at an address when nothing from the editor is published there. */
export const ORIGINAL_NAME = { page: "original page", article: "original article", design: "coded design" } as const

export interface VisitorFacts {
  kind: string
  path: string | null
  original: OriginalKind
  visitor: { shows: Shows }
  publishedAt: string | null
  publishedBy: string | null
  usedBy?: string[]
  /** The header and footer document: every page shows it. */
  sitewide?: boolean
}

/**
 * What visitors get at this address right now, in one sentence. It comes from the live store visitors are served
 * from (see pageState), so it is true whatever the draft says: the published version, the site's own coded page or
 * article (posts imported from an existing article fall back to it), or “page not found”.
 */
export function visitorSentence(state: VisitorFacts): string {
  const shows = state.visitor.shows
  if (state.kind === "template" && state.sitewide) {
    return shows === "published" ? `Every page shows the header and footer published ${when(state.publishedAt)}${state.publishedBy ? ` by ${state.publishedBy}` : ""}.` : "Every page shows the coded header and footer. Nothing from the editor is live."
  }
  if (state.kind === "template") {
    const pages = `${state.usedBy?.length ?? 0} page${state.usedBy?.length === 1 ? "" : "s"} that use it`
    return shows === "published" ? `The ${pages} show the design published ${when(state.publishedAt)}${state.publishedBy ? ` by ${state.publishedBy}` : ""}.` : `The ${pages} show the coded design. Nothing from the editor is live.`
  }
  if (shows === "published") return `Visitors see the version published ${when(state.publishedAt)}${state.publishedBy ? ` by ${state.publishedBy}` : ""}.`
  if (shows === "original")
    return state.original === "article"
      ? "Visitors see the original article from the site's code. Nothing from the editor is live here."
      : "Visitors see the original coded page. Nothing from the editor is live here."
  return `Not on the website: visitors get “page not found” at ${state.path ?? "this address"}.`
}

/** What unpublishing will do for visitors, for the confirmation. */
/**
 * Live copies are read from Cloudflare KV, whose copies in each location refresh within about a minute: a publish or
 * an unpublish is not instant for every visitor, and staff are told so.
 */
export const REACH_NOTE = "It can take about a minute to reach every visitor."

export function unpublishConsequence(state: VisitorFacts): string {
  if (state.kind === "template" && state.sitewide) return "Every page goes back to the coded header and footer."
  if (state.kind === "template") return `All ${state.usedBy?.length ?? 0} pages that use this design go back to the coded design.`
  if (state.original === "article") return `Visitors will see the original article from the site's code again at ${state.path}.`
  if (state.original === "page") return `Visitors will see the original coded page again at ${state.path}.`
  return `The page leaves the website: visitors will get “page not found” at ${state.path}.`
}
