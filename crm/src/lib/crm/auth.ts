import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { crmAuth, crmConfigured } from "@/lib/auth/server";
import { loadViewer, type Viewer } from "@/lib/crm/data";

/**
 * The signed-in person. A CRM account exists only when a profile with the session's user id is active: Production's
 * existing Founder account, or a profile created by accepting a Founder's invitation. There is no first-sign-in bootstrap
 * and no matching by email, so an arbitrary Google sign-in never becomes a CRM account.
 *
 * Role and permissions are read from the database on every request (React's cache only shares the answer within one
 * request), so a role change, a revoked permission or a deactivation applies to the very next request.
 */
export type CrmProfile = Viewer;

/** The signed-in user from the session cookie, checked against the session row in the database (no cookie cache), or null. */
export const sessionUser = cache(async function sessionUser(): Promise<{ id: string; email: string; emailVerified: boolean; name: string } | null> {
  const auth = crmAuth();
  if (!auth || !crmConfigured()) return null;
  try {
    const data = await auth.api.getSession({ headers: await headers() });
    const user = data?.user;
    if (!user?.id || !user.email) return null;
    return {
      id: user.id,
      email: user.email,
      emailVerified: "emailVerified" in user && user.emailVerified === true,
      name: user.name?.trim() ?? "",
    };
  } catch {
    return null;
  }
});

export const currentProfile = cache(async function currentProfile(): Promise<CrmProfile | null> {
  const user = await sessionUser();
  if (!user) return null;
  try {
    return await loadViewer(user.id);
  } catch {
    return null;
  }
});

export async function requireProfile(): Promise<CrmProfile> {
  if (!crmConfigured()) redirect("/admin/login");
  const profile = await currentProfile();
  if (!profile) redirect("/admin/logout");
  return profile;
}

/**
 * The session's user id for a read that resolves visibility itself, so it can run alongside requireProfile(). A missing or
 * inactive profile reads nothing (the SQL viewer has no row), and requireProfile() redirects in the same render.
 */
export async function viewerIdForRead(): Promise<string> {
  const user = await sessionUser();
  return user?.id ?? "00000000-0000-0000-0000-000000000000";
}

export async function requirePermission(key: Viewer["permissions"][number]): Promise<CrmProfile> {
  const profile = await requireProfile();
  if (!profile.permissions.includes(key)) redirect("/admin");
  return profile;
}
