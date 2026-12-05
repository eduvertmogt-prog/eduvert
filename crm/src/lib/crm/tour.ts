/*
 * The guided tour and the first-login checklist. Pure: no I/O, so the steps each person gets can be unit-tested.
 *
 * Steps are chosen from a person's EFFECTIVE permissions (role defaults plus overrides, as resolved by the database for
 * this request), not from the role name, so a manager given or denied a permission sees the matching steps. The tour only
 * moves between screens and points at controls: it never claims, contacts, logs a call, records a payment or invites.
 */
import type { PermissionKey, Role } from "@/lib/crm/access";

/** Raise when the tour changes enough that everyone should see it once more. */
export const TOUR_VERSION = 2;

export type TourStep = {
  id: string;
  /** Screen the step belongs to. The tour navigates there first. */
  path: "/admin" | "/admin/leads" | "/admin/follow-ups" | "/admin/settings" | "/admin/settings/team";
  /** data-tour value of the real control to point at. null: a card in the middle of the screen. */
  anchor: string | null;
  title: string;
  body: string;
  /** Shown instead of pointing when the control isn't on screen (an empty queue, no unassigned lead). */
  fallback?: string;
};

/** capacity: the CRM-wide default case limit per team (null = no limit). */
export type TourInput = { role: Role; permissions: readonly PermissionKey[]; capacity: number | null };

/** Founder, Manager or Counsellor tour, decided by what the person may do rather than by the role label. */
export function tourKind(input: TourInput): "founder" | "manager" | "associate" {
  const has = (key: PermissionKey) => input.permissions.includes(key);
  if (has("admin.team")) return "founder";
  if (has("team.view_summary") || has("team.assign")) return "manager";
  return "associate";
}

const CLAIM_RACE = "If someone else claims it a moment before you, nothing changes for you: you’re told who has it and the case stays with them.";

export function tourSteps(input: TourInput): TourStep[] {
  const has = (key: PermissionKey) => input.permissions.includes(key);
  const kind = tourKind(input);
  const steps: TourStep[] = [];
  const add = (step: TourStep | false) => {
    if (step) steps.push(step);
  };

  add({
    id: "welcome",
    path: "/admin",
    anchor: null,
    title: "A quick tour",
    body: "About a minute. It only points things out: it won’t claim, call, message or change anything. Skip any time with Esc, and replay it from Settings.",
  });
  add({
    id: "today",
    path: "/admin",
    anchor: "queue",
    title: "Today",
    body:
      kind === "associate"
        ? "Your calls for today, most urgent first: overdue follow-ups, people who didn’t answer, enquiries not yet called."
        : "Everything that needs a call today, most urgent first. Each row shows its owner, with Call and WhatsApp beside it.",
    fallback: "Nothing needs a call right now. New enquiries and due follow-ups appear on Today as they arrive.",
  });
  add(
    kind !== "associate" && {
      id: "scope",
      path: "/admin",
      anchor: "scope",
      title: "All and Mine",
      body: "All is every case you can see. Mine is only the ones you own. A case you claim shows in your Mine, and stays in All for everyone who can see it.",
    },
  );
  add(
    kind === "associate" && {
      id: "scope",
      path: "/admin",
      anchor: "scope",
      title: "Mine",
      body: "Mine shows only the cases you own. All adds the unclaimed enquiries you’re allowed to pick up.",
    },
  );
  const capacityNote =
    kind === "associate" && !has("team.exceed_capacity") && input.capacity !== null
      ? ` Unless you have your own limit, you can own up to ${input.capacity} open cases in each team; enrolled and closed cases don’t count.`
      : "";
  add(
    has("leads.claim") && {
      id: "claim",
      path: "/admin",
      anchor: "claim",
      title: "Claim",
      body: `Claim makes an unclaimed enquiry yours, with its follow-ups. ${CLAIM_RACE}${kind === "founder" ? " A Founder can still open it, call and message either way." : ""}${capacityNote}`,
      fallback: `When a case has no owner, Claim appears beside “Unassigned” on Today and Leads, and in the case’s Owner row. ${CLAIM_RACE}${capacityNote}`,
    },
  );
  const reassignNote = has("team.assign")
    ? " To hand a case to someone else, open it and use Change owner in its Owner row; a reason is required and recorded with who made the change."
    : "";
  add(
    kind === "founder" && {
      id: "leads",
      path: "/admin/leads",
      anchor: "search",
      title: "Every case, in full",
      body: `Founders see every case in full, whoever owns it: details, notes, history and payments. Search by name, phone (including a parent’s) or course.${reassignNote}`,
    },
  );
  add(
    kind === "manager" && {
      id: "leads",
      path: "/admin/leads",
      anchor: "search",
      title: "Your team’s cases",
      body: `${
        has("team.edit")
          ? "Leads lists your team’s cases in full, and you can work on them: log calls, notes and fees. Everything you do is recorded under your name; the owner stays the same. Only a Founder works on a Founder’s case."
          : has("team.view_full")
            ? "Leads lists your team’s cases with full details. Search by name, phone or course."
            : "Leads lists your team’s cases with name, course, stage and owner. Phone numbers, notes and history stay with the owner."
      }${reassignNote.replace("To hand a case to someone else", "To allocate or reassign a case").replace("Change owner", "Assign or Change owner")}${has("team.assign") ? " Requests from the team arrive under Reassignment requests." : ""}`,
    },
  );
  add(
    kind === "manager" &&
      has("pool.view") && {
        id: "unclaimed",
        path: "/admin/leads",
        anchor: "view-unassigned",
        title: "Unclaimed enquiries",
        body: "Unassigned lists enquiries nobody owns yet, with each one’s name and course. Counsellors see only an enquiry ID until they claim.",
      },
  );
  add(
    kind === "associate" && {
      id: "find",
      path: "/admin/leads",
      anchor: "search",
      title: "Find a case",
      body: `Search your cases by name, phone or course.${
        has("pool.view")
          ? " An unclaimed enquiry is found by its exact phone number or enquiry ID; before you claim it you see its ID, the services asked for, where it came from and when."
          : ""
      }`,
    },
  );
  add({
    id: "follow-ups",
    path: "/admin/follow-ups",
    anchor: "nav-follow-ups",
    title: "Follow-ups belong to the owner",
    body:
      kind === "associate"
        ? "Every follow-up on your cases is yours. Schedule one from the case page after a call; it then shows here and on Today when it’s due."
        : "A case’s pending follow-ups move with it: to you when you claim it, to the new owner when it’s reassigned, back to the queue when it’s released. A new one goes to the owner unless you choose someone.",
  });
  add(
    kind === "associate" && {
      id: "work",
      path: "/admin",
      anchor: null,
      title: "Log a call, then schedule the next one",
      body: `On a case, Log call records what happened. “No answer” moves a Not Contacted case to Contact Attempted and needs a follow-up: the next working day at 11 am is suggested, and you can pick another.${
        has("team.assign") ? "" : " To pass a case to someone else or release it, ask from the case page with a reason; a Manager or Founder decides, and until then it stays yours."
      }`,
    },
  );
  add(
    (has("admin.team") || has("team.manage_counsellors")) && {
      id: "invite",
      path: "/admin/settings/team",
      anchor: "invite",
      title: has("admin.team") ? "Invite someone" : "Invite a Counsellor",
      body: `People join by invitation only.${has("admin.team") ? " Choose their role and workspaces" : " Choose their workspaces (your own teams)"} and send the invitation: they get an email with a link to choose their own password. Nothing is sent from here during this tour.`,
    },
  );
  add(
    has("admin.team") && {
      id: "permissions",
      path: "/admin/settings/team",
      anchor: "permissions",
      title: "Roles and permissions",
      body: "Role defaults apply to everyone with that role; open a person under People to change their own access or case limit. Founder permissions are locked on, and every change is recorded in Change history.",
    },
  );
  add({
    id: "replay",
    path: "/admin/settings",
    anchor: "replay",
    title: "That’s it",
    body: "Replay this tour any time from here. Your getting-started checklist is right below it.",
  });
  return steps;
}

export type ChecklistItem = { id: string; text: string };

/** First-login checklist, by the same tour kind. Static text: nothing here records progress or changes access. */
export function checklist(input: TourInput): ChecklistItem[] {
  const kind = tourKind(input);
  const access =
    kind === "founder"
      ? "You see “Founder” under your name, every case in full, Claim on unclaimed enquiries, and Team & Permissions and Stages and courses in Settings."
      : kind === "manager"
        ? "You see “Manager” under your name, your team’s cases, unclaimed enquiries by name and course, and Assign on a case."
        : `You see “Counsellor” under your name, your own cases under Mine, unclaimed enquiries by ID, and Claim${input.capacity === null ? "" : ` (up to ${input.capacity} open cases in each team, unless you have your own limit)`}.`;
  const firstTask =
    kind === "founder"
      ? "First task: on Today, claim one unclaimed enquiry (or open one of yours) and schedule its next follow-up."
      : kind === "manager"
        ? "First task: open an unclaimed enquiry and allocate it to someone on your team."
        : "First task: claim one enquiry from Today and log your first call on it.";
  return [
    { id: "sign-in", text: "Sign in with the email your invitation was sent to and the password you chose. Forgot it? Use “Forgot your password?” on the sign-in page." },
    { id: "invite", text: "Your invitation link works once. Nobody at EduVert will ever ask for your password." },
    { id: "access", text: access },
    { id: "replay", text: "Replay the guided tour from Settings whenever you like." },
    { id: "first", text: firstTask },
  ];
}
