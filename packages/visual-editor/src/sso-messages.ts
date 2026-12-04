/**
 * Why a CRM sign-in came back without a session. Only these codes travel in the address (`/edit?sso_error=…`); the
 * words live here, so a link someone else made can't put its own text on the real sign-in page.
 */
export const SSO_ERRORS = {
  "not-set-up": "Sign-in through the CRM is not set up on this website.",
  "not-started-here": "That sign-in didn't start here. Try again.",
  "not-confirmed": "The CRM didn't confirm the sign-in. Try again.",
  "no-access": "Your CRM account has no access to this website's editor. Ask an editor admin to add your CRM email under Access.",
} as const

export type SsoError = keyof typeof SSO_ERRORS

export const ssoErrorMessage = (code: string | null) =>
  code ? (SSO_ERRORS[code as SsoError] ?? "Sign-in through the CRM didn't finish. Try again.") : ""
