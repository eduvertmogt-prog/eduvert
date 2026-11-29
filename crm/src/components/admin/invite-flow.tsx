"use client";

import { createAuthClient } from "better-auth/client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, buttonClass } from "@/components/admin/button";
import { acceptInvitation, beginInvitation } from "@/lib/crm/actions";

// Talks only to this site's /api/auth; Google returns to /api/auth/callback/google on the same domain.
const authClient = createAuthClient();

function Alert({ message }: { message: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-4 py-3 text-[14px] leading-5 text-danger">
      {message}
    </p>
  );
}

/** Invitation step 1: remember the invitation on this device, then sign in with Google. */
export function InviteStart({ token }: { token: string }) {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function start() {
    setError("");
    setPending(true);
    const begun = await beginInvitation(token).catch(() => ({ ok: false, error: "Check your connection and try again." }));
    if (!begun.ok) {
      setError(begun.error);
      setPending(false);
      return;
    }
    const { error: socialError } = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${window.location.origin}/admin/invite/accept`,
      errorCallbackURL: `${window.location.origin}/admin/invite/accept`,
    });
    if (socialError) {
      setError("Google sign-in didn’t start. Check your connection and try again.");
      setPending(false);
    }
  }
  return (
    <div className="grid gap-4">
      <Alert message={error} />
      <button type="button" onClick={start} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: "primary", size: "l", block: true })}>
        {pending ? "Opening Google…" : "Continue with Google"}
      </button>
    </div>
  );
}

/** After a refused or interrupted Google sign-in: the invitation is still remembered on this device, so just sign in again. */
export function InviteRetry() {
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function retry() {
    setError("");
    setPending(true);
    const { error: socialError } = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${window.location.origin}/admin/invite/accept`,
      errorCallbackURL: `${window.location.origin}/admin/invite/accept`,
    });
    if (socialError) {
      setError("Google sign-in didn’t start. Check your connection and try again.");
      setPending(false);
    }
  }
  return (
    <div className="grid gap-4">
      <Alert message={error} />
      <button type="button" onClick={retry} disabled={pending} aria-busy={pending || undefined} className={buttonClass({ variant: "primary", size: "l", block: true })}>
        {pending ? "Opening Google…" : "Continue with Google"}
      </button>
    </div>
  );
}

/** Invitation step 2: the person is signed in; joining links this Google account to the invitation. */
export function InviteAccept() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function accept() {
    setError("");
    setPending(true);
    const result = await acceptInvitation().catch(() => ({ ok: false, error: "Check your connection and try again." }));
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    router.replace("/admin");
  }
  return (
    <div className="grid gap-4">
      <Alert message={error} />
      <Button variant="primary" size="l" block pending={pending} onClick={() => void accept()}>
        Join the CRM
      </Button>
    </div>
  );
}
