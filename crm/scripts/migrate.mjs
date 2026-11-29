// Applies db/migrations/NNNN_*.sql in order, each in its own transaction, and records it in schema_migrations with a
// checksum. Files already recorded are skipped; a recorded file whose checksum changed stops the run.
//
//   node scripts/migrate.mjs --env MIGRATE_DATABASE_URL [--baseline 0005] [--dry-run]
//
// --env names the environment variable holding a DIRECT (unpooled) connection string; the value is never printed.
// --baseline records 0001..N as already applied without running them (for databases created before the ledger existed).
// Production is refused unless --production-approved is passed; that flag is for the separately authorised Production run.
// --reapply NNNN (development and QA only, never Production) re-runs an already-applied, idempotent file that was amended
// before release and records its new checksum.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@neondatabase/serverless";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const envName = value("--env");
const url = envName ? process.env[envName]?.trim() : "";
if (!url) {
  console.error("Set --env to the name of a variable holding a direct connection string.");
  process.exit(2);
}
const host = new URL(url).host;
// The production database host (for example ep-xxxx.region.aws.neon.tech) is set in EDUVERT_PRODUCTION_DB_HOST.
const productionHost = process.env.EDUVERT_PRODUCTION_DB_HOST?.trim() ?? "";
const production = productionHost !== "" && host.split(":")[0] === productionHost;
if (production && !flag("--production-approved")) {
  console.error("Refusing: this is the Production database. The Production migration needs separate approval.");
  process.exit(2);
}
console.log(`database host: ${host.split(".")[0]} (${production ? "PRODUCTION" : "not production"})`);

const dir = fileURLToPath(new URL("../db/migrations/", import.meta.url));
const files = readdirSync(dir).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
const checksum = (text) => createHash("sha256").update(text).digest("hex");

const client = new Client(url);
await client.connect();
try {
  const dryRun = flag("--dry-run");
  // A dry run writes nothing at all: no ledger table, no baseline rows, no migrations.
  const ledger = (await client.query(`select to_regclass('public.schema_migrations') is not null as present`)).rows[0].present;
  if (!dryRun) {
    await client.query(`create table if not exists public.schema_migrations (
      version text primary key, name text not null, checksum text not null, applied_at timestamptz not null default now(), note text)`);
  }
  const baseline = value("--baseline");
  if (baseline && !dryRun) {
    for (const name of files.filter((file) => file.slice(0, 4) <= baseline)) {
      const sum = checksum(readFileSync(dir + name, "utf8"));
      await client.query(
        `insert into public.schema_migrations (version, name, checksum, note) values ($1, $2, $3, 'baseline: applied before the ledger existed')
         on conflict (version) do nothing`,
        [name.slice(0, 4), name, sum],
      );
    }
  }
  const reapply = value("--reapply");
  if (reapply && !dryRun) {
    if (production) throw new Error("--reapply is never allowed on Production.");
    const name = files.find((file) => file.startsWith(`${reapply}_`));
    if (!name) throw new Error(`No migration ${reapply}`);
    const text = readFileSync(dir + name, "utf8");
    await client.query("begin");
    await client.query(text);
    await client.query(`update public.schema_migrations set checksum = $2, note = 'amended before release and re-applied', applied_at = now() where version = $1`, [reapply, checksum(text)]);
    await client.query("commit");
    console.log(`reapply ${name}`);
  }
  const applied = new Map(
    ledger || !dryRun ? (await client.query(`select version, checksum from public.schema_migrations`)).rows.map((row) => [row.version, row.checksum]) : [],
  );
  if (dryRun && baseline) {
    for (const name of files.filter((file) => file.slice(0, 4) <= baseline)) if (!applied.has(name.slice(0, 4))) applied.set(name.slice(0, 4), checksum(readFileSync(dir + name, "utf8")));
  }
  for (const name of files) {
    const version = name.slice(0, 4);
    const text = readFileSync(dir + name, "utf8");
    const sum = checksum(text);
    if (applied.has(version)) {
      if (applied.get(version) !== sum) {
        console.error(`STOP   ${name} changed after it was applied here. Write a new migration instead of editing an applied one.`);
        process.exit(1);
      }
      console.log(`skip   ${name}`);
      continue;
    }
    if (dryRun) {
      console.log(`would apply ${name}`);
      continue;
    }
    await client.query("begin");
    try {
      await client.query(text);
      await client.query(`insert into public.schema_migrations (version, name, checksum) values ($1, $2, $3)`, [version, name, sum]);
      await client.query("commit");
      console.log(`apply  ${name}`);
    } catch (error) {
      await client.query("rollback");
      console.error(`FAILED ${name}: ${error.message}`);
      process.exit(1);
    }
  }
} finally {
  await client.end();
}
