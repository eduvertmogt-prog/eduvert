// LOCAL DEVELOPMENT ONLY. A throwaway Postgres 17 kept in ./.local-db, listening on 127.0.0.1:54330.
//   node scripts/local/db.mjs start     start (initialises on first run); Ctrl+C stops it
//   node scripts/local/db.mjs reset     delete ./.local-db
import EmbeddedPostgres from "embedded-postgres";
import { existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const databaseDir = fileURLToPath(new URL("../../.local-db", import.meta.url));
const port = 54330;

if (process.argv[2] === "reset") {
  rmSync(databaseDir, { recursive: true, force: true });
  console.log("Removed .local-db");
  process.exit(0);
}

const pg = new EmbeddedPostgres({
  databaseDir,
  user: "eduvert",
  password: "eduvert",
  port,
  persistent: true,
  postgresFlags: ["-c", "listen_addresses=127.0.0.1"],
});
const fresh = !existsSync(`${databaseDir}/PG_VERSION`);
if (fresh) await pg.initialise();
await pg.start();
console.log(`Local Postgres ready on 127.0.0.1:${port} (user eduvert)`);
const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
