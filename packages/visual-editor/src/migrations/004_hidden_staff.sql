-- A Founder's break-glass editor account that never appears in the Access list and can only be changed in the database.
-- `hidden` is set only by a direct database change; listStaff() and setStaffAccess() (ve/core/server.ts) leave hidden
-- rows out of every editor screen, while sign-in (by linked CRM id) and all edit/publish actions keep working, so the
-- account stays usable and its actions stay recorded in ve_versions.
alter table ve_staff add column if not exists hidden boolean not null default false;
