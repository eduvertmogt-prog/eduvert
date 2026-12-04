import { NextResponse, type NextRequest } from "next/server";
import { cmsSites, memberActive, sameSecret } from "@/lib/cms/sso";

/**
 * Step 4 of the website editors' CRM sign-in (see lib/cms/sso.ts): a website's server asks whether a member it let in
 * is still active. Called server to server with the website's own secret; never by a browser. Answers only yes or no.
 */
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => null)) as { site?: unknown; member?: unknown } | null;
  const site = typeof body?.site === "string" ? body.site : "";
  const target = cmsSites()[site];
  const secret = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!target || !sameSecret(secret, target.secret)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  return NextResponse.json({ active: await memberActive(body?.member) }, { headers: { "cache-control": "no-store" } });
}
