import { statusLabel } from "@/lib/crm/labels";

/*
 * Pipeline stage = shape and text, never colour. Only Won is green; Lost is dimmed.
 *   New        hollow ring
 *   Contacting ring, one third filled
 *   Interested ring, two thirds filled
 *   Proposal   ring with a filled centre
 *   Won        filled circle with a check
 *   Lost       ring with a slash
 */
const CIRCUMFERENCE = 2 * Math.PI * 3;

export function StageGlyph({ status, className = "", size = 14 }: { status: string; className?: string; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 16 16", fill: "none", "aria-hidden": true as const, className: `shrink-0 ${className}` };
  if (status === "won") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="7" fill="currentColor" />
        <path d="M4.8 8.2 7 10.4l4.2-4.6" stroke="white" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  const ring = <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />;
  if (status === "contacting" || status === "interested") {
    const share = status === "contacting" ? 1 / 3 : 2 / 3;
    return (
      <svg {...common}>
        {ring}
        <circle cx="8" cy="8" r="3" stroke="currentColor" strokeWidth="6" strokeDasharray={`${CIRCUMFERENCE * share} ${CIRCUMFERENCE}`} transform="rotate(-90 8 8)" />
      </svg>
    );
  }
  if (status === "proposal_sent") {
    return (
      <svg {...common}>
        {ring}
        <circle cx="8" cy="8" r="2.75" fill="currentColor" />
      </svg>
    );
  }
  if (status === "lost") {
    return (
      <svg {...common}>
        {ring}
        <path d="M3.8 12.2 12.2 3.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }
  return <svg {...common}>{ring}</svg>;
}

/** Glyph and stage name, as one phrase. */
export function Stage({ status, className = "" }: { status: string; className?: string }) {
  const tone = status === "won" ? "text-ok" : status === "lost" ? "text-ink-3" : "text-ink-2";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${tone} ${className}`}>
      <StageGlyph status={status} />
      {statusLabel(status)}
    </span>
  );
}

/** Stage hue pair for selected states and tags: text colour and tint. */
export function stageHue(status: string): { color: string; tint: string } {
  const key = status === "proposal_sent" ? "proposal" : ["new", "contacting", "interested", "won", "lost"].includes(status) ? status : "new";
  return { color: `var(--st-${key})`, tint: `var(--st-${key}-bg)` };
}

/** Quality hue pair. Unrated has no hue. */
export function qualityHue(quality: string): { color: string; tint: string } {
  if (quality === "hot" || quality === "warm" || quality === "cold") return { color: `var(--q-${quality})`, tint: `var(--q-${quality}-bg)` };
  return { color: "var(--text-2)", tint: "var(--bg-subtle)" };
}
