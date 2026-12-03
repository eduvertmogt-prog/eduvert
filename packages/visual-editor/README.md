# Visual editor (CMS) for the EduVert websites

Staff edit the real pages of the Digital Marketing and Study Abroad websites on a canvas: words, images, colours,
sizes, position, list items, page sections and blog posts. Every edit is a draft until it passes the publishing checks
and someone with permission publishes it. No paid software or service is needed: drafts and history live in the
site's Postgres (Neon free plan), published pages in Workers KV, images in R2, all on Cloudflare's free plan.

This folder is the one place the editor is changed. Each website keeps a copy in `ve/core/` (the sites are separate
repositories and deploy separately), plus its own `ve/site.ts` (fonts, colours, breakpoint, which pages are editable
and their rules) and its section library and post design.

## Updating a website's copy

```sh
node packages/visual-editor/sync.mjs ../path/to/website           # copy src/ into <website>/ve/core
node packages/visual-editor/sync.mjs ../path/to/website --check   # report whether the copy is current
```

`ve/core/MANIFEST.json` records a SHA-256 of every file; the site's test run fails if a copied file was edited by hand.

## What is in `src/`

| File | What it does |
|---|---|
| `schema.ts` | The document format, the site's rules (locks, list sizes, text limits, sections) and the validator the server uses for every save and publish |
| `server.ts`, `api.ts` | Drafts, versions, publishing (only with a fresh, passing check for that exact draft), restore, pages, posts, media, staff access |
| `page.tsx`, `runtime-*.ts` | `vePage()` makes a coded page editable; templates merge a shared design under each page's own words |
| `vite-plugin.ts` | Prepares every element of the site's components at build time (ids, text and image hooks) |
| `editor/` | The editor: canvas, inspector, publishing checks (`checker.ts`), review, history, media library |
| `post.ts`, `post-import.ts` | Blog posts: blocks, safe text markup, importing existing articles |
| `sso.ts` | Sign-in with a CRM account (the CRM side is `crm/src/lib/cms/sso.ts`) |
| `migrations/` | Database tables (run once per site database) |

## Publishing checks

Before publishing, the draft is rendered at desktop (1280px), tablet (820px) and phone (390px) widths and compared
with the original design. Publishing is blocked for text that is hard to read, text or cards overlapping, buttons or
links covered, sideways scrolling, cut-off or empty text, and the same word twice in a row. Problems the coded page
already had are listed separately and never block. The server refuses to publish without a passing check for exactly
that draft (checks expire after an hour, and when the checker is updated).
