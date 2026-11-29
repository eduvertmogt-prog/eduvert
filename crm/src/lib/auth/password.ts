/**
 * The password rule, shared by the invitation page, the reset page, change-password and the server. Long passphrases are
 * encouraged; there are no composition rules. Pure: no I/O.
 */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

const COMMON = new Set([
  "password1234", "password12345", "123456789012", "qwertyuiop12", "letmein12345", "welcome12345", "iloveyou1234", "admin1234567",
  "eduvert12345", "eduvertcrm123", "changeme1234", "passw0rd1234", "1234567890ab", "abcdefghijkl", "aaaaaaaaaaaa",
]);

export function passwordProblem(password: string, email = ""): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters. A few unrelated words work well.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  const local = email.split("@")[0]?.toLowerCase() ?? "";
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return "That password is too easy to guess. Choose another.";
  if (local.length >= 4 && lower.includes(local)) return "Don't use your email address in your password.";
  return null;
}
