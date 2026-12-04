"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/admin/button";
import { InputField } from "@/components/admin/field";
import { acceptInvitationWithPassword } from "@/lib/crm/actions";
import { PASSWORD_MIN, passwordProblem } from "@/lib/auth/password";

/*
 * Sign-in, forgotten password, reset, first password (invitation) and change password. The browser talks only to this
 * site's /api/auth, so Better Auth's per-IP limits and the CRM's per-account limits apply to every attempt. Messages never
 * say whether an email address has an account.
 */

type AuthReply = { ok: boolean; status: number; code: string; message: string; retryAfter: number };

async function post(path: string, body: Record<string, unknown>): Promise<AuthReply> {
  try {
    const response = await fetch(`/api/auth/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" });
    const data = (await response.json().catch(() => ({}))) as { code?: string; message?: string };
    return { ok: response.ok, status: response.status, code: data.code ?? "", message: data.message ?? "", retryAfter: Number(response.headers.get("x-retry-after") ?? 0) };
  } catch {
    return { ok: false, status: 0, code: "NETWORK", message: "", retryAfter: 0 };
  }
}

function tooMany(reply: AuthReply): string {
  if (reply.code === "ACCOUNT_LOCKED" || reply.code === "RESET_LIMIT") return reply.message;
  const minutes = Math.max(1, Math.ceil(reply.retryAfter / 60));
  return `Too many attempts from this connection. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`;
}

function Alert({ tone = "danger", children }: { tone?: "danger" | "ok"; children: ReactNode }) {
  return (
    <div role={tone === "danger" ? "alert" : "status"} className={`rounded-lg border px-4 py-3 text-[14px] leading-5 ${tone === "danger" ? "border-danger-line bg-danger-soft text-danger" : "border-line-strong bg-sidebar text-ink"}`}>
      {children}
    </div>
  );
}

/** A password field with Show/Hide, so a long passphrase can be checked before saving. */
function PasswordField({ name, label, autoComplete, hint, error }: { name: string; label: string; autoComplete: string; hint?: string; error?: string }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="grid gap-1">
      <InputField name={name} label={label} type={shown ? "text" : "password"} autoComplete={autoComplete} required hint={hint} error={error} spellCheck={false} autoCapitalize="none" maxLength={128} />
      <button type="button" className="justify-self-start text-[13px] leading-[18px] font-medium text-ink-2 underline underline-offset-2" onClick={() => setShown(!shown)} aria-pressed={shown}>
        {shown ? "Hide password" : "Show password"}
      </button>
    </div>
  );
}

export function SignInForm({ notice = "", next }: { notice?: string; next?: string }) {
  const router = useRouter();
  const [error, setError] = useState(notice);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    const reply = await post("sign-in/email", { email: String(data.get("email") ?? "").trim(), password: String(data.get("password") ?? ""), rememberMe: true });
    if (reply.ok) {
      // Back to the website editor sign-in step: a full page load, because it leaves the CRM for the website.
      if (next) {
        window.location.assign(next);
        return;
      }
      router.replace("/admin");
      router.refresh();
      return;
    }
    setBusy(false);
    if (reply.status === 429) setError(tooMany(reply));
    else if (reply.code === "ACCOUNT_DISABLED") setError("This account can’t sign in. Ask a Founder.");
    else if (reply.status === 401 || reply.status === 400) setError("That email and password don’t match. Check both, or reset your password.");
    else setError("Couldn’t sign in. Check your connection and try again.");
  }

  return (
    <form className="grid gap-4" onSubmit={submit} noValidate={false}>
      {error ? <Alert>{error}</Alert> : null}
      <InputField name="email" label="Email" type="email" autoComplete="username" required autoCapitalize="none" spellCheck={false} />
      <PasswordField name="password" label="Password" autoComplete="current-password" />
      <Button type="submit" variant="primary" size="l" block pending={busy}>
        Sign in
      </Button>
      <p className="text-[13px] leading-[18px] text-ink-3">
        <Link href="/admin/forgot-password" className="font-medium text-ink-2 underline underline-offset-2">
          Forgot your password?
        </Link>{" "}
        Accounts are by invitation from a Founder.
      </p>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, setState] = useState<"idle" | "busy" | "sent">("idle");
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setState("busy");
    setError("");
    const reply = await post("request-password-reset", { email, redirectTo: "/admin/reset-password" });
    if (reply.ok) return setState("sent");
    setState("idle");
    setError(reply.status === 429 ? tooMany(reply) : "Couldn’t send the link. Check your connection and try again.");
  }

  if (state === "sent") {
    return (
      <div className="grid gap-4">
        <Alert tone="ok">If that address belongs to a CRM account, a reset link is on its way. It works once, for 1 hour. Check spam if it hasn’t arrived in a few minutes.</Alert>
        <Link href="/admin/login" className="text-[14px] leading-5 font-medium text-ink underline underline-offset-2">
          Back to sign in
        </Link>
      </div>
    );
  }
  return (
    <form className="grid gap-4" onSubmit={submit}>
      <p className="text-[14px] leading-5 text-ink-2">Enter the email you sign in with. We’ll send a link to choose a new password.</p>
      {error ? <Alert>{error}</Alert> : null}
      <InputField name="email" label="Email" type="email" autoComplete="username" required autoCapitalize="none" spellCheck={false} />
      <Button type="submit" variant="primary" size="l" block pending={state === "busy"}>
        Send reset link
      </Button>
      <Link href="/admin/login" className="text-[14px] leading-5 font-medium text-ink-2 underline underline-offset-2">
        Back to sign in
      </Link>
    </form>
  );
}

/** Two fields, checked here first with the same rule the server applies. */
function newPasswordCheck(data: FormData, email = ""): { password: string; error: string; field: "password" | "confirm" | "" } {
  const password = String(data.get("password") ?? "");
  const problem = passwordProblem(password, email);
  if (problem) return { password, error: problem, field: "password" };
  if (password !== String(data.get("confirm") ?? "")) return { password, error: "The two passwords don’t match.", field: "confirm" };
  return { password, error: "", field: "" };
}

const HINT = `At least ${PASSWORD_MIN} characters. A few unrelated words are easy to remember and hard to guess.`;

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | "dead">(token ? "idle" : "dead");
  const [error, setError] = useState({ text: "", field: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const check = newPasswordCheck(new FormData(event.currentTarget));
    if (check.error) return setError({ text: check.error, field: check.field });
    setState("busy");
    setError({ text: "", field: "" });
    const reply = await post("reset-password", { token, newPassword: check.password });
    if (reply.ok) return setState("done");
    if (reply.code === "INVALID_TOKEN" || reply.message.toLowerCase().includes("invalid token")) return setState("dead");
    setState("idle");
    if (reply.status === 429) setError({ text: tooMany(reply), field: "" });
    else if (reply.code === "WEAK_PASSWORD" || reply.code.startsWith("PASSWORD_")) setError({ text: reply.message || HINT, field: "password" });
    else setError({ text: "Couldn’t save the new password. Check your connection and try again.", field: "" });
  }

  if (state === "dead") {
    return (
      <div className="grid gap-4">
        <Alert>This link has expired or has already been used. Ask for a new one.</Alert>
        <Button href="/admin/forgot-password" variant="primary" size="l" block>
          Send a new link
        </Button>
      </div>
    );
  }
  if (state === "done") {
    return (
      <div className="grid gap-4">
        <Alert tone="ok">Password changed. You’ve been signed out on your other devices.</Alert>
        <Button href="/admin/login" variant="primary" size="l" block>
          Sign in
        </Button>
      </div>
    );
  }
  return (
    <form className="grid gap-4" onSubmit={submit}>
      {error.text && !error.field ? <Alert>{error.text}</Alert> : null}
      <PasswordField name="password" label="New password" autoComplete="new-password" hint={HINT} error={error.field === "password" ? error.text : undefined} />
      <PasswordField name="confirm" label="Type it again" autoComplete="new-password" error={error.field === "confirm" ? error.text : undefined} />
      <Button type="submit" variant="primary" size="l" block pending={state === "busy"}>
        Save new password
      </Button>
    </form>
  );
}

/** The invitation's last step: the person chooses their own password, and is signed in. */
export function SetPasswordForm({ token, email }: { token: string; email: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState({ text: "", field: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const check = newPasswordCheck(new FormData(event.currentTarget), email);
    if (check.error) return setError({ text: check.error, field: check.field });
    setBusy(true);
    setError({ text: "", field: "" });
    const data = new FormData();
    data.set("token", token);
    data.set("password", check.password);
    const result = await acceptInvitationWithPassword(data).catch(() => ({ ok: false, error: "Check your connection and try again.", signedIn: false }));
    if (!result.ok) {
      setBusy(false);
      return setError({ text: result.error, field: "" });
    }
    router.replace(result.signedIn ? "/admin" : "/admin/login");
    router.refresh();
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      {error.text && !error.field ? <Alert>{error.text}</Alert> : null}
      <InputField name="email" label="Email" type="email" value={email} readOnly autoComplete="username" />
      <PasswordField name="password" label="Choose a password" autoComplete="new-password" hint={HINT} error={error.field === "password" ? error.text : undefined} />
      <PasswordField name="confirm" label="Type it again" autoComplete="new-password" error={error.field === "confirm" ? error.text : undefined} />
      <Button type="submit" variant="primary" size="l" block pending={busy}>
        Join the CRM
      </Button>
    </form>
  );
}

export function ChangePasswordForm({ email }: { email: string }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState({ text: "", field: "" });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const check = newPasswordCheck(data, email);
    if (check.error) return setError({ text: check.error, field: check.field });
    setBusy(true);
    setError({ text: "", field: "" });
    const reply = await post("change-password", { currentPassword: String(data.get("current") ?? ""), newPassword: check.password, revokeOtherSessions: true });
    setBusy(false);
    if (reply.ok) {
      form.reset();
      return setDone(true);
    }
    if (reply.status === 429) setError({ text: tooMany(reply), field: "" });
    else if (reply.code === "INVALID_PASSWORD") setError({ text: "Your current password isn’t right.", field: "current" });
    else if (reply.code === "WEAK_PASSWORD" || reply.code.startsWith("PASSWORD_")) setError({ text: reply.message || HINT, field: "password" });
    else setError({ text: "Couldn’t change the password. Try again.", field: "" });
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      {done ? <Alert tone="ok">Password changed. Your other devices were signed out.</Alert> : null}
      {error.text && !error.field ? <Alert>{error.text}</Alert> : null}
      <PasswordField name="current" label="Current password" autoComplete="current-password" error={error.field === "current" ? error.text : undefined} />
      <PasswordField name="password" label="New password" autoComplete="new-password" hint={HINT} error={error.field === "password" ? error.text : undefined} />
      <PasswordField name="confirm" label="Type it again" autoComplete="new-password" error={error.field === "confirm" ? error.text : undefined} />
      <div>
        <Button type="submit" variant="secondary" pending={busy}>
          Change password
        </Button>
      </div>
    </form>
  );
}
