export const CRM_TIME_ZONE = "Asia/Kolkata";
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

export function istDayRange(now = new Date(), offsetDays = 0): { start: Date; end: Date } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CRM_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);
  const startUtc = Date.UTC(year, month - 1, day + offsetDays) - IST_OFFSET_MS;
  return { start: new Date(startUtc), end: new Date(startUtc + 24 * 60 * 60 * 1000) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The India wall-clock fields of an instant. */
function istFields(date: Date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

function toDate(value: string | Date): Date {
  return value instanceof Date ? value : new Date(value);
}

/*
 * One way to write a time and a date, everywhere in the CRM (rows, follow-ups, lead detail, pickers, tables):
 *   clock  "5 pm", "5:07 pm", "12 am"      12-hour, minutes only when they are not zero
 *   day    "Thu 14 Nov"                    plus the year ("Thu 14 Nov 2025") only when it is not the current year
 *   both   "Thu 14 Nov, 5 pm"
 */
export function istClock(value: string | Date): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  const { hour, minute } = istFields(date);
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}${minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`} ${hour < 12 ? "am" : "pm"}`;
}

export function istWeekday(value: string | Date): string {
  return WEEKDAYS[istFields(toDate(value)).weekday];
}

export function istDay(value: string | Date, now: Date = new Date()): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "";
  const { year, month, day, weekday } = istFields(date);
  const sameYear = year === istFields(now).year;
  return `${WEEKDAYS[weekday]} ${day} ${MONTHS[month]}${sameYear ? "" : ` ${year}`}`;
}

export function formatIst(value: string | Date | null | undefined, withTime = true, now: Date = new Date()): string {
  if (!value) return "—";
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return "—";
  return withTime ? `${istDay(date, now)}, ${istClock(date)}` : istDay(date, now);
}

export function istDateBound(value: string, end = false): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const start = Date.UTC(year, month - 1, day) - IST_OFFSET_MS;
  return new Date(end ? start + 24 * 60 * 60 * 1000 - 1 : start).toISOString();
}

export function istLocalToUtc(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
  if (!match) return null;
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5])) - IST_OFFSET_MS;
  const date = new Date(utc);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function daysSince(value: string | null | undefined, now = new Date()): number | null {
  if (!value) return null;
  const then = istDayRange(new Date(value)).start.getTime();
  const today = istDayRange(now).start.getTime();
  return Math.max(0, Math.round((today - then) / (24 * 60 * 60 * 1000)));
}
