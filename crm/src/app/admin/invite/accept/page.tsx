import type { Metadata } from "next";
import { Suspense } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/admin/auth-frame";
import { InviteAccept, InviteRetry } from "@/components/admin/invite-flow";
import { loginErrorNotice } from "@/lib/auth/login-errors";
import { ROLE_LABEL } from "@/lib/crm/access";
import { signOutForInvitation } from "@/lib/crm/actions";
import { currentProfile, sessionUser } from "@/lib/crm/auth";
import { invitationPreview } from "@/lib/db/admin";

export const metadata: Metadata = { title: "Join the CRM", referrer: "no-referrer", robots: { index: false, follow: false } };

type Search = Promise<{ error?: string }>;

export default function AcceptPage({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<AuthFrame><p className="text-[15px] leading-[22px] text-ink-3">Loading…</p></AuthFrame>}>
      <Accept searchParams={searchParams} />
    </Suspense>
  );
}

/** Why Google sign-in did not produce a session here. `not_invited` on this page means a different Google account was chosen. */
function signInProblem(code: string | undefined): { notice: string; remedy: string } {
  if (code === "not_invited") {
    return {
      notice: "That Google account isn’t the one this invitation was sent to.",
      remedy: "Continue with Google again and choose the invited account.",
    };
  }
  return loginErrorNotice(code) ?? { notice: "Google sign-in didn’t finish.", remedy: "Continue with Google to try again." };
}

async function Accept({ searchParams }: { searchParams: Search }) {
  await connection();
  const { error } = await searchParams;
  if (await currentProfile()) redirect("/admin");
  const token = (await cookies()).get("crm_invite")?.value ?? "";
  const preview = token ? await invitationPreview(token).catch(() => null) : null;
  if (!preview || preview.state !== "open" || !preview.role) {
    return (
      <AuthFrame>
        <div className="grid gap-2">
          <p className="text-[15px] leading-[22px] font-semibold text-ink">Open your invitation link again.</p>
          <p className="text-[14px] leading-5 text-ink-2">This device doesn’t have an open invitation. Use the link a Founder sent you, or ask for a new one.</p>
        </div>
      </AuthFrame>
    );
  }
  const user = await sessionUser();
  if (!user) {
    const problem = signInProblem(error);
    return (
      <AuthFrame>
        <div role="alert" className="grid gap-2">
          <p className="text-[15px] leading-[22px] font-semibold text-ink">{problem.notice}</p>
          <p className="text-[14px] leading-5 text-ink-2">{problem.remedy}</p>
        </div>
        <InviteRetry />
      </AuthFrame>
    );
  }
  return (
    <AuthFrame>
      <div className="grid gap-2">
        <p className="text-[15px] leading-[22px] font-semibold text-ink">Join as {ROLE_LABEL[preview.role]}</p>
        <p className="text-[14px] leading-5 break-words text-ink-2">Signed in as {user.email}. This must be the Google account the invitation was sent to.</p>
      </div>
      <InviteAccept />
      <form action={signOutForInvitation}>
        <button type="submit" className="text-[14px] leading-5 font-medium text-ink-2 underline underline-offset-4">
          Use a different Google account
        </button>
      </form>
    </AuthFrame>
  );
}
