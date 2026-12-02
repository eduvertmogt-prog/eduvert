// END-TO-END CHECK of invite-only email and password sign-in, through the CRM's real HTTP endpoints.
//
// Runs against a CRM started with EMAIL_PROVIDER=capture (local or staging only), so emails land in mail_capture and the
// test can follow the links. Fictional staff only.
//   CRM_URL=http://localhost:3100 CRM_DB=postgresql://…/eduvert_crm_dev node --test scripts/local/auth-e2e.test.mjs
// Against staging: CRM_URL=https://<staging host> CRM_DB=<staging database URL> (fictional data only).
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import pg from "pg";
import { hashPassword } from "better-auth/crypto";

const CRM = process.env.CRM_URL ?? "http://localhost:3100";
// A pool, not a single connection: a hosted database closes idle connections during the paced waits, and the pool reconnects.
const db = new pg.Pool({ connectionString: process.env.CRM_DB ?? "postgresql://eduvert:eduvert@127.0.0.1:54330/eduvert_crm_dev", max: 2, idleTimeoutMillis: 30_000 });
const RUN = `ae${Date.now().toString(36)}`;
const local = new URL(CRM).hostname === "localhost";
let ipCounter = 10;
// Locally each test uses its own "client address" so the per-IP limits of one test don't spill into the next. On staging
// the address is Cloudflare's view of this machine and cannot be chosen.
const ip = () => (local ? { "x-forwarded-for": `198.51.100.${(ipCounter += 1)}` } : {});
// Against a deployed Worker every request comes from this one machine, and the per-connection limits are real (they are
// not bypassed for tests). So each check waits for the one-minute sign-in window, and the reset-request check waits for
// the ten-minute reset window that earlier checks used.
const pause = (ms) => (local ? Promise.resolve() : new Promise((resolve) => setTimeout(resolve, ms)));

async function api(path, body, { cookie = "", headers = {} } = {}) {
  const response = await fetch(`${CRM}/api/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: CRM, ...(cookie ? { cookie } : {}), ...headers },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  const data = await response.json().catch(() => ({}));
  const cookies = response.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => c.startsWith("eduvert") || c.startsWith("__Secure-eduvert")).join("; ");
  return { status: response.status, code: data.code ?? "", data, cookie: cookies };
}
const session = async (cookie) => (await fetch(`${CRM}/api/auth/get-session`, { headers: { cookie, origin: CRM } }).then((r) => r.json()).catch(() => null))?.user?.email ?? null;
const lastMail = async (to, kind) => (await db.query(`select body_text, sent_at from mail_capture where to_address = lower($1) and kind = $2 order by sent_at desc limit 1`, [to, kind])).rows[0];
const mailCount = async (to) => (await db.query(`select count(*)::int as n from mail_capture where to_address = lower($1)`, [to])).rows[0].n;
const tokenFrom = (text) => new URL(text.match(/https?:\/\/\S+reset-password\?token=\S+/)[0]).searchParams.get("token");

/** A fictional member created the way an accepted invitation creates one (same SQL, same password hasher). */
async function member(label, password, team = "sa") {
  const email = `${label}-${RUN}@staff.example.com`;
  const founder = (await db.query(`select id from profiles where crm_role = 'founder' and is_active order by created_at limit 1`)).rows[0].id;
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  await db.query(`select crm_create_invitation($1::uuid, $2, $3, 'sales_associate', $4, 7, array[$5])`, [founder, email, `${label} ${RUN}`, hash, team]);
  const id = randomUUID();
  const [row] = (await db.query(`select o_outcome from crm_accept_invitation_password($1, $2::uuid, $3)`, [hash, id, await hashPassword(password)])).rows;
  assert.equal(row.o_outcome, "accepted");
  return { id, email, founder };
}

describe("invite-only email and password sign-in", () => {
  before(() => db.query("select 1"));
  beforeEach(() => pause(61_000));
  after(() => db.end());

  test("public sign-up and social sign-in are closed", async () => {
    assert.equal((await api("sign-up/email", { email: `x-${RUN}@example.com`, password: "copper kettle morning", name: "X" }, { headers: ip() })).status, 404);
    assert.equal((await api("sign-in/social", { provider: "google" }, { headers: ip() })).status, 404);
  });

  test("a member signs in with email and password; a wrong password or unknown email says the same thing", async () => {
    const m = await member("sign", "copper kettle morning rain");
    const headers = ip();
    const ok = await api("sign-in/email", { email: m.email.toUpperCase(), password: "copper kettle morning rain" }, { headers });
    assert.equal(ok.status, 200);
    assert.equal(await session(ok.cookie), m.email);
    const wrong = await api("sign-in/email", { email: m.email, password: "not the password at all" }, { headers });
    const unknown = await api("sign-in/email", { email: `nobody-${RUN}@example.com`, password: "not the password at all" }, { headers });
    assert.deepEqual([wrong.status, unknown.status], [401, 401]);
    assert.equal(wrong.data.message, unknown.data.message, "no hint whether the account exists");
  });

  test("repeated wrong passwords lock the account for 15 minutes, even from different addresses; a reset unlocks it", async () => {
    const m = await member("lock", "copper kettle morning rain");
    for (let i = 0; i < 5; i += 1) assert.equal((await api("sign-in/email", { email: m.email, password: `wrong guess number ${i}` }, { headers: ip() })).status, 401);
    const locked = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    assert.deepEqual([locked.status, locked.code], [429, "ACCOUNT_LOCKED"]);
    // The reset path stays open, and a successful reset lifts the lock.
    assert.equal((await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() })).status, 200);
    const token = tokenFrom((await lastMail(m.email, "password_reset")).body_text);
    assert.equal((await api("reset-password", { token, newPassword: "harbour lantern quiet field" }, { headers: ip() })).status, 200);
    assert.equal((await api("sign-in/email", { email: m.email, password: "harbour lantern quiet field" }, { headers: ip() })).status, 200);
  });

  test("too many attempts from one address are refused, whatever the accounts", async () => {
    const headers = ip();
    const statuses = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await api("sign-in/email", { email: `spray${i}-${RUN}@example.com`, password: "not the password at all" }, { headers })).status);
    assert.ok(statuses.slice(0, 10).every((s) => s === 401), statuses.join(","));
    assert.equal(statuses.at(-1), 429);
  });

  test("password reset: the link signs the person out everywhere, works once, and the old password stops working", async () => {
    const m = await member("reset", "copper kettle morning rain");
    const before = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    assert.equal(await session(before.cookie), m.email);
    const asked = await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() });
    assert.equal(asked.status, 200);
    const mail = await lastMail(m.email, "password_reset");
    assert.ok(mail && !/copper kettle/.test(mail.body_text), "the email carries a link, never a password");
    const token = tokenFrom(mail.body_text);
    const stored = (await db.query(`select count(*)::int as n from auth_verification where identifier like $1`, [`%${token}%`])).rows[0].n;
    assert.equal(stored, 0, "the token is stored hashed, not as sent");

    const weak = await api("reset-password", { token, newPassword: "password1234" }, { headers: ip() });
    assert.deepEqual([weak.status, weak.code], [400, "WEAK_PASSWORD"]);
    // The email rule applies on reset too, not only when joining (decision F09).
    const withEmail = await api("reset-password", { token, newPassword: `${m.email.split("@")[0]} lantern field` }, { headers: ip() });
    assert.deepEqual([withEmail.status, withEmail.code], [400, "WEAK_PASSWORD"]);
    assert.match(withEmail.data.message, /email/);
    assert.equal((await api("reset-password", { token, newPassword: "harbour lantern quiet field" }, { headers: ip() })).status, 200);
    assert.equal(await session(before.cookie), null, "existing sessions were revoked");
    const reused = await api("reset-password", { token, newPassword: "another lantern field walk" }, { headers: ip() });
    assert.deepEqual([reused.status, reused.code], [400, "INVALID_TOKEN"], "a used link is refused");
    assert.equal((await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() })).status, 401);
    assert.equal((await api("sign-in/email", { email: m.email, password: "harbour lantern quiet field" }, { headers: ip() })).status, 200);
  });

  test("an expired reset link is refused", async () => {
    const m = await member("expiry", "copper kettle morning rain");
    await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() });
    const token = tokenFrom((await lastMail(m.email, "password_reset")).body_text);
    await db.query(`update auth_verification set "expiresAt" = now() - interval '1 minute' where value = $1`, [m.id]);
    const late = await api("reset-password", { token, newPassword: "harbour lantern quiet field" }, { headers: ip() });
    assert.deepEqual([late.status, late.code], [400, "INVALID_TOKEN"]);
    assert.equal((await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() })).status, 200, "the password is unchanged");
  });

  test("reset requests: the same answer for unknown addresses, and at most three emails an hour per address", { timeout: 900_000 }, async () => {
    await pause(540_000);
    const nobody = `ghost-${RUN}@example.com`;
    const answer = await api("request-password-reset", { email: nobody, redirectTo: "/admin/reset-password" }, { headers: ip() });
    assert.equal(answer.status, 200);
    assert.equal(await mailCount(nobody), 0);
    const m = await member("limit", "copper kettle morning rain");
    for (let i = 0; i < 3; i += 1) assert.equal((await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() })).status, 200);
    const fourth = await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() });
    assert.deepEqual([fourth.status, fourth.code], [429, "RESET_LIMIT"]);
    assert.equal(await mailCount(m.email), 3);
  });

  test("a disabled account is signed out at once, cannot sign in, and is sent no reset link (F19)", async () => {
    const m = await member("disabled", "copper kettle morning rain");
    const signedIn = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    assert.equal(await session(signedIn.cookie), m.email);
    assert.equal((await db.query(`select crm_set_member_active($1::uuid, $2::uuid, false) as o`, [m.founder, m.id])).rows[0].o, "saved");
    assert.equal(await session(signedIn.cookie), null);
    // The right password gets the same answer as a wrong one, so the response never confirms it (decision F19).
    const refused = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    const wrong = await api("sign-in/email", { email: m.email, password: "not the password at all" }, { headers: ip() });
    assert.deepEqual([refused.status, refused.code], [401, "INVALID_EMAIL_OR_PASSWORD"]);
    assert.deepEqual([refused.status, refused.code, refused.data.message], [wrong.status, wrong.code, wrong.data.message]);
    const before = await mailCount(m.email);
    assert.equal((await api("request-password-reset", { email: m.email, redirectTo: "/admin/reset-password" }, { headers: ip() })).status, 200);
    assert.equal(await mailCount(m.email), before);
  });

  test("an admin can sign someone out everywhere without disabling them", async () => {
    const m = await member("revoke", "copper kettle morning rain");
    const a = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    const b = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    assert.ok((await session(a.cookie)) && (await session(b.cookie)));
    assert.equal((await db.query(`select crm_revoke_sessions($1::uuid, $2::uuid) as o`, [m.founder, m.id])).rows[0].o, "saved");
    assert.deepEqual([await session(a.cookie), await session(b.cookie)], [null, null]);
    assert.equal((await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() })).status, 200, "still able to sign in");
  });

  test("change password needs the current one, keeps the email rule (F09), and signs out other devices", async () => {
    const m = await member("change", "copper kettle morning rain");
    const here = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    const other = await api("sign-in/email", { email: m.email, password: "copper kettle morning rain" }, { headers: ip() });
    const wrong = await api("change-password", { currentPassword: "not it at all here", newPassword: "harbour lantern quiet field", revokeOtherSessions: true }, { cookie: here.cookie, headers: ip() });
    assert.equal(wrong.status, 400);
    const withEmail = await api("change-password", { currentPassword: "copper kettle morning rain", newPassword: `${m.email.split("@")[0]} lantern field`, revokeOtherSessions: true }, { cookie: here.cookie, headers: ip() });
    assert.deepEqual([withEmail.status, withEmail.code], [400, "WEAK_PASSWORD"]);
    assert.match(withEmail.data.message, /email/);
    const changed = await api("change-password", { currentPassword: "copper kettle morning rain", newPassword: "harbour lantern quiet field", revokeOtherSessions: true }, { cookie: here.cookie, headers: ip() });
    assert.equal(changed.status, 200);
    assert.equal(await session(other.cookie), null, "the other device was signed out");
  });
});
