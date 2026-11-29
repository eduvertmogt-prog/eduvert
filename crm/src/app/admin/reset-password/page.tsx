import type { Metadata } from "next";
import { Suspense } from "react";
import { AuthFrame } from "@/components/admin/auth-frame";
import { ResetPasswordForm } from "@/components/admin/auth-forms";

// The token is in this page's address: never send it on as a referrer.
export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer", robots: { index: false, follow: false } };

type Search = Promise<{ token?: string }>;

export default function ResetPasswordPage({ searchParams }: { searchParams: Search }) {
  return (
    <AuthFrame>
      <h2 className="text-[17px] leading-6 font-semibold text-ink">Choose a new password</h2>
      <Suspense fallback={<p className="text-[15px] leading-[22px] text-ink-3">Loading…</p>}>
        <Reset searchParams={searchParams} />
      </Suspense>
    </AuthFrame>
  );
}

async function Reset({ searchParams }: { searchParams: Search }) {
  const { token } = await searchParams;
  const valid = typeof token === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(token);
  return <ResetPasswordForm token={valid ? token : ""} />;
}
