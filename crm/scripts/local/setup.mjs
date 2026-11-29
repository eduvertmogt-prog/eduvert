// LOCAL DEVELOPMENT ONLY. Recreates a local database, applies every migration in db/migrations in order (recording them
// in schema_migrations like scripts/migrate.mjs), then loads the fictional seed.
//   node scripts/local/setup.mjs [database]          default database: eduvert_crm_dev
// Refuses any host other than 127.0.0.1 / localhost.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";

const name = process.argv[2] ?? "eduvert_crm_dev";
if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new Error("Use a plain database name.");
const server = "postgresql://eduvert:eduvert@127.0.0.1:54330";
const url = `${server}/${name}`;

const admin = new pg.Client({ connectionString: `${server}/postgres` });
await admin.connect();
await admin.query(`drop database if exists ${name} with (force)`);
await admin.query(`create database ${name}`);
await admin.end();

const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(`create table if not exists public.schema_migrations (
  version text primary key, name text not null, checksum text not null, applied_at timestamptz not null default now(), note text)`);

const dir = fileURLToPath(new URL("../../db/migrations/", import.meta.url));
for (const file of readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort()) {
  const text = readFileSync(dir + file, "utf8");
  await client.query(text);
  await client.query(`insert into schema_migrations (version, name, checksum, note) values ($1, $2, $3, 'local') on conflict (version) do nothing`, [
    file.slice(0, 4),
    file,
    createHash("sha256").update(text).digest("hex"),
  ]);
  console.log("applied", file);
}

const seed = fileURLToPath(new URL("./seed.sql", import.meta.url));
await client.query(readFileSync(seed, "utf8"));
console.log(`seeded ${name}`);
await client.end();
console.log(`DATABASE_URL=${url}`);
