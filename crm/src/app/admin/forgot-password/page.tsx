import type { Metadata } from "next";
import { AuthFrame } from "@/components/admin/auth-frame";
import { ForgotPasswordForm } from "@/components/admin/auth-forms";

export const metadata: Metadata = { title: "Reset your password", robots: { index: false, follow: false } };

export default function ForgotPasswordPage() {
  return (
    <AuthFrame>
      <h2 className="text-[17px] leading-6 font-semibold text-ink">Reset your password</h2>
      <ForgotPasswordForm />
    </AuthFrame>
  );
}
