-- Pocky · notifications (pgTAP). Run with: npm run test:db
--
-- Phase 12: what happened that concerns you, recorded by the database: group activity (added to a
-- group, new members, expenses to review, disputes, approvals, settlement plans, payments),
-- budget alerts at 80% and 100%, and reminders to settle (3 days after a plan, then weekly).
-- Never to whoever did it; never a kind you turned off; each budget level, reminder and approval
-- once. Read and marked read by their owner only; broadcast on a private "user:<id>" channel; a
-- push is queued only where it can be sent. Saves run as the service role (as the Edge Functions
-- do); everything else as the authenticated role with a user's claims. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(58);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin of Trip), Ben and Chitra (added by phone, with accounts), Dev (invited by
-- phone before he has an account), Sam (an outsider).
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('fd100000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000901', now(), '{"provider":"phone"}', now(), now()),
  ('fd100000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000902', now(), '{"provider":"phone"}', now(), now()),
  ('fd100000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000903', now(), '{"provider":"phone"}', now(), now()),
  ('fd100000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919500000905', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'fd100000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Ben', onboarding_completed = true where id = 'fd100000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', onboarding_completed = true where id = 'fd100000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'fd100000-0000-4000-8000-00000000000e';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.uid(letter)           a(sha), b(en), c(hitra), d(ev), s(am)
--   pg_temp.as(letter)            the next statements run as them
--   pg_temp.m(letter)             their membership of Trip
--   pg_temp.n(letter, kind)       how many notifications of that kind they have (read as postgres)
--   pg_temp.last(letter, kind)    the newest one's data
--   pg_temp.save(title, total, letters, amounts)   an expense paid by Asha, saved as the server does
create function pg_temp.uid(p_who text) returns uuid
language sql as $$ select ('fd100000-0000-4000-8000-00000000000' || case p_who when 's' then 'e' else p_who end)::uuid $$;
create function pg_temp.as(p_who text) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(p_who), 'role', 'authenticated')::text, true)
$$;
create function pg_temp.m(p_who text) returns uuid
language sql as $$ select current_setting('pocky.m' || p_who)::uuid $$;
create function pg_temp.n(p_who text, p_kind text) returns integer
language sql security definer as $$ select count(*)::integer from public.notifications where user_id = pg_temp.uid(p_who) and kind = p_kind $$;
create function pg_temp.last(p_who text, p_kind text) returns jsonb
language sql security definer as $$
  select data from public.notifications where user_id = pg_temp.uid(p_who) and kind = p_kind order by created_at desc, id desc limit 1
$$;
create function pg_temp.shares(p_members text[], p_amounts bigint[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', pg_temp.m(t.m), 'share_paise', t.s) order by t.n), '[]'::jsonb)
    from unnest(p_members, p_amounts) with ordinality as t(m, s, n)
$$;
create function pg_temp.save(p_title text, p_total bigint, p_members text[], p_amounts bigint[]) returns uuid
language sql as $$
  select public.save_group_expense(pg_temp.uid('a'), current_setting('pocky.g')::uuid, gen_random_uuid(), p_title, null, 'food',
                                   current_date, pg_temp.m('a'), 'UNEQUAL', p_total, pg_temp.shares(p_members, p_amounts), null)
$$;
create function pg_temp.channel_access(p_role text, p_topic text, p_user text) returns text
language sql as $$
  select concat_ws('/', a.read_allowed[1], a.write_allowed[1])
    from realtime.authorize(
      p_role, p_topic,
      case when p_user is null then '{"role":"anon"}' else json_build_object('sub', p_user, 'role', p_role)::text end,
      p_user, '{}', array['broadcast'], array['broadcast']) a;
$$;
-- The group's snapshot as it stands, read as the database itself (these are private).
create function pg_temp.head() returns bigint
language sql security definer as $$ select private.group_ledger_head(current_setting('pocky.g')::uuid) $$;
create function pg_temp.balances() returns jsonb
language sql security definer as $$ select private.group_balances_json(current_setting('pocky.g')::uuid) $$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select')
                   and not has_table_privilege('authenticated', t, 'insert') and not has_table_privilege('authenticated', t, 'update')
                   and not has_table_privilege('authenticated', t, 'delete')
                   and not has_table_privilege('anon', t, 'select'))
     from unnest(array['public.notifications', 'public.notification_preferences', 'public.push_tokens']) t)
  and (select bool_and(c.relrowsecurity) from pg_class c
        where c.oid in ('public.notifications'::regclass, 'public.notification_preferences'::regclass, 'public.push_tokens'::regclass)),
  'People read their notifications, choices and devices (RLS on); nobody writes them directly; signed-out visitors see nothing'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.get_notifications(integer, timestamptz, boolean)', 'public.set_notifications_read(uuid[], boolean)',
                       'public.mark_all_notifications_read()', 'public.get_notification_preferences()',
                       'public.save_notification_preference(text, boolean, boolean)', 'public.register_push_token(text, text)',
                       'public.unregister_push_token(text)', 'public.remove_push_device(uuid)', 'public.remove_all_push_devices()']) f)
  and (select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('authenticated', f, 'execute')
                       and not has_function_privilege('anon', f, 'execute'))
         from unnest(array['public.claim_push_notifications(uuid[], integer)', 'public.finish_push_notifications(jsonb, text[])']) f)
  and not has_function_privilege('authenticated', 'private.notify(uuid, text, uuid, uuid, jsonb, text, text)', 'execute')
  and not has_function_privilege('authenticated', 'private.send_settlement_reminders(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'private.check_budget_alerts(uuid, date)', 'execute'),
  'Signed-in people use their notifications through functions; only the server delivers pushes; nobody writes one'
);
select ok(
  exists (select 1 from cron.job where jobname = 'pocky-settlement-reminders' and schedule = '30 3 * * *' and command like '%send_settlement_reminders%')
  and exists (select 1 from cron.job where jobname = 'pocky-push-sweep' and schedule = '*/5 * * * *'),
  'Reminders go out daily at 09:00 IST, and the push sweep runs every 5 minutes'
);

-- ---------------------------------------------------------------------------------------------
-- Groups: invitations and new members
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('a');
do $$
begin
  perform set_config('pocky.g', public.create_group('Trip', '🏔️', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000902'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000903'))::text, true);
  perform set_config('pocky.md', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000904', 'Dev'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'fd100000-0000-4000-8000-00000000000a')::text, true);
end $$;
reset role;

select is(
  (select jsonb_build_object('kind', kind, 'actor', data ->> 'actor', 'group', data #>> '{group,name}', 'link', link, 'read', read_at is not null,
                             'actor_id', actor_id = pg_temp.uid('a'))
     from public.notifications where user_id = pg_temp.uid('b') and kind = 'group_invitation'),
  jsonb_build_object('kind', 'group_invitation', 'actor', 'Asha', 'group', 'Trip', 'link', '/app/groups/' || current_setting('pocky.g'),
                     'read', false, 'actor_id', true),
  'Ben, added by Asha, is told he''s in Trip, with a link to it'
);
select is(pg_temp.last('b', 'new_member') ->> 'member', 'Chitra', 'Ben is told when Chitra is added');
select is((select count(*)::integer from public.notifications where user_id = pg_temp.uid('a')), 0, 'Asha, who did it all, gets nothing');
select is(pg_temp.n('b', 'new_member'), 1, 'An invitation by phone to someone without an account is no new member yet');

-- Dev signs up with the invited number: his invitation is claimed.
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values ('fd100000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000904', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Dev', onboarding_completed = true where id = 'fd100000-0000-4000-8000-00000000000d';
select is(
  (select jsonb_build_object('kind', kind, 'actor', data ->> 'actor') from public.notifications where user_id = pg_temp.uid('d')),
  jsonb_build_object('kind', 'group_invitation', 'actor', 'Asha'),
  'Dev, joining through the invitation by phone, is told he''s in Trip (from Asha, who invited him)'
);
select ok(
  pg_temp.n('a', 'new_member') = 1 and pg_temp.n('b', 'new_member') = 2 and pg_temp.n('c', 'new_member') = 1
  and pg_temp.last('a', 'new_member') ->> 'member' in ('Dev', '•••• 0904') and pg_temp.last('a', 'new_member') ->> 'actor' is null,
  'Everyone else is told Dev joined'
);

-- ---------------------------------------------------------------------------------------------
-- Expenses: waiting for you, added, disputed, corrected, approved
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select set_config('pocky.dinner', pg_temp.save('Dinner', 90000, array['a', 'b'], array[45000, 45000])::text, true);
reset role;

select is(
  (select jsonb_build_object('title', data #>> '{expense,title}', 'amount', (data #>> '{expense,amount_paise}')::bigint,
                             'share', (data ->> 'share_paise')::bigint, 'actor', data ->> 'actor', 'link', link)
     from public.notifications where user_id = pg_temp.uid('b') and kind = 'expense_awaiting_approval'),
  jsonb_build_object('title', 'Dinner', 'amount', 90000, 'share', 45000, 'actor', 'Asha',
                     'link', '/app/groups/' || current_setting('pocky.g') || '/expenses/' || current_setting('pocky.dinner')),
  'Ben is asked to review Dinner, with his share'
);
select ok(
  pg_temp.n('c', 'expense_added') = 1 and pg_temp.n('d', 'expense_added') = 1
  and pg_temp.n('c', 'expense_awaiting_approval') = 0 and pg_temp.n('b', 'expense_added') = 0
  and pg_temp.n('a', 'expense_awaiting_approval') = 0 and pg_temp.n('a', 'expense_added') = 0,
  'Chitra and Dev, who aren''t in it, are told it was added; Asha (who added it and accepted it) gets nothing'
);

set local role authenticated;
select pg_temp.as('b');
select public.respond_to_expense(current_setting('pocky.dinner')::uuid, 1, 'disputed', 'I only had a soup', null);
reset role;
select is(
  (select jsonb_build_object('actor', data ->> 'actor', 'reason', data ->> 'reason', 'correction', data -> 'correction')
     from public.notifications where user_id = pg_temp.uid('a') and kind = 'expense_disputed'),
  jsonb_build_object('actor', 'Ben', 'reason', 'I only had a soup', 'correction', false),
  'Asha is told Ben disputed Dinner, and why'
);

set local role service_role;
select public.revise_group_expense(pg_temp.uid('a'), current_setting('pocky.dinner')::uuid, 1, gen_random_uuid(), 'Ben had soup', 'Dinner', null, 'food',
                                   current_date, pg_temp.m('a'), 'UNEQUAL', 100000, pg_temp.shares(array['a', 'b'], array[50000, 50000]), null);
reset role;
select is(
  (select jsonb_build_object('n', count(*), 'corrected', bool_or((data ->> 'corrected')::boolean), 'amount', max((data #>> '{expense,amount_paise}')::bigint))
     from public.notifications where user_id = pg_temp.uid('b') and kind = 'expense_awaiting_approval'),
  jsonb_build_object('n', 2, 'corrected', true, 'amount', 100000),
  'The correction asks Ben again, as a correction, with the new amount'
);
select is(pg_temp.n('c', 'expense_added'), 1, 'A correction is no new expense for the others');

set local role authenticated;
select pg_temp.as('b');
select public.respond_to_expense(current_setting('pocky.dinner')::uuid, 2, 'accepted', null, null);
reset role;
select ok(
  pg_temp.n('a', 'expense_approved') = 1 and pg_temp.n('b', 'expense_approved') = 0 and pg_temp.n('c', 'expense_approved') = 0
  and (pg_temp.last('a', 'expense_approved') #>> '{expense,amount_paise}')::bigint = 100000,
  'Once approved, Asha (who added it) is told; Ben, whose answer approved it, and Chitra, who isn''t in it, are not'
);

-- ---------------------------------------------------------------------------------------------
-- Reading them: yours only, read and unread, all at once
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('b');
select is((select count(*)::integer from public.notifications), 5, 'Ben reads his own notifications only (RLS)');
select is(
  (select jsonb_build_object('unread', (x ->> 'unread')::integer, 'shown', jsonb_array_length(x -> 'notifications'), 'more', x -> 'has_more',
                             'newest', x #>> '{notifications,0,kind}')
     from public.get_notifications(2) x),
  jsonb_build_object('unread', 5, 'shown', 2, 'more', true, 'newest', 'expense_awaiting_approval'),
  'get_notifications: newest first, the unread count, and whether there are more'
);
select is(public.set_notifications_read(array(select id from public.notifications where kind = 'group_invitation'), true), 1, 'Marking one read');
select is(public.set_notifications_read(array(select id from public.notifications where kind = 'group_invitation'), true), 0, '… again changes nothing');
select is((public.get_notifications(0) ->> 'unread')::integer, 4, 'The unread count follows');
select is(public.set_notifications_read(array(select id from public.notifications where kind = 'group_invitation'), false), 1, 'Marking it unread again');
select is(jsonb_array_length(public.get_notifications(50, null, true) -> 'notifications'), 5, 'Only unread ones, when asked');
select pg_temp.as('a');
select is(public.set_notifications_read(array(select id from public.notifications), true) + public.set_notifications_read(
            array['00000000-0000-4000-8000-000000000000'::uuid], true), 3, 'Asha marks only her own (an id that isn''t hers is ignored)');
select pg_temp.as('b');
select is(public.mark_all_notifications_read(), 5, 'Mark all as read');
select is((public.get_notifications(0) ->> 'unread')::integer, 0, 'Nothing unread after that');
select throws_ok($$ select public.get_notifications(201) $$, '22023', 'Ask for up to 200 notifications at a time.', 'At most 200 at a time');
select throws_ok($$ select public.set_notifications_read(null, true) $$, '22023', null, 'A list of notifications is needed');
reset role;
set local role anon;
select throws_ok($$ select public.get_notifications(10) $$, '42501', null, 'Signed-out visitors can''t read any');
reset role;

-- ---------------------------------------------------------------------------------------------
-- Preferences
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('c');
select public.save_notification_preference('expense_added', false, false);
select is(
  (select jsonb_build_object('n', jsonb_array_length(x -> 'kinds'),
                             'off', (select jsonb_agg(k ->> 'kind') from jsonb_array_elements(x -> 'kinds') k where not (k ->> 'enabled')::boolean),
                             'push', x -> 'push_available')
     from public.get_notification_preferences() x),
  jsonb_build_object('n', 12, 'off', jsonb_build_array('expense_added'), 'push', false),
  'Every kind is on until turned off; push isn''t available until it''s configured'
);
select throws_ok($$ select public.save_notification_preference('lottery_won', true, true) $$, '22023', null, 'Only kinds Pocky sends');
reset role;
set local role service_role;
select set_config('pocky.cab', pg_temp.save('Cab', 30000, array['a', 'b'], array[15000, 15000])::text, true);
reset role;
select ok(pg_temp.n('c', 'expense_added') = 1 and pg_temp.n('d', 'expense_added') = 2,
  'Chitra, who turned "other expenses" off, isn''t told about the cab; Dev is');

-- ---------------------------------------------------------------------------------------------
-- Settlement plans and reminders
-- ---------------------------------------------------------------------------------------------
-- Asha confirms the cab for Ben, so Ben owes ₹500 for dinner and ₹150 for the cab.
set local role authenticated;
select pg_temp.as('b');
select public.respond_to_expense(current_setting('pocky.cab')::uuid, 1, 'accepted', null, null);
reset role;
set local role service_role;
select set_config('pocky.round', public.save_settlement_round(
  pg_temp.uid('a'), current_setting('pocky.g')::uuid, gen_random_uuid(),
  pg_temp.head(), pg_temp.balances(),
  jsonb_build_array(jsonb_build_object('from_member_id', pg_temp.m('b'), 'to_member_id', pg_temp.m('a'), 'amount_paise', 65000)), false)::text, true);
reset role;
select is(
  (select jsonb_build_object('pay', (data ->> 'pay_paise')::bigint, 'receive', (data ->> 'receive_paise')::bigint, 'actor', data ->> 'actor',
                             'number', (data #>> '{round,number}')::integer, 'link', link)
     from public.notifications where user_id = pg_temp.uid('b') and kind = 'settlement_plan_created'),
  jsonb_build_object('pay', 65000, 'receive', 0, 'actor', 'Asha', 'number', 1, 'link', '/app/groups/' || current_setting('pocky.g') || '/settle'),
  'Ben is told the plan is made, and what he pays'
);
select ok(pg_temp.n('a', 'settlement_plan_created') = 0 and pg_temp.n('c', 'settlement_plan_created') = 0,
  'Not Asha, who finalized it, nor Chitra, who has nothing to pay or receive in it');

select is(private.send_settlement_reminders(now() + interval '2 days'), 0, 'No reminder in the first 3 days');
select is(private.send_settlement_reminders(now() + interval '3 days 1 hour'), 1, 'Day 3: whoever still owes is reminded');
select is(
  (select jsonb_build_object('to', data ->> 'to', 'amount', (data ->> 'amount_paise')::bigint, 'days', (data ->> 'days')::integer)
     from public.notifications where user_id = pg_temp.uid('b') and kind = 'settlement_reminder'),
  jsonb_build_object('to', 'Asha', 'amount', 65000, 'days', 3),
  'Ben is reminded he owes Asha ₹650'
);
select is(private.send_settlement_reminders(now() + interval '5 days'), 0, '… once that week');
select is(private.send_settlement_reminders(now() + interval '10 days 2 hours'), 1, 'and again a week later');

-- Ben pays ₹400 (waiting for Asha): the next reminder is for what's left.
set local role authenticated;
select pg_temp.as('b');
select set_config('pocky.pay1', public.record_round_payment(
  (select id from public.settlement_round_transfers where round_id = current_setting('pocky.round')::uuid), gen_random_uuid(), 40000, 'upi', current_date)::text, true);
reset role;
select is(
  (select jsonb_build_object('kind', kind, 'amount', (data ->> 'amount_paise')::bigint, 'actor', data ->> 'actor', 'link', link)
     from public.notifications where user_id = pg_temp.uid('a') and kind = 'payment_confirmation_requested'),
  jsonb_build_object('kind', 'payment_confirmation_requested', 'amount', 40000, 'actor', 'Ben', 'link', '/app/settlements'),
  'Asha is asked to confirm the ₹400 Ben says he paid'
);
select is(private.send_settlement_reminders(now() + interval '17 days 2 hours'), 1, 'Week 3: still owing the rest');
select is((pg_temp.last('b', 'settlement_reminder') ->> 'amount_paise')::bigint, 25000::bigint, '… ₹250, what''s left');

set local role authenticated;
select pg_temp.as('a');
select public.confirm_settlement(current_setting('pocky.pay1')::uuid);
-- Asha records receiving the rest herself: confirmed at once.
select public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(), pg_temp.m('b'), pg_temp.m('a'), 25000, current_date);
reset role;
select is(
  (select jsonb_agg(data ->> 'mode' order by created_at) from public.notifications where user_id = pg_temp.uid('b') and kind = 'payment_marked_paid'),
  jsonb_build_array('confirmed', 'recorded'),
  'Ben is told Asha confirmed his payment, and recorded the rest as received'
);
select is(private.send_settlement_reminders(now() + interval '24 days 2 hours'), 0, 'Paid in full: no more reminders');

-- ---------------------------------------------------------------------------------------------
-- Budgets
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('s');
select public.save_budget(null, 'food', 'month', 100000, null, null, null);
select public.save_personal_expense(null, gen_random_uuid(), null, 'Groceries', null, 'food', null, 'upi', 70000, current_date);
reset role;
select is(pg_temp.n('s', 'budget_approaching') + pg_temp.n('s', 'budget_exceeded'), 0, 'At 70% of a budget: nothing yet');
set local role authenticated;
select pg_temp.as('s');
select public.save_personal_expense(null, gen_random_uuid(), null, 'Lunch', null, 'food', null, 'upi', 15000, current_date);
reset role;
select is(
  (select jsonb_build_object('n', count(*), 'spent', max((data #>> '{budget,spent_paise}')::bigint), 'amount', max((data #>> '{budget,amount_paise}')::bigint),
                             'link', max(link))
     from public.notifications where user_id = pg_temp.uid('s') and kind = 'budget_approaching'),
  jsonb_build_object('n', 1, 'spent', 85000, 'amount', 100000, 'link', '/app/budgets'),
  'At 85%: an alert that the budget is close, as soon as the expense that took it there is saved'
);
set local role authenticated;
select pg_temp.as('s');
select public.save_personal_expense(null, gen_random_uuid(), null, 'Snacks', null, 'food', null, 'upi', 5000, current_date);
reset role;
select is(pg_temp.n('s', 'budget_approaching'), 1, '… and not again at 90%');
set local role authenticated;
select pg_temp.as('s');
select public.save_personal_expense(null, gen_random_uuid(), null, 'Dinner out', null, 'food', null, 'debit_card', 15000, current_date);
select public.save_personal_expense(null, gen_random_uuid(), null, 'Taxi', null, 'travel', null, 'debit_card', 90000, current_date);
reset role;
select is(
  (select jsonb_build_object('n', count(*), 'spent', max((data #>> '{budget,spent_paise}')::bigint)) from public.notifications
    where user_id = pg_temp.uid('s') and kind = 'budget_exceeded'),
  jsonb_build_object('n', 1, 'spent', 105000),
  'Over it: one alert that it''s reached; spending in other categories doesn''t count'
);

-- ---------------------------------------------------------------------------------------------
-- Live: a private channel each
-- ---------------------------------------------------------------------------------------------
select ok(
  exists (select 1 from realtime.messages where topic = 'user:' || pg_temp.uid('b') and event = 'notification' and private)
  and (select bool_and(payload - 'id' - 'kind' = '{}'::jsonb) from realtime.messages where topic like 'user:%' and event = 'notification'),
  'Each notification is signalled on its owner''s private channel, with only its id and kind'
);
select is(pg_temp.channel_access('authenticated', 'user:' || pg_temp.uid('b'), pg_temp.uid('b')::text), 't/f', 'You can listen to your own channel, never send on it');
select is(pg_temp.channel_access('authenticated', 'user:' || pg_temp.uid('b'), pg_temp.uid('a')::text)
          || pg_temp.channel_access('anon', 'user:' || pg_temp.uid('b'), null),
  'f/ff/f', 'Nobody else can listen to it');

-- ---------------------------------------------------------------------------------------------
-- Push
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('b');
select public.register_push_token('fcm-token-ben-phone-aaaaaaaaaaaaaaaaaaaa', 'Chrome on Android');
select throws_ok($$ select public.register_push_token('short', null) $$, '22023', null, 'A push token must look like one');
reset role;
-- Push isn't configured (no Vault secrets): nothing waits for delivery.
set local role service_role;
select pg_temp.save('Snacks', 2000, array['a', 'b'], array[1000, 1000]);
reset role;
select is((select push_status from public.notifications where user_id = pg_temp.uid('b') order by created_at desc, id desc limit 1), null,
  'Without push configured, nothing is queued for delivery');

-- Configured (rolled back with the test): a new one is queued, and the function is called after commit.
select vault.create_secret('http://127.0.0.1:54321/functions/v1', 'pocky_functions_url');
select vault.create_secret('test-service-role-key', 'pocky_service_role_key');
select set_config('pocky.queued', (select count(*) from net.http_request_queue)::text, true);
set local role service_role;
select pg_temp.save('Tea', 2000, array['a', 'b'], array[1000, 1000]);
reset role;
select is((select push_status from public.notifications where user_id = pg_temp.uid('b') order by created_at desc, id desc limit 1), 'pending',
  'With push configured and a device, the notification waits for delivery');
select ok((select count(*) from net.http_request_queue) > current_setting('pocky.queued')::bigint
          and exists (select 1 from net.http_request_queue where url = 'http://127.0.0.1:54321/functions/v1/send-push' and method = 'POST'),
  'and send-push is asked to deliver it');

set local role authenticated;
select pg_temp.as('b');
select public.save_notification_preference('expense_awaiting_approval', true, false);
reset role;
set local role service_role;
select pg_temp.save('Coffee', 2000, array['a', 'b'], array[1000, 1000]);
reset role;
select is((select push_status from public.notifications where user_id = pg_temp.uid('b') order by created_at desc, id desc limit 1), null,
  'A kind with push turned off is in the app only');

set local role service_role;
select is(
  (select jsonb_build_object('n', jsonb_array_length(x), 'tokens', x #> '{0,tokens}', 'kind', x #>> '{0,kind}') from public.claim_push_notifications(null, 10) x),
  jsonb_build_object('n', 1, 'tokens', jsonb_build_array('fcm-token-ben-phone-aaaaaaaaaaaaaaaaaaaa'), 'kind', 'expense_awaiting_approval'),
  'send-push claims what''s pending, with the devices to send it to'
);
select public.finish_push_notifications(
  (select jsonb_agg(jsonb_build_object('id', id, 'status', 'sent')) from public.notifications where push_status = 'sending'),
  array['fcm-token-ben-phone-aaaaaaaaaaaaaaaaaaaa']);
reset role;
select ok(
  (select push_status = 'sent' and pushed_at is not null and push_attempts = 1 from public.notifications where user_id = pg_temp.uid('b') and push_status is not null)
  and not exists (select 1 from public.push_tokens where user_id = pg_temp.uid('b')),
  'Delivered: marked sent, and a device FCM says is gone is forgotten'
);

-- A token moves to whoever registers it last (one device, one person signed in).
set local role authenticated;
select pg_temp.as('b');
select public.register_push_token('fcm-token-shared-tablet-bbbbbbbbbbbbbbbbbb', 'Tablet');
select pg_temp.as('c');
select public.register_push_token('fcm-token-shared-tablet-bbbbbbbbbbbbbbbbbb', null);
select pg_temp.as('b');
select public.unregister_push_token('fcm-token-shared-tablet-bbbbbbbbbbbbbbbbbb');
reset role;
select is(
  (select jsonb_build_object('user', user_id = pg_temp.uid('c'), 'label', label) from public.push_tokens where token = 'fcm-token-shared-tablet-bbbbbbbbbbbbbbbbbb'),
  jsonb_build_object('user', true, 'label', 'Tablet'),
  'A shared device belongs to whoever registered it last; someone else can''t remove it'
);

select * from finish();
rollback;
