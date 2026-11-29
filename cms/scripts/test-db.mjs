// Isolated PoC database: a throwaway Postgres 17 that lives entirely in ./.poc-db.
// It never reads DATABASE_URL from the environment, so it cannot touch Neon or production.
//
//   node scripts/test-db.mjs        start (initialises on first run), Ctrl+C to stop
//   node scripts/test-db.mjs reset  delete ./.poc-db and exit
import EmbeddedPostgres from 'embedded-postgres'
import { existsSync, rmSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const databaseDir = resolve(root, '.poc-db')
const port = 54329
const database = 'eduvert_cms_poc'

if (process.argv[2] === 'reset') {
  rmSync(databaseDir, { recursive: true, force: true })
  console.log(`Removed ${databaseDir}`)
  process.exit(0)
}

const pg = new EmbeddedPostgres({
  databaseDir,
  user: 'payload',
  password: 'payload',
  port,
  persistent: true,
  // Listen on loopback only.
  postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
})

const fresh = !existsSync(resolve(databaseDir, 'PG_VERSION'))
if (fresh) await pg.initialise()
await pg.start()
if (fresh) await pg.createDatabase(database)

console.log(`PoC Postgres ready: postgresql://payload:payload@127.0.0.1:${port}/${database}`)

const stop = async () => {
  await pg.stop()
  process.exit(0)
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
