import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";
import { databaseUrl } from "@/lib/db/client";
import { isLocalDatabaseUrl, localTestAuthEnabled } from "@/lib/db/local";
import { localTestSignIn } from "@/lib/auth/local-test";
import { googleClientProblem } from "@/lib/auth/access";
export { isOpenAuthRoute } from "@/lib/auth/access";

/**
 * Sign-in runs inside the CRM (Better Auth, pinned in package.json) on the CRM's own domain. The browser only ever talks to
 * this site and to Google: Google returns to `${BETTER_AUTH_URL}/api/auth/callback/google`, and auth data lives in the CRM
 * database (auth_user, auth_session, auth_account, auth_verification, auth_rate_limit; migration 0011).
 *
 * What is deliberately not here: email and password, account linking, the admin plugin, user self-service (update, delete,
 * change email). Only the routes in isOpenAuthRoute() are reachable, and a new sign-in identity can only be created for an
 * email that holds an open invitation (see `databaseHooks.user.create.before`).
 */
export type AuthEnv = { baseUrl: string; secret: string; googleClientId: string; googleClientSecret: string };

export function authEnv(): AuthEnv | null {
  const baseUrl = process.env.BETTER_AUTH_URL?.trim();
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!baseUrl || !secret || secret.length < 32 || !googleClientId || !googleClientSecret) return null;
  const problem = googleClientProblem(googleClientId, googleClientSecret);
  if (problem) {
    console.error(`CRM sign-in disabled: ${problem}`);
    return null;
  }
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost") return null;
  } catch {
    return null;
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), secret, googleClientId, googleClientSecret };
}

export function crmConfigured(): boolean {
  return databaseUrl() !== null && authEnv() !== null;
}

/** The one method the invitation and session checks need, shared by the Neon and node-postgres pools. */
type QueryPool = { query: (text: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

/** True when the email has an invitation that can still be accepted. The acceptance itself rechecks everything. */
async function hasOpenInvitation(pool: QueryPool, email: string): Promise<boolean> {
  const { rows } = await pool.query(
    `select 1 from crm_invitations where email = lower(btrim($1)) and accepted_at is null and revoked_at is null and expires_at > now() limit 1`,
    [email],
  );
  return rows.length > 0;
}

/** Active CRM member, or no CRM profile yet and an open invitation for the identity's email. */
async function mayHaveSession(pool: QueryPool, userId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return false;
  const { rows } = await pool.query(
    `select exists (select 1 from profiles p where p.id = $1::uuid and p.is_active)
         or (not exists (select 1 from profiles p where p.id = $1::uuid)
             and exists (select 1 from auth_user u join crm_invitations i on i.email = lower(btrim(u.email))
                         where u.id = $1::uuid and i.accepted_at is null and i.revoked_at is null and i.expires_at > now())) as ok`,
    [userId],
  );
  return rows[0]?.ok === true;
}

/** Neon's WebSocket pool for deployed databases; node-postgres for a database on this machine (local development). */
function authPool(url: string): Pool | PgPool {
  if (isLocalDatabaseUrl(url)) return new PgPool({ connectionString: url, max: 5 });
  if (!globalThis.WebSocket) throw new Error("WebSocket is required for the database pool");
  neonConfig.webSocketConstructor = globalThis.WebSocket;
  return new Pool({ connectionString: url, max: 5 });
}

function createAuth(env: AuthEnv, url: string) {
  const pool = authPool(url);
  return betterAuth({
    appName: "EduVert CRM",
    baseURL: env.baseUrl,
    basePath: "/api/auth",
    secret: env.secret,
    trustedOrigins: [new URL(env.baseUrl).origin],
    database: pool as Pool,
    user: { modelName: "auth_user" },
    session: {
      modelName: "auth_session",
      // No cookie cache: every request checks the session row, so signing out or a revoked session ends access at once.
      cookieCache: { enabled: false },
    },
    account: {
      modelName: "auth_account",
      // The CRM never calls Google on anyone's behalf, so provider tokens are not kept (see databaseHooks.account).
      accountLinking: { enabled: false, disableImplicitLinking: true },
    },
    verification: { modelName: "auth_verification" },
    rateLimit: { enabled: true, storage: "database", modelName: "auth_rate_limit" },
    emailAndPassword: { enabled: false },
    socialProviders: {
      google: {
        clientId: env.googleClientId,
        clientSecret: env.googleClientSecret,
        prompt: "select_account",
      },
    },
    advanced: {
      database: { generateId: "uuid" },
      useSecureCookies: new URL(env.baseUrl).protocol === "https:",
      cookiePrefix: "eduvert",
    },
    databaseHooks: {
      user: {
        create: {
          // A new sign-in identity only for a verified email that holds an open invitation. Existing identities sign in as before.
          before: async (user) => {
            const email = String(user.email ?? "").trim().toLowerCase();
            if (!email || user.emailVerified !== true || !(await hasOpenInvitation(pool, email))) {
              throw new APIError("FORBIDDEN", { code: "not_invited", message: "This Google account has no open invitation." });
            }
            return { data: { ...user, email } };
          },
        },
        update: {
          // Nothing in the CRM changes a sign-in email; refuse it at the source as well.
          before: async (data) => {
            const rest = { ...data };
            delete rest.email;
            delete rest.emailVerified;
            return { data: rest };
          },
        },
      },
      session: {
        create: {
          // A session only for someone who can use the CRM: an active CRM member, or a person with no CRM profile yet who
          // holds an open invitation (they need to be signed in to press Join). A deactivated member, or a stray identity
          // without an invitation, is refused here, before any session exists. The CRM checks the profile on every request too.
          before: async (session) => {
            if (!(await mayHaveSession(pool, String(session.userId ?? "")))) {
              throw new APIError("FORBIDDEN", { code: "not_invited", message: "This Google account has no CRM access." });
            }
            return { data: session };
          },
        },
      },
      account: {
        create: { before: async (account) => ({ data: { ...account, accessToken: null, refreshToken: null, idToken: null } }) },
        update: { before: async (account) => ({ data: { ...account, accessToken: null, refreshToken: null, idToken: null } }) },
      },
    },
    plugins: [nextCookies(), ...(localTestAuthEnabled() ? [localTestSignIn()] : [])],
  });
}

type Auth = ReturnType<typeof createAuth>;
let cached: { key: string; auth: Auth } | null = null;

export function crmAuth(): Auth | null {
  const env = authEnv();
  const url = databaseUrl();
  if (!env || !url) return null;
  const key = `${env.baseUrl}|${env.secret}|${env.googleClientId}|${url}`;
  if (!cached || cached.key !== key) cached = { key, auth: createAuth(env, url) };
  return cached.auth;
}
