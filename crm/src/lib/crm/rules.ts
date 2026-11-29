/*
 * Business rules shared by the server and the screens. Pure functions, no I/O, so they can be unit-tested.
 * The database enforces the same ownership rule inside every write statement; these helpers only decide
 * what a screen should offer and give the server the actor it passes to those statements.
 */

import type { PermissionKey, Role } from "./access.ts";

/** A signed-in person as the screens and server actions see them: role plus effective permissions, resolved by the database. */
export type PermissionHolder = { id: string; role: Role; permissions: readonly PermissionKey[] };

/** EduVert: the person works in more than one team (or all of them), so lists label each case's team. */
export function worksAcrossTeams(holder: { teams?: readonly string[] | null }): boolean {
  return holder.teams === null || (holder.teams?.length ?? 0) > 1;
}

export function can(holder: Pick<PermissionHolder, "permissions">, key: PermissionKey): boolean {
  return holder.permissions.includes(key);
}

/** Founders hold every permission; there may be more than one, each with identical authority. */
export function isFounder(profile: { role: string }): boolean {
  return profile.role === "founder";
}

/**
 * Who may change a lead: its owner, or someone holding team.edit (Founders always do). An unassigned lead has no owner,
 * so anyone else must claim it first. The database applies the same rule inside every write; this only decides what to offer.
 */
export function canEditLead(holder: Pick<PermissionHolder, "id" | "permissions">, assignedTo: string | null): boolean {
  if (assignedTo !== null && assignedTo === holder.id) return true;
  return can(holder, "team.edit");
}

/** The identity every ownership-checked write takes. Permission is decided in the database, never from a flag passed in. */
export type Actor = { id: string };

export function actorOf(profile: { id: string }): Actor {
  return { id: profile.id };
}

/** Only "No answer" must come with a follow-up time. */
export function followUpRequired(kind: string): boolean {
  return kind === "no_answer";
}

/**
 * The marker an undone stage change is saved with. It is not a note a person wrote, so the timeline recognises it and
 * says "undid the stage change (back to X)" instead of showing it. (Older rows saved it as "Undo".)
 */
export const UNDO_NOTE = "[undo]";

/** How long the Undo button stays on screen after a reversible action. */
export const UNDO_WINDOW_MS = 8000;

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The default follow-up time after an unanswered call: 11:00 India time on the next working day.
 * Monday to Saturday are working days; Sunday is skipped. Returned in the "YYYY-MM-DDTHH:mm" IST
 * format that the follow-up actions accept.
 */
export function nextWorkingDayDefault(now: Date): string {
  // Shift the instant so that its UTC fields read as the India wall clock, then step whole days.
  let day = new Date(Math.floor((now.getTime() + IST_OFFSET_MS) / DAY_MS) * DAY_MS + DAY_MS);
  if (day.getUTCDay() === 0) day = new Date(day.getTime() + DAY_MS);
  const year = String(day.getUTCFullYear()).padStart(4, "0");
  const month = String(day.getUTCMonth() + 1).padStart(2, "0");
  const date = String(day.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${date}T11:00`;
}
