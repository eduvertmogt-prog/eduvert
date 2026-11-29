// One-time: invite the first Founder of an empty CRM database. Refused once any active Founder exists.
// The invitation is emailed (the operator never sees the link), and the Founder chooses their own password.
//
//   DATABASE_URL=… BETTER_AUTH_URL=https://crm.example.com EMAIL_PROVIDER=resend RESEND_API_KEY=… EMAIL_FROM="EduVert CRM <crm@mail.example.com>" \
//     node scripts/invite-first-founder.mjs founder@example.com "Founder Name"
import { createHash, randomBytes } from "node:crypto";
import pg from "pg";

const [email, name] = process.argv.slice(2);
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || name.trim().length < 2) {
  console.error('Usage: node scripts/invite-first-founder.mjs <email> "<full name>"');
  process.exit(1);
}
const base = (process.env.BETTER_AUTH_URL ?? "").replace(/\/+$/, "");
if (!/^https:\/\/|^http:\/\/localhost/.test(base)) throw new Error("Set BETTER_AUTH_URL to the CRM's address.");
const provider = process.env.EMAIL_PROVIDER;
const host = new URL(base).hostname;
if (provider === "capture" && !(host === "localhost" || /(^|[.-])staging([.-]|$)/.test(host))) throw new Error("Capture mode is for local and staging only.");
if (provider !== "capture" && !(provider === "resend" && process.env.RESEND_API_KEY && process.env.EMAIL_FROM)) throw new Error("Set EMAIL_PROVIDER=resend with RESEND_API_KEY and EMAIL_FROM.");

const days = 3;
const token = randomBytes(32).toString("base64url");
const link = `${base}/admin/invite/${token}`;
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  await client.query("begin");
  const { rows } = await client.query(`select crm_first_founder_invitation($1, $2, $3, $4) as outcome`, [email, name, createHash("sha256").update(token).digest("hex"), days]);
  if (rows[0].outcome !== "invited") {
    await client.query("rollback");
    console.error("Refused: this CRM already has an active Founder. Invite people from Team & Permissions instead.");
    process.exit(1);
  }
  const text = [`Hello ${name},`, "You are the first Founder of the EduVert CRM.", "Open the link below to choose your password. You will sign in with this email address and that password.", "", link, "", `The link works once and expires in ${days} days. Nobody at EduVert will ever ask you for your password.`].join("\n");
  if (provider === "capture") {
    await client.query(`insert into mail_capture (to_address, kind, subject, body_text) values (lower($1), 'invite', 'Your invitation to the EduVert CRM', $2)`, [email, text]);
  } else {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [email], subject: "Your invitation to the EduVert CRM", text }),
    });
    if (!response.ok) throw new Error(`The email provider refused the message (${response.status}). Nothing was created.`);
  }
  await client.query("commit");
  console.log(`Invitation emailed to ${email}. It works once, for ${days} days.`);
} catch (error) {
  await client.query("rollback").catch(() => undefined);
  console.error(error instanceof Error ? error.message : "Failed.");
  process.exit(1);
} finally {
  await client.end();
}
