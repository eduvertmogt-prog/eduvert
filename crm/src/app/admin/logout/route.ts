import { NextResponse } from "next/server";
import { crmAuth } from "@/lib/auth/server";

/**
 * Ends the session (deletes its row and clears the cookie), then returns to the login page with a plain "signed out"
 * notice. The same notice whether the person signed out or their access ended, so nothing about the account is revealed
 * (decision F19).
 */
export async function GET(request: Request) {
  const url = new URL("/admin/login", request.url);
  url.searchParams.set("signed_out", "1");
  url.searchParams.set("cleared", "1");
  const response = NextResponse.redirect(url);
  const auth = crmAuth();
  if (auth) {
    try {
      const result = await auth.api.signOut({ headers: request.headers, asResponse: true });
      for (const cookie of result.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
    } catch {
      // The redirect below still leaves the CRM; the page will not treat a dead session as signed in.
    }
  }
  return response;
}
