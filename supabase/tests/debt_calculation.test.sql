-- Pocky · debt calculation and who owes whom (pgTAP). Run with: npm run test:db
--
-- Phase 6A: list_my_group_balances, which gives the app every member's balance (the sum of their
-- postings) in each of your groups, so it can work out each group's settlement plan. Only non-zero
-- balances, only groups you're an active member of (archived ones included), invited people named
-- as they were invited, every balance equal to private.member_balance_paise, and each group's
-- balances adding up to zero. Saves run as the service role (as the create-group-expense Edge
-- Function does) or as the user. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari (admin of Goa Trip), Rahul and Priya; Isha invited by phone (never signs up);
-- Sam, an outsider with his own group that Rahul is in.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f6a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000601', now(), '{"provider":"phone"}', now(), now()),
  ('f6a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000602', now(), '{"provider":"phone"}', now(), now()),
  ('f6a00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000603', now(), '{"provider":"phone"}', now(), now()),
  ('f6a00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000604', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', avatar_emoji = '🦊', onboarding_completed = true where id = 'f6a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f6a00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Priya', onboarding_completed = true where id = 'f6a00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f6a00000-0000-4000-8000-00000000000d';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.shares(members, amounts)   [{member_id, share_paise}, …]
--   pg_temp.save(group, title, total, paid_by, participants)   save_group_expense, exact amounts, added by the payer's group admin
--   pg_temp.mine()                     list_my_group_balances as (group name, member name, status, balance), sorted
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
create function pg_temp.save(p_user uuid, p_group text, p_title text, p_total bigint, p_paid_by text, p_participants jsonb) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense(p_user, p_group::uuid, gen_random_uuid(), p_title, null, 'food', current_date,
                                   p_paid_by::uuid, 'UNEQUAL', p_total, p_participants, null))
$$;
create function pg_temp.mine() returns table (group_name text, name text, status text, balance_paise bigint)
language sql as $$
  select g.name, b.name, b.status, b.balance_paise
    from public.list_my_group_balances() b
    join public.groups g on g.id = b.group_id
   order by g.name, b.balance_paise desc, b.name
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.list_my_group_balances()', 'execute')
  and not has_function_privilege('anon', 'public.list_my_group_balances()', 'execute'),
  'Signed-in people can read their groups'' balances; signed-out visitors can''t'
);

-- ---------------------------------------------------------------------------------------------
-- The groups
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000602'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000603'))::text, true);
  perform set_config('pocky.mi', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000605', 'Isha'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f6a00000-0000-4000-8000-00000000000a')::text, true);
  -- A weekend away with Rahul and Priya, which Priya will leave.
  perform set_config('pocky.w', public.create_group('Weekend', '⛺', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.wb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.w')::uuid, '+919500000602'))::text, true);
  perform set_config('pocky.wc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.w')::uuid, '+919500000603'))::text, true);
  perform set_config('pocky.wa', (select member_id from public.get_group_members(current_setting('pocky.w')::uuid)
                                   where user_id = 'f6a00000-0000-4000-8000-00000000000a')::text, true);
end $$;
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000d","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.sg', public.create_group('Sam''s flat', '🏠', 'sky', gen_random_uuid())::text, true);
  perform set_config('pocky.sb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.sg')::uuid, '+919500000602'))::text, true);
  perform set_config('pocky.ss', (select member_id from public.get_group_members(current_setting('pocky.sg')::uuid)
                                   where user_id = 'f6a00000-0000-4000-8000-00000000000d')::text, true);
end $$;

set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is_empty('select * from public.list_my_group_balances()', 'Nothing spent yet: no balances, so nobody owes anybody');

-- ---------------------------------------------------------------------------------------------
-- The spec example: Hari pays ₹800 for tickets, ₹500 of it Rahul's and ₹300 Isha's. Priya pays
-- ₹100 for her own snacks: she has an account, at zero. In Weekend, Hari pays ₹100 for Rahul. In
-- Sam's flat, Rahul pays ₹60 for Sam.
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select pg_temp.save('f6a00000-0000-4000-8000-00000000000a', current_setting('pocky.g'), 'Tickets', 80000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.mb'), current_setting('pocky.mi')], array[50000, 30000]));
select pg_temp.save('f6a00000-0000-4000-8000-00000000000a', current_setting('pocky.g'), 'Snacks', 10000, current_setting('pocky.mc'),
  pg_temp.shares(array[current_setting('pocky.mc')], array[10000]));
select pg_temp.save('f6a00000-0000-4000-8000-00000000000a', current_setting('pocky.w'), 'Firewood', 10000, current_setting('pocky.wa'),
  pg_temp.shares(array[current_setting('pocky.wb')], array[10000]));
select pg_temp.save('f6a00000-0000-4000-8000-00000000000d', current_setting('pocky.sg'), 'Milk', 6000, current_setting('pocky.sb'),
  pg_temp.shares(array[current_setting('pocky.ss')], array[6000]));

set local role authenticated;
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  'select * from pg_temp.mine()',
  $$values ('Goa Trip', 'Hari', 'active', 80000::bigint),
           ('Goa Trip', 'Isha', 'pending', -30000::bigint),
           ('Goa Trip', 'Rahul', 'active', -50000::bigint),
           ('Weekend', 'Hari', 'active', 10000::bigint),
           ('Weekend', 'Rahul', 'active', -10000::bigint)$$,
  'Hari sees every non-zero balance in his groups: Rahul owes ₹500 and Isha ₹300, Hari is owed ₹800'
);
select ok(
  (select bool_and(total = 0) from (select sum(balance_paise) as total from public.list_my_group_balances() group by group_id) t),
  'Each group''s balances add up to zero: what some owe, the others are owed'
);
select ok(
  exists (select 1 from public.accounts where member_id = current_setting('pocky.mc')::uuid)
  and not exists (select 1 from public.list_my_group_balances() where member_id = current_setting('pocky.mc')::uuid),
  'Priya, at zero (she paid only for herself), isn''t listed: she owes nothing and is owed nothing'
);
select results_eq(
  format('select user_id, avatar_emoji from public.list_my_group_balances() where member_id in (%L, %L) order by name',
         current_setting('pocky.ma'), current_setting('pocky.mi')),
  $$values ('f6a00000-0000-4000-8000-00000000000a'::uuid, '🦊'::text), (null::uuid, null::text)$$,
  'Members come with their account and avatar; Isha, invited by phone, has neither yet'
);
select is_empty(
  format('select 1 from public.list_my_group_balances() where group_id = %L', current_setting('pocky.sg')),
  'Hari sees nothing of Sam''s flat, which he isn''t in'
);

set local role postgres;
select ok(
  (select bool_and(b.balance_paise = private.member_balance_paise(b.member_id))
     from (select * from public.list_my_group_balances()) b)
  is not false,
  'Every balance is private.member_balance_paise (the sum of the postings), the figure every guard uses'
);
set local role authenticated;

set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  'select * from pg_temp.mine()',
  $$values ('Goa Trip', 'Hari', 'active', 80000::bigint),
           ('Goa Trip', 'Isha', 'pending', -30000::bigint),
           ('Goa Trip', 'Rahul', 'active', -50000::bigint),
           ('Sam''s flat', 'Rahul', 'active', 6000::bigint),
           ('Sam''s flat', 'Sam', 'active', -6000::bigint),
           ('Weekend', 'Hari', 'active', 10000::bigint),
           ('Weekend', 'Rahul', 'active', -10000::bigint)$$,
  'Rahul sees the same balances in Goa Trip and Weekend, and Sam''s flat too'
);
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select results_eq(
  'select * from pg_temp.mine()',
  $$values ('Sam''s flat', 'Rahul', 'active', 6000::bigint), ('Sam''s flat', 'Sam', 'active', -6000::bigint)$$,
  'Sam sees only his own group'
);

-- ---------------------------------------------------------------------------------------------
-- Payments: only confirmed ones count
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.s1', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 20000, current_date)::text, true);
select results_eq(
  format('select balance_paise from public.list_my_group_balances() where group_id = %L order by balance_paise desc', current_setting('pocky.g')),
  $$values (80000::bigint), (-30000::bigint), (-50000::bigint)$$,
  'Rahul records paying Hari ₹200: while it waits for Hari, no balance changes'
);
set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.confirm_settlement(current_setting('pocky.s1')::uuid);
select results_eq(
  format('select name, balance_paise from public.list_my_group_balances() where group_id = %L order by balance_paise desc, name', current_setting('pocky.g')),
  $$values ('Hari', 60000::bigint), ('Isha', -30000::bigint), ('Rahul', -30000::bigint)$$,
  'Once Hari confirms it, Rahul owes ₹300 and Hari is owed ₹600'
);

-- ---------------------------------------------------------------------------------------------
-- Archived groups stay listed (what's owed is still owed); groups you've left don't
-- ---------------------------------------------------------------------------------------------
select public.set_group_archived(current_setting('pocky.g')::uuid, true);
select ok(
  exists (select 1 from public.list_my_group_balances() where group_id = current_setting('pocky.g')::uuid),
  'Archiving Goa Trip doesn''t hide what is still owed in it'
);

set local request.jwt.claims = '{"sub":"f6a00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select ok(
  exists (select 1 from public.list_my_group_balances() where group_id = current_setting('pocky.w')::uuid),
  'Priya, at zero in Weekend, sees its balances while she is a member…'
);
select public.leave_group(current_setting('pocky.w')::uuid);
select is_empty(
  format('select 1 from public.list_my_group_balances() where group_id = %L', current_setting('pocky.w')),
  '… and not once she has left'
);

-- ---------------------------------------------------------------------------------------------
-- Signed out
-- ---------------------------------------------------------------------------------------------
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok('select * from public.list_my_group_balances()', '42501', null, 'Signed-out visitors can''t call it');

select * from finish();
rollback;
