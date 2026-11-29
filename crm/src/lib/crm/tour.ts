/*
 * The guided tour and the first-login checklist. Pure: no I/O, so the steps each person gets can be unit-tested.
 *
 * Steps are chosen from a person's EFFECTIVE permissions (role defaults plus overrides, as resolved by the database for
 * this request), not from the role name, so a manager given or denied a permission sees the matching steps. The tour only
 * moves between screens and points at controls: it never claims, contacts, logs a call, records a payment or invites.
 */
import type { PermissionKey, Role } from "@/lib/crm/access";

/** Raise when the tour changes enough that everyone should see it once more. */
export const TOUR_VERSION = 1;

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

export type TourInput = { role: Role; permissions: readonly PermissionKey[]; capacity: number };

/** Founder, manager or associate tour, decided by what the person may do rather than by the role label. */
export function tourKind(input: TourInput): "founder" | "manager" | "associate" {
  const has = (key: PermissionKey) => input.permissions.includes(key);
  if (has("admin.team")) return "founder";
  if (has("team.view_summary") || has("team.assign")) return "manager";
  return "associate";
}

const CLAIM_RACE = "If someone else claims it a moment before you, nothing changes for you: you’re told who has it and the lead stays with them.";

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
      body: "All is every lead you can see. Mine is only the ones you own. A lead you claim shows in your Mine, and stays in All for everyone who can see it.",
    },
  );
  add(
    kind === "associate" && {
      id: "scope",
      path: "/admin",
      anchor: "scope",
      title: "Mine",
      body: "Mine shows only the leads you own. All adds the unclaimed enquiries you’re allowed to pick up.",
    },
  );
  const capacityNote =
    kind === "associate" && !has("team.exceed_capacity")
      ? ` You can own up to ${input.capacity} open leads at a time; won and lost leads don’t count.`
      : "";
  add(
    has("leads.claim") && {
      id: "claim",
      path: "/admin",
      anchor: "claim",
      title: kind === "associate" && capacityNote ? `Claim, up to ${input.capacity} open leads` : "Claim",
      body: `Claim makes an unassigned lead yours, with its follow-ups. ${CLAIM_RACE}${kind === "founder" ? " A Founder can still open it, call and message either way." : ""}${capacityNote}`,
      fallback: `When a lead has no owner, Claim appears beside “Unassigned” on Today and Leads, and in the lead’s Owner row. ${CLAIM_RACE}${capacityNote}`,
    },
  );
  const reassignNote = has("team.assign")
    ? " To hand a lead to someone else, open it and use Change owner in its Owner row; a reason is required and recorded with who made the change."
    : "";
  add(
    kind === "founder" && {
      id: "leads",
      path: "/admin/leads",
      anchor: "search",
      title: "Every lead, in full",
      body: `Founders see every lead in full, whoever owns it: details, notes, history and payments. Search by name, phone or course.${reassignNote}`,
    },
  );
  add(
    kind === "manager" && {
      id: "leads",
      path: "/admin/leads",
      anchor: "search",
      title: "Your team’s leads",
      body: `${
        has("team.view_full")
          ? "Leads lists your team’s leads with full details. Search by name, phone or course."
          : "Leads lists your team’s leads with name, course, stage and owner. Phone numbers, notes and history stay with the owner."
      }${reassignNote.replace("To hand a lead to someone else", "To allocate or reassign a lead").replace("Change owner", "Assign or Change owner")}${has("team.assign") ? " Requests from the team arrive under Reassignment requests." : ""}`,
    },
  );
  add(
    kind === "manager" &&
      has("pool.view") && {
        id: "unclaimed",
        path: "/admin/leads",
        anchor: "view-unassigned",
        title: "Unclaimed enquiries",
        body: "Unassigned lists enquiries nobody owns yet. You see each one’s name and course, never its phone, notes or history, until it’s claimed or allocated.",
      },
  );
  add(
    kind === "associate" && {
      id: "find",
      path: "/admin/leads",
      anchor: "search",
      title: "Find a lead",
      body: `Search your leads by name, phone or course.${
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
        ? "Every follow-up on your leads is yours. Schedule one from the lead page after a call; it then shows here and on Today when it’s due."
        : "A lead’s pending follow-ups move with it: to you when you claim it, to the new owner when it’s reassigned.",
  });
  add(
    kind === "associate" && {
      id: "work",
      path: "/admin",
      anchor: null,
      title: "Log a call, then schedule the next one",
      body: `On a lead, Log call records what happened. “No answer” keeps the lead active and needs a follow-up: the next working day at 11 am is suggested, and you can pick another.${
        has("team.assign") ? "" : " To pass a lead to someone else or release it, ask from the lead page with a reason; a Founder or manager decides, and until then it stays yours."
      }`,
    },
  );
  add(
    has("admin.team") && {
      id: "invite",
      path: "/admin/settings/team",
      anchor: "invite",
      title: "Invite someone",
      body: "People join by invitation only. Choose their role, create the invitation, and send them the link yourself; they sign in once with that exact Google account. Nothing is sent from here during this tour.",
    },
  );
  add(
    has("admin.team") && {
      id: "permissions",
      path: "/admin/settings/team",
      anchor: "permissions",
      title: "Roles and permissions",
      body: "Role defaults apply to everyone with that role; open a person under People to change their own access. Founder permissions are locked on, and every change is recorded in Change history.",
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
      ? "You see “Founder” under your name, every lead in full, Claim on unassigned leads, and Team & Permissions in Settings."
      : kind === "manager"
        ? "You see “Sales Manager” under your name, your team’s leads, unclaimed enquiries by name and course, and Assign on a lead."
        : `You see “Sales Associate” under your name, your own leads under Mine, unclaimed enquiries by ID, and Claim (up to ${input.capacity} open leads).`;
  const firstTask =
    kind === "founder"
      ? "First task: on Today, claim one unassigned lead (or open one of yours) and schedule its next follow-up."
      : kind === "manager"
        ? "First task: open an unclaimed enquiry and allocate it to someone on your team."
        : "First task: claim one enquiry from Today and log your first call on it.";
  return [
    { id: "google", text: "Sign in with Google using the exact address your invitation was sent to. Another Google account is refused." },
    { id: "invite", text: "Open your invitation link once and accept it. After that you only need Google sign-in." },
    { id: "access", text: access },
    { id: "replay", text: "Replay the guided tour from Settings whenever you like." },
    { id: "first", text: firstTask },
  ];
}
