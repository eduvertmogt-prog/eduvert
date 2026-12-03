"use client";

import { useState } from "react";
import { buttonClass } from "@/components/admin/button";

export type TestIdentity = { email: string; name: string; role: string; teams: string };

/**
 * LOCAL DEVELOPMENT ONLY: rendered by the login page when localTestAuthEnabled() holds. Signs in as a seeded, fictional
 * CRM member through the guarded /api/auth/local-test/sign-in route. Never shown or reachable in a deployed environment.
 */
export function LocalTestSignIn({ identities, next }: { identities: TestIdentity[]; next?: string }) {
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");

  async function signInAs(email: string) {
    setPending(email);
    setError("");
    const response = await fetch("/api/auth/local-test/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (response.ok) {
      // A full load, so the server renders with the new session cookie (as after a normal sign-in).
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign(next ?? "/admin");
      return;
    }
    setPending("");
    setError("That test identity could not sign in.");
  }

  return (
    <section aria-labelledby="local-test-heading" className="grid gap-3 rounded-lg border border-dashed border-line p-4">
      <h2 id="local-test-heading" className="text-[15px] font-semibold leading-[22px]">Local test identities</h2>
      <p className="text-[13px] leading-[18px] text-ink-3">Fictional staff for local development. This panel does not exist in a deployed CRM.</p>
      {error ? <p role="alert" className="text-[14px] leading-5 text-danger">{error}</p> : null}
      <ul className="grid gap-2">
        {identities.map((identity) => (
          <li key={identity.email}>
            <button
              type="button"
              className={buttonClass({ variant: "secondary", block: true })}
              onClick={() => signInAs(identity.email)}
              disabled={Boolean(pending)}
              aria-busy={pending === identity.email || undefined}
            >
              {identity.name} · {identity.role} · {identity.teams}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
