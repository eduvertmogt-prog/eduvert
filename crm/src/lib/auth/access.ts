/**
 * The only auth routes the CRM serves. Everything else Better Auth would expose (password sign-up and sign-in, account
 * linking and unlinking, user updates and deletion, session listing and revocation, token endpoints) is refused before
 * it reaches the library. Sign-in identity changes are an operator task in the database, not something a browser can do.
 */
const OPEN: ReadonlyArray<readonly [method: string, path: string]> = [
  ["POST", "sign-in/social"],
  ["GET", "callback/google"],
  ["GET", "get-session"],
  ["POST", "sign-out"],
  ["GET", "error"],
];

export function isOpenAuthRoute(method: string, path: readonly string[], localTestAuth = false): boolean {
  const joined = path.join("/");
  // LOCAL DEVELOPMENT ONLY: the fictional test-identity sign-in (see lib/auth/local-test.ts). Never open otherwise.
  if (localTestAuth && method.toUpperCase() === "POST" && joined === "local-test/sign-in") return true;
  return OPEN.some(([m, p]) => m === method.toUpperCase() && p === joined);
}

/**
 * Shape checks for the Google client settings, so a mis-pasted value (for example "Client secret: …" saved as the client ID)
 * disables sign-in instead of being sent to Google in the sign-in address. Values are never logged.
 */
export function googleClientProblem(clientId: string, clientSecret: string): string | null {
  if (!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) return "GOOGLE_CLIENT_ID is not a Google OAuth client ID";
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(clientSecret) || clientSecret === clientId) return "GOOGLE_CLIENT_SECRET is not a Google OAuth client secret";
  return null;
}
