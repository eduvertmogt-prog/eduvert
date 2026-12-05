/**
 * Phone numbers. One rule for both websites and the CRM (decision Q20): an Indian mobile number, 10 digits starting with
 * 6, 7, 8 or 9. It may be typed with +91, 91 or 0 in front, and with spaces, hyphens, dots or brackets. It is stored as
 * +91 followed by the 10 digits. Numbers from other countries are not accepted.
 * Shared by the website intake, staff entry, the incoming-call lookup, search and display. No server imports.
 */

export const PHONE_MESSAGE = "Enter a 10-digit Indian mobile number starting with 6, 7, 8 or 9.";

/** "+91XXXXXXXXXX", or null when the text is not an Indian mobile number. */
export function normalisePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^[+\d\s().-]{10,20}$/.test(trimmed)) return null;
  // A "+" may only introduce India's code (+91), optionally in brackets: "+91 98765 43210", "(+91) 98765 43210".
  if (trimmed.includes("+") && !/^\(?\s*\+\s*9\s*1/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  const match = /^(?:91|0)?([6-9]\d{9})$/.exec(digits);
  return match ? `+91${match[1]}` : null;
}

/** "+91 98765 43210" for Indian numbers; anything else as stored. */
export function formatPhone(value: string): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  return value;
}

/**
 * The digits to search stored numbers with (decision D29): "09876…", "+91 9876…" and "9876…" all search the same
 * national number. Null for fewer than 3 digits.
 */
export function phoneSearchDigits(term: string): string | null {
  let digits = term.replace(/\D/g, "");
  if (digits.length >= 11 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length >= 11 && digits.startsWith("0")) digits = digits.slice(1);
  else if (/^0[6-9]/.test(digits)) digits = digits.slice(1);
  return digits.length >= 3 ? digits : null;
}
