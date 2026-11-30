// Drives a realistic, paced mix of traffic through a deployed staging CRM Worker so Cloudflare's Workers Logs record the
// CPU time of each kind of request. Fictional staff only; respects the real per-connection limits (no bypass).
//
//   CRM_URL=https://<staging> CRM_DB=<staging database URL> INTAKE_SA=… INTAKE_DM=… node scripts/local/cpu-load.mjs
// Prints a run tag; query Workers Logs afterwards for requests in the printed time window.
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { hashPassword } from "better-auth/crypto";

const CRM = process.env.CRM_URL;
const db = new pg.Pool({ connectionString: process.env.CRM_DB, max: 2, idleTimeoutMillis: 30_000 });
const RUN = `cpu${Date.now().toString(36)}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const counts = {};
const note = (label, status) => {
  counts[label] ??= {};
  counts[label][status] = (counts[label][status] ?? 0) + 1;
};

async function call(label, path, { method = "GET", body, cookie = "", headers = {} } = {}) {
  const response = await fetch(`${CRM}${path}`, {
    method,
    headers: { origin: CRM, ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...headers },
    body: body ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    redirect: "manual",
  });
  const text = await response.text();
  note(label, response.status);
  const set = response.headers.getSetCookie().map((c) => c.split(";")[0]).filter((c) => /eduvert/.test(c)).join("; ");
  return { status: response.status, text, cookie: set };
}

async function member(label, password) {
  const email = `${label}-${RUN}@staff.example.com`;
  const founder = (await db.query(`select id from profiles where crm_role = 'founder' and is_active order by created_at limit 1`)).rows[0].id;
  const token = randomBytes(32).toString("base64url");
  const hash = createHash("sha256").update(token).digest("hex");
  await db.query(`select crm_create_invitation($1::uuid, $2, $3, 'sales_manager', $4, 7, array['sa','dm'])`, [founder, email, `${label} ${RUN}`, hash]);
  await db.query(`select crm_accept_invitation_password($1, $2::uuid, $3)`, [hash, randomUUID(), await hashPassword(password)]);
  return email;
}

function signed(site, secret, payload) {
  const text = JSON.stringify(payload);
  const ts = String(Date.now());
  return { body: text, headers: { "x-eduvert-site": site, "x-eduvert-timestamp": ts, "x-eduvert-signature": createHmac("sha256", secret).update(`${ts}.${text}`).digest("hex"), "idempotency-key": payload.submissionId } };
}

const start = new Date();
console.log(`run ${RUN} from ${start.toISOString()}`);

// 1. Repeated sign-ins (correct password): 9 in a minute, under the 10-per-minute limit.
const user = await member("signer", "copper kettle morning rain");
let session = "";
for (let i = 0; i < 9; i += 1) {
  const r = await call("sign-in ok", "/api/auth/sign-in/email", { method: "POST", body: { email: user, password: "copper kettle morning rain" } });
  if (r.cookie) session = r.cookie;
  await wait(6_500);
}
await wait(61_000);

// 2. Wrong passwords (still a full password check): 5, which also locks the account.
for (let i = 0; i < 5; i += 1) {
  await call("sign-in wrong", "/api/auth/sign-in/email", { method: "POST", body: { email: user, password: `wrong guess ${i} here` } });
  await wait(6_500);
}
await wait(61_000);

// 3. Normal CRM use, signed in as a manager: the main screens, three rounds.
const pages = ["/admin", "/admin/leads", "/admin/follow-ups", "/admin/insights", "/admin/schedule", "/admin/review", "/admin/settings", "/admin/settings/team"];
const viewer = await member("viewer", "harbour lantern quiet field");
const signedIn = await call("sign-in ok", "/api/auth/sign-in/email", { method: "POST", body: { email: viewer, password: "harbour lantern quiet field" } });
for (let round = 0; round < 3; round += 1) {
  for (const page of pages) {
    await call(`page ${page}`, page, { cookie: signedIn.cookie });
    await wait(1_000);
  }
}
const someCase = (await db.query(`select id from leads order by created_at desc limit 1`)).rows[0]?.id;
if (someCase) for (let i = 0; i < 3; i += 1) await call("page /admin/leads/[id]", `/admin/leads/${someCase}`, { cookie: signedIn.cookie });
for (let i = 0; i < 5; i += 1) await call("get-session", "/api/auth/get-session", { cookie: signedIn.cookie });

// 4. Website intake and the public schedule.
for (let i = 0; i < 6; i += 1) {
  const p = { site: "sa", submissionId: randomUUID(), formId: "booking-dialog", intent: "counselling", submittedAt: new Date().toISOString(), contact: { name: `Load ${RUN} ${i}`, phone: `+9198${String(Date.now()).slice(-8)}`, email: `load${i}-${RUN}@example.com` }, attribution: { utm_source: "cpu-test" } };
  const s = signed("sa", process.env.INTAKE_SA, p);
  await call("intake submission", "/api/intake/v1/submissions", { method: "POST", body: s.body, headers: s.headers });
  await call("public schedule", "/api/public/v1/schedule/dm");
}

// 5. Password resets: request + set a new password, for 3 accounts (within 5 reset requests per 10 minutes).
for (let i = 0; i < 3; i += 1) {
  const email = await member(`reset${i}`, "copper kettle morning rain");
  await call("reset request", "/api/auth/request-password-reset", { method: "POST", body: { email, redirectTo: "/admin/reset-password" } });
  await wait(2_000);
  const mail = (await db.query(`select body_text from mail_capture where to_address = $1 order by sent_at desc limit 1`, [email])).rows[0];
  const token = mail ? new URL(mail.body_text.match(/https?:\/\/\S+reset-password\?token=\S+/)[0]).searchParams.get("token") : "";
  await call("reset set-password", "/api/auth/reset-password", { method: "POST", body: { token, newPassword: "amber orchard silent river" } });
  await wait(5_000);
}

// 6. Change password (verifies the old and hashes the new) for the signed-in viewer.
await call("change password", "/api/auth/change-password", { method: "POST", cookie: signedIn.cookie, body: { currentPassword: "harbour lantern quiet field", newPassword: "violet meadow distant bell", revokeOtherSessions: true } });

console.log(`until ${new Date().toISOString()}`);
console.log(JSON.stringify(counts, null, 1));
await db.end();
