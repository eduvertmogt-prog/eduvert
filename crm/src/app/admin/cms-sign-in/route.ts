import { NextResponse, type NextRequest } from "next/server";
import { cmsSites, createCode } from "@/lib/cms/sso";
import { currentProfile } from "@/lib/crm/auth";

/**
 * Step 2 of signing in to a website editor with a CRM account (see lib/cms/sso.ts): an active, signed-in member is sent
 * back to the website with a one-time code. Anyone else goes to the CRM sign-in first and returns here afterwards.
 */
export async function GET(request: NextRequest) {
  const site = request.nextUrl.searchParams.get("site") ?? "";
  const state = request.nextUrl.searchParams.get("state") ?? "";
  const target = cmsSites()[site];
  if (!target || !/^[A-Za-z0-9_-]{16,128}$/.test(state)) return new NextResponse("This website is not set up for CRM sign-in.", { status: 400 });
  const profile = await currentProfile();
  if (!profile) {
    const back = `/admin/cms-sign-in?site=${encodeURIComponent(site)}&state=${encodeURIComponent(state)}`;
    return NextResponse.redirect(new URL(`/admin/login?next=${encodeURIComponent(back)}`, request.url));
  }
  const code = await createCode(profile.id, site);
  const url = new URL("/edit/api/sso", target.origin);
  url.searchParams.set("code", code);
  url.searchParams.set("state", state);
  return NextResponse.redirect(url, { headers: { "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}
