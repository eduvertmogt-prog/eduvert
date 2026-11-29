/**
 * EduVert outbox scheduler: a Cloudflare Worker with a cron trigger. Every few minutes it asks each website to send the
 * enquiries still waiting for the CRM (POST /api/crm-outbox/drain, each site with its own bearer token). Each site then
 * reports its queue to the CRM, which shows staff anything stuck. Logs carry counts and status codes only.
 *
 * Configuration (per environment, never in the repository):
 *   vars:    SA_DRAIN_URL, DM_DRAIN_URL      e.g. https://<site>/api/crm-outbox/drain
 *   secrets: SA_DRAIN_TOKEN, DM_DRAIN_TOKEN  the matching CRM_OUTBOX_DRAIN_TOKEN of each site
 */
const SITES = [
  { site: "sa", url: "SA_DRAIN_URL", token: "SA_DRAIN_TOKEN" },
  { site: "dm", url: "DM_DRAIN_URL", token: "DM_DRAIN_TOKEN" },
];

export async function runDrains(env, fetchImpl = fetch) {
  return Promise.all(
    SITES.map(async ({ site, url, token }) => {
      const target = env[url];
      const secret = env[token];
      if (!target || !secret) return { site, ok: false, status: null, error: "not configured" };
      try {
        const response = await fetchImpl(target, {
          method: "POST",
          headers: { authorization: `Bearer ${secret}` },
          signal: AbortSignal.timeout(25_000),
        });
        const body = await response.json().catch(() => ({}));
        const counts = Object.fromEntries(["sent", "retried", "rejected", "pending"].map((key) => [key, Number(body[key] ?? 0)]));
        return { site, ok: response.ok, status: response.status, ...counts };
      } catch (error) {
        return { site, ok: false, status: null, error: error instanceof Error ? error.name : "error" };
      }
    }),
  );
}

export default {
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runDrains(env).then((results) => {
        for (const result of results) console.log(JSON.stringify(result));
        // A site that cannot be reached is also visible in the CRM (the site stops reporting), so nothing fails silently.
      }),
    );
  },
  // No public HTTP surface: the Worker only runs on its schedule.
  async fetch() {
    return new Response("Not found", { status: 404 });
  },
};
