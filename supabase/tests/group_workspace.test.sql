-- Pocky · group workspace: messages, the activity feed, money events, the group invite link and
-- live-update (Realtime) channel access (pgTAP). Run with: npm run test:db
--
-- Same approach as the other group tests: users are inserted into auth.users (the profile trigger
-- creates their profiles), and each "request" switches to the authenticated (or anon) role with
-- that user's JWT claims, as PostgREST does. Channel access is checked with realtime.authorize(),
-- the function the Realtime server itself calls when a client joins a private channel.
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(72);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin), Bilal (member), Chitra and Dev (join with the link; Dev is later
-- removed), Farid (outsider), Gita (hasn't finished onboarding)
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('e0000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919800000001', now(), '{"provider":"phone"}', now(), now()),
  ('e0000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919800000002', now(), '{"provider":"phone"}', now(), now()),
  ('e0000000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919800000003', now(), '{"provider":"phone"}', now(), now()),
  ('e0000000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919800000004', now(), '{"provider":"phone"}', now(), now()),
  ('e0000000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919800000005', now(), '{"provider":"phone"}', now(), now()),
  ('e0000000-0000-4000-8000-00000000000f', 'authenticated', 'authenticated', '919800000006', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', avatar_emoji = '🦊', onboarding_completed = true where id = 'e0000000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', avatar_emoji = '🐼', onboarding_completed = true where id = 'e0000000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', avatar_emoji = '🌼', onboarding_completed = true where id = 'e0000000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', avatar_emoji = '🐯', onboarding_completed = true where id = 'e0000000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Farid', avatar_emoji = '🐸', onboarding_completed = true where id = 'e0000000-0000-4000-8000-00000000000e';
-- …000f (Gita) has a profile but has not finished onboarding.

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'public.post_group_message(uuid, text, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.get_group_activity(uuid, integer, bigint)', 'execute')
  and not has_function_privilege('anon', 'public.get_group_invite_link(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.create_group_invite_link(uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.disable_group_invite_link(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.post_group_message(uuid, text, uuid)', 'execute'),
  'Only signed-in users can read the feed, post or manage the invite link'
);
select ok(
  not has_table_privilege('authenticated', 'private.group_invite_links', 'select')
  and not has_table_privilege('anon', 'private.group_invite_links', 'select')
  and not has_function_privilege('authenticated', 'private.join_with_group_link(text, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.group_activity_broadcast()', 'execute'),
  'Invite link tokens and internal helpers are not reachable through the API'
);
select ok(
  not has_table_privilege('authenticated', 'public.group_activity', 'insert')
  and not has_table_privilege('authenticated', 'public.group_activity', 'update')
  and not has_table_privilege('authenticated', 'public.group_activity', 'delete'),
  'Clients cannot write the activity feed directly'
);

-- ---------------------------------------------------------------------------------------------
-- A group with Asha (admin) and Bilal
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$ begin perform set_config('pocky.flat', public.create_group('Flat 4B', '🏠', 'mint', gen_random_uuid())::text, true); end $$;
do $$
begin
  perform set_config('pocky.bilal',
    (select member_id from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919800000002'))::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Messages
-- ---------------------------------------------------------------------------------------------
do $$
begin
  perform set_config('pocky.msg1',
    public.post_group_message(current_setting('pocky.flat')::uuid, E'  Hello\r\n\r\n\r\n\tflat  ', 'aaaaaaaa-0000-4000-8000-000000000001')::text, true);
end $$;
select results_eq(
  format('select kind, body, actor_name, actor_avatar_emoji from public.get_group_activity(%L, 1)', current_setting('pocky.flat')),
  $$values ('message', E'Hello\n\n flat', 'Asha', '🦊')$$,
  'A member posts a message; it is tidied (line breaks, tabs, blank lines, spaces) and shows with its author');
select is(
  public.post_group_message(current_setting('pocky.flat')::uuid, 'Hello again', 'aaaaaaaa-0000-4000-8000-000000000001')::text,
  current_setting('pocky.msg1'),
  'Sending the same request again returns the same message instead of posting twice');
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), E' \n\t '),
  '22023', null, 'Empty messages are refused');
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), repeat('a', 1001)),
  '22023', null, 'Messages longer than 1000 characters are refused');
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), repeat('é', 1000)),
  '1000 characters (not bytes) are fine');
select throws_ok(
  format($$insert into public.group_activity (group_id, actor_id, kind, body) values (%L, auth.uid(), 'message', 'sneaky')$$, current_setting('pocky.flat')),
  '42501', null, 'A member cannot insert into the feed directly');
select throws_ok(
  format($$update public.group_activity set body = 'edited' where id = %s$$, current_setting('pocky.msg1')),
  '42501', null, 'A member cannot edit the feed directly');

set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select lives_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Hi Asha!'),
  'Every member can post');
select results_eq(
  format('select actor_name, body from public.get_group_activity(%L, 2) order by id', current_setting('pocky.flat')),
  $$values ('Asha', repeat('é', 1000)), ('Bilal', 'Hi Asha!')$$,
  'Members read each other''s messages, newest first in pages');
select is(
  (select last_activity ->> 'body' from public.list_my_groups() where id = current_setting('pocky.flat')::uuid),
  'Hi Asha!',
  'A group''s last activity shows the latest message');

set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Hello?'),
  '42501', null, 'Outsiders cannot post');
select is_empty(format('select * from public.get_group_activity(%L)', current_setting('pocky.flat')),
  'Outsiders cannot read the feed');

-- Rate limit: 20 messages a minute.
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$
begin
  for i in 1..19 loop
    perform public.post_group_message(current_setting('pocky.flat')::uuid, 'Message ' || i);
  end loop;
end $$;
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'One too many'),
  'PKY12', null, 'Posting more than 20 messages a minute is refused');

-- ---------------------------------------------------------------------------------------------
-- Paging
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v_oldest bigint;
begin
  select min(id) into v_oldest from public.get_group_activity(current_setting('pocky.flat')::uuid, 5);
  perform set_config('pocky.page_edge', v_oldest::text, true);
end $$;
select is(
  (select count(*)::int from public.get_group_activity(current_setting('pocky.flat')::uuid, 5)), 5,
  'A page holds the number of items asked for');
select ok(
  (select bool_and(id < current_setting('pocky.page_edge')::bigint) and count(*) = 5
     from public.get_group_activity(current_setting('pocky.flat')::uuid, 5, current_setting('pocky.page_edge')::bigint)),
  'The next page continues before the oldest item of the previous one');
select is(
  (select count(*)::int from public.get_group_activity(current_setting('pocky.flat')::uuid, 100000)),
  (select least(count(*), 100)::int from public.get_group_activity(current_setting('pocky.flat')::uuid, 100)),
  'Pages are capped at 100 items');
select is(
  (select kind from public.get_group_activity(current_setting('pocky.flat')::uuid, 1000) order by id limit 1),
  'group_created',
  'The oldest item is the group being created');

-- ---------------------------------------------------------------------------------------------
-- Money events (written by later phases; the feed shows them)
-- ---------------------------------------------------------------------------------------------
set local role postgres;
insert into public.group_activity (group_id, actor_id, kind, details)
values (current_setting('pocky.flat')::uuid, 'e0000000-0000-4000-8000-00000000000a', 'payment_recorded',
        jsonb_build_object('amount_paise', 120000, 'user_id', 'e0000000-0000-4000-8000-00000000000b'));
insert into public.group_activity (group_id, actor_id, kind, details)
values (current_setting('pocky.flat')::uuid, 'e0000000-0000-4000-8000-00000000000a', 'expense_created',
        jsonb_build_object('amount_paise', 240000, 'title', 'Groceries', 'user_id', 'not-a-uuid'));
set local role authenticated;
select results_eq(
  format($$select kind, (details ->> 'amount_paise')::int, subject_name from public.get_group_activity(%L, 2) order by id$$, current_setting('pocky.flat')),
  $$values ('payment_recorded', 120000, 'Bilal'), ('expense_created', 240000, null::text)$$,
  'Payment and expense events appear in the feed with their amount and the other person (bad ids are ignored)');

set local role postgres;
select throws_ok(
  format($$insert into public.group_activity (group_id, kind, details) values (%L, 'expense_created', '{"title":"No amount"}')$$, current_setting('pocky.flat')),
  '23514', null, 'Money events need an amount');
select throws_ok(
  format($$insert into public.group_activity (group_id, kind, details) values (%L, 'payment_recorded', '{"amount_paise":0}')$$, current_setting('pocky.flat')),
  '23514', null, 'Amounts must be positive');
select throws_ok(
  format($$insert into public.group_activity (group_id, kind, details) values (%L, 'settlement_completed', '{"amount_paise":"500"}')$$, current_setting('pocky.flat')),
  '23514', null, 'Amounts must be numbers');
select throws_ok(
  format($$insert into public.group_activity (group_id, kind, details) values (%L, 'expense_approved', '{"amount_paise":12.5}')$$, current_setting('pocky.flat')),
  '23514', null, 'Amounts are whole paise');
select throws_ok(
  format($$insert into public.group_activity (group_id, kind, body) values (%L, 'member_left', 'text')$$, current_setting('pocky.flat')),
  '23514', null, 'Only messages have text');

-- ---------------------------------------------------------------------------------------------
-- Archived groups are read-only
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.set_group_archived(current_setting('pocky.flat')::uuid, true);
select throws_ok(format('select public.post_group_message(%L, %L)', current_setting('pocky.flat'), 'Anyone?'),
  'PKY03', null, 'Nobody can post in an archived group');
select throws_ok(format('select * from public.create_group_invite_link(%L)', current_setting('pocky.flat')),
  'PKY03', null, 'An archived group has no invite link');
select public.set_group_archived(current_setting('pocky.flat')::uuid, false);

-- ---------------------------------------------------------------------------------------------
-- The group invite link
-- ---------------------------------------------------------------------------------------------
do $$
begin
  perform set_config('pocky.link1', (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid)), true);
end $$;
select matches(current_setting('pocky.link1'), '^[A-Za-z0-9_-]{43}$', 'An admin creates the group''s link: a 43-character random token');
select is(
  (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid)),
  current_setting('pocky.link1'),
  'Asking again returns the same link');
select is(
  (select count(*)::int from public.get_group_activity(current_setting('pocky.flat')::uuid, 100) where kind = 'invite_link_created'),
  1, 'Creating the link is in the feed once');

set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format('select token, created_by_name from public.get_group_invite_link(%L)', current_setting('pocky.flat')),
  format($$values (%L, 'Asha')$$, current_setting('pocky.link1')),
  'Members who may add people can see and share the link');
select throws_ok(format('select * from public.create_group_invite_link(%L, true)', current_setting('pocky.flat')),
  '42501', null, 'Only admins can reset the link');
select throws_ok(format('select public.disable_group_invite_link(%L)', current_setting('pocky.flat')),
  '42501', null, 'Only admins can turn the link off');

set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select is_empty(format('select * from public.get_group_invite_link(%L)', current_setting('pocky.flat')),
  'Outsiders cannot see a group''s link');
select throws_ok(format('select * from public.create_group_invite_link(%L)', current_setting('pocky.flat')),
  '42501', null, 'Outsiders cannot create one');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select results_eq(
  format('select group_name, invited_name, inviter_name, member_count, invite_status from public.get_group_invite(%L)', current_setting('pocky.link1')),
  $$values ('Flat 4B', null::text, 'Asha', 2, 'pending')$$,
  'Signed out, the link shows the group and who shared it');
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link1')),
  '42501', null, 'Signed-out visitors cannot join');

-- Several people join with the same link.
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select is(public.accept_group_invite(current_setting('pocky.link1'))::text, current_setting('pocky.flat'), 'Chitra joins with the link');
select is(public.accept_group_invite(current_setting('pocky.link1'))::text, current_setting('pocky.flat'), 'Opening it again once in does nothing more');
select results_eq(
  format($$select kind, details ->> 'via' from public.get_group_activity(%L, 1)$$, current_setting('pocky.flat')),
  $$values ('member_joined', 'link')$$,
  'The feed says she joined with the link');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select is(public.accept_group_invite(current_setting('pocky.link1'))::text, current_setting('pocky.flat'), 'Dev joins with the same link');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000f","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link1')),
  '42501', null, 'Someone who hasn''t finished setting up cannot join yet');

set local role postgres;
select results_eq(
  format($$select count(*)::int, bool_and(status = 'active' and role = 'member' and added_by = 'e0000000-0000-4000-8000-00000000000a')
             from public.group_members where group_id = %L and user_id in ('e0000000-0000-4000-8000-00000000000c', 'e0000000-0000-4000-8000-00000000000d')$$,
         current_setting('pocky.flat')),
  $$values (2, true)$$,
  'Both are members, added by whoever created the link');

-- Removed members can't come back with the link; former members who left can.
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.remove_group_member((select id from public.group_members where group_id = current_setting('pocky.flat')::uuid and user_id = 'e0000000-0000-4000-8000-00000000000d'));
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link1')),
  'PKY13', null, 'Someone who was removed cannot rejoin with the link');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select public.leave_group(current_setting('pocky.flat')::uuid);
select is(public.accept_group_invite(current_setting('pocky.link1'))::text, current_setting('pocky.flat'), 'Someone who left can come back with it');
set local role postgres;
select is(
  (select count(*)::int from public.group_members where group_id = current_setting('pocky.flat')::uuid and user_id = 'e0000000-0000-4000-8000-00000000000c'),
  1, '… on their original membership');

-- Resetting replaces the link.
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.link2', (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid, true)), true);
end $$;
select isnt(current_setting('pocky.link2'), current_setting('pocky.link1'), 'An admin resets the link: a new token');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select is_empty(format('select * from public.get_group_invite(%L)', current_setting('pocky.link1')),
  'The old link no longer leads anywhere');
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link1')),
  'PKY09', null, '… and cannot be used');

-- Expired links.
set local role postgres;
update private.group_invite_links set expires_at = now() - interval '1 minute' where group_id = current_setting('pocky.flat')::uuid;
set local role authenticated;
select results_eq(format('select invite_status from public.get_group_invite(%L)', current_setting('pocky.link2')),
  $$values ('expired')$$, 'An expired link says so');
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link2')),
  'PKY10', null, 'An expired link cannot be used');

-- A member (allowed to add people) creates a new one; limiting adding to admins turns it off.
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.link3', (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid)), true);
end $$;
select isnt(current_setting('pocky.link3'), current_setting('pocky.link2'), 'Once a link has expired, a member who may add people can create a new one');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
update public.groups set members_can_add = false where id = current_setting('pocky.flat')::uuid;
select is_empty(format('select * from public.get_group_invite(%L)', current_setting('pocky.link3')),
  'When only admins may add people, a link a member created stops working');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is_empty(format('select * from public.get_group_invite_link(%L)', current_setting('pocky.flat')),
  'Members no longer see the link');
select throws_ok(format('select * from public.create_group_invite_link(%L)', current_setting('pocky.flat')),
  '42501', null, '… or create one');

-- An admin's link survives the setting; turning it off works.
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.link4', (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid)), true);
end $$;
update public.groups set members_can_add = true where id = current_setting('pocky.flat')::uuid;
update public.groups set members_can_add = false where id = current_setting('pocky.flat')::uuid;
select isnt_empty(format('select * from public.get_group_invite_link(%L)', current_setting('pocky.flat')),
  'A link an admin created keeps working when adding is limited to admins');
select public.disable_group_invite_link(current_setting('pocky.flat')::uuid);
select is_empty(format('select * from public.get_group_invite(%L)', current_setting('pocky.link4')),
  'An admin turns the link off');
select results_eq(
  format($$select kind from public.get_group_activity(%L, 1)$$, current_setting('pocky.flat')),
  $$values ('invite_link_disabled')$$,
  'Turning it off is in the feed');

-- Archived groups don't take anyone in; full groups neither.
do $$
begin
  perform set_config('pocky.link5', (select token from public.create_group_invite_link(current_setting('pocky.flat')::uuid)), true);
end $$;
select public.set_group_archived(current_setting('pocky.flat')::uuid, true);
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select results_eq(format('select invite_status from public.get_group_invite(%L)', current_setting('pocky.link5')),
  $$values ('cancelled')$$, 'The link of an archived group is shown as closed');
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link5')),
  'PKY09', null, '… and cannot be used');
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select public.set_group_archived(current_setting('pocky.flat')::uuid, false);
set local role postgres;
insert into public.group_members (group_id, phone, status, added_at)
select current_setting('pocky.flat')::uuid, '+9198770' || lpad(n::text, 5, '0'), 'pending', now()
  from generate_series(1, 100 - (select count(*) from public.group_members
                                   where group_id = current_setting('pocky.flat')::uuid and status in ('active', 'pending'))) n;
set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.link5')),
  'PKY04', null, 'A full group cannot be joined with the link');

-- ---------------------------------------------------------------------------------------------
-- Live updates: who may join a group's channel (realtime.authorize, as the Realtime server calls it)
-- ---------------------------------------------------------------------------------------------
set local role postgres;
create function pg_temp.channel_access(p_role text, p_topic text, p_user text)
returns text
language sql
as $$
  select concat_ws('/', a.read_allowed[1], a.write_allowed[1])
    from realtime.authorize(
      p_role, p_topic,
      case when p_user is null then '{"role":"anon"}' else json_build_object('sub', p_user, 'role', p_role)::text end,
      p_user, '{}', array['broadcast'], array['broadcast']) a;
$$;

select is(pg_temp.channel_access('authenticated', 'group:' || current_setting('pocky.flat'), 'e0000000-0000-4000-8000-00000000000a'),
  't/f', 'A member can listen to the group''s channel, but not send on it');
select is(pg_temp.channel_access('authenticated', 'group:' || current_setting('pocky.flat'), 'e0000000-0000-4000-8000-00000000000b'),
  't/f', 'Every member can listen');
select is(pg_temp.channel_access('authenticated', 'group:' || current_setting('pocky.flat'), 'e0000000-0000-4000-8000-00000000000e'),
  'f/f', 'An outsider cannot join the channel');
select is(pg_temp.channel_access('authenticated', 'group:' || current_setting('pocky.flat'), 'e0000000-0000-4000-8000-00000000000d'),
  'f/f', 'Someone who was removed cannot join it any more');
select is(pg_temp.channel_access('anon', 'group:' || current_setting('pocky.flat'), null),
  'f/f', 'Signed-out visitors cannot join it');
select is(pg_temp.channel_access('authenticated', 'group:' || current_setting('pocky.flat') || 'x', 'e0000000-0000-4000-8000-00000000000a')
          || pg_temp.channel_access('authenticated', 'group:not-a-uuid', 'e0000000-0000-4000-8000-00000000000a'),
  'f/ff/f', 'Malformed topics are refused');

-- ---------------------------------------------------------------------------------------------
-- Live updates: the database sends a signal for every change, without any group data
-- ---------------------------------------------------------------------------------------------
select ok(
  exists (select 1 from realtime.messages
           where topic = 'group:' || current_setting('pocky.flat') and event = 'activity' and private
             and (payload ->> 'latest_id')::bigint >= current_setting('pocky.msg1')::bigint),
  'Posting a message signals "activity" on the group''s private channel');
select ok(
  exists (select 1 from realtime.messages where topic = 'group:' || current_setting('pocky.flat') and event = 'members' and private)
  and exists (select 1 from realtime.messages where topic = 'group:' || current_setting('pocky.flat') and event = 'group' and private),
  'Membership and group changes signal "members" and "group"');
select ok(
  (select bool_and(payload - 'id' = '{}'::jsonb) from realtime.messages
    where topic = 'group:' || current_setting('pocky.flat') and event in ('members', 'group')),
  'Signals carry no group data');

set local role authenticated;
set local request.jwt.claims = '{"sub":"e0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
do $$ begin perform set_config('pocky.solo', public.create_group('Solo', '🎉', 'sky', gen_random_uuid())::text, true); end $$;
select public.delete_group(current_setting('pocky.solo')::uuid);
set local role postgres;
select ok(
  exists (select 1 from realtime.messages where topic = 'group:' || current_setting('pocky.solo') and event = 'deleted' and private),
  'Deleting a group signals "deleted" to anyone still watching it');

select * from finish();
rollback;
