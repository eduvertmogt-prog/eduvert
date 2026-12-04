-- Editor sessions started through the CRM are re-checked with the CRM at most once a minute (ve/core/crm-link.ts), so
-- deactivating someone in the CRM ends their editor access without a second step on each website.
alter table ve_sessions add column if not exists crm_checked_at timestamptz not null default now();
