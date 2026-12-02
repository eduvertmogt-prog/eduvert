import Link from "next/link";
import { ContactIcons } from "@/components/admin/channel-link";
import { ClaimButton } from "@/components/admin/claim-button";
import { Dot, DuplicateTag, IncompleteTag, OwnerAvatar, StageTag, toneText } from "@/components/admin/ui";
import type { LeadListRow } from "@/lib/crm/data";
import { TEAM_SHORT, programmeLine } from "@/lib/crm/labels";
import { dueShort, relativeAge, responseDeadline, type Tone } from "@/lib/crm/present";
import { formatIst } from "@/lib/crm/time";

/**
 * The name a row shows. An unclaimed enquiry seen at pool level has no name before it is claimed, only its enquiry ID.
 */
export function leadTitle(lead: Pick<LeadListRow, "full_name" | "reference">): string {
  return lead.full_name ?? `Enquiry ${lead.reference}`;
}

/**
 * Whether this viewer can claim this row now: they hold leads.claim, the lead has no owner, it is open, and they see it at
 * full or summary level (pool rows keep their own Claim on the enquiry page). The server decides again when claiming.
 */
export function rowClaimable(lead: Pick<LeadListRow, "access" | "assigned_to" | "status">, canClaim: boolean): boolean {
  return canClaim && lead.assigned_to === null && (lead.access === "full" || lead.access === "summary") && lead.status !== "won" && lead.status !== "lost";
}

/** New and never contacted: the one state the brand dot marks. */
export function needsFirstCall(lead: Pick<LeadListRow, "status" | "last_contacted_at">): boolean {
  return lead.status === "new" && !lead.last_contacted_at;
}

/**
 * One phrase per state, the same wherever a case appears:
 *   Closed | Spoke 10h | Tried 3h | Not called · 3h | Call within 4h | 24h passed, not called
 * Ages are short ("3h", "2d") and never carry "ago" or a date. A case not called yet is measured against the 24-hour
 * promise (decision Q26): amber while in time, red with the hours left once the deadline is near, red once it is missed.
 */
export function contactPhrase(lead: LeadListRow, now: Date): { text: string; tone: Tone } {
  const deadline = responseDeadline(lead.created_at, now);
  const waiting = (prefix: string) =>
    deadline.state === "missed"
      ? { text: `${prefix} · 24h passed`, tone: "danger" as Tone }
      : deadline.state === "soon"
        ? { text: `${prefix} · call within ${deadline.hoursLeft}h`, tone: "danger" as Tone }
        : { text: `${prefix} · ${relativeAge(lead.created_at, now)}`, tone: "warn" as Tone };
  if (lead.access === "pool") return waiting("Unclaimed");
  if (lead.status === "won" || lead.status === "lost") return { text: "Closed", tone: "neutral" };
  if (lead.reached_at) return { text: `Spoke ${relativeAge(lead.reached_at, now)}`, tone: "ok" };
  if (lead.last_contacted_at) return { text: `Tried ${relativeAge(lead.last_contacted_at, now)}`, tone: "neutral" };
  return waiting("Not called");
}

/**
 * What line 3 of a row says. Where a list explains why the lead is there, it passes `context`. Otherwise a follow-up that
 * is overdue (danger) or due today (warn) outranks the contact phrase, because that is what needs doing next.
 * A closed lead never carries a second colour.
 */
export function rowState(lead: LeadListRow, now: Date, context?: { text: string; tone: Tone }): { text: string; tone: Tone } {
  const closed = lead.status === "won" || lead.status === "lost";
  if (context) return { text: context.text, tone: closed ? "neutral" : context.tone };
  if (!closed && lead.next_follow_up_at) {
    const due = dueShort(lead.next_follow_up_at, now);
    if (due.tone === "danger" || due.tone === "warn") return due;
  }
  return contactPhrase(lead, now);
}

/** EduVert: the programme (course or destination) and intake the case is about; the source on an unclaimed enquiry. */
export function leadDetail(lead: LeadListRow, showTeam = false): string {
  const team = showTeam ? TEAM_SHORT[lead.team_id] ?? "" : "";
  const programme = programmeLine(lead.program_label, lead.intake) || "General enquiry";
  if (lead.access === "pool") return [team, programme, lead.utm_source ? `via ${lead.utm_source}` : ""].filter(Boolean).join(" · ");
  return [team, programme].filter(Boolean).join(" · ");
}

/**
 * One lead, one row (phone and tablet). The whole row opens the lead; Call and WhatsApp are two borderless 44px
 * targets on the right edge where the thumb rests.
 *   dot slot | name ........ age
 *            | team · programme · intake
 *            | stage glyph + stage · contact phrase ........ owner
 * `fromQuery` (for example "from=home") travels in the link so the lead page can later offer the next lead in this list.
 */
export function LeadRow({
  lead,
  now,
  context,
  fromQuery,
  basePath = "/admin/leads",
  canClaim = false,
  wide = false,
  tour,
  showTeam = false,
}: {
  lead: LeadListRow;
  now: Date;
  context?: { text: string; tone: Tone };
  fromQuery?: string;
  basePath?: string;
  /** The viewer holds leads.claim: unassigned rows they can see get a Claim button beside "Unassigned". */
  canClaim?: boolean;
  /** Today from 1024px: identity and status on the left; owner, Claim, Call and WhatsApp grouped on the right. */
  wide?: boolean;
  /** data-tour anchor for the guided tour (Today's first row). */
  tour?: string;
  /** The viewer works in more than one team: prefix the team. */
  showTeam?: boolean;
}) {
  const claimable = rowClaimable(lead, canClaim);
  const state = rowState(lead, now, context);
  const age = relativeAge(lead.created_at, now);
  const href = `${basePath}/${lead.id}${fromQuery ? `?${fromQuery}` : ""}`;
  return (
    <li data-tour={tour} className={`relative flex items-stretch after:absolute after:right-0 after:bottom-0 after:left-8 after:h-px after:bg-line last:after:hidden ${wide ? "lg:items-center lg:after:left-4 lg:hover:bg-rail" : ""}`}>
      <Link href={href} className={`flex min-h-[76px] min-w-0 flex-1 items-start py-[9px] pl-4 active:bg-rail ${wide ? "lg:min-h-[64px] lg:items-center lg:py-2.5 lg:pr-4" : "lg:hover:bg-rail"}`}>
        <span className="flex w-4 shrink-0 self-start pt-1.5">{needsFirstCall(lead) ? <Dot /> : null}</span>
        <span className="grid min-w-0 flex-1 gap-0.5 pr-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="t-row truncate">{leadTitle(lead)}</span>
            <time dateTime={lead.created_at} title={`Received ${formatIst(lead.created_at)}`} className="ml-auto shrink-0 text-[12px] leading-4 font-normal text-ink-3 tabular-nums">
              {age}
            </time>
          </span>
          <span className="t-secondary truncate text-ink-2">{leadDetail(lead, showTeam)}</span>
          <span className="mt-1 flex min-h-[22px] min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] leading-4">
            <StageTag status={lead.status} label={lead.stage_label} />
            {lead.incomplete ? <IncompleteTag /> : null}
            {lead.likely_duplicate ? <DuplicateTag /> : null}
            <span className={`shrink-0 font-medium whitespace-nowrap ${toneText[state.tone]}`}>{state.text}</span>
            {/* A claimable row shows "Unassigned" above its Claim button instead, so the two stay together. */}
            {claimable ? null : (
              <span className={`contents ${wide ? "lg:hidden" : ""}`}>
                <RowOwner name={lead.assignee_name} unclaimed={lead.access === "pool"} />
              </span>
            )}
          </span>
        </span>
      </Link>
      {wide ? (
        // Desktop: the owner (or Unassigned with Claim) sits with this lead's contact actions, in one aligned column.
        <div className="hidden w-[17rem] shrink-0 items-center justify-end gap-3 pr-1 lg:flex xl:w-[19rem]">
          <WideOwner name={lead.assignee_name} unclaimed={lead.access === "pool"} />
          {claimable ? <ClaimButton leadId={lead.id} name={leadTitle(lead)} dataTour="claim" /> : null}
        </div>
      ) : null}
      {claimable ? (
        // Phone and tablet: "Unassigned" sits directly above Claim, beside this lead's Call and WhatsApp.
        <div className={`flex shrink-0 flex-col items-center justify-center gap-1 pl-1 ${wide ? "lg:hidden" : ""}`}>
          <span className="text-[12px] leading-4 whitespace-nowrap text-ink-3">Unassigned</span>
          <ClaimButton leadId={lead.id} name={leadTitle(lead)} dataTour="claim" />
        </div>
      ) : null}
      {lead.whatsapp_number ? (
        <ContactIcons leadId={lead.id} whatsapp={lead.whatsapp_number} name={leadTitle(lead)} />
      ) : wide ? (
        <span aria-hidden="true" className="hidden w-[5.5rem] shrink-0 lg:block" />
      ) : null}
    </li>
  );
}

/** Desktop owner cell: avatar and full name, or Unassigned (its Claim button sits beside it). */
function WideOwner({ name, unclaimed }: { name: string | null; unclaimed: boolean }) {
  if (unclaimed) return <span className="min-w-0 truncate text-[13px] leading-[18px] font-medium text-ink-3">Claim to see details</span>;
  if (name === null) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-[18px] text-ink-3">
        <OwnerAvatar name={null} size={20} />
        Unassigned
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-[18px] text-ink-2">
      <OwnerAvatar name={name} size={20} />
      <span className="sr-only">Owner: </span>
      <span className="min-w-0 truncate" title={name}>
        {name}
      </span>
    </span>
  );
}

/**
 * Owner on a row. Unassigned is always the word itself (no glyph below 640, glyph plus word from 640): it never truncates, and
 * line 3 wraps so it can drop to its own line instead. A named owner is avatar plus first name (full name from 640) and wraps
 * to its own right-aligned line the same way; it is never reduced to initials. Screen readers get "Owner: full name".
 */
function RowOwner({ name, unclaimed = false }: { name: string | null; unclaimed?: boolean }) {
  if (unclaimed) return <span className="ml-auto flex-none pl-0.5 font-medium whitespace-nowrap text-ink-3">Claim to see details</span>;
  if (name === null) {
    return (
      <span className="ml-auto flex flex-none items-center gap-1 pl-0.5 font-normal whitespace-nowrap text-ink-3">
        <span className="hidden sm:inline-flex">
          <OwnerAvatar name={null} size={20} />
        </span>
        Unassigned
      </span>
    );
  }
  const first = name.trim().split(/\s+/)[0] ?? name;
  return (
    <span className="ml-auto flex max-w-full min-w-0 items-center gap-1 pl-0.5 font-normal whitespace-nowrap text-ink-3">
      <OwnerAvatar name={name} size={20} />
      <span className="sr-only">Owner: {name}</span>
      <span aria-hidden="true" className="min-w-0 truncate sm:hidden">
        {first}
      </span>
      <span aria-hidden="true" className="hidden min-w-0 truncate sm:inline">
        {name}
      </span>
    </span>
  );
}
