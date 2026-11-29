# EduVert CMS

A Payload CMS service for the EduVert websites' content (courses, blog posts, the Study Abroad home sections), with drafts,
preview and versions. **Status: proof of concept**, run locally against a throwaway database; not deployed.

## What it contains

- Collections: `Courses`, `Posts`, `Media`, `Users`; global: `SaHomeReach` (a Study Abroad home section).
- Drafts and versions with restore; published content is public, drafts need a signed-in editor or the preview key.
- On publish, the CMS asks each website to revalidate the affected pages (`src/hooks/revalidate.ts`).

## Local development

```bash
pnpm install
node scripts/test-db.mjs          # local throwaway Postgres on 127.0.0.1:54329
cp .env.example .env              # fill PAYLOAD_SECRET and SITE_PREVIEW_SECRET with random strings
pnpm dev                          # http://127.0.0.1:3000/admin (use 127.0.0.1, not localhost)
pnpm tsx scripts/seed.ts          # sample course and editor accounts; prints the generated passwords
```

The websites read published content over the CMS API; their preview mode uses `CMS_PREVIEW_API_KEY` from the seed output.
