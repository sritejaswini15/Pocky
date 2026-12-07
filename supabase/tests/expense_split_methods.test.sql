-- Pocky · exact-amount, percentage and share-based splits (pgTAP). Run with: npm run test:db
--
-- save_group_expense with the UNEQUAL, PERCENTAGE and SHARES methods (the shares themselves are
-- worked out by the expense splitting engine in the create-group-expense Edge Function, which
-- calls this as the service role): what is stored, what is refused, the checks at commit that
-- every expense has exactly the inputs its method needs (percentages adding up to 100%), and an
-- invited person's percentages and shares when they join on a membership they already had.
-- The rules shared with equal and Dutch splits are covered in group_expenses.test.sql.
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(40);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin of Goa Trip), Bilal, Chitra; Esha invited by phone; Gita invited by one
-- number and added by another (she verifies the first later).
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('e6e00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000101', now(), '{"provider":"phone"}', now(), now()),
  ('e6e00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000102', now(), '{"provider":"phone"}', now(), now()),
  ('e6e00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000103', now(), '{"provider":"phone"}', now(), now()),
  ('e6e00000-0000-4000-8000-000000000010', 'authenticated', 'authenticated', '919500000108', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'e6e00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', onboarding_completed = true where id = 'e6e00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', onboarding_completed = true where id = 'e6e00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Gita', onboarding_completed = true where id = 'e6e00000-0000-4000-8000-000000000010';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.people(members, shares, key, values)  [{member_id, share_paise, <key>: value}, …]
--   pg_temp.save(user, title, total, method, participants, items)  save_group_expense for Goa Trip, paid by Asha
create function pg_temp.people(p_members text[], p_shares bigint[], p_key text default null, p_values numeric[] default null) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(
           jsonb_build_object('member_id', t.m, 'share_paise', t.s)
           || case when p_key is null then '{}'::jsonb else jsonb_build_object(p_key, t.v) end
           order by t.n), '[]'::jsonb)
    from unnest(p_members, p_shares, coalesce(p_values, array_fill(null::numeric, array[cardinality(p_members)])))
         with ordinality as t(m, s, v, n)
$$;
create function pg_temp.save(p_title text, p_total bigint, p_method text, p_participants jsonb, p_items jsonb default null) returns uuid
language sql as $$
  select public.save_group_expense('e6e00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
                                   p_title, null, 'food', current_date, current_setting('pocky.ma')::uuid, p_method, p_total,
                                   p_participants, p_items)
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

set local role authenticated;
set local request.jwt.claims = '{"sub":"e6e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000102'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000103'))::text, true);
  perform set_config('pocky.me', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000105', 'Esha'))::text, true);
  perform set_config('pocky.mgp', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000107', 'Gita (old number)'))::text, true);
  perform set_config('pocky.mgu', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000108'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'e6e00000-0000-4000-8000-00000000000a')::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Saving each method: the shares as the server worked them out, and what they came from
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
do $$
begin
  perform set_config('pocky.exact', pg_temp.save('Groceries', 100000, 'UNEQUAL',
    pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.me')], array[50050, 30000, 19950]))::text, true);
  perform set_config('pocky.percent', pg_temp.save('Villa', 10001, 'PERCENTAGE',
    pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[3333, 3333, 3335],
                   'percentage_basis_points', array[3333, 3333, 3334]))::text, true);
  perform set_config('pocky.shares', pg_temp.save('Fuel', 100000, 'SHARES',
    pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[50000, 25000, 25000],
                   'share_count', array[2, 1, 1]))::text, true);
end $$;

select results_eq(
  format($$select e.split_type, p.member_id, p.share_paise, p.percentage_basis_points, p.share_count
             from public.expenses e join public.expense_participants p on p.expense_id = e.id
            where e.id = %L order by p.position$$, current_setting('pocky.exact')),
  format($$values ('UNEQUAL', %L::uuid, 50050::bigint, null::int, null::int), ('UNEQUAL', %L::uuid, 30000::bigint, null::int, null::int),
                  ('UNEQUAL', %L::uuid, 19950::bigint, null::int, null::int)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.me')),
  'Exact amounts: each person''s amount is stored as their share (an invited person included)'
);
select results_eq(
  format($$select e.split_type, p.share_paise, p.percentage_basis_points, p.share_count
             from public.expenses e join public.expense_participants p on p.expense_id = e.id
            where e.id = %L order by p.position$$, current_setting('pocky.percent')),
  $$values ('PERCENTAGE', 3333::bigint, 3333, null::int), ('PERCENTAGE', 3333::bigint, 3333, null::int), ('PERCENTAGE', 3335::bigint, 3334, null::int)$$,
  'Percentages: each share is stored with the percentage it came from, in basis points'
);
select results_eq(
  format($$select e.split_type, p.share_paise, p.percentage_basis_points, p.share_count
             from public.expenses e join public.expense_participants p on p.expense_id = e.id
            where e.id = %L order by p.position$$, current_setting('pocky.shares')),
  $$values ('SHARES', 50000::bigint, null::int, 2), ('SHARES', 25000::bigint, null::int, 1), ('SHARES', 25000::bigint, null::int, 1)$$,
  'Shares: each share is stored with the number of shares it came from'
);
select is(
  (select expense_snapshot #> '{participants}' from public.expense_versions where expense_id = current_setting('pocky.percent')::uuid and version_number = 1),
  (select jsonb_agg(jsonb_build_object('member_id', p.member_id, 'position', p.position, 'share_paise', p.share_paise,
                                       'percentage_basis_points', p.percentage_basis_points, 'share_count', p.share_count) order by p.position)
     from public.expense_participants p where p.expense_id = current_setting('pocky.percent')::uuid),
  'Version 1 records the percentages'
);
select is(
  (select expense_snapshot #>> '{participants,0,share_count}' from public.expense_versions where expense_id = current_setting('pocky.shares')::uuid),
  '2',
  '… and the numbers of shares'
);
select results_eq(
  $$select details ->> 'split_type' from public.group_activity
     where group_id = current_setting('pocky.g')::uuid and kind = 'expense_created' order by id$$,
  $$values ('UNEQUAL'), ('PERCENTAGE'), ('SHARES')$$,
  'Each feed card says how the expense was split'
);
select set_config('pocky.count', (select count(*) from public.expenses)::text, true);

-- ---------------------------------------------------------------------------------------------
-- Validation: nothing incomplete or inconsistent is saved
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.save('Lunch', 1000, 'UNEQUAL', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 499]))$$,
  'PKY15', null, 'Exact amounts a paisa short of the total are refused');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'UNEQUAL', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[1000, 0]))$$,
  '22023', null, 'Nobody in an exact-amount split owes nothing');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'percentage_basis_points', array[5000, 4999]))$$,
  'PKY15', null, 'Percentages adding up to 99.99% are refused, even when the shares add up');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'percentage_basis_points', array[5000, 5001]))$$,
  'PKY15', null, '… and so are percentages adding up to 100.01%');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'percentage_basis_points', array[10000, null]))$$,
  '22023', null, 'Everyone in a percentage split has a percentage');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[999, 1], 'percentage_basis_points', array[10000, 0]))$$,
  '22023', null, 'A percentage is more than 0%');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma')], array[1000], 'percentage_basis_points', array[10001]))$$,
  '22023', null, '… and at most 100%');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'percentage_basis_points', array[5000.5, 4999.5]))$$,
  '22023', null, '… in whole basis points (0.01%)');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'SHARES', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'share_count', array[1, null]))$$,
  '22023', null, 'Everyone in a split by shares has a number of shares');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'SHARES', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[999, 1], 'share_count', array[1, 0]))$$,
  '22023', null, 'At least one share each');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'SHARES', pg_temp.people(array[current_setting('pocky.ma')], array[1000], 'share_count', array[1000]))$$,
  '22023', null, '… and at most 999');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'SHARES', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'share_count', array[1.5, 1]))$$,
  '22023', null, '… in whole numbers');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'SPLIT', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'percentage_basis_points', array[5000, 5000]))$$,
  '22023', null, 'An equal split has no percentages');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'UNEQUAL', pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 500], 'share_count', array[1, 1]))$$,
  '22023', null, 'An exact-amount split has no shares');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENTAGE',
    ('[{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000, "percentage_basis_points": 10000, "share_count": 1}]')::jsonb)$$,
  '22023', null, 'A percentage split has no shares');
select throws_ok(format($$select pg_temp.save('Lunch', 1000, 'UNEQUAL', pg_temp.people(array[current_setting('pocky.ma')], array[1000]),
    '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s", "share_paise": 1000}]}]')$$, current_setting('pocky.ma')),
  '22023', null, 'Only a Dutch expense has items');
select throws_ok($$select pg_temp.save('Lunch', 1000, 'PERCENT', pg_temp.people(array[current_setting('pocky.ma')], array[1000], 'percentage_basis_points', array[10000]))$$,
  '22023', null, 'Unknown methods are refused');
select is((select count(*) from public.expenses)::text, current_setting('pocky.count'), 'Nothing refused was saved');

-- Members read the new columns like the rest of the expense.
set local role authenticated;
set local request.jwt.claims = '{"sub":"e6e00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format('select percentage_basis_points from public.expense_participants where expense_id = %L order by position', current_setting('pocky.percent')),
  $$values (3333), (3333), (3334)$$,
  'Members can read the percentages'
);
select throws_ok(
  format('update public.expense_participants set share_count = 5 where expense_id = %L', current_setting('pocky.shares')),
  '42501', null, '… but not change them'
);

-- ---------------------------------------------------------------------------------------------
-- Every expense has exactly the inputs its method needs, whoever writes (checked at commit)
-- ---------------------------------------------------------------------------------------------
set local role postgres;
reset request.jwt.claims;
select lives_ok('set constraints all immediate', 'Every expense saved is consistent: the commit-time checks pass');
select throws_ok(
  format('update public.expense_participants set percentage_basis_points = percentage_basis_points + 1 where expense_id = %L and position = 1', current_setting('pocky.percent')),
  'PKY15', null, 'Percentages that stop adding up to 100% are refused, even from Studio');
select throws_ok(
  format('update public.expense_participants set percentage_basis_points = null where expense_id = %L and position = 3', current_setting('pocky.percent')),
  'PKY15', null, 'A percentage split where someone has no percentage is refused');
select throws_ok(
  format('update public.expense_participants set share_count = null where expense_id = %L and position = 2', current_setting('pocky.shares')),
  'PKY15', null, 'A split by shares where someone has no shares is refused');
select throws_ok(
  format('update public.expense_participants set share_count = 1 where expense_id = %L and position = 1', current_setting('pocky.exact')),
  'PKY15', null, 'Shares on an exact-amount split are refused');
select throws_ok(
  format('update public.expense_participants set percentage_basis_points = 5000 where expense_id = %L', current_setting('pocky.shares')),
  'PKY15', null, 'Percentages on a split by shares are refused');
select throws_ok(
  format($$update public.expenses set split_type = 'SHARES' where id = %L$$, current_setting('pocky.percent')),
  'PKY15', null, 'A percentage split can''t become a split by shares without shares');
select throws_ok(
  format('update public.expense_participants set share_paise = share_paise + 1 where expense_id = %L and position = 1', current_setting('pocky.exact')),
  'PKY15', null, 'Exact amounts that stop adding up to the total are refused');
select throws_ok(
  format($$update public.expenses set split_type = 'EQUAL' where id = %L$$, current_setting('pocky.exact')),
  '23514', null, 'Only the five methods can be stored');
select throws_ok(
  format('update public.expense_participants set percentage_basis_points = 10001 where expense_id = %L and position = 1', current_setting('pocky.percent')),
  '23514', null, 'No single percentage is over 100%');
select throws_ok(
  format('update public.expense_participants set share_count = 0 where expense_id = %L and position = 1', current_setting('pocky.shares')),
  '23514', null, 'Nobody has zero shares');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already: percentages and shares combine
-- ---------------------------------------------------------------------------------------------
set local role service_role;
do $$
begin
  perform set_config('pocky.boat', pg_temp.save('Boat', 9000, 'PERCENTAGE',
    pg_temp.people(array[current_setting('pocky.mgp'), current_setting('pocky.mgu'), current_setting('pocky.ma')], array[2250, 2250, 4500],
                   'percentage_basis_points', array[2500, 2500, 5000]))::text, true);
  perform set_config('pocky.kayak', pg_temp.save('Kayak', 4000, 'SHARES',
    pg_temp.people(array[current_setting('pocky.ma'), current_setting('pocky.mgp'), current_setting('pocky.mgu')], array[1000, 2000, 1000],
                   'share_count', array[1, 2, 1]))::text, true);
end $$;

set local role postgres;
update auth.users set phone = '919500000107' where id = 'e6e00000-0000-4000-8000-000000000010';
select results_eq(
  format($$select p.member_id, p.share_paise, p.percentage_basis_points from public.expense_participants p where p.expense_id = %L order by p.position$$, current_setting('pocky.boat')),
  format($$values (%L::uuid, 4500::bigint, 5000), (%L::uuid, 4500::bigint, 5000)$$, current_setting('pocky.mgu'), current_setting('pocky.ma')),
  'Gita''s invited and own memberships in one percentage split become one, with both percentages added together'
);
select results_eq(
  format($$select p.member_id, p.share_paise, p.share_count from public.expense_participants p where p.expense_id = %L order by p.position$$, current_setting('pocky.kayak')),
  format($$values (%L::uuid, 1000::bigint, 1), (%L::uuid, 3000::bigint, 3)$$, current_setting('pocky.ma'), current_setting('pocky.mgu')),
  '… and in a split by shares, both numbers of shares'
);
select lives_ok('set constraints all immediate', 'Her expenses are still consistent after the move (percentages still make 100%)');
set constraints all deferred;

select * from finish();
rollback;
