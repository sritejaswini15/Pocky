-- Pocky · group expenses (pgTAP). Run with: npm run test:db
--
-- Creating expenses with SPLIT (equal shares) and DUTCH (item by item), the validation the
-- database enforces, who can read and write expenses, the commit-time consistency checks, and
-- what happens to an invited person's expenses when they join on a membership they already had.
-- Same approach as the other group tests: verified phone users are inserted into auth.users, and
-- each "request" switches to the authenticated (or anon) role with that user's JWT claims.
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(75);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin of Goa Trip), Bilal, Chitra, Dev (leaves later), Esha's number (invited,
-- never signs up), Farid (an outsider with his own group), Gita (invited by one number, joins with
-- another, then verifies the first)
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('e5e00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000001', now(), '{"provider":"phone"}', now(), now()),
  ('e5e00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000002', now(), '{"provider":"phone"}', now(), now()),
  ('e5e00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000003', now(), '{"provider":"phone"}', now(), now()),
  ('e5e00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000004', now(), '{"provider":"phone"}', now(), now()),
  ('e5e00000-0000-4000-8000-00000000000f', 'authenticated', 'authenticated', '919500000006', now(), '{"provider":"phone"}', now(), now()),
  ('e5e00000-0000-4000-8000-000000000010', 'authenticated', 'authenticated', '919500000008', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', avatar_emoji = '🦊', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', avatar_emoji = '🐼', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', avatar_emoji = '🌼', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', avatar_emoji = '🐯', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Farid', avatar_emoji = '🐸', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-00000000000f';
update public.profiles set full_name = 'Gita', avatar_emoji = '🦋', onboarding_completed = true where id = 'e5e00000-0000-4000-8000-000000000010';

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select') or t = 'public.expenses')
     from unnest(array['public.expenses', 'public.expense_participants', 'public.expense_items',
                       'public.expense_item_consumers', 'public.expense_versions']) as t)
  and not (select bool_or(has_table_privilege('authenticated', t, p))
             from unnest(array['public.expenses', 'public.expense_participants', 'public.expense_items',
                               'public.expense_item_consumers', 'public.expense_versions']) as t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) as p),
  'Signed-in users may read expenses but never write them directly'
);
select ok(
  has_column_privilege('authenticated', 'public.expenses', 'title', 'select')
  and has_column_privilege('authenticated', 'public.expenses', 'total_amount_paise', 'select')
  and has_column_privilege('authenticated', 'public.expenses', 'paid_by', 'select')
  and not has_column_privilege('authenticated', 'public.expenses', 'creation_request_id', 'select'),
  'An expense''s details are readable, its creator''s retry key is not'
);
select ok(
  not (select bool_or(has_table_privilege('anon', t, 'select'))
         from unnest(array['public.expenses', 'public.expense_participants', 'public.expense_items',
                           'public.expense_item_consumers', 'public.expense_versions']) as t)
  and not has_function_privilege('anon', 'public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text)', 'execute'),
  'Signed-out visitors can neither read nor add expenses'
);
select ok(
  has_function_privilege('authenticated', 'public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text)', 'execute')
  and not has_function_privilege('authenticated', 'private.move_member_expenses(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.assert_expense_consistent(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.expense_snapshot(uuid)', 'execute'),
  'Members add expenses through create_group_expense; the internal helpers are not callable'
);

-- ---------------------------------------------------------------------------------------------
-- Goa Trip: Asha (admin), Bilal, Chitra, Dev, and Esha invited by phone. Farid has his own group.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000002'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000003'))::text, true);
  perform set_config('pocky.md', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000004'))::text, true);
  perform set_config('pocky.me', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000005', 'Esha'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'e5e00000-0000-4000-8000-00000000000a')::text, true);
end $$;

set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000f","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.fg', public.create_group('Farid''s flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.mf', (select member_id from public.get_group_members(current_setting('pocky.fg')::uuid))::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- SPLIT: equal shares
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.villa', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), '  Villa   deposit ', 300000, 'stay', date '2026-12-01',
    current_setting('pocky.ma')::uuid, 'SPLIT',
    array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')]::uuid[],
    null, E'Paid at check-in\r\n\r\n\r\nReceipt with Asha ')::text, true);
end $$;

select results_eq(
  format('select title, description, total_amount_paise, category, expense_date, split_type, paid_by, created_by from public.expenses where id = %L', current_setting('pocky.villa')),
  format($$values ('Villa deposit', E'Paid at check-in\n\nReceipt with Asha', 300000::bigint, 'stay', date '2026-12-01', 'SPLIT', %L::uuid, 'e5e00000-0000-4000-8000-00000000000a'::uuid)$$, current_setting('pocky.ma')),
  'A member adds an equal split: tidied title and note, total, category, date, method, payer and creator are stored'
);
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.villa')),
  format($$values (%L::uuid, 100000::bigint), (%L::uuid, 100000::bigint), (%L::uuid, 100000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '₹3,000 between three people is ₹1,000 each'
);
do $$
begin
  perform set_config('pocky.cab', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Cab', 10000, 'travel', current_date,
    current_setting('pocky.ma')::uuid, 'SPLIT',
    array[current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.ma')]::uuid[])::text, true);
end $$;
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.cab')),
  format($$values (%L::uuid, 3334::bigint), (%L::uuid, 3333::bigint), (%L::uuid, 3333::bigint)$$,
         current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.ma')),
  '₹100 between three: the leftover paisa goes to the first in the split, and the shares add up exactly'
);
select results_eq(
  format('select version_number, expense_snapshot ->> ''title'', (expense_snapshot ->> ''total_amount_paise'')::bigint, jsonb_array_length(expense_snapshot -> ''participants''), created_by from public.expense_versions where expense_id = %L', current_setting('pocky.cab')),
  $$values (1, 'Cab', 10000::bigint, 3, 'e5e00000-0000-4000-8000-00000000000a'::uuid)$$,
  'Version 1 of the expense is recorded with a full snapshot'
);
select results_eq(
  format($$select actor_name, subject_name, details ->> 'title', (details ->> 'amount_paise')::bigint, details ->> 'split_type', (details ->> 'participant_count')::int, details ->> 'expense_id'
             from public.get_group_activity(%L) where kind = 'expense_created' order by id desc limit 1$$, current_setting('pocky.g')),
  format($$values ('Asha', 'Asha', 'Cab', 10000::bigint, 'SPLIT', 3, %L)$$, current_setting('pocky.cab')),
  'The group''s feed gets an "expense added" card naming who added it and who paid'
);

-- The payer doesn't have to take part, and the creator doesn't have to pay or take part.
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.tickets', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Ferry tickets', 50000, 'travel', current_date,
    current_setting('pocky.mc')::uuid, 'SPLIT',
    array[current_setting('pocky.ma'), current_setting('pocky.md')]::uuid[])::text, true);
end $$;
select results_eq(
  format($$select e.created_by, e.paid_by, array_agg(p.member_id order by p.position)
             from public.expenses e join public.expense_participants p on p.expense_id = e.id
            where e.id = %L group by e.id$$, current_setting('pocky.tickets')),
  format($$values ('e5e00000-0000-4000-8000-00000000000b'::uuid, %L::uuid, array[%L, %L]::uuid[])$$,
         current_setting('pocky.mc'), current_setting('pocky.ma'), current_setting('pocky.md')),
  'Bilal records what Chitra paid for Asha and Dev: payer, creator and participants are independent'
);

-- Someone invited by phone (not on Pocky yet) can pay and take part.
do $$
begin
  perform set_config('pocky.snacks', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Snacks', 2000, 'food', current_date,
    current_setting('pocky.me')::uuid, 'SPLIT',
    array[current_setting('pocky.me'), current_setting('pocky.mb')]::uuid[])::text, true);
end $$;
select results_eq(
  format($$select subject_name, details ->> 'payer_member_id', details ? 'user_id' from public.get_group_activity(%L) where kind = 'expense_created' order by id desc limit 1$$, current_setting('pocky.g')),
  format($$values ('Esha', %L, false)$$, current_setting('pocky.me')),
  'An invited person can pay and take part; the feed names them by the name they were invited under'
);

-- Saving the same request again returns the same expense.
do $$
declare v_request uuid := gen_random_uuid();
begin
  perform set_config('pocky.retry1', public.create_group_expense(current_setting('pocky.g')::uuid, v_request, 'Water', 6000, 'food', current_date,
    current_setting('pocky.mb')::uuid, 'SPLIT', array[current_setting('pocky.mb')]::uuid[])::text, true);
  perform set_config('pocky.retry2', public.create_group_expense(current_setting('pocky.g')::uuid, v_request, 'Water', 6000, 'food', current_date,
    current_setting('pocky.mb')::uuid, 'SPLIT', array[current_setting('pocky.mb')]::uuid[])::text, true);
end $$;
select ok(
  current_setting('pocky.retry1') = current_setting('pocky.retry2')
  and (select count(*) from public.expenses where title = 'Water') = 1,
  'A retried save (same request id) returns the expense already created instead of adding it twice'
);

-- ---------------------------------------------------------------------------------------------
-- DUTCH: item by item
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.dinner', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Dinner at Thalassa', 90000, 'food', current_date,
    current_setting('pocky.ma')::uuid, 'DUTCH',
    array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')]::uuid[],
    format($j$[
      {"name": "Pasta 1", "unit_price_paise": 40000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s"}, {"member_id": "%2$s"}]},
      {"name": "Pasta 2", "unit_price_paise": 40000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s"}, {"member_id": "%3$s"}]},
      {"name": " Coke ", "unit_price_paise": 10000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s", "units": null}]}
    ]$j$, current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'))::jsonb)::text, true);
end $$;
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.dinner')),
  format($$values (%L::uuid, 50000::bigint), (%L::uuid, 20000::bigint), (%L::uuid, 20000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'Dutch: each item is divided between only the people who had it (A ₹500, B ₹200, C ₹200)'
);
select results_eq(
  format('select position, name, unit_price_paise, quantity, amount_paise, split_method from public.expense_items where expense_id = %L order by position', current_setting('pocky.dinner')),
  $$values (1::smallint, 'Pasta 1', 40000::bigint, 1, 40000::bigint, 'equal'), (2::smallint, 'Pasta 2', 40000::bigint, 1, 40000::bigint, 'equal'), (3::smallint, 'Coke', 10000::bigint, 1, 10000::bigint, 'equal')$$,
  'The items are stored in bill order with their tidied names, prices and quantities'
);
select results_eq(
  format($$select i.name, c.member_id, c.units, c.share_paise
             from public.expense_item_consumers c join public.expense_items i on i.id = c.item_id
             join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
            where c.expense_id = %L order by i.position, p.position$$, current_setting('pocky.dinner')),
  format($$values ('Pasta 1', %1$L::uuid, null::int, 20000::bigint), ('Pasta 1', %2$L::uuid, null::int, 20000::bigint),
                  ('Pasta 2', %1$L::uuid, null::int, 20000::bigint), ('Pasta 2', %3$L::uuid, null::int, 20000::bigint),
                  ('Coke', %1$L::uuid, null::int, 10000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '… and who had each item, with their share of it'
);
select results_eq(
  format($$select jsonb_array_length(expense_snapshot -> 'items'), expense_snapshot #>> '{items,2,name}', jsonb_array_length(expense_snapshot #> '{items,0,consumers}')
             from public.expense_versions where expense_id = %L$$, current_setting('pocky.dinner')),
  $$values (3, 'Coke', 2)$$,
  'The version snapshot includes the items and who had them'
);

-- By quantity: three beers, Asha had two and Bilal one; two pizzas shared by four.
do $$
begin
  perform set_config('pocky.bar', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Beach bar', 105000, 'fun', current_date,
    current_setting('pocky.mb')::uuid, 'DUTCH',
    array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.md')]::uuid[],
    format($j$[
      {"name": "Beer", "unit_price_paise": 15000, "quantity": 3, "split": "units", "consumers": [{"member_id": "%1$s", "units": 2}, {"member_id": "%2$s", "units": 1}]},
      {"name": "Pizza", "unit_price_paise": 30000, "quantity": 2, "split": "equal", "consumers": [{"member_id": "%1$s"}, {"member_id": "%2$s"}, {"member_id": "%3$s"}, {"member_id": "%4$s"}]}
    ]$j$, current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.md'))::jsonb)::text, true);
end $$;
select results_eq(
  format($$select i.name, c.units, c.share_paise
             from public.expense_item_consumers c join public.expense_items i on i.id = c.item_id
             join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
            where c.expense_id = %L and i.name = 'Beer' order by p.position$$, current_setting('pocky.bar')),
  $$values ('Beer', 2, 30000::bigint), ('Beer', 1, 15000::bigint)$$,
  'By quantity: each person pays for the units they had (2 × ₹150 and 1 × ₹150)'
);
select results_eq(
  format('select share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.bar')),
  $$values (45000::bigint), (30000::bigint), (15000::bigint), (15000::bigint)$$,
  '… and a quantity shared equally splits its whole amount (2 pizzas between 4 is ₹150 each)'
);

-- Leftover paise are spread across items, not always given to the same person.
do $$
begin
  perform set_config('pocky.chai', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Chai', 300, 'food', current_date,
    current_setting('pocky.mc')::uuid, 'DUTCH',
    array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')]::uuid[],
    (select jsonb_agg(jsonb_build_object('name', 'Chai ' || n, 'unit_price_paise', 100, 'quantity', 1, 'split', 'equal',
                                         'consumers', jsonb_build_array(jsonb_build_object('member_id', current_setting('pocky.ma')),
                                                                        jsonb_build_object('member_id', current_setting('pocky.mb')),
                                                                        jsonb_build_object('member_id', current_setting('pocky.mc')))))
       from generate_series(1, 3) as n))::text, true);
end $$;
select results_eq(
  format('select share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.chai')),
  $$values (100::bigint), (100::bigint), (100::bigint)$$,
  'Three ₹1 chais between three: each item''s leftover paisa goes to someone new, so everyone pays exactly ₹1'
);

-- ---------------------------------------------------------------------------------------------
-- Validation: nothing invalid or incomplete is saved
-- ---------------------------------------------------------------------------------------------
do $$ begin perform set_config('pocky.count', (select count(*) from public.expenses)::text, true); end $$;

select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 0, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'The amount must be positive');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', -500, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'A negative amount is refused');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 10000000001, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Amounts above ₹10 crore are refused');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma')),
  '22023', null, 'At least one participant is required');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L, %L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mb')),
  '22023', null, 'A participant can''t be in the split twice');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L, %L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mf')),
  'PKY14', null, 'Participants must belong to the group');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.mf'), current_setting('pocky.ma')),
  'PKY14', null, 'The payer must belong to the group');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, null, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma')),
  'PKY14', null, 'Someone must have paid');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), '   ', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'A title is required');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'snacks', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'The category must be one of Pocky''s categories');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date + 5, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'An expense can''t be dated in the future');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'EVEN', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Only the Split and Dutch methods exist');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Gum', 2, 'food', current_date, %L, 'SPLIT', array[%L, %L, %L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '22023', null, 'An amount smaller than one paisa each can''t be split');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'A Split expense has no items');

-- Dutch items.
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[], '[]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'A Dutch expense needs items');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": []}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Every item needs at least one person who had it');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  '22023', null, 'Only participants of the expense can have its items');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": " ", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Items need a name');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 0, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Items need a price above zero');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 999.5, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Prices are whole paise, never fractions');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 0, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'Items need a quantity of at least one');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 3000, 'food', current_date, %L, 'DUTCH', array[%L, %L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 3, "split": "units", "consumers": [{"member_id": "%s", "units": 1}, {"member_id": "%s", "units": 1}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  '22023', null, 'By quantity, the units people had must add up to the item''s quantity');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 2000, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 2, "split": "equal", "consumers": [{"member_id": "%s", "units": 2}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'An item shared equally has no units');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1500, 'food', current_date, %L, 'DUTCH', array[%L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  'PKY15', null, 'The items must add up to the expense''s total');
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'DUTCH', array[%L, %L]::uuid[],
                                              '[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%s"}]}]')$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.ma')),
  '22023', null, 'Everyone in a Dutch expense must have had something');
select is((select count(*) from public.expenses)::text, current_setting('pocky.count'),
  'None of the refused expenses was saved, not even in part');

-- ---------------------------------------------------------------------------------------------
-- Who can add expenses
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000f","role":"authenticated"}';
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '42501', null, 'Outsiders can''t add expenses to a group');

set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select public.leave_group(current_setting('pocky.g')::uuid);
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '42501', null, 'Someone who left can''t add expenses any more');

set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L, %L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.md')),
  'PKY14', null, 'Someone who left can''t be put in a new expense');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '42501', null, 'Signed-out visitors can''t add expenses');
set local role authenticated;

-- ---------------------------------------------------------------------------------------------
-- Who can read expenses
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  'select title from public.expenses order by title',
  $$values ('Beach bar'), ('Cab'), ('Chai'), ('Dinner at Thalassa'), ('Ferry tickets'), ('Snacks'), ('Villa deposit'), ('Water')$$,
  'A member reads all of their group''s expenses'
);
select ok(
  (select count(*) from public.expense_participants) = 21
  and (select count(*) from public.expense_items) = 8
  and (select count(*) from public.expense_item_consumers) = 20
  and (select count(*) from public.expense_versions) = 8,
  '… with their participants, items, who had them, and their history'
);
select throws_ok('select creation_request_id from public.expenses', '42501', null,
  'Members can''t read the creators'' retry keys');
select throws_ok(
  format($$insert into public.expenses (group_id, paid_by, title, total_amount_paise, category, expense_date, split_type)
           values (%L, %L, 'Sneaky', 100, 'food', current_date, 'SPLIT')$$, current_setting('pocky.g'), current_setting('pocky.mb')),
  '42501', null, 'Members can''t insert expenses directly');
select throws_ok(
  format('update public.expense_participants set share_paise = 1 where expense_id = %L', current_setting('pocky.villa')),
  '42501', null, 'Members can''t change shares directly');
select throws_ok(
  format('delete from public.expense_items where expense_id = %L', current_setting('pocky.dinner')),
  '42501', null, 'Members can''t delete items directly');

set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000f","role":"authenticated"}';
select ok(
  not exists (select 1 from public.expenses) and not exists (select 1 from public.expense_participants)
  and not exists (select 1 from public.expense_items) and not exists (select 1 from public.expense_item_consumers)
  and not exists (select 1 from public.expense_versions),
  'Outsiders see none of the group''s expenses'
);
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select ok(
  not exists (select 1 from public.expenses) and not exists (select 1 from public.expense_participants),
  'Someone who left no longer sees the group''s expenses, even ones they were in'
);

set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format('select total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (563300::bigint, 400000::bigint)$$,
  'The group lists its total spending and what the caller paid'
);
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format('select total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (563300::bigint, 111000::bigint)$$,
  '… for each member'
);

-- ---------------------------------------------------------------------------------------------
-- Every expense adds up exactly, whoever writes (deferred checks at commit)
-- ---------------------------------------------------------------------------------------------
set local role postgres;
select ok(
  (select count(*) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'group' and private) = 8
  and (select bool_and(payload - 'id' = '{}'::jsonb) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'group'),
  'Each new expense signals "group" (spending changed) on the group''s private channel, with no data'
);
select lives_ok('set constraints all immediate', 'Every expense created adds up: the commit-time checks pass');
select throws_ok(
  format('update public.expense_participants set share_paise = share_paise + 1 where expense_id = %L and position = 1', current_setting('pocky.villa')),
  'PKY15', null, 'Shares that don''t add up to the total are refused, even from Studio');
select throws_ok(
  format('update public.expense_item_consumers set share_paise = share_paise - 1 where expense_id = %L and units = 2', current_setting('pocky.bar')),
  'PKY15', null, 'Item shares that don''t add up are refused');
select throws_ok(
  format($$delete from public.expense_items where expense_id = %L and name = 'Coke'$$, current_setting('pocky.dinner')),
  'PKY15', null, 'Removing an item without changing the total is refused');
select throws_ok(
  format($$update public.expenses set split_type = 'DUTCH' where id = %L$$, current_setting('pocky.villa')),
  'PKY15', null, 'A Split expense can''t turn into a Dutch one without items');
select throws_ok(
  format('update public.expenses set paid_by = %L where id = %L', current_setting('pocky.mf'), current_setting('pocky.villa')),
  '23503', null, 'The payer is always a member of the expense''s own group (foreign key)');
select throws_ok(
  format($$insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise)
           values (%L, %L, %L, 9, 1)$$, current_setting('pocky.villa'), current_setting('pocky.g'), current_setting('pocky.mf')),
  '23503', null, 'So is every participant');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already: their expenses move to it
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  -- Gita is invited by one number, and added (she's on Pocky) by another.
  perform set_config('pocky.mgp', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000007', 'Gita (old number)'))::text, true);
  perform set_config('pocky.mgu', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000008'))::text, true);
  perform set_config('pocky.boat', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Boat', 9000, 'fun', current_date,
    current_setting('pocky.mgp')::uuid, 'SPLIT',
    array[current_setting('pocky.mgp'), current_setting('pocky.mgu'), current_setting('pocky.ma')]::uuid[])::text, true);
  perform set_config('pocky.cafe', public.create_group_expense(
    current_setting('pocky.g')::uuid, gen_random_uuid(), 'Cafe', 5500, 'food', current_date,
    current_setting('pocky.ma')::uuid, 'DUTCH',
    array[current_setting('pocky.ma'), current_setting('pocky.mgp'), current_setting('pocky.mgu')]::uuid[],
    format($j$[
      {"name": "Cake", "unit_price_paise": 3000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s"}, {"member_id": "%2$s"}, {"member_id": "%3$s"}]},
      {"name": "Tea", "unit_price_paise": 1000, "quantity": 2, "split": "units", "consumers": [{"member_id": "%2$s", "units": 1}, {"member_id": "%3$s", "units": 1}]},
      {"name": "Water", "unit_price_paise": 500, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%2$s"}]}
    ]$j$, current_setting('pocky.ma'), current_setting('pocky.mgp'), current_setting('pocky.mgu'))::jsonb)::text, true);
end $$;

-- Gita verifies her old number: the invitation closes and she keeps her own membership.
set local role postgres;
update auth.users set phone = '919500000007' where id = 'e5e00000-0000-4000-8000-000000000010';
select results_eq(
  format('select status, user_id is null from public.group_members where id = %L', current_setting('pocky.mgp')),
  $$values ('removed', true)$$,
  'Verifying the invited number closes the invitation (Gita keeps her own membership)'
);
select results_eq(
  format($$select e.paid_by, array_agg(p.member_id order by p.position), array_agg(p.share_paise order by p.position)
             from public.expenses e join public.expense_participants p on p.expense_id = e.id where e.id = %L group by e.id$$, current_setting('pocky.boat')),
  format($$values (%L::uuid, array[%L, %L]::uuid[], array[6000, 3000]::bigint[])$$,
         current_setting('pocky.mgu'), current_setting('pocky.mgu'), current_setting('pocky.ma')),
  'What she paid and shared while invited is now on her membership, with both shares added together'
);
select results_eq(
  format($$select i.name, c.member_id, c.units, c.share_paise
             from public.expense_item_consumers c join public.expense_items i on i.id = c.item_id
             join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
            where c.expense_id = %L order by i.position, p.position$$, current_setting('pocky.cafe')),
  format($$values ('Cake', %1$L::uuid, null::int, 1000::bigint), ('Cake', %2$L::uuid, null::int, 2000::bigint),
                  ('Tea', %2$L::uuid, 2, 2000::bigint), ('Water', %2$L::uuid, null::int, 500::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mgu')),
  '… item by item too: shared items and units are combined, the rest moves across'
);
select lives_ok('set constraints all immediate', 'Her expenses still add up exactly after the move');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Archived groups are read-only; deleting a group deletes its expenses
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.set_group_archived(current_setting('pocky.g')::uuid, true);
select throws_ok(
  format($$select public.create_group_expense(%L, gen_random_uuid(), 'Lunch', 1000, 'food', current_date, %L, 'SPLIT', array[%L]::uuid[])$$,
         current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  'PKY03', null, 'Expenses can''t be added to an archived group');
select public.set_group_archived(current_setting('pocky.g')::uuid, false);

select lives_ok(format('select public.delete_group(%L)', current_setting('pocky.g')), 'An admin can delete a group with expenses');
set local role postgres;
select ok(
  not exists (select 1 from public.expenses where group_id = current_setting('pocky.g')::uuid)
  and not exists (select 1 from public.expense_participants where group_id = current_setting('pocky.g')::uuid)
  and not exists (select 1 from public.expense_items where group_id = current_setting('pocky.g')::uuid)
  and not exists (select 1 from public.expense_versions where group_id = current_setting('pocky.g')::uuid),
  '… and its expenses go with it'
);
select lives_ok('set constraints all immediate', '… without upsetting the commit-time checks');

select * from finish();
rollback;
