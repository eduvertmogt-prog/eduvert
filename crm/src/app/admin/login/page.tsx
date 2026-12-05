import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import Image from "next/image";
import { Button } from "@/components/admin/button";
import { SignInForm } from "@/components/admin/auth-forms";
import { crmConfigured } from "@/lib/auth/server";
import { currentProfile, sessionUser } from "@/lib/crm/auth";
import { LocalTestSignIn } from "@/components/admin/local-test-sign-in";
import { localTestIdentities } from "@/lib/auth/local-identities";
import { localTestAuthEnabled } from "@/lib/db/local";
import { safeNext } from "@/lib/cms/sso";

type Params = Promise<{ denied?: string; signed_out?: string; cleared?: string; next?: string }>;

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
        <h1 className="t-title">EduVert CRM</h1>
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
  // Signing in to a website editor returns to that step afterwards (only that path is accepted).
  const next = safeNext(params.next);
  const profile = await currentProfile();
  if (profile) redirect(next ?? "/admin");
  const signedIn = Boolean(await sessionUser());
  if (signedIn && params.cleared !== "1") redirect("/admin/logout");
  // After /admin/logout (a sign-out, or a session that ended): a plain notice that never says why (decision F19).
  const notice = params.signed_out === "1" || params.denied === "1" ? "You’re signed out." : "";
  const identities = localTestAuthEnabled() ? await localTestIdentities() : [];
  return (
    <LoginFrame>
      <SignInForm notice={notice} next={next ?? undefined} />
      {identities.length ? <LocalTestSignIn identities={identities} next={next ?? undefined} /> : null}
    </LoginFrame>
  );
}
