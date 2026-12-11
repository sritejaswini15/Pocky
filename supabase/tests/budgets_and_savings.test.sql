-- Pocky · budgets, savings and safe to spend (pgTAP). Run with: npm run test:db
--
-- Phase 9B: your starting figures (a balance you give Pocky, an income, a savings plan, an
-- alert), budgets (everything or a category; each month, each week or dates you choose), bills
-- counted until they're paid, savings set aside, and the overview that works out from Pocky's
-- books what you've spent, what's available and what's safe to spend, counting a group expense
-- once (your share is spending; what you paid leaves your balance once). Saves run as the user;
-- group expenses and refunds as the service role (as the Edge Function does); checks of the
-- workings as postgres. The overview is worked out as of 11 Dec 2026. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(83);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari and Rahul share two groups; Sam is in neither.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f9b00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000501', now(), '{"provider":"phone"}', now(), now()),
  ('f9b00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000502', now(), '{"provider":"phone"}', now(), now()),
  ('f9b00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000504', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', onboarding_completed = true where id = 'f9b00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f9b00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f9b00000-0000-4000-8000-00000000000d';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.approve(expense)                 everyone in it accepts it (Phase 8), so it's posted
--   pg_temp.shares(members, amounts)         [{member_id, share_paise}, …]
--   pg_temp.parts(members, amounts)          [{member_id, amount_paise}, …]
--   pg_temp.gx(group, title, category, date, paid_by, total, members, shares)
--                                            a group expense added by Hari, approved: its id
--   pg_temp.o()                              get_money_overview as of 11 Dec 2026, as whoever is signed in
create function pg_temp.approve(p_expense uuid) returns uuid
language plpgsql security definer as $approve$
declare
  v_e public.expenses;
  v_v public.expense_versions;
  v_m public.group_members;
begin
  select * into v_e from public.expenses where id = p_expense;
  select * into v_v from public.expense_versions where expense_id = p_expense and version_number = v_e.latest_version;
  for v_m in
    select m.* from public.group_members m
     where m.id = any (private.version_approvers(v_v.expense_snapshot))
       and not exists (select 1 from private.version_responses(p_expense, v_v.version_number) r
                        where r.member_id = m.id and r.decision = 'accepted')
  loop
    insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, via, responded_by)
    values (p_expense, v_e.group_id, v_v.version_number, v_m.id, 'accepted',
            case when v_m.user_id is null then 'on_behalf' else 'member' end, coalesce(v_m.user_id, v_e.created_by));
  end loop;
  perform private.review_expense(p_expense, v_e.created_by);
  return p_expense;
end
$approve$;
create function pg_temp.shares(p_members text[], p_amounts bigint[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', t.m, 'share_paise', t.s) order by t.n), '[]'::jsonb)
    from unnest(p_members, p_amounts) with ordinality as t(m, s, n)
$$;
create function pg_temp.parts(p_members text[], p_amounts bigint[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', t.m, 'amount_paise', t.s) order by t.n), '[]'::jsonb)
    from unnest(p_members, p_amounts) with ordinality as t(m, s, n)
$$;
create function pg_temp.gx(p_group text, p_title text, p_category text, p_date date, p_paid_by text, p_total bigint,
                           p_members text[], p_shares bigint[]) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense('f9b00000-0000-4000-8000-00000000000a'::uuid, p_group::uuid, gen_random_uuid(),
    p_title, null, p_category, p_date, p_paid_by::uuid, 'SPLIT', p_total, pg_temp.shares(p_members, p_shares), null))
$$;
create function pg_temp.o() returns jsonb
language sql as $$ select public.get_money_overview('2026-12-11') $$;

-- ---------------------------------------------------------------------------------------------
-- Who can do what
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(c.relrowsecurity) from pg_class c
    where c.oid in ('public.money_settings'::regclass, 'public.balance_checkins'::regclass, 'public.budgets'::regclass,
                    'public.recurring_bills'::regclass, 'public.recurring_bill_payments'::regclass, 'public.savings_moves'::regclass)),
  'Row level security is on for every new table'
);
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select')
                   and not has_table_privilege('authenticated', t, 'insert')
                   and not has_table_privilege('authenticated', t, 'update')
                   and not has_table_privilege('authenticated', t, 'delete')
                   and not has_table_privilege('anon', t, 'select'))
     from unnest(array['public.money_settings', 'public.balance_checkins', 'public.budgets', 'public.recurring_bills',
                       'public.recurring_bill_payments', 'public.savings_moves']) t),
  'People can read (their own) rows; every change goes through the functions; signed-out visitors get nothing'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.save_money_settings(integer, bigint, bigint, text, bigint, integer, bigint, integer)',
                       'public.record_balance(uuid, bigint, date)',
                       'public.save_budget(uuid, text, text, bigint, date, date, text)', 'public.delete_budget(uuid)',
                       'public.save_recurring_bill(uuid, uuid, text, bigint, text, text, date)', 'public.delete_recurring_bill(uuid)',
                       'public.pay_recurring_bill(uuid, uuid, date, date, bigint, boolean, text)',
                       'public.save_savings_move(uuid, text, bigint, date, text)', 'public.delete_savings_move(uuid)',
                       'public.get_money_overview(date)']) f),
  'Signed-in people can call the new functions; signed-out visitors can''t'
);
select ok(
  (select bool_and(not has_function_privilege('authenticated', f, 'execute'))
     from unnest(array['private.budget_month(date, integer)', 'private.bill_due_dates(text, date, date, date)',
                       'private.bill_next_due(text, date, date)', 'private.money_lines(uuid)', 'private.savings_reserved(uuid)',
                       'private.money_category_check()']) f),
  'The workings can''t be called directly'
);

-- ---------------------------------------------------------------------------------------------
-- The workings: months that start on your day, and when bills are due
-- ---------------------------------------------------------------------------------------------
select results_eq(
  $$select m.starts_on, m.ends_on
      from (values (1, '2026-12-10'::date, 25), (2, '2026-12-25', 25), (3, '2026-02-14', 1), (4, '2026-01-03', 28)) v(n, d, s)
      cross join lateral private.budget_month(v.d, v.s) m order by v.n$$,
  $$values ('2026-11-25'::date, '2026-12-24'::date), ('2026-12-25', '2027-01-24'), ('2026-02-01', '2026-02-28'), ('2025-12-28', '2026-01-27')$$,
  'A budget month starts on your chosen day: with the 25th, 10 Dec is in 25 Nov – 24 Dec, and 25 Dec starts the next'
);
select is(
  array(select private.bill_due_dates('monthly', '2026-01-31', null, '2026-05-31')),
  array['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']::date[],
  'A monthly bill from 31 Jan is due on the last day of shorter months, and on the 31st again after them'
);
select results_eq(
  $$select v.f, array(select private.bill_due_dates(v.f, v.first, v.after, v.until))
      from (values (1, 'weekly', '2026-12-01'::date, '2026-12-08'::date, '2026-12-31'::date),
                   (2, 'quarterly', '2025-11-30', null, '2026-12-31'),
                   (3, 'yearly', '2028-02-29', null, '2031-03-01'),
                   (4, 'once', '2026-12-15', null, '2026-12-31'),
                   (5, 'once', '2026-12-15', '2026-12-15', '2026-12-31'),
                   (6, 'monthly', '2027-01-15', null, '2026-12-31')) v(n, f, first, after, until)
     order by v.n$$,
  $$values ('weekly', array['2026-12-15', '2026-12-22', '2026-12-29']::date[]),
           ('quarterly', array['2025-11-30', '2026-02-28', '2026-05-30', '2026-08-30', '2026-11-30']::date[]),
           ('yearly', array['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28']::date[]),
           ('once', array['2026-12-15']::date[]),
           ('once', '{}'::date[]),
           ('monthly', '{}'::date[])$$,
  'Weekly, quarterly and yearly bills step on from their first due date; one due once has just that date; none before it starts'
);
select results_eq(
  $$values (private.bill_next_due('monthly', '2026-01-31', null)), (private.bill_next_due('monthly', '2026-01-31', '2026-02-28')),
           (private.bill_next_due('once', '2026-12-15', '2026-12-15')), (private.bill_next_due('yearly', '2028-02-29', '2028-02-29'))$$,
  $$values ('2026-01-31'::date), ('2026-03-31'), (null), ('2029-02-28')$$,
  'A bill''s next due date is the first one after what''s paid; a bill due once has none once it''s paid'
);

-- ---------------------------------------------------------------------------------------------
-- Someone new
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select throws_ok('select public.get_money_overview()', '42501', 'Sign in to see your budgets.', 'Signed out, there''s nothing to see');
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select set_config('pocky.plants', public.save_personal_category(null, 'Plants', '🪴'), true);
select results_eq(
  $$select o -> 'month', o -> 'week', o -> 'settings', o -> 'balance', o -> 'safe_to_spend', o -> 'budgets', o -> 'savings', o -> 'groups', o -> 'bills_due'
      from (select pg_temp.o() o) x$$,
  $$values ('{"starts_on": "2026-12-01", "ends_on": "2026-12-31", "spent_paise": 0, "personal_paise": 0, "group_paise": 0}'::jsonb,
            '{"starts_on": "2026-12-07", "ends_on": "2026-12-13"}'::jsonb, 'null'::jsonb, 'null'::jsonb, 'null'::jsonb, '[]'::jsonb,
            '{"reserved_paise": 0, "this_month_paise": 0, "planned_paise": null, "target_paise": 0, "moves": []}'::jsonb,
            '{"owe_paise": 0, "owed_paise": 0}'::jsonb, '{"total_paise": 0, "items": []}'::jsonb)$$,
  'Sam, new: no settings and no balance, so no safe to spend (Pocky never guesses a balance); nothing spent, set aside or due; weeks start on Monday'
);
select throws_ok($$select public.get_money_overview('1999-12-31')$$, '22023', 'That isn''t a date Pocky can work with.', 'The overview is for a sensible day');

-- ---------------------------------------------------------------------------------------------
-- Your settings
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.save_money_settings(null, null, 1000000, 'percent', null, 20, null, 1)$$,
  '22023', 'Add your monthly income to set aside a percentage of it.', 'A percentage needs an income to be a percentage of');
select throws_ok($$select public.save_money_settings(null, 5000000, 1000000, 'percent', null, 101, null, 1)$$,
  '22023', 'Enter a percentage from 1 to 100.', '… and is from 1 to 100');
select throws_ok($$select public.save_money_settings(null, 5000000, 1000000, 'amount', null, null, null, 1)$$,
  '22023', 'Enter the amount you set aside each month.', 'A fixed amount needs the amount');
select throws_ok($$select public.save_money_settings(null, 5000000, -1, 'none', null, null, null, 1)$$,
  '22023', 'Enter a savings target: ₹0 or more.', 'A savings target isn''t negative');
select throws_ok($$select public.save_money_settings(null, 5000000, 0, 'none', null, null, 0, 1)$$,
  '22023', 'Enter the amount to warn you at, or leave it out.', 'An alert is for more than ₹0');
select throws_ok($$select public.save_money_settings(null, 5000000, 0, 'none', null, null, null, 29)$$,
  '22023', 'Pick the day your month starts: 1 to 28.', 'A month starts on a day every month has');
select throws_ok($$select public.save_money_settings(1, 5000000, 0, 'none', null, null, null, 1)$$,
  'PKY31', null, 'The first save is from no version');
select is(public.save_money_settings(null, 5000000, 1000000, 'amount', 800000, 20, 500000, 1), 1, 'Hari saves his settings: version 1');
select results_eq(
  $$select monthly_income_paise, savings_target_paise, reserve_kind, reserve_amount_paise, reserve_percent, alert_below_paise, month_start_day, version
      from public.money_settings$$,
  $$values (5000000::bigint, 1000000::bigint, 'amount', 800000::bigint, null::smallint, 500000::bigint, 1::smallint, 1)$$,
  'They''re saved as given, the percentage dropped for a fixed amount (and he reads only his own)'
);
select throws_ok($$select public.save_money_settings(null, 5000000, 1000000, 'percent', null, 20, 500000, 1)$$,
  'PKY31', null, 'Saving from no version once there is one is refused');
select is(public.save_money_settings(1, 5000000, 1000000, 'percent', null, 20, 500000, 1), 2, 'He switches to 20% of his income: version 2');
select throws_ok($$select public.save_money_settings(1, 5000000, 1000000, 'none', null, null, null, 1)$$,
  'PKY31', 'Your settings were changed since you opened them. Look at them again, then make your change.',
  'A change made from an old version is refused');

-- ---------------------------------------------------------------------------------------------
-- Your balance
-- ---------------------------------------------------------------------------------------------
select throws_ok(format($$select public.record_balance(gen_random_uuid(), 100, %L)$$, current_date + 2),
  '22023', 'Pick the day of the balance (not in the future).', 'A balance is for today or before');
select throws_ok($$select public.record_balance(gen_random_uuid(), 10000000001, '2026-12-01')$$,
  '22023', 'Enter your balance (up to ₹10,00,00,000).', '… and up to ₹10,00,00,000');
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.c1', public.record_balance(current_setting('pocky.req')::uuid, 3000000, '2026-12-01') ->> 'id', true);
select is(public.record_balance(current_setting('pocky.req')::uuid, 999, '2026-12-02') ->> 'id', current_setting('pocky.c1'),
  'Hari tells Pocky he had ₹30,000 on 1 Dec; sending it again changes nothing');

-- ---------------------------------------------------------------------------------------------
-- Hari's money in Pocky's books: his own expenses, and two groups with Rahul
-- ---------------------------------------------------------------------------------------------
do $$
begin
  perform public.save_personal_expense(null, gen_random_uuid(), null, 'Lunch', null, 'food', null, 'upi', 35000, '2026-12-05');
  perform public.save_personal_expense(null, gen_random_uuid(), null, 'Coffee', null, 'food', null, 'cash', 10000, '2026-12-01');
  perform public.save_personal_expense(null, gen_random_uuid(), null, 'Books', null, 'education', null, 'upi', 100000, '2026-11-20');
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f9b00000-0000-4000-8000-00000000000a')::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000502'))::text, true);
  perform set_config('pocky.f', public.create_group('Flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.fa', (select member_id from public.get_group_members(current_setting('pocky.f')::uuid)
                                   where user_id = 'f9b00000-0000-4000-8000-00000000000a')::text, true);
  perform set_config('pocky.fb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.f')::uuid, '+919500000502'))::text, true);
end $$;

-- Goa: Hari pays ₹6,000 for the hotel (a stay), half each; Rahul pays ₹2,000 for dinner, half
-- each; Rahul pays Hari back ₹1,000; ₹1,000 of the hotel is refunded to Hari, half each. The
-- flat: Rahul pays ₹1,600 of electricity, half each. The kayaks wait for Rahul's approval.
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.hotel', pg_temp.gx(current_setting('pocky.g'), 'Hotel', 'stay', '2026-12-03', current_setting('pocky.ma'), 600000,
  array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[300000, 300000])::text, true);
select pg_temp.gx(current_setting('pocky.g'), 'Dinner', 'food', '2026-12-04', current_setting('pocky.mb'), 200000,
  array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[100000, 100000]);
select pg_temp.gx(current_setting('pocky.f'), 'Electricity', 'bills', '2026-12-08', current_setting('pocky.fb'), 160000,
  array[current_setting('pocky.fa'), current_setting('pocky.fb')], array[80000, 80000]);
select public.save_group_expense('f9b00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
  'Kayaks', null, 'fun', '2026-12-09', current_setting('pocky.ma')::uuid, 'SPLIT', 40000,
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[20000, 20000]), null);
select public.save_expense_refund('f9b00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, current_setting('pocky.hotel')::uuid,
  gen_random_uuid(), current_setting('pocky.ma')::uuid, 100000, '2026-12-07', null,
  pg_temp.parts(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[50000, 50000]));
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.s1', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 100000, '2026-12-06')::text, true);
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.confirm_settlement(current_setting('pocky.s1')::uuid);

select results_eq(
  $$select o #> '{balance,since}', (o #>> '{balance,available_paise}')::bigint from (select pg_temp.o() o) x$$,
  $$values ('{"personal_paise": -35000, "group_paid_paise": -600000, "payments_sent_paise": 0, "payments_received_paise": 100000,
              "refunds_received_paise": 100000, "savings_moved_out_paise": 0}'::jsonb, 2565000::bigint)$$,
  'Available: the ₹30,000 Hari had on 1 Dec, less the lunch and the ₹6,000 hotel he paid, plus the ₹1,000 Rahul paid him and the ₹1,000 refund: ₹25,650 (the coffee that day, recorded before he gave his balance, is already in it, as are November''s books; the kayaks aren''t approved)'
);
select results_eq(
  $$select o -> 'month' from (select pg_temp.o() o) x$$,
  $$values ('{"starts_on": "2026-12-01", "ends_on": "2026-12-31", "spent_paise": 475000, "personal_paise": 45000, "group_paise": 430000}'::jsonb)$$,
  'Spent in December: his own ₹450, and his shares in his groups (₹3,000 of the hotel less ₹500 of its refund, ₹1,000 of dinner, ₹800 of electricity); the hotel counts once, as his share, not the ₹6,000 he paid'
);
select results_eq(
  $$select o -> 'groups' from (select pg_temp.o() o) x$$,
  $$values ('{"owe_paise": 80000, "owed_paise": 50000}'::jsonb)$$,
  'Hari owes ₹800 in the flat and is owed ₹500 for Goa: each group on its own'
);

-- ---------------------------------------------------------------------------------------------
-- Budgets
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select public.save_budget(null, null, 'month', 0)$$,
  '22023', 'Enter the budget: more than ₹0, up to ₹10,00,00,000.', 'A budget is more than ₹0');
select throws_ok($$select public.save_budget(null, null, 'custom', 100, '2026-12-10', '2026-12-09')$$,
  '22023', 'Pick the first and last day of the budget.', 'Dates of your own run forwards…');
select throws_ok($$select public.save_budget(null, null, 'custom', 100, '2026-01-01', '2027-01-02')$$,
  '22023', 'A budget can cover up to a year.', '… for up to a year');
select throws_ok(format($$select public.save_budget(null, %L, 'month', 100)$$, current_setting('pocky.plants')),
  '22023', 'Pick one of your categories.', 'A budget''s category is one of yours (not Sam''s)');
select set_config('pocky.b_all', public.save_budget(null, null, 'month', 500000, '2026-01-01', '2026-01-31', 'Ignored')::text, true);
select set_config('pocky.b_food', public.save_budget(null, 'food', 'month', 100000)::text, true);
select set_config('pocky.b_travel', public.save_budget(null, 'travel', 'month', 400000)::text, true);
select set_config('pocky.b_bills', public.save_budget(null, 'bills', 'week', 100000)::text, true);
select set_config('pocky.b_goa', public.save_budget(null, 'travel', 'custom', 300000, '2026-12-01', '2026-12-05', '  Goa  ')::text, true);
select set_config('pocky.b_pondy', public.save_budget(null, null, 'custom', 200000, '2026-12-20', '2026-12-27', 'Pondy')::text, true);
select results_eq(
  $$select period, category, amount_paise, starts_on, ends_on, name from public.budgets order by period, category nulls first, starts_on$$,
  $$values ('custom', null, 200000::bigint, '2026-12-20'::date, '2026-12-27'::date, 'Pondy'),
           ('custom', 'travel', 300000, '2026-12-01', '2026-12-05', 'Goa'),
           ('month', null, 500000, null, null, null),
           ('month', 'food', 100000, null, null, null),
           ('month', 'travel', 400000, null, null, null),
           ('week', 'bills', 100000, null, null, null)$$,
  'Hari''s budgets: everything and categories, monthly, weekly and for dates he chose (dates and names only for those)'
);
select throws_ok($$select public.save_budget(null, null, 'month', 100)$$,
  'PKY36', 'You already have an overall budget for each month.', 'One overall budget a month');
select throws_ok($$select public.save_budget(null, 'food', 'month', 100)$$,
  'PKY36', 'You already have a Food budget for each month.', 'One Food budget a month…');
select throws_ok(format($$select public.save_budget(%L, 'travel', 'month', 100)$$, current_setting('pocky.b_food')),
  'PKY36', 'You already have a Travel budget for each month.', '… so the Food one can''t become a second Travel one');
select lives_ok(format($$select public.save_budget(%L, 'food', 'month', 100000)$$, current_setting('pocky.b_food')),
  'Changing a budget keeps its place');

-- A category deleted since: a budget may keep it, but not be given it.
select set_config('pocky.pets', public.save_personal_category(null, 'Pets', '🐶'), true);
select set_config('pocky.b_pets', public.save_budget(null, current_setting('pocky.pets'), 'month', 50000)::text, true);
select public.delete_personal_category(current_setting('pocky.pets'));
select lives_ok(format($$select public.save_budget(%L, %L, 'month', 60000)$$, current_setting('pocky.b_pets'), current_setting('pocky.pets')),
  'A budget can keep a category that''s since been deleted…');
select throws_ok(format($$select public.save_budget(null, %L, 'week', 60000)$$, current_setting('pocky.pets')),
  '22023', 'Pick one of your categories.', '… but a new budget can''t be given it');
select lives_ok(format('select public.delete_budget(%L)', current_setting('pocky.b_pets')), 'Hari deletes that budget');

select results_eq(
  $$select b ->> 'name', b ->> 'category', b ->> 'period', b ->> 'starts_on', b ->> 'ends_on', b ->> 'state', (b ->> 'spent_paise')::bigint, b ->> 'level'
      from jsonb_array_elements(pg_temp.o() -> 'budgets') with ordinality t(b, n) order by n$$,
  $$values (null, null, 'month', '2026-12-01', '2026-12-31', 'current', 475000::bigint, 'warning'),
           (null, 'food', 'month', '2026-12-01', '2026-12-31', 'current', 145000, 'reached'),
           (null, 'travel', 'month', '2026-12-01', '2026-12-31', 'current', 250000, 'ok'),
           (null, 'bills', 'week', '2026-12-07', '2026-12-13', 'current', 80000, 'warning'),
           ('Pondy', null, 'custom', '2026-12-20', '2026-12-27', 'upcoming', 0, 'ok'),
           ('Goa', 'travel', 'custom', '2026-12-01', '2026-12-05', 'ended', 300000, 'reached')$$,
  'Each budget''s spending: everything 95% used; food (dinner, lunch and coffee) used up; travel (the hotel, a stay, less its refund) fine; the flat''s electricity exactly 80% of the week''s; Goa used up at exactly 100%; Pondy not started'
);

-- ---------------------------------------------------------------------------------------------
-- Bills and savings, and what's safe to spend
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.rent', public.save_recurring_bill(null, gen_random_uuid(), 'Rent', 1500000, 'rent', 'monthly', '2026-12-15')::text, true);
select set_config('pocky.phone', public.save_recurring_bill(null, gen_random_uuid(), 'Phone', 59900, 'bills', 'monthly', '2026-11-28')::text, true);
select results_eq(
  $$select b ->> 'name', b ->> 'due_on', (b ->> 'overdue')::boolean, (b ->> 'amount_paise')::bigint
      from jsonb_array_elements(pg_temp.o() #> '{bills_due,items}') with ordinality t(b, n) order by n$$,
  $$values ('Phone', '2026-11-28', true, 59900::bigint), ('Rent', '2026-12-15', false, 1500000), ('Phone', '2026-12-28', false, 59900)$$,
  'Bills due by the end of the month, the overdue one too: each counted until it''s marked paid'
);
select set_config('pocky.m1', public.save_savings_move(gen_random_uuid(), 'reserve', 600000, '2026-12-02')::text, true);
select public.save_savings_move(gen_random_uuid(), 'release', 100000, '2026-12-09');
select public.save_savings_move(gen_random_uuid(), 'moved_out', 200000, '2026-12-10', 'To my savings account');
select results_eq(
  $$select (o #>> '{balance,available_paise}')::bigint, (o #>> '{balance,since,savings_moved_out_paise}')::bigint,
           (o -> 'savings') - 'moves', (o #>> '{bills_due,total_paise}')::bigint, o -> 'safe_to_spend'
      from (select pg_temp.o() o) x$$,
  $$values (2365000::bigint, -200000::bigint,
            '{"reserved_paise": 300000, "this_month_paise": 500000, "planned_paise": 1000000, "target_paise": 1000000}'::jsonb, 1619800::bigint,
            '{"amount_paise": 365200, "alert_below_paise": 500000, "below_alert": true}'::jsonb)$$,
  'Safe to spend = ₹23,650 available − ₹3,000 set aside − ₹800 he owes − ₹16,198 of bills = ₹3,652, below his ₹5,000 alert; the ₹500 he''s owed isn''t counted. This month he set aside ₹5,000 net of what he used (moving ₹2,000 to a savings account still counts), towards 20% of ₹50,000'
);
select results_eq(
  $$select m ->> 'kind', (m ->> 'amount_paise')::bigint, m ->> 'moved_on', m ->> 'note' from jsonb_array_elements(pg_temp.o() #> '{savings,moves}') m$$,
  $$values ('moved_out', 200000::bigint, '2026-12-10', 'To my savings account'), ('release', 100000, '2026-12-09', null), ('reserve', 600000, '2026-12-02', null)$$,
  'His savings history, newest first'
);

-- The balance he gives is where it starts from. Something recorded on its day counts only if it
-- was recorded after the balance was given.
set local role postgres;
update public.balance_checkins set created_at = now() - interval '1 hour' where id = current_setting('pocky.c1')::uuid;
set local role authenticated;
select is((pg_temp.o() #>> '{balance,available_paise}')::bigint, 2355000::bigint,
  'Had he given his 1 Dec balance before recording the ₹100 coffee that day, the coffee would come off it too');
select set_config('pocky.c2', public.record_balance(gen_random_uuid(), 2000000, '2026-12-10') ->> 'id', true);
select results_eq(
  $$select o #>> '{balance,checkin,id}', (o #>> '{balance,available_paise}')::bigint, jsonb_array_length(o -> 'checkins') from (select pg_temp.o() o) x$$,
  format($$values (%L, 2000000::bigint, 2)$$, current_setting('pocky.c2')),
  'A newer balance is where it starts from: ₹20,000 on 10 Dec, the ₹2,000 moved out that day already in it'
);
select set_config('pocky.rentpay', public.pay_recurring_bill(current_setting('pocky.rent')::uuid, gen_random_uuid(), '2026-12-15', '2026-12-11',
  1500000, true, 'net_banking')::text, true);
select results_eq(
  $$select current_setting('pocky.rentpay')::jsonb ->> 'next_due', e.title, e.category, e.payment_method, e.amount_paise, e.expense_date
      from public.personal_expenses e where e.id = (current_setting('pocky.rentpay')::jsonb ->> 'expense_id')::uuid$$,
  $$values ('2027-01-15', 'Rent', 'rent', 'net_banking', 1500000::bigint, '2026-12-11'::date)$$,
  'Hari pays the rent early and records it as an expense: next due 15 Jan'
);
select results_eq(
  $$select (o #>> '{balance,available_paise}')::bigint, (o #>> '{bills_due,total_paise}')::bigint, (o #>> '{safe_to_spend,amount_paise}')::bigint,
           (o #>> '{month,personal_paise}')::bigint
      from (select pg_temp.o() o) x$$,
  $$values (500000::bigint, 119800::bigint, 200::bigint, 1545000::bigint)$$,
  'Paid, the rent is off his balance and out of the bills due: safe to spend is the same ₹2, the rent counted once'
);
select is(public.save_money_settings(2, 5000000, 1000000, 'percent', null, 20, 500000, 5), 3, 'Hari''s month now starts on the 5th');
select results_eq(
  $$select o -> 'month' from (select pg_temp.o() o) x$$,
  $$values ('{"starts_on": "2026-12-05", "ends_on": "2027-01-04", "spent_paise": 1565000, "personal_paise": 1535000, "group_paise": 30000}'::jsonb)$$,
  'So this month is 5 Dec – 4 Jan: the lunch, the rent, the refund and the electricity, not the coffee, hotel or dinner before it'
);
select ok(
  not (pg_temp.o() -> 'categories') @> '[{"name": "Plants"}]' and (pg_temp.o() -> 'categories') @> '[{"name": "Pets", "archived": true, "built_in": false}]',
  'His categories are the built-in ones and his own (one deleted), never Sam''s'
);

-- ---------------------------------------------------------------------------------------------
-- Rahul: bills marked paid, and savings used or moved out
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  $$select o -> 'balance', o -> 'safe_to_spend', o -> 'groups', (o #>> '{month,group_paise}')::bigint from (select pg_temp.o() o) x$$,
  $$values ('null'::jsonb, 'null'::jsonb, '{"owe_paise": 50000, "owed_paise": 80000}'::jsonb, 430000::bigint)$$,
  'Rahul hasn''t given a balance, so there''s no safe to spend yet; his dues and spending are from the same books'
);
select throws_ok($$select public.save_recurring_bill(null, gen_random_uuid(), '  ', 100, 'bills', 'monthly', '2026-12-15')$$,
  '22023', 'Give the bill a name of up to 60 characters.', 'A bill has a name…');
select throws_ok($$select public.save_recurring_bill(null, gen_random_uuid(), 'Gym', 100, 'bills', 'fortnightly', '2026-12-15')$$,
  '22023', 'Pick how often the bill comes.', '… comes once, weekly, monthly, quarterly or yearly…');
select throws_ok(format($$select public.save_recurring_bill(null, gen_random_uuid(), 'Gym', 100, 'bills', 'monthly', %L)$$, current_date + 3661),
  '22023', 'Pick the day the bill is next due (within ten years).', '… and is next due within ten years');
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.gym', public.save_recurring_bill(null, current_setting('pocky.req')::uuid, 'Gym', 150000, 'healthcare', 'monthly', '2026-11-30')::text, true);
select is(public.save_recurring_bill(null, current_setting('pocky.req')::uuid, 'Gym', 150000, 'healthcare', 'monthly', '2026-11-30'),
  current_setting('pocky.gym')::uuid, 'Rahul adds his gym, due on the 30th; sending it again adds nothing');
select throws_ok(format($$select public.pay_recurring_bill(%L, gen_random_uuid(), '2026-12-30', '2026-12-01', 150000, false)$$, current_setting('pocky.gym')),
  'PKY35', 'This bill''s next due date has changed. Look at it again.', 'Bills are paid in order: the next one due is 30 Nov');
select set_config('pocky.req', gen_random_uuid()::text, true);
select results_eq(
  format($$select r ->> 'expense_id', r ->> 'next_due' from (select public.pay_recurring_bill(%L, %L, '2026-11-30', '2026-12-01', 150000, false) r) x$$,
         current_setting('pocky.gym'), current_setting('pocky.req')),
  $$values (null::text, '2026-12-30')$$,
  'He marks it paid without recording an expense: next due 30 Dec'
);
select results_eq(
  format($$select r ->> 'expense_id', r ->> 'next_due' from (select public.pay_recurring_bill(%L, %L, '2026-11-30', '2026-12-01', 150000, false) r) x$$,
         current_setting('pocky.gym'), current_setting('pocky.req')),
  $$values (null::text, '2026-12-30')$$,
  'Sending it again pays nothing more'
);
select throws_ok(format($$select public.pay_recurring_bill(%L, gen_random_uuid(), '2026-12-30', '2026-12-11', 150000, true)$$, current_setting('pocky.gym')),
  '22023', null, 'Recording it as an expense needs how he paid');
select set_config('pocky.pay', public.pay_recurring_bill(current_setting('pocky.gym')::uuid, gen_random_uuid(), '2026-12-30', '2026-12-11', 160000, true, 'upi')::text, true);
select results_eq(
  format($$select p.due_on, p.paid_on, p.amount_paise, e.title, e.category, e.payment_method, e.amount_paise, e.expense_date
             from public.recurring_bill_payments p left join public.personal_expenses e on e.id = p.personal_expense_id
            where p.bill_id = %L order by p.due_on$$, current_setting('pocky.gym')),
  $$values ('2026-11-30'::date, '2026-12-01'::date, 150000::bigint, null, null, null, null::bigint, null::date),
           ('2026-12-30', '2026-12-11', 160000, 'Gym', 'healthcare', 'upi', 160000, '2026-12-11')$$,
  'He pays December''s early (₹1,600 this time) and records it: a Gym expense in Healthcare, linked to the payment'
);
select results_eq(
  $$select b ->> 'next_due', b ->> 'paid_through', (o #>> '{bills_due,total_paise}')::bigint
      from (select pg_temp.o() o) x cross join lateral jsonb_array_elements(o -> 'bills') b$$,
  $$values ('2027-01-30', '2026-12-30', 0::bigint)$$,
  'Next due 30 Jan, so nothing more is due this month'
);
select lives_ok(format($$select public.save_recurring_bill(%L, null, 'Gym', 150000, 'healthcare', 'monthly', '2027-01-15')$$, current_setting('pocky.gym')),
  'He moves the gym to the 15th…');
select results_eq($$select first_due, paid_through from public.recurring_bills$$, $$values ('2027-01-15'::date, null::date)$$,
  '… so it''s next due then, counted from there');
select set_config('pocky.once', public.save_recurring_bill(null, gen_random_uuid(), 'Insurance', 1200000, 'bills', 'once', '2026-12-20')::text, true);
select results_eq(
  format($$select r ->> 'next_due' from (select public.pay_recurring_bill(%L, gen_random_uuid(), '2026-12-20', '2026-12-11', 1200000, false) r) x$$,
         current_setting('pocky.once')),
  $$values (null::text)$$,
  'A bill due once, paid, is due no more…'
);
select throws_ok(format($$select public.pay_recurring_bill(%L, gen_random_uuid(), '2026-12-20', '2026-12-11', 1200000, false)$$, current_setting('pocky.once')),
  'PKY35', null, '… and can''t be paid again');
select lives_ok(format('select public.delete_recurring_bill(%L)', current_setting('pocky.gym')), 'He deletes the gym');
select results_eq(
  $$select (select count(*) from public.recurring_bills), (select count(*) from public.recurring_bill_payments), (select count(*) from public.personal_expenses)$$,
  $$values (1::bigint, 1::bigint, 1::bigint)$$,
  'Its payments go with it; the expense he recorded for it stays (and he sees only his own)'
);

select throws_ok($$select public.save_savings_move(gen_random_uuid(), 'release', 100, '2026-12-01')$$,
  'PKY34', 'That''s more than you have set aside.', 'With nothing set aside, there''s nothing to use');
select throws_ok($$select public.save_savings_move(gen_random_uuid(), 'spend', 100, '2026-12-01')$$,
  '22023', 'Choose what to do with your savings.', 'Savings are set aside, used or moved out');
select throws_ok(format($$select public.save_savings_move(gen_random_uuid(), 'reserve', 100, %L)$$, current_date + 2),
  '22023', 'Pick the day (not in the future).', 'A move is for today or before');
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.r1', public.save_savings_move(current_setting('pocky.req')::uuid, 'reserve', 500000, '2026-12-01', 'Emergency')::text, true);
select is(public.save_savings_move(current_setting('pocky.req')::uuid, 'reserve', 500000, '2026-12-01', 'Emergency'), current_setting('pocky.r1')::uuid,
  'Rahul sets aside ₹5,000; sending it again sets aside nothing more');
select set_config('pocky.r2', public.save_savings_move(gen_random_uuid(), 'release', 100000, '2026-12-02')::text, true);
select set_config('pocky.r3', public.save_savings_move(gen_random_uuid(), 'moved_out', 300000, '2026-12-03')::text, true);
select throws_ok($$select public.save_savings_move(gen_random_uuid(), 'release', 100001, '2026-12-04')$$,
  'PKY34', null, 'Having used ₹1,000 and moved out ₹3,000, he can use only the ₹1,000 left');
select throws_ok(format('select public.delete_savings_move(%L)', current_setting('pocky.r1')),
  'PKY34', 'You''ve used or moved out some of this since, so it can''t be undone.', 'Undoing the ₹5,000 would leave less than nothing set aside');
select lives_ok(format('select public.delete_savings_move(%L)', current_setting('pocky.r3')), 'Undoing the move out is fine…');
select is((pg_temp.o() #>> '{savings,reserved_paise}')::bigint, 400000::bigint, '… and leaves ₹4,000 set aside');

-- ---------------------------------------------------------------------------------------------
-- Sam can't see or change any of it
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f9b00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select results_eq(
  $$select (select count(*) from public.money_settings) + (select count(*) from public.balance_checkins) + (select count(*) from public.budgets)
         + (select count(*) from public.recurring_bills) + (select count(*) from public.recurring_bill_payments) + (select count(*) from public.savings_moves)$$,
  $$values (0::bigint)$$,
  'Sam sees none of Hari''s or Rahul''s settings, balances, budgets, bills, payments or savings'
);
select throws_ok(format('select public.delete_budget(%L)', current_setting('pocky.b_all')),
  '42501', 'You can only delete your own budgets.', 'Sam can''t delete Hari''s budget…');
select throws_ok(format($$select public.save_budget(%L, null, 'month', 1)$$, current_setting('pocky.b_all')),
  '42501', 'You can only change your own budgets.', '… or change it…');
select throws_ok(format('select public.delete_recurring_bill(%L)', current_setting('pocky.phone')),
  '42501', 'You can only delete your own bills.', '… or delete his bills…');
select throws_ok(format($$select public.pay_recurring_bill(%L, gen_random_uuid(), '2026-11-28', '2026-12-01', 59900, false)$$, current_setting('pocky.phone')),
  '42501', 'You can only mark your own bills paid.', '… or mark them paid…');
select throws_ok(format('select public.delete_savings_move(%L)', current_setting('pocky.m1')),
  '42501', 'You can only change your own savings.', '… or undo his savings');

select * from finish();
rollback;
