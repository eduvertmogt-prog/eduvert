"use client";

import { Button } from "@/components/admin/button";

/** The last line of defence above the CRM shell (for example the sign-in screen): plain, on-system, with a way forward. */
export default function AdminError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main id="crm-main" className="mx-auto grid w-full max-w-[22.5rem] content-start gap-4 px-4 pt-[max(4rem,20vh)] pb-10">
      <h1 className="t-title">Something went wrong</h1>
      <p role="alert" className="text-[15px] leading-[22px] text-ink-2">
        This page couldn’t be loaded. Check your connection and try again.
      </p>
      <div>
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      </div>
    </main>
  );
}
