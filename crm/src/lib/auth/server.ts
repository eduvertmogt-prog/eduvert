import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { Pool, neonConfig } from "@neondatabase/serverless";
import { Pool as PgPool } from "pg";
import { databaseUrl } from "@/lib/db/client";
import { isLocalDatabaseUrl, localTestAuthEnabled } from "@/lib/db/local";
import { localTestSignIn } from "@/lib/auth/local-test";
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from "@/lib/auth/password";
import { passwordResetMail, sendMail } from "@/lib/email/mail";
export { isOpenAuthRoute } from "@/lib/auth/access";

/**
 * Sign-in runs inside the CRM (Better Auth, pinned in package.json) on the CRM's own domain: invite-only email and
 * password. Auth data lives in the CRM database (auth_user, auth_session, auth_account, auth_verification, auth_rate_limit).
 *
 * - No public sign-up: Better Auth's sign-up is disabled and its route is closed (isOpenAuthRoute). A sign-in identity is
 *   created only by accepting an emailed invitation (crm_accept_invitation_password), with a password the person chooses.
 * - Reset links are emailed, work once, expire after an hour, are stored hashed, and sign the person out everywhere.
 * - Attempts are limited per IP (Better Auth, stored in the database so every Worker instance shares it) and per account
 *   (crm_auth_throttle: 5 sign-in attempts per 15 minutes, then a 15-minute wait; 3 reset emails per hour).
 * - A session is created only for an active CRM member. Disabling a member deletes their sessions (trigger on profiles).
 */
export type AuthEnv = { baseUrl: string; secret: string };

export const RESET_MINUTES = 60;

export function authEnv(): AuthEnv | null {
  const baseUrl = process.env.BETTER_AUTH_URL?.trim();
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!baseUrl || !secret || secret.length < 32) return null;
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost") return null;
  } catch {
    return null;
  }
  return { baseUrl: baseUrl.replace(/\/+$/, ""), secret };
}

export function crmConfigured(): boolean {
  return databaseUrl() !== null && authEnv() !== null;
}

/**
 * A per-instance marker: only the CRM's own server code can mark a reset request as sent by an admin. Created on first
 * use, because a Cloudflare Worker may not generate random values while its code is loading.
 */
let resetMarker = "";
export function adminResetMarker(): string {
  if (!resetMarker) resetMarker = crypto.randomUUID();
  return resetMarker;
}

/** Throttle key for an email address: a SHA-256 of it, so the table never holds the address. */
export async function throttleKey(kind: "signin" | "reset", email: unknown): Promise<string> {
  const normal = String(email ?? "").trim().toLowerCase();
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(normal));
  return `${kind}:${Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The one method the invitation and session checks need, shared by the Neon and node-postgres pools. */
type QueryPool = { query: (text: string, params: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> };

/** Only an active CRM member may hold a session. */
async function mayHaveSession(pool: QueryPool, userId: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(userId)) return false;
  const { rows } = await pool.query(`select exists (select 1 from profiles p where p.id = $1::uuid and p.is_active) as ok`, [userId]);
  return rows[0]?.ok === true;
}

/** Neon's WebSocket pool for deployed databases; node-postgres for a database on this machine (local development). */
function authPool(url: string): Pool | PgPool {
  if (isLocalDatabaseUrl(url)) return new PgPool({ connectionString: url, max: 5 });
  if (!globalThis.WebSocket) throw new Error("WebSocket is required for the database pool");
  neonConfig.webSocketConstructor = globalThis.WebSocket;
  // In a Worker the pool belongs to one request: close idle connections after a second (the default is 10 s), so the
  // Worker does not stay alive holding a database connection long after the reply has gone.
  return new Pool({ connectionString: url, max: 5, ...(runningInWorker() ? { idleTimeoutMillis: 1_000 } : {}) });
}

function runningInWorker(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";
}

function createAuth(env: AuthEnv, url: string) {
  const pool = authPool(url);
  const local = new URL(env.baseUrl).hostname === "localhost";
  const sql = (text: string, params: unknown[]) => (pool as QueryPool).query(text, params);
  return betterAuth({
    appName: "EduVert CRM",
    baseURL: env.baseUrl,
    basePath: "/api/auth",
    secret: env.secret,
    trustedOrigins: [new URL(env.baseUrl).origin],
    database: pool as Pool,
    telemetry: { enabled: false },
    user: { modelName: "auth_user" },
    session: {
      modelName: "auth_session",
      // No cookie cache: every request checks the session row, so signing out or a revoked session ends access at once.
      cookieCache: { enabled: false },
    },
    account: { modelName: "auth_account", accountLinking: { enabled: false, disableImplicitLinking: true } },
    // Reset tokens are stored hashed: a database reader cannot use a pending link.
    verification: { modelName: "auth_verification", storeIdentifier: "hashed" },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "auth_rate_limit",
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/request-password-reset": { window: 600, max: 5 },
        "/reset-password": { window: 600, max: 10 },
        "/change-password": { window: 600, max: 10 },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      requireEmailVerification: false,
      minPasswordLength: PASSWORD_MIN,
      maxPasswordLength: PASSWORD_MAX,
      resetPasswordTokenExpiresIn: RESET_MINUTES * 60,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, token }, request) => {
        // Only an active member gets a link. The answer to the browser is the same either way.
        const { rows } = await sql(`select p.name from profiles p where p.id = $1::uuid and p.is_active`, [user.id]);
        if (!rows.length) return;
        const byAdmin = request?.headers.get("x-eduvert-admin-reset") === adminResetMarker();
        const sent = await sendMail(passwordResetMail({
          to: user.email,
          name: String(rows[0].name ?? ""),
          link: `${env.baseUrl}/admin/reset-password?token=${encodeURIComponent(token)}`,
          minutes: RESET_MINUTES,
          byAdmin,
        }));
        if (!sent.ok && byAdmin) throw new APIError("SERVICE_UNAVAILABLE", { code: "EMAIL_NOT_SENT", message: "The email could not be sent." });
      },
      onPasswordReset: async ({ user }) => {
        // A successful reset also lifts a sign-in lock on the account.
        await sql(`select crm_auth_clear($1)`, [await throttleKey("signin", user.email)]);
      },
    },
    advanced: {
      database: { generateId: "uuid" },
      useSecureCookies: new URL(env.baseUrl).protocol === "https:",
      cookiePrefix: "eduvert",
      // On Cloudflare the visitor's address comes from cf-connecting-ip, which the edge sets and a browser cannot forge.
      ipAddress: { ipAddressHeaders: local ? ["x-forwarded-for", "cf-connecting-ip"] : ["cf-connecting-ip"] },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        const body = (ctx.body ?? {}) as { email?: unknown; newPassword?: unknown };
        if (ctx.path === "/sign-in/email") {
          const key = await throttleKey("signin", body.email);
          const { rows } = await sql(`select crm_auth_wait($1) as wait`, [key]);
          const wait = Number(rows[0]?.wait ?? 0);
          if (wait > 0) throw new APIError("TOO_MANY_REQUESTS", { code: "ACCOUNT_LOCKED", message: `Too many attempts. Try again in ${Math.ceil(wait / 60)} minutes, or reset your password.` });
          await sql(`select crm_auth_count($1, 5, 900, 900)`, [key]);
        }
        if (ctx.path === "/request-password-reset") {
          const key = await throttleKey("reset", body.email);
          const { rows } = await sql(`select crm_auth_count($1, 4, 3600, 3600) as n`, [key]);
          if (Number(rows[0]?.n ?? 0) > 3) throw new APIError("TOO_MANY_REQUESTS", { code: "RESET_LIMIT", message: "Too many reset requests for this address. Try again in an hour." });
        }
        if (ctx.path === "/reset-password" || ctx.path === "/change-password") {
          // The same rule everywhere a password is chosen, the email check included (decision F09): the account's email comes
          // from the reset link's pending record, or from the signed-in session.
          let email = "";
          try {
            if (ctx.path === "/reset-password") {
              const token = String((ctx.body as { token?: unknown } | undefined)?.token ?? ctx.query?.token ?? "");
              const pending = token ? await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`) : null;
              if (pending?.value) email = String((await ctx.context.internalAdapter.findUserById(String(pending.value)))?.email ?? "");
            } else {
              email = String((await getSessionFromCtx(ctx))?.user?.email ?? "");
            }
          } catch {
            email = "";
          }
          const problem = passwordProblem(String(body.newPassword ?? ""), email);
          if (problem) throw new APIError("BAD_REQUEST", { code: "WEAK_PASSWORD", message: problem });
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // A successful sign-in clears the account's attempt count.
        if (ctx.path === "/sign-in/email" && ctx.context.newSession) {
          await sql(`select crm_auth_clear($1)`, [await throttleKey("signin", (ctx.body as { email?: unknown } | undefined)?.email)]);
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Identities are created only by crm_accept_invitation_password (in SQL). Nothing else may create one.
          before: async () => {
            throw new APIError("FORBIDDEN", { code: "not_invited", message: "Accounts are created by invitation only." });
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
          // A session only for an active CRM member: a disabled account is refused before any session exists.
          before: async (session) => {
            if (!(await mayHaveSession(pool, String(session.userId ?? "")))) {
              // The same answer as a wrong password, so it never confirms that the password was right (decision F19).
              throw new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
            }
            return { data: session };
          },
        },
      },
    },
    plugins: [nextCookies(), ...(localTestAuthEnabled() ? [localTestSignIn()] : [])],
  });
}

type Auth = ReturnType<typeof createAuth>;
let cached: { key: string; auth: Auth } | null = null;

/** True inside a Cloudflare Worker, where a database connection cannot be shared between requests. */
const inWorker = runningInWorker();

export function crmAuth(): Auth | null {
  const env = authEnv();
  const url = databaseUrl();
  if (!env || !url) return null;
  // In a Worker every request gets its own instance (and its own pool); elsewhere one instance is reused.
  if (inWorker) return createAuth(env, url);
  const key = `${env.baseUrl}|${env.secret}|${url}`;
  if (!cached || cached.key !== key) cached = { key, auth: createAuth(env, url) };
  return cached.auth;
}
