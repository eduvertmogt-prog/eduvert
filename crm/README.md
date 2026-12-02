# EduVert CRM

The CRM for EduVert's two teams, Digital Marketing (courses) and Study Abroad (destinations).

- **Enquiries** from both EduVert websites arrive through one database function, `crm_ingest_submission`, which keeps every
  form submission with its attribution, links it to the right contact and student, and opens or updates the case.
- **Cases:** Digital Marketing: one student, one course, one intake month. Study Abroad: one student and intake month,
  listing every destination asked about. A parent can enquire for several children. Every enquiry needs an Indian mobile
  number; one saved without the name or email is labelled Incomplete until its owner completes it. When details point at
  someone else nothing is merged or overwritten: the case is labelled Likely Duplicate.
- **Teams:** staff work in the teams they belong to (someone in both also has a combined view). Enforced in the database
  for every list, page, search, phone lookup, report, export and change.
- **Work:** claiming and assignment with per-team case limits, follow-ups, call logging, each team's own editable pipeline
  stages, qualification, fees and payments (Token Deposit, Complete Payment, refunds and discounts), undo, and an audit
  trail. Every change carries the version the person saw, so concurrent edits never overwrite.
- **Sign-in:** email and password, by invitation only; roles (Founder, Manager, Counsellor) with per-person permissions.
- **Not in the CRM:** batches, waitlists and live classes; nothing from the CRM is shown on the public websites.

The business rules and the decisions behind them are listed in `../../eduvert-crm-decisions.md` (December 2026).

## Stack

Next.js 16, React 19, Better Auth (email and password), Postgres (Neon in production), Tailwind CSS 4. Node 24.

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
