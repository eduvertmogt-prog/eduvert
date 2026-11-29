/**
 * Messages for `/admin/login?error=<code>`, which the auth service sets when a Google sign-in fails after Google
 * returns. Only known codes get a specific message; the raw value is never shown, and no message names an account.
 */
export type LoginNotice = { notice: string; remedy: string };

const CONTACT = "If it keeps happening, ask a Founder for help.";

const BY_CODE: Record<string, LoginNotice> = {
  // An existing CRM sign-in already uses this Google account's email but isn't connected to Google.
  account_not_linked: {
    notice: "This Google account isn’t connected to a CRM sign-in yet.",
    remedy: `Sign in with the Google account you usually use for the CRM. If you’re moving to a different Google account, a Founder has to finish that change first. ${CONTACT}`,
  },
  unable_to_link_account: {
    notice: "This Google account couldn’t be connected to a CRM sign-in.",
    remedy: `Sign in with the Google account you usually use for the CRM. ${CONTACT}`,
  },
  account_already_linked_to_different_user: {
    notice: "This Google account is already connected to a different CRM sign-in.",
    remedy: `Sign in with the Google account you usually use for the CRM. ${CONTACT}`,
  },
  email_not_verified: {
    notice: "Google hasn’t confirmed this account’s email address.",
    remedy: `Use a Google account with a confirmed email address. ${CONTACT}`,
  },
  email_not_found: {
    notice: "Google didn’t share an email address for this account.",
    remedy: `Try again and allow Google to share your email address. ${CONTACT}`,
  },
  access_denied: {
    notice: "Google sign-in was cancelled.",
    remedy: "Choose Continue with Google when you’re ready.",
  },
  signup_disabled: {
    notice: "This Google account doesn’t have access to the CRM.",
    remedy: "Access is by invitation from a Founder. If you were invited, open your invitation link and sign in with the invited Google account.",
  },
  // A new sign-in identity is created only for an email that holds an open invitation.
  not_invited: {
    notice: "This Google account doesn’t have access to the CRM.",
    remedy: "Access is by invitation from a Founder. If you were invited, open your invitation link and sign in with the invited Google account.",
  },
  // The sign-in was started in another tab or browser, or took longer than ten minutes.
  state_mismatch: {
    notice: "Google sign-in didn’t finish.",
    remedy: `Start again from this page and finish in the same browser tab. ${CONTACT}`,
  },
  state_not_found: {
    notice: "Google sign-in didn’t finish.",
    remedy: `Start again from this page and finish in the same browser tab. ${CONTACT}`,
  },
  please_restart_the_process: {
    notice: "Google sign-in didn’t finish.",
    remedy: `Start again from this page and finish in the same browser tab. ${CONTACT}`,
  },
};

const FALLBACK: LoginNotice = {
  notice: "Google sign-in didn’t finish.",
  remedy: `Try again. ${CONTACT}`,
};

export function loginErrorNotice(code: string | undefined): LoginNotice | null {
  if (!code) return null;
  return Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : FALLBACK;
}
