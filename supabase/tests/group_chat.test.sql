-- Pocky · group chat: who can read and send messages (pgTAP). Run with: npm run test:db
--
-- Messages are group_activity rows (kind 'message'). These tests check membership at both doors:
-- the table itself (RLS and column privileges, as a client using the Data API directly would hit
-- it) and the functions the app uses. Same approach as the other group tests: users are inserted
-- into auth.users, and each "request" switches to the authenticated (or anon) role with that
-- user's JWT claims. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(24);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin), Bilal, Chitra (leaves, then is added back), Dev (removed), Farid
-- (outsider)
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('c3d00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919700000001', now(), '{"provider":"phone"}', now(), now()),
  ('c3d00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919700000002', now(), '{"provider":"phone"}', now(), now()),
  ('c3d00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919700000003', now(), '{"provider":"phone"}', now(), now()),
  ('c3d00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919700000004', now(), '{"provider":"phone"}', now(), now()),
  ('c3d00000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919700000005', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', avatar_emoji = '🦊', onboarding_completed = true where id = 'c3d00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', avatar_emoji = '🐼', onboarding_completed = true where id = 'c3d00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', avatar_emoji = '🌼', onboarding_completed = true where id = 'c3d00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', avatar_emoji = '🐯', onboarding_completed = true where id = 'c3d00000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Farid', avatar_emoji = '🐸', onboarding_completed = true where id = 'c3d00000-0000-4000-8000-00000000000e';

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  has_column_privilege('authenticated', 'public.group_activity', 'body', 'select')
  and has_column_privilege('authenticated', 'public.group_activity', 'actor_id', 'select')
  and has_column_privilege('authenticated', 'public.group_activity', 'created_at', 'select')
  and not has_column_privilege('authenticated', 'public.group_activity', 'request_id', 'select'),
  'Signed-in users may read messages and their authors and times, but not the senders'' retry keys'
);
select ok(
  not has_column_privilege('anon', 'public.group_activity', 'body', 'select')
  and not has_function_privilege('anon', 'public.post_group_message(uuid, text, uuid)', 'execute'),
  'Signed-out visitors can neither read nor send messages'
);
select ok(
  not has_table_privilege('authenticated', 'public.group_activity', 'insert')
  and not has_table_privilege('authenticated', 'public.group_activity', 'update')
  and not has_table_privilege('authenticated', 'public.group_activity', 'delete'),
  'Messages can only be sent through post_group_message: no direct writes, edits or deletions'
);

-- ---------------------------------------------------------------------------------------------
-- A conversation in Flat 4B (Asha, Bilal, Chitra, Dev)
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.flat', public.create_group('Flat 4B', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.other', public.create_group('Asha''s other group', '🎉', 'sky', gen_random_uuid())::text, true);
  perform public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000002');
  perform public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000003');
  perform set_config('pocky.dev',
    (select member_id from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000004'))::text, true);
  perform public.post_group_message(current_setting('pocky.other')::uuid, 'Only for the other group');
end $$;
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Rent is due Friday'),
  'A member sends a message');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  $$select body from public.group_activity where kind = 'message' order by id$$,
  $$values ('Rent is due Friday')$$,
  'Another member reads it straight from the table: only messages of their own groups');
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Paid mine 👍'),
  'and replies');
select throws_ok(
  $$select request_id from public.group_activity limit 1$$,
  '42501', null, 'Members cannot read the senders'' retry keys');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Count me in'),
  'Every member can send');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format($$select actor_name, actor_avatar_emoji, body from public.get_group_activity(%L) where kind = 'message' order by id$$, current_setting('pocky.flat')),
  $$values ('Asha', '🦊', 'Rent is due Friday'), ('Bilal', '🐼', 'Paid mine 👍'), ('Dev', '🐯', 'Count me in')$$,
  'Everyone sees the conversation in order, with each sender''s name and avatar');
select ok(
  (select bool_and(created_at is not null) from public.get_group_activity(current_setting('pocky.flat')::uuid) where kind = 'message'),
  'Every message has its time');

-- ---------------------------------------------------------------------------------------------
-- Outsiders
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000e","role":"authenticated"}';
select is_empty($$select id from public.group_activity where kind = 'message'$$,
  'An outsider reads no messages from the table');
select is_empty(format('select * from public.get_group_activity(%L)', current_setting('pocky.flat')),
  'nor through the feed');
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Hi?'),
  '42501', null, 'and cannot send one');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is_empty(
  format($$select id from public.group_activity where group_id = %L$$, current_setting('pocky.other')),
  'A member of one group cannot read the messages of another group');

-- ---------------------------------------------------------------------------------------------
-- Leaving and removal
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is((select count(*)::int from public.group_activity where kind = 'message'), 3,
  'Before leaving, Chitra reads the conversation');
do $$ begin perform public.leave_group(current_setting('pocky.flat')::uuid); end $$;
select is_empty($$select id from public.group_activity where kind = 'message'$$,
  'After leaving, she reads no messages from the table');
select is_empty(format('select * from public.get_group_activity(%L)', current_setting('pocky.flat')),
  'nor through the feed');
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Wait, one more thing'),
  '42501', null, 'and cannot send');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$ begin perform public.remove_group_member(current_setting('pocky.dev')::uuid); end $$;
set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select is_empty($$select id from public.group_activity where kind = 'message'$$,
  'A removed member reads no messages, not even their own');
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Hello?'),
  '42501', null, 'and cannot send');

set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format($$select actor_name, body from public.get_group_activity(%L) where kind = 'message' and actor_name = 'Dev'$$, current_setting('pocky.flat')),
  $$values ('Dev', 'Count me in')$$,
  'Messages from someone who was removed stay in the conversation, with their name');
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Sent while Chitra was away'),
  'The others carry on');

-- Chitra is added back: she reads the whole conversation again, like every member.
do $$ begin perform public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000003'); end $$;
set local request.jwt.claims = '{"sub":"c3d00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select results_eq(
  $$select body from public.group_activity where kind = 'message' order by id$$,
  $$values ('Rent is due Friday'), ('Paid mine 👍'), ('Count me in'), ('Sent while Chitra was away')$$,
  'A member who comes back reads the whole conversation, including what was said while away');

-- ---------------------------------------------------------------------------------------------
-- Signed out
-- ---------------------------------------------------------------------------------------------
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select body from public.group_activity$$, '42501', null,
  'Signed out, the messages table cannot be read at all');

select * from finish();
rollback;
