-- A website booking for a session the CRM does not know (deleted, or a stale page) is not dropped silently: the case is
-- flagged for review and its history says which session was asked for.
create or replace function public.crm_book_live_class(p_session uuid, p_lead uuid, p_submission uuid)
returns text
language plpgsql
as $$
declare
  v_session public.live_class_sessions%rowtype;
  v_booked integer;
  v_state text;
begin
  select * into v_session from public.live_class_sessions where id = p_session for update;
  if not found then
    insert into public.lead_activities (lead_id, activity_type, new_value, note)
    values (p_lead, 'live_class_booked', 'session_closed', 'Unknown session ' || p_session::text);
    update public.leads set needs_review = true where id = p_lead;
    return 'session_closed';
  end if;
  if v_session.cancelled_at is not null or v_session.starts_at <= now() then v_state := 'session_closed';
  else
    select count(*) into v_booked from public.live_class_bookings where session_id = p_session and state = 'booked';
    v_state := case when v_session.capacity is null or v_booked < v_session.capacity then 'booked' else 'over_capacity' end;
  end if;
  insert into public.live_class_bookings (session_id, lead_id, submission_id, state) values (p_session, p_lead, p_submission, v_state)
  on conflict (session_id, lead_id) do nothing;
  insert into public.lead_activities (lead_id, activity_type, new_value, note)
  values (p_lead, 'live_class_booked', v_state, to_char(v_session.starts_at at time zone 'Asia/Kolkata', 'Dy DD Mon, HH12:MI am') || ' · ' || v_session.mode);
  if v_state <> 'booked' then update public.leads set needs_review = true where id = p_lead; end if;
  return v_state;
end;
$$;
