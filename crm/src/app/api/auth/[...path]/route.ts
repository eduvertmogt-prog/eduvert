import { NextResponse } from "next/server";
import { authEnv, crmAuth, crmConfigured, isOpenAuthRoute } from "@/lib/auth/server";
import { localTestAuthEnabled } from "@/lib/db/local";

type AuthContext = { params: Promise<{ path: string[] }> };

async function handle(request: Request, context: AuthContext) {
  if (!crmConfigured()) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  const { path } = await context.params;
  if (!isOpenAuthRoute(request.method, path ?? [], localTestAuthEnabled())) return NextResponse.json({ error: "not_found" }, { status: 404 });
  // Every POST (start sign-in, sign out) must come from the CRM's own pages. Better Auth checks Origin only when cookies are
  // sent; this refuses cross-site requests outright, with or without cookies.
  if (request.method !== "GET") {
    const origin = request.headers.get("origin");
    const own = new URL(authEnv()!.baseUrl).origin;
    if (origin !== own || request.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  const auth = crmAuth();
  if (!auth) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  return auth.handler(request);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;
export const PATCH = handle;
