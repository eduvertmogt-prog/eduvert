"use client";

import { LogOut } from "lucide-react";
import { Button } from "@/components/admin/button";
import { clearAllDrafts } from "@/components/admin/drafts";

/** Submits the sign-out form. Unsent drafts are cleared from this browser first (the sign-out itself is unchanged). */
export function SignOutButton() {
  return (
    <Button type="submit" variant="secondary" onClick={clearAllDrafts}>
      Sign out
    </Button>
  );
}

/** The icon-only sign-out in the desktop rail. */
export function RailSignOut() {
  return (
    <button type="submit" onClick={clearAllDrafts} className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-2 hover:bg-rail lg:h-9 lg:w-9" aria-label="Sign out" title="Sign out">
      <LogOut aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
    </button>
  );
}
