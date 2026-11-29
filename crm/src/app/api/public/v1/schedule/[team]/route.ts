import { publicSchedule } from "@/lib/db/operations";

/**
 * The batch schedule, intake banner and live-class availability a website shows. Published information only: dates,
 * modes and counted seats, never names or contacts. Cached briefly at the edge; a website keeps its last good copy and
 * shows no seat claims at all when it has none.
 */
const TEAMS = new Set(["dm", "sa"]);

export async function GET(_request: Request, { params }: { params: Promise<{ team: string }> }): Promise<Response> {
  const { team } = await params;
  if (!TEAMS.has(team)) return Response.json({ error: "not_found" }, { status: 404 });
  try {
    const schedule = await publicSchedule(team);
    return Response.json(schedule, { headers: { "cache-control": "public, max-age=60, s-maxage=60, stale-while-revalidate=300" } });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
