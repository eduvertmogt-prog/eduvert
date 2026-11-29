-- EduVert CRM: baseline schema. Apply to an empty Postgres database (Neon in production). Later changes are new
-- numbered files in this folder, applied in order by scripts/migrate.mjs (or scripts/local/setup.mjs locally).
--
-- People and access
--   profiles, auth_* (Better Auth: Google sign-in and sessions), crm_invitations, crm_role (founder, sales_manager,
--   sales_associate) with a permission catalog, role defaults and per-person overrides; every change is logged in
--   crm_permission_changes. teams (dm = Digital Marketing, sa = Study Abroad) and profile_teams; crm_access_level,
--   crm_can_edit and crm_viewer_teams decide what each person may see and change, per team.
--
-- Enquiries
--   contacts (phone and email are not unique: families share them), students, student_contacts (relationship),
--   submissions (every website form submission as received, with its attribution; append-only), contact_conflicts
--   (details that point at different people; reviewed by a person, never merged automatically).
--   crm_ingest_submission(jsonb) is the single entry point for website enquiries: idempotent per (site, submission id).
--
-- Cases
--   leads: one student, one team, one programme (course or destination), one intake; at most one OPEN case per
--   combination. pipeline_stages holds each team's stages, each mapped to a phase (lead_status) kept in step by
--   crm_sync_stage. Ownership (claim, assign, requests: lead_ownership_*), follow_ups, lead_activities (the timeline)
--   and every write carry the version the person saw (leads.updated_at), so concurrent edits never overwrite.

set check_function_bodies = false;
set client_min_messages = warning;

create extension if not exists pg_trgm;
create extension if not exists pgcrypto;

create type public.activity_type as enum ('lead_submitted', 'status_changed', 'lead_claimed', 'lead_assigned', 'lead_reassigned', 'lead_reopened', 'no_answer', 'spoke_to_prospect', 'call_back_requested', 'contact_other', 'whatsapp_opened', 'dialler_opened', 'note_added', 'follow_up_scheduled', 'follow_up_completed', 'follow_up_rescheduled', 'deal_won', 'deal_lost', 'quality_changed', 'lead_qualified', 'qualification_cleared', 'qualification_restored', 'payment_recorded', 'lead_released', 'ownership_requested', 'ownership_request_declined', 'submission_received', 're_enquired', 'contact_conflict_flagged', 'stage_changed', 'contact_conflict_resolved');
create type public.crm_role as enum ('founder', 'sales_manager', 'sales_associate');
create type public.follow_up_status as enum ('pending', 'completed', 'cancelled');
create type public.form_status as enum ('incomplete', 'complete');
create type public.lead_quality as enum ('unrated', 'hot', 'warm', 'cold');
create type public.lead_status as enum ('new', 'contacting', 'interested', 'proposal_sent', 'won', 'lost');
create type public.user_role as enum ('admin', 'team_member');

create table public.auth_account (
  id uuid default gen_random_uuid() not null,
  "accountId" text not null,
  "providerId" text not null,
  "userId" uuid not null,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamp with time zone,
  "refreshTokenExpiresAt" timestamp with time zone,
  scope text,
  password text,
  "createdAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamp with time zone not null,
  constraint auth_account_pkey PRIMARY KEY (id),
  constraint auth_account_provider_identity_key UNIQUE ("providerId", "accountId")
);
comment on table public.auth_account is 'Linked Google identities ("accountId" = Google sub). Provider tokens are never stored.';

create table public.auth_rate_limit (
  id uuid default gen_random_uuid() not null,
  key text not null,
  count integer not null,
  "lastRequest" bigint not null,
  constraint auth_rate_limit_pkey PRIMARY KEY (id),
  constraint auth_rate_limit_key_key UNIQUE (key)
);

create table public.auth_session (
  id uuid default gen_random_uuid() not null,
  "expiresAt" timestamp with time zone not null,
  token text not null,
  "createdAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamp with time zone not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" uuid not null,
  constraint auth_session_pkey PRIMARY KEY (id),
  constraint auth_session_token_key UNIQUE (token)
);
comment on table public.auth_session is 'CRM sign-in sessions. Deleted on sign-out and when the person is deactivated.';

create table public.auth_user (
  id uuid default gen_random_uuid() not null,
  name text not null,
  email text not null,
  "emailVerified" boolean not null,
  image text,
  "createdAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  constraint auth_user_pkey PRIMARY KEY (id),
  constraint auth_user_email_key UNIQUE (email)
);
comment on table public.auth_user is 'CRM sign-in identities (Better Auth). id = profiles.id for every CRM account.';

create table public.auth_verification (
  id uuid default gen_random_uuid() not null,
  identifier text not null,
  value text not null,
  "expiresAt" timestamp with time zone not null,
  "createdAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  "updatedAt" timestamp with time zone default CURRENT_TIMESTAMP not null,
  constraint auth_verification_pkey PRIMARY KEY (id)
);

create table public.contact_conflicts (
  id uuid default gen_random_uuid() not null,
  submission_id uuid not null,
  contact_id uuid not null,
  other_contact_id uuid not null,
  reason text not null,
  status text default 'open'::text not null,
  resolved_by uuid,
  resolved_at timestamp with time zone,
  note text,
  created_at timestamp with time zone default now() not null,
  constraint contact_conflicts_pkey PRIMARY KEY (id),
  constraint contact_conflicts_check CHECK ((contact_id <> other_contact_id)),
  constraint contact_conflicts_check1 CHECK (((status = 'open'::text) = (resolved_at IS NULL))),
  constraint contact_conflicts_note_check CHECK (((note IS NULL) OR (length(note) <= 500))),
  constraint contact_conflicts_reason_check CHECK ((reason = ANY (ARRAY['phone_and_email_differ'::text, 'shared_phone'::text, 'shared_email'::text]))),
  constraint contact_conflicts_status_check CHECK ((status = ANY (ARRAY['open'::text, 'same_person'::text, 'different_people'::text])))
);

create table public.contacts (
  id uuid default gen_random_uuid() not null,
  full_name text not null,
  phone text,
  email text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint contacts_pkey PRIMARY KEY (id),
  constraint contacts_check CHECK (((phone IS NOT NULL) OR (email IS NOT NULL))),
  constraint contacts_email_check CHECK (((email IS NULL) OR ((email = lower(btrim(email))) AND (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text)))),
  constraint contacts_full_name_check CHECK (((length(btrim(full_name)) >= 1) AND (length(btrim(full_name)) <= 120))),
  constraint contacts_phone_check CHECK (((phone IS NULL) OR (phone ~ '^\+[1-9][0-9]{6,14}$'::text)))
);

create table public.crm_invitations (
  id uuid default gen_random_uuid() not null,
  email text not null,
  name text not null,
  crm_role crm_role not null,
  token_hash text not null,
  created_by uuid not null,
  created_at timestamp with time zone default now() not null,
  expires_at timestamp with time zone not null,
  revoked_at timestamp with time zone,
  revoked_by uuid,
  accepted_at timestamp with time zone,
  accepted_profile_id uuid,
  team_ids text[] default '{}'::text[] not null,
  constraint crm_invitations_pkey PRIMARY KEY (id),
  constraint crm_invitations_check CHECK ((expires_at > created_at)),
  constraint crm_invitations_check1 CHECK ((NOT ((revoked_at IS NOT NULL) AND (accepted_at IS NOT NULL)))),
  constraint crm_invitations_email_check CHECK (((email = lower(btrim(email))) AND (email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'::text))),
  constraint crm_invitations_name_check CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 80))),
  constraint crm_invitations_token_hash_check CHECK ((token_hash ~ '^[0-9a-f]{64}$'::text)),
  constraint crm_invitations_token_hash_key UNIQUE (token_hash)
);

create table public.crm_onboarding (
  profile_id uuid not null,
  tour_version integer not null,
  tour_status text not null,
  updated_at timestamp with time zone default now() not null,
  constraint crm_onboarding_pkey PRIMARY KEY (profile_id),
  constraint crm_onboarding_tour_status_check CHECK ((tour_status = ANY (ARRAY['completed'::text, 'dismissed'::text]))),
  constraint crm_onboarding_tour_version_check CHECK (((tour_version >= 1) AND (tour_version <= 1000)))
);
comment on table public.crm_onboarding is 'Guided tour completion or dismissal, one row per person. No lead data.';

create table public.crm_permission_catalog (
  key text not null,
  label text not null,
  description text not null,
  sort integer not null,
  requires text,
  lock_founder boolean,
  lock_sales_manager boolean,
  lock_sales_associate boolean,
  constraint crm_permission_catalog_pkey PRIMARY KEY (key),
  constraint crm_permission_catalog_key_check CHECK ((key ~ '^[a-z]+\.[a-z_]+$'::text))
);

create table public.crm_permission_changes (
  id uuid default gen_random_uuid() not null,
  actor_id uuid not null,
  change_kind text not null,
  target_user_id uuid,
  target_role crm_role,
  permission_key text,
  target_invitation_id uuid,
  old_value text,
  new_value text,
  created_at timestamp with time zone default now() not null,
  constraint crm_permission_changes_pkey PRIMARY KEY (id),
  constraint crm_permission_changes_change_kind_check CHECK ((change_kind = ANY (ARRAY['role_default'::text, 'user_override'::text, 'user_role'::text, 'user_active'::text, 'user_name'::text, 'capacity'::text, 'invite_created'::text, 'invite_revoked'::text, 'invite_accepted'::text, 'user_teams'::text])))
);

create table public.crm_phone_lookups (
  id uuid default gen_random_uuid() not null,
  actor_id uuid not null,
  outcome text not null,
  created_at timestamp with time zone default now() not null,
  constraint crm_phone_lookups_pkey PRIMARY KEY (id)
);

create table public.crm_role_permissions (
  role crm_role not null,
  key text not null,
  granted boolean not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint crm_role_permissions_pkey PRIMARY KEY (role, key)
);

create table public.crm_settings (
  id integer default 1 not null,
  associate_capacity integer default 20 not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid,
  constraint crm_settings_pkey PRIMARY KEY (id),
  constraint crm_settings_associate_capacity_check CHECK (((associate_capacity >= 1) AND (associate_capacity <= 500))),
  constraint crm_settings_id_check CHECK ((id = 1))
);

create table public.crm_user_permissions (
  user_id uuid not null,
  key text not null,
  granted boolean not null,
  updated_at timestamp with time zone default now() not null,
  updated_by uuid not null,
  constraint crm_user_permissions_pkey PRIMARY KEY (user_id, key)
);

create table public.follow_ups (
  id uuid default gen_random_uuid() not null,
  lead_id uuid not null,
  assigned_to uuid not null,
  due_at timestamp with time zone not null,
  note text default ''::text not null,
  status follow_up_status default 'pending'::follow_up_status not null,
  completed_at timestamp with time zone,
  completed_by uuid,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint follow_ups_pkey PRIMARY KEY (id)
);

create table public.lead_activities (
  id uuid default gen_random_uuid() not null,
  lead_id uuid not null,
  actor_user_id uuid,
  activity_type activity_type not null,
  previous_value text,
  new_value text,
  note text,
  created_at timestamp with time zone default now() not null,
  constraint lead_activities_pkey PRIMARY KEY (id)
);

create table public.lead_ownership_events (
  id uuid default gen_random_uuid() not null,
  lead_id uuid not null,
  kind text not null,
  previous_owner uuid,
  new_owner uuid,
  actor_id uuid not null,
  reason_code text,
  reason_note text,
  request_id uuid,
  created_at timestamp with time zone default clock_timestamp() not null,
  constraint lead_ownership_events_pkey PRIMARY KEY (id),
  constraint lead_ownership_events_check CHECK (((kind <> ALL (ARRAY['reassign'::text, 'release'::text])) OR (reason_code IS NOT NULL))),
  constraint lead_ownership_events_check1 CHECK (((reason_code IS DISTINCT FROM 'other'::text) OR (length(btrim(COALESCE(reason_note, ''::text))) >= 3))),
  constraint lead_ownership_events_check2 CHECK (((kind = 'release'::text) = (new_owner IS NULL))),
  constraint lead_ownership_events_kind_check CHECK ((kind = ANY (ARRAY['claim'::text, 'assign'::text, 'reassign'::text, 'release'::text]))),
  constraint lead_ownership_events_reason_code_check CHECK ((reason_code = ANY (ARRAY['workload'::text, 'availability'::text, 'language_region'::text, 'expertise'::text, 'escalation'::text, 'team_change'::text, 'other'::text]))),
  constraint lead_ownership_events_reason_note_check CHECK (((reason_note IS NULL) OR (length(reason_note) <= 500)))
);

create table public.lead_ownership_requests (
  id uuid default gen_random_uuid() not null,
  lead_id uuid not null,
  requested_by uuid not null,
  kind text not null,
  reason_code text not null,
  reason_note text,
  suggested_owner uuid,
  status text default 'pending'::text not null,
  decided_by uuid,
  decided_at timestamp with time zone,
  decision_note text,
  created_at timestamp with time zone default now() not null,
  constraint lead_ownership_requests_pkey PRIMARY KEY (id),
  constraint lead_ownership_requests_check CHECK (((reason_code <> 'other'::text) OR (length(btrim(COALESCE(reason_note, ''::text))) >= 3))),
  constraint lead_ownership_requests_check1 CHECK (((status = 'pending'::text) = (decided_at IS NULL))),
  constraint lead_ownership_requests_decision_note_check CHECK (((decision_note IS NULL) OR (length(decision_note) <= 500))),
  constraint lead_ownership_requests_kind_check CHECK ((kind = ANY (ARRAY['reassign'::text, 'release'::text]))),
  constraint lead_ownership_requests_reason_code_check CHECK ((reason_code = ANY (ARRAY['workload'::text, 'availability'::text, 'language_region'::text, 'expertise'::text, 'escalation'::text, 'team_change'::text, 'other'::text]))),
  constraint lead_ownership_requests_reason_note_check CHECK (((reason_note IS NULL) OR (length(reason_note) <= 500))),
  constraint lead_ownership_requests_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'declined'::text, 'cancelled'::text, 'superseded'::text])))
);

create table public.leads (
  id uuid default gen_random_uuid() not null,
  submission_id uuid not null,
  reference text not null,
  full_name text not null,
  whatsapp_number text not null,
  status lead_status default 'new'::lead_status not null,
  lead_quality lead_quality default 'unrated'::lead_quality not null,
  assigned_to uuid,
  source text default 'Website'::text not null,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  gclid text,
  fbclid text,
  landing_page_url text,
  cta_source text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  last_contacted_at timestamp with time zone,
  closed_at timestamp with time zone,
  deal_value numeric(12,2),
  lost_reason text,
  form_status form_status default 'complete'::form_status not null,
  completed_at timestamp with time zone,
  meta_fbp text,
  meta_fbc text,
  reached_at timestamp with time zone,
  qualified_at timestamp with time zone,
  first_qualified_at timestamp with time zone,
  qualified_by uuid,
  qualification_note text,
  qualification_revoked_at timestamp with time zone,
  revenue_received numeric(12,2),
  revenue_currency text default 'INR'::text not null,
  paid_at timestamp with time zone,
  transaction_reference text,
  won_by uuid,
  team_id text not null,
  student_id uuid,
  contact_id uuid,
  program_kind text,
  program text,
  program_label text,
  intake text,
  stage_key text not null,
  needs_review boolean default false not null,
  last_submission_at timestamp with time zone,
  constraint leads_pkey PRIMARY KEY (id),
  constraint leads_intake_check CHECK (((intake IS NULL) OR ((length(btrim(intake)) >= 1) AND (length(btrim(intake)) <= 40)))),
  constraint leads_program_check CHECK (((program IS NULL) OR (program ~ '^[a-z0-9][a-z0-9-]{0,79}$'::text))),
  constraint leads_program_kind_check CHECK (((program_kind IS NULL) OR (program_kind = ANY (ARRAY['course'::text, 'destination'::text])))),
  constraint leads_program_label_check CHECK (((program_label IS NULL) OR (length(program_label) <= 120))),
  constraint leads_received_revenue CHECK (((revenue_received IS NULL) OR ((revenue_received > (0)::numeric) AND (revenue_currency = 'INR'::text) AND (paid_at IS NOT NULL) AND (transaction_reference IS NOT NULL) AND (length(btrim(transaction_reference)) >= 2)))),
  constraint leads_reference_key UNIQUE (reference),
  constraint leads_submission_id_key UNIQUE (submission_id),
  constraint leads_whatsapp_number_check CHECK ((whatsapp_number ~ '^\+[1-9][0-9]{6,14}$'::text))
);

create table public.pipeline_stages (
  team_id text not null,
  key text not null,
  label text not null,
  phase lead_status not null,
  position integer not null,
  active boolean default true not null,
  constraint pipeline_stages_pkey PRIMARY KEY (team_id, key),
  constraint pipeline_stages_key_check CHECK ((key ~ '^[a-z][a-z0-9_]{1,39}$'::text)),
  constraint pipeline_stages_label_check CHECK (((length(btrim(label)) >= 2) AND (length(btrim(label)) <= 40)))
);

create table public.profile_teams (
  profile_id uuid not null,
  team_id text not null,
  added_at timestamp with time zone default now() not null,
  added_by uuid,
  constraint profile_teams_pkey PRIMARY KEY (profile_id, team_id)
);

create table public.profiles (
  id uuid not null,
  name text not null,
  email text not null,
  role user_role default 'team_member'::user_role not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  crm_role crm_role not null,
  deactivated_at timestamp with time zone,
  updated_at timestamp with time zone default now() not null,
  constraint profiles_pkey PRIMARY KEY (id),
  constraint profiles_email_key UNIQUE (email)
);

create table public.student_contacts (
  student_id uuid not null,
  contact_id uuid not null,
  relationship text not null,
  created_at timestamp with time zone default now() not null,
  constraint student_contacts_pkey PRIMARY KEY (student_id, contact_id),
  constraint student_contacts_relationship_check CHECK ((relationship = ANY (ARRAY['self'::text, 'parent'::text, 'guardian'::text, 'sibling'::text, 'other'::text])))
);

create table public.students (
  id uuid default gen_random_uuid() not null,
  full_name text not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  constraint students_pkey PRIMARY KEY (id),
  constraint students_full_name_check CHECK (((length(btrim(full_name)) >= 1) AND (length(btrim(full_name)) <= 120)))
);

create table public.submissions (
  id uuid default gen_random_uuid() not null,
  site text not null,
  source_submission_id uuid not null,
  team_id text not null,
  form_id text not null,
  form_version text,
  intent text not null,
  submitted_at timestamp with time zone not null,
  received_at timestamp with time zone default now() not null,
  contact_name text not null,
  contact_phone text,
  contact_email text,
  student_name text,
  relationship text default 'self'::text not null,
  program_kind text,
  program text,
  program_label text,
  intake text,
  message text,
  preferred_time text,
  live_class_session_id uuid,
  page_url text,
  referrer text,
  cta text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  utm_content text,
  utm_term text,
  utm_id text,
  gclid text,
  gbraid text,
  wbraid text,
  fbclid text,
  fbp text,
  fbc text,
  consent boolean,
  consent_text_version text,
  ip_hash text,
  user_agent text,
  raw jsonb not null,
  contact_id uuid,
  student_id uuid,
  lead_id uuid,
  outcome text not null,
  constraint submissions_pkey PRIMARY KEY (id),
  constraint submissions_form_id_check CHECK (((length(form_id) >= 1) AND (length(form_id) <= 60))),
  constraint submissions_intent_check CHECK ((intent ~ '^[a-z][a-z_]{1,39}$'::text)),
  constraint submissions_outcome_check CHECK ((outcome = ANY (ARRAY['new_case'::text, 'existing_case'::text, 'conflict'::text]))),
  constraint submissions_site_check CHECK ((site = ANY (ARRAY['dm'::text, 'sa'::text]))),
  constraint submissions_site_source_submission_id_key UNIQUE (site, source_submission_id)
);

create table public.teams (
  id text not null,
  name text not null,
  sort integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  constraint teams_pkey PRIMARY KEY (id),
  constraint teams_id_check CHECK ((id ~ '^[a-z][a-z0-9_]{1,15}$'::text)),
  constraint teams_name_check CHECK (((length(btrim(name)) >= 2) AND (length(btrim(name)) <= 60)))
);

alter table public.auth_account add constraint "auth_account_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth_user(id) ON DELETE CASCADE;
alter table public.auth_session add constraint "auth_session_userId_fkey" FOREIGN KEY ("userId") REFERENCES auth_user(id) ON DELETE CASCADE;
alter table public.contact_conflicts add constraint contact_conflicts_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES contacts(id);
alter table public.contact_conflicts add constraint contact_conflicts_other_contact_id_fkey FOREIGN KEY (other_contact_id) REFERENCES contacts(id);
alter table public.contact_conflicts add constraint contact_conflicts_resolved_by_fkey FOREIGN KEY (resolved_by) REFERENCES profiles(id);
alter table public.contact_conflicts add constraint contact_conflicts_submission_id_fkey FOREIGN KEY (submission_id) REFERENCES submissions(id);
alter table public.crm_invitations add constraint crm_invitations_accepted_profile_id_fkey FOREIGN KEY (accepted_profile_id) REFERENCES profiles(id);
alter table public.crm_invitations add constraint crm_invitations_created_by_fkey FOREIGN KEY (created_by) REFERENCES profiles(id);
alter table public.crm_invitations add constraint crm_invitations_revoked_by_fkey FOREIGN KEY (revoked_by) REFERENCES profiles(id);
alter table public.crm_onboarding add constraint crm_onboarding_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.crm_permission_catalog add constraint crm_permission_catalog_requires_fkey FOREIGN KEY (requires) REFERENCES crm_permission_catalog(key);
alter table public.crm_permission_changes add constraint crm_permission_changes_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES profiles(id);
alter table public.crm_permission_changes add constraint crm_permission_changes_permission_key_fkey FOREIGN KEY (permission_key) REFERENCES crm_permission_catalog(key);
alter table public.crm_permission_changes add constraint crm_permission_changes_target_invitation_id_fkey FOREIGN KEY (target_invitation_id) REFERENCES crm_invitations(id);
alter table public.crm_permission_changes add constraint crm_permission_changes_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES profiles(id);
alter table public.crm_phone_lookups add constraint crm_phone_lookups_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES profiles(id);
alter table public.crm_role_permissions add constraint crm_role_permissions_key_fkey FOREIGN KEY (key) REFERENCES crm_permission_catalog(key);
alter table public.crm_role_permissions add constraint crm_role_permissions_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id);
alter table public.crm_settings add constraint crm_settings_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id);
alter table public.crm_user_permissions add constraint crm_user_permissions_key_fkey FOREIGN KEY (key) REFERENCES crm_permission_catalog(key);
alter table public.crm_user_permissions add constraint crm_user_permissions_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES profiles(id);
alter table public.crm_user_permissions add constraint crm_user_permissions_user_id_fkey FOREIGN KEY (user_id) REFERENCES profiles(id);
alter table public.follow_ups add constraint follow_ups_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES profiles(id);
alter table public.follow_ups add constraint follow_ups_completed_by_fkey FOREIGN KEY (completed_by) REFERENCES profiles(id);
alter table public.follow_ups add constraint follow_ups_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE RESTRICT;
alter table public.lead_activities add constraint lead_activities_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES profiles(id);
alter table public.lead_activities add constraint lead_activities_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE RESTRICT;
alter table public.lead_ownership_events add constraint lead_ownership_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES profiles(id);
alter table public.lead_ownership_events add constraint lead_ownership_events_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE RESTRICT;
alter table public.lead_ownership_events add constraint lead_ownership_events_new_owner_fkey FOREIGN KEY (new_owner) REFERENCES profiles(id);
alter table public.lead_ownership_events add constraint lead_ownership_events_previous_owner_fkey FOREIGN KEY (previous_owner) REFERENCES profiles(id);
alter table public.lead_ownership_requests add constraint lead_ownership_requests_decided_by_fkey FOREIGN KEY (decided_by) REFERENCES profiles(id);
alter table public.lead_ownership_requests add constraint lead_ownership_requests_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id) ON DELETE RESTRICT;
alter table public.lead_ownership_requests add constraint lead_ownership_requests_requested_by_fkey FOREIGN KEY (requested_by) REFERENCES profiles(id);
alter table public.lead_ownership_requests add constraint lead_ownership_requests_suggested_owner_fkey FOREIGN KEY (suggested_owner) REFERENCES profiles(id);
alter table public.leads add constraint leads_assigned_to_fkey FOREIGN KEY (assigned_to) REFERENCES profiles(id);
alter table public.leads add constraint leads_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES contacts(id);
alter table public.leads add constraint leads_qualified_by_fkey FOREIGN KEY (qualified_by) REFERENCES profiles(id);
alter table public.leads add constraint leads_stage_fk FOREIGN KEY (team_id, stage_key) REFERENCES pipeline_stages(team_id, key);
alter table public.leads add constraint leads_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id);
alter table public.leads add constraint leads_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id);
alter table public.leads add constraint leads_won_by_fkey FOREIGN KEY (won_by) REFERENCES profiles(id);
alter table public.pipeline_stages add constraint pipeline_stages_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id);
alter table public.profile_teams add constraint profile_teams_added_by_fkey FOREIGN KEY (added_by) REFERENCES profiles(id);
alter table public.profile_teams add constraint profile_teams_profile_id_fkey FOREIGN KEY (profile_id) REFERENCES profiles(id) ON DELETE CASCADE;
alter table public.profile_teams add constraint profile_teams_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id);
alter table public.student_contacts add constraint student_contacts_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES contacts(id) ON DELETE RESTRICT;
alter table public.student_contacts add constraint student_contacts_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE RESTRICT;
alter table public.submissions add constraint submissions_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES contacts(id);
alter table public.submissions add constraint submissions_lead_id_fkey FOREIGN KEY (lead_id) REFERENCES leads(id);
alter table public.submissions add constraint submissions_student_id_fkey FOREIGN KEY (student_id) REFERENCES students(id);
alter table public.submissions add constraint submissions_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id);

CREATE INDEX "auth_account_userId_idx" ON public.auth_account USING btree ("userId");
CREATE INDEX "auth_session_userId_idx" ON public.auth_session USING btree ("userId");
CREATE INDEX auth_verification_identifier_idx ON public.auth_verification USING btree (identifier);
CREATE INDEX contact_conflicts_open_idx ON public.contact_conflicts USING btree (created_at) WHERE (status = 'open'::text);
CREATE INDEX contacts_email_idx ON public.contacts USING btree (email);
CREATE INDEX contacts_phone_idx ON public.contacts USING btree (phone);
CREATE UNIQUE INDEX crm_invitations_open_email_idx ON public.crm_invitations USING btree (email) WHERE ((revoked_at IS NULL) AND (accepted_at IS NULL));
CREATE INDEX crm_permission_changes_created_idx ON public.crm_permission_changes USING btree (created_at DESC);
CREATE INDEX crm_phone_lookups_actor_idx ON public.crm_phone_lookups USING btree (actor_id, created_at DESC);
CREATE INDEX follow_ups_lead_idx ON public.follow_ups USING btree (lead_id, due_at);
CREATE INDEX follow_ups_pending_due_idx ON public.follow_ups USING btree (due_at) WHERE (status = 'pending'::follow_up_status);
CREATE INDEX lead_activities_lead_idx ON public.lead_activities USING btree (lead_id, created_at DESC);
CREATE INDEX lead_ownership_events_created_idx ON public.lead_ownership_events USING btree (created_at DESC);
CREATE INDEX lead_ownership_events_lead_idx ON public.lead_ownership_events USING btree (lead_id, created_at DESC);
CREATE UNIQUE INDEX lead_ownership_requests_pending_idx ON public.lead_ownership_requests USING btree (lead_id) WHERE (status = 'pending'::text);
CREATE INDEX lead_ownership_requests_status_idx ON public.lead_ownership_requests USING btree (status, created_at DESC);
CREATE INDEX leads_assigned_idx ON public.leads USING btree (assigned_to);
CREATE INDEX leads_contact_idx ON public.leads USING btree (contact_id);
CREATE INDEX leads_created_idx ON public.leads USING btree (created_at DESC);
CREATE INDEX leads_form_status_idx ON public.leads USING btree (form_status, created_at DESC);
CREATE INDEX leads_name_trgm_idx ON public.leads USING gin (full_name gin_trgm_ops);
CREATE UNIQUE INDEX leads_open_case_idx ON public.leads USING btree (student_id, team_id, COALESCE(program, ''::text), COALESCE(intake, ''::text)) WHERE ((student_id IS NOT NULL) AND (status <> ALL (ARRAY['won'::lead_status, 'lost'::lead_status])));
CREATE INDEX leads_owner_open_idx ON public.leads USING btree (assigned_to) WHERE (status <> ALL (ARRAY['won'::lead_status, 'lost'::lead_status]));
CREATE INDEX leads_phone_exact_idx ON public.leads USING btree (whatsapp_number);
CREATE INDEX leads_phone_trgm_idx ON public.leads USING gin (whatsapp_number gin_trgm_ops);
CREATE INDEX leads_status_created_idx ON public.leads USING btree (status, created_at DESC);
CREATE INDEX leads_student_idx ON public.leads USING btree (student_id);
CREATE INDEX leads_team_status_idx ON public.leads USING btree (team_id, status, created_at DESC);
CREATE UNIQUE INDEX pipeline_stages_position_idx ON public.pipeline_stages USING btree (team_id, "position");
CREATE INDEX profile_teams_team_idx ON public.profile_teams USING btree (team_id);
CREATE INDEX profiles_role_active_idx ON public.profiles USING btree (crm_role) WHERE is_active;
CREATE INDEX student_contacts_contact_idx ON public.student_contacts USING btree (contact_id);
CREATE INDEX submissions_contact_idx ON public.submissions USING btree (contact_id);
CREATE INDEX submissions_lead_idx ON public.submissions USING btree (lead_id, submitted_at DESC);
CREATE INDEX submissions_received_idx ON public.submissions USING btree (received_at DESC);

CREATE OR REPLACE FUNCTION public.crm_accept_invitation(p_token_hash text, p_user uuid, p_email text, p_verified boolean)
 RETURNS TABLE(o_outcome text, o_role crm_role)
 LANGUAGE plpgsql
AS $function$
declare
  v_inv public.crm_invitations%rowtype;
begin
  select * into v_inv from public.crm_invitations where token_hash = p_token_hash for update;
  if not found then return query select 'invalid'::text, null::public.crm_role; return; end if;
  if v_inv.accepted_at is not null then return query select 'used'::text, null::public.crm_role; return; end if;
  if v_inv.revoked_at is not null then return query select 'revoked'::text, null::public.crm_role; return; end if;
  if v_inv.expires_at <= now() then return query select 'expired'::text, null::public.crm_role; return; end if;
  if not coalesce(p_verified, false) then return query select 'unverified'::text, null::public.crm_role; return; end if;
  if lower(btrim(coalesce(p_email, ''))) <> v_inv.email then return query select 'email_mismatch'::text, null::public.crm_role; return; end if;
  if exists (select 1 from public.profiles where id = p_user) then return query select 'already_member'::text, null::public.crm_role; return; end if;
  if exists (select 1 from public.profiles where lower(email) = v_inv.email) then return query select 'email_in_use'::text, null::public.crm_role; return; end if;
  insert into public.profiles (id, name, email, crm_role, is_active) values (p_user, v_inv.name, v_inv.email, v_inv.crm_role, true);
  insert into public.profile_teams (profile_id, team_id, added_by)
  select p_user, t, v_inv.created_by from unnest(v_inv.team_ids) t on conflict do nothing;
  update public.crm_invitations set accepted_at = now(), accepted_profile_id = p_user where id = v_inv.id;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, target_invitation_id, target_role, new_value)
  values (p_user, 'invite_accepted', p_user, v_inv.id, v_inv.crm_role, v_inv.email);
  return query select 'accepted'::text, v_inv.crm_role;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_access_level(viewer uuid, team_full boolean, team_summary boolean, pool boolean, owner uuid, lead_status lead_status, viewer_teams text[], lead_team text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select case
    when viewer is null then 'none'
    -- Team first: outside the viewer's teams nothing is visible, not even a lead they once owned.
    when viewer_teams is not null and not (lead_team = any (viewer_teams)) then 'none'
    when owner = viewer then 'full'
    when coalesce(team_full, false) then 'full'
    when coalesce(team_summary, false) then 'summary'
    when owner is null and coalesce(pool, false) and lead_status not in ('won', 'lost') then 'pool'
    else 'none'
  end
$function$;

CREATE OR REPLACE FUNCTION public.crm_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  raise exception 'CRM_APPEND_ONLY: % rows cannot be changed or deleted', tg_table_name using errcode = 'P0001';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_assign_lead(p_lead uuid, p_actor uuid, p_target uuid, p_reason text, p_note text, p_expected text, p_request uuid)
 RETURNS TABLE(o_outcome text, o_version text)
 LANGUAGE plpgsql
AS $function$
declare
  v_actor_role public.crm_role;
  v_target_role public.crm_role;
  v_owner uuid;
  v_owner_role public.crm_role;
  v_team text;
  v_version text;
  v_kind text;
  v_cap integer;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_req public.lead_ownership_requests%rowtype;
  v_new text;
begin
  select crm_role into v_actor_role from public.profiles where id = p_actor and is_active;
  if not found or not public.crm_perm(p_actor, 'team.assign') then
    return query select 'forbidden'::text, null::text; return;
  end if;
  select assigned_to, updated_at::text, team_id into v_owner, v_version, v_team from public.leads where id = p_lead for update;
  if not found or not public.crm_in_team(p_actor, v_team) then return query select 'not_found'::text, null::text; return; end if;
  if p_target is not null then
    select crm_role into v_target_role from public.profiles where id = p_target and is_active for update;
    if not found then return query select 'target'::text, null::text; return; end if;
    if v_actor_role <> 'founder' and v_target_role = 'founder' then return query select 'scope'::text, null::text; return; end if;
    -- The new owner must work in the lead's team.
    if not public.crm_in_team(p_target, v_team) then return query select 'target_team'::text, v_version; return; end if;
  end if;
  if v_owner is not null then
    select crm_role into v_owner_role from public.profiles where id = v_owner;
    if v_actor_role <> 'founder' and v_owner_role = 'founder' then return query select 'scope'::text, null::text; return; end if;
  end if;
  if p_request is not null then
    select * into v_req from public.lead_ownership_requests where id = p_request for update;
    if not found or v_req.lead_id <> p_lead or v_req.status <> 'pending' or v_req.requested_by is distinct from v_owner
       or (v_req.kind = 'release' and p_target is not null) or (v_req.kind = 'reassign' and p_target is null) then
      return query select 'request'::text, v_version; return;
    end if;
    v_reason := coalesce(v_reason, v_req.reason_code);
    v_note := coalesce(v_note, v_req.reason_note);
  end if;
  if v_owner is not distinct from p_target then return query select 'unchanged'::text, v_version; return; end if;
  if p_expected is not null and (select updated_at from public.leads where id = p_lead) <> p_expected::timestamptz then
    return query select 'conflict'::text, v_version; return;
  end if;
  v_kind := case when p_target is null then 'release' when v_owner is null then 'assign' else 'reassign' end;
  if v_kind = 'release' and v_owner is null then return query select 'unchanged'::text, v_version; return; end if;
  if (v_kind <> 'assign' or v_reason is not null) and not public.crm_reason_ok(v_reason, v_note) then
    return query select 'reason'::text, v_version; return;
  end if;
  if p_target is not null and v_target_role = 'sales_associate' and not public.crm_perm(p_actor, 'team.exceed_capacity') then
    select associate_capacity into v_cap from public.crm_settings where id = 1;
    if public.crm_open_owned(p_target) >= coalesce(v_cap, 20) then return query select 'capacity'::text, v_version; return; end if;
  end if;

  update public.leads set assigned_to = p_target where id = p_lead returning updated_at::text into v_new;
  update public.follow_ups set assigned_to = coalesce(p_target, p_actor) where lead_id = p_lead and status = 'pending';
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, previous_value, new_value, note)
  values (
    p_lead, p_actor,
    case v_kind when 'assign' then 'lead_assigned'::public.activity_type when 'reassign' then 'lead_reassigned'::public.activity_type else 'lead_released'::public.activity_type end,
    v_owner::text, p_target::text, v_note
  );
  insert into public.lead_ownership_events (lead_id, kind, previous_owner, new_owner, actor_id, reason_code, reason_note, request_id)
  values (p_lead, v_kind, v_owner, p_target, p_actor, v_reason, v_note, p_request);
  if p_request is not null then
    update public.lead_ownership_requests set status = 'approved', decided_by = p_actor, decided_at = now() where id = p_request;
  end if;
  update public.lead_ownership_requests set status = 'superseded', decided_by = p_actor, decided_at = now()
  where lead_id = p_lead and status = 'pending';
  return query select 'assigned'::text, v_new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_can_edit(actor uuid, owner uuid, lead_team text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select public.crm_in_team(actor, lead_team)
    and ((owner is not null and owner = actor) or public.crm_perm(actor, 'team.edit'))
$function$;

CREATE OR REPLACE FUNCTION public.crm_cancel_ownership_request(p_request uuid, p_actor uuid)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
begin
  update public.lead_ownership_requests set status = 'cancelled', decided_by = p_actor, decided_at = now()
  where id = p_request and requested_by = p_actor and status = 'pending';
  if not found then return 'not_pending'; end if;
  return 'cancelled';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_claim_lead(p_lead uuid, p_actor uuid)
 RETURNS TABLE(o_outcome text, o_version text)
 LANGUAGE plpgsql
AS $function$
declare
  v_role public.crm_role;
  v_owner uuid;
  v_status public.lead_status;
  v_team text;
  v_cap integer;
  v_version text;
begin
  select crm_role into v_role from public.profiles where id = p_actor and is_active for update;
  if not found or not public.crm_perm(p_actor, 'leads.claim') then
    return query select 'forbidden'::text, null::text; return;
  end if;
  select assigned_to, status, team_id into v_owner, v_status, v_team from public.leads where id = p_lead;
  -- Another team's lead is reported exactly like a lead that does not exist.
  if not found or not public.crm_in_team(p_actor, v_team) then return query select 'unavailable'::text, null::text; return; end if;
  if v_owner = p_actor then
    return query select 'already_yours'::text, (select updated_at::text from public.leads where id = p_lead); return;
  end if;
  if v_owner is not null or v_status in ('won', 'lost')
     or not (public.crm_perm(p_actor, 'pool.view') or public.crm_perm(p_actor, 'team.view_summary')) then
    return query select 'unavailable'::text, null::text; return;
  end if;
  if v_role = 'sales_associate' then
    select associate_capacity into v_cap from public.crm_settings where id = 1;
    if public.crm_open_owned(p_actor) >= coalesce(v_cap, 20) then
      return query select 'capacity'::text, null::text; return;
    end if;
  end if;
  update public.leads set assigned_to = p_actor
  where id = p_lead and assigned_to is null and status not in ('won', 'lost')
  returning updated_at::text into v_version;
  if v_version is null then return query select 'unavailable'::text, null::text; return; end if;
  update public.follow_ups set assigned_to = p_actor where lead_id = p_lead and status = 'pending';
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value) values (p_lead, p_actor, 'lead_claimed', p_actor::text);
  insert into public.lead_ownership_events (lead_id, kind, previous_owner, new_owner, actor_id) values (p_lead, 'claim', null, p_actor, p_actor);
  update public.lead_ownership_requests set status = 'superseded', decided_at = now(), decided_by = p_actor
  where lead_id = p_lead and status = 'pending';
  return query select 'claimed'::text, v_version;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_create_invitation(p_actor uuid, p_email text, p_name text, p_role crm_role, p_token_hash text, p_days integer, p_teams text[])
 RETURNS TABLE(o_outcome text, o_invitation uuid)
 LANGUAGE plpgsql
AS $function$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id uuid;
begin
  if not public.crm_is_admin(p_actor) then return query select 'forbidden'::text, null::uuid; return; end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(btrim(coalesce(p_name, ''))) not between 2 and 80
     or p_token_hash !~ '^[0-9a-f]{64}$' or p_days not between 1 and 14 then
    return query select 'invalid'::text, null::uuid; return;
  end if;
  -- Founders work across all teams; everyone else must be invited into at least one team.
  if p_role <> 'founder' and not public.crm_valid_teams(p_teams) then return query select 'teams'::text, null::uuid; return; end if;
  if exists (select 1 from public.profiles where lower(email) = v_email) then
    return query select 'email_in_use'::text, null::uuid; return;
  end if;
  update public.crm_invitations set revoked_at = now(), revoked_by = p_actor
  where email = v_email and revoked_at is null and accepted_at is null;
  insert into public.crm_invitations (email, name, crm_role, token_hash, created_by, expires_at, team_ids)
  values (v_email, btrim(p_name), p_role, p_token_hash, p_actor, now() + make_interval(days => p_days),
          coalesce((select array_agg(distinct t order by t) from unnest(p_teams) t), '{}'))
  returning id into v_id;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id, target_role, new_value)
  values (p_actor, 'invite_created', v_id, p_role, v_email);
  return query select 'invited'::text, v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_decline_ownership_request(p_request uuid, p_actor uuid, p_note text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_req public.lead_ownership_requests%rowtype;
  v_actor_role public.crm_role;
begin
  select crm_role into v_actor_role from public.profiles where id = p_actor and is_active;
  if not found or not public.crm_perm(p_actor, 'team.assign') then return 'forbidden'; end if;
  select * into v_req from public.lead_ownership_requests where id = p_request for update;
  if not found or v_req.status <> 'pending' then return 'not_pending'; end if;
  if not public.crm_in_team(p_actor, (select team_id from public.leads where id = v_req.lead_id)) then return 'not_pending'; end if;
  if v_actor_role <> 'founder' and (select crm_role from public.profiles where id = v_req.requested_by) = 'founder' then return 'scope'; end if;
  update public.lead_ownership_requests
  set status = 'declined', decided_by = p_actor, decided_at = now(), decision_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
  where id = p_request;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (v_req.lead_id, p_actor, 'ownership_request_declined', v_req.kind, nullif(left(btrim(coalesce(p_note, '')), 500), ''));
  return 'declined';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_effective_permissions(uid uuid)
 RETURNS TABLE(key text, granted boolean, locked boolean, source text)
 LANGUAGE sql
 STABLE
AS $function$
  select c.key,
    public.crm_perm(uid, c.key),
    case p.crm_role
      when 'founder' then c.lock_founder is not null
      when 'sales_manager' then c.lock_sales_manager is not null
      else c.lock_sales_associate is not null
    end,
    case
      when (case p.crm_role when 'founder' then c.lock_founder when 'sales_manager' then c.lock_sales_manager else c.lock_sales_associate end) is not null then 'locked'
      when o.granted is not null then 'override'
      when r.granted is not null then 'role'
      else 'default'
    end
  from public.crm_permission_catalog c
  join public.profiles p on p.id = uid
  left join public.crm_user_permissions o on o.user_id = p.id and o.key = c.key
  left join public.crm_role_permissions r on r.role = p.crm_role and r.key = c.key
  order by c.sort
$function$;

CREATE OR REPLACE FUNCTION public.crm_end_sessions_on_deactivation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if old.is_active and not new.is_active then
    delete from public.auth_session where "userId" = new.id;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_guard_founders()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if exists (select 1 from public.profiles) and not exists (select 1 from public.profiles where crm_role = 'founder' and is_active) then
    raise exception 'CRM_LAST_FOUNDER: at least one active Founder must remain' using errcode = 'P0001';
  end if;
  return null;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_in_team(uid uuid, team text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select exists (select 1 from public.profiles where id = uid and is_active)
    and (public.crm_perm(uid, 'teams.all') or exists (select 1 from public.profile_teams where profile_id = uid and team_id = team))
$function$;

CREATE OR REPLACE FUNCTION public.crm_ingest_submission(p jsonb)
 RETURNS TABLE(o_outcome text, o_submission uuid, o_lead uuid, o_reference text, o_contact uuid, o_student uuid)
 LANGUAGE plpgsql
AS $function$
declare
  v_site text := p->>'site';
  v_sid uuid := nullif(p->>'submission_id', '')::uuid;
  v_name text := btrim(coalesce(p#>>'{contact,name}', ''));
  v_phone text := nullif(btrim(coalesce(p#>>'{contact,phone}', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p#>>'{contact,email}', ''))), '');
  v_student_name text := nullif(btrim(coalesce(p#>>'{student,name}', '')), '');
  v_relationship text := coalesce(nullif(p#>>'{student,relationship}', ''), 'self');
  v_kind text := nullif(p#>>'{program,kind}', '');
  v_program text := nullif(p#>>'{program,slug}', '');
  v_label text := nullif(btrim(coalesce(p#>>'{program,label}', '')), '');
  v_intake text := nullif(btrim(coalesce(p->>'intake', '')), '');
  v_submitted timestamptz := coalesce(nullif(p->>'submitted_at', '')::timestamptz, now());
  v_existing public.submissions%rowtype;
  v_phone_contact uuid;
  v_email_contact uuid;
  v_contact uuid;
  v_conflict boolean := false;
  v_other uuid;
  v_reason text;
  v_known public.contacts%rowtype;
  v_student uuid;
  v_lead uuid;
  v_reference text;
  v_outcome text;
  v_submission uuid;
begin
  -- Validation (the intake API validates first; this is the database's own guarantee).
  if v_site not in ('dm', 'sa') then raise exception 'CRM_INTAKE: site'; end if;
  if v_sid is null then raise exception 'CRM_INTAKE: submission_id'; end if;
  if length(v_name) not between 1 and 120 then raise exception 'CRM_INTAKE: contact name'; end if;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$' then raise exception 'CRM_INTAKE: contact phone'; end if;
  if v_email is not null and v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'CRM_INTAKE: contact email'; end if;
  if v_relationship not in ('self', 'parent', 'guardian', 'sibling', 'other') then raise exception 'CRM_INTAKE: relationship'; end if;
  if v_kind is not null and v_kind not in ('course', 'destination') then raise exception 'CRM_INTAKE: program kind'; end if;
  if v_program is not null and v_program !~ '^[a-z0-9][a-z0-9-]{0,79}$' then raise exception 'CRM_INTAKE: program'; end if;
  if (v_kind is null) <> (v_program is null) then raise exception 'CRM_INTAKE: program kind and slug go together'; end if;

  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- Serialise intakes for the same family (phone and email), so two near-simultaneous submissions cannot both create.
  perform pg_advisory_xact_lock(hashtext('contact-phone:' || v_phone));
  if v_email is not null then perform pg_advisory_xact_lock(hashtext('contact-email:' || v_email)); end if;
  -- The same submission arriving twice at once: the second waits here and then finds the first.
  perform pg_advisory_xact_lock(hashtext('submission:' || v_site || ':' || v_sid::text));
  select * into v_existing from public.submissions where site = v_site and source_submission_id = v_sid;
  if found then
    return query select 'duplicate'::text, v_existing.id, v_existing.lead_id, (select reference from public.leads where id = v_existing.lead_id),
      v_existing.contact_id, v_existing.student_id;
    return;
  end if;

  -- Contacts: a phone can belong to several contacts once a person has said they are different people; prefer the one
  -- with the same name, then the oldest.
  select id into v_phone_contact from public.contacts where phone = v_phone
    order by (public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  if v_email is not null then
    select id into v_email_contact from public.contacts where email = v_email
      order by (public.crm_norm_name(full_name) = public.crm_norm_name(v_name)) desc, created_at limit 1;
  end if;
  if v_phone_contact is not null and v_email_contact is not null then
    v_contact := v_phone_contact;
    if v_phone_contact <> v_email_contact then
      v_conflict := true;
      v_other := v_email_contact;
      v_reason := 'phone_and_email_differ';
    end if;
  elsif v_phone_contact is not null then
    select * into v_known from public.contacts where id = v_phone_contact;
    if v_email is not null and v_known.email is not null and v_known.email <> v_email
       and public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name) then
      v_other := v_phone_contact;
      v_reason := 'shared_phone';
    else
      v_contact := v_phone_contact;
    end if;
  elsif v_email_contact is not null then
    select * into v_known from public.contacts where id = v_email_contact;
    if v_known.phone is not null and v_known.phone <> v_phone
       and public.crm_norm_name(v_known.full_name) <> public.crm_norm_name(v_name) then
      v_other := v_email_contact;
      v_reason := 'shared_email';
    else
      v_contact := v_email_contact;
    end if;
  end if;
  if v_contact is null then
    -- A new person. When one detail is shared with an existing contact, the shared value is kept on both contacts except
    -- an email, which stays only on the submission until a person decides (a reused email is usually a mistake).
    insert into public.contacts (full_name, phone, email)
    values (v_name, v_phone, case when v_reason = 'shared_email' then null else v_email end) returning id into v_contact;
    if v_reason is not null then v_conflict := true; end if;
  elsif not v_conflict then
    -- Fill a missing phone or email only when the names agree; otherwise the detail stays on the submission.
    update public.contacts c set
      phone = coalesce(c.phone, case when public.crm_norm_name(c.full_name) = public.crm_norm_name(v_name) then v_phone end),
      email = coalesce(c.email, case when public.crm_norm_name(c.full_name) = public.crm_norm_name(v_name)
                                       and not exists (select 1 from public.contacts o where o.email = v_email) then v_email end)
    where c.id = v_contact;
  end if;

  -- Student: the contact themself, or the named person they are enquiring for.
  if v_student_name is null then
    v_student_name := v_name;
    v_relationship := 'self';
  end if;
  select s.id into v_student from public.students s join public.student_contacts sc on sc.student_id = s.id
    where sc.contact_id = v_contact and public.crm_norm_name(s.full_name) = public.crm_norm_name(v_student_name)
    order by s.created_at limit 1;
  if v_student is null then
    insert into public.students (full_name) values (v_student_name) returning id into v_student;
    insert into public.student_contacts (student_id, contact_id, relationship) values (v_student, v_contact, v_relationship);
  end if;

  -- Case.
  select id, reference into v_lead, v_reference from public.leads
    where student_id = v_student and team_id = v_site and coalesce(program, '') = coalesce(v_program, '') and coalesce(intake, '') = coalesce(v_intake, '')
      and status not in ('won', 'lost')
    for update;
  if v_lead is not null then
    v_outcome := case when v_conflict then 'conflict' else 'existing_case' end;
    update public.leads set last_submission_at = greatest(coalesce(last_submission_at, v_submitted), v_submitted),
      needs_review = needs_review or v_conflict
    where id = v_lead;
  else
    v_outcome := case when v_conflict then 'conflict' else 'new_case' end;
    loop
      v_reference := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      exit when not exists (select 1 from public.leads where reference = v_reference);
    end loop;
    insert into public.leads (
      team_id, submission_id, reference, full_name, whatsapp_number, form_status, completed_at, created_at,
      source, utm_source, utm_medium, utm_campaign, utm_content, utm_term, gclid, fbclid, landing_page_url, cta_source, meta_fbp, meta_fbc,
      student_id, contact_id, program_kind, program, program_label, intake, needs_review, last_submission_at
    ) values (
      v_site, v_sid, v_reference, v_student_name, v_phone, 'complete', v_submitted, v_submitted,
      case v_site when 'dm' then 'Digital Marketing website' else 'Study Abroad website' end,
      p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
      p#>>'{attribution,utm_term}', p#>>'{attribution,gclid}', p#>>'{attribution,fbclid}', left(p#>>'{attribution,page_url}', 500),
      left(p->>'form_id', 60), p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
      v_student, v_contact, v_kind, v_program, v_label, v_intake, v_conflict, v_submitted
    ) returning id into v_lead;
    insert into public.lead_activities (lead_id, activity_type, new_value, created_at) values (v_lead, 'lead_submitted', p->>'intent', v_submitted);
  end if;

  insert into public.submissions (
    site, source_submission_id, team_id, form_id, form_version, intent, submitted_at,
    contact_name, contact_phone, contact_email, student_name, relationship, program_kind, program, program_label, intake,
    message, preferred_time, live_class_session_id,
    page_url, referrer, cta, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id, gclid, gbraid, wbraid, fbclid, fbp, fbc,
    consent, consent_text_version, ip_hash, user_agent, raw, contact_id, student_id, lead_id, outcome
  ) values (
    v_site, v_sid, v_site, coalesce(nullif(p->>'form_id', ''), 'unknown'), p->>'form_version', coalesce(nullif(p->>'intent', ''), 'enquiry'), v_submitted,
    v_name, v_phone, v_email, nullif(btrim(coalesce(p#>>'{student,name}', '')), ''), v_relationship, v_kind, v_program, v_label, v_intake,
    left(p->>'message', 2000), p->>'preferred_time', nullif(p->>'live_class_session_id', '')::uuid,
    left(p#>>'{attribution,page_url}', 500), left(p#>>'{attribution,referrer}', 500), p#>>'{attribution,cta}',
    p#>>'{attribution,utm_source}', p#>>'{attribution,utm_medium}', p#>>'{attribution,utm_campaign}', p#>>'{attribution,utm_content}',
    p#>>'{attribution,utm_term}', p#>>'{attribution,utm_id}', p#>>'{attribution,gclid}', p#>>'{attribution,gbraid}', p#>>'{attribution,wbraid}',
    p#>>'{attribution,fbclid}', p#>>'{attribution,fbp}', p#>>'{attribution,fbc}',
    (p#>>'{consent,given}')::boolean, p#>>'{consent,text_version}', p#>>'{client,ip_hash}', left(p#>>'{client,user_agent}', 300), p,
    v_contact, v_student, v_lead, v_outcome
  ) returning id into v_submission;

  if v_outcome = 'existing_case' or (v_outcome = 'conflict' and exists (select 1 from public.lead_activities where lead_id = v_lead and activity_type = 'lead_submitted' and created_at < v_submitted)) then
    insert into public.lead_activities (lead_id, activity_type, new_value, note) values (v_lead, 're_enquired', p->>'intent', left(p->>'message', 2000));
  end if;
  if v_conflict then
    insert into public.contact_conflicts (submission_id, contact_id, other_contact_id, reason) values (v_submission, v_contact, v_other, v_reason);
    insert into public.lead_activities (lead_id, activity_type, new_value, note)
    values (v_lead, 'contact_conflict_flagged', v_reason, case v_reason
      when 'phone_and_email_differ' then 'This enquiry''s phone and email belong to two different contacts. Check before merging anything.'
      when 'shared_phone' then 'This phone number is already on another contact with a different name and email. Check whether they are the same person or family.'
      else 'This email is already on another contact with a different name and phone. Check whether they are the same person.' end);
  end if;

  return query select v_outcome, v_submission, v_lead, v_reference, v_contact, v_student;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_is_admin(p_actor uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select public.crm_perm(p_actor, 'admin.team')
$function$;

CREATE OR REPLACE FUNCTION public.crm_no_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  raise exception 'CRM_NO_DELETE: % rows cannot be deleted', tg_table_name using errcode = 'P0001';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_norm_name(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$ select lower(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g')) $function$;

CREATE OR REPLACE FUNCTION public.crm_open_owned(uid uuid)
 RETURNS integer
 LANGUAGE sql
 STABLE
AS $function$
  select count(*)::int from public.leads where assigned_to = uid and status not in ('won', 'lost')
$function$;

CREATE OR REPLACE FUNCTION public.crm_perm(uid uuid, k text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
declare
  current_key text := k;
  depth integer := 0;
begin
  loop
    if current_key is null then return true; end if;
    if depth > 8 or not public.crm_perm_raw(uid, current_key) then return false; end if;
    select requires into current_key from public.crm_permission_catalog where key = current_key;
    depth := depth + 1;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_perm_raw(uid uuid, k text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select coalesce((
    select case
      when not p.is_active then false
      when p.crm_role = 'founder' and c.lock_founder is not null then c.lock_founder
      when p.crm_role = 'sales_manager' and c.lock_sales_manager is not null then c.lock_sales_manager
      when p.crm_role = 'sales_associate' and c.lock_sales_associate is not null then c.lock_sales_associate
      else coalesce(o.granted, r.granted, false)
    end
    from public.profiles p
    join public.crm_permission_catalog c on c.key = k
    left join public.crm_user_permissions o on o.user_id = p.id and o.key = c.key
    left join public.crm_role_permissions r on r.role = p.crm_role and r.key = c.key
    where p.id = uid
  ), false)
$function$;

CREATE OR REPLACE FUNCTION public.crm_phone_lookup(p_actor uuid, p_phone text)
 RETURNS TABLE(o_outcome text, o_lead uuid, o_reference text, o_programme text, o_source text, o_utm_source text, o_form_status text, o_created_at timestamp with time zone, o_completed_at timestamp with time zone)
 LANGUAGE plpgsql
AS $function$
declare
  v_lead public.leads%rowtype;
  v_full boolean;
  v_teams text[];
begin
  perform 1 from public.profiles where id = p_actor and is_active for update;
  if not found or not ((public.crm_perm(p_actor, 'pool.view') and public.crm_perm(p_actor, 'leads.claim')) or public.crm_perm(p_actor, 'team.view_summary')) then
    return query select 'forbidden'::text, null::uuid, null::text, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz; return;
  end if;
  if (select count(*) from public.crm_phone_lookups where actor_id = p_actor and created_at > now() - interval '10 minutes') >= 10
     or (select count(*) from public.crm_phone_lookups where actor_id = p_actor and created_at > now() - interval '1 day') >= 50 then
    return query select 'rate_limited'::text, null::uuid, null::text, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz; return;
  end if;
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{6,14}$' or (p_phone like '+91%' and p_phone !~ '^\+91[6-9][0-9]{9}$') then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'invalid');
    return query select 'invalid'::text, null::uuid, null::text, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz; return;
  end if;
  v_teams := public.crm_viewer_teams(p_actor);
  v_full := public.crm_perm(p_actor, 'team.view_full');
  select * into v_lead from public.leads
  where (whatsapp_number = p_phone or student_id in (
    select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone)) and assigned_to = p_actor and (v_teams is null or team_id = any (v_teams))
  order by created_at desc limit 1;
  if found then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'yours');
    return query select 'yours'::text, v_lead.id, v_lead.reference, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz; return;
  end if;
  select * into v_lead from public.leads
  where (whatsapp_number = p_phone or student_id in (
    select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone)) and assigned_to is null and status not in ('won', 'lost') and (v_teams is null or team_id = any (v_teams))
  order by created_at desc limit 1;
  if found then
    insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'pool');
    return query select 'pool'::text, v_lead.id, v_lead.reference, nullif(concat_ws(' · ', v_lead.program_label, v_lead.intake), ''), v_lead.source, v_lead.utm_source,
      v_lead.form_status::text, v_lead.created_at, v_lead.completed_at;
    return;
  end if;
  if v_full then
    select * into v_lead from public.leads where (whatsapp_number = p_phone or student_id in (
    select sc.student_id from public.student_contacts sc join public.contacts c on c.id = sc.contact_id where c.phone = p_phone)) and (v_teams is null or team_id = any (v_teams))
    order by created_at desc limit 1;
    if found then
      insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'visible');
      return query select 'visible'::text, v_lead.id, v_lead.reference, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz; return;
    end if;
  end if;
  insert into public.crm_phone_lookups (actor_id, outcome) values (p_actor, 'none');
  return query select 'none'::text, null::uuid, null::text, null::text, null::text, null::text, null::text, null::timestamptz, null::timestamptz;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_reason_ok(code text, note text)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select coalesce(
    code in ('workload', 'availability', 'language_region', 'expertise', 'escalation', 'team_change', 'other')
      and (code <> 'other' or length(btrim(coalesce(note, ''))) >= 3)
      and length(coalesce(note, '')) <= 500,
    false)
$function$;

CREATE OR REPLACE FUNCTION public.crm_request_ownership_change(p_lead uuid, p_actor uuid, p_kind text, p_reason text, p_note text, p_suggested uuid)
 RETURNS TABLE(o_outcome text, o_request uuid)
 LANGUAGE plpgsql
AS $function$
declare
  v_id uuid;
  v_team text;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not exists (select 1 from public.profiles where id = p_actor and is_active) then
    return query select 'forbidden'::text, null::uuid; return;
  end if;
  if p_kind not in ('reassign', 'release') or not public.crm_reason_ok(p_reason, v_note) then
    return query select 'reason'::text, null::uuid; return;
  end if;
  select team_id into v_team from public.leads where id = p_lead and assigned_to = p_actor for update;
  if not found or not public.crm_in_team(p_actor, v_team) then return query select 'not_found'::text, null::uuid; return; end if;
  if exists (select 1 from public.lead_ownership_requests where lead_id = p_lead and status = 'pending') then
    return query select 'duplicate'::text, null::uuid; return;
  end if;
  insert into public.lead_ownership_requests (lead_id, requested_by, kind, reason_code, reason_note, suggested_owner)
  values (p_lead, p_actor, p_kind, p_reason, v_note,
    case when p_kind = 'reassign' and exists (select 1 from public.profiles where id = p_suggested and is_active and id <> p_actor)
              and public.crm_in_team(p_suggested, v_team) then p_suggested end)
  returning id into v_id;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (p_lead, p_actor, 'ownership_requested', p_kind, v_note);
  return query select 'requested'::text, v_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_resolve_conflict(p_actor uuid, p_conflict uuid, p_decision text, p_note text)
 RETURNS TABLE(o_outcome text, o_lead uuid)
 LANGUAGE plpgsql
AS $function$
declare
  v_lead uuid;
  v_status text;
begin
  if p_decision not in ('same_person', 'different_people') then
    return query select 'invalid'::text, null::uuid; return;
  end if;
  select s.lead_id, cc.status into v_lead, v_status
  from public.contact_conflicts cc join public.submissions s on s.id = cc.submission_id
  where cc.id = p_conflict
  for update of cc;
  -- Unknown, or a case the actor may not edit (including another team's): the same answer, so nothing is revealed.
  if v_lead is null or not exists (
    select 1 from public.leads l where l.id = v_lead and public.crm_can_edit(p_actor, l.assigned_to, l.team_id)
  ) then
    return query select 'not_found'::text, null::uuid; return;
  end if;
  if v_status <> 'open' then
    return query select 'already'::text, v_lead; return;
  end if;
  update public.contact_conflicts
  set status = p_decision, resolved_by = p_actor, resolved_at = now(), note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
  where id = p_conflict;
  insert into public.lead_activities (lead_id, actor_user_id, activity_type, new_value, note)
  values (v_lead, p_actor, 'contact_conflict_resolved', p_decision, nullif(left(btrim(coalesce(p_note, '')), 500), ''));
  update public.leads l set needs_review = false
  where l.id = v_lead and l.needs_review and not exists (
    select 1 from public.contact_conflicts cc join public.submissions s on s.id = cc.submission_id
    where s.lead_id = l.id and cc.status = 'open'
  );
  return query select 'resolved'::text, v_lead;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_revoke_invitation(p_actor uuid, p_invitation uuid)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  update public.crm_invitations set revoked_at = now(), revoked_by = p_actor
  where id = p_invitation and revoked_at is null and accepted_at is null;
  if not found then return 'not_pending'; end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_invitation_id) values (p_actor, 'invite_revoked', p_invitation);
  return 'revoked';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_role_lock(p_role crm_role, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select case p_role when 'founder' then lock_founder when 'sales_manager' then lock_sales_manager else lock_sales_associate end
  from public.crm_permission_catalog where key = p_key
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_capacity(p_actor uuid, p_capacity integer)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old integer;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_capacity is null or p_capacity not between 1 and 500 then return 'invalid'; end if;
  select associate_capacity into v_old from public.crm_settings where id = 1 for update;
  if v_old = p_capacity then return 'unchanged'; end if;
  update public.crm_settings set associate_capacity = p_capacity, updated_at = now(), updated_by = p_actor where id = 1;
  insert into public.crm_permission_changes (actor_id, change_kind, old_value, new_value) values (p_actor, 'capacity', v_old::text, p_capacity::text);
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_member_active(p_actor uuid, p_target uuid, p_active boolean)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old boolean;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_actor = p_target then return 'self'; end if;
  select is_active into v_old from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if v_old = p_active then return 'unchanged'; end if;
  begin
    update public.profiles set is_active = p_active where id = p_target;
  exception when sqlstate 'P0001' then
    return 'last_founder';
  end;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_active', p_target, v_old::text, p_active::text);
  -- A deactivated person's pending requests are withdrawn; their leads stay assigned for a Founder or manager to move.
  if not p_active then
    update public.lead_ownership_requests set status = 'cancelled', decided_by = p_actor, decided_at = now()
    where requested_by = p_target and status = 'pending';
  end if;
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_member_name(p_actor uuid, p_target uuid, p_name text)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old text;
  v_name text := btrim(coalesce(p_name, ''));
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if length(v_name) not between 2 and 80 then return 'invalid'; end if;
  select name into v_old from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if v_old = v_name then return 'unchanged'; end if;
  update public.profiles set name = v_name where id = p_target;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_name', p_target, v_old, v_name);
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_member_role(p_actor uuid, p_target uuid, p_role crm_role)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old public.crm_role;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_actor = p_target then return 'self'; end if;
  select crm_role into v_old from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if v_old = p_role then return 'unchanged'; end if;
  begin
    update public.profiles set crm_role = p_role where id = p_target;
  exception when sqlstate 'P0001' then
    return 'last_founder';
  end;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_role', p_target, v_old::text, p_role::text);
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_member_teams(p_actor uuid, p_target uuid, p_teams text[])
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old text;
  v_new text[] := coalesce((select array_agg(distinct t order by t) from unnest(p_teams) t), '{}');
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  perform 1 from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if cardinality(v_new) > 0 and not public.crm_valid_teams(v_new) then return 'invalid'; end if;
  if exists (select 1 from public.leads where assigned_to = p_target and status not in ('won', 'lost') and not (team_id = any (v_new))) then
    return 'owns_leads';
  end if;
  select string_agg(team_id, ',' order by team_id) into v_old from public.profile_teams where profile_id = p_target;
  delete from public.profile_teams where profile_id = p_target and not (team_id = any (v_new));
  insert into public.profile_teams (profile_id, team_id, added_by) select p_target, t, p_actor from unnest(v_new) t on conflict do nothing;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, old_value, new_value)
  values (p_actor, 'user_teams', p_target, v_old, array_to_string(v_new, ','));
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_role_permission(p_actor uuid, p_role crm_role, p_key text, p_granted boolean)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_old boolean;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if not exists (select 1 from public.crm_permission_catalog where key = p_key) then return 'unknown'; end if;
  if public.crm_role_lock(p_role, p_key) is not null then return 'locked'; end if;
  select granted into v_old from public.crm_role_permissions where role = p_role and key = p_key for update;
  if v_old is not distinct from p_granted then return 'unchanged'; end if;
  insert into public.crm_role_permissions (role, key, granted, updated_at, updated_by) values (p_role, p_key, p_granted, now(), p_actor)
  on conflict (role, key) do update set granted = excluded.granted, updated_at = now(), updated_by = p_actor;
  insert into public.crm_permission_changes (actor_id, change_kind, target_role, permission_key, old_value, new_value)
  values (p_actor, 'role_default', p_role, p_key, coalesce(v_old::text, 'unset'), p_granted::text);
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_set_user_permission(p_actor uuid, p_target uuid, p_key text, p_granted boolean)
 RETURNS text
 LANGUAGE plpgsql
AS $function$
declare
  v_role public.crm_role;
  v_old boolean;
begin
  if not public.crm_is_admin(p_actor) then return 'forbidden'; end if;
  if p_actor = p_target then return 'self'; end if;
  select crm_role into v_role from public.profiles where id = p_target for update;
  if not found then return 'not_found'; end if;
  if not exists (select 1 from public.crm_permission_catalog where key = p_key) then return 'unknown'; end if;
  if public.crm_role_lock(v_role, p_key) is not null then return 'locked'; end if;
  select granted into v_old from public.crm_user_permissions where user_id = p_target and key = p_key;
  if v_old is not distinct from p_granted then return 'unchanged'; end if;
  if p_granted is null then
    delete from public.crm_user_permissions where user_id = p_target and key = p_key;
  else
    insert into public.crm_user_permissions (user_id, key, granted, updated_at, updated_by) values (p_target, p_key, p_granted, now(), p_actor)
    on conflict (user_id, key) do update set granted = excluded.granted, updated_at = now(), updated_by = p_actor;
  end if;
  insert into public.crm_permission_changes (actor_id, change_kind, target_user_id, permission_key, old_value, new_value)
  values (p_actor, 'user_override', p_target, p_key, coalesce(v_old::text, 'role'), coalesce(p_granted::text, 'role'));
  return 'saved';
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_sync_legacy_role()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if tg_op = 'INSERT' then
    if new.crm_role is null then
      new.crm_role := case when new.role = 'admin' then 'founder'::public.crm_role else 'sales_associate'::public.crm_role end;
    end if;
  elsif new.crm_role is not distinct from old.crm_role and new.role is distinct from old.role then
    -- Only the legacy column changed (the previous release wrote it): follow it.
    new.crm_role := case
      when new.role = 'admin' then 'founder'::public.crm_role
      when old.crm_role = 'founder' then 'sales_associate'::public.crm_role
      else old.crm_role
    end;
  end if;
  new.role := case when new.crm_role = 'founder' then 'admin'::public.user_role else 'team_member'::public.user_role end;
  if tg_op = 'UPDATE' then
    new.updated_at := now();
    if old.is_active and not new.is_active then new.deactivated_at := now(); end if;
    if new.is_active then new.deactivated_at := null; end if;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_sync_stage()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare
  v_phase public.lead_status;
begin
  if tg_op = 'INSERT' and new.stage_key is null then
    select key into new.stage_key from public.pipeline_stages where team_id = new.team_id and phase = new.status and active order by position limit 1;
    return new;
  end if;
  if tg_op = 'UPDATE' and new.stage_key is distinct from old.stage_key then
    select phase into v_phase from public.pipeline_stages where team_id = new.team_id and key = new.stage_key;
    if v_phase is null then raise exception 'CRM_STAGE: unknown stage % for team %', new.stage_key, new.team_id; end if;
    new.status := v_phase;
  elsif new.status is distinct from old.status or new.team_id is distinct from old.team_id then
    if not exists (select 1 from public.pipeline_stages where team_id = new.team_id and key = new.stage_key and phase = new.status) then
      select key into new.stage_key from public.pipeline_stages where team_id = new.team_id and phase = new.status and active order by position limit 1;
    end if;
  end if;
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.crm_valid_teams(p_teams text[])
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select coalesce(cardinality(p_teams), 0) > 0
    and not exists (select 1 from unnest(p_teams) t where t not in (select id from public.teams))
$function$;

CREATE OR REPLACE FUNCTION public.crm_viewer(uid uuid)
 RETURNS TABLE(id uuid, crm_role crm_role, team_full boolean, team_summary boolean, pool boolean, reports_team boolean, insights_team boolean, teams text[])
 LANGUAGE sql
 STABLE
AS $function$
  select p.id, p.crm_role,
    public.crm_perm(p.id, 'team.view_full'),
    public.crm_perm(p.id, 'team.view_summary'),
    public.crm_perm(p.id, 'pool.view'),
    public.crm_perm(p.id, 'reports.team'),
    public.crm_perm(p.id, 'insights.team'),
    public.crm_viewer_teams(p.id)
  from public.profiles p
  where p.id = uid and p.is_active
$function$;

CREATE OR REPLACE FUNCTION public.crm_viewer_teams(uid uuid)
 RETURNS text[]
 LANGUAGE sql
 STABLE
AS $function$
  select case
    when not exists (select 1 from public.profiles where id = uid and is_active) then '{}'::text[]
    when public.crm_perm(uid, 'teams.all') then null
    else coalesce((select array_agg(team_id order by team_id) from public.profile_teams where profile_id = uid), '{}'::text[])
  end
$function$;

CREATE OR REPLACE FUNCTION public.touch_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

create view public.member_names as
SELECT id,
    name
   FROM profiles
  WHERE is_active;

create view public.lead_directory as
SELECT l.id,
    l.submission_id,
    l.reference,
    l.full_name,
    l.whatsapp_number,
    l.status,
    l.lead_quality,
    l.assigned_to,
    assignee.name AS assignee_name,
    l.source,
    l.utm_source,
    l.utm_medium,
    l.utm_campaign,
    l.utm_content,
    l.utm_term,
    l.gclid,
    l.fbclid,
    l.landing_page_url,
    l.cta_source,
    l.created_at,
    l.updated_at,
    l.last_contacted_at,
    l.closed_at,
    l.deal_value,
    l.lost_reason,
    next_follow.id AS next_follow_up_id,
    next_follow.due_at AS next_follow_up_at,
    next_follow.note AS next_follow_up_note,
    next_follow.assigned_to AS next_follow_up_assigned_to,
    l.form_status,
    l.completed_at,
    l.qualified_at,
    l.first_qualified_at,
    l.qualified_by,
    l.qualification_note,
    l.qualification_revoked_at,
    l.reached_at,
    l.revenue_received,
    l.paid_at,
    l.transaction_reference,
    l.won_by,
    l.team_id,
    l.student_id,
    l.contact_id,
    l.program_kind,
    l.program,
    l.program_label,
    l.intake,
    l.stage_key,
    l.needs_review,
    l.last_submission_at
   FROM leads l
     LEFT JOIN profiles assignee ON assignee.id = l.assigned_to
     LEFT JOIN LATERAL ( SELECT follow_ups.id,
            follow_ups.due_at,
            follow_ups.note,
            follow_ups.assigned_to
           FROM follow_ups
          WHERE follow_ups.lead_id = l.id AND follow_ups.status = 'pending'::follow_up_status
          ORDER BY follow_ups.due_at
         LIMIT 1) next_follow ON true;

create view public.active_follow_ups as
SELECT f.id,
    f.lead_id,
    f.assigned_to,
    f.due_at,
    f.note,
    f.status,
    f.created_at,
    l.full_name,
    l.status AS lead_status,
    l.whatsapp_number,
    l.assigned_to AS lead_assigned_to,
    assignee.name AS assignee_name
   FROM follow_ups f
     JOIN leads l ON l.id = f.lead_id
     LEFT JOIN profiles assignee ON assignee.id = f.assigned_to
  WHERE f.status = 'pending'::follow_up_status AND (l.status <> ALL (ARRAY['won'::lead_status, 'lost'::lead_status]));

CREATE TRIGGER contacts_touch BEFORE UPDATE ON public.contacts FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER crm_permission_changes_append_only BEFORE DELETE OR UPDATE ON public.crm_permission_changes FOR EACH ROW EXECUTE FUNCTION crm_append_only();
CREATE TRIGGER follow_ups_touch BEFORE UPDATE ON public.follow_ups FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER lead_ownership_events_append_only BEFORE DELETE OR UPDATE ON public.lead_ownership_events FOR EACH ROW EXECUTE FUNCTION crm_append_only();
CREATE TRIGGER lead_ownership_requests_no_delete BEFORE DELETE ON public.lead_ownership_requests FOR EACH ROW EXECUTE FUNCTION crm_no_delete();
CREATE TRIGGER leads_sync_stage BEFORE INSERT OR UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION crm_sync_stage();
CREATE TRIGGER leads_touch BEFORE UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER crm_end_sessions_on_deactivation AFTER UPDATE OF is_active ON public.profiles FOR EACH ROW EXECUTE FUNCTION crm_end_sessions_on_deactivation();
CREATE TRIGGER profiles_keep_founder AFTER DELETE OR UPDATE ON public.profiles FOR EACH STATEMENT EXECUTE FUNCTION crm_guard_founders();
CREATE TRIGGER profiles_sync_role BEFORE INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION crm_sync_legacy_role();
CREATE TRIGGER students_touch BEFORE UPDATE ON public.students FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER submissions_append_only BEFORE DELETE OR UPDATE ON public.submissions FOR EACH ROW EXECUTE FUNCTION crm_append_only();

insert into public.crm_permission_catalog (key, label, description, sort, requires, lock_founder, lock_sales_manager, lock_sales_associate) values
  ('admin.team', 'Team & Permissions', 'Invite and deactivate people, change roles and permissions, and set capacity. Founders only.', 120, null, true, false, false),
  ('insights.team', 'Team Insights', 'Whole-pipeline totals, revenue and campaigns. Without it, Insights shows the person''s own leads.', 90, null, true, null, false),
  ('leads.claim', 'Claim enquiries', 'Take an unclaimed enquiry. Associates are limited by the capacity setting.', 20, null, true, null, null),
  ('leads.export', 'Export leads', 'Download a CSV of the leads the person can see, with only the fields they can see.', 100, null, true, null, false),
  ('pool.view', 'See unclaimed enquiries', 'Enquiry ID, course or destination, intake, source and time received only. No name or contact details before claiming.', 10, null, true, null, null),
  ('reports.team', 'Team Today and Follow-ups', 'See the whole team''s queue and follow-ups, at the lead access level above.', 80, 'team.view_summary', true, null, false),
  ('team.assign', 'Assign and reassign leads', 'Assign, reassign and release leads with a reason, and decide reassignment requests. Managers cannot move Founders'' leads or assign to a Founder.', 60, 'team.view_summary', true, null, false),
  ('team.edit', 'Work on team leads', 'Log calls, change stages, schedule follow-ups and record payments on leads owned by others.', 50, 'team.view_full', true, null, false),
  ('team.exceed_capacity', 'Assign beyond capacity', 'Assign a lead to an associate who is already at the capacity limit.', 70, 'team.assign', true, null, false),
  ('team.view_full', 'See team leads in full', 'Everything on leads owned by others, including phone, notes, activity and payments.', 40, 'team.view_summary', true, null, false),
  ('team.view_summary', 'See team leads (summary)', 'Name, course or destination, stage, owner and dates of leads owned by others. No phone, notes or contact history.', 30, null, true, null, false),
  ('teams.all', 'All teams', 'Apply the permissions above to every team, not only the teams the person belongs to.', 5, null, true, null, false);

insert into public.crm_role_permissions (role, key, granted, updated_by) values
  ('sales_manager', 'insights.team', false, null),
  ('sales_manager', 'leads.claim', true, null),
  ('sales_manager', 'leads.export', false, null),
  ('sales_manager', 'pool.view', true, null),
  ('sales_manager', 'reports.team', true, null),
  ('sales_manager', 'team.assign', true, null),
  ('sales_manager', 'team.edit', false, null),
  ('sales_manager', 'team.exceed_capacity', false, null),
  ('sales_manager', 'team.view_full', false, null),
  ('sales_manager', 'team.view_summary', true, null),
  ('sales_manager', 'teams.all', false, null),
  ('sales_associate', 'leads.claim', true, null),
  ('sales_associate', 'pool.view', true, null);

insert into public.crm_settings (id, associate_capacity, updated_by) values
  (1, 20, null);

insert into public.teams (id, name, sort) values
  ('dm', 'Digital Marketing', 10),
  ('sa', 'Study Abroad', 20);

insert into public.pipeline_stages (team_id, key, label, phase, position, active) values
  ('dm', 'new', 'New enquiry', 'new', 10, true),
  ('dm', 'contacted', 'Contacted', 'contacting', 20, true),
  ('dm', 'demo_booked', 'Demo booked', 'interested', 30, true),
  ('dm', 'fee_shared', 'Fee shared', 'proposal_sent', 40, true),
  ('dm', 'enrolled', 'Enrolled', 'won', 90, true),
  ('dm', 'not_enrolled', 'Not enrolled', 'lost', 95, true),
  ('sa', 'new', 'New enquiry', 'new', 10, true),
  ('sa', 'counselled', 'Counselled', 'contacting', 20, true),
  ('sa', 'profile_assessed', 'Profile assessed', 'interested', 30, true),
  ('sa', 'applying', 'Applying', 'proposal_sent', 40, true),
  ('sa', 'offer_received', 'Offer received', 'proposal_sent', 50, true),
  ('sa', 'visa', 'Visa', 'proposal_sent', 60, true),
  ('sa', 'enrolled', 'Enrolled', 'won', 90, true),
  ('sa', 'closed', 'Closed', 'lost', 95, true);
