import { CRM_TIME_ZONE, formatIst, istClock, istDay, istDayRange, istWeekday } from "@/lib/crm/time";

/* Display helpers shared by the CRM screens. Pure functions so they can be unit-tested. */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type Tone = "neutral" | "accent" | "ok" | "warn" | "danger";

/** Compact elapsed time: "now", "12m", "3h", "2d", "5w". */
export function relativeAge(iso: string | null | undefined, now: Date): string {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.max(0, now.getTime() - then);
  if (diff < MINUTE) return "now";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)}m`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)}h`;
  if (diff < 14 * DAY) return `${Math.floor(diff / DAY)}d`;
  return `${Math.floor(diff / (7 * DAY))}w`;
}

/** "3h ago", or "just now" for the first minute (relativeAge says "now", which reads badly before "ago"). */
export function ago(iso: string | null | undefined, now: Date): string {
  const age = relativeAge(iso, now);
  if (!age) return "";
  return age === "now" ? "just now" : `${age} ago`;
}

function istParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: CRM_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute") };
}

/** Kept under their old names; both now use the one formatter in time.ts. */
export const istTime = (iso: string): string => istClock(iso);
export const istShortDate = (iso: string): string => istDay(iso);

/** Calendar-day distance in IST: 0 today, 1 tomorrow, -1 yesterday. */
export function istDayOffset(iso: string, now: Date): number {
  const target = istDayRange(new Date(iso)).start.getTime();
  const today = istDayRange(now).start.getTime();
  return Math.round((target - today) / DAY);
}

/** Follow-up due label. Overdue items say how late they are. */
export function dueLabel(iso: string, now: Date): { text: string; tone: Tone } {
  const due = new Date(iso).getTime();
  if (Number.isNaN(due)) return { text: "", tone: "neutral" };
  const offset = istDayOffset(iso, now);
  if (due < now.getTime()) {
    const late = now.getTime() - due;
    if (offset === 0) return { text: `Overdue · ${istTime(iso)}`, tone: "danger" };
    const days = Math.max(1, Math.round(late / DAY));
    return { text: `Overdue ${days}d (${istDay(iso, now)})`, tone: "danger" };
  }
  if (offset === 0) return { text: `Today ${istTime(iso)}`, tone: "warn" };
  if (offset === 1) return { text: `Tomorrow ${istTime(iso)}`, tone: "neutral" };
  return { text: `${istDay(iso, now)}, ${istClock(iso)}`, tone: "neutral" };
}

/**
 * The follow-up due time in as few characters as a list row can spare: "Overdue 1d", "Overdue 5 pm", "Today 5 pm",
 * "Tomorrow 11 am", "18 Nov 11:00". Overdue is danger, today is warn, anything later is neutral.
 */
export function dueShort(iso: string, now: Date): { text: string; tone: Tone } {
  const due = new Date(iso).getTime();
  if (Number.isNaN(due)) return { text: "", tone: "neutral" };
  const offset = istDayOffset(iso, now);
  if (due < now.getTime()) {
    if (offset === 0) return { text: `Overdue ${istClock(iso)}`, tone: "danger" };
    return { text: `Overdue ${Math.max(1, Math.round((now.getTime() - due) / DAY))}d`, tone: "danger" };
  }
  if (offset === 0) return { text: `Today ${istClock(iso)}`, tone: "warn" };
  if (offset === 1) return { text: `Tomorrow ${istClock(iso)}`, tone: "neutral" };
  return { text: `${istDay(iso, now)} ${istClock(iso)}`, tone: "neutral" };
}

/** True when a follow-up is overdue or due today (India time): the point where calling the lead normally finishes it. */
export function dueByToday(iso: string, now: Date): boolean {
  const due = new Date(iso).getTime();
  return !Number.isNaN(due) && istDayOffset(iso, now) <= 0;
}

/** "just now", "5 minutes ago", "3 hours ago", "1 day ago", "2 weeks ago": the spelled-out age for sentences. */
export function longAgo(iso: string, now: Date): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.max(0, now.getTime() - then);
  const unit = (count: number, name: string) => `${count} ${name}${count === 1 ? "" : "s"} ago`;
  if (diff < MINUTE) return "just now";
  if (diff < HOUR) return unit(Math.floor(diff / MINUTE), "minute");
  if (diff < DAY) return unit(Math.floor(diff / HOUR), "hour");
  if (diff < 14 * DAY) return unit(Math.floor(diff / DAY), "day");
  return unit(Math.floor(diff / (7 * DAY)), "week");
}

/** A full sentence for the Move sheet: "Was due Tue 10 Nov, 11 am (1d ago)" or "Due Thu 12 Nov, 11 am". */
export function dueSentence(iso: string, now: Date): string {
  const when = formatIst(iso, true, now);
  return new Date(iso).getTime() < now.getTime() ? `Was due ${when} (${longAgo(iso, now)})` : `Due ${when}`;
}

/** "YYYY-MM-DDTHH:mm" in IST, the format the follow-up actions accept. */
export function istLocalInput(date: Date): string {
  const p = istParts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** IST wall-clock time on a day offset from today, as an instant. */
function istAt(now: Date, dayOffset: number, hour: number, minute = 0): Date {
  const start = istDayRange(now, dayOffset).start.getTime();
  return new Date(start + hour * HOUR + minute * MINUTE);
}

export type FollowPreset = { id: string; label: string; value: string };

/** Quick follow-up choices. Business hours, IST. */
export function followUpPresets(now: Date): FollowPreset[] {
  const presets: FollowPreset[] = [];
  const istHour = Number(istParts(now).hour);
  if (istHour < 9) {
    presets.push({ id: "later", label: "Today 11 am", value: istLocalInput(istAt(now, 0, 11)) });
  } else {
    // Two hours out, on the hour, if that still falls inside the working day (by 7 pm IST).
    const istShift = (5 * 60 + 30) * MINUTE;
    const later = new Date(Math.ceil((now.getTime() + 2 * HOUR + istShift) / HOUR) * HOUR - istShift);
    if (istDayOffset(later.toISOString(), now) === 0 && Number(istParts(later).hour) <= 19) {
      presets.push({ id: "later", label: `Today ${istClock(later)}`, value: istLocalInput(later) });
    }
  }
  presets.push({ id: "tomorrow", label: "Tomorrow 11 am", value: istLocalInput(istAt(now, 1, 11)) });
  presets.push({ id: "3days", label: `${istWeekday(istAt(now, 3, 11))} 11 am`, value: istLocalInput(istAt(now, 3, 11)) });
  presets.push({ id: "week", label: "In 1 week", value: istLocalInput(istAt(now, 7, 11)) });
  return presets;
}

export function istTodayDate(now: Date): string {
  const p = istParts(now);
  return `${p.year}-${p.month}-${p.day}`;
}

/** Every enquiry is to be called within 24 hours (the Digital Marketing site promises it), nights and weekends included. */
export const RESPONSE_HOURS = 24;
/** The alert starts this many hours before the deadline (decision Q26). */
export const RESPONSE_WARNING_HOURS = 6;

/**
 * Where a not-yet-called enquiry stands against the 24-hour promise: still in time, due soon (an alert before the deadline)
 * or missed. `hoursLeft` is rounded up, so "due within 1h" never reads as zero.
 */
export function responseDeadline(receivedIso: string, now: Date): { state: "ok" | "soon" | "missed"; hoursLeft: number } {
  const received = new Date(receivedIso).getTime();
  if (Number.isNaN(received)) return { state: "ok", hoursLeft: RESPONSE_HOURS };
  const left = received + RESPONSE_HOURS * HOUR - now.getTime();
  if (left <= 0) return { state: "missed", hoursLeft: 0 };
  return { state: left <= RESPONSE_WARNING_HOURS * HOUR ? "soon" : "ok", hoursLeft: Math.max(1, Math.ceil(left / HOUR)) };
}

/** Now as the IST "YYYY-MM-DDTHH:mm" a datetime-local field uses. */
export function istNowLocal(now: Date = new Date()): string {
  const p = istParts(now);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** A chosen follow-up time ("YYYY-MM-DDTHH:mm", IST) that is already in the past (decision D23; the server checks again). */
export function isPastIst(value: string, now: Date = new Date()): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) && value < istNowLocal(now);
}
