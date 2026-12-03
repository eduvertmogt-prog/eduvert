-- EduVert visual editor, part 2: document keys, built pages and posts, publish checks, CRM sign-in, media library.
-- Same file in both sites. Safe to run on a database that has 001 applied.

-- Documents are keyed "page:/path" or "template:<name>". Rows from part 1 stored plain paths.
alter table ve_versions drop constraint if exists ve_versions_path_fkey;
update ve_pages set path = 'page:' || path where path like '/%';
update ve_versions set path = 'page:' || path where path like '/%';
alter table ve_versions add constraint ve_versions_path_fkey foreign key (path) references ve_pages (path) on update cascade;

alter table ve_pages add column if not exists kind text not null default 'fixed' check (kind in ('fixed', 'template', 'composed', 'post'));
alter table ve_pages add column if not exists title text;
alter table ve_pages add column if not exists template text;
alter table ve_pages add column if not exists created_by uuid references ve_staff (id);
alter table ve_pages add column if not exists created_at timestamptz not null default now();
alter table ve_pages add column if not exists deleted_at timestamptz;

-- Results of the publishing checks the editor runs at desktop, tablet and mobile. Publishing a revision requires a
-- recent passing result for exactly that revision.
create table if not exists ve_checks (
  id bigserial primary key,
  doc_key text not null,
  rev integer not null,
  blocking integer not null,
  warnings integer not null,
  report jsonb not null,
  checked_by uuid references ve_staff (id),
  checker_version integer not null,
  checked_at timestamptz not null default now()
);
create index if not exists ve_checks_doc_idx on ve_checks (doc_key, rev, id desc);

-- Staff can sign in through the CRM (no CMS password), with CMS permissions kept here, separate from CRM roles.
alter table ve_staff alter column password_hash drop not null;
alter table ve_staff add column if not exists crm_user_id text;
create unique index if not exists ve_staff_crm_idx on ve_staff (crm_user_id) where crm_user_id is not null;
alter table ve_sessions add column if not exists via text not null default 'password' check (via in ('password', 'crm'));

-- One-time sign-in codes from the CRM are remembered (hashed) until they expire, so each works only once.
create table if not exists ve_sso_used (
  code_hash text primary key,
  expires_at timestamptz not null
);

alter table ve_media add column if not exists alt text;
alter table ve_media add column if not exists width integer;
alter table ve_media add column if not exists height integer;
alter table ve_media add column if not exists deleted_at timestamptz;
