import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";
import { crmConfigured } from "@/lib/auth/server";

const proxyLoadedAt = performance.now();

export async function proxy(request: NextRequest) {
  const entered = performance.now();
  const traceHomePost = request.method === "POST" && request.nextUrl.pathname === "/";
  const { pathname } = request.nextUrl;
  // This deployment is the CRM only: every other path goes to it.
  if (!pathname.startsWith("/admin")) return finish(NextResponse.redirect(new URL("/admin", request.url), 307));
  const isPublicAuth = pathname === "/admin/login" || pathname === "/admin/logout";
  // Invitation pages are opened before the person has a CRM account; the pages themselves check everything.
  const isInvite = pathname.startsWith("/admin/invite/");
  if (!crmConfigured()) {
    if (isPublicAuth) return finish(NextResponse.next());
    return finish(NextResponse.redirect(new URL("/admin/login", request.url)));
  }
  if (isPublicAuth || isInvite) return finish(NextResponse.next());
  // A quick presence check only: every CRM page loads the session and the profile from the database before showing anything.
  if (!getSessionCookie(request, { cookiePrefix: "eduvert" })) return finish(NextResponse.redirect(new URL("/admin/login", request.url)));
  return finish(NextResponse.next());

  function finish(response: NextResponse): NextResponse {
    if (traceHomePost) {
      console.info(
        JSON.stringify({
          source: "plan_proxy",
          bootMs: Math.round(proxyLoadedAt),
          ageMs: Math.round(entered - proxyLoadedAt),
          handlerMs: Math.round(performance.now() - entered),
        }),
      );
    }
    return response;
  }
}

export const config = {
  matcher: ["/", "/preview/:path*", "/privacy", "/terms", "/admin", "/admin/:path*"],
};
