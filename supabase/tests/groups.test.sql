-- Pocky · groups, memberships, RLS and guards (pgTAP). Run with: npm run test:db
--
-- Users are created as verified phone users (the profile trigger makes their profiles). Each
-- "request" switches to the authenticated role with that user's JWT claims, as PostgREST does.
-- Everything runs inside a transaction and is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(57);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (creates groups), Bilal (outsider, later a member), Chitra (a member), and a
-- user who hasn't finished onboarding
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('c0000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919800000001', now(), '{"provider":"phone"}', now(), now()),
  ('c0000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919800000002', now(), '{"provider":"phone"}', now(), now()),
  ('c0000000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919800000003', now(), '{"provider":"phone"}', now(), now()),
  ('c0000000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919800000004', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', avatar_emoji = '🦊', onboarding_completed = true where id = 'c0000000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', avatar_emoji = '🐼', onboarding_completed = true where id = 'c0000000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', avatar_emoji = '🌼', onboarding_completed = true where id = 'c0000000-0000-4000-8000-00000000000c';
-- …000d has a profile but has not finished onboarding.

-- ---------------------------------------------------------------------------------------------
-- Structure and privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(relrowsecurity) from pg_class
    where oid in ('public.groups'::regclass, 'public.group_members'::regclass, 'public.group_activity'::regclass)),
  'RLS is enabled on groups, group_members and group_activity'
);
select ok(
  not has_table_privilege('anon', 'public.groups', 'select')
  and not has_table_privilege('anon', 'public.group_members', 'select')
  and not has_table_privilege('anon', 'public.group_activity', 'select'),
  'anon has no access to group tables'
);
select ok(
  not has_table_privilege('authenticated', 'public.groups', 'insert')
  and not has_table_privilege('authenticated', 'public.groups', 'delete')
  and not has_table_privilege('authenticated', 'public.group_members', 'insert')
  and not has_table_privilege('authenticated', 'public.group_members', 'update')
  and not has_table_privilege('authenticated', 'public.group_members', 'delete')
  and not has_table_privilege('authenticated', 'public.group_activity', 'insert'),
  'authenticated users cannot write group tables directly (only through the API functions)'
);
select ok(
  has_column_privilege('authenticated', 'public.groups', 'name', 'update')
  and has_column_privilege('authenticated', 'public.groups', 'emoji', 'update')
  and has_column_privilege('authenticated', 'public.groups', 'theme', 'update')
  and has_column_privilege('authenticated', 'public.groups', 'description', 'update')
  and not has_column_privilege('authenticated', 'public.groups', 'status', 'update')
  and not has_column_privilege('authenticated', 'public.groups', 'created_by', 'update')
  and not has_column_privilege('authenticated', 'public.groups', 'archived_at', 'update'),
  'authenticated users may update only name, emoji, theme and description'
);
select ok(
  not has_function_privilege('anon', 'public.create_group(text, text, text, uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.list_my_groups()', 'execute')
  and not has_function_privilege('anon', 'public.delete_group(uuid)', 'execute'),
  'anon cannot call the group functions'
);

-- ---------------------------------------------------------------------------------------------
-- Creating a group
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$ begin
  perform set_config(
    'pocky.goa',
    public.create_group('Goa Trip', '🏖️', 'peach', 'a1111111-0000-4000-8000-000000000001', E'Beach, scooters\nand sunsets')::text,
    true
  );
end $$;

set local role postgres;
select results_eq(
  $$select g.name, g.emoji, g.theme, g.description, g.status, g.created_by from public.groups g where g.id = current_setting('pocky.goa')::uuid$$,
  $$values ('Goa Trip'::text, '🏖️'::text, 'peach'::text, E'Beach, scooters\nand sunsets'::text, 'active'::text, 'c0000000-0000-4000-8000-00000000000a'::uuid)$$,
  'create_group stores the group with its creator'
);
select results_eq(
  $$select m.user_id, m.role from public.group_members m where m.group_id = current_setting('pocky.goa')::uuid$$,
  $$values ('c0000000-0000-4000-8000-00000000000a'::uuid, 'admin'::text)$$,
  'The creator is the only member, and an admin'
);
select results_eq(
  $$select a.kind, a.actor_id from public.group_activity a where a.group_id = current_setting('pocky.goa')::uuid$$,
  $$values ('group_created'::text, 'c0000000-0000-4000-8000-00000000000a'::uuid)$$,
  'Creation is recorded in the activity history'
);

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select is(
  public.create_group('Goa Trip', '🏖️', 'peach', 'a1111111-0000-4000-8000-000000000001', null),
  current_setting('pocky.goa')::uuid,
  'Repeating a create request (same request id) returns the same group'
);
set local role postgres;
select is(
  (select count(*)::int from public.groups where created_by = 'c0000000-0000-4000-8000-00000000000a'),
  1,
  'A duplicate submission creates no second group'
);

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  $$select public.create_group('', '🏖️', 'peach', gen_random_uuid())$$, '23514', null, 'Empty names are rejected');
select throws_ok(
  $$select public.create_group('  Goa ', '🏖️', 'peach', gen_random_uuid())$$, '23514', null, 'Untrimmed names are rejected');
select throws_ok(
  $$select public.create_group(repeat('x', 51), '🏖️', 'peach', gen_random_uuid())$$, '23514', null, 'Names over 50 characters are rejected');
select throws_ok(
  $$select public.create_group(E'Goa\u0007', '🏖️', 'peach', gen_random_uuid())$$, '23514', null, 'Control characters in names are rejected');
select throws_ok(
  $$select public.create_group('Goa', 'goa', 'peach', gen_random_uuid())$$, '23514', null, 'Text is not an emoji');
select throws_ok(
  $$select public.create_group('Goa', '🏖️', 'neon', gen_random_uuid())$$, '23514', null, 'Unknown themes are rejected');
select throws_ok(
  $$select public.create_group('Goa', '🏖️', 'peach', gen_random_uuid(), ' padded ')$$, '23514', null, 'Untrimmed descriptions are rejected');
select throws_ok(
  $$select public.create_group('Goa', '🏖️', 'peach', null)$$, '22023', null, 'A request id is required');
select lives_ok(
  $$select public.create_group('Family', '🧑🏽‍💻', 'sky', gen_random_uuid())$$, 'Multi-code-point emoji are accepted');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(
  $$select public.create_group('Mine', '🎉', 'mint', gen_random_uuid())$$, '42501', null,
  'Users who have not finished onboarding cannot create groups');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(
  $$select public.create_group('Anon', '🎉', 'mint', gen_random_uuid())$$, '42501', null, 'Signed-out visitors cannot create groups');
set local role postgres;

-- ---------------------------------------------------------------------------------------------
-- Reading: membership-based RLS
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  $$select name, my_role, member_count, my_balance_paise, last_activity ->> 'kind', last_activity ->> 'actor_name'
      from public.list_my_groups() where name = 'Goa Trip'$$,
  $$values ('Goa Trip'::text, 'admin'::text, 1, 0::bigint, 'group_created'::text, 'Asha'::text)$$,
  'list_my_groups returns the card details: role, member count, balance and last activity'
);
select is((select count(*)::int from public.list_my_groups()), 2, 'Asha sees both of her groups');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is((select count(*)::int from public.groups), 0, 'An outsider cannot read the group');
select is((select count(*)::int from public.group_members), 0, 'An outsider cannot read memberships');
select is((select count(*)::int from public.group_activity), 0, 'An outsider cannot read activity');
select is((select count(*)::int from public.list_my_groups()), 0, 'An outsider has no groups listed');
select is(
  (select count(*)::int from public.get_group_members(current_setting('pocky.goa')::uuid)),
  0,
  'An outsider gets no member list'
);
select is(
  (select count(*)::int from public.get_group_activity(current_setting('pocky.goa')::uuid)),
  0,
  'An outsider gets no activity'
);

-- ---------------------------------------------------------------------------------------------
-- Editing: admins only; archived groups are read-only
-- ---------------------------------------------------------------------------------------------
update public.groups set name = 'Hacked' where id = current_setting('pocky.goa')::uuid;
set local role postgres;
select is((select name from public.groups where id = current_setting('pocky.goa')::uuid), 'Goa Trip', 'An outsider cannot rename the group');

-- Chitra joins as a regular member (invites arrive in a later phase; inserted directly here).
insert into public.group_members (group_id, user_id, role, joined_at)
values (current_setting('pocky.goa')::uuid, 'c0000000-0000-4000-8000-00000000000c', 'member', now() + interval '1 second');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is((select count(*)::int from public.group_members where group_id = current_setting('pocky.goa')::uuid), 2, 'A member sees everyone in the group');
select results_eq(
  $$select full_name, role from public.get_group_members(current_setting('pocky.goa')::uuid)$$,
  $$values ('Asha'::text, 'admin'::text), ('Chitra'::text, 'member'::text)$$,
  'get_group_members lists names and roles, admins first'
);
select is(
  (select count(*)::int from public.profiles),
  1,
  'Group membership does not open up other members'' profiles (phone, email)'
);
update public.groups set name = 'Chitra was here' where id = current_setting('pocky.goa')::uuid;
set local role postgres;
select is((select name from public.groups where id = current_setting('pocky.goa')::uuid), 'Goa Trip', 'A regular member cannot rename the group');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select throws_ok(
  format('select public.set_group_archived(%L, true)', current_setting('pocky.goa')::uuid),
  '42501', null, 'A regular member cannot archive the group');
select throws_ok(
  format('select public.delete_group(%L)', current_setting('pocky.goa')::uuid),
  '42501', null, 'A regular member cannot delete the group');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format('update public.groups set status = %L where id = %L', 'archived', current_setting('pocky.goa')::uuid),
  '42501', null, 'Status cannot be changed by a direct update');
select throws_ok(
  format('update public.groups set created_by = %L where id = %L', 'c0000000-0000-4000-8000-00000000000b', current_setting('pocky.goa')::uuid),
  '42501', null, 'The creator cannot be changed');

update public.groups set name = 'Goa 2026', emoji = '🌴' where id = current_setting('pocky.goa')::uuid;
select results_eq(
  $$select kind, details ->> 'to' from public.get_group_activity(current_setting('pocky.goa')::uuid, 2) order by kind$$,
  $$values ('emoji_changed'::text, '🌴'::text), ('group_renamed'::text, 'Goa 2026'::text)$$,
  'An admin can rename the group and change its emoji; both are recorded'
);
select throws_ok(
  format('update public.groups set name = %L where id = %L', '', current_setting('pocky.goa')::uuid),
  '23514', null, 'Renaming still validates the name');

select lives_ok(
  format('select public.set_group_archived(%L, true)', current_setting('pocky.goa')::uuid),
  'An admin can archive the group');
select results_eq(
  $$select status, archived_at is not null, my_role from public.list_my_groups() where name = 'Goa 2026'$$,
  $$values ('archived'::text, true, 'admin'::text)$$,
  'Archived groups stay listed, with their status'
);
select throws_ok(
  format('update public.groups set theme = %L where id = %L', 'mint', current_setting('pocky.goa')::uuid),
  'PKY03', null, 'Archived groups are read-only');
select lives_ok(
  format('select public.set_group_archived(%L, false)', current_setting('pocky.goa')::uuid),
  'An admin can restore the group');
select results_eq(
  $$select status, archived_at from public.groups where name = 'Goa 2026'$$,
  $$values ('active'::text, null::timestamptz)$$,
  'Restoring clears archived_at'
);

-- ---------------------------------------------------------------------------------------------
-- Leaving
-- ---------------------------------------------------------------------------------------------
select lives_ok(
  format('select public.leave_group(%L)', current_setting('pocky.goa')::uuid),
  'The admin can leave a group that has other members');
select is((select count(*)::int from public.groups where name = 'Goa 2026'), 0, 'After leaving, the group is no longer visible');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select results_eq(
  $$select my_role, member_count from public.list_my_groups() where name = 'Goa 2026'$$,
  $$values ('admin'::text, 1)$$,
  'When the last admin leaves, the longest-standing member becomes admin'
);
select results_eq(
  $$select kind, actor_name, subject_name from public.get_group_activity(current_setting('pocky.goa')::uuid, 2)$$,
  $$values ('admin_assigned'::text, null::text, 'Chitra'::text), ('member_left'::text, 'Asha'::text, null::text)$$,
  'Leaving and the admin hand-over are recorded'
);
select throws_ok(
  format('select public.leave_group(%L)', current_setting('pocky.goa')::uuid),
  'PKY02', null, 'The last member cannot leave');

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format('select public.leave_group(%L)', current_setting('pocky.goa')::uuid),
  '42501', null, 'A former member cannot leave again');
set local role postgres;

-- ---------------------------------------------------------------------------------------------
-- Outstanding balances block deleting and leaving. There is no ledger yet, so simulate one by
-- swapping the balance function inside this (rolled back) transaction.
-- ---------------------------------------------------------------------------------------------
insert into public.group_members (group_id, user_id, role)
values (current_setting('pocky.goa')::uuid, 'c0000000-0000-4000-8000-00000000000b', 'member');

create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint language sql stable set search_path = '' as $$
  select case (select m.user_id from public.group_members m where m.id = p_member_id)
           when 'c0000000-0000-4000-8000-00000000000b' then -2500::bigint
           when 'c0000000-0000-4000-8000-00000000000c' then 2500::bigint
           else 0::bigint end;
$$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(
  format('select public.leave_group(%L)', current_setting('pocky.goa')::uuid),
  'PKY01', null, 'A member who owes money cannot leave');
select is(
  (select my_balance_paise from public.list_my_groups() where name = 'Goa 2026'),
  -2500::bigint,
  'list_my_groups reports the caller''s own balance'
);
set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select throws_ok(
  format('select public.delete_group(%L)', current_setting('pocky.goa')::uuid),
  'PKY01', null, 'An admin cannot delete a group with outstanding balances');
set local role postgres;
select throws_ok(
  format('delete from public.groups where id = %L', current_setting('pocky.goa')::uuid),
  'PKY01', null, 'Even a direct delete is refused while balances are outstanding');

-- Settled up: deleting works and removes memberships and history.
create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint language sql stable set search_path = '' as $$ select 0::bigint; $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"c0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select lives_ok(
  format('select public.delete_group(%L)', current_setting('pocky.goa')::uuid),
  'An admin can delete a settled group');
set local role postgres;
select results_eq(
  format($$select (select count(*)::int from public.groups where id = %1$L),
                  (select count(*)::int from public.group_members where group_id = %1$L),
                  (select count(*)::int from public.group_activity where group_id = %1$L)$$,
         current_setting('pocky.goa')::uuid),
  $$values (0, 0, 0)$$,
  'Deleting a group removes its memberships and history'
);

select * from finish();
rollback;
