"use client";

import { createAuthClient } from "better-auth/client";
import { useState } from "react";
import { buttonClass } from "@/components/admin/button";

// Talks only to this site's /api/auth; Google returns to /api/auth/callback/google on the same domain.
const authClient = createAuthClient();

export function LoginForm({ notice = "", remedy = "" }: { notice?: string; remedy?: string }) {
  const [googleError, setGoogleError] = useState("");
  const [googlePending, setGooglePending] = useState(false);
  const error = googleError || notice;

  async function continueWithGoogle() {
    setGoogleError("");
    setGooglePending(true);
    const { error: socialError } = await authClient.signIn.social({
      provider: "google",
      callbackURL: `${window.location.origin}/admin`,
      errorCallbackURL: `${window.location.origin}/admin/login`,
    });
    if (socialError) {
      setGoogleError("Google sign-in didn’t start.");
      setGooglePending(false);
    }
  }

  return (
    <div className="grid gap-4">
      {error ? (
        <div role="alert" className="grid gap-1 rounded-lg border border-danger-line bg-danger-soft px-4 py-3 text-[14px] leading-5 text-danger">
          <p className="font-semibold">{error}</p>
          {(googleError ? "Check your connection and try again." : remedy) ? <p className="text-ink-2">{googleError ? "Check your connection and try again." : remedy}</p> : null}
        </div>
      ) : null}
      <button
        type="button"
        onClick={continueWithGoogle}
        disabled={googlePending}
        aria-busy={googlePending || undefined}
        className={buttonClass({ variant: "secondary", size: "l", block: true, className: "border-control!" })}
      >
        <GoogleMark />
        {googlePending ? "Opening Google…" : "Continue with Google"}
      </button>
      <p className="text-[13px] leading-[18px] text-ink-3">Only a Google account on this team can sign in.</p>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.91c1.7-1.57 2.69-3.88 2.69-6.62z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.91-2.26c-.81.54-1.84.86-3.05.86-2.34 0-4.32-1.58-5.03-3.71H.96v2.33A9 9 0 0 0 9 18z" />
      <path fill="#FBBC05" d="M3.97 10.71A5.4 5.4 0 0 1 3.68 9c0-.59.1-1.17.29-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.82.96 4.04l3.01-2.33z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z" />
    </svg>
  );
}
