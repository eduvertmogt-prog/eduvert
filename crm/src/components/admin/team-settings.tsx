"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock } from "lucide-react";
import { Button } from "@/components/admin/button";
import { Field, InputField, SelectField, inputClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { NeutralTag, OwnerAvatar, SectionLabel } from "@/components/admin/ui";
import { PERMISSIONS, ROLES, ROLE_LABEL, reasonLabel, roleLock, type PermissionKey, type Role } from "@/lib/crm/access";
import {
  inviteMember,
  resendInvitation,
  revokeInvitation,
  revokeSessions,
  sendPasswordReset,
  setAssociateCapacity,
  setCounsellorLimits,
  setPermission,
  updateMember,
  type ActionResult,
  type InviteResult,
} from "@/lib/crm/actions";
import type { TeamAdminData, TeamMembership } from "@/lib/db/admin";
import type { OwnershipRequest } from "@/lib/db/ownership";
import { formatIst } from "@/lib/crm/time";

const CONFIGURABLE_ROLES: Role[] = ["sales_manager", "sales_associate"];
const KIND_LABEL: Record<string, string> = {
  role_default: "Role default",
  user_override: "Person's permission",
  user_role: "Role",
  user_active: "Access",
  user_name: "Name",
  capacity: "Default case limit",
  case_limit: "Case limit",
  invite_created: "Invitation created",
  invite_revoked: "Invitation withdrawn",
  invite_accepted: "Invitation accepted",
  invite_sent: "Invitation emailed",
  invite_email_failed: "Invitation email not delivered",
  user_teams: "Teams",
  sessions_revoked: "Signed out everywhere",
  password_reset_sent: "Password reset link sent",
  cases_moved: "Open cases handed over",
  stage: "Stages",
  programme: "Courses and destinations",
};
const TEAM_NAME: Record<string, string> = { dm: "Digital Marketing", sa: "Study Abroad" };

function useSubmit() {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState("");
  async function submit(key: string, action: (formData: FormData) => Promise<ActionResult>, fields: Record<string, string | string[]>): Promise<boolean> {
    setBusy(key);
    const formData = new FormData();
    for (const [name, value] of Object.entries(fields)) {
      if (Array.isArray(value)) for (const item of value) formData.append(name, item);
      else formData.set(name, value);
    }
    const result = await action(formData).catch(() => ({ ok: false, error: "Connection lost. Nothing was changed. Try again." }) as ActionResult);
    setBusy("");
    if (!result.ok) {
      toast.show({ text: result.error, tone: "error" });
      return false;
    }
    if (result.notice) toast.show({ text: result.notice, tone: "ok" });
    router.refresh();
    return true;
  }
  return { busy, submit };
}

type Team = TeamAdminData["teams"][number];
type Person = TeamAdminData["people"][number];

/**
 * Settings → Team & Permissions. A Founder manages everyone, the role defaults and the CRM-wide case limit. A Manager
 * (Manage Counsellors) manages the Counsellors in their own teams: invitations, teams, case limits, permissions they hold
 * themselves, password resets and access (decision Q04). Every change is checked again and logged by the database.
 */
export function TeamPermissions({
  data,
  requests,
  selfId,
  viewerPermissions,
}: {
  data: TeamAdminData;
  requests: OwnershipRequest[];
  selfId: string;
  viewerPermissions: PermissionKey[];
}) {
  const active = data.people.filter((person) => person.is_active);
  const inactive = data.people.filter((person) => !person.is_active);
  return (
    <div className="pb-6">
      <div data-tour="invite">
        <SectionLabel>{data.founder ? "Invite someone" : "Invite a Counsellor"}</SectionLabel>
        <InviteForm teams={data.teams} founder={data.founder} />
      </div>

      {data.invitations.length > 0 ? (
        <>
          <SectionLabel count={data.invitations.length}>Pending invitations</SectionLabel>
          <Invitations invitations={data.invitations} />
        </>
      ) : null}

      <SectionLabel count={active.length}>People</SectionLabel>
      {!data.founder ? (
        <p className="px-4 pb-1 text-[13px] leading-[18px] text-ink-3 lg:px-0">Everyone in your teams. You can manage the Counsellors; Managers and Founders are managed by a Founder.</p>
      ) : null}
      <ul data-tour="people" className="divide-y divide-line border-b border-line">
        {active.map((person) => (
          <PersonRow key={person.id} person={person} self={person.id === selfId} data={data} viewerPermissions={viewerPermissions} />
        ))}
      </ul>

      {inactive.length > 0 ? (
        <>
          <SectionLabel count={inactive.length}>Deactivated</SectionLabel>
          <p className="px-4 pb-1 text-[13px] leading-[18px] text-ink-3 lg:px-0">These accounts have no CRM access. Their history is kept, and they can be given access again.</p>
          <ul className="divide-y divide-line border-b border-line">
            {inactive.map((person) => (
              <PersonRow key={person.id} person={person} self={person.id === selfId} data={data} viewerPermissions={viewerPermissions} />
            ))}
          </ul>
        </>
      ) : null}

      <SectionLabel>Case limits</SectionLabel>
      <CaseLimits data={data} />

      {data.founder ? (
        <div data-tour="permissions">
          <SectionLabel>Role defaults</SectionLabel>
          <RoleDefaults roleDefaults={data.roleDefaults} />
        </div>
      ) : null}

      <SectionLabel count={requests.length}>Reassignment requests</SectionLabel>
      <RequestList requests={requests} />

      <SectionLabel>Change history</SectionLabel>
      <History history={data.history} />
    </div>
  );
}

/* Invitations ------------------------------------------------------------------------------------------- */

const inviteInitial: InviteResult = { ok: false, error: "" };

function teamList(ids: string[]): string {
  return ids.map((id) => TEAM_NAME[id] ?? id).join(", ");
}

/**
 * Which teams' enquiries the person works on. Everyone needs at least one (decision Q06); someone in both teams also gets a
 * combined workspace. Checkboxes named "teams", read by the invite and member actions.
 */
function TeamChoices({ teams, value, onChange, disabled = false }: { teams: Team[]; value?: string[]; onChange?: (next: string[]) => void; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-1.5" disabled={disabled}>
      <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Workspaces</legend>
      {teams.map((team) => (
        <label key={team.id} className="flex min-h-11 items-center gap-2.5 text-[14px] leading-5 text-ink lg:min-h-8">
          <input
            type="checkbox"
            name="teams"
            value={team.id}
            className="h-4 w-4 accent-[var(--brand)]"
            {...(value
              ? { checked: value.includes(team.id), onChange: (event) => onChange?.(event.currentTarget.checked ? [...value, team.id] : value.filter((id) => id !== team.id)) }
              : {})}
          />
          {team.name}
        </label>
      ))}
      <p className="text-[12px] leading-4 text-ink-3">At least one. Someone in both teams can also work in a combined view of both.</p>
    </fieldset>
  );
}

function InviteForm({ teams, founder }: { teams: Team[]; founder: boolean }) {
  const [state, action, pending] = useActionState(inviteMember, inviteInitial);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();
  useEffect(() => {
    if (state.ok || state.error) router.refresh();
    if (state.ok) formRef.current?.reset();
  }, [state, router]);
  const roles = (founder ? ROLES : (["sales_associate"] as Role[])).map((role) => ({ value: role, label: ROLE_LABEL[role] }));
  return (
    <form ref={formRef} action={action} aria-describedby={state.error ? "invite-error" : undefined} className="grid gap-4 border-b border-line px-4 py-4 lg:px-0">
      <InputField name="name" label="Name" required autoComplete="off" spellCheck={false} />
      <InputField name="email" type="email" label="Email" hint="Any email provider works. They'll get a link to choose their own password." required autoComplete="off" spellCheck={false} inputMode="email" autoCapitalize="none" />
      {founder ? <SelectField name="role" label="Role" defaultValue="sales_associate" options={roles} /> : <input type="hidden" name="role" value="sales_associate" />}
      <TeamChoices teams={teams} />
      {state.error ? (
        <p id="invite-error" role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
          {state.error}
        </p>
      ) : null}
      {state.ok && state.notice ? (
        <p role="status" className="rounded-lg border border-line bg-sidebar px-3 py-2 text-[13px] leading-[18px] text-ink-2">
          {state.notice}
        </p>
      ) : null}
      <div>
        <Button type="submit" variant="primary" pending={pending}>
          Send invitation
        </Button>
      </div>
    </form>
  );
}

function Invitations({ invitations }: { invitations: TeamAdminData["invitations"] }) {
  const { busy, submit } = useSubmit();
  return (
    <ul className="divide-y divide-line border-b border-line">
      {invitations.map((invite) => (
        <li key={invite.id} className="flex min-h-[64px] items-center justify-between gap-3 px-4 py-2 lg:px-0">
          <div className="min-w-0">
            <p className="t-row truncate">
              {invite.name} · {ROLE_LABEL[invite.role]}
              {invite.teams.length ? <span className="font-normal text-ink-2"> · {teamList(invite.teams)}</span> : null}
            </p>
            <p className="truncate text-[13px] leading-[18px] text-ink-3">
              {invite.email} · {invite.state === "expired" ? "Expired" : `Expires ${formatIst(invite.expires_at, false)}`} · by {invite.created_by_name}
            </p>
            {invite.emailFailed ? (
              <p className="text-[12px] leading-4 font-semibold text-danger">Email not delivered: nobody has a working link. Press Resend.</p>
            ) : null}
          </div>
          <div className="flex shrink-0 gap-1">
            <Button variant="quiet" pending={busy === `resend:${invite.id}`} onClick={() => void submit(`resend:${invite.id}`, resendInvitation, { invitationId: invite.id })}>
              Resend
            </Button>
            <Button variant="quiet" pending={busy === invite.id} onClick={() => void submit(invite.id, revokeInvitation, { invitationId: invite.id })}>
              Withdraw
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/* People ---------------------------------------------------------------------------------------------- */

function limitText(membership: TeamMembership): string {
  const limit = membership.effectiveLimit === null ? "no limit" : `limit ${membership.effectiveLimit}`;
  const source = membership.limitKind === "default" ? " (default)" : membership.limitKind === "unlimited" ? "" : " (own)";
  return `${TEAM_NAME[membership.team] ?? membership.team}: ${membership.openCases} open · ${limit}${membership.limitKind === "unlimited" ? "" : source}`;
}

function PersonRow({ person, self, data, viewerPermissions }: { person: Person; self: boolean; data: TeamAdminData; viewerPermissions: PermissionKey[] }) {
  const { busy, submit } = useSubmit();
  const [chosenTeams, setChosenTeams] = useState(person.teams);
  const teamsChanged = [...chosenTeams].sort().join(",") !== [...person.teams].sort().join(",");
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "deactivate" | { role: Role }>(null);
  const [name, setName] = useState(person.name);
  const [moves, setMoves] = useState<Record<string, string>>({});
  const manageable = person.manageable;
  const counsellor = person.role === "sales_associate";
  const owning = person.memberships.filter((membership) => membership.openCases > 0);
  const changeRole = (role: Role) => {
    if (role === person.role) return;
    // Making someone a Founder gives them every permission, including this screen: ask first. So does removing a Founder.
    if (role === "founder" || person.role === "founder") setConfirm({ role });
    else void submit("role", updateMember, { userId: person.id, field: "role", role });
  };
  const movesReady = owning.every((membership) => moves[membership.team]);
  return (
    <li className="px-4 py-3 lg:px-0">
      <div className="flex items-start gap-3">
        <OwnerAvatar name={person.name} size={28} self={self} className={person.is_active ? "" : "bg-rail! text-ink-3!"} /* muted, not faded: initials keep readable contrast */ />
        <div className="min-w-0 flex-1">
          <p className="flex min-w-0 items-center gap-2">
            <span className={`t-row truncate ${person.is_active ? "" : "text-ink-2"}`}>
              {person.name}
              {self ? <span className="font-normal text-ink-3"> (you)</span> : null}
            </span>
            {person.is_active ? null : <NeutralTag className="shrink-0">Deactivated</NeutralTag>}
          </p>
          <p className="truncate text-[13px] leading-[18px] text-ink-3">{person.email}</p>
          <p className="text-[12px] leading-4 font-medium text-ink-3">
            {ROLE_LABEL[person.role]} · {person.teams.length ? teamList(person.teams) : "No workspace"}
            {person.is_active ? "" : ` · No CRM access${person.deactivated_at ? ` since ${formatIst(person.deactivated_at, false)}` : ""}`}
          </p>
          {person.is_active ? (
            <p className="text-[12px] leading-4 text-ink-3">
              {counsellor ? person.memberships.map(limitText).join(" · ") : `${person.open_leads} open ${person.open_leads === 1 ? "case" : "cases"}`}
            </p>
          ) : null}
        </div>
        {manageable || self ? (
          <Button variant="quiet" size="s" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? "Close" : "Manage"}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="mt-3 grid gap-4 border-t border-line pt-3">
          {self ? <p className="text-[13px] leading-[18px] text-ink-2">You can rename yourself. Your role, teams, access and permissions can only be changed by a Founder.</p> : null}
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void submit("name", updateMember, { userId: person.id, field: "name", name });
            }}
          >
            <Field label="Display name" className="min-w-0 flex-1">
              {(control) => <input value={name} maxLength={80} onChange={(event) => setName(event.currentTarget.value)} className={inputClass} {...control} />}
            </Field>
            <Button type="submit" variant="secondary" pending={busy === "name"} disabled={name.trim() === person.name}>
              Save
            </Button>
          </form>
          {self || !manageable ? null : (
            <>
              {data.founder ? (
                <Field label="Role">
                  {(control) => (
                    <select value={person.role} onChange={(event) => changeRole(event.currentTarget.value as Role)} className={`${inputClass} crm-select`} disabled={busy !== ""} {...control}>
                      {ROLES.map((role) => (
                        <option key={role} value={role}>
                          {ROLE_LABEL[role]}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              ) : null}
              <div className="grid gap-2">
                <TeamChoices teams={data.teams} value={chosenTeams} onChange={setChosenTeams} disabled={busy !== ""} />
                <div>
                  <Button
                    variant="secondary"
                    pending={busy === "teams"}
                    disabled={!teamsChanged || chosenTeams.length === 0}
                    onClick={() => void submit("teams", updateMember, { userId: person.id, field: "teams", teams: chosenTeams })}
                  >
                    Save workspaces
                  </Button>
                </div>
              </div>
              {counsellor && person.is_active ? <PersonLimits person={person} /> : null}
              {person.role === "founder" ? (
                <p className="text-[13px] leading-[18px] text-ink-2">Founders hold every permission. Nothing below can be changed for a Founder.</p>
              ) : (
                <PersonPermissions person={person} roleDefaults={data.roleDefaults[person.role] ?? {}} founder={data.founder} viewerPermissions={viewerPermissions} />
              )}
              <div className="flex flex-wrap gap-2">
                {person.is_active ? (
                  <>
                    <Button variant="secondary" pending={busy === "reset"} onClick={() => void submit("reset", sendPasswordReset, { userId: person.id })}>
                      Email a password reset link
                    </Button>
                    <Button variant="secondary" pending={busy === "signout"} onClick={() => void submit("signout", revokeSessions, { userId: person.id })}>
                      Sign out everywhere
                    </Button>
                    <Button variant="destructive" onClick={() => setConfirm("deactivate")}>
                      Deactivate
                    </Button>
                  </>
                ) : (
                  <Button variant="secondary" pending={busy === "active"} onClick={() => void submit("active", updateMember, { userId: person.id, field: "active", active: "true" })}>
                    Give access again
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      ) : null}
      <Sheet
        title={confirm === "deactivate" ? `Deactivate ${person.name}?` : confirm ? `Make ${person.name} a ${ROLE_LABEL[confirm.role]}?` : ""}
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        footer={
          <div className="flex flex-col-reverse gap-2 lg:flex-row lg:justify-end">
            <Button variant="secondary" size="l" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              variant={confirm === "deactivate" ? "danger" : "primary"}
              size="l"
              pending={busy !== ""}
              disabled={confirm === "deactivate" && !movesReady}
              onClick={() => {
                const target = confirm;
                if (!target) return;
                const fields: Record<string, string> =
                  target === "deactivate"
                    ? { userId: person.id, field: "active", active: "false", ...Object.fromEntries(Object.entries(moves).map(([team, to]) => [`move_${team}`, to])) }
                    : { userId: person.id, field: "role", role: target.role };
                void submit(target === "deactivate" ? "active" : "role", updateMember, fields).then((ok) => {
                  if (ok) setConfirm(null);
                });
              }}
            >
              {confirm === "deactivate" ? "Deactivate" : "Change role"}
            </Button>
          </div>
        }
      >
        {confirm === "deactivate" ? (
          <div className="grid gap-4">
            <p className="text-[14px] leading-5 text-ink-2">{person.name} is signed out straight away, on every device. Their history stays.</p>
            {owning.length ? (
              <>
                <p className="text-[14px] leading-5 text-ink">Their open cases must go to someone, so nothing stays with an inactive person. Their follow-ups go with the cases.</p>
                {owning.map((membership) => (
                  <Field
                    key={membership.team}
                    label={`${TEAM_NAME[membership.team] ?? membership.team}: ${membership.openCases} open ${membership.openCases === 1 ? "case" : "cases"} go to`}
                  >
                    {(control) => (
                      <select
                        value={moves[membership.team] ?? ""}
                        onChange={(event) => setMoves({ ...moves, [membership.team]: event.currentTarget.value })}
                        className={`${inputClass} crm-select`}
                        {...control}
                      >
                        <option value="">Choose…</option>
                        <option value="pool">The team’s unclaimed queue</option>
                        {data.people
                          .filter(
                            (other) =>
                              other.is_active && other.id !== person.id && other.teams.includes(membership.team) && (data.founder || other.role !== "founder"),
                          )
                          .map((other) => (
                            <option key={other.id} value={other.id}>
                              {other.name} ({ROLE_LABEL[other.role]})
                            </option>
                          ))}
                      </select>
                    )}
                  </Field>
                ))}
              </>
            ) : (
              <p className="text-[14px] leading-5 text-ink-2">They own no open cases.</p>
            )}
          </div>
        ) : (
          <p className="text-[14px] leading-5 text-ink-2">
            {confirm && confirm.role === "founder"
              ? `${person.name} will hold every permission, exactly like you: every case in full, export, stages and the course list, and this screen, including changing your account.`
              : `${person.name} will no longer be a Founder. At least one active Founder must remain.`}
          </p>
        )}
      </Sheet>
    </li>
  );
}

/** One Counsellor's limit in each of their teams: the default, their own number, or no limit. */
function PersonLimits({ person }: { person: Person }) {
  const { busy, submit } = useSubmit();
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Case limit</legend>
      {person.memberships.map((membership) => (
        <LimitEditor
          key={membership.team}
          label={TEAM_NAME[membership.team] ?? membership.team}
          kind={membership.limitKind}
          limit={membership.limit}
          pending={busy === membership.team}
          onSave={(kind, limit) => void submit(membership.team, setCounsellorLimits, { team: membership.team, kind, limit, userIds: [person.id] })}
        />
      ))}
    </fieldset>
  );
}

function LimitEditor({
  label,
  kind: initialKind,
  limit: initialLimit,
  pending,
  onSave,
  saveLabel = "Save",
}: {
  label: string;
  kind: "default" | "custom" | "unlimited";
  limit: number | null;
  pending: boolean;
  onSave: (kind: string, limit: string) => void;
  saveLabel?: string;
}) {
  const [kind, setKind] = useState(initialKind);
  const [limit, setLimit] = useState(initialLimit == null ? "" : String(initialLimit));
  const changed = kind !== initialKind || (kind === "custom" && limit !== String(initialLimit ?? ""));
  return (
    <div className="flex flex-wrap items-end gap-2">
      <Field label={label} className="min-w-[12rem] flex-1">
        {(control) => (
          <select value={kind} onChange={(event) => setKind(event.currentTarget.value as typeof kind)} className={`${inputClass} crm-select`} {...control}>
            <option value="default">CRM default</option>
            <option value="custom">Own limit</option>
            <option value="unlimited">No limit</option>
          </select>
        )}
      </Field>
      {kind === "custom" ? (
        <Field label="Open cases" className="w-28">
          {(control) => <input type="number" min={0} inputMode="numeric" value={limit} onChange={(event) => setLimit(event.currentTarget.value)} className={inputClass} {...control} />}
        </Field>
      ) : null}
      <Button variant="secondary" pending={pending} disabled={!changed || (kind === "custom" && limit.trim() === "")} onClick={() => onSave(kind, limit)}>
        {saveLabel}
      </Button>
    </div>
  );
}

/** Limits for several Counsellors of one team at once, or the whole team; and (Founders) the CRM-wide default. */
function CaseLimits({ data }: { data: TeamAdminData }) {
  const { busy, submit } = useSubmit();
  const [team, setTeam] = useState(data.teams[0]?.id ?? "");
  const [picked, setPicked] = useState<string[]>([]);
  const counsellors = data.people.filter((person) => person.is_active && person.manageable && person.role === "sales_associate" && person.teams.includes(team));
  return (
    <div className="grid gap-4 border-b border-line px-4 py-4 lg:px-0">
      <p className="text-[13px] leading-[18px] text-ink-2">
        A Counsellor’s limit counts their open cases in each team separately. Managers and Founders have no limit.
      </p>
      {data.founder ? <DefaultLimitForm capacity={data.capacity} /> : null}
      {data.teams.length ? (
        <div className="grid gap-3">
          <Field label="Team">
            {(control) => (
              <select
                value={team}
                onChange={(event) => {
                  setTeam(event.currentTarget.value);
                  setPicked([]);
                }}
                className={`${inputClass} crm-select`}
                {...control}
              >
                {data.teams.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {counsellors.length ? (
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Counsellors</legend>
              {counsellors.map((person) => {
                const membership = person.memberships.find((item) => item.team === team);
                return (
                  <label key={person.id} className="flex min-h-11 items-center gap-2.5 text-[14px] leading-5 text-ink lg:min-h-8">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--brand)]"
                      checked={picked.includes(person.id)}
                      onChange={(event) => setPicked(event.currentTarget.checked ? [...picked, person.id] : picked.filter((id) => id !== person.id))}
                    />
                    {person.name}
                    {membership ? <span className="text-[12px] leading-4 text-ink-3">{membership.openCases} open · {membership.effectiveLimit ?? "no"} limit</span> : null}
                  </label>
                );
              })}
            </fieldset>
          ) : (
            <p className="text-[13px] leading-[18px] text-ink-3">No Counsellors you can manage in this team.</p>
          )}
          {counsellors.length ? (
            <LimitEditor
              key={team + picked.join(",")}
              label={picked.length ? `Limit for the ${picked.length} chosen` : "Limit for every Counsellor in this team"}
              kind="default"
              limit={null}
              pending={busy === "bulk"}
              saveLabel="Apply"
              onSave={(kind, limit) =>
                void submit("bulk", setCounsellorLimits, picked.length ? { team, kind, limit, userIds: picked } : { team, kind, limit, scope: "all" }).then((ok) => {
                  if (ok) setPicked([]);
                })
              }
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function DefaultLimitForm({ capacity }: { capacity: number | null }) {
  const { busy, submit } = useSubmit();
  const [value, setValue] = useState(capacity == null ? "" : String(capacity));
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit("capacity", setAssociateCapacity, { capacity: value.trim() });
      }}
    >
      <Field label="CRM default: open cases per Counsellor in each team" hint="Leave empty for no default limit. Applies to everyone set to “CRM default”." className="min-w-0 flex-1">
        {(control) => <input type="number" min={0} inputMode="numeric" value={value} onChange={(event) => setValue(event.currentTarget.value)} className={inputClass} {...control} />}
      </Field>
      <Button type="submit" variant="secondary" pending={busy === "capacity"} disabled={value.trim() === (capacity == null ? "" : String(capacity))}>
        Save
      </Button>
    </form>
  );
}

function PersonPermissions({
  person,
  roleDefaults,
  founder,
  viewerPermissions,
}: {
  person: Person;
  roleDefaults: Partial<Record<PermissionKey, boolean>>;
  founder: boolean;
  viewerPermissions: PermissionKey[];
}) {
  const { busy, submit } = useSubmit();
  return (
    <fieldset className="grid gap-1">
      <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Permissions for {person.name}</legend>
      {!founder ? <p className="text-[12px] leading-4 text-ink-3">You can give only permissions you hold yourself.</p> : null}
      {PERMISSIONS.map((permission) => {
        const locked = roleLock(person.role, permission.key);
        const override = person.overrides[permission.key];
        const effective = person.effective[permission.key] === true;
        const value = override === undefined ? "role" : override ? "true" : "false";
        const mayGrant = founder || viewerPermissions.includes(permission.key);
        return (
          <div key={permission.key} className="flex min-h-11 items-center justify-between gap-3">
            <span className="min-w-0 text-[14px] leading-5">
              {permission.label}
              <span className={`ml-2 text-[12px] leading-4 font-medium ${effective ? "text-ok" : "text-ink-3"}`}>{effective ? "On" : "Off"}</span>
            </span>
            {locked !== null ? (
              <span className="inline-flex shrink-0 items-center gap-1 text-[12px] leading-4 text-ink-3">
                <Lock aria-hidden="true" className="h-3.5 w-3.5" />
                Fixed for {ROLE_LABEL[person.role]}
              </span>
            ) : (
              <select
                aria-label={`${permission.label} for ${person.name}`}
                value={value}
                disabled={busy !== ""}
                onChange={(event) => void submit(permission.key, setPermission, { scope: "user", userId: person.id, key: permission.key, value: event.currentTarget.value })}
                className={`${inputClass} crm-select w-auto shrink-0`}
              >
                <option value="role">Role default ({roleDefaults[permission.key] ? "on" : "off"})</option>
                <option value="true" disabled={!mayGrant}>
                  Allow
                </option>
                <option value="false">Don’t allow</option>
              </select>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

/* Role defaults --------------------------------------------------------------------------------------------- */

function RoleDefaults({ roleDefaults }: { roleDefaults: TeamAdminData["roleDefaults"] }) {
  const { busy, submit } = useSubmit();
  return (
    <div className="border-b border-line px-4 pb-4 lg:px-0">
      <p className="py-3 text-[13px] leading-[18px] text-ink-2">
        Founders always hold every permission. A lock means the answer is fixed for that role. A Founder can still give one person an extra permission under their name above.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-left text-[14px] leading-5">
          <thead>
            <tr className="text-[12px] leading-4 text-ink-3">
              <th scope="col" className="py-2 pr-3 font-medium">
                Permission
              </th>
              {CONFIGURABLE_ROLES.map((role) => (
                <th key={role} scope="col" className="w-36 py-2 font-medium">
                  {ROLE_LABEL[role]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {PERMISSIONS.map((permission) => (
              <tr key={permission.key}>
                <th scope="row" className="py-2 pr-3 font-normal">
                  {permission.label}
                </th>
                {CONFIGURABLE_ROLES.map((role) => {
                  const locked = roleLock(role, permission.key);
                  const on = locked ?? roleDefaults[role]?.[permission.key] === true;
                  return (
                    <td key={role} className="py-2">
                      {locked !== null ? (
                        <span className="inline-flex items-center gap-1 text-ink-3">
                          <Lock aria-hidden="true" className="h-3.5 w-3.5" />
                          {locked ? "Always" : "Never"}
                        </span>
                      ) : (
                        <label className="inline-flex min-h-11 items-center gap-2">
                          <input
                            type="checkbox"
                            className="h-4 w-4"
                            checked={on}
                            disabled={busy !== ""}
                            onChange={(event) => void submit(`${role}-${permission.key}`, setPermission, { scope: "role", role, key: permission.key, value: String(event.currentTarget.checked) })}
                          />
                          {on ? "On" : "Off"}
                        </label>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* Requests and history ------------------------------------------------------------------------------------ */

export function RequestList({ requests }: { requests: OwnershipRequest[] }) {
  if (requests.length === 0) return <p className="border-b border-line px-4 py-3 text-[13px] leading-[18px] text-ink-3 lg:px-0">No pending requests.</p>;
  return (
    <ul className="divide-y divide-line border-b border-line">
      {requests.map((request) => (
        <li key={request.id}>
          <Link href={`/admin/leads/${request.lead_id}`} className="block px-4 py-3 active:bg-rail lg:px-0 lg:hover:bg-rail">
            <p className="t-row truncate">{request.lead_name ?? "A case"}</p>
            <p className="text-[13px] leading-[18px] text-ink-2">
              {request.requested_by_name} asks to {request.kind === "release" ? "release it" : `hand it over${request.suggested_owner_name ? ` to ${request.suggested_owner_name}` : ""}`}: {reasonLabel(request.reason_code)}
              {request.reason_note ? ` — “${request.reason_note}”` : ""}
            </p>
            <p className="text-[12px] leading-4 text-ink-3">{formatIst(request.created_at)}</p>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function limitValue(raw: string): string {
  if (raw === "none") return "No limit";
  if (raw === "default") return "CRM default";
  return `${raw} open cases`;
}

/** How a stored value reads, for each kind of change. */
function historyValue(kind: string, raw: string | null): string {
  if (raw === null || raw === "") return "—";
  if (kind === "role_default" || kind === "user_override") return raw === "true" ? "Allowed" : raw === "false" ? "Not allowed" : raw === "role" ? "Role default" : raw === "unset" ? "Not set" : raw;
  if (kind === "user_active") return raw === "true" ? "Active" : raw === "false" ? "Deactivated" : raw;
  if (kind === "user_role") return ROLE_LABEL[raw as Role] ?? raw;
  if (kind === "capacity" || kind === "case_limit") return limitValue(raw);
  if (kind === "cases_moved") return raw === "pool" ? "The team’s unclaimed queue" : /^\d+$/.test(raw) ? `${raw} open cases` : "Another person";
  if (kind === "user_teams") return raw.replace(/[{}]/g, "").split(",").filter(Boolean).map((id) => TEAM_NAME[id] ?? id).join(", ") || "No workspace";
  return raw;
}

/** What changed, in words: the permission's name where there is one, otherwise the kind of change. */
function historySubject(item: TeamAdminData["history"][number]): { what: string; who: string | null } {
  const permission = PERMISSIONS.find((entry) => entry.key === item.permission_key)?.label ?? item.permission_key;
  const team = item.team_id ? TEAM_NAME[item.team_id] ?? item.team_id : null;
  if (item.change_kind === "role_default") return { what: `Permission: ${permission}`, who: `${ROLE_LABEL[item.target_role as Role] ?? item.target_role} role default` };
  if (item.change_kind === "user_override") return { what: `Permission: ${permission}`, who: item.target_name };
  if (item.change_kind.startsWith("invite_")) return { what: KIND_LABEL[item.change_kind] ?? item.change_kind, who: item.invitation_email ?? item.target_name };
  if (item.change_kind === "stage" || item.change_kind === "programme") return { what: `${KIND_LABEL[item.change_kind]}${team ? ` · ${team}` : ""}`, who: null };
  return { what: `${KIND_LABEL[item.change_kind] ?? item.change_kind}${team ? ` · ${team}` : ""}`, who: item.target_name };
}

function History({ history }: { history: TeamAdminData["history"] }) {
  if (history.length === 0) return <p className="px-4 py-3 text-[13px] leading-[18px] text-ink-3 lg:px-0">No changes yet.</p>;
  return (
    <ul className="divide-y divide-line border-b border-line">
      {history.map((item) => {
        const subject = historySubject(item);
        const showValues = !item.change_kind.startsWith("invite_") && item.change_kind !== "sessions_revoked" && item.change_kind !== "password_reset_sent";
        return (
          <li key={item.id} className="grid gap-1 px-4 py-3 text-[13px] leading-[18px] lg:px-0">
            <p className="text-ink">
              <span className="font-semibold">{subject.what}</span>
              {subject.who ? <span className="text-ink-2"> · {subject.who}</span> : null}
            </p>
            {showValues ? (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-ink-2">
                <dt className="text-ink-3">Previous</dt>
                <dd>{historyValue(item.change_kind, item.old_value)}</dd>
                <dt className="text-ink-3">New</dt>
                <dd className="font-medium text-ink">{historyValue(item.change_kind, item.new_value)}</dd>
              </dl>
            ) : item.target_role ? (
              <p className="text-ink-2">Role: {ROLE_LABEL[item.target_role as Role] ?? item.target_role}</p>
            ) : null}
            <p className="text-ink-3">
              By {item.actor_name} · <time dateTime={item.created_at}>{formatIst(item.created_at)}</time>
            </p>
          </li>
        );
      })}
    </ul>
  );
}
