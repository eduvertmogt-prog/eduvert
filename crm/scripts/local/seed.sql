-- LOCAL DEVELOPMENT ONLY. Fictional people on the reserved .test domain and +91 90000 test numbers.

insert into auth_user (id, name, email, "emailVerified") values
  ('00000000-0000-4000-8000-000000000001', 'Farah Founder', 'founder@eduvert.test', true),
  ('00000000-0000-4000-8000-000000000002', 'Dev Manager', 'dm.manager@eduvert.test', true),
  ('00000000-0000-4000-8000-000000000003', 'Dina Counsellor', 'dm.counsellor@eduvert.test', true),
  ('00000000-0000-4000-8000-000000000004', 'Sami Manager', 'sa.manager@eduvert.test', true),
  ('00000000-0000-4000-8000-000000000005', 'Sara Counsellor', 'sa.counsellor@eduvert.test', true);

insert into profiles (id, name, email, crm_role) values
  ('00000000-0000-4000-8000-000000000001', 'Farah Founder', 'founder@eduvert.test', 'founder'),
  ('00000000-0000-4000-8000-000000000002', 'Dev Manager', 'dm.manager@eduvert.test', 'sales_manager'),
  ('00000000-0000-4000-8000-000000000003', 'Dina Counsellor', 'dm.counsellor@eduvert.test', 'sales_associate'),
  ('00000000-0000-4000-8000-000000000004', 'Sami Manager', 'sa.manager@eduvert.test', 'sales_manager'),
  ('00000000-0000-4000-8000-000000000005', 'Sara Counsellor', 'sa.counsellor@eduvert.test', 'sales_associate');

-- Every active person has at least one workspace (decision Q06); the Founder is in both.
insert into profile_teams (profile_id, team_id) values
  ('00000000-0000-4000-8000-000000000001', 'dm'),
  ('00000000-0000-4000-8000-000000000001', 'sa'),
  ('00000000-0000-4000-8000-000000000002', 'dm'),
  ('00000000-0000-4000-8000-000000000003', 'dm'),
  ('00000000-0000-4000-8000-000000000004', 'sa'),
  ('00000000-0000-4000-8000-000000000005', 'sa');

-- Managers see their team in full and can work on and assign its leads.
insert into crm_user_permissions (user_id, key, granted, updated_by)
select m, k, true, '00000000-0000-4000-8000-000000000001'
from unnest(array['00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000004']::uuid[]) m,
     unnest(array['team.view_full', 'team.edit', 'insights.team', 'leads.export']) k;

-- Enquiries, through the same function the website intake will call.
select crm_ingest_submission(s::jsonb) from unnest(array[
  -- Digital Marketing: one learner, a re-enquiry about the same course and intake, then a second course.
  '{"site":"dm","submission_id":"10000000-0000-4000-8000-000000000001","form_id":"demo-dialog","intent":"free_demo","submitted_at":"2026-11-27T09:12:00+05:30",
    "contact":{"name":"Aarav Test","phone":"+919000010001","email":"aarav@example.test"},"program":{"kind":"course","slug":"seo-course-in-navi-mumbai","label":"Advanced SEO Course"},"intake":"Jan 2027",
    "attribution":{"page_url":"/seo-course-in-navi-mumbai?utm_source=google&utm_campaign=seo-jan","utm_source":"google","utm_medium":"cpc","utm_campaign":"seo-jan","gclid":"test-gclid-1"},"consent":{"given":true,"text_version":"2026-11"}}',
  '{"site":"dm","submission_id":"10000000-0000-4000-8000-000000000002","form_id":"contact-form","intent":"contact_message","submitted_at":"2026-11-28T18:40:00+05:30",
    "contact":{"name":"Aarav Test","phone":"+919000010001","email":"aarav@example.test"},"program":{"kind":"course","slug":"seo-course-in-navi-mumbai","label":"Advanced SEO Course"},"intake":"Jan 2027",
    "message":"Is there a weekend batch?","attribution":{"page_url":"/contact","utm_source":"instagram","utm_medium":"social","utm_campaign":"brand"}}',
  '{"site":"dm","submission_id":"10000000-0000-4000-8000-000000000003","form_id":"demo-dialog","intent":"course_enquiry","submitted_at":"2026-11-29T10:05:00+05:30",
    "contact":{"name":"Aarav Test","phone":"+919000010001","email":"aarav@example.test"},"program":{"kind":"course","slug":"sem-course","label":"SEM & Performance Marketing"},"intake":"Feb 2027",
    "attribution":{"page_url":"/sem-course","utm_source":"google","utm_medium":"cpc","utm_campaign":"sem-feb"}}',
  '{"site":"dm","submission_id":"10000000-0000-4000-8000-000000000004","form_id":"demo-dialog","intent":"admission_request","submitted_at":"2026-11-29T11:30:00+05:30",
    "contact":{"name":"Neha Sample","phone":"+919000010002","email":"neha@example.test"},"program":{"kind":"course","slug":"digital-marketing","label":"Professional Digital Marketing Program"},"intake":"Jan 2027",
    "attribution":{"page_url":"/programs/professional-digital-marketing","utm_source":"facebook","utm_medium":"paid","utm_campaign":"flagship-jan","fbclid":"test-fbclid-1"}}',
  '{"site":"dm","submission_id":"10000000-0000-4000-8000-000000000005","form_id":"demo-dialog","intent":"counsellor_callback","submitted_at":"2026-11-29T12:10:00+05:30",
    "contact":{"name":"Rohan Example","phone":"+919000010003"},"attribution":{"page_url":"/"}}',
  -- Study Abroad: one parent enquiring for two children, plus a phone/email clash between two different people.
  '{"site":"sa","submission_id":"20000000-0000-4000-8000-000000000001","form_id":"personal-invitation","intent":"counselling","submitted_at":"2026-11-26T20:00:00+05:30",
    "contact":{"name":"Meena Parent","phone":"+919000020001","email":"meena@example.test"},"student":{"name":"Isha Parent","relationship":"parent"},
    "program":{"kind":"destination","slug":"study-in-united-kingdom","label":"United Kingdom"},"intake":"Sep 2027","message":"Masters in data science.",
    "attribution":{"page_url":"/study-in-united-kingdom","referrer":"https://www.google.com/","utm_source":"google","utm_medium":"organic"}}',
  '{"site":"sa","submission_id":"20000000-0000-4000-8000-000000000002","form_id":"booking-dialog","intent":"counselling","submitted_at":"2026-11-28T19:30:00+05:30",
    "contact":{"name":"Meena Parent","phone":"+919000020001","email":"meena@example.test"},"student":{"name":"Kabir Parent","relationship":"parent"},
    "program":{"kind":"destination","slug":"study-in-canada","label":"Canada"},"intake":"Jan 2028","attribution":{"page_url":"/"}}',
  '{"site":"sa","submission_id":"20000000-0000-4000-8000-000000000003","form_id":"landing-form","intent":"landing","submitted_at":"2026-11-29T08:45:00+05:30",
    "contact":{"name":"Zoya Student","phone":"+919000020002","email":"zoya@example.test"},"program":{"kind":"destination","slug":"study-in-ireland","label":"Ireland"},"intake":"Sep 2027",
    "attribution":{"page_url":"/studyabroad?utm_source=meta&utm_campaign=sa-ireland","utm_source":"meta","utm_medium":"paid","utm_campaign":"sa-ireland","fbclid":"test-fbclid-2"}}',
  '{"site":"sa","submission_id":"20000000-0000-4000-8000-000000000004","form_id":"contact-form","intent":"contact","submitted_at":"2026-11-29T13:00:00+05:30",
    "contact":{"name":"Vikram Other","phone":"+919000020003","email":"zoya@example.test"},"program":{"kind":"destination","slug":"study-in-australia","label":"Australia"},"intake":"Feb 2028",
    "attribution":{"page_url":"/contact"}}'
]) s;

-- Some work already done, so Today and Follow-ups have content.
select crm_claim_lead(l.id, '00000000-0000-4000-8000-000000000003') from leads l where l.full_name = 'Neha Sample';
select crm_claim_lead(l.id, '00000000-0000-4000-8000-000000000005') from leads l where l.full_name = 'Isha Parent';
insert into follow_ups (lead_id, assigned_to, due_at, note)
select l.id, l.assigned_to, now() - interval '2 hours', 'Call back about the January batch.' from leads l where l.full_name = 'Neha Sample';
insert into follow_ups (lead_id, assigned_to, due_at, note)
select l.id, l.assigned_to, now() + interval '1 day', 'Share the UK shortlist.' from leads l where l.full_name = 'Isha Parent';
update leads set stage_key = 'counselled' where full_name = 'Isha Parent';
