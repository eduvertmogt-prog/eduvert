import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";

/**
 * LOCAL DEVELOPMENT ONLY. Signs in as a seeded, fictional CRM member without a password, so workflows can be checked on a
 * laptop. Added to Better Auth only when localTestAuthEnabled() holds (explicit flag, not production, local database,
 * localhost address), and its route is reachable only under the same condition (isOpenAuthRoute).
 *
 * The dev server must listen on loopback only (npm run dev:local binds 127.0.0.1); the Host check below is a second,
 * weaker guard against a request that reached it from another machine.
 *
 * It does not bypass the CRM's rules: the session is created through Better Auth's own adapter, so the
 * session.create hook still refuses anyone who is not an active CRM member, and every page still loads the profile,
 * role and permissions from the database.
 */
export const LOCAL_TEST_SIGN_IN_PATH = "/local-test/sign-in";

export function localTestSignIn(): BetterAuthPlugin {
  return {
    id: "eduvert-local-test-sign-in",
    endpoints: {
      localTestSignIn: createAuthEndpoint(LOCAL_TEST_SIGN_IN_PATH, { method: "POST" }, async (ctx) => {
        if (!isLoopbackHost(ctx.request?.headers.get("host") ?? "")) throw new APIError("FORBIDDEN", { message: "Local test sign-in works on localhost only." });
        const email = String((ctx.body as { email?: unknown } | undefined)?.email ?? "").trim().toLowerCase();
        if (!/^[^\s@]+@eduvert\.test$/.test(email)) throw new APIError("BAD_REQUEST", { message: "Test identities use @eduvert.test addresses." });
        const found = await ctx.context.internalAdapter.findUserByEmail(email);
        if (!found?.user) throw new APIError("NOT_FOUND", { message: "No such test identity." });
        const session = await ctx.context.internalAdapter.createSession(found.user.id);
        if (!session) throw new APIError("FORBIDDEN", { message: "This test identity has no CRM access." });
        await setSessionCookie(ctx, { session, user: found.user });
        return ctx.json({ ok: true });
      }),
    },
  };
}

/** localhost, 127.0.0.1 or [::1], with or without a port. */
export function isLoopbackHost(host: string): boolean {
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(host.trim());
}
