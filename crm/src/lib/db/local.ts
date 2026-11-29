/**
 * Local development only. A database URL on this machine (localhost / 127.0.0.1) is reached with node-postgres instead of
 * Neon's HTTP and WebSocket drivers, which only talk to Neon. Any other host keeps the Neon drivers, so deployed
 * environments are unaffected.
 */
export function isLocalDatabaseUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const { hostname, protocol } = new URL(url);
    return (protocol === "postgres:" || protocol === "postgresql:") && (hostname === "localhost" || hostname === "127.0.0.1");
  } catch {
    return false;
  }
}

/**
 * Test identities (fictional staff, no password) are allowed only when every one of these holds: an explicit opt-in flag,
 * not a production build, a local database, and a localhost app address. Any one missing turns the feature off.
 */
export function localTestAuthEnabled(env: Record<string, string | undefined> = process.env): boolean {
  if (env.EDUVERT_LOCAL_TEST_AUTH !== "true") return false;
  if (env.NODE_ENV === "production") return false;
  if (!isLocalDatabaseUrl(env.DATABASE_URL?.trim())) return false;
  try {
    const { hostname } = new URL(env.BETTER_AUTH_URL ?? "");
    return hostname === "localhost" || hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

/**
 * The QA test suites write and delete rows. They run only against a database on this machine, or against the one host
 * named in EDUVERT_QA_DB_HOST (a throwaway QA branch), and never against EDUVERT_PRODUCTION_DB_HOST.
 */
export function assertTestDatabase(url: string, env: Record<string, string | undefined> = process.env): void {
  let host = "";
  try {
    host = new URL(url).hostname;
  } catch {
    throw new Error("Refusing to run: the test database URL is not valid.");
  }
  const production = env.EDUVERT_PRODUCTION_DB_HOST?.trim();
  if (production && host === production) throw new Error("Refusing to run: this is the production database.");
  const qa = env.EDUVERT_QA_DB_HOST?.trim();
  if (!isLocalDatabaseUrl(url) && !(qa && host === qa)) throw new Error("Refusing to run: not a local database or the QA database.");
}
