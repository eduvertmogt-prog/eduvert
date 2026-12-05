/**
 * One CSV cell. Text that a spreadsheet would treat as a formula (starting with =, +, -, @, a tab or a carriage return)
 * gets a leading apostrophe, so opening the file can never run something a website visitor typed (decision F13).
 * Plain numbers (including negative ones) are left as they are.
 */
export function csvCell(value: unknown): string {
  if (value == null) return "";
  let text = Array.isArray(value) ? value.join("; ") : String(value);
  const isNumber = typeof value === "number" || /^-?\d+(\.\d+)?$/.test(text);
  if (!isNumber && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(rows: unknown[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
