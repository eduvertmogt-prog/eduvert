import Image from "next/image";
import type { ReactNode } from "react";

/** The sign-in screens' frame: wordmark, product name, then the content. Shared by sign-in and invitations. */
export function AuthFrame({ children }: { children: ReactNode }) {
  return (
    <main id="crm-main" className="mx-auto grid w-full max-w-[22.5rem] content-start gap-6 px-4 pt-[max(4rem,20vh)] pb-10">
      <div className="grid gap-3">
        <Image src="/logo.png" alt="EduVert" width={1080} height={316} priority className="h-8 w-auto" />
        <h1 className="t-title">Admissions CRM</h1>
      </div>
      {children}
    </main>
  );
}
