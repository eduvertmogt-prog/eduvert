import Link from "next/link";
import type { ReactNode } from "react";
import { Flame, Snowflake, Sun, CircleDashed, UserRound, type LucideIcon } from "lucide-react";
import { Button } from "@/components/admin/button";
import { Stage, StageGlyph } from "@/components/admin/stage";
import { statusLabel } from "@/lib/crm/labels";
import type { Tone } from "@/lib/crm/present";

/*
 * CRM design system primitives. Direction: reference-led (flat, hairlines, Inter, one brand blue).
 *
 * Mobile first (390px). No cards: content runs flat inside the 640 or desktop frame, groups are separated by section
 * headers and 1px hairlines. Type roles (t-* utilities in globals.css). Radius: 4 tags, 6 controls, 8 notices and toasts,
 * 12 sheet top and desktop dialog, full for avatars and the dot only. Colour is for meaning: urgency text (danger, warn),
 * reached/won (ok), stage hues on tags. The dot (--dot) means "never contacted", nothing else. No gradients, blur or
 * shadows on content.
 */

export const toneText: Record<Tone, string> = {
  neutral: "text-ink-2",
  accent: "text-ink",
  ok: "text-ok",
  warn: "text-warn",
  danger: "text-danger",
};

/** The brand dot: this lead has never been contacted and needs you. */
export function Dot({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full bg-dot ${className}`} />;
}

/** "RM" from "Rohit Menon": the first letters of the first two words. Decoration only. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts[0]?.[0] ?? "").toUpperCase() + (parts[1]?.[0] ?? "").toUpperCase();
}

/**
 * Owner avatar. `name === null` is the unassigned glyph; it is always `aria-hidden` and never stands alone: the word
 * "Unassigned" is rendered beside it wherever it appears.
 */
export function OwnerAvatar({ name, size = 20, self = false, className = "" }: { name: string | null; size?: 18 | 20 | 24 | 28; self?: boolean; className?: string }) {
  const box = { width: size, height: size };
  if (name === null) {
    return (
      <span aria-hidden="true" style={box} className={`inline-grid shrink-0 place-items-center rounded-full bg-rail text-ink-3 ${className}`}>
        <UserRound strokeWidth={1.75} style={{ width: size >= 24 ? 14 : 12, height: size >= 24 ? 14 : 12 }} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" style={box} className={`inline-grid shrink-0 place-items-center rounded-full text-[11px] leading-none font-semibold ${self ? "bg-brand-tint text-brand-ink" : "bg-pressed text-ink-2"} ${className}`}>
      {initials(name)}
    </span>
  );
}

/** The lead's own avatar: 40 on phones, 48 from 1024. Never owner-coloured. */
export function LeadAvatar({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="inline-grid h-10 w-10 shrink-0 place-items-center rounded-full bg-pressed text-[15px] leading-none font-semibold text-ink-2 lg:h-12 lg:w-12">
      {initials(name)}
    </span>
  );
}

const STAGE_TAG: Record<string, string> = {
  new: "bg-st-new-bg text-st-new",
  contacting: "bg-st-contacting-bg text-st-contacting",
  interested: "bg-st-interested-bg text-st-interested",
  proposal_sent: "bg-st-proposal-bg text-st-proposal",
  won: "bg-st-won-bg text-st-won",
  lost: "bg-st-lost-bg text-st-lost",
};

/** Stage as a tinted tag: glyph plus word in the stage hue. Never a button, never a selected state. */
/** The phase's glyph and colour; EduVert passes the team's stage name as `label` (the phase name otherwise). */
export function StageTag({ status, label, className = "" }: { status: string; label?: string | null; className?: string }) {
  return (
    <span className={`inline-flex h-[22px] shrink-0 items-center gap-1 rounded-sm px-1.5 text-[12px] leading-4 font-medium whitespace-nowrap lg:h-5 ${STAGE_TAG[status] ?? STAGE_TAG.new} ${className}`}>
      <StageGlyph status={status} size={12} />
      {label || statusLabel(status)}
    </span>
  );
}

/** EduVert: a case whose contact details clash with another contact's. A person decides; nothing was merged. */
export function ReviewTag({ className = "" }: { className?: string }) {
  return <span className={`inline-flex h-[22px] shrink-0 items-center rounded-sm bg-warn-soft px-1.5 text-[12px] leading-4 font-medium whitespace-nowrap text-warn lg:h-5 ${className}`}>Needs review</span>;
}

/** EduVert: which team a case belongs to. Shown only to people who work across teams. */
export function TeamTag({ team, className = "" }: { team: string; className?: string }) {
  const name = team === "sa" ? "Study Abroad" : team === "dm" ? "Digital Marketing" : team;
  return <span className={`inline-flex h-[22px] shrink-0 items-center rounded-sm border border-line-strong px-1.5 text-[12px] leading-4 font-medium whitespace-nowrap text-ink-2 lg:h-5 ${className}`}>{name}</span>;
}

/** Same shape as a stage tag, neutral ("Form incomplete"). */
export function NeutralTag({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`inline-flex h-[22px] shrink-0 items-center rounded-sm bg-pressed px-1.5 text-[12px] leading-4 font-medium whitespace-nowrap text-ink-2 lg:h-5 ${className}`}>{children}</span>;
}

const QUALITY_ICON: Record<string, LucideIcon> = { hot: Flame, warm: Sun, cold: Snowflake, unrated: CircleDashed };

/** Quality as icon plus word: Hot in 600, Unrated grey. */
export function QualityMark({ quality, className = "" }: { quality: string; className?: string }) {
  const Icon = QUALITY_ICON[quality] ?? CircleDashed;
  const tone = quality === "hot" ? "text-q-hot font-semibold" : quality === "warm" ? "text-q-warm font-medium" : quality === "cold" ? "text-q-cold font-medium" : "text-ink-3 font-medium";
  const label = quality === "unrated" ? "Unrated" : quality.charAt(0).toUpperCase() + quality.slice(1);
  return (
    <span className={`inline-flex items-center gap-1 text-[13px] leading-[18px] ${tone} ${className}`}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={2} />
      {label}
    </span>
  );
}

/** Small flat label (no tint). Kept for facts such as "Qualified". */
export function Chip({ tone = "neutral", children, className = "" }: { tone?: Tone; children: ReactNode; className?: string }) {
  const color = tone === "ok" ? "text-ok" : tone === "danger" ? "text-danger" : tone === "warn" ? "text-warn" : "text-ink-2";
  return <span className={`inline-flex h-5 shrink-0 items-center rounded-sm border border-line-strong px-1.5 text-[12px] leading-none font-medium ${color} ${className}`}>{children}</span>;
}

export function StatusChip({ status }: { status: string }) {
  return <Stage status={status} className="text-[12px] leading-4 font-medium" />;
}

/**
 * Page title row. Sticky with a solid white ground and a hairline on phones; static from 1024px, where the hairline runs
 * out to the viewport edge. `icon` shows from 1024px only.
 */
export function PageHeader({ title, meta, actions, children, sticky = true, icon: Icon, toolbar = false }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; children?: ReactNode; sticky?: boolean; icon?: LucideIcon; /** Leads: from 1024px the toolbar (children, rendered with display:contents) shares the title row. */ toolbar?: boolean }) {
  return (
    <header
      className={`${sticky ? "crm-sticky-top sticky top-0 z-20 border-b border-line bg-card" : ""} px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 lg:relative lg:border-b-0 lg:px-0 lg:py-2.5 lg:after:absolute lg:after:right-[-100vw] lg:after:bottom-0 lg:after:-left-6 lg:after:h-px lg:after:bg-line lg:after:content-[''] xl:after:-left-8 ${toolbar ? "lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-x-3 lg:pb-0 lg:after:hidden" : ""}`}
    >
      <div className={`flex min-h-11 items-center justify-between gap-3 ${toolbar ? "lg:col-start-1 lg:row-start-1" : ""}`}>
        <div className="flex min-w-0 items-center gap-2">
          {Icon ? <Icon aria-hidden="true" className="hidden h-[18px] w-[18px] shrink-0 text-ink-2 lg:block" strokeWidth={1.75} /> : null}
          <div className="min-w-0">
            <h1 className="t-title truncate">{title}</h1>
            {meta ? <div className="t-meta truncate text-ink-3">{meta}</div> : null}
          </div>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}

/**
 * The one content frame. Phones: edge to edge. 640 to 1023: a centred 640px column with side rules on the sidebar-grey
 * shell. From 1024: left-aligned beside the sidebar with a 24px (32px from 1280) gutter.
 *   wide     full width with the gutter (Today, Follow-ups: identity on the left, owner and actions grouped on the right edge)
 *   table    full width (Leads)
 *   reading  720 (Insights, More)
 */
const FRAME = { wide: "lg:max-w-none", table: "lg:max-w-none", reading: "lg:max-w-[49rem]" } as const;

export function Page({ children, width = "wide" }: { children: ReactNode; width?: keyof typeof FRAME }) {
  return (
    <main id="crm-main" tabIndex={-1} className={`mx-auto min-h-dvh w-full bg-card outline-none sm:max-w-[40rem] sm:border-x sm:border-line lg:mx-0 lg:border-x-0 lg:px-6 xl:px-8 ${FRAME[width]}`}>
      {children}
    </main>
  );
}

/** Group heading: a 40px row, 13/600 in `--text` (or its tone), count in grey. */
export function SectionLabel({ children, count, action, tone = "neutral", id }: { children: ReactNode; count?: number; action?: ReactNode; tone?: Tone; id?: string }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3 px-4 pt-4 lg:px-0 lg:pt-6">
      <h2 id={id} className={`t-section ${tone === "neutral" ? "text-ink" : toneText[tone]}`}>
        {children}
        {count != null ? <span className="ml-1.5 font-medium text-ink-3 tabular-nums">{count}</span> : null}
      </h2>
      {action}
    </div>
  );
}

/** Flat list with a hairline under it. `inset` is for rows that draw their own inset hairline. */
export function List({ children, className = "", inset = false }: { children: ReactNode; className?: string; inset?: boolean }) {
  return <ul className={`${inset ? "" : "divide-y divide-line"} border-b border-line ${className}`}>{children}</ul>;
}

export function Surface({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`border-b border-line ${className}`}>{children}</section>;
}

/**
 * A statement, a hint and one next action. `children` is the hint, so older call sites that pass only text still work.
 * Left-aligned in the list position. No illustration.
 */
export function EmptyState({ title, children, action }: { title?: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="px-4 pt-6 pb-4 lg:px-0">
      {title ? <p className="text-[15px] leading-5 font-semibold text-ink">{title}</p> : null}
      {children ? <p className={`t-secondary text-ink-3 ${title ? "mt-1" : ""}`}>{children}</p> : null}
      {action ? <div className="mt-3 flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

export function ErrorState({ children, retryHref }: { children: ReactNode; retryHref?: string }) {
  return (
    <div role="alert" className="mx-4 my-3 flex items-center justify-between gap-3 rounded-lg border border-danger-line bg-danger-soft px-4 py-3 text-[14px] leading-5 text-danger lg:mx-0">
      <span>{children}</span>
      {retryHref ? (
        <Button href={retryHref} variant="secondary" size="m" className="shrink-0">
          Retry
        </Button>
      ) : null}
    </div>
  );
}

/** All / Mine and similar. A grey track with a white selected segment; never an ink fill. */
export function Segmented({ items, label, tour }: { items: { href: string; label: string; active: boolean }[]; label: string; /** Guided-tour anchor. */ tour?: string }) {
  return (
    <nav aria-label={label} data-tour={tour} className="inline-flex h-12 items-center rounded-lg bg-pressed p-0.5 text-[14px] leading-5">
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          replace
          scroll={false}
          aria-current={item.active ? "page" : undefined}
          className={`inline-flex h-11 items-center rounded-md border px-4 focus-visible:outline-offset-[-2px] ${item.active ? "border-line-strong bg-card font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.06)]" : "border-transparent font-medium text-ink-2 hover:text-ink"}`}
        >
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/* Loading placeholders: the same geometry as the rows they stand in for, so nothing jumps.
   One shimmer sits on the container (.crm-skeleton); the bars themselves are still. */

export const LEAD_ROW_HEIGHT = "min-h-[76px]";

export function SkeletonRows({ count = 6 }: { count?: number }) {
  return (
    <ul aria-hidden="true" className="crm-skeleton divide-y divide-line border-b border-line bg-card">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className={`flex ${LEAD_ROW_HEIGHT} items-center pr-1 pl-4`}>
          <span className="w-4 shrink-0" />
          <div className="grid min-w-0 flex-1 gap-1.5">
            <div className="h-3.5 w-2/5 rounded-sm bg-pressed" />
            <div className="h-3 w-3/5 rounded-sm bg-pressed" />
            <div className="h-3 w-1/3 rounded-sm bg-pressed" />
          </div>
          <div className="flex h-11 w-11 items-center justify-center">
            <div className="h-5 w-5 rounded-sm bg-pressed" />
          </div>
          <div className="flex h-11 w-11 items-center justify-center">
            <div className="h-5 w-5 rounded-sm bg-pressed" />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Plain 52px rows (More, Insights lists). */
export function SkeletonLines({ count = 4, first }: { count?: number; /** Height in px of the first row, when it is taller than the rest (the Insights head figure). */ first?: number }) {
  return (
    <ul aria-hidden="true" className="crm-skeleton divide-y divide-line border-b border-line bg-card">
      {Array.from({ length: count }, (_, index) => (
        <li key={index} className="flex h-[52px] items-center justify-between gap-6 px-4 lg:px-0" style={index === 0 && first ? { height: first } : undefined}>
          <div className="h-3.5 w-1/3 rounded-sm bg-pressed" />
          <div className="h-3.5 w-12 rounded-sm bg-pressed" />
        </li>
      ))}
    </ul>
  );
}

export function LoadingLine({ label }: { label: string }) {
  return (
    <p className="sr-only" role="status" aria-live="polite">
      {label}
    </p>
  );
}
