# EduVert CRM

The admissions CRM for EduVert's two teams, Digital Marketing (courses) and Study Abroad (destinations).

- **Enquiries** from both EduVert websites arrive through one database function, `crm_ingest_submission`, which keeps every
  form submission with its attribution, links it to the right contact and student, and opens or updates the case.
- **Cases:** one student, one team, one programme (course or destination), one intake. A parent can enquire for several
  children; one student can have several cases. When details point at different people nothing is merged: the case is
  flagged for review.
- **Teams:** staff see only their team's enquiries unless they are Founders or have been given all teams. Enforced in the
  database for every list, page, search, phone lookup, report, export and change.
- **Work:** claiming and assignment, follow-ups, call logging, each team's own pipeline stages, qualification, payments,
  undo, and an audit trail. Every change carries the version the person saw, so concurrent edits never overwrite.
- **Sign-in:** Google accounts, by invitation only; roles (Founder, Manager, Counsellor) with per-person permissions.

## Stack

Next.js 16, React 19, Better Auth (Google), Postgres (Neon in production), Tailwind CSS 4. Node 24.

## Development

See [docs/local-development.md](docs/local-development.md): a local Postgres, fictional data and test identities.

```bash
npm run dev:local
npm test            # unit tests; the database suites run when CRM_ROLES_TEST_DATABASE_URL is set
npm run lint
```

## Database

`db/migrations/0001_eduvert_baseline.sql` is the schema. Later changes are new numbered files, applied in order by
`scripts/migrate.mjs` (production refused without explicit approval) or `scripts/local/setup.mjs` locally.
