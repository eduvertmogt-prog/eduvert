import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import Image from "next/image";
import { Button } from "@/components/admin/button";
import { LoginForm } from "@/components/admin/login-form";
import { loginErrorNotice } from "@/lib/auth/login-errors";
import { crmConfigured } from "@/lib/auth/server";
import { currentProfile, sessionUser } from "@/lib/crm/auth";
import { LocalTestSignIn } from "@/components/admin/local-test-sign-in";
import { localTestIdentities } from "@/lib/auth/local-identities";
import { localTestAuthEnabled } from "@/lib/db/local";

type Params = Promise<{ denied?: string; error?: string; cleared?: string }>;

export default function LoginPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<LoginFrame><p className="text-[15px] leading-[22px] text-ink-3">Loading…</p></LoginFrame>}>
      <LoginScreen searchParams={searchParams} />
    </Suspense>
  );
}

/** Wordmark, then the product name, then whatever the screen needs. Left-aligned, 20vh from the top. */
function LoginFrame({ children }: { children: React.ReactNode }) {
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

async function LoginScreen({ searchParams }: { searchParams: Params }) {
  await connection();
  const params = await searchParams;
  if (!crmConfigured()) {
    return (
      <LoginFrame>
        <p role="alert" className="rounded-lg border border-danger-line bg-danger-soft px-4 py-3 text-[14px] leading-5 text-danger">
          The CRM can’t be reached right now. Try again in a minute.
        </p>
        <div>
          <Button href="/admin/login" variant="secondary">
            Try again
          </Button>
        </div>
      </LoginFrame>
    );
  }
  const profile = await currentProfile();
  if (profile) redirect("/admin");
  const signedIn = Boolean(await sessionUser());
  if (signedIn && params.cleared !== "1") redirect("/admin/logout");
  let notice = "";
  let remedy = "";
  if (params.denied === "1") {
    notice = "The Google account you used doesn’t have access to the CRM.";
    remedy = "Access is by invitation from a Founder. If you were invited, open your invitation link and sign in with the invited Google account.";
  } else {
    // Set by the auth service when sign-in fails after Google returns; Google did start, so say what happened.
    const failed = loginErrorNotice(params.error);
    if (failed) ({ notice, remedy } = failed);
  }
  const identities = localTestAuthEnabled() ? await localTestIdentities() : [];
  return (
    <LoginFrame>
      <LoginForm notice={notice} remedy={remedy} />
      {identities.length ? <LocalTestSignIn identities={identities} /> : null}
    </LoginFrame>
  );
}
