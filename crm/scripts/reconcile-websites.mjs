// Read-only launch check: every enquiry a website has saved must be in the CRM, either filed (submissions) or waiting in
// the CRM's "Needs correction" queue (intake_held). Prints counts and submission IDs only, never names or contacts.
//
//   CRM_DATABASE_URL=... SA_SITE_DATABASE_URL=... DM_SITE_DATABASE_URL=... node scripts/reconcile-websites.mjs
//
// Optional: SINCE=2026-12-01T00:00:00+05:30 to check only enquiries saved after the launch moment.
// Exit code 0 when nothing is missing; 1 when any enquiry is missing or still waiting longer than 30 minutes.
import pg from "pg";

const SITES = [
  { site: "sa", env: "SA_SITE_DATABASE_URL", localCopy: "select submission_id::text as id, created_at from enquiries where submission_id is not null" },
  { site: "dm", env: "DM_SITE_DATABASE_URL", localCopy: null },
];
const since = process.env.SINCE ? new Date(process.env.SINCE) : new Date(0);
if (Number.isNaN(since.getTime())) throw new Error("SINCE is not a date.");

async function connect(url, name) {
  if (!url) throw new Error(`${name} is not set.`);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query("set default_transaction_read_only = on");
  return client;
}

const crm = await connect(process.env.CRM_DATABASE_URL, "CRM_DATABASE_URL");
let problems = 0;
try {
  for (const { site, env, localCopy } of SITES) {
    const db = await connect(process.env[env], env);
    try {
      const outbox = (await db.query(
        `select submission_id::text as id, status, attempts, created_at, last_error from crm_outbox where created_at >= $1`,
        [since],
      )).rows;
      // A saved enquiry that never got an outbox row would never be sent (the SA backfill should have queued all of them).
      const unqueued = localCopy
        ? (await db.query(`select c.id from (${localCopy}) c where c.created_at >= $1 and not exists (select 1 from crm_outbox o where o.submission_id::text = c.id)`, [since])).rows.map((row) => row.id)
        : [];
      const ids = outbox.map((row) => row.id);
      const filed = new Set((await crm.query(`select source_submission_id::text as id from submissions where site = $1 and source_submission_id = any($2::uuid[])`, [site, ids])).rows.map((row) => row.id));
      const held = new Map((await crm.query(`select submission_id::text as id, status from intake_held where site = $1 and submission_id = any($2::uuid[])`, [site, ids])).rows.map((row) => [row.id, row.status]));

      const missing = [];
      const waiting = [];
      const count = { saved: outbox.length, filed: 0, heldOpen: 0, heldDiscarded: 0, pendingOnSite: 0, refusedOnSite: 0 };
      for (const row of outbox) {
        if (filed.has(row.id)) count.filed += 1;
        else if (held.get(row.id) === "open") count.heldOpen += 1;
        else if (held.get(row.id) === "discarded") count.heldDiscarded += 1;
        else if (row.status === "pending") {
          count.pendingOnSite += 1;
          if (Date.now() - new Date(row.created_at).getTime() > 30 * 60_000) waiting.push(`${row.id} (attempts ${row.attempts}, ${row.last_error ?? "no error"})`);
        } else if (row.status === "rejected") {
          count.refusedOnSite += 1;
          missing.push(`${row.id} (refused by the CRM: ${row.last_error ?? "no reason"})`);
        } else missing.push(`${row.id} (marked sent on the site, not found in the CRM)`);
      }
      console.log(`\n${site.toUpperCase()}: ${JSON.stringify(count)}`);
      for (const id of unqueued) console.log(`  NOT QUEUED  ${id}`);
      for (const line of missing) console.log(`  MISSING     ${line}`);
      for (const line of waiting) console.log(`  WAITING     ${line}`);
      problems += unqueued.length + missing.length + waiting.length;
    } finally {
      await db.end();
    }
  }
} finally {
  await crm.end();
}
console.log(problems ? `\n${problems} enquiries need attention.` : "\nEvery saved website enquiry is in the CRM (filed or in Needs correction).");
process.exit(problems ? 1 : 0);
