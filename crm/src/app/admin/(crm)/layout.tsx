import { Suspense, type ReactNode } from "react";
import { connection } from "next/server";
import { AdminShell } from "@/components/admin/admin-shell";
import { OwnerAvatar } from "@/components/admin/ui";
import { RailSignOut } from "@/components/admin/sign-out-button";
import { requireProfile } from "@/lib/crm/auth";
import { ROLE_LABEL } from "@/lib/crm/access";
import { signOut } from "@/lib/crm/actions";
import { GuidedTour } from "@/components/admin/guided-tour";
import { TOUR_VERSION, tourSteps } from "@/lib/crm/tour";
import { associateCapacity, tourRecord } from "@/lib/db/onboarding";

export default function CrmLayout({ children }: { children: ReactNode }) {
  return (
    <AdminShell profile={<Suspense fallback={<p className="flex h-full items-center px-4 text-[12px] leading-4 text-ink-3">Checking sign-in…</p>}><SignedInProfile /></Suspense>}>
      {children}
      <Suspense fallback={null}>
        <Tour />
      </Suspense>
    </AdminShell>
  );
}

async function SignedInProfile() {
  await connection();
  const profile = await requireProfile();
  return (
    <form action={signOut} className="flex h-full items-center gap-2.5 pr-3 pl-4">
      <OwnerAvatar name={profile.name} size={28} self />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] leading-[18px] font-semibold text-ink">{profile.name}</p>
        <p className="truncate text-[12px] leading-4 text-ink-3">{ROLE_LABEL[profile.role]}</p>
      </div>
      <RailSignOut />
    </form>
  );
}

/**
 * The guided tour for this person, built from their effective permissions. It starts by itself only when nothing is saved
 * for this tour version; if the onboarding state can't be read, it doesn't start by itself (Replay still works).
 */
async function Tour() {
  await connection();
  const profile = await requireProfile();
  const [record, capacity] = await Promise.all([tourRecord(profile.id).catch(() => "unknown" as const), associateCapacity().catch(() => 20)]);
  const autoStart = record === null || (record !== "unknown" && record.version < TOUR_VERSION);
  return <GuidedTour steps={tourSteps({ role: profile.role, permissions: profile.permissions, capacity })} autoStart={autoStart} />;
}
