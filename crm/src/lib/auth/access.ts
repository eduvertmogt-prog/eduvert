/**
 * The only auth routes the CRM serves: email and password sign-in, sign-out, reading the session, asking for a reset
 * link, setting a new password from that link, and changing one's own password. Everything else Better Auth could expose
 * (sign-up, social sign-in, account linking, user updates and deletion, session listing, token endpoints) is refused
 * before it reaches the library. Accounts are created only by accepting an invitation.
 */
const OPEN: ReadonlyArray<readonly [method: string, path: string]> = [
  ["POST", "sign-in/email"],
  ["GET", "get-session"],
  ["POST", "sign-out"],
  ["POST", "request-password-reset"],
  ["POST", "reset-password"],
  ["POST", "change-password"],
  ["GET", "error"],
];

export function isOpenAuthRoute(method: string, path: readonly string[], localTestAuth = false): boolean {
  const joined = path.join("/");
  // LOCAL DEVELOPMENT ONLY: the fictional test-identity sign-in (see lib/auth/local-test.ts). Never open otherwise.
  if (localTestAuth && method.toUpperCase() === "POST" && joined === "local-test/sign-in") return true;
  return OPEN.some(([m, p]) => m === method.toUpperCase() && p === joined);
}
