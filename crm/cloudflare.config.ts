import { bindings, defineConfig, defineWorker } from "cf/config";

/**
 * The EduVert CRM Worker. One Worker per environment: deploy staging as "eduvert-crm-staging" (CF_ENV=staging) and
 * production as "eduvert-crm". Every value below is a secret set per Worker with the Cloudflare CLI; none is in the
 * repository. BETTER_AUTH_URL is the Worker's own address (for example https://eduvert-crm-staging.<subdomain>.workers.dev).
 */
const name = process.env.CF_ENV === "production" ? "eduvert-crm" : "eduvert-crm-staging";

export default defineConfig({
  worker: defineWorker({
    name,
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-11-03",
    compatibilityFlags: ["nodejs_compat"],
    // Workers Logs: every request's CPU time and outcome (including CPU-limit errors), kept by Cloudflare for a few days.
    // Logs carry no request bodies; the CRM never logs personal data.
    observability: { enabled: true, headSamplingRate: 1 },
    // Checking a password takes about 100 ms of CPU (scrypt): this Worker needs the Workers Paid plan (default 30 s limit).
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      DATABASE_URL: bindings.secret(),
      BETTER_AUTH_URL: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Each website's intake signing key (the same value as that site's CRM_INTAKE_SECRET).
      INTAKE_SECRET_SA: bindings.secret(),
      INTAKE_SECRET_DM: bindings.secret(),
      // Email: "resend" with an API key and sender, or "capture" on staging for automated tests.
      EMAIL_PROVIDER: bindings.secret(),
      RESEND_API_KEY: bindings.secret(),
      EMAIL_FROM: bindings.secret(),
      EMAIL_REPLY_TO: bindings.secret(),
      // Website editors sign in with their CRM account: each website's address and shared secret, as JSON
      // ({"dm":{"origin":"https://…","secret":"…"},"sa":{…}}). The same secret is that website's CRM_SSO_SECRET.
      CMS_SITES: bindings.secret(),
    },
  }),
});
