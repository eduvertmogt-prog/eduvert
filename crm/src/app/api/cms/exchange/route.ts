import { NextResponse, type NextRequest } from "next/server";
import { cmsSites, consumeCode, sameSecret } from "@/lib/cms/sso";

/**
 * Step 3 of signing in to a website editor (see lib/cms/sso.ts): the website's server swaps a one-time code for the
 * member's id, email and name. Called server to server with the website's own secret; never by a browser.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { site?: unknown; code?: unknown } | null;
  const site = typeof body?.site === "string" ? body.site : "";
  const target = cmsSites()[site];
  const secret = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!target || !sameSecret(secret, target.secret)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const member = await consumeCode(body?.code, site);
  if (!member) return NextResponse.json({ error: "This sign-in link has expired or was already used." }, { status: 400 });
  return NextResponse.json({ member }, { headers: { "cache-control": "no-store" } });
}
