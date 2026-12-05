/** Payment kinds and input checks (amounts in rupees, a bank or UPI reference). Pure: no I/O, safe in client components. */

/** One Token Deposit and one Complete Payment per case (decision Q28). */
export type PaymentKind = "token_deposit" | "complete_payment";

export const PAYMENT_KINDS: { value: PaymentKind; label: string }[] = [
  { value: "token_deposit", label: "Token Deposit" },
  { value: "complete_payment", label: "Complete Payment" },
];

export function paymentKindLabel(kind: string): string {
  return PAYMENT_KINDS.find((item) => item.value === kind)?.label ?? (kind === "deposit" ? "Deposit" : kind === "instalment" ? "Instalment" : "Payment");
}


export function parseInrAmount(raw: string): number | null {
  const text = raw.trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const value = Number(text);
  if (!Number.isFinite(value) || value <= 0 || value > 9_999_999_999.99) return null;
  return Math.round(value * 100) / 100;
}

export function paymentReference(raw: string): string | null {
  const text = raw.trim().replace(/\s+/g, "");
  return /^[A-Za-z0-9][A-Za-z0-9_.:/-]{1,79}$/.test(text) ? text : null;
}

/** "12.5%" of completed enquiries that were qualified, or null with none. */
export function qualificationRate(completed: number, qualified: number): string | null {
  if (completed <= 0) return null;
  const rate = Math.round((qualified / completed) * 1000) / 10;
  return `${rate}%`;
}
