import Link from "next/link";
import { ArrowDown, ArrowUp, CalendarClock, CalendarDays, CircleDashed, ClockAlert, Inbox, Phone, UserRound, UserRoundCheck, type LucideIcon } from "lucide-react";
import { ContactIcons } from "@/components/admin/channel-link";
import { contactPhrase, leadDetail, leadTitle, needsFirstCall, rowClaimable, rowState } from "@/components/admin/lead-row";
import { ClaimButton } from "@/components/admin/claim-button";
import { Dot, DuplicateTag, IncompleteTag, OwnerAvatar, StageTag, toneText } from "@/components/admin/ui";
import type { LeadListRow } from "@/lib/crm/data";
import { programmeLine } from "@/lib/crm/labels";
import { dueShort, relativeAge } from "@/lib/crm/present";
import { formatIst } from "@/lib/crm/time";

/**
 * Desktop leads table (1024px and up): flat, a sticky tinted header with column icons, faint verticals, 44px rows, grey hover.
 * Columns that need width (Services, Follow-up) appear from 1280px. Sortable headers are links, so sorting is a
 * normal navigation that keeps the filters in the URL.
 */
export function LeadTable({ rows, now, fromQuery, sort, sortHref, canClaim = false, showTeam = false }: { rows: LeadListRow[]; now: Date; fromQuery: string; sort: string; sortHref: (sort: string) => string; /** The viewer holds leads.claim: unassigned rows get Claim beside Unassigned. */ canClaim?: boolean; /** The viewer works in more than one team. */ showTeam?: boolean }) {
  const receivedNext = sort === "newest" ? "oldest" : "newest";
  return (
    <div>
      <table className="crm-table w-full table-fixed border-collapse text-left text-[13px] leading-[18px]">
        <caption className="sr-only">Leads</caption>
        <colgroup>
          <col />
          <col className="hidden w-28 xl:table-column min-[90rem]:w-40" />
          <col className="w-[8.5rem] min-[90rem]:w-[8.75rem]" />
          <col className="w-32 min-[90rem]:w-[8.25rem]" />
          <col className="hidden w-28 xl:table-column min-[90rem]:w-[8.5rem]" />
          <col className={canClaim ? "w-[13rem] min-[90rem]:w-[14rem]" : "w-[8.25rem] min-[90rem]:w-[8.75rem]"} />
          <col className="w-24 min-[90rem]:w-28" />
          <col className="w-[5.5rem] xl:w-24" />
        </colgroup>
        <thead>
          <tr>
            <Th icon={UserRound}>Lead</Th>
            <Th icon={Inbox} className="hidden xl:table-cell">
              Intake
            </Th>
            <Th icon={CircleDashed}>Stage</Th>
            <Th icon={Phone}>Contact</Th>
            <Th icon={CalendarClock} className="hidden xl:table-cell" sorted={sort === "followup"} href={sortHref("followup")}>
              Follow-up
            </Th>
            <Th icon={UserRoundCheck}>Owner</Th>
            <Th icon={CalendarDays} align="right" sorted={sort === "newest" || sort === "oldest"} direction={sort === "oldest" ? "up" : "down"} href={sortHref(receivedNext)}>
              Received
            </Th>
            <th scope="col">
              <span className="sr-only">Call and WhatsApp</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((lead) => {
            const state = rowState(lead, now);
            const age = relativeAge(lead.created_at, now);
            const phrase = contactPhrase(lead, now);
            const follow = lead.next_follow_up_at && lead.status !== "won" && lead.status !== "lost" ? dueShort(lead.next_follow_up_at, now) : null;
            return (
              <tr key={lead.id} className="relative h-11">
                <td>
                  <Link href={`/admin/leads/${lead.id}?${fromQuery}`} className="flex min-w-0 items-center gap-2 after:absolute after:inset-0 after:z-[1]">
                    <span className="flex w-4 shrink-0">{needsFirstCall(lead) ? <Dot /> : null}</span>
                    <span className="min-w-0">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="truncate text-[14px] leading-5 font-semibold">{leadTitle(lead)}</span>
                        {lead.incomplete ? <IncompleteTag /> : null}
                        {lead.likely_duplicate ? <DuplicateTag /> : null}
                      </span>
                      <span className="block truncate text-[12px] leading-4 text-ink-2">{leadDetail(lead, showTeam)}</span>
                    </span>
                  </Link>
                </td>
                <td className="hidden text-ink-2 xl:table-cell" title={programmeLine(lead.program_label, lead.intake)}>
                  {lead.intake ?? "—"}
                </td>
                <td>
                  <StageTag status={lead.status} label={lead.stage_label} />
                </td>
                <td>
                  {/* Below 1280 there is no Follow-up column, so an overdue or due-today follow-up shows here. */}
                  <span className={`xl:hidden ${toneText[state.tone]}`}>{state.text}</span>
                  <span className={`hidden xl:inline ${toneText[phrase.tone]}`}>{phrase.text}</span>
                </td>
                <td className="hidden xl:table-cell">
                  {follow ? (
                    <span className={`inline-flex max-w-full items-center gap-1 ${follow.tone === "neutral" ? "text-ink-2" : toneText[follow.tone]}`}>
                      {follow.tone === "danger" ? <ClockAlert aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> : follow.tone === "warn" ? <CalendarClock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={2} /> : null}
                      <span className="min-w-0 truncate">{follow.text}</span>
                    </span>
                  ) : (
                    <span className="text-ink-3">—</span>
                  )}
                </td>
                <td>
                  <span className="flex max-w-full items-center justify-between gap-2">
                    <span className={`inline-flex min-w-0 items-center gap-2 ${lead.assignee_name ? "text-ink-2" : "text-ink-3"}`}>
                      <OwnerAvatar name={lead.assignee_name} size={20} />
                      <span className="truncate">{lead.assignee_name ?? (lead.access === "pool" ? "Unclaimed" : "Unassigned")}</span>
                    </span>
                    {rowClaimable(lead, canClaim) ? <ClaimButton leadId={lead.id} name={leadTitle(lead)} /> : null}
                  </span>
                </td>
                <td className="text-right text-ink-2 tabular-nums">
                  <time dateTime={lead.created_at} title={`Received ${formatIst(lead.created_at)}`}>
                    {age}
                  </time>
                </td>
                <td className="acts">
                  <div className="flex justify-end">
                    {lead.whatsapp_number ? <ContactIcons leadId={lead.id} whatsapp={lead.whatsapp_number} name={leadTitle(lead)} iconClass="h-4 w-4" /> : null}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Th({ children, icon: Icon, className = "", align = "left", sorted = false, direction = "down", href }: { children: React.ReactNode; icon: LucideIcon; className?: string; align?: "left" | "right"; sorted?: boolean; direction?: "up" | "down"; href?: string }) {
  const Arrow = direction === "up" ? ArrowUp : ArrowDown;
  const inner = (
    <>
      <Icon aria-hidden="true" className="mr-1.5 hidden h-3.5 w-3.5 align-[-3px] text-ink-3 min-[90rem]:inline" strokeWidth={1.75} />
      {children}
      {sorted ? <Arrow aria-hidden="true" className="ml-1 inline h-3 w-3 align-[-2px] text-ink" /> : null}
    </>
  );
  return (
    <th scope="col" aria-sort={sorted ? (direction === "up" ? "ascending" : "descending") : undefined} className={`${align === "right" ? "text-right" : ""} ${sorted ? "text-ink" : ""} ${className}`}>
      {href ? (
        <Link href={href} className={`rounded-sm hover:text-ink ${sorted ? "text-ink" : ""}`}>
          {inner}
        </Link>
      ) : (
        inner
      )}
    </th>
  );
}
