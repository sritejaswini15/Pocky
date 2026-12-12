-- Pocky · financial insights (pgTAP). Run with: npm run test:db
--
-- Phase 10: get_insights, what the Insights page and the dashboard's spending panels are worked
-- out from. Asha's spending line by line (her own expenses and her shares in groups, netted by
-- day, so a correction made on an expense's own day cancels out; a pending group expense isn't
-- spending yet), by category and merchant (spellings of one merchant are one; a group expense's
-- merchant comes from its receipt); her groups' spending and what she paid; her budgets, savings
-- and available balance each day, as get_money_overview works it out. Bala shares her groups;
-- Dev is in none. Everything is as of 11 Dec 2026, and rolled back.
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha and Bala share two groups; Dev is in neither.
-- ---------------------------------------------------------------------------------------------
-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.approve(expense)      everyone in it accepts it (Phase 8), so it's posted
--   pg_temp.shares / pg_temp.parts  [{member_id, share_paise | amount_paise}, …]
--   pg_temp.gx(group, title, category, date, paid_by, total, members, shares)
--                                 a group expense added by Asha, approved: its id
--   pg_temp.i(from, to)           get_insights as of 11 Dec 2026, as whoever is signed in
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f1a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000601', now(), '{"provider":"phone"}', now(), now()),
  ('f1a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000602', now(), '{"provider":"phone"}', now(), now()),
  ('f1a00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000604', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'f1a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bala', onboarding_completed = true where id = 'f1a00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Dev', onboarding_completed = true where id = 'f1a00000-0000-4000-8000-00000000000d';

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
  select pg_temp.approve(public.save_group_expense('f1a00000-0000-4000-8000-00000000000a'::uuid, p_group::uuid, gen_random_uuid(),
    p_title, null, p_category, p_date, p_paid_by::uuid, 'SPLIT', p_total, pg_temp.shares(p_members, p_shares), null))
$$;
create function pg_temp.i(p_from date, p_to date) returns jsonb
language sql as $$ select public.get_insights(p_from, p_to, '2026-12-11') $$;

-- Asha's starting point, her own expenses (one corrected, one moved to another day, one deleted),
-- savings and a Food budget.
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.save_money_settings(null, null, 500000, 'none', null, null, null, 1);
select public.record_balance(gen_random_uuid(), 3000000, '2026-12-01');
do $$
declare
  v jsonb;
begin
  perform public.save_personal_expense(null, gen_random_uuid(), null, 'Books', null, 'education', 'Sapna Book House', 'upi', 100000, '2026-11-20');
  v := public.save_personal_expense(null, gen_random_uuid(), null, 'Coffee', null, 'food', null, 'cash', 10000, '2026-11-15');
  perform public.delete_personal_expense((v ->> 'id')::uuid);
  v := public.save_personal_expense(null, gen_random_uuid(), null, 'Lunch', null, 'food', 'Toit Brewpub', 'upi', 35000, '2026-12-05');
  perform public.save_personal_expense((v ->> 'id')::uuid, gen_random_uuid(), 1, 'Lunch', null, 'food', 'Toit Brewpub', 'upi', 30000, '2026-12-05');
  v := public.save_personal_expense(null, gen_random_uuid(), null, 'Cab', null, 'travel', null, 'upi', 20000, '2026-12-02');
  perform public.save_personal_expense((v ->> 'id')::uuid, gen_random_uuid(), 1, 'Cab', null, 'travel', null, 'upi', 20000, '2026-12-03');
  perform public.save_personal_expense(null, gen_random_uuid(), null, 'Dinner', null, 'food', 'TOIT brewpub', 'credit_card', 65000, '2026-12-06');
  perform public.save_savings_move(gen_random_uuid(), 'reserve', 200000, '2026-11-25');
  perform public.save_savings_move(gen_random_uuid(), 'reserve', 600000, '2026-12-02');
  perform public.save_savings_move(gen_random_uuid(), 'release', 100000, '2026-12-09');
  perform set_config('pocky.food', public.save_budget(null, 'food', 'month', 100000)::text, true);
  perform public.save_personal_category(null, 'Plants', '🪴');
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f1a00000-0000-4000-8000-00000000000a')::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000602'))::text, true);
  perform set_config('pocky.f', public.create_group('Flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.fa', (select member_id from public.get_group_members(current_setting('pocky.f')::uuid)
                                   where user_id = 'f1a00000-0000-4000-8000-00000000000a')::text, true);
  perform set_config('pocky.fb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.f')::uuid, '+919500000602'))::text, true);
end $$;

-- Goa: Asha pays ₹6,000 for the hotel (a stay), half each; Bala pays ₹2,000 for dinner at
-- Fisherman's Wharf (its receipt), half each; ₹1,000 of the hotel is refunded to Asha, half each.
-- The flat: Bala pays ₹1,600 of electricity, half each. The kayaks wait for Bala's approval.
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.hotel', pg_temp.gx(current_setting('pocky.g'), 'Hotel', 'stay', '2026-12-03', current_setting('pocky.ma'), 600000,
  array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[300000, 300000])::text, true);
select set_config('pocky.dinner', pg_temp.gx(current_setting('pocky.g'), 'Dinner', 'food', '2026-12-04', current_setting('pocky.mb'), 200000,
  array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[100000, 100000])::text, true);
select pg_temp.gx(current_setting('pocky.f'), 'Electricity', 'bills', '2026-12-08', current_setting('pocky.fb'), 160000,
  array[current_setting('pocky.fa'), current_setting('pocky.fb')], array[80000, 80000]);
select public.save_group_expense('f1a00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
  'Kayaks', null, 'fun', '2026-12-09', current_setting('pocky.ma')::uuid, 'SPLIT', 40000,
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[20000, 20000]), null);
select public.save_expense_refund('f1a00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, current_setting('pocky.hotel')::uuid,
  gen_random_uuid(), current_setting('pocky.ma')::uuid, 100000, '2026-12-07', null,
  pg_temp.parts(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[50000, 50000]));
set local role postgres;
insert into public.receipts (user_id, creation_request_id, status, confirmed_at, merchant, expense_id)
values ('f1a00000-0000-4000-8000-00000000000b', gen_random_uuid(), 'confirmed', now(), 'Fisherman''s Wharf', current_setting('pocky.dinner')::uuid);
set local role authenticated;
set local request.jwt.claims = '{"sub":"f1a00000-0000-4000-8000-00000000000a","role":"authenticated"}';

-- ---------------------------------------------------------------------------------------------
-- Who can call it
-- ---------------------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.get_insights(date, date, date)', 'execute')
    and not has_function_privilege('anon', 'public.get_insights(date, date, date)', 'execute'),
  'Signed-in people can ask for their insights; signed-out visitors can''t'
);
select ok(
  not has_function_privilege('authenticated', 'private.spending_lines(uuid)', 'execute')
    and not has_function_privilege('anon', 'private.spending_lines(uuid)', 'execute'),
  'The workings (everyone''s spending, line by line) can''t be called directly'
);
reset request.jwt.claims;
select throws_ok($$select public.get_insights('2026-12-01', '2026-12-11')$$, '42501', 'Sign in to see your insights.',
  'Without a signed-in person there are no insights');
set local request.jwt.claims = '{"sub":"f1a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select public.get_insights(null, '2026-12-11')$$, '22023', 'That isn''t a period Pocky can work with.',
  'A period needs a first day');
select throws_ok($$select public.get_insights('1999-12-31', '2000-01-02')$$, '22023', 'That isn''t a period Pocky can work with.',
  'Nor one from before 2000');
select throws_ok($$select public.get_insights('2026-12-11', '2026-12-01')$$, '22023', 'Pick a last day on or after the first.',
  'A period can''t end before it starts');
select throws_ok($$select public.get_insights('2022-01-01', '2026-12-11')$$, '22023', 'Pick a period of up to four years.',
  'A period is at most four years (a two-year report and the two years before it)');

-- ---------------------------------------------------------------------------------------------
-- Her spending, line by line
-- ---------------------------------------------------------------------------------------------
select results_eq(
  $$select i ->> 'today', i ->> 'from', i ->> 'to', (i ->> 'month_start_day')::int from (select pg_temp.i('2026-12-01', '2026-12-11') i) x$$,
  $$values ('2026-12-11', '2026-12-01', '2026-12-11', 1)$$,
  'It says which period it covers, as of when, and the day her months start'
);
select results_eq(
  $$select l ->> 'on', l ->> 'source', l ->> 'category', g.name, l ->> 'merchant', (l ->> 'amount_paise')::bigint, (l ->> 'expenses')::int
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'lines') with ordinality x(l, n)
      left join public.groups g on g.id = (l ->> 'group_id')::uuid
     order by n$$,
  $$values ('2026-12-03', 'group', 'travel', 'Goa Trip', null, 300000::bigint, 1),
           ('2026-12-03', 'personal', 'travel', null, null, 20000, 1),
           ('2026-12-04', 'group', 'food', 'Goa Trip', 'fishermans wharf', 100000, 1),
           ('2026-12-05', 'personal', 'food', null, 'toit brewpub', 30000, 1),
           ('2026-12-06', 'personal', 'food', null, 'toit brewpub', 65000, 1),
           ('2026-12-07', 'group', 'travel', 'Goa Trip', null, -50000, 0),
           ('2026-12-08', 'group', 'bills', 'Flat', null, 80000, 1)$$,
  'Her own expenses and her shares in groups, day by day: the hotel (a stay) is travel; the lunch is counted at its corrected ₹300; the cab only on the day it was moved to; the refund takes back her half; the kayaks, still waiting for Bala, aren''t spending yet'
);
select results_eq(
  $$select (sum((l ->> 'amount_paise')::bigint) filter (where l ->> 'source' = 'personal'))::bigint,
           (sum((l ->> 'amount_paise')::bigint) filter (where l ->> 'source' = 'group'))::bigint,
           sum((l ->> 'amount_paise')::bigint)::bigint
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-31') -> 'lines') l$$,
  $$select (o #>> '{month,personal_paise}')::bigint, (o #>> '{month,group_paise}')::bigint, (o #>> '{month,spent_paise}')::bigint
      from (select public.get_money_overview('2026-12-11') o) x$$,
  'December''s lines add up to exactly what the Budgets page says she spent this month, her own and in groups'
);
select results_eq(
  $$select l ->> 'on', l ->> 'category', l ->> 'merchant', (l ->> 'amount_paise')::bigint
      from jsonb_array_elements(pg_temp.i('2026-11-01', '2026-11-30') -> 'lines') l$$,
  $$values ('2026-11-20', 'education', 'sapna book house', 100000::bigint)$$,
  'In November: the books; the coffee she deleted is gone'
);
select is(pg_temp.i('2026-12-10', '2026-12-11') ->> 'first_on', '2026-11-20',
  'Her records start with the books on 20 Nov (the deleted coffee doesn''t count), whatever the period asked for');
select is(pg_temp.i('2026-12-01', '2026-12-11') -> 'merchants',
  '[{"key": "fishermans wharf", "name": "Fisherman''s Wharf"}, {"key": "toit brewpub", "name": "TOIT brewpub"}]'::jsonb,
  'Merchants: two spellings of Toit are one, named as she last wrote it; the Goa dinner''s from its receipt');
select is(pg_temp.i('2026-11-01', '2026-11-30') -> 'merchants', '[{"key": "sapna book house", "name": "Sapna Book House"}]'::jsonb,
  'Only the merchants of the period are named');

-- ---------------------------------------------------------------------------------------------
-- Her groups
-- ---------------------------------------------------------------------------------------------
select results_eq(
  $$select g ->> 'name', g ->> 'emoji', (g ->> 'active')::boolean, (g ->> 'archived')::boolean
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'groups') g$$,
  $$values ('Flat', '🏠', true, false), ('Goa Trip', '🏖️', true, false)$$,
  'Her groups, by name'
);
select results_eq(
  $$select g.name, d ->> 'on', (d ->> 'total_paise')::bigint, (d ->> 'paid_paise')::bigint
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'group_days') d
      join public.groups g on g.id = (d ->> 'group_id')::uuid
     order by g.name, d ->> 'on'$$,
  $$values ('Flat', '2026-12-08', 160000::bigint, 0::bigint),
           ('Goa Trip', '2026-12-03', 600000, 600000),
           ('Goa Trip', '2026-12-04', 200000, 0),
           ('Goa Trip', '2026-12-07', -100000, -100000)$$,
  'Each group''s spending each day (everyone''s), and what she paid: the hotel; Bala''s dinner; the refund she received takes ₹1,000 off both'
);
set local role postgres;
update public.group_members set status = 'left', left_at = now(), role = 'member' where id = current_setting('pocky.fa')::uuid;
set local role authenticated;
select results_eq(
  $$select g ->> 'name', (g ->> 'active')::boolean from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'groups') g$$,
  $$values ('Flat', false), ('Goa Trip', true)$$,
  'A group she''s left is still hers to look back on'
);
select ok(
  (select bool_and((d ->> 'group_id')::uuid <> current_setting('pocky.f')::uuid)
     from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'group_days') d)
  and exists (select 1 from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'lines') l
               where l ->> 'group_id' = current_setting('pocky.f') and (l ->> 'amount_paise')::bigint = 80000),
  'But not its spending since (only her own share of it, which is still her spending)'
);

-- ---------------------------------------------------------------------------------------------
-- Budgets, savings, categories
-- ---------------------------------------------------------------------------------------------
select results_eq(
  $$select b ->> 'category', b ->> 'period', (b ->> 'amount_paise')::bigint, b ->> 'name', (b ->> 'created_at') is not null
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'budgets') b$$,
  $$values ('food', 'month', 100000::bigint, null, true)$$,
  'Her budgets, with when she made each (so the page looks back only as far as that)'
);
select is(pg_temp.i('2026-12-01', '2026-12-11') -> 'savings',
  '{"target_paise": 500000, "planned_paise": null, "reserved_before_paise": 200000,
    "moves": [{"on": "2026-12-02", "kind": "reserve", "amount_paise": 600000}, {"on": "2026-12-09", "kind": "release", "amount_paise": 100000}]}'::jsonb,
  'Savings: her target, what was set aside before the period, and each move in it');
select results_eq(
  $$select jsonb_array_length(pg_temp.i('2026-12-01', '2026-12-11') -> 'categories'),
           (select count(*)::int from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'categories') c where c ->> 'name' = 'Plants')$$,
  $$values (12, 1)$$,
  'Her categories: the built-in ones and her own'
);

-- ---------------------------------------------------------------------------------------------
-- Her available balance, day by day
-- ---------------------------------------------------------------------------------------------
select results_eq(
  $$select b ->> 'on', (b ->> 'available_paise')::bigint from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'balance') b$$,
  $$values ('2026-12-01', 3000000::bigint), ('2026-12-02', 3000000), ('2026-12-03', 2380000), ('2026-12-04', 2380000), ('2026-12-05', 2350000),
           ('2026-12-06', 2285000), ('2026-12-07', 2385000), ('2026-12-08', 2385000), ('2026-12-09', 2385000), ('2026-12-10', 2385000),
           ('2026-12-11', 2385000)$$,
  'From the ₹30,000 she had on 1 Dec: less the ₹6,000 hotel and the cab on the 3rd, the lunch and dinner, plus the ₹1,000 refund; Bala''s dinner and electricity are his to pay, and savings stay in her balance'
);
select is((pg_temp.i('2026-12-01', '2026-12-11') -> 'balance' -> -1 ->> 'available_paise')::bigint,
  (public.get_money_overview('2026-12-11') #>> '{balance,available_paise}')::bigint,
  'Today''s is what the Budgets page says she has');
select results_eq(
  $$select b ->> 'on' from jsonb_array_elements(pg_temp.i('2026-11-25', '2026-12-02') -> 'balance') b$$,
  $$values ('2026-12-01'), ('2026-12-02')$$,
  'Nothing before the first balance she gave Pocky'
);
select results_eq(
  $$select b ->> 'on' from jsonb_array_elements(pg_temp.i('2026-12-10', '2026-12-20') -> 'balance') b$$,
  $$values ('2026-12-10'), ('2026-12-11')$$,
  'And nothing after today'
);
select set_config('pocky.c2', public.record_balance(gen_random_uuid(), 2000000, '2026-12-09') ->> 'id', true);
select results_eq(
  $$select b ->> 'on', (b ->> 'available_paise')::bigint from jsonb_array_elements(pg_temp.i('2026-12-07', '2026-12-11') -> 'balance') b$$,
  $$values ('2026-12-07', 2385000::bigint), ('2026-12-08', 2385000), ('2026-12-09', 2000000), ('2026-12-10', 2000000), ('2026-12-11', 2000000)$$,
  'A new balance for 9 Dec counts from that day; the days before it keep the one before'
);
select is((pg_temp.i('2026-12-01', '2026-12-11') -> 'balance' -> -1 ->> 'available_paise')::bigint,
  (public.get_money_overview('2026-12-11') #>> '{balance,available_paise}')::bigint,
  'And today''s still agrees with the Budgets page');
select is(pg_temp.i('2026-12-01', '2026-12-11') -> 'checkins',
  '[{"as_of": "2026-12-01", "balance_paise": 3000000}, {"as_of": "2026-12-09", "balance_paise": 2000000}]'::jsonb,
  'The balances she gave for days in the period');

-- ---------------------------------------------------------------------------------------------
-- Everyone sees only their own
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f1a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  $$select l ->> 'on', l ->> 'source', g.name, (l ->> 'amount_paise')::bigint
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'lines') with ordinality x(l, n)
      join public.groups g on g.id = (l ->> 'group_id')::uuid order by n$$,
  $$values ('2026-12-03', 'group', 'Goa Trip', 300000::bigint), ('2026-12-04', 'group', 'Goa Trip', 100000),
           ('2026-12-07', 'group', 'Goa Trip', -50000), ('2026-12-08', 'group', 'Flat', 80000)$$,
  'Bala sees his own shares of the same expenses, and none of Asha''s own spending'
);
select results_eq(
  $$select g.name, d ->> 'on', (d ->> 'paid_paise')::bigint
      from jsonb_array_elements(pg_temp.i('2026-12-01', '2026-12-11') -> 'group_days') d
      join public.groups g on g.id = (d ->> 'group_id')::uuid where (d ->> 'paid_paise')::bigint <> 0 order by 1, 2$$,
  $$values ('Flat', '2026-12-08', 160000::bigint), ('Goa Trip', '2026-12-04', 200000)$$,
  'What he paid is his: the dinner and the electricity'
);
select results_eq(
  $$select i -> 'budgets', i -> 'balance', i -> 'checkins', i #> '{savings,moves}', i ->> 'first_on'
      from (select pg_temp.i('2026-12-01', '2026-12-11') i) x$$,
  $$values ('[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '2026-12-03')$$,
  'None of Asha''s budgets, balances or savings are his'
);
set local request.jwt.claims = '{"sub":"f1a00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select results_eq(
  $$select i -> 'lines', i -> 'merchants', i -> 'groups', i -> 'group_days', i -> 'budgets', i -> 'balance', i ->> 'first_on',
           (i ->> 'month_start_day')::int, i -> 'savings', jsonb_array_length(i -> 'categories')
      from (select pg_temp.i('2026-11-01', '2026-12-11') i) x$$,
  $$values ('[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, null::text, 1,
            '{"target_paise": 0, "planned_paise": null, "reserved_before_paise": 0, "moves": []}'::jsonb, 11)$$,
  'Dev, in no group and with nothing recorded, sees nothing of theirs: no spending, groups, budgets or balance, and months starting on the 1st'
);

select * from finish();
rollback;
