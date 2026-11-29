/*
 * Where a lead page was opened from. The list a user came from travels in the link (?from=home|leads|followups plus
 * that list's own filters), so the lead page can name its Back destination and offer the next lead in the same list.
 * Pure helpers: no I/O, safe in client and server code.
 *
 * The Leads list has its own "from" and "to" filters (received dates). Inside a lead link they travel as rfrom and rto
 * so they cannot be confused with the source marker.
 */
export type SourceKind = "home" | "leads" | "followups";
export type Scope = "all" | "mine";

export type DetailSource = {
  kind: SourceKind;
  scope: Scope;
  /** Leads only: the list's filters as normaliseLeadFilters expects them (q, view, status, ..., from, to, sort, page). */
  filters: Record<string, string>;
};

const LIST_KEYS = ["q", "view", "status", "stage", "quality", "assigned", "sort", "page"] as const;

export const SOURCE_NAME: Record<SourceKind, string> = { home: "Today", leads: "Leads", followups: "Follow-ups" };

/** The query string a list adds to each lead link. */
export function buildFromQuery(kind: SourceKind, options: { scope?: Scope; filters?: Partial<Record<string, string>> } = {}): string {
  const params = new URLSearchParams({ from: kind });
  if (kind !== "leads") {
    if (options.scope === "mine") params.set("scope", "mine");
    return params.toString();
  }
  const filters = options.filters ?? {};
  for (const key of LIST_KEYS) {
    const value = filters[key];
    if (!value || (key === "view" && value === "all") || (key === "sort" && value === "newest") || (key === "page" && value === "1")) continue;
    params.set(key, value);
  }
  if (filters.from) params.set("rfrom", filters.from);
  if (filters.to) params.set("rto", filters.to);
  return params.toString();
}

export function parseSource(params: { get(name: string): string | null }): DetailSource | null {
  const kind = params.get("from");
  if (kind !== "home" && kind !== "leads" && kind !== "followups") return null;
  const scope: Scope = params.get("scope") === "mine" ? "mine" : "all";
  const filters: Record<string, string> = {};
  if (kind === "leads") {
    for (const key of LIST_KEYS) {
      const value = params.get(key);
      if (value) filters[key] = value;
    }
    const from = params.get("rfrom");
    const to = params.get("rto");
    if (from) filters.from = from;
    if (to) filters.to = to;
  }
  return { kind, scope, filters };
}

/** Back label and destination for a source. A lead opened directly goes back to Leads. */
export function sourceBack(source: DetailSource | null): { label: string; href: string } {
  if (!source) return { label: "Leads", href: "/admin/leads" };
  if (source.kind === "home") return { label: "Today", href: source.scope === "mine" ? "/admin?scope=mine" : "/admin" };
  if (source.kind === "followups") return { label: "Follow-ups", href: source.scope === "mine" ? "/admin/follow-ups?scope=mine" : "/admin/follow-ups" };
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(source.filters)) {
    if (value && !(key === "view" && value === "all") && !(key === "sort" && value === "newest") && !(key === "page" && value === "1")) params.set(key, value);
  }
  const query = params.toString();
  return { label: "Leads", href: query ? `/admin/leads?${query}` : "/admin/leads" };
}

/** The same source query, to put on the next lead's link. */
export function sourceQuery(source: DetailSource): string {
  return buildFromQuery(source.kind, { scope: source.scope, filters: source.filters });
}
