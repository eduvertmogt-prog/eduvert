import { query } from "@/lib/db/client";

/**
 * Outgoing CRM email: invitations and password-reset links only. Never a password.
 *
 * EMAIL_PROVIDER
 *   resend   sends through Resend's HTTPS API (works in a Cloudflare Worker). Needs RESEND_API_KEY and EMAIL_FROM, e.g.
 *            "EduVert CRM <crm@mail.eduvert.co>", from a domain verified in Resend (SPF and DKIM records).
 *   capture  keeps the message in the mail_capture table instead of sending it, so tests can read the link. Refused unless
 *            the CRM's address is localhost or a staging host: production can never use it.
 * Anything else, or a missing setting: nothing is sent and the caller is told, so an invitation is never "sent" silently.
 * Message bodies and links are never logged.
 */
export type MailKind = "invite" | "password_reset";
export type Mail = { to: string; kind: MailKind; subject: string; text: string; html: string };
export type MailResult = { ok: true } | { ok: false; reason: "not_configured" | "rejected" | "unreachable" };

export function mailProvider(env: Record<string, string | undefined> = process.env): "resend" | "capture" | null {
  const provider = env.EMAIL_PROVIDER?.trim().toLowerCase();
  if (provider === "resend") return env.RESEND_API_KEY?.trim() && /<[^@\s>]+@[^@\s>]+>$|^[^@\s]+@[^@\s]+$/.test(env.EMAIL_FROM?.trim() ?? "") ? "resend" : null;
  if (provider === "capture") return captureAllowed(env.BETTER_AUTH_URL) ? "capture" : null;
  return null;
}

/** Capture only where the CRM itself is a local or staging address. */
export function captureAllowed(baseUrl: string | undefined): boolean {
  try {
    const host = new URL(baseUrl ?? "").hostname;
    return host === "localhost" || host === "127.0.0.1" || /(^|[.-])staging([.-]|$)/.test(host);
  } catch {
    return false;
  }
}

export async function sendMail(mail: Mail, options: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch } = {}): Promise<MailResult> {
  const env = options.env ?? process.env;
  const provider = mailProvider(env);
  if (!provider) return { ok: false, reason: "not_configured" };
  if (provider === "capture") {
    await query(`insert into mail_capture (to_address, kind, subject, body_text) values (lower($1), $2, $3, $4)`, [mail.to, mail.kind, mail.subject, mail.text]);
    return { ok: true };
  }
  try {
    const response = await (options.fetchImpl ?? fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY?.trim()}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: env.EMAIL_FROM?.trim(),
        to: [mail.to],
        ...(/^[^@\s]+@[^@\s]+$/.test(env.EMAIL_REPLY_TO?.trim() ?? "") ? { reply_to: env.EMAIL_REPLY_TO?.trim() } : {}),
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        // A unique ID so mail apps never thread two different links together. (Keep Resend's click tracking off for this
        // domain: these links are single-use secrets and must not be rewritten.)
        headers: { "X-Entity-Ref-ID": crypto.randomUUID() },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { ok: true };
    console.error(`CRM email not sent: provider answered ${response.status}`);
    return { ok: false, reason: "rejected" };
  } catch {
    console.error("CRM email not sent: provider unreachable");
    return { ok: false, reason: "unreachable" };
  }
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function layout(lines: string[], link: { href: string; label: string }, after: string[]): string {
  const p = (text: string) => `<p style="margin:0 0 14px;font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#1f2937">${escape(text)}</p>`;
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#ffffff">${lines.map(p).join("")}
<p style="margin:20px 0"><a href="${escape(link.href)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1d4ed8;color:#ffffff;text-decoration:none;font:600 15px/1 -apple-system,Segoe UI,Arial,sans-serif">${escape(link.label)}</a></p>
${p(`If the button doesn't work, paste this address into your browser: ${link.href}`)}${after.map(p).join("")}</body></html>`;
}

const ROLE_NAME: Record<string, string> = { founder: "Founder", sales_manager: "Manager", sales_associate: "Counsellor" };

export function invitationMail(input: { to: string; name: string; invitedBy: string; role: string; teams: string[]; link: string; days: number }): Mail {
  const role = ROLE_NAME[input.role] ?? input.role;
  const where = input.teams.length ? ` for ${input.teams.join(" and ")}` : "";
  const lines = [`Hello ${input.name},`, `${input.invitedBy} has invited you to the EduVert CRM as ${role}${where}.`, "Open the link below to choose your password. You will sign in with this email address and that password."];
  const after = [`The link works once and expires in ${input.days} days. Nobody at EduVert will ever ask you for your password.`, "If you weren't expecting this, you can ignore it."];
  return {
    to: input.to,
    kind: "invite",
    subject: "Your invitation to the EduVert CRM",
    text: [...lines, "", input.link, "", ...after].join("\n"),
    html: layout(lines, { href: input.link, label: "Choose your password" }, after),
  };
}

export function passwordResetMail(input: { to: string; name: string; link: string; minutes: number; byAdmin: boolean }): Mail {
  const lines = [
    `Hello ${input.name || "there"},`,
    input.byAdmin ? "A Founder sent you a link to choose a new password for the EduVert CRM." : "Someone asked to reset the password for your EduVert CRM account.",
    "Open the link below to choose a new password. You will be signed out on your other devices.",
  ];
  const after = [`The link works once and expires in ${input.minutes} minutes.`, "If you didn't ask for this, ignore it: your password stays the same."];
  return {
    to: input.to,
    kind: "password_reset",
    subject: "Reset your EduVert CRM password",
    text: [...lines, "", input.link, "", ...after].join("\n"),
    html: layout(lines, { href: input.link, label: "Choose a new password" }, after),
  };
}
