-- Daily nudges: a general "you haven't ticked anything today" push, twice a day.
--
-- Same pipeline as habit reminders: every 5 minutes the dispatch-notifications
-- Edge Function asks enqueue_daily_nudges() to write this run's nudges into the
-- notifications outbox, then pushes what dispatchable_notifications() returns.
-- Everything that decides lives here, tested in `supabase/tests/daily_nudges.sql`.
--
-- They are stored as type 'reminder' (so no CHECK change, and a tap already
-- opens your own tab), told apart from a habit's reminder by `data.kind =
-- 'daily'`, which also has no `goal_id`. The Reminders switch controls both.
--
-- The two times are fixed in this file (15:00 and 19:30, the person's own
-- timezone). Changing them later is a new migration; making them per-person
-- would be a column on notification_prefs.


-- ---------------------------------------------------------------------------
-- enqueue_daily_nudges — this run's nudges, as pending outbox rows.
--
-- A slot is due when it passed less than 5 minutes ago in the person's
-- timezone — the cron interval, so each slot falls in exactly one run and a
-- missed run is skipped rather than sent late. Then, all of:
--   - the Reminders switch is on;
--   - it is not quiet hours for them right now (skipped, not delayed);
--   - they are in a group and have a phone registered (no token, no row —
--     otherwise every tokenless account collects two failed rows a day);
--   - at least one of their habits is due today, and none of the habits due
--     today is ticked (a tick on a habit that isn't due doesn't count, as in
--     the group streak's countsForStreak);
--   - no habit reminder reached them in the last hour (a second push on top
--     of the one that was just about this is noise).
-- The 19:30 nudge is the same test, so it only goes if 15:00 went unanswered.
-- One row per person per slot per day: `daily_nudge:<user>:<day>:<slot>`.
-- The wording is picked from a few lines per slot by a hash of person and day,
-- so a retry says the same thing. Returns the ids it inserted.
-- ---------------------------------------------------------------------------

create or replace function public.enqueue_daily_nudges(p_now timestamptz default now())
  returns setof uuid
  language sql
  set search_path = ''
as $function$
  with slots(slot, slot_time, titles, bodies) as (
    values
      ('midday', time '15:00',
        array['Nothing ticked yet today',
              'Halfway through the day',
              'Quick check-in'],
        array['Pick one habit and get it done.',
              'Your habits are still waiting for you.',
              'You haven''t ticked any habit today yet.']),
      ('evening', time '19:30',
        array['Hey, you haven''t ticked any habit today yet',
              'Today is still open',
              'Last call for today'],
        array['There''s still time to get one done tonight.',
              'Tick one habit before the day ends.',
              'Even one habit counts.'])
  ), person as (
    select p.user_id, p.quiet_start, p.quiet_end,
           (p_now at time zone p.timezone) as local_now
      from public.notification_prefs p
     where p.reminders_enabled
  ), due as (
    select pe.user_id, pe.local_now::date as day, gm.group_id,
           s.slot, s.titles, s.bodies
      from person pe
      join slots s
        on pe.local_now::time - s.slot_time >= interval '0'
       and pe.local_now::time - s.slot_time <  interval '5 minutes'
      join public.group_members gm on gm.user_id = pe.user_id
     where not public.is_quiet_time(pe.local_now::time, pe.quiet_start, pe.quiet_end)
       and exists (select 1 from public.device_push_tokens t where t.user_id = pe.user_id)
       and not exists (
             select 1 from public.notifications n
              where n.recipient_id = pe.user_id
                and n.type = 'reminder'
                and n.data->>'kind' is distinct from 'daily'
                and n.created_at > p_now - interval '1 hour')
  ), due_today as (
    -- The person's habits that are scheduled today, and whether one is ticked.
    select d.*,
           count(g.id) as due_habits,
           count(l.id) as ticked_habits
      from due d
      join public.goals g
        on g.user_id = d.user_id
       and g.group_id = d.group_id
       and (extract(isodow from d.day)::int - 1) = any (
             coalesce(nullif(g.repeat_days, '{}'), array[0, 1, 2, 3, 4, 5, 6]))
      left join public.logs l on l.goal_id = g.id and l.date = d.day::text
     group by d.user_id, d.day, d.group_id, d.slot, d.titles, d.bodies
  )
  insert into public.notifications (recipient_id, group_id, type, title, body, data, dedupe_key)
  select t.user_id,
         t.group_id,
         'reminder',
         t.titles[1 + pick.i],
         t.bodies[1 + pick.i],
         jsonb_build_object('type', 'reminder', 'kind', 'daily', 'slot', t.slot,
                            'group_id', t.group_id),
         'daily_nudge:' || t.user_id || ':' || t.day || ':' || t.slot
    from due_today t
   cross join lateral (
           select ((hashtext(t.user_id::text || t.day::text)::bigint & 2147483647)
                   % array_length(t.titles, 1))::int as i) pick
   where t.due_habits > 0
     and t.ticked_habits = 0
  on conflict (dedupe_key) do nothing
  returning id
$function$;

revoke execute on function public.enqueue_daily_nudges(timestamptz) from public, anon, authenticated;
grant  execute on function public.enqueue_daily_nudges(timestamptz) to service_role;
