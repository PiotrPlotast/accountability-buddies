-- Daily nudges (2026-11-29): `enqueue_daily_nudges(p_now)` writes a general
-- "you haven't ticked anything today" push at two fixed local times, 15:00 and
-- 19:30 in the person's own timezone. It runs inside the same 5-minute
-- dispatch-notifications job as `enqueue_due_reminders`, and uses the
-- 'reminder' notification type (tag: `data.kind = 'daily'`) so a tap already
-- opens your own tab.
--
-- Run against a database with every migration applied (e.g. `supabase start`):
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/daily_nudges.sql
-- Each case raises on failure; everything runs in one transaction that is
-- rolled back, so nothing is left behind.
--
-- `p_now` is passed explicitly so a case can stand at any wall-clock time. The
-- times are built on `current_date`, because a log may only be dated within a
-- day of the server's date.

begin;

-- A person with a push token (the nudge needs a phone to reach), unless told not to.
create function pg_temp.mk_user(p_tz text default 'UTC', p_token boolean default true)
  returns uuid language plpgsql as $$
declare _id uuid := gen_random_uuid();
begin
  insert into auth.users (id) values (_id);
  insert into public.notification_prefs (user_id) values (_id) on conflict (user_id) do nothing;
  update public.notification_prefs set timezone = p_tz where user_id = _id;
  if p_token then
    insert into public.device_push_tokens (user_id, expo_push_token)
    values (_id, 'ExponentPushToken[' || _id || ']');
  end if;
  return _id;
end $$;

create function pg_temp.mk_goal(
  p_user uuid, p_days int[] default array[0,1,2,3,4,5,6], p_title text default 'Run')
  returns uuid language plpgsql as $$
declare _g uuid; _goal uuid;
begin
  -- One group per person: a second habit goes in the group the first made.
  select group_id into _g from public.group_members where user_id = p_user;
  if _g is null then
    insert into public.groups (name) values ('test') returning id into _g;
    insert into public.group_members (group_id, user_id) values (_g, p_user);
  end if;
  insert into public.goals (user_id, group_id, title, icon, repeat_days)
  values (p_user, _g, p_title, '🏃', p_days) returning id into _goal;
  return _goal;
end $$;

-- `p_local` on `p_day` (default today), as seen in `p_tz`.
create function pg_temp.at(p_local time, p_tz text default 'UTC', p_day date default current_date)
  returns timestamptz language sql as $$
  select (p_day + p_local) at time zone p_tz
$$;

create function pg_temp.today_idx(p_day date default current_date)
  returns int language sql as $$ select extract(isodow from p_day)::int - 1 $$;

create function pg_temp.nudges_for(p_user uuid)
  returns int language sql as $$
  select count(*)::int from public.notifications
   where recipient_id = p_user and type = 'reminder' and data->>'kind' = 'daily'
$$;

create function pg_temp.expect(p_user uuid, p_count int, p_case text)
  returns void language plpgsql as $$
begin
  if pg_temp.nudges_for(p_user) <> p_count then
    raise exception '%: expected % nudge(s), got %', p_case, p_count, pg_temp.nudges_for(p_user);
  end if;
end $$;

-- 1. Someone with a habit due and nothing ticked gets one pending nudge at 15:00.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u); n public.notifications;
begin
  perform public.enqueue_daily_nudges(pg_temp.at('15:02'));
  select * into n from public.notifications where recipient_id = u;
  if n.id is null then raise exception 'case 1: no nudge'; end if;
  if n.type <> 'reminder' or n.sender_id is not null or n.status <> 'pending'
     or n.group_id is null
     or coalesce(n.title, '') = '' or coalesce(n.body, '') = ''
     or n.data->>'type' <> 'reminder' or n.data->>'kind' <> 'daily'
     or n.data ? 'goal_id'
     or n.dedupe_key <> 'daily_nudge:' || u || ':' || current_date || ':midday' then
    raise exception 'case 1: unexpected row %', row_to_json(n);
  end if;
end $$;

-- 2. It returns the ids it inserted, and nothing on a run with nothing new.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u); ids uuid[];
begin
  select array_agg(x) into ids from public.enqueue_daily_nudges(pg_temp.at('15:00')) x;
  if ids is null or not exists (select 1 from public.notifications where id = any (ids) and recipient_id = u) then
    raise exception 'case 2: the new nudge''s id was not returned, got %', ids;
  end if;
  select array_agg(x) into ids from public.enqueue_daily_nudges(pg_temp.at('15:00')) x;
  if exists (select 1 from public.notifications where id = any (coalesce(ids, '{}')) and recipient_id = u) then
    raise exception 'case 2: a second run returned the same nudge again';
  end if;
end $$;

-- 3. The window is the 5 minutes from each slot: not before, not after, and
--    the second slot is 19:30. One person per slot, since a run inside the
--    window would reach everyone who is eligible.
do $$
declare mid uuid := pg_temp.mk_user(); eve uuid := pg_temp.mk_user(); n public.notifications;
begin
  perform pg_temp.mk_goal(mid); perform pg_temp.mk_goal(eve);

  perform public.enqueue_daily_nudges(pg_temp.at('14:59:59'));
  perform public.enqueue_daily_nudges(pg_temp.at('15:05'));
  perform pg_temp.expect(mid, 0, 'case 3 (one second before 15:00, and 15:05 is too late)');
  perform public.enqueue_daily_nudges(pg_temp.at('15:04'));
  perform pg_temp.expect(mid, 1, 'case 3 (15:04 is inside the window)');

  perform public.enqueue_daily_nudges(pg_temp.at('19:29'));
  perform public.enqueue_daily_nudges(pg_temp.at('19:35'));
  perform pg_temp.expect(eve, 1, 'case 3 (only the midday one so far)');
  perform public.enqueue_daily_nudges(pg_temp.at('19:30'));
  perform pg_temp.expect(eve, 2, 'case 3 (19:30 on the minute)');
  select * into n from public.notifications
   where recipient_id = eve and data->>'kind' = 'daily' and dedupe_key like '%:evening';
  if n.dedupe_key is distinct from 'daily_nudge:' || eve || ':' || current_date || ':evening' then
    raise exception 'case 3: evening key was %', n.dedupe_key;
  end if;
end $$;

-- 4. Once per slot per day, however often the job runs inside the window.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u);
begin
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform public.enqueue_daily_nudges(pg_temp.at('15:04'));
  perform pg_temp.expect(u, 1, 'case 4');
end $$;

-- 5. Several habits due, still one nudge for the person.
do $$
declare u uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(u, p_title => 'Run');
  perform pg_temp.mk_goal(u, p_title => 'Read');
  perform pg_temp.mk_goal(u, p_title => 'Stretch');
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 1, 'case 5');
end $$;

-- 6. Still nothing ticked at 19:30: both slots are sent, one each.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u);
begin
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform public.enqueue_daily_nudges(pg_temp.at('19:30'));
  perform pg_temp.expect(u, 2, 'case 6');
end $$;

-- 7. Ticked something due at 3pm: the evening nudge stays quiet.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u); other uuid := pg_temp.mk_goal(u, p_title => 'Read');
begin
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  insert into public.logs (goal_id, user_id, date) values (g, u, current_date::text);
  perform public.enqueue_daily_nudges(pg_temp.at('19:30'));
  perform pg_temp.expect(u, 1, 'case 7 (any one tick of a due habit is enough)');
end $$;

-- 8. A tick from yesterday does not count; a tick on a habit that is not due
--    today does not count either (the streak rule, `countsForStreak`).
do $$
declare u uuid := pg_temp.mk_user(); v uuid := pg_temp.mk_user();
        due_u uuid := pg_temp.mk_goal(u);
        due_v uuid := pg_temp.mk_goal(v);
        off_v uuid := pg_temp.mk_goal(v, array[(pg_temp.today_idx() + 1) % 7], 'Swim');
begin
  insert into public.logs (goal_id, user_id, date) values (due_u, u, (current_date - 1)::text);
  insert into public.logs (goal_id, user_id, date) values (off_v, v, current_date::text);
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 1, 'case 8 (ticked yesterday only)');
  perform pg_temp.expect(v, 1, 'case 8 (ticked a habit that is not due today)');
end $$;

-- 9. Nothing due today means silence; an empty schedule means every day.
do $$
declare u uuid := pg_temp.mk_user(); v uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(u, array[(pg_temp.today_idx() + 1) % 7]);
  perform pg_temp.mk_goal(v, '{}');
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 0, 'case 9 (nothing due today)');
  perform pg_temp.expect(v, 1, 'case 9 (empty schedule is every day)');
end $$;

-- 10. No habits at all, and no group, mean silence.
do $$
declare none uuid := pg_temp.mk_user(); no_group uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(no_group);
  delete from public.group_members where user_id = no_group;   -- detaches the habit
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(none, 0, 'case 10 (no habits)');
  perform pg_temp.expect(no_group, 0, 'case 10 (left the group)');
end $$;

-- 11. No phone, no row: otherwise every tokenless account collects two failed
--     rows a day.
do $$
declare u uuid := pg_temp.mk_user(p_token => false);
begin
  perform pg_temp.mk_goal(u);
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 0, 'case 11');
end $$;

-- 12. The Reminders switch turns it off.
do $$
declare u uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(u);
  update public.notification_prefs set reminders_enabled = false where user_id = u;
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 0, 'case 12');
end $$;

-- 13. The person's own timezone decides when 15:00 is.
do $$
declare u uuid := pg_temp.mk_user('Asia/Tokyo');
begin
  perform pg_temp.mk_goal(u);
  perform public.enqueue_daily_nudges(pg_temp.at('15:00', 'UTC'));
  perform pg_temp.expect(u, 0, 'case 13 (15:00 UTC is not 15:00 in Tokyo)');
  perform public.enqueue_daily_nudges(pg_temp.at('15:01', 'Asia/Tokyo'));
  perform pg_temp.expect(u, 1, 'case 13 (15:01 in Tokyo)');
end $$;

-- 14. Quiet hours skip a nudge (skipped, not delayed), including a window that
--     wraps midnight; the minute the window ends, nudges go again.
do $$
declare u uuid := pg_temp.mk_user(); v uuid := pg_temp.mk_user(); w uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(u); perform pg_temp.mk_goal(v); perform pg_temp.mk_goal(w);
  update public.notification_prefs set quiet_start = '14:00', quiet_end = '16:00' where user_id = u;
  update public.notification_prefs set quiet_start = '19:30', quiet_end = '07:00' where user_id = v;
  update public.notification_prefs set quiet_start = '13:00', quiet_end = '15:00' where user_id = w;
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform public.enqueue_daily_nudges(pg_temp.at('19:30'));
  -- u: 15:00 quiet, 19:30 free. v: 15:00 free, 19:30 quiet (wraps). w: 15:00 ends its window.
  perform pg_temp.expect(u, 1, 'case 14 (quiet at 15:00 only)');
  perform pg_temp.expect(v, 1, 'case 14 (quiet at 19:30 only, wrapping midnight)');
  perform pg_temp.expect(w, 2, 'case 14 (15:00 is the end of the window)');
  if exists (select 1 from public.notifications where recipient_id = u and dedupe_key like '%:midday')
     or exists (select 1 from public.notifications where recipient_id = v and dedupe_key like '%:evening') then
    raise exception 'case 14: a quiet slot was written';
  end if;
end $$;

-- 15. A per-habit reminder in the last hour means no second push on top of it;
--     one from before that does not.
do $$
declare u uuid := pg_temp.mk_user(); v uuid := pg_temp.mk_user();
begin
  perform pg_temp.mk_goal(u); perform pg_temp.mk_goal(v);
  insert into public.notifications (recipient_id, type, title, body, dedupe_key, data, created_at)
    values (u, 'reminder', 't', 'b', 'd:recent', '{"type":"reminder"}', pg_temp.at('14:45'));
  insert into public.notifications (recipient_id, type, title, body, dedupe_key, data, created_at)
    values (v, 'reminder', 't', 'b', 'd:old', '{"type":"reminder"}', pg_temp.at('13:50'));
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 0, 'case 15 (reminder 15 minutes ago)');
  perform pg_temp.expect(v, 1, 'case 15 (reminder 70 minutes ago)');
end $$;

-- 16. A buddy's nudge or cheer is not a reminder: it does not suppress.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u);
begin
  insert into public.notifications (recipient_id, type, title, body, dedupe_key, created_at)
    values (u, 'nudge', 't', 'b', 'd:nudge', pg_temp.at('14:55'));
  perform public.enqueue_daily_nudges(pg_temp.at('15:00'));
  perform pg_temp.expect(u, 1, 'case 16');
end $$;

-- 17. The wording is stable for a person, day and slot, and is carried in
--     title and body the dispatcher can push as they are.
do $$
declare u uuid := pg_temp.mk_user(); g uuid := pg_temp.mk_goal(u); r record;
begin
  select * into r from public.dispatchable_notifications(
    array(select public.enqueue_daily_nudges(pg_temp.at('19:30')))) d
   where d.recipient_id = u;
  if r.id is null or coalesce(r.title, '') = '' or coalesce(r.body, '') = ''
     or r.data->>'type' <> 'reminder' or r.data->>'kind' <> 'daily' then
    raise exception 'case 17: got %', row_to_json(r);
  end if;
end $$;

-- 18. Not reachable from the app.
do $$
begin
  if has_function_privilege('authenticated', 'public.enqueue_daily_nudges(timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.enqueue_daily_nudges(timestamptz)', 'execute') then
    raise exception 'case 18: a client role can execute enqueue_daily_nudges';
  end if;
  if not has_function_privilege('service_role', 'public.enqueue_daily_nudges(timestamptz)', 'execute') then
    raise exception 'case 18: service_role cannot execute enqueue_daily_nudges';
  end if;
end $$;

do $$ begin raise notice 'daily nudges: all cases passed'; end $$;

rollback;
