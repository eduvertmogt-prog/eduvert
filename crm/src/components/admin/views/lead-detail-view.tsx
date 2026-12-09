import type { ReactNode } from "react";
import {
  ArrowRightLeft,
  CalendarDays,
  GraduationCap,
  TriangleAlert,
  Users,
  BadgeCheck,
  BadgeX,
  CalendarCheck,
  CalendarClock,
  CalendarX,
  CircleAlert,
  ClockAlert,
  FileCheck,
  IndianRupee,
  Inbox,
  Megaphone,
  Phone,
  PhoneForwarded,
  PhoneMissed,
  PhoneOutgoing,
  StickyNote,
  UserRound,
  UserRoundCheck,
  type LucideIcon,
} from "lucide-react";
import { CompleteDetails, IntakeEditor } from "@/components/admin/case-details";
import { LeadBarFlag } from "@/components/admin/lead-bar-flag";
import { LeadWorkspace, type WorkspaceFollowUp, type WorkspaceLead } from "@/components/admin/lead-workspace";
import { FeesBlock } from "@/components/admin/case-operations";
import type { CaseOperations } from "@/lib/db/operations";
import { StageGlyph } from "@/components/admin/stage";
import { Dot, DuplicateTag, IncompleteTag, LeadAvatar, OwnerAvatar, StageTag, TeamTag, toneText } from "@/components/admin/ui";
import { WhatsAppIcon } from "@/components/admin/whatsapp-icon";
import type { CrmProfile } from "@/lib/crm/auth";
import { describeActivity } from "@/lib/crm/activity-text";
import type { CaseInfo, LeadActivity, getLead } from "@/lib/crm/data";
import {
  conflictReasonLabel,
  formatPhone,
  intentLabel,
  programmeLine,
  relationshipLabel,
} from "@/lib/crm/labels";
import Link from "next/link";
import { ago, dueByToday, dueLabel, dueSentence, istShortDate, istTime } from "@/lib/crm/present";
import { UNDO_NOTE, can, isFounder } from "@/lib/crm/rules";
import { reasonLabel } from "@/lib/crm/access";
import { LimitedLeadActions } from "@/components/admin/limited-lead-actions";
import { leadTitle } from "@/components/admin/lead-row";
import { SOURCE_NAME, sourceQuery, type DetailSource } from "@/lib/crm/source";
import { formatIst } from "@/lib/crm/time";

export type LeadDetail = Awaited<ReturnType<typeof getLead>>;

const CONTACT_TYPES = new Set(["no_answer", "spoke_to_prospect", "call_back_requested", "contact_other"]);

export function LeadDetailView({
  detail,
  profile,
  now,
  source,
  ops,
}: {
  detail: LeadDetail & { lead: NonNullable<LeadDetail["lead"]> };
  profile: Pick<CrmProfile, "id" | "role" | "permissions">;
  now: Date;
  source: DetailSource | null;
  ops?: CaseOperations;
}) {
  // Pool and summary access get their own, deliberately smaller pages: no contact actions, notes or history.
  if (detail.access === "pool" || detail.access === "summary") return <LimitedLeadView detail={detail} profile={profile} now={now} source={source} />;
  const lead = detail.lead;
  const names = new Map(detail.names.map((member) => [member.id, member.name]));
  const info = detail.caseInfo;
  const stageNames = new Map(info.stages.map((stage) => [stage.key, stage.label]));
  const stageLabel = stageNames.get(lead.stage_key) ?? null;
  const programme = programmeLine(lead.program_label, lead.intake);
  const closed = lead.status === "won" || lead.status === "lost";
  // Decided by the database for this viewer (the owner, or team.edit).
  const canEdit = detail.canEdit;
  const ownerIsFounder = detail.team.some((member) => member.id === lead.assigned_to && member.role === "founder");
  const canAssign = can(profile, "team.assign") && (isFounder(profile) || !ownerIsFounder);
  const nextHref = detail.queue?.nextId && source ? `/admin/leads/${detail.queue.nextId}?${sourceQuery(source)}` : null;

  const workspaceLead: WorkspaceLead = {
    id: lead.id,
    version: detail.version ?? lead.updated_at,
    canEdit,
    canChooseAssignee: can(profile, "team.edit"),
    canAssign,
    actorIsFounder: isFounder(profile),
    canRequest: lead.assigned_to === profile.id && !canAssign,
    canClaimHere: can(profile, "leads.claim") && lead.assigned_to === null && !closed,
    pendingRequest: detail.pendingRequest,
    status: lead.status,
    stageKey: lead.stage_key,
    stages: info.stages.filter((stage) => stage.active && stage.phase !== "won" && stage.phase !== "lost"),
    stageLabel,
    closeLabels: {
      won: info.stages.find((stage) => stage.active && stage.phase === "won")?.label ?? "Enrolled",
      lost: info.stages.find((stage) => stage.active && stage.phase === "lost")?.label ?? "Closed",
    },
    closeReasons: info.closeReasons,
    assignedTo: lead.assigned_to,
    ownerName: lead.assignee_name,
    whatsapp: lead.whatsapp_number ?? "",
    phoneDisplay: formatPhone(lead.whatsapp_number ?? ""),
    email: info.contacts.find((item) => item.primary)?.email ?? info.contacts[0]?.email ?? null,
    qualifiedNow: lead.qualified_at !== null,
    qualificationLabel: lead.qualified_at
      ? formatIst(lead.qualified_at)
      : lead.first_qualified_at
        ? `Cleared · first qualified ${formatIst(lead.first_qualified_at)}`
        : "Not qualified",
    qualificationNote: lead.qualification_note,
    closedLabel: closed && lead.closed_at ? `Closed ${formatIst(lead.closed_at, false)}` : null,
    lostReason: lead.status === "lost" ? lead.lost_reason : null,
  };

  const pending = detail.followUps.filter((item) => item.status === "pending");
  const followUps: WorkspaceFollowUp[] = pending.map((item) => {
    const due = dueLabel(item.due_at, now);
    return { id: item.id, version: item.version, ...dueTile(item.due_at), dueNow: dueByToday(item.due_at, now), dueSentence: dueSentence(item.due_at, now), dueText: due.text, dueTone: due.tone, note: item.note, owner: item.assigned_to ? names.get(item.assigned_to) ?? "Teammate" : "Unclaimed queue" };
  });

  const lastContact = detail.activities.find((item) => CONTACT_TYPES.has(item.activity_type)) ?? null;
  const who = (id: string | null) => (id ? names.get(id) ?? "A teammate" : "");
  // "When" comes from the lead itself (the same field the lists use); the activity log only supplies the wording.
  const touchAt = lead.last_contacted_at;
  const sameTouch = touchAt && lastContact && Math.abs(new Date(lastContact.created_at).getTime() - new Date(touchAt).getTime()) < 60_000 ? lastContact : null;
  const touchWording = sameTouch ? describeActivity({ ...sameTouch, actor_user_id: null }, names, undefined, stageNames).text : lead.reached_at ? "Spoke to them" : "Tried to reach them";
  const touchActor = sameTouch?.actor_user_id ? who(sameTouch.actor_user_id) : "";
  const lastNote = detail.activities.find((item) => item.note?.trim() && (item.activity_type === "note_added" || CONTACT_TYPES.has(item.activity_type))) ?? null;
  const nextFollow = pending[0] ? dueLabel(pending[0].due_at, now) : null;

  const header = (
    <header>
      {detail.queue?.position && source ? (
        <p className="mb-1 text-[12px] leading-4 font-medium text-ink-3 tabular-nums lg:absolute lg:top-0 lg:right-8 lg:mb-0 lg:flex lg:h-14 lg:items-center">
          {detail.queue.position} of {detail.queue.total} · {SOURCE_NAME[source.kind]}
        </p>
      ) : null}
      <div className="flex items-start gap-3 lg:items-center lg:gap-4">
        <LeadAvatar name={lead.full_name ?? ""} />
        <div className="min-w-0 flex-1">
          <h1 className="t-display break-words">{lead.full_name ?? "Name not given"}</h1>
          <p className="mt-0.5 text-[14px] leading-5 break-words text-ink-2">{programme || "General enquiry"}</p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
        {info.team ? <TeamTag team={info.team.id} /> : null}
        <StageTag status={lead.status} label={stageLabel} />
        {lead.incomplete ? <IncompleteTag /> : null}
        {lead.likely_duplicate ? <DuplicateTag /> : null}
        <span className={`inline-flex items-center gap-1.5 text-[13px] leading-[18px] ${lead.assignee_name ? "text-ink-2" : "text-ink-3"}`}>
          <OwnerAvatar name={lead.assignee_name} size={18} self={lead.assigned_to === profile.id} />
          {lead.assignee_name ?? "Unassigned"}
        </span>
        {lead.qualified_at ? (
          <span className="inline-flex items-center gap-1 text-[13px] leading-[18px] text-ok">
            <BadgeCheck aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
            Qualified
          </span>
        ) : null}
      </div>
    </header>
  );

  const lastTouch = (
    <ViewBlock title="Last touch">
      <div className="grid gap-3 lg:text-[14px] lg:leading-5">
        {closed ? (
          <p className="flex items-center gap-2 text-[15px] leading-[22px] lg:text-[14px] lg:leading-5">
            <span className="min-w-0">
              <span className="font-medium text-ink">{`Marked ${stageLabel ?? (lead.status === "won" ? "Enrolled" : "Closed")}`}</span>
              <span className="text-ink-2">
                {lead.closed_at ? ` · ${ago(lead.closed_at, now)}` : ""}
                {lead.status === "lost" && lead.lost_reason ? ` · ${lead.lost_reason}` : ""}
              </span>
            </span>
          </p>
        ) : null}
        {touchAt ? (
          closed ? (
            <p className="text-[13px] leading-[18px] text-ink-2">
              {`Last call: ${touchWording.toLowerCase()}`} · {ago(touchAt, now)}
              {touchActor ? ` · ${touchActor}` : ""}
            </p>
          ) : (
            <p className="flex items-start gap-2 text-[15px] leading-[22px] lg:text-[14px] lg:leading-5">
              <span aria-hidden="true" className={`mt-px inline-grid h-6 w-6 shrink-0 place-items-center rounded-md ${touchTile(sameTouch?.activity_type ?? (lead.reached_at ? "spoke_to_prospect" : "no_answer")).tile}`}>
                {touchTile(sameTouch?.activity_type ?? (lead.reached_at ? "spoke_to_prospect" : "no_answer")).icon}
              </span>
              <span className="min-w-0">
                <span className="font-medium text-ink">{touchWording}</span>
                <span className="text-ink-2">
                  {" "}
                  · {ago(touchAt, now)}
                  {touchActor ? ` · ${touchActor}` : ""}
                </span>
              </span>
            </p>
          )
        ) : !closed ? (
          <p className="flex items-center gap-2 text-[15px] leading-[22px] lg:text-[14px] lg:leading-5">
            <span className="grid h-6 w-6 shrink-0 place-items-center">
              <Dot />
            </span>
            <span className="font-medium text-ink">Not called yet</span>
            <span className="text-ink-2">· received {ago(lead.created_at, now)}</span>
          </p>
        ) : null}
        {lastNote ? (
          <blockquote className="max-w-[70ch] border-l-2 border-line-strong pl-3 text-[15px] leading-[22px] break-words whitespace-pre-line text-ink lg:text-[14px] lg:leading-5">
            <span className="line-clamp-4">{lastNote.note}</span>
            <footer className="mt-0.5 text-[12px] leading-4 font-medium text-ink-3">
              {who(lastNote.actor_user_id) || "System"}, {ago(lastNote.created_at, now)}
            </footer>
          </blockquote>
        ) : null}
        <p className="text-[15px] leading-[22px] text-ink-2 lg:text-[14px] lg:leading-5">
          {nextFollow ? (
            <>
              <span>Next follow-up </span>
              <span className={`inline-flex items-center gap-1 font-semibold ${nextFollow.tone === "neutral" ? "text-ink" : toneText[nextFollow.tone]}`}>
                {nextFollow.tone === "danger" ? <ClockAlert aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} /> : nextFollow.tone === "warn" ? <CalendarClock aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} /> : null}
                {nextFollow.text}
              </span>
              {pending[0] ? <span> · {pending[0].assigned_to ? names.get(pending[0].assigned_to) ?? "Teammate" : "Unclaimed queue"}</span> : null}
            </>
          ) : closed ? (
            <span className="text-ink-3">Closed cases have no follow-up.</span>
          ) : (
            <span className="text-ink-3">No follow-up scheduled.</span>
          )}
        </p>
        <p className="text-[12px] leading-4 font-medium text-ink-3 tabular-nums">
          Received {istShortDate(lead.created_at)}, {istTime(lead.created_at)} ({ago(lead.created_at, now)})
        </p>
      </div>
    </ViewBlock>
  );

  const primary = info.contacts.find((item) => item.primary) ?? info.contacts[0] ?? null;
  const campaigns = campaignHistory(info.submissions, lead);
  const before = (
    <ViewBlock title="Before you call">
      {lead.incomplete ? (
        <CompleteDetails
          leadId={lead.id}
          version={detail.version ?? lead.updated_at}
          isOwner={lead.assigned_to === profile.id}
          ownerName={lead.assignee_name}
          needName={!primary?.name}
          needEmail={!primary?.email && lead.cta_source !== "lead-form"}
          leftForm={lead.cta_source === "lead-form"}
          needStudent={!info.studentIsContact && !info.studentName}
        />
      ) : null}
      <LikelyDuplicate conflicts={info.conflicts} flagged={lead.likely_duplicate === true} />
      <dl className="grid grid-cols-[112px_minmax(0,1fr)] items-baseline gap-x-2 lg:grid-cols-[140px_minmax(0,1fr)] lg:gap-x-3">
        <Fact
          icon={GraduationCap}
          label={lead.program_kind === "destination" || lead.team_id === "sa" ? (lead.programmes.length > 1 ? "Destinations" : "Destination") : "Course"}
          value={lead.program_label ?? "Not given (general enquiry)"}
        />
        <dt className="flex items-baseline gap-1.5 py-1 text-[13px] leading-[18px] text-ink-2">
          <CalendarDays aria-hidden="true" className="hidden h-3.5 w-3.5 shrink-0 self-center text-ink-3 lg:block" strokeWidth={1.75} />
          Intake
        </dt>
        <dd className="min-w-0 py-1 text-[15px] leading-[22px] lg:text-[14px] lg:leading-5">
          <IntakeEditor leadId={lead.id} version={detail.version ?? lead.updated_at} intakeMonth={lead.intake_month} canEdit={canEdit && !closed} />
        </dd>
        <Fact icon={Megaphone} label={campaigns.latest ? "First campaign" : "Campaign"} value={campaigns.first} />
        {campaigns.latest ? <Fact icon={Megaphone} label="Latest campaign" value={campaigns.latest} /> : null}
        <Fact icon={Phone} label="Phone" value={lead.whatsapp_number ? formatPhone(lead.whatsapp_number) : "Not given"} nowrap />
      </dl>
      <CaseContacts contacts={info.contacts} studentName={info.studentName ?? lead.full_name} />
      <OtherCases cases={info.otherCases} />
    </ViewBlock>
  );

  const timeline = mergeStageLines(detail.activities);
  const shown = timeline.slice(0, 8);
  const earlier = timeline.slice(8);
  const activity = (
    <ViewBlock title="Activity" count={timeline.length}>
      <Timeline activities={shown} names={names} now={now} stages={stageNames} />
      {earlier.length > 0 ? (
        <details className="group">
          <summary className="-ml-4 flex min-h-11 cursor-pointer list-none items-center rounded-md px-4 text-[13px] leading-[18px] font-medium text-ink-2 hover:bg-rail lg:-ml-3 lg:px-3">
            <span className="group-open:hidden">Show {earlier.length} earlier</span>
            <span className="hidden group-open:inline">Hide earlier</span>
          </summary>
          <Timeline activities={earlier} names={names} now={now} stages={stageNames} flush />
        </details>
      ) : null}
    </ViewBlock>
  );

  const sourceBlock = <Enquiries submissions={info.submissions} reference={lead.reference} now={now} />;

  const operations = ops ? (
    <FeesBlock leadId={lead.id} ops={ops} canEdit={canEdit} canVoid={canEdit && (profile.role === "founder" || profile.role === "sales_manager")} />
  ) : null;

  return <LeadWorkspace lead={workspaceLead} followUps={followUps} selfId={profile.id} team={detail.team} nextHref={nextHref} header={header} lastTouch={lastTouch} before={before} activity={activity} source={sourceBlock} operations={operations} />;
}

/**
 * A lead the viewer sees at pool level (an unclaimed enquiry: ID, programme, intake, source, time received, and Claim) or summary
 * level (oversight: name, programme, stage, owner and dates, plus owner controls with team.assign). The server sent nothing more.
 */
function LimitedLeadView({ detail, profile, now, source }: { detail: LeadDetail & { lead: NonNullable<LeadDetail["lead"]> }; profile: Pick<CrmProfile, "id" | "role" | "permissions">; now: Date; source: DetailSource | null }) {
  const lead = detail.lead;
  const pool = detail.access === "pool";
  const names = new Map(detail.names.map((member) => [member.id, member.name]));
  const ownerIsFounder = detail.team.some((member) => member.id === lead.assigned_to && member.role === "founder");
  const canAssign = !pool && can(profile, "team.assign") && (isFounder(profile) || !ownerIsFounder);
  const nextHref = detail.queue?.nextId && source ? `/admin/leads/${detail.queue.nextId}?${sourceQuery(source)}` : null;
  const received = lead.created_at;
  const campaign = lead.utm_campaign || lead.utm_source || lead.source;
  return (
    <div className="px-4 pt-4 pb-28 lg:px-0 lg:pt-6 lg:pb-10">
      <header className="lg:max-w-[720px]">
        {detail.queue?.position && source ? (
          <p className="mb-1 text-[12px] leading-4 font-medium text-ink-3 tabular-nums">
            {detail.queue.position} of {detail.queue.total} · {SOURCE_NAME[source.kind]}
          </p>
        ) : null}
        <div className="flex items-start gap-3 lg:items-center lg:gap-4">
          {pool ? null : <LeadAvatar name={lead.full_name ?? ""} />}
          <div className="min-w-0 flex-1">
            <h1 className="t-display break-words">{leadTitle({ full_name: lead.full_name, reference: lead.reference })}</h1>
            <p className="mt-0.5 text-[14px] leading-5 break-words text-ink-2">{programmeLine(lead.program_label, lead.intake) || "General enquiry"}</p>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          {detail.caseInfo.team ? <TeamTag team={detail.caseInfo.team.id} /> : null}
          <StageTag status={lead.status} label={detail.caseInfo.stages.find((stage) => stage.key === lead.stage_key)?.label} />
          {lead.incomplete ? <IncompleteTag /> : null}
          {lead.likely_duplicate ? <DuplicateTag /> : null}
          <span className={`inline-flex items-center gap-1.5 text-[13px] leading-[18px] ${lead.assignee_name ? "text-ink-2" : "text-ink-3"}`}>
            <OwnerAvatar name={lead.assignee_name} size={18} />
            {pool ? "Unclaimed" : lead.assignee_name ?? "Unassigned"}
          </span>
          {lead.qualified_at ? (
            <span className="inline-flex items-center gap-1 text-[13px] leading-[18px] text-ok">
              <BadgeCheck aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={2} />
              Qualified
            </span>
          ) : null}
        </div>
      </header>

      <div className="mt-6 grid gap-6 lg:max-w-[720px]">
        <ViewBlock title={pool ? "Enquiry" : "Summary"}>
          <dl className="grid grid-cols-[112px_minmax(0,1fr)] items-baseline gap-x-2 lg:grid-cols-[140px_minmax(0,1fr)] lg:gap-x-3">
            <Fact icon={GraduationCap} label={lead.team_id === "sa" ? "Destination" : "Course"} value={lead.program_label ?? "Not given (general enquiry)"} />
            <Fact icon={CalendarDays} label="Intake" value={lead.intake ?? "Not chosen yet"} />
            <Fact icon={Megaphone} label={pool ? "Source" : "Campaign"} value={pool ? lead.utm_source || lead.source : campaign} />
            <Fact icon={CalendarClock} label="Received" value={`${istShortDate(received)}, ${istTime(received)} (${ago(received, now)})`} />
            {pool ? null : <Fact icon={Phone} label="Last contact" value={lead.last_contacted_at ? ago(lead.last_contacted_at, now) : "Not called yet"} />}
            {pool ? null : <Fact icon={ClockAlert} label="Next follow-up" value={lead.next_follow_up_at ? dueLabel(lead.next_follow_up_at, now).text : "None scheduled"} />}
          </dl>
        </ViewBlock>

        <p role="note" className="crm-strip flex items-start gap-2.5 rounded-lg border border-line bg-sidebar p-3 text-[13px] leading-[18px] text-ink-2">
          {pool
            ? "The name, number and details appear once you claim it. If someone else claims it first, it leaves your list."
            : `${lead.assignee_name ? `${lead.assignee_name} owns this case.` : "Nobody owns this case yet."} Phone number, notes and contact history are shown only to its owner and to people allowed to see team cases in full.`}
        </p>

        {pool ? (
          can(profile, "leads.claim") ? <LimitedLeadActions leadId={lead.id} version={null} mode="claim" /> : null
        ) : canAssign ? (
          <LimitedLeadActions
            leadId={lead.id}
            version={detail.version}
            mode="assign"
            canClaim={can(profile, "leads.claim") && lead.assigned_to === null && lead.status !== "won" && lead.status !== "lost"}
            team={detail.team}
            ownerId={lead.assigned_to}
            actorIsFounder={isFounder(profile)}
            request={detail.pendingRequest}
          />
        ) : null}

        {!pool && detail.pendingRequest ? (
          <p className="text-[13px] leading-[18px] text-ink-2">
            {detail.pendingRequest.requested_by_name} asked to {detail.pendingRequest.kind === "release" ? "release this case" : "hand this case over"}: {reasonLabel(detail.pendingRequest.reason_code)}
            {detail.pendingRequest.reason_note ? ` — “${detail.pendingRequest.reason_note}”` : ""}.
          </p>
        ) : null}

        {!pool && detail.ownership.length > 0 ? (
          <ViewBlock title="Ownership history" count={detail.ownership.length}>
            <ul className="grid gap-2 text-[13px] leading-[18px] text-ink-2">
              {detail.ownership.map((event, index) => (
                <li key={`${event.created_at}-${index}`}>
                  <span className="text-ink">{ownershipSentence(event, names)}</span>
                  {event.reason_code ? ` · ${reasonLabel(event.reason_code)}` : ""}
                  {event.reason_note ? ` — “${event.reason_note}”` : ""} · {ago(event.created_at, now)}
                </li>
              ))}
            </ul>
          </ViewBlock>
        ) : null}

        {nextHref ? (
          <a href={nextHref} className="text-[14px] leading-5 font-medium text-ink underline underline-offset-4">
            Next case
          </a>
        ) : null}
      </div>
    </div>
  );
}

function ownershipSentence(event: LeadDetail["ownership"][number], names: Map<string, string>): string {
  const name = (id: string | null) => (id ? names.get(id) ?? "a teammate" : "nobody");
  const actor = names.get(event.actor_id) ?? "A teammate";
  if (event.kind === "claim") return `${actor} claimed it`;
  if (event.kind === "assign") return `${actor} assigned it to ${name(event.new_owner)}`;
  if (event.kind === "release") return `${actor} released it from ${name(event.previous_owner)}`;
  return `${actor} moved it from ${name(event.previous_owner)} to ${name(event.new_owner)}`;
}

/** IST weekday and day of month for the follow-up date tile. A presentation of the existing due time, nothing more. */
function dueTile(iso: string): { dueWeekday: string; dueDay: string } {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return { dueWeekday: "", dueDay: "" };
  return {
    dueWeekday: new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: "Asia/Kolkata" }).format(date),
    dueDay: new Intl.DateTimeFormat("en-IN", { day: "numeric", timeZone: "Asia/Kolkata" }).format(date),
  };
}

const icon14 = "h-3.5 w-3.5";

/** The tile beside the Last touch sentence. */
function touchTile(type: string): { tile: string; icon: ReactNode } {
  if (type === "spoke_to_prospect") return { tile: "bg-ok-soft text-ok", icon: <Phone aria-hidden="true" className={icon14} strokeWidth={2} /> };
  if (type === "call_back_requested") return { tile: "bg-st-contacting-bg text-st-contacting", icon: <PhoneForwarded aria-hidden="true" className={icon14} strokeWidth={2} /> };
  if (type === "contact_other") return { tile: "bg-st-new-bg text-st-new", icon: <Phone aria-hidden="true" className={icon14} strokeWidth={2} /> };
  return { tile: "bg-st-new-bg text-st-new", icon: <PhoneMissed aria-hidden="true" className={icon14} strokeWidth={2} /> };
}

function ViewBlock({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="crm-sec border-b border-line px-4 pb-4 lg:px-0 lg:pb-6">
      <h2 className="t-section flex min-h-10 items-center text-ink">
        {title}
        {count ? <span className="ml-1.5 font-medium text-ink-3 tabular-nums">{count}</span> : null}
      </h2>
      {children}
    </section>
  );
}

function Fact({ label, value, icon: Icon, nowrap = false }: { label: string; value: string; icon: LucideIcon; nowrap?: boolean }) {
  return (
    <>
      <dt className="flex items-baseline gap-1.5 py-1 text-[13px] leading-[18px] text-ink-2">
        <Icon aria-hidden="true" className="hidden h-3.5 w-3.5 shrink-0 self-center text-ink-3 lg:block" strokeWidth={1.75} />
        {label}
      </dt>
      <dd className={`min-w-0 py-1 text-[15px] leading-[22px] tabular-nums [overflow-wrap:anywhere] lg:text-[14px] lg:leading-5 ${nowrap ? "whitespace-nowrap" : ""}`}>{value}</dd>
    </>
  );
}

function Detail({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2" : ""}`}>
      <dt className="text-[12px] leading-4 font-medium text-ink-3">{label}</dt>
      <dd className="text-[13px] leading-[18px] [overflow-wrap:anywhere] text-ink">{value}</dd>
    </div>
  );
}

/*
 * Activity: one newest-first stream. Emphasis is keyed by activity_type, never by matching text:
 *   T1 conversations and outcomes  filled tint tile, 14/500 sentence
 *   T2 follow-ups                  filled tint tile, 13/400 sentence
 *   T3 record changes              no fill, icon in its hue, 13 grey
 *   T4 system and attribution      no fill, grey icon, 12 faint
 */
type Tier = 1 | 2 | 3 | 4;

const T1 = new Set([
  "no_answer", "spoke_to_prospect", "call_back_requested", "contact_other", "note_added", "deal_won", "deal_lost", "payment_recorded", "payment_corrected",
  "payment_voided", "adjustment_recorded", "adjustment_voided", "fee_agreed", "lead_qualified", "qualification_cleared", "qualification_restored", "details_completed",
]);
const T2 = new Set(["follow_up_scheduled", "follow_up_rescheduled", "follow_up_completed", "follow_up_cancelled"]);
const T3 = new Set(["status_changed", "stage_changed", "lead_reopened", "lead_claimed", "lead_assigned", "lead_reassigned", "lead_released", "intake_changed"]);
const UNDOABLE = new Set(["status_changed", "stage_changed", "lead_reopened", "deal_won", "deal_lost"]);

const STAGE_TEXT: Record<string, string> = { new: "text-st-new", contacting: "text-st-contacting", interested: "text-st-interested", proposal_sent: "text-st-proposal", won: "text-st-won", lost: "text-st-lost" };
const TILE_OK = "bg-ok-soft text-ok";
const TILE_SLATE = "bg-st-new-bg text-st-new";

function activityLook(item: LeadActivity, undone: boolean): { tier: Tier; icon: ReactNode; tile: string } {
  const type = item.activity_type;
  const ic = (Icon: LucideIcon) => <Icon aria-hidden="true" className={icon14} strokeWidth={2} />;
  const stage = (status: string | null) => <StageGlyph status={status ?? "new"} size={14} />;
  const tier: Tier = undone && UNDOABLE.has(type) ? 3 : T1.has(type) ? 1 : T2.has(type) ? 2 : T3.has(type) ? 3 : 4;
  switch (type) {
    case "no_answer":
      return { tier, icon: ic(PhoneMissed), tile: TILE_SLATE };
    case "spoke_to_prospect":
      return { tier, icon: ic(Phone), tile: TILE_OK };
    case "call_back_requested":
      return { tier, icon: ic(PhoneForwarded), tile: "bg-st-contacting-bg text-st-contacting" };
    case "contact_other":
      return { tier, icon: ic(Phone), tile: TILE_SLATE };
    case "note_added":
      return { tier, icon: ic(StickyNote), tile: "bg-warn-soft text-warn" };
    case "deal_won":
      return { tier, icon: stage("won"), tile: "bg-st-won-bg text-st-won" };
    case "deal_lost":
      return { tier, icon: stage("lost"), tile: "bg-st-lost-bg text-st-lost" };
    case "payment_recorded":
    case "payment_corrected":
    case "fee_agreed":
    case "adjustment_recorded":
      return { tier, icon: ic(IndianRupee), tile: TILE_OK };
    case "payment_voided":
    case "adjustment_voided":
      return { tier, icon: ic(IndianRupee), tile: TILE_SLATE };
    case "details_completed":
    case "held_filed":
      return { tier, icon: ic(FileCheck), tile: TILE_SLATE };
    case "intake_changed":
      return { tier, icon: ic(CalendarDays), tile: "" };
    case "follow_up_cancelled":
      return { tier, icon: ic(CalendarX), tile: TILE_SLATE };
    case "lead_qualified":
      return { tier, icon: ic(BadgeCheck), tile: TILE_OK };
    case "qualification_cleared":
      return { tier, icon: ic(BadgeX), tile: TILE_SLATE };
    case "qualification_restored":
      return { tier, icon: ic(BadgeCheck), tile: TILE_SLATE };
    case "follow_up_completed":
      return { tier, icon: ic(CalendarCheck), tile: TILE_OK };
    case "follow_up_scheduled":
    case "follow_up_rescheduled":
      return { tier, icon: ic(CalendarClock), tile: TILE_SLATE };
    case "status_changed":
    case "lead_reopened": {
      const hue = STAGE_TEXT[item.new_value ?? "new"] ?? "text-st-new";
      return { tier, icon: <span className={hue}>{stage(item.new_value)}</span>, tile: "" };
    }
    case "stage_changed":
      return { tier, icon: ic(GraduationCap), tile: "bg-st-contacting-bg text-st-contacting" };
    case "re_enquired":
      return { tier, icon: ic(Inbox), tile: TILE_SLATE };
    case "contact_conflict_flagged":
      return { tier, icon: ic(TriangleAlert), tile: "bg-warn-soft text-warn" };
    case "lead_claimed":
    case "lead_assigned":
      return { tier, icon: <span className="text-ink-3">{ic(UserRoundCheck)}</span>, tile: "" };
    case "lead_reassigned":
      return { tier, icon: <span className="text-ink-3">{ic(item.new_value ? ArrowRightLeft : UserRound)}</span>, tile: "" };
    case "dialler_opened":
      return { tier, icon: <span className="text-ink-3">{ic(PhoneOutgoing)}</span>, tile: "" };
    case "whatsapp_opened":
      return { tier, icon: <WhatsAppIcon className={`${icon14} text-ink-3`} />, tile: "" };
    case "lead_submitted":
      return { tier, icon: <span className="text-ink-3">{ic(Inbox)}</span>, tile: "" };
    default:
      return { tier, icon: <span className="text-ink-3">{ic(CircleAlert)}</span>, tile: "" };
  }
}

const TIER_TEXT: Record<Tier, string> = {
  1: "pt-0.5 text-[14px] leading-5 font-medium text-ink",
  2: "pt-[3px] text-[13px] leading-[18px] text-ink",
  3: "pt-[3px] text-[13px] leading-[18px] text-ink-2",
  4: "pt-1 text-[12px] leading-4 text-ink-3",
};
const TIER_GAP: Record<Tier, string> = { 1: "pb-3", 2: "pb-3", 3: "pb-2", 4: "pb-2" };

/** Plain sentences, newest first, tiered by activity type. The actor prefix is split off for styling only; the text is unchanged. */
function Timeline({ activities, names, now, stages, flush = false }: { activities: LeadActivity[]; names: Map<string, string>; now: Date; stages: Map<string, string>; flush?: boolean }) {
  if (activities.length === 0) return <p className="text-[13px] leading-[18px] text-ink-3">No activity yet.</p>;
  return (
    <ol className={`crm-tl ${flush ? "pt-1" : ""}`}>
      {activities.map((item) => {
        const line = describeActivity(item, names, undefined, stages);
        const undone = item.note?.trim() === UNDO_NOTE || item.note?.trim() === "Undo";
        const look = activityLook(item, undone);
        const actor = item.actor_user_id ? names.get(item.actor_user_id) ?? "A teammate" : "";
        const hasActor = actor !== "" && line.text.startsWith(`${actor} `);
        const quoted = (look.tier === 1 || look.tier === 2) && line.detail;
        return (
          <li key={item.id} className={`grid grid-cols-[24px_minmax(0,1fr)] gap-x-3 ${TIER_GAP[look.tier]}`}>
            <span aria-hidden="true" className={`inline-grid h-6 w-6 place-items-center ${look.tile ? `rounded-md ${look.tile}` : ""}`}>
              {look.icon}
            </span>
            <div className="min-w-0">
              <p className={TIER_TEXT[look.tier]}>
                {hasActor ? (
                  <>
                    <span className={look.tier <= 2 ? "font-normal text-ink-2" : ""}>{actor}</span>
                    {line.text.slice(actor.length)}
                  </>
                ) : (
                  line.text
                )}
              </p>
              {line.detail ? (
                quoted ? (
                  <p className="my-1 max-w-[70ch] border-l-2 border-line-strong pl-2.5 text-[15px] leading-[22px] break-words whitespace-pre-line text-ink lg:text-[14px] lg:leading-5">{line.detail}</p>
                ) : (
                  <p className="text-[13px] leading-[18px] break-words whitespace-pre-line text-ink-2">{line.detail}</p>
                )
              ) : null}
              <p className="text-[12px] leading-4 font-normal text-ink-3 tabular-nums">
                <time dateTime={item.created_at} title={formatIst(item.created_at)}>
                  {ago(item.created_at, now)} · {formatIst(item.created_at)}
                </time>
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Same geometry as the loaded page: header, flat sections, and the fixed action bar placeholder on phones. */
/**
 * EduVert: a stage change that also moved the phase writes two rows in one statement (the phase's status line and the team
 * stage line, same timestamp). Show only the stage line, carrying the phase line's note (so an Undo still reads as one).
 */
function mergeStageLines(activities: LeadActivity[]): LeadActivity[] {
  const stageAt = new Map(activities.filter((item) => item.activity_type === "stage_changed").map((item) => [item.created_at, item]));
  const phaseTypes = new Set(["status_changed", "lead_reopened"]);
  const out: LeadActivity[] = [];
  for (const item of activities) {
    const stage = phaseTypes.has(item.activity_type) ? stageAt.get(item.created_at) : undefined;
    if (stage) {
      if (!stage.note && item.note) stageAt.set(item.created_at, { ...stage, note: item.note });
      continue;
    }
    out.push(item);
  }
  return out.map((item) => (item.activity_type === "stage_changed" ? stageAt.get(item.created_at) ?? item : item));
}

/* EduVert case blocks ------------------------------------------------------------------------------------ */

/**
 * Likely Duplicate (decision Q18): the details match another contact or case. A label with its reasons, nothing more:
 * nothing was merged or overwritten, and nobody has to decide anything.
 */
function LikelyDuplicate({ conflicts, flagged }: { conflicts: CaseInfo["conflicts"]; flagged: boolean }) {
  if (!flagged && conflicts.length === 0) return null;
  return (
    <div role="note" className="mb-3 grid gap-1.5 rounded-lg border border-warn-line bg-warn-soft p-3 text-[13px] leading-[18px] text-ink" data-testid="likely-duplicate">
      <p className="flex items-center gap-1.5 font-semibold text-warn">
        <TriangleAlert aria-hidden="true" className="h-4 w-4" strokeWidth={2} />
        Likely Duplicate
      </p>
      {conflicts.length ? (
        <ul className="grid gap-1">
          {conflicts.map((conflict) => (
            <li key={conflict.id}>
              {conflictReasonLabel(conflict.reason)}
              {conflict.otherName ? (
                <>
                  {": "}
                  {conflict.otherLeadId ? (
                    <Link href={`/admin/leads/${conflict.otherLeadId}`} className="font-medium underline underline-offset-2">
                      {conflict.otherName}
                    </Link>
                  ) : (
                    <span className="font-medium">{conflict.otherName}</span>
                  )}
                </>
              ) : (
                " (a contact you cannot see)"
              )}
              .
            </li>
          ))}
        </ul>
      ) : (
        <p>Another open case for this student could be the same enquiry. See Other cases below.</p>
      )}
      <p className="text-ink-2">Nothing was merged or overwritten, and nothing has to be decided. Each enquiry keeps the details it was sent with.</p>
    </div>
  );
}

/** The case's first campaign and, when it differs, the latest one, each with when it came in (decision Q24). */
function campaignHistory(submissions: CaseInfo["submissions"], lead: { utm_campaign: string | null; utm_source: string | null; source: string; created_at: string }): { first: string; latest: string | null } {
  const label = (item: { campaign: string | null; source: string | null; fallback: string }, at: string) =>
    `${item.campaign || item.source || item.fallback} · ${istShortDate(at)}`;
  const firstText = label({ campaign: lead.utm_campaign, source: lead.utm_source, fallback: lead.source }, lead.created_at);
  const newest = submissions[0];
  if (!newest || submissions.length < 2) return { first: firstText, latest: null };
  const latestText = label(
    { campaign: newest.attribution.utm_campaign ?? null, source: newest.attribution.utm_source ?? null, fallback: newest.channel === "website" ? "No campaign" : intentLabel(newest.channel) },
    newest.submittedAt,
  );
  return { first: firstText, latest: latestText };
}

/** Who to speak to about this student: the student and any parent or guardian, each with their own details. */
function CaseContacts({ contacts, studentName }: { contacts: CaseInfo["contacts"]; studentName: string | null }) {
  if (contacts.length === 0) return null;
  const onlySelf = contacts.length === 1 && contacts[0].relationship === "self";
  if (onlySelf && !contacts[0].email) return null;
  return (
    <div className="mt-3 grid gap-1.5">
      <p className="flex items-center gap-1.5 text-[12px] leading-4 font-medium text-ink-3">
        <Users aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.75} />
        {onlySelf ? "Contact" : `Contacts for ${studentName ?? "this student"}`}
      </p>
      <ul className="grid gap-1.5 text-[14px] leading-5">
        {contacts.map((contact) => (
          <li key={contact.id} className="min-w-0">
            <span className="font-medium text-ink">{contact.name}</span>
            <span className="text-ink-2"> · {relationshipLabel(contact.relationship)}</span>
            {contact.primary && !onlySelf ? <span className="text-ink-3"> · enquired</span> : null}
            <span className="block truncate text-[13px] leading-[18px] text-ink-2">
              {[contact.phone ? formatPhone(contact.phone) : "", contact.email ?? ""].filter(Boolean).join(" · ") || "No details"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The student's other cases (another course, intake or destination) and their siblings' cases, as far as the viewer may see. */
function OtherCases({ cases }: { cases: CaseInfo["otherCases"] }) {
  if (cases.length === 0) return null;
  return (
    <div className="mt-3 grid gap-1 text-[13px] leading-[18px] text-ink-2">
      <p className="text-[12px] leading-4 font-medium text-ink-3">{cases.some((item) => item.studentName) ? "Other cases in this family" : "Other cases for this student"}</p>
      {cases.map((item) => (
        <Link key={item.id} href={`/admin/leads/${item.id}`} className="flex min-h-11 items-center gap-2 rounded-md underline-offset-2 hover:underline lg:min-h-8">
          {item.studentName ? <span className="font-medium text-ink">{item.studentName}</span> : null}
          <span className={item.studentName ? "" : "font-medium text-ink"}>{programmeLine(item.programLabel, item.intake) || "General enquiry"}</span>
          {item.stageLabel ? <span>· {item.stageLabel}</span> : null}
          <span className="text-ink-3">· {item.reference}</span>
        </Link>
      ))}
    </div>
  );
}

const ATTRIBUTION_LABELS: Record<string, string> = { page_url: "Page", referrer: "Referrer", cta: "Button" };

/** Every form submission on this case, newest first, each with the attribution it arrived with. */
function Enquiries({ submissions, reference, now }: { submissions: CaseInfo["submissions"]; reference: string; now: Date }) {
  return (
    <ViewBlock title="Enquiries" count={submissions.length}>
      {submissions.length === 0 ? (
        <p className="text-[13px] leading-[18px] text-ink-3">Entered before website intake. Reference {reference}.</p>
      ) : (
        <ol className="grid gap-2">
          {submissions.map((item) => {
            const source = item.channel !== "website" ? `${intentLabel(item.channel)}${item.enteredBy ? ` · ${item.enteredBy}` : ""}` : item.attribution.utm_source ? [item.attribution.utm_source, item.attribution.utm_campaign].filter(Boolean).join(" · ") : item.attribution.referrer ? "Referral" : "Direct";
            return (
              <li key={item.id}>
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-start justify-between gap-3 py-1 text-[13px] leading-[18px]">
                    <span className="min-w-0">
                      <span className="block font-medium text-ink">
                        {intentLabel(item.intent)} · {istShortDate(item.submittedAt)}, {istTime(item.submittedAt)}
                      </span>
                      <span className="block truncate text-ink-2">
                        {[source, programmeLine(item.programLabel, item.intake)].filter(Boolean).join(" · ")}
                        {item.outcome === "conflict" ? " · Likely Duplicate" : ""}
                      </span>
                    </span>
                    <span className="shrink-0 font-medium text-ink-2 group-open:hidden">Show</span>
                    <span className="hidden shrink-0 font-medium text-ink-2 group-open:inline">Hide</span>
                  </summary>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-3 pt-1 pb-2">
                    <Detail label="Submitted by" value={`${item.contactName ?? "Name not given"}${item.relationship !== "self" ? ` (${relationshipLabel(item.relationship).toLowerCase()})` : ""}`} />
                    <Detail label="For" value={item.studentName ?? item.contactName ?? "Name not given"} />
                    <Detail label="Phone" value={item.contactPhone ? formatPhone(item.contactPhone) : "—"} />
                    <Detail label="Email" value={item.contactEmail ?? "—"} />
                    {item.formComplete === false ? (
                      <Detail label="Step 2" value="Not answered: the visitor gave a name and WhatsApp number, then left" wide />
                    ) : null}
                    {item.answers.map((answer) => (
                      <Detail key={answer.question} label={answer.question} value={answer.answer} wide={answer.answer.length > 24} />
                    ))}
                    {item.message ? <Detail label="Message" value={item.message} wide /> : null}
                    {item.preferredTime ? <Detail label="Preferred time" value={item.preferredTime} /> : null}
                    {item.channel === "website" ? (
                      <Detail label="Form" value={`${item.formId} · ${item.site === "sa" ? "Study Abroad site" : "Digital Marketing site"}`} />
                    ) : (
                      <Detail label="Entered by" value={`${item.enteredBy ?? "A teammate"} · ${intentLabel(item.channel)}`} />
                    )}
                    <Detail
                      label="Notice and consent (as sent)"
                      value={`${item.consent == null ? "No record sent" : item.consent ? "Given" : "Not given"}${item.consentVersion ? ` · ${item.consentVersion}` : ""}`}
                    />
                    {Object.entries(item.attribution).map(([key, value]) => (
                      <Detail key={key} label={ATTRIBUTION_LABELS[key] ?? key} value={value} wide={key === "page_url" || key === "referrer" || value.length > 24} />
                    ))}
                    <Detail label="Received" value={ago(item.submittedAt, now)} />
                  </dl>
                </details>
              </li>
            );
          })}
        </ol>
      )}
    </ViewBlock>
  );
}

export function LeadSkeleton() {
  return (
    <div aria-busy="true">
      <div className="crm-skeleton">
        <section className="flex items-start gap-3 border-b border-line px-4 py-4 lg:px-0 lg:py-6">
          <span className="h-10 w-10 shrink-0 rounded-full bg-pressed" />
          <div className="grid gap-2">
            <div className="h-7 w-48 rounded-sm bg-pressed" />
            <div className="h-5 w-40 rounded-sm bg-pressed" />
            <div className="h-4 w-56 rounded-sm bg-pressed" />
          </div>
        </section>
        <div className="lg:mt-6 lg:grid lg:grid-cols-[minmax(0,1fr)_1px_340px] lg:items-start xl:grid-cols-[minmax(0,672px)_1px_minmax(400px,1fr)]">
          <div className="lg:pr-6 xl:pr-8">
            <SkeletonBlock height="h-36" />
            <SkeletonBlock height="h-60" />
            <SkeletonBlock height="h-28" />
          </div>
          <div aria-hidden="true" className="hidden w-px self-stretch bg-line lg:block" />
          <div className="lg:pl-6 xl:pl-8">
            <SkeletonBlock height="h-40" />
            <SkeletonBlock height="h-48" className="hidden lg:block" />
          </div>
        </div>
      </div>
      <LeadBarFlag />
      <div className="fixed inset-x-0 bottom-0 z-30 mx-auto h-16 border-t border-line bg-card sm:max-w-[40rem] sm:border-x lg:hidden" aria-hidden="true" />
      <p className="sr-only" role="status">
        Loading case…
      </p>
    </div>
  );
}

function SkeletonBlock({ height, className = "" }: { height: string; className?: string }) {
  return (
    <section className={`${height} border-b border-line px-4 pt-[13px] lg:px-0 ${className}`}>
      <div className="h-3.5 w-24 rounded-sm bg-pressed" />
    </section>
  );
}
