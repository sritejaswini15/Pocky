-- Pocky · group expenses (pgTAP). Run with: npm run test:db
--
-- Saving expenses (save_group_expense, which only the server may call, with the allocations the
-- expense splitting engine worked out), the validation the database still enforces, who can read
-- and write expenses, the checks that every expense adds up exactly, and what happens to an
-- invited person's expenses when they join on a membership they already had.
-- Verified phone users are inserted into auth.users. Saves run as the service role (as the
-- create-group-expense Edge Function does) on behalf of a user; reads switch to the authenticated
-- (or anon) role with that user's JWT claims. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(89);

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

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.shares(members, amounts)  [{member_id, share_paise}, …] as the engine sends them
--   pg_temp.save(user, title, total, paid_by, method, participants, items, …)
--                                     save_group_expense for the Goa Trip with a new request id
-- Phase 8: an expense counts once everyone in it has accepted it. pg_temp.approve(expense) records
-- everyone's acceptance of its latest version (members themselves; anyone invited by phone,
-- confirmed by whoever added it), as the app does, and returns the expense.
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
create function pg_temp.save(
  p_user text, p_title text, p_total bigint, p_paid_by text, p_method text, p_participants jsonb,
  p_items jsonb default null, p_category text default 'food', p_date date default current_date,
  p_description text default null, p_request uuid default gen_random_uuid(), p_group text default current_setting('pocky.g')
) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense(p_user::uuid, p_group::uuid, p_request, p_title, p_description, p_category,
                                   p_date, p_paid_by::uuid, p_method, p_total, p_participants, p_items))
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

select set_config('pocky.ua', 'e5e00000-0000-4000-8000-00000000000a', true);
select set_config('pocky.ub', 'e5e00000-0000-4000-8000-00000000000b', true);
select set_config('pocky.uf', 'e5e00000-0000-4000-8000-00000000000f', true);
select set_config('pocky.ud', 'e5e00000-0000-4000-8000-00000000000d', true);

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select') or t in ('public.expenses', 'public.expense_versions'))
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
  and not has_function_privilege('anon', 'public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb)', 'execute'),
  'Signed-out visitors can neither read nor save expenses'
);
select ok(
  has_function_privilege('service_role', 'public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb)', 'execute')
  and not has_function_privilege('public', 'public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb)', 'execute'),
  'Only the server (the service role) saves expenses: signed-in users can''t send allocations of their own'
);
select ok(
  to_regprocedure('public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text)') is null
  and not has_function_privilege('authenticated', 'private.move_member_expenses(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.assert_expense_consistent(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.expense_snapshot(uuid)', 'execute'),
  'Phase 4A''s create_group_expense (which divided expenses in SQL) is gone; the internal helpers are not callable'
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
-- SPLIT: the shares the server calculated, stored as given
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
do $$
begin
  perform set_config('pocky.villa', pg_temp.save(
    current_setting('pocky.ua'), '  Villa   deposit ', 300000, current_setting('pocky.ma'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[100000, 100000, 100000]),
    p_category => 'stay', p_date => date '2026-12-01', p_description => E'Paid at check-in\r\n\r\n\r\nReceipt with Asha ')::text, true);
end $$;
select results_eq(
  format('select title, description, total_amount_paise, category, expense_date, split_type, paid_by, created_by from public.expenses where id = %L', current_setting('pocky.villa')),
  format($$values ('Villa deposit', E'Paid at check-in\n\nReceipt with Asha', 300000::bigint, 'stay', date '2026-12-01', 'SPLIT', %L::uuid, 'e5e00000-0000-4000-8000-00000000000a'::uuid)$$, current_setting('pocky.ma')),
  'An equal split is saved for the user: tidied title and note, total, category, date, method, payer and creator'
);
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.villa')),
  format($$values (%L::uuid, 100000::bigint), (%L::uuid, 100000::bigint), (%L::uuid, 100000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '₹3,000 between three people is stored as ₹1,000 each'
);
do $$
begin
  perform set_config('pocky.cab', pg_temp.save(
    current_setting('pocky.ua'), 'Cab', 10000, current_setting('pocky.ma'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.ma')], array[3333, 3334, 3333]),
    p_category => 'travel')::text, true);
end $$;
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.cab')),
  format($$values (%L::uuid, 3333::bigint), (%L::uuid, 3334::bigint), (%L::uuid, 3333::bigint)$$,
         current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.ma')),
  'The database stores the engine''s shares exactly, in display order (it calculates none itself)'
);
select results_eq(
  format('select version_number, expense_snapshot ->> ''title'', (expense_snapshot ->> ''total_amount_paise'')::bigint, jsonb_array_length(expense_snapshot -> ''participants''), created_by from public.expense_versions where expense_id = %L', current_setting('pocky.cab')),
  $$values (1, 'Cab', 10000::bigint, 3, 'e5e00000-0000-4000-8000-00000000000a'::uuid)$$,
  'Version 1 of the expense is recorded with a full snapshot'
);
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format($$select actor_name, subject_name, details ->> 'title', (details ->> 'amount_paise')::bigint, details ->> 'split_type', (details ->> 'participant_count')::int, details ->> 'expense_id'
             from public.get_group_activity(%L) where kind = 'expense_created' order by id desc limit 1$$, current_setting('pocky.g')),
  format($$values ('Asha', 'Asha', 'Cab', 10000::bigint, 'SPLIT', 3, %L)$$, current_setting('pocky.cab')),
  'The group''s feed gets an "expense added" card naming who added it and who paid'
);

-- The payer doesn't have to take part, and the creator doesn't have to pay or take part.
set local role service_role;
reset request.jwt.claims;
do $$
begin
  perform set_config('pocky.tickets', pg_temp.save(
    current_setting('pocky.ub'), 'Ferry tickets', 50000, current_setting('pocky.mc'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.md')], array[25000, 25000]), p_category => 'travel')::text, true);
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
  perform set_config('pocky.snacks', pg_temp.save(
    current_setting('pocky.ub'), 'Snacks', 2000, current_setting('pocky.me'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.me'), current_setting('pocky.mb')], array[1000, 1000]))::text, true);
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format($$select subject_name, details ->> 'payer_member_id', details ? 'user_id' from public.get_group_activity(%L) where kind = 'expense_created' order by id desc limit 1$$, current_setting('pocky.g')),
  format($$values ('Esha', %L, false)$$, current_setting('pocky.me')),
  'An invited person can pay and take part; the feed names them by the name they were invited under'
);

-- Saving the same request again returns the same expense.
set local role service_role;
reset request.jwt.claims;
do $$
declare v_request uuid := gen_random_uuid();
begin
  perform set_config('pocky.retry1', pg_temp.save(current_setting('pocky.ub'), 'Water', 6000, current_setting('pocky.mb'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.mb')], array[6000]), p_request => v_request)::text, true);
  perform set_config('pocky.retry2', pg_temp.save(current_setting('pocky.ub'), 'Water', 6000, current_setting('pocky.mb'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.mb')], array[6000]), p_request => v_request)::text, true);
end $$;
select ok(
  current_setting('pocky.retry1') = current_setting('pocky.retry2')
  and (select count(*) from public.expenses where title = 'Water') = 1,
  'A retried save (same user and request id) returns the expense already created instead of adding it twice'
);

-- ---------------------------------------------------------------------------------------------
-- DUTCH: item by item
-- ---------------------------------------------------------------------------------------------
do $$
begin
  perform set_config('pocky.dinner', pg_temp.save(
    current_setting('pocky.ua'), 'Dinner at Thalassa', 90000, current_setting('pocky.ma'), 'DUTCH',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[50000, 20000, 20000]),
    format($j$[
      {"name": "Pasta 1", "unit_price_paise": 40000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s", "share_paise": 20000}, {"member_id": "%2$s", "share_paise": 20000}]},
      {"name": "Pasta 2", "unit_price_paise": 40000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s", "share_paise": 20000}, {"member_id": "%3$s", "share_paise": 20000}]},
      {"name": " Coke ", "unit_price_paise": 10000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s", "units": null, "share_paise": 10000}]}
    ]$j$, current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'))::jsonb)::text, true);
end $$;
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.dinner')),
  format($$values (%L::uuid, 50000::bigint), (%L::uuid, 20000::bigint), (%L::uuid, 20000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'Dutch: each person''s share is stored (A ₹500, B ₹200, C ₹200)'
);
select results_eq(
  format('select position, name, unit_price_paise, quantity, amount_paise, split_method from public.expense_items where expense_id = %L order by position', current_setting('pocky.dinner')),
  $$values (1::smallint, 'Pasta 1', 40000::bigint, 1, 40000::bigint, 'equal'), (2::smallint, 'Pasta 2', 40000::bigint, 1, 40000::bigint, 'equal'), (3::smallint, 'Coke', 10000::bigint, 1, 10000::bigint, 'equal')$$,
  '… with the items in bill order, their tidied names, prices and quantities'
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
  perform set_config('pocky.bar', pg_temp.save(
    current_setting('pocky.ua'), 'Beach bar', 105000, current_setting('pocky.mb'), 'DUTCH',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.md')], array[45000, 30000, 15000, 15000]),
    format($j$[
      {"name": "Beer", "unit_price_paise": 15000, "quantity": 3, "split": "units", "consumers": [{"member_id": "%1$s", "units": 2, "share_paise": 30000}, {"member_id": "%2$s", "units": 1, "share_paise": 15000}]},
      {"name": "Pizza", "unit_price_paise": 30000, "quantity": 2, "split": "equal", "consumers": [{"member_id": "%1$s", "share_paise": 15000}, {"member_id": "%2$s", "share_paise": 15000}, {"member_id": "%3$s", "share_paise": 15000}, {"member_id": "%4$s", "share_paise": 15000}]}
    ]$j$, current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.md'))::jsonb,
    p_category => 'fun')::text, true);
end $$;
select results_eq(
  format($$select i.name, c.units, c.share_paise
             from public.expense_item_consumers c join public.expense_items i on i.id = c.item_id
             join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
            where c.expense_id = %L and i.name = 'Beer' order by p.position$$, current_setting('pocky.bar')),
  $$values ('Beer', 2, 30000::bigint), ('Beer', 1, 15000::bigint)$$,
  'By quantity: the units each person had are stored with what they cost'
);
select results_eq(
  format('select share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.bar')),
  $$values (45000::bigint), (30000::bigint), (15000::bigint), (15000::bigint)$$,
  '… and each person''s share is the sum of their items'
);

-- Leftover paise spread across items: three ₹1 chais between three people.
do $$
begin
  perform set_config('pocky.chai', pg_temp.save(
    current_setting('pocky.ua'), 'Chai', 300, current_setting('pocky.mc'), 'DUTCH',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[100, 100, 100]),
    (select jsonb_agg(jsonb_build_object('name', 'Chai ' || n, 'unit_price_paise', 100, 'quantity', 1, 'split', 'equal',
                                         'consumers', jsonb_build_array(
                                           jsonb_build_object('member_id', current_setting('pocky.ma'), 'share_paise', case n when 1 then 34 else 33 end),
                                           jsonb_build_object('member_id', current_setting('pocky.mb'), 'share_paise', case n when 2 then 34 else 33 end),
                                           jsonb_build_object('member_id', current_setting('pocky.mc'), 'share_paise', case n when 3 then 34 else 33 end)))
                      order by n)
       from generate_series(1, 3) as n))::text, true);
end $$;
select results_eq(
  format($$select i.position, array_agg(c.share_paise order by p.position)
             from public.expense_item_consumers c join public.expense_items i on i.id = c.item_id
             join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
            where c.expense_id = %L group by i.position order by i.position$$, current_setting('pocky.chai')),
  $$values (1::smallint, array[34, 33, 33]::bigint[]), (2::smallint, array[33, 34, 33]::bigint[]), (3::smallint, array[33, 33, 34]::bigint[])$$,
  'Each item''s shares are stored exactly as calculated, leftover paisa and all'
);

-- ---------------------------------------------------------------------------------------------
-- Validation: nothing invalid, incomplete or inconsistent is saved, whoever calls
-- ---------------------------------------------------------------------------------------------
do $$ begin perform set_config('pocky.count', (select count(*) from public.expenses)::text, true); end $$;

select throws_ok($$select pg_temp.save(null, 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '42501', null, 'There must be a user the expense is saved for');
select throws_ok($$select pg_temp.save('e5e00000-0000-4000-8000-0000000000ee', 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '42501', null, '… a real one');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]), p_request => null)$$,
  '22023', null, 'A request id is required');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 0, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[0]))$$,
  '22023', null, 'The amount must be positive');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', -500, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[-500]))$$,
  '22023', null, 'A negative amount is refused');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 10000000001, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[10000000001]))$$,
  '22023', null, 'Amounts above ₹10 crore are refused');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', '[]')$$,
  '22023', null, 'At least one participant is required');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.mb'), current_setting('pocky.mb')], array[500, 500]))$$,
  '22023', null, 'A participant can''t be in the split twice');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mf')], array[500, 500]))$$,
  'PKY14', null, 'Participants must belong to the group');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.mf'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  'PKY14', null, 'The payer must belong to the group');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, null, 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  'PKY14', null, 'Someone must have paid');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), '   ', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '22023', null, 'A title is required');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]), p_category => 'snacks')$$,
  '22023', null, 'The category must be one of Pocky''s categories');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]), p_date => current_date + 5)$$,
  '22023', null, 'An expense can''t be dated in the future');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'PERCENT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '22023', null, 'Only the Split and Dutch methods exist');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Gum', 2, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[1, 1, 0]))$$,
  '22023', null, 'Every share is at least one paisa');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', ('[{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 999.5}, {"member_id": "' || current_setting('pocky.mb') || '", "share_paise": 0.5}]')::jsonb)$$,
  '22023', null, 'Shares are whole paise, never fractions');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[500, 501]))$$,
  'PKY15', null, 'Shares that don''t add up to the total are refused, even from the server');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'A Split expense has no items');

-- Dutch items.
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]), '[]')$$,
  '22023', null, 'A Dutch expense needs items');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": []}]')::jsonb)$$,
  '22023', null, 'Every item needs at least one person who had it');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.mb') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'Only participants of the expense can have its items');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 500}, {"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 500}]}]')::jsonb)$$,
  '22023', null, 'Nobody is on an item twice');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": " ", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'Items need a name');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 0, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'Items need a price above zero');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 999.5, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'Prices are whole paise, never fractions');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 0, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  '22023', null, 'Items need a quantity of at least one');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 2000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[2000]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 2, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "units": 2, "share_paise": 2000}]}]')::jsonb)$$,
  '22023', null, 'An item shared equally has no units');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 3000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[1500, 1500]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 3, "split": "units", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "units": 1, "share_paise": 1500}, {"member_id": "' || current_setting('pocky.mb') || '", "units": 1, "share_paise": 1500}]}]')::jsonb)$$,
  'PKY15', null, 'By quantity, the units people had must add up to the item''s quantity');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 2000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[1500, 500]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 2, "split": "units", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "units": 1, "share_paise": 1500}, {"member_id": "' || current_setting('pocky.mb') || '", "units": 1, "share_paise": 500}]}]')::jsonb)$$,
  'PKY15', null, 'By quantity, everyone pays exactly unit price × their units');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[600, 400]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 500}, {"member_id": "' || current_setting('pocky.mb') || '", "share_paise": 500}]}]')::jsonb)$$,
  'PKY15', null, 'A person''s share must be what their items come to');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[501, 500]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 501}, {"member_id": "' || current_setting('pocky.mb') || '", "share_paise": 500}]}]')::jsonb)$$,
  'PKY15', null, 'An item''s shares must add up to its amount');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1500, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma')], array[1500]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1500}]}]')::jsonb)$$,
  'PKY15', null, 'The items must add up to the expense''s total: never adjusted to fit');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'DUTCH', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[1000, 1]),
                                        ('[{"name": "Dosa", "unit_price_paise": 1000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "' || current_setting('pocky.ma') || '", "share_paise": 1000}]}]')::jsonb)$$,
  'PKY15', null, 'Everyone in a Dutch expense must have had something');
select is((select count(*) from public.expenses)::text, current_setting('pocky.count'),
  'None of the refused expenses was saved, not even in part');

-- ---------------------------------------------------------------------------------------------
-- Who can add expenses
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.save(current_setting('pocky.uf'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '42501', null, 'Outsiders can''t add expenses to a group');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(format('select public.leave_group(%L)', current_setting('pocky.g')),
  'PKY01', null, 'Dev owes money for the expenses he is in (Phase 5A ledger), so he can''t leave yet');
-- Settling up is a later phase: mark him as left directly, to see what someone who left can do.
set local role postgres;
update public.group_members set status = 'left', left_at = now() where id = current_setting('pocky.md')::uuid;
set local role service_role;
reset request.jwt.claims;
select throws_ok($$select pg_temp.save(current_setting('pocky.ud'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '42501', null, 'Someone who left can''t add expenses any more');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.md')], array[500, 500]))$$,
  'PKY14', null, 'Someone who left can''t be put in a new expense');
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.md'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  'PKY14', null, '… or as who paid');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  '42501', null, 'A signed-in member can''t call save_group_expense directly, even for themselves');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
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
select lives_ok('set constraints all immediate', 'Every expense saved adds up: the commit-time checks pass');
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
end $$;
set local role service_role;
reset request.jwt.claims;
do $$
begin
  perform set_config('pocky.boat', pg_temp.save(
    current_setting('pocky.ua'), 'Boat', 9000, current_setting('pocky.mgp'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.mgp'), current_setting('pocky.mgu'), current_setting('pocky.ma')], array[3000, 3000, 3000]),
    p_category => 'fun')::text, true);
  perform set_config('pocky.cafe', pg_temp.save(
    current_setting('pocky.ua'), 'Cafe', 5500, current_setting('pocky.ma'), 'DUTCH',
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mgp'), current_setting('pocky.mgu')], array[1000, 2500, 2000]),
    format($j$[
      {"name": "Cake", "unit_price_paise": 3000, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%1$s", "share_paise": 1000}, {"member_id": "%2$s", "share_paise": 1000}, {"member_id": "%3$s", "share_paise": 1000}]},
      {"name": "Tea", "unit_price_paise": 1000, "quantity": 2, "split": "units", "consumers": [{"member_id": "%2$s", "units": 1, "share_paise": 1000}, {"member_id": "%3$s", "units": 1, "share_paise": 1000}]},
      {"name": "Water", "unit_price_paise": 500, "quantity": 1, "split": "equal", "consumers": [{"member_id": "%2$s", "share_paise": 500}]}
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
-- Archived groups are read-only; a group with outstanding balances stays; a settled one can go
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.set_group_archived(current_setting('pocky.g')::uuid, true);
set local role service_role;
reset request.jwt.claims;
select throws_ok($$select pg_temp.save(current_setting('pocky.ua'), 'Lunch', 1000, current_setting('pocky.ma'), 'SPLIT', pg_temp.shares(array[current_setting('pocky.ma')], array[1000]))$$,
  'PKY03', null, 'Expenses can''t be added to an archived group');
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.set_group_archived(current_setting('pocky.g')::uuid, false);

select throws_ok(format('select public.delete_group(%L)', current_setting('pocky.g')),
  'PKY01', null, 'A group whose expenses leave people owing each other can''t be deleted (Phase 5A ledger)');

-- Farid's flat: an expense Farid paid only for himself leaves nobody owing anything.
set local role service_role;
do $$
begin
  perform set_config('pocky.rent', pg_temp.save(
    current_setting('pocky.uf'), 'Rent', 1500000, current_setting('pocky.mf'), 'SPLIT',
    pg_temp.shares(array[current_setting('pocky.mf')], array[1500000]), p_category => 'bills', p_group => current_setting('pocky.fg'))::text, true);
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"e5e00000-0000-4000-8000-00000000000f","role":"authenticated"}';
select lives_ok(format('select public.delete_group(%L)', current_setting('pocky.fg')), 'An admin can delete a settled group that has expenses');
set local role postgres;
select ok(
  not exists (select 1 from public.expenses where group_id = current_setting('pocky.fg')::uuid)
  and not exists (select 1 from public.expense_participants where group_id = current_setting('pocky.fg')::uuid)
  and not exists (select 1 from public.expense_versions where group_id = current_setting('pocky.fg')::uuid)
  and not exists (select 1 from public.journal_entries where group_id = current_setting('pocky.fg')::uuid)
  and not exists (select 1 from public.postings where group_id = current_setting('pocky.fg')::uuid)
  and not exists (select 1 from public.accounts where group_id = current_setting('pocky.fg')::uuid),
  '… and its expenses and books go with it'
);
select lives_ok('set constraints all immediate', '… without upsetting the commit-time checks');

select * from finish();
rollback;
