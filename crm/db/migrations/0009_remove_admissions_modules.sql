-- EduVert decisions (Dec 2026), part 1: what the CRM no longer does.
--
-- Batches, waitlists, seats and live classes are removed entirely (decisions Q31-Q36): EduVert wants a CRM, not admissions
--   software. Their tables and functions go, and so does the public schedule the websites read: nothing from the CRM is
--   shown on the public websites any more. Website enquiries still come in through the intake.
-- The Hot / Warm / Cold quality field is removed (Q13). Stages and the separate Qualified label stay.
-- The inherited two-step "incomplete form" state is removed (F18). Its replacement is leads.incomplete: an enquiry saved with
--   a valid phone number but without the other required details, which the case owner completes later (migration 0012).
-- The unused single-payment and deal-value fields of the first CRM version are removed (F01, F20): payments live in
--   case_payments.
-- Needs review becomes the Likely Duplicate label (Q18, Q23): a label only, with no review workflow and no merging.

/* Batches, waitlists and live classes ------------------------------------------------------------------------ */

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as signature
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('crm_public_schedule', 'crm_book_live_class', 'crm_save_live_class', 'crm_cancel_live_class', 'crm_save_batch', 'crm_place_in_batch')
  loop
    execute 'drop function ' || r.signature;
  end loop;
end;
$$;

drop table if exists public.live_class_bookings;
drop table if exists public.live_class_sessions;
drop table if exists public.batch_seats;
drop table if exists public.batches;

-- Submissions are append-only rows; removing a column is a schema change, not an edit of a row. The original request body
-- stays in submissions.raw.
alter table public.submissions drop column if exists live_class_session_id;

/* Quality, the old form state, and the old payment fields ----------------------------------------------------- */

drop view if exists public.lead_directory;

drop index if exists public.leads_form_status_idx;
alter table public.leads drop constraint if exists leads_received_revenue;
alter table public.leads
  drop column if exists lead_quality,
  drop column if exists form_status,
  drop column if exists completed_at,
  drop column if exists revenue_received,
  drop column if exists revenue_currency,
  drop column if exists paid_at,
  drop column if exists transaction_reference,
  drop column if exists deal_value,
  drop column if exists won_by;
drop type if exists public.lead_quality;
drop type if exists public.form_status;

-- The new Incomplete label (completed by the case owner; see 0012).
alter table public.leads add column if not exists incomplete boolean not null default false;
alter table public.leads add column if not exists details_completed_at timestamptz;
alter table public.leads add column if not exists details_completed_by uuid references public.profiles (id);
create index if not exists leads_incomplete_idx on public.leads (team_id, created_at desc) where incomplete;

-- Needs review becomes Likely Duplicate. Live-class flags no longer exist, so only contact matches carry the label.
alter table public.leads rename column needs_review to likely_duplicate;
update public.leads l set likely_duplicate = exists (
  select 1 from public.contact_conflicts cc join public.submissions s on s.id = cc.submission_id where s.lead_id = l.id
);

create view public.lead_directory as
select l.id, l.submission_id, l.reference, l.full_name, l.whatsapp_number, l.status, l.assigned_to, assignee.name as assignee_name,
  l.source, l.utm_source, l.utm_medium, l.utm_campaign, l.utm_content, l.utm_term, l.gclid, l.fbclid, l.landing_page_url, l.cta_source,
  l.created_at, l.updated_at, l.last_contacted_at, l.closed_at, l.lost_reason,
  next_follow.id as next_follow_up_id, next_follow.due_at as next_follow_up_at, next_follow.note as next_follow_up_note,
  next_follow.assigned_to as next_follow_up_assigned_to,
  l.qualified_at, l.first_qualified_at, l.qualified_by, l.qualification_note, l.qualification_revoked_at, l.reached_at,
  l.team_id, l.student_id, l.contact_id, l.program_kind, l.program, l.program_label, l.intake, l.stage_key,
  l.likely_duplicate, l.last_submission_at, l.incomplete
from public.leads l
left join public.profiles assignee on assignee.id = l.assigned_to
left join lateral (
  select f.id, f.due_at, f.note, f.assigned_to from public.follow_ups f
  where f.lead_id = l.id and f.status = 'pending'
  order by f.due_at limit 1
) next_follow on true;

/* Leftover description from the Google sign-in era (F20) ----------------------------------------------------- */

comment on table public.auth_account is 'Sign-in accounts: one password account per person (provider "credential"), created only by accepting an invitation. Password hashes only.';
