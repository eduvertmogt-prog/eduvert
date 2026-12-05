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
| `server.ts`, `api.ts` | Drafts, versions, publishing (only with a fresh, passing check for that exact draft and no template text left), restore, pages, posts, media, staff access; what visitors see at each address |
| `unfinished.ts` | Template text still on a page (sample words block publishing; generic starter words need a recorded confirmation) |
| `page.tsx`, `runtime-*.ts` | `vePage()` makes a coded page editable; templates merge a shared design under each page's own words |
| `vite-plugin.ts` | Prepares every element of the site's components at build time (ids, text and image hooks) |
| `editor/` | The editor: canvas, inspector, publishing checks (`checker.ts`), review, history, media library, page and post finder (`page-picker.tsx`), formatting buttons for post text (`post-text.tsx`), status words (`status.ts`) |
| `post.ts`, `post-import.ts` | Blog posts: blocks, safe text markup (and writing it back from the formatting buttons), importing existing articles |
| `sso.ts` | Sign-in with a CRM account (the CRM side is `crm/src/lib/cms/sso.ts`) |
| `migrations/` | Database tables (run once per site database) |

## Publishing checks

Before publishing, the draft is rendered at desktop (1280px), tablet (820px) and phone (390px) widths and compared
with the original design. Publishing is blocked for text that is hard to read, text or cards overlapping, buttons or
links covered, sideways scrolling, cut-off or empty text, and the same word twice in a row. Problems the coded page
already had are listed separately and never block. The server refuses to publish without a passing check for exactly
that draft (checks expire after an hour, and when the checker is updated).

## What visitors see

The editor always says what visitors get at the address right now, read from the live store visitors are served
from: the version published from the editor, the site's own original (a coded page, a coded article that a post was
imported from, or the coded design of a shared template), or "page not found" (pages and posts made in the editor
that are not published). Unpublishing says which of these comes back. Each site tells the core which articles exist
in its code through `ve/site-server.ts` (server only).

## Unfinished pages

Each site's section library declares the words its sections start with (`copy` in `ve/library.ts`): "sample" words
are template text that is never real content ("Card name"), "starter" words are generic but may be kept ("How it
works"). Review & publish lists every part still showing them, says where it is and takes staff to it; the server
refuses to publish while sample text is left, and publishes starter words only when staff confirm each one (the
confirmation is saved with the published version in the history). New blog posts, new post blocks, image blocks
without an image and untyped new list items on coded pages are caught the same way.

## Header and footer (every page)

The header and footer are one site-wide document, `template:site` ("Header and footer (every page)"), edited on a
staff-only preview page (`SITE_RULES.shared.path`; visitors get "page not found").

- **Shared files:** the site's `vite.config.ts` lists them (`VE_SHARED`). The build plugin makes their hooks read
  the site-wide document instead of the page's (`shared.tsx`, `VeShared`), wherever they render.
- **Reads:** visitors get the published copy, one KV read per page view.
- **Locks:** `SiteRules.sharedLocks` locks these parts on every other document, and the server refuses such edits.
  Layout and animations stay in code (geometry locks); words and colours can change.

## Kept out of the editor

- **`data-ve-fixed="<reason>"`:** an element carrying it gets no editor hooks at all. Use it for values another
  system owns, e.g. fees from the CRM's fee table.
- **Forms and animation scripts:** files are left out with `VE_EXCLUDE` in `vite.config.ts`.

## Free-plan settings

- **Images:** stored in R2 (`VE_MEDIA`) when bound. Otherwise they go in KV (`VE_MEDIA_KV`), so no payment method
  is needed.
  - KV free plan: 1 GB, 1,000 writes a day, 25 MB per image.
  - Uploads are capped at 5 MB.
- **Password sign-in:** the editor's own sign-in is off whenever the CRM sign-in is configured, unless
  `VE_LOCAL_SIGNIN=1`. Use that for local testing only.
  - Attempts are counted atomically, and unknown accounts cost the same time as known ones.
- **CRM sign-in errors:** only codes travel in the address (`sso-messages.ts`).
