"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Copy, Lock } from "lucide-react";
import { Button } from "@/components/admin/button";
import { Field, InputField, SelectField, inputClass } from "@/components/admin/field";
import { Sheet } from "@/components/admin/sheet";
import { useToast } from "@/components/admin/toast";
import { NeutralTag, OwnerAvatar, SectionLabel } from "@/components/admin/ui";
import { PERMISSIONS, ROLES, ROLE_LABEL, reasonLabel, roleLock, type PermissionKey, type Role } from "@/lib/crm/access";
import { inviteMember, revokeInvitation, setAssociateCapacity, setPermission, updateMember, type ActionResult, type InviteResult } from "@/lib/crm/actions";
import type { TeamAdminData } from "@/lib/db/admin";
import type { OwnershipRequest } from "@/lib/db/ownership";
import { formatIst } from "@/lib/crm/time";

const ROLE_OPTIONS = ROLES.map((role) => ({ value: role, label: ROLE_LABEL[role] }));
const CONFIGURABLE_ROLES: Role[] = ["sales_manager", "sales_associate"];
const KIND_LABEL: Record<string, string> = {
  role_default: "Role default",
  user_override: "Person's permission",
  user_role: "Role",
  user_active: "Access",
  user_name: "Name",
  capacity: "Associate capacity",
  invite_created: "Invitation created",
  invite_revoked: "Invitation withdrawn",
  invite_accepted: "Invitation accepted",
  user_teams: "Teams",
};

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

/** Settings → Team & Permissions. Founders only; every change is checked again and logged by the database. */
export function TeamPermissions({ data, requests, selfId }: { data: TeamAdminData; requests: OwnershipRequest[]; selfId: string }) {
  return (
    <div className="pb-6">
      <div data-tour="invite">
        <SectionLabel>Invite someone</SectionLabel>
        <InviteForm teams={data.teams} />
      </div>

      {data.invitations.length > 0 ? (
        <>
          <SectionLabel count={data.invitations.length}>Open invitations</SectionLabel>
          <Invitations invitations={data.invitations} teamNames={teamNames(data.teams)} />
        </>
      ) : null}

      <SectionLabel count={data.people.filter((person) => person.is_active).length}>People</SectionLabel>
      <ul data-tour="people" className="divide-y divide-line border-b border-line">
        {data.people
          .filter((person) => person.is_active)
          .map((person) => (
            <PersonRow key={person.id} person={person} self={person.id === selfId} roleDefaults={data.roleDefaults} teams={data.teams} />
          ))}
      </ul>

      {data.people.some((person) => !person.is_active) ? (
        <>
          <SectionLabel count={data.people.filter((person) => !person.is_active).length}>Deactivated</SectionLabel>
          <p className="px-4 pb-1 text-[13px] leading-[18px] text-ink-3 lg:px-0">These accounts have no CRM access. Their history is kept, and a Founder can reactivate them.</p>
          <ul className="divide-y divide-line border-b border-line">
            {data.people
              .filter((person) => !person.is_active)
              .map((person) => (
                <PersonRow key={person.id} person={person} self={person.id === selfId} roleDefaults={data.roleDefaults} teams={data.teams} />
              ))}
          </ul>
        </>
      ) : null}

      <div data-tour="permissions">
        <SectionLabel>Role defaults</SectionLabel>
        <RoleDefaults roleDefaults={data.roleDefaults} />
      </div>

      <SectionLabel>Claiming limit</SectionLabel>
      <CapacityForm capacity={data.capacity} />

      <SectionLabel count={requests.length}>Reassignment requests</SectionLabel>
      <RequestList requests={requests} />

      <SectionLabel>Change history</SectionLabel>
      <History history={data.history} />
    </div>
  );
}

/* Invitations ------------------------------------------------------------------------------------------- */

const inviteInitial: InviteResult = { ok: false, error: "" };

type Team = TeamAdminData["teams"][number];

function teamNames(teams: Team[]): Map<string, string> {
  return new Map(teams.map((team) => [team.id, team.name]));
}

function teamList(ids: string[], names: Map<string, string>): string {
  return ids.map((id) => names.get(id) ?? id).join(", ");
}

/**
 * EduVert: which teams' enquiries the person works on. Founders, and anyone given "All teams", see every team whatever is
 * ticked here. Checkboxes named "teams", read by the invite and member actions.
 */
function TeamChoices({ teams, value, onChange, disabled = false }: { teams: Team[]; value?: string[]; onChange?: (next: string[]) => void; disabled?: boolean }) {
  return (
    <fieldset className="grid gap-1.5" disabled={disabled}>
      <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Teams</legend>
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
      <p className="text-[12px] leading-4 text-ink-3">Founders see every team. Managers and counsellors see only the teams ticked here.</p>
    </fieldset>
  );
}

function InviteForm({ teams }: { teams: Team[] }) {
  const [state, action, pending] = useActionState(inviteMember, inviteInitial);
  const formRef = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [copiedLink, setCopiedLink] = useState("");
  const link = state.ok && state.link ? `${typeof window === "undefined" ? "" : window.location.origin}${state.link}` : "";
  const copied = link !== "" && copiedLink === link;
  useEffect(() => {
    if (state.ok) {
      formRef.current?.reset();
      router.refresh();
    }
  }, [state, router]);
  return (
    <form ref={formRef} action={action} aria-describedby={state.error ? "invite-error" : undefined} className="grid gap-4 border-b border-line px-4 py-4 lg:px-0">
      <InputField name="name" label="Name" required autoComplete="off" spellCheck={false} />
      <InputField name="email" type="email" label="Google account email" hint="They must sign in with exactly this Google account." required autoComplete="off" spellCheck={false} inputMode="email" autoCapitalize="none" />
      <SelectField name="role" label="Role" defaultValue="sales_associate" options={ROLE_OPTIONS} />
      <TeamChoices teams={teams} />
      {state.error ? (
        <p id="invite-error" role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-3 py-2 text-[14px] leading-5 text-danger">
          {state.error}
        </p>
      ) : null}
      {link ? (
        <div role="status" className="grid gap-2 rounded-lg border border-line bg-sidebar p-3 text-[13px] leading-[18px] text-ink-2">
          <p>
            Send this link to {state.email} yourself (for example on WhatsApp). It works once, for that Google account only, for 7 days. It won’t be shown again.
          </p>
          <div className="flex items-center gap-2">
            <input readOnly value={link} aria-label="Invitation link" className={`${inputClass} min-w-0 flex-1 font-mono text-[12px]`} onFocus={(event) => event.currentTarget.select()} />
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => setCopiedLink(link), () => setCopiedLink(""));
              }}
            >
              {copied ? <Check aria-hidden="true" className="h-4 w-4" /> : <Copy aria-hidden="true" className="h-4 w-4" />}
              {copied ? "Copied" : "Copy"}
            </Button>
          </div>
        </div>
      ) : null}
      <div>
        <Button type="submit" variant="primary" pending={pending}>
          Create invitation
        </Button>
      </div>
    </form>
  );
}

function Invitations({ invitations, teamNames: names }: { invitations: TeamAdminData["invitations"]; teamNames: Map<string, string> }) {
  const { busy, submit } = useSubmit();
  return (
    <ul className="divide-y divide-line border-b border-line">
      {invitations.map((invite) => (
        <li key={invite.id} className="flex min-h-[64px] items-center justify-between gap-3 px-4 py-2 lg:px-0">
          <div className="min-w-0">
            <p className="t-row truncate">
              {invite.name} · {ROLE_LABEL[invite.role]}
              {invite.teams.length ? <span className="font-normal text-ink-2"> · {teamList(invite.teams, names)}</span> : null}
            </p>
            <p className="truncate text-[13px] leading-[18px] text-ink-3">
              {invite.email} · {invite.state === "expired" ? "Expired" : `Expires ${formatIst(invite.expires_at, false)}`} · by {invite.created_by_name}
            </p>
          </div>
          <Button variant="quiet" pending={busy === invite.id} onClick={() => void submit(invite.id, revokeInvitation, { invitationId: invite.id })}>
            Withdraw
          </Button>
        </li>
      ))}
    </ul>
  );
}

/* People ---------------------------------------------------------------------------------------------- */

type Person = TeamAdminData["people"][number];

function PersonRow({ person, self, roleDefaults, teams }: { person: Person; self: boolean; roleDefaults: TeamAdminData["roleDefaults"]; teams: Team[] }) {
  const { busy, submit } = useSubmit();
  const [chosenTeams, setChosenTeams] = useState(person.teams);
  const names = teamNames(teams);
  const allTeams = person.role === "founder" || person.effective["teams.all"] === true;
  const teamsChanged = [...chosenTeams].sort().join(",") !== [...person.teams].sort().join(",");
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | "deactivate" | { role: Role }>(null);
  const [name, setName] = useState(person.name);
  const changeRole = (role: Role) => {
    if (role === person.role) return;
    // Making someone a Founder gives them every permission, including this screen: ask first. So does removing a Founder.
    if (role === "founder" || person.role === "founder") setConfirm({ role });
    else void submit("role", updateMember, { userId: person.id, field: "role", role });
  };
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
            {ROLE_LABEL[person.role]} · {allTeams ? "All teams" : person.teams.length ? teamList(person.teams, names) : "No team"} ·{" "}
            {person.is_active
              ? `${person.open_leads} open ${person.open_leads === 1 ? "lead" : "leads"}`
              : `No CRM access${person.deactivated_at ? ` since ${formatIst(person.deactivated_at, false)}` : ""}${person.open_leads ? ` · still owns ${person.open_leads} open ${person.open_leads === 1 ? "lead" : "leads"}` : ""}`}
          </p>
        </div>
        <Button variant="quiet" size="s" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? "Close" : "Manage"}
        </Button>
      </div>
      {open ? (
        <div className="mt-3 grid gap-4 border-t border-line pt-3">
          {self ? <p className="text-[13px] leading-[18px] text-ink-2">You can rename yourself. Your role, access and permissions can only be changed by the other Founder.</p> : null}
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
          {self ? null : (
            <>
              <Field label="Role">
                {(control) => (
                  <select value={person.role} onChange={(event) => changeRole(event.currentTarget.value as Role)} className={`${inputClass} crm-select`} disabled={busy !== ""} {...control}>
                    {ROLE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
              {person.role === "founder" ? null : (
                <div className="grid gap-2">
                  <TeamChoices teams={teams} value={chosenTeams} onChange={setChosenTeams} disabled={busy !== ""} />
                  <div>
                    <Button variant="secondary" pending={busy === "teams"} disabled={!teamsChanged} onClick={() => void submit("teams", updateMember, { userId: person.id, field: "teams", teams: chosenTeams })}>
                      Save teams
                    </Button>
                  </div>
                </div>
              )}
              {person.role === "founder" ? (
                <p className="text-[13px] leading-[18px] text-ink-2">Founders hold every permission and see every team. Nothing below can be changed for a Founder.</p>
              ) : (
                <PersonPermissions person={person} roleDefaults={roleDefaults[person.role] ?? {}} />
              )}
              <div className="flex flex-wrap gap-2">
                {person.is_active ? (
                  <Button variant="destructive" onClick={() => setConfirm("deactivate")}>
                    Deactivate
                  </Button>
                ) : (
                  <Button variant="secondary" pending={busy === "active"} onClick={() => void submit("active", updateMember, { userId: person.id, field: "active", active: "true" })}>
                    Reactivate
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
              onClick={() => {
                const target = confirm;
                if (!target) return;
                const fields: Record<string, string> = target === "deactivate" ? { userId: person.id, field: "active", active: "false" } : { userId: person.id, field: "role", role: target.role };
                void submit(target === "deactivate" ? "active" : "role", updateMember, fields).then(() => setConfirm(null));
              }}
            >
              {confirm === "deactivate" ? "Deactivate" : "Change role"}
            </Button>
          </div>
        }
      >
        <p className="text-[14px] leading-5 text-ink-2">
          {confirm === "deactivate"
            ? `${person.name} is signed out straight away, on every device. Their history stays, and their ${person.open_leads} open ${person.open_leads === 1 ? "lead stays" : "leads stay"} assigned to them until you move ${person.open_leads === 1 ? "it" : "them"}.`
            : confirm && confirm.role === "founder"
              ? `${person.name} will hold every permission, exactly like you: all leads in full, export, Meta settings, and this screen, including changing your account.`
              : `${person.name} will no longer be a Founder. At least one active Founder must remain.`}
        </p>
      </Sheet>
    </li>
  );
}

function PersonPermissions({ person, roleDefaults }: { person: Person; roleDefaults: Partial<Record<PermissionKey, boolean>> }) {
  const { busy, submit } = useSubmit();
  return (
    <fieldset className="grid gap-1">
      <legend className="mb-1 text-[13px] leading-[18px] font-semibold text-ink">Permissions for {person.name}</legend>
      {PERMISSIONS.map((permission) => {
        const locked = roleLock(person.role, permission.key);
        const override = person.overrides[permission.key];
        const effective = person.effective[permission.key] === true;
        const value = override === undefined ? "role" : override ? "true" : "false";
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
                <option value="true">Allow</option>
                <option value="false">Don’t allow</option>
              </select>
            )}
          </div>
        );
      })}
    </fieldset>
  );
}

/* Role defaults, capacity --------------------------------------------------------------------------------- */

function RoleDefaults({ roleDefaults }: { roleDefaults: TeamAdminData["roleDefaults"] }) {
  const { busy, submit } = useSubmit();
  return (
    <div className="border-b border-line px-4 pb-4 lg:px-0">
      <p className="py-3 text-[13px] leading-[18px] text-ink-2">Founders always hold every permission. A lock means the answer is fixed for that role and no setting can change it.</p>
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

function CapacityForm({ capacity }: { capacity: number }) {
  const { busy, submit } = useSubmit();
  const [value, setValue] = useState(String(capacity));
  return (
    <form
      className="flex items-end gap-2 border-b border-line px-4 py-4 lg:px-0"
      onSubmit={(event) => {
        event.preventDefault();
        void submit("capacity", setAssociateCapacity, { capacity: value });
      }}
    >
      <Field label="Open leads an associate can hold" hint="Leads in any stage except Won and Lost count. Founders and managers have no limit." className="min-w-0 flex-1">
        {(control) => <input type="number" min={1} max={500} inputMode="numeric" value={value} onChange={(event) => setValue(event.currentTarget.value)} className={inputClass} {...control} />}
      </Field>
      <Button type="submit" variant="secondary" pending={busy === "capacity"} disabled={value === String(capacity)}>
        Save
      </Button>
    </form>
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
            <p className="t-row truncate">{request.lead_name ?? "A lead"}</p>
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

/** How a stored value reads, for each kind of change. */
function historyValue(kind: string, raw: string | null): string {
  if (raw === null || raw === "") return "—";
  if (kind === "role_default" || kind === "user_override") return raw === "true" ? "Allowed" : raw === "false" ? "Not allowed" : raw === "role" ? "Role default" : raw === "unset" ? "Not set" : raw;
  if (kind === "user_active") return raw === "true" ? "Active" : raw === "false" ? "Deactivated" : raw;
  if (kind === "user_role") return ROLE_LABEL[raw as Role] ?? raw;
  if (kind === "capacity") return `${raw} open leads`;
  if (kind === "user_teams") return raw.replace(/[{}]/g, "").split(",").filter(Boolean).map((id) => (id === "dm" ? "Digital Marketing" : id === "sa" ? "Study Abroad" : id)).join(", ") || "No team";
  return raw;
}

/** What changed, in words: the permission's name where there is one, otherwise the kind of change. */
function historySubject(item: TeamAdminData["history"][number]): { what: string; who: string | null } {
  const permission = PERMISSIONS.find((entry) => entry.key === item.permission_key)?.label ?? item.permission_key;
  if (item.change_kind === "role_default") return { what: `Permission: ${permission}`, who: `${ROLE_LABEL[item.target_role as Role] ?? item.target_role} role default` };
  if (item.change_kind === "user_override") return { what: `Permission: ${permission}`, who: item.target_name };
  if (item.change_kind.startsWith("invite_")) return { what: KIND_LABEL[item.change_kind] ?? item.change_kind, who: item.invitation_email ?? item.target_name };
  return { what: KIND_LABEL[item.change_kind] ?? item.change_kind, who: item.target_name };
}

function History({ history }: { history: TeamAdminData["history"] }) {
  if (history.length === 0) return <p className="px-4 py-3 text-[13px] leading-[18px] text-ink-3 lg:px-0">No changes yet.</p>;
  return (
    <ul className="divide-y divide-line border-b border-line">
      {history.map((item) => {
        const subject = historySubject(item);
        const showValues = !item.change_kind.startsWith("invite_");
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
