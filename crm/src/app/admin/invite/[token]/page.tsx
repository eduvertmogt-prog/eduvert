import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { AuthFrame } from "@/components/admin/auth-frame";
import { Button } from "@/components/admin/button";
import { InviteStart } from "@/components/admin/invite-flow";
import { ROLE_LABEL } from "@/lib/crm/access";
import { invitationPreview } from "@/lib/db/admin";

// The token is in this page's address: never send it on as a referrer.
export const metadata: Metadata = { title: "Invitation", referrer: "no-referrer", robots: { index: false, follow: false } };

type Params = Promise<{ token: string }>;

export default function InvitePage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<AuthFrame><p className="text-[15px] leading-[22px] text-ink-3">Loading…</p></AuthFrame>}>
      <Invite params={params} />
    </Suspense>
  );
}

const CLOSED: Record<string, string> = {
  invalid: "This invitation link isn’t valid.",
  expired: "This invitation has expired.",
  revoked: "This invitation was withdrawn.",
  used: "This invitation has already been used.",
};

async function Invite({ params }: { params: Params }) {
  await connection();
  const { token } = await params;
  const preview = await invitationPreview(token).catch(() => ({ state: "invalid" as const, role: null, name: null }));
  if (preview.state !== "open" || !preview.role) {
    return (
      <AuthFrame>
        <div className="grid gap-2">
          <p className="text-[15px] leading-[22px] font-semibold text-ink">{CLOSED[preview.state] ?? CLOSED.invalid}</p>
          <p className="text-[14px] leading-5 text-ink-2">Ask a Founder for a new invitation. If you already joined, sign in instead.</p>
        </div>
        <div>
          <Button href="/admin/login" variant="secondary">
            Go to sign in
          </Button>
        </div>
      </AuthFrame>
    );
  }
  return (
    <AuthFrame>
      <div className="grid gap-2">
        <p className="text-[15px] leading-[22px] font-semibold text-ink">
          {preview.name ? `${preview.name}, you’re` : "You’re"} invited to join as {ROLE_LABEL[preview.role]}.
        </p>
        <p className="text-[14px] leading-5 text-ink-2">Sign in with the Google account this invitation was sent to. The link works once.</p>
      </div>
      <InviteStart token={token} />
    </AuthFrame>
  );
}
