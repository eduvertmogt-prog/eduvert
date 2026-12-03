-- EduVert visual editor: staff, sessions, page drafts, version history and uploaded-file records.
-- Same file in both sites; each site keeps these tables in its own database. Published documents are NOT read from here
-- by visitors: they are copied to Workers KV on publish.

create extension if not exists pgcrypto;

create table if not exists ve_staff (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null,
  role text not null check (role in ('editor', 'publisher', 'admin')),
  password_hash text not null,
  active boolean not null default true,
  failed_count integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists ve_staff_email_idx on ve_staff (lower(email));

-- Only the SHA-256 of each session token is stored; the token itself lives in the HttpOnly cookie.
create table if not exists ve_sessions (
  token_hash text primary key,
  staff_id uuid not null references ve_staff (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists ve_sessions_staff_idx on ve_sessions (staff_id);

create table if not exists ve_pages (
  path text primary key,
  draft jsonb not null default '{"v":1,"elements":{}}'::jsonb,
  draft_rev integer not null default 0,
  draft_updated_at timestamptz,
  draft_updated_by uuid references ve_staff (id),
  published jsonb,
  published_rev integer,
  published_at timestamptz,
  published_by uuid references ve_staff (id)
);

-- Append-only history: every saved draft, publish, unpublish and restore, with who and when.
create table if not exists ve_versions (
  id bigserial primary key,
  path text not null references ve_pages (path),
  kind text not null check (kind in ('draft', 'published', 'unpublished', 'restored')),
  doc jsonb,
  rev integer not null,
  created_at timestamptz not null default now(),
  created_by uuid references ve_staff (id),
  note text
);
create index if not exists ve_versions_path_idx on ve_versions (path, id desc);

create table if not exists ve_media (
  key text primary key,
  filename text not null,
  content_type text not null,
  bytes integer not null,
  uploaded_by uuid references ve_staff (id),
  created_at timestamptz not null default now()
);
