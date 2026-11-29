/**
 * Phone numbers are stored in E.164 (+<country><number>). EduVert students and parents are often abroad, so any country
 * is accepted; Indian numbers are checked strictly because nearly all enquiries are Indian and typos there are common.
 * Shared by the website intake, the incoming-call lookup and display. No server imports: safe in client components.
 */

/** E.164, or null. Indian numbers may be typed as 10 digits, 0 + 10 digits or 91 + 10 digits; others need a leading +. */
export function normalisePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^[+\d\s().-]{7,24}$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) {
    if (digits.startsWith("91")) return /^91[6-9]\d{9}$/.test(digits) ? `+${digits}` : null;
    return /^[1-9]\d{6,14}$/.test(digits) ? `+${digits}` : null;
  }
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^0[6-9]\d{9}$/.test(digits)) return `+91${digits.slice(1)}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  return null;
}

/** "+91 98765 43210" for Indian numbers; other numbers as stored. */
export function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return value;
}
