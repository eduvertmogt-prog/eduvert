# EduVert CRM: local development

The CRM runs entirely on your machine with fictional data. No live credentials are needed.

## One-time setup

```bash
npm ci
node scripts/local/db.mjs start                 # Postgres 17 in ./.local-db on 127.0.0.1:54330; keep it running
node scripts/local/setup.mjs                    # recreate eduvert_crm_dev, apply the migrations, load scripts/local/seed.sql
node scripts/local/setup.mjs eduvert_crm_test   # a separate database for the database test suites
```

Create `.env.local` (gitignored):

```dotenv
DATABASE_URL=postgresql://eduvert:eduvert@127.0.0.1:54330/eduvert_crm_dev
BETTER_AUTH_URL=http://localhost:3100
BETTER_AUTH_SECRET=<openssl rand -base64 36>
GOOGLE_CLIENT_ID=000000000000-eduvertlocaltest.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=local-placeholder-not-a-google-secret
EDUVERT_LOCAL_TEST_AUTH=true
```

## Run

```bash
npm run dev:local     # loopback only; open http://localhost:3100/admin/login and pick a test identity
CRM_ROLES_TEST_DATABASE_URL=postgresql://eduvert:eduvert@127.0.0.1:54330/eduvert_crm_test npm test
```

## How local differs from deployed

- **Database driver:** a database on localhost or 127.0.0.1 is reached with node-postgres. Every other host uses the Neon
  drivers (`src/lib/db/local.ts`, `src/lib/db/client.ts`, `src/lib/auth/server.ts`).
- **Test identities:** fictional staff on the reserved `.test` domain sign in without Google, through
  `POST /api/auth/local-test/sign-in`. The route and the login panel exist only when **all** of these hold:
  `EDUVERT_LOCAL_TEST_AUTH=true`, not a production build, not a hosted preview, a local database, and a localhost
  `BETTER_AUTH_URL`. The session still goes through the CRM's session hook, so only active CRM members can sign in.
- **Google sign-in:** the placeholder client lets the CRM start, but Google sign-in itself cannot work locally.

## Keep the dev server on this machine

`npm run dev:local` binds Next to 127.0.0.1. Plain `next dev` listens on every network interface, which would let anyone
on the same Wi-Fi reach the test sign-in. The sign-in endpoint also refuses requests whose Host is not localhost, but a
Host header can be forged, so the loopback binding is the guard that matters.

## QA databases

The QA test suites write and delete rows. They refuse any database that is not on this machine, unless its host is named
in `EDUVERT_QA_DB_HOST`, and always refuse `EDUVERT_PRODUCTION_DB_HOST`.
