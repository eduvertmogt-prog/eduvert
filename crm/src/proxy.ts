import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { crmConfigured } from "@/lib/auth/server";

/** Signed-out pages: sign in, sign out, and the two password-reset steps. */
const PUBLIC = new Set(["/admin/login", "/admin/logout", "/admin/forgot-password", "/admin/reset-password"]);

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  // This deployment is the CRM only: every other path goes to it.
  if (!pathname.startsWith("/admin")) return NextResponse.redirect(new URL("/admin", request.url), 307);
  const isPublicAuth = PUBLIC.has(pathname);
  // Invitation pages are opened before the person has a CRM account; the pages themselves check everything.
  const isInvite = pathname.startsWith("/admin/invite/");
  if (!crmConfigured()) {
    if (isPublicAuth) return NextResponse.next();
    return NextResponse.redirect(new URL("/admin/login", request.url));
  }
  if (isPublicAuth || isInvite) return NextResponse.next();
  // A quick presence check only: every CRM page loads the session and the profile from the database before showing anything.
  if (!getSessionCookie(request, { cookiePrefix: "eduvert" })) return NextResponse.redirect(new URL("/admin/login", request.url));
  return NextResponse.next();
}

export const config = {
  matcher: ["/", "/admin", "/admin/:path*"],
};
