"use client";

import { createContext, use, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import { ChoiceGroup } from "@/components/admin/choice";
import { InputField, SelectField } from "@/components/admin/field";
import { Button } from "@/components/admin/button";
import { Sheet, PrimaryButton } from "@/components/admin/sheet";
import { QUALITY_OPTIONS, STATUS_OPTIONS } from "@/lib/crm/labels";

/** Quick views, in the order the work happens. "Not yet called" and "No answer" match the Today groups of the same name. */
const VIEWS = [
  { value: "all", label: "All" },
  { value: "mine", label: "Mine" },
  { value: "new", label: "Not yet called" },
  { value: "no_answer", label: "No answer" },
  { value: "no_next_step", label: "No next step" },
  { value: "due", label: "Follow-up due" },
  { value: "incomplete", label: "Incomplete" },
  { value: "unassigned", label: "Unassigned" },
] as const;

/* Quick views are underline tabs (still buttons with aria-pressed in a group): a 44px hit, a 2px ink underline when pressed. */
const QV_STRIP =
  "relative -mx-4 mt-3 min-w-0 border-b border-line lg:col-span-full lg:mx-0 lg:mt-0 lg:border-b-0 lg:after:absolute lg:after:right-[-100vw] lg:after:bottom-0 lg:after:-left-6 lg:after:h-px lg:after:bg-line lg:after:content-[''] xl:after:-left-8";

function qvTab(active: boolean): string {
  return `relative inline-flex h-11 min-w-11 shrink-0 focus-visible:outline-offset-[-2px] items-center justify-center px-3 text-[14px] leading-5 whitespace-nowrap ${
    active ? "font-semibold text-ink after:absolute after:inset-x-3 after:bottom-0 after:z-[1] after:h-0.5 after:bg-ink after:content-['']" : "font-medium text-ink-2 hover:text-ink"
  }`;
}

const SORTS = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
  { value: "followup", label: "Follow-up due soonest" },
  { value: "updated", label: "Recently updated" },
];

const SHEET_KEYS = ["status", "team", "quality", "assigned", "from", "to", "sort"] as const;
type SheetKey = (typeof SHEET_KEYS)[number];

type Team = { id: string; name: string }[];

/** EduVert teams the viewer works across (empty for someone in one team: no Team filter). */
type CrmTeams = { id: string; name: string }[];

type ToolbarState = { pending: boolean; navigate: (next: URLSearchParams) => void; team: Team; setTeam: (team: Team) => void; crmTeams: CrmTeams; setCrmTeams: (teams: CrmTeams) => void };

const ToolbarContext = createContext<ToolbarState | null>(null);

/** Shares the pending state of filter navigation with the results, so stale rows dim instead of vanishing. */
export function LeadsFilterProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [team, setTeam] = useState<Team>([]);
  const [crmTeams, setCrmTeams] = useState<CrmTeams>([]);
  const navigate = (next: URLSearchParams) => {
    next.delete("page");
    const query = next.toString();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false }));
  };
  return <ToolbarContext value={{ pending, navigate, team, setTeam, crmTeams, setCrmTeams }}>{children}</ToolbarContext>;
}

function useToolbar(): ToolbarState {
  const value = use(ToolbarContext);
  if (!value) throw new Error("LeadsFilterProvider missing");
  return value;
}

/** Rendered by the streamed results so the filter sheet can offer the team list without a second query. */
export function ProvideTeam({ team, crmTeams = [] }: { team: Team; crmTeams?: CrmTeams }) {
  const { setTeam, setCrmTeams } = useToolbar();
  const key = `${team.map((member) => member.id).join()}|${crmTeams.map((item) => item.id).join()}`;
  useEffect(() => {
    setTeam(team);
    setCrmTeams(crmTeams);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return null;
}

export function ResultsFrame({ children }: { children: ReactNode }) {
  const { pending } = useToolbar();
  return (
    <div aria-busy={pending || undefined} className={`transition-opacity duration-150 ${pending ? "opacity-55" : ""}`}>
      {children}
    </div>
  );
}

const dayFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });

function labelOf(options: readonly { value: string; label: string }[], value: string): string {
  return options.find((option) => option.value === value)?.label ?? value;
}

function dateLabel(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return dayFormat.format(new Date(year, month - 1, day));
}

/** What each active sheet filter says, as a removable token. Sort is shown in the count line, not as a chip. */
function activeFilters(params: URLSearchParams, team: Team): { key: SheetKey; text: string }[] {
  const chips: { key: SheetKey; text: string }[] = [];
  const status = params.get("status");
  if (status) chips.push({ key: "status", text: `Status: ${labelOf(STATUS_OPTIONS, status)}` });
  const crmTeam = params.get("team");
  if (crmTeam) chips.push({ key: "team", text: `Team: ${crmTeam === "sa" ? "Study Abroad" : crmTeam === "dm" ? "Digital Marketing" : crmTeam}` });
  const quality = params.get("quality");
  if (quality) chips.push({ key: "quality", text: `Quality: ${labelOf(QUALITY_OPTIONS, quality)}` });
  const assigned = params.get("assigned");
  if (assigned) chips.push({ key: "assigned", text: `Owner: ${team.find((member) => member.id === assigned)?.name ?? "Selected teammate"}` });
  const from = params.get("from");
  if (from) chips.push({ key: "from", text: `From ${dateLabel(from)}` });
  const to = params.get("to");
  if (to) chips.push({ key: "to", text: `To ${dateLabel(to)}` });
  const sort = params.get("sort");
  if (sort && sort !== "newest") chips.push({ key: "sort", text: `Sorted: ${labelOf(SORTS, sort)}` });
  return chips;
}

export function LeadsToolbar() {
  const params = useSearchParams();
  const { pending, navigate, team, crmTeams } = useToolbar();
  const urlTerm = params.get("q") ?? "";
  const [term, setTerm] = useState(urlTerm);
  const [seen, setSeen] = useState(urlTerm);
  const [sentTerm, setSentTerm] = useState<string | null>(null);
  // The URL can change without typing (Clear search, Back). Follow it, but not when it is only our own search arriving.
  if (seen !== urlTerm) {
    setSeen(urlTerm);
    if (urlTerm !== sentTerm) setTerm(urlTerm);
  }
  const [sheetOpen, setSheetOpen] = useState(false);
  const timer = useRef<number>(0);
  const view = params.get("view") || "all";
  const chips = activeFilters(params, team);
  const extraCount = chips.length;

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function search(value: string, delay: number) {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const next = new URLSearchParams(params.toString());
      const clean = value.trim();
      if (clean) next.set("q", clean);
      else next.delete("q");
      if ((next.get("q") ?? "") !== (params.get("q") ?? "")) {
        setSentTerm(clean);
        navigate(next);
      }
    }, delay);
  }

  function setView(value: string) {
    const next = new URLSearchParams(params.toString());
    if (value === "all") next.delete("view");
    else next.set("view", value);
    navigate(next);
  }

  function remove(key: SheetKey) {
    const next = new URLSearchParams(params.toString());
    next.delete(key);
    navigate(next);
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] pt-1 lg:contents">
      <div className="flex gap-2 lg:col-start-2 lg:row-start-1">
        <form
          role="search"
          data-tour="search"
          className="relative min-w-0 flex-1 lg:w-[17.5rem] lg:flex-none"
          onSubmit={(event) => {
            event.preventDefault();
            search(term, 0);
            (document.activeElement as HTMLElement | null)?.blur();
          }}
        >
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-3" strokeWidth={1.75} />
          <input
            type="search"
            enterKeyHint="search"
            value={term}
            onChange={(event) => {
              setTerm(event.currentTarget.value);
              search(event.currentTarget.value, 300);
            }}
            placeholder="Name or phone"
            aria-label="Search leads"
            name="q"
            autoComplete="off"
            spellCheck={false}
            className="crm-input h-11 w-full rounded-md border border-control bg-card pr-10 pl-[38px] text-[16px] text-ink outline-none hover:border-ink-3 placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
          />
          {pending ? (
            <span aria-hidden="true" className="absolute top-1/2 right-3 h-4 w-4 -translate-y-1/2 animate-spin rounded-full border-2 border-line-strong border-t-ink" />
          ) : term ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setTerm("");
                search("", 0);
              }}
              className="absolute top-1/2 right-0 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center text-ink-3 hover:text-ink"
            >
              <X aria-hidden="true" className="h-4 w-4" />
            </button>
          ) : null}
        </form>
        <button
          type="button"
          onClick={() => setSheetOpen(true)}
          data-open={sheetOpen || undefined}
          className={`crm-filters-anchor inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-md border px-3 text-[15px] leading-5 font-medium lg:text-[14px] ${
            extraCount ? "border-brand-line bg-brand-tint text-brand-ink" : "border-line-strong bg-card text-ink hover:bg-rail data-[open]:border-control data-[open]:bg-pressed"
          }`}
          aria-label={extraCount ? `Filters, ${extraCount} active` : "Filters"}
        >
          <SlidersHorizontal aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
          <span className={`hidden min-[380px]:inline ${extraCount ? "max-[429px]:hidden" : ""}`}>Filters</span>
          {extraCount ? <span className="inline-grid h-[18px] min-w-[18px] place-items-center rounded-sm bg-brand px-[5px] text-[11px] leading-none font-semibold text-white tabular-nums">{extraCount}</span> : null}
        </button>
      </div>
      <div className={QV_STRIP}>
        <div className="crm-scroll-x crm-fade-x flex overflow-x-auto px-1 lg:flex-wrap lg:overflow-visible lg:px-0" role="group" aria-label="Quick views">
          {VIEWS.map((item) => {
            const active = view === item.value;
            return (
              <button key={item.value} type="button" aria-pressed={active} onClick={() => setView(item.value)} className={qvTab(active)} data-tour={`view-${item.value}`}>
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
      {chips.length > 0 ? (
        <ul className="flex flex-wrap gap-x-2 pt-1 lg:col-span-full" aria-label="Active filters">
          {chips.map((chip) => (
            <li key={chip.key} className="flex min-h-11 items-center">
              <button
                type="button"
                onClick={() => remove(chip.key)}
                aria-label={`Remove filter: ${chip.text}`}
                className="relative inline-flex h-8 items-center gap-1.5 rounded-md border border-brand-line bg-brand-tint pr-2 pl-2.5 text-[12px] leading-4 font-medium whitespace-nowrap text-brand-ink after:absolute after:-inset-y-1.5 after:inset-x-0 after:content-['']"
              >
                {chip.text}
                <X aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <FilterSheet open={sheetOpen} onClose={() => setSheetOpen(false)} params={params} team={team} crmTeams={crmTeams} onApply={navigate} />
    </div>
  );
}

function FilterSheet({ open, onClose, params, team, crmTeams, onApply }: { open: boolean; onClose: () => void; params: URLSearchParams; team: Team; crmTeams: CrmTeams; onApply: (next: URLSearchParams) => void }) {
  const formRef = useRef<HTMLFormElement>(null);
  const formKey = SHEET_KEYS.map((key) => params.get(key) ?? "").join("|") + String(open);
  return (
    <Sheet
      title="Filters"
      variant="anchored"
      open={open}
      onClose={onClose}
      footer={
        <div className="grid grid-cols-[auto_1fr] gap-2 lg:flex lg:justify-end">
          <Button variant="quiet"
            onClick={() => {
              const next = new URLSearchParams(params.toString());
              for (const key of SHEET_KEYS) next.delete(key);
              onApply(next);
              onClose();
            }}
          >
            Reset
          </Button>
          <PrimaryButton form="lead-filter-form">Show results</PrimaryButton>
        </div>
      }
    >
      <form
        key={formKey}
        id="lead-filter-form"
        ref={formRef}
        className="grid grid-cols-2 gap-x-3 gap-y-4 lg:pt-1"
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const next = new URLSearchParams(params.toString());
          for (const key of SHEET_KEYS) {
            const value = String(data.get(key) ?? "");
            if (value && !(key === "sort" && value === "newest")) next.set(key, value);
            else next.delete(key);
          }
          onApply(next);
          onClose();
        }}
      >
        <SelectField name="status" label="Sales status" defaultValue={params.get("status") ?? ""} options={[{ value: "", label: "Any" }, ...STATUS_OPTIONS]} />
        {crmTeams.length > 1 ? (
          <SelectField name="team" label="Team" defaultValue={params.get("team") ?? ""} options={[{ value: "", label: "Any" }, ...crmTeams.map((item) => ({ value: item.id, label: item.name }))]} />
        ) : null}
        <SelectField name="quality" label="Lead quality" defaultValue={params.get("quality") ?? ""} options={[{ value: "", label: "Any" }, ...QUALITY_OPTIONS]} />
        {team.length > 0 ? (
          <SelectField className="col-span-2" name="assigned" label="Owner" defaultValue={params.get("assigned") ?? ""} options={[{ value: "", label: "Anyone" }, ...team.map((member) => ({ value: member.id, label: member.name }))]} />
        ) : null}
        <InputField className="max-[399px]:col-span-2" name="from" type="date" label="Received from" defaultValue={params.get("from") ?? ""} />
        <InputField className="max-[399px]:col-span-2" name="to" type="date" label="Received to" defaultValue={params.get("to") ?? ""} />
        <SelectField className="col-span-2" name="sort" label="Sort" defaultValue={params.get("sort") ?? "newest"} options={SORTS} />
      </form>
    </Sheet>
  );
}

/** Same geometry as the live toolbar (44px search row, 32px token row) so nothing jumps when it hydrates. */
export function LeadsToolbarFallback() {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] pt-1 lg:contents" aria-hidden="true">
      <div className="flex gap-2 lg:col-start-2 lg:row-start-1">
        <div className="h-11 flex-1 rounded-md border border-control bg-card lg:w-[17.5rem] lg:flex-none" />
        <div className="h-11 w-11 rounded-md border border-line-strong bg-card min-[380px]:w-[6.25rem]" />
      </div>
      <div className={QV_STRIP}>
        <div className="crm-scroll-x crm-fade-x flex overflow-hidden px-1 lg:flex-wrap lg:px-0">
          {VIEWS.map((item) => (
            <span key={item.value} className={qvTab(item.value === "all")}>
              {item.label}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * The current sort as a quiet button. Tapping it opens the choice (phones and tablets); from 1024px the table headers sort,
 * so there it is plain text.
 */
export function SortButton({ label }: { label: string }) {
  const params = useSearchParams();
  const { navigate } = useToolbar();
  const [open, setOpen] = useState(false);
  const current = params.get("sort") || "newest";
  const [choice, setChoice] = useState(current);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setChoice(current);
          setOpen(true);
        }}
        className="-my-2 -ml-1 inline-flex min-h-11 items-center gap-0.5 rounded-md px-1 text-[13px] leading-[18px] font-medium text-ink-2 hover:text-ink lg:hidden"
      >
        {label}
        <ChevronDown aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
      </button>
      <span className="hidden lg:inline">{label}</span>
      {/* Choosing a radio with the arrow keys only changes the draft; Apply (or Enter) sorts and closes. */}
      <Sheet
        title="Sort"
        open={open}
        onClose={() => setOpen(false)}
        footer={
          <PrimaryButton form="sort-form">Apply</PrimaryButton>
        }
      >
        <form
          id="sort-form"
          onSubmit={(event) => {
            event.preventDefault();
            const next = new URLSearchParams(params.toString());
            if (choice === "newest") next.delete("sort");
            else next.set("sort", choice);
            if (choice !== current) navigate(next);
            setOpen(false);
          }}
        >
          <ChoiceGroup legend="Sort by" name="sort" columns={2} options={SORTS} value={choice} onChange={setChoice} />
        </form>
      </Sheet>
    </>
  );
}
