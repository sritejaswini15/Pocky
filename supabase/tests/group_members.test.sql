-- Pocky · group members, pending (phone) memberships and invitation links (pgTAP).
-- Run with: npm run test:db
--
-- Same approach as groups.test.sql: verified phone users are inserted into auth.users (the profile
-- trigger creates their profiles), and each "request" switches to the authenticated (or anon) role
-- with that user's JWT claims, as PostgREST does. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(73);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin), Bilal and Chitra (members), Dev (joins by link), Esha's number (never
-- registers as herself), a user who hasn't finished onboarding, and Farid (an outsider)
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('d0000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919700000001', now(), '{"provider":"phone"}', now(), now()),
  ('d0000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919700000002', now(), '{"provider":"phone"}', now(), now()),
  ('d0000000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919700000003', now(), '{"provider":"phone"}', now(), now()),
  ('d0000000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919700000004', now(), '{"provider":"phone"}', now(), now()),
  ('d0000000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919700000005', now(), '{"provider":"phone"}', now(), now()),
  ('d0000000-0000-4000-8000-00000000000f', 'authenticated', 'authenticated', '919700000006', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', avatar_emoji = '🦊', onboarding_completed = true where id = 'd0000000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Bilal', avatar_emoji = '🐼', onboarding_completed = true where id = 'd0000000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', avatar_emoji = '🌼', onboarding_completed = true where id = 'd0000000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', avatar_emoji = '🐯', onboarding_completed = true where id = 'd0000000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Farid', avatar_emoji = '🐸', onboarding_completed = true where id = 'd0000000-0000-4000-8000-00000000000f';
-- …000e has a profile but has not finished onboarding.

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  not has_column_privilege('authenticated', 'public.group_members', 'phone', 'select')
  and not has_column_privilege('authenticated', 'public.group_members', 'invite_token_hash', 'select')
  and not has_column_privilege('authenticated', 'public.group_members', 'invited_name', 'select')
  and has_column_privilege('authenticated', 'public.group_members', 'status', 'select'),
  'Members can read membership status through RLS, but not phone numbers or invitation hashes'
);
select ok(
  has_function_privilege('anon', 'public.get_group_invite(text)', 'execute')
  and not has_function_privilege('anon', 'public.accept_group_invite(text)', 'execute')
  and not has_function_privilege('anon', 'public.add_group_member_by_phone(uuid, text, text)', 'execute')
  and not has_function_privilege('anon', 'public.add_group_member_by_user(uuid, uuid)', 'execute')
  and not has_function_privilege('anon', 'public.remove_group_member(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.set_group_member_role(uuid, text)', 'execute')
  and not has_function_privilege('anon', 'public.resend_group_invite(uuid)', 'execute'),
  'Signed-out visitors can only look up an invitation'
);
select ok(
  not has_function_privilege('authenticated', 'private.claim_pending_membership(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.add_registered_member(uuid, uuid, text)', 'execute')
  and not has_function_privilege('authenticated', 'private.new_invite_token()', 'execute'),
  'Internal membership helpers cannot be called through the API'
);

-- ---------------------------------------------------------------------------------------------
-- Adding a registered user by phone
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$ begin perform set_config('pocky.flat', public.create_group('Flat 4B', '🏠', 'mint', gen_random_uuid())::text, true); end $$;

do $$
declare r record;
begin
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000002');
  perform set_config('pocky.bilal', r.member_id::text, true);
  perform set_config('pocky.result', r.member_status || '/' || coalesce(r.invite_token, 'no token'), true);
end $$;
select is(current_setting('pocky.result'), 'active/no token',
  'A registered Pocky user added by phone joins straight away, with no invitation');
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000002'),
  'PKY06', null, 'Adding someone who is already in the group is refused');
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '98765 43210'),
  '22023', null, 'Phone numbers must be in international format');

-- ---------------------------------------------------------------------------------------------
-- Inviting a number with no Pocky account: a pending membership and a link
-- ---------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000099', '  Esha  ');
  perform set_config('pocky.esha', r.member_id::text, true);
  perform set_config('pocky.token1', r.invite_token, true);
  perform set_config('pocky.result',
    r.member_status || '/' || char_length(r.invite_token) || '/' || (r.invite_expires_at > now() + interval '6 days 23 hours'), true);
end $$;
select is(current_setting('pocky.result'), 'pending/43/true',
  'An unregistered number becomes a pending membership with a 43-character link valid for 7 days');
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000099'),
  'PKY06', null, 'The same number cannot be invited twice');

set local role postgres;
select ok(
  (select invite_token_hash = encode(extensions.digest(convert_to(current_setting('pocky.token1'), 'UTF8'), 'sha256'), 'hex')
     from public.group_members where id = current_setting('pocky.esha')::uuid)
  and not exists (select 1 from public.group_members m where strpos(to_jsonb(m)::text, current_setting('pocky.token1')) > 0),
  'Only a SHA-256 hash of the invitation token is stored'
);
select results_eq(
  format($$select user_id is null, phone, invited_name, status from public.group_members where id = %L$$, current_setting('pocky.esha')),
  $$values (true, '+919700000099', 'Esha', 'pending')$$,
  'The pending membership holds the number and the name the inviter typed (tidied)'
);
select ok(
  not exists (
    select 1 from public.group_activity
     where group_id = current_setting('pocky.flat')::uuid and details::text like '%9700000099%'
  ),
  'The activity log, which every member sees, never contains the invited number'
);

-- ---------------------------------------------------------------------------------------------
-- Who sees which phone numbers
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format('select full_name, status, role, phone from public.get_group_members(%L)', current_setting('pocky.flat')),
  $$values ('Asha', 'active', 'admin', '+919700000001'), ('Bilal', 'active', 'member', null), ('Esha', 'pending', 'member', '+919700000099')$$,
  'An admin sees the members, the pending invitation and the number they invited'
);

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format('select full_name, phone, phone_last4 from public.get_group_members(%L)', current_setting('pocky.flat')),
  $$values ('Asha', null, '0001'), ('Bilal', '+919700000002', '0002'), ('Esha', null, '0099')$$,
  'Other members see only the last four digits; each member sees their own number'
);
select throws_ok('select phone from public.group_members', '42501', null,
  'Phone numbers cannot be read from the table directly');
select results_eq('select pending_count, member_count, can_add_members from public.list_my_groups()',
  $$values (1, 2, true)$$, 'Group cards count members and pending invitations');

-- ---------------------------------------------------------------------------------------------
-- Looking up a link before signing in
-- ---------------------------------------------------------------------------------------------
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select results_eq(
  format('select group_name, invited_name, inviter_name, member_count, invite_status from public.get_group_invite(%L)', current_setting('pocky.token1')),
  $$values ('Flat 4B', 'Esha', 'Asha', 2, 'pending')$$,
  'Anyone with the link can see what it is an invitation to, before signing in'
);
select is_empty($$select * from public.get_group_invite('not-a-real-token-but-long-enough-123')$$,
  'An unknown token reveals nothing');
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.token1')),
  '42501', null, 'Signed-out visitors cannot accept an invitation');

-- ---------------------------------------------------------------------------------------------
-- Who may add people
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select lives_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000003'),
  'Members can add people while the group allows it');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
update public.groups set members_can_add = false where id = current_setting('pocky.flat')::uuid;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000004'),
  '42501', null, 'Once an admin turns that off, only admins can add people');
update public.groups set members_can_add = true where id = current_setting('pocky.flat')::uuid;

set local role postgres;
select is((select members_can_add from public.groups where id = current_setting('pocky.flat')::uuid), false,
  'Members cannot change who may add people');
select is(
  (select details from public.group_activity where group_id = current_setting('pocky.flat')::uuid and kind = 'permissions_changed'),
  '{"members_can_add": false}'::jsonb,
  'Changing that setting is recorded');

set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
update public.groups set members_can_add = true where id = current_setting('pocky.flat')::uuid;

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000f","role":"authenticated"}';
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000007'),
  '42501', null, 'People outside the group cannot add members');
select is_empty(format('select * from public.get_group_members(%L)', current_setting('pocky.flat')),
  'People outside the group cannot see its members');
select is_empty('select id from public.group_members', 'People outside the group cannot read its memberships');

-- ---------------------------------------------------------------------------------------------
-- Adding people you know (existing Pocky users you share a group with)
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$ begin perform set_config('pocky.cricket', public.create_group('Cricket', '⚽', 'sky', gen_random_uuid())::text, true); end $$;
select results_eq(format('select full_name from public.suggest_group_members(%L)', current_setting('pocky.cricket')),
  $$values ('Asha'), ('Chitra')$$, 'Suggestions are people you already share a group with');
select lives_ok(
  format('select public.add_group_member_by_user(%L, %L)', current_setting('pocky.cricket'), 'd0000000-0000-4000-8000-00000000000c'),
  'You can add someone you share a group with');
select results_eq(format('select full_name from public.suggest_group_members(%L)', current_setting('pocky.cricket')),
  $$values ('Asha')$$, 'People already in the group are not suggested');
select throws_ok(
  format('select public.add_group_member_by_user(%L, %L)', current_setting('pocky.cricket'), 'd0000000-0000-4000-8000-00000000000f'),
  '42501', null, 'People you share no group with can only be added by phone number');

-- ---------------------------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------------------------
set local role postgres;
do $$
begin
  perform set_config('pocky.asha', (select id::text from public.group_members
    where group_id = current_setting('pocky.flat')::uuid and user_id = 'd0000000-0000-4000-8000-00000000000a'), true);
  perform set_config('pocky.chitra', (select id::text from public.group_members
    where group_id = current_setting('pocky.flat')::uuid and user_id = 'd0000000-0000-4000-8000-00000000000c'), true);
end $$;

set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.bilal'), 'admin'),
  '42501', null, 'Members cannot make themselves admins');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select lives_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.bilal'), 'admin'),
  'Admins can make a member an admin');
-- Asha and Bilal joined in the same transaction here, so compare as a set (their order is a tie).
select set_eq(
  format($$select full_name, role from public.get_group_members(%L) where status = 'active'$$, current_setting('pocky.flat')),
  $$values ('Asha', 'admin'), ('Bilal', 'admin'), ('Chitra', 'member')$$,
  'The new admin is listed with the other admins');
select lives_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.bilal'), 'member'),
  'Admins can make an admin a member again');
select throws_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.asha'), 'member'),
  'PKY08', null, 'A group always keeps at least one admin');
select throws_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.esha'), 'admin'),
  '22023', null, 'Pending invitees cannot be given a role');
select throws_ok(format('select public.set_group_member_role(%L, %L)', current_setting('pocky.bilal'), 'owner'),
  '22023', null, 'Only admin and member are roles');
select is((select count(*)::int from public.group_activity where group_id = current_setting('pocky.flat')::uuid and kind = 'role_changed'), 2,
  'Role changes are recorded');

-- ---------------------------------------------------------------------------------------------
-- Removing members: the row (and later their financial history) stays
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.chitra')),
  '42501', null, 'Members cannot remove other members');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.asha')),
  'PKY07', null, 'Admins leave rather than remove themselves');

set local role postgres;
create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint language sql stable set search_path = '' as $$
  select case when p_member_id = current_setting('pocky.chitra')::uuid then 1500::bigint else 0::bigint end;
$$;
set local role authenticated;
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.chitra')),
  'PKY01', null, 'Someone with an unsettled balance cannot be removed');
set local role postgres;
create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint language sql stable set search_path = '' as $$ select 0::bigint; $$;

set local role authenticated;
select lives_ok(format('select public.remove_group_member(%L)', current_setting('pocky.chitra')),
  'Admins can remove a member');
set local role postgres;
select results_eq(
  format('select status, removed_by, left_at is not null from public.group_members where id = %L', current_setting('pocky.chitra')),
  $$values ('removed', 'd0000000-0000-4000-8000-00000000000a'::uuid, true)$$,
  'A removed member''s row is kept, so their history stays with the group');

set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000c","role":"authenticated"}';
select results_eq('select name from public.list_my_groups()', $$values ('Cricket')$$,
  'A removed member no longer sees the group');
select is_empty(format('select * from public.get_group_members(%L)', current_setting('pocky.flat')),
  '… or its members');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select lives_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000003'),
  'A removed member can be added again');
set local role postgres;
select results_eq(
  format($$select count(*)::int, min(status), bool_and(id = %L) from public.group_members
            where group_id = %L and user_id = 'd0000000-0000-4000-8000-00000000000c'$$,
         current_setting('pocky.chitra'), current_setting('pocky.flat')),
  $$values (1, 'active', true)$$,
  'They come back on their original membership');

-- ---------------------------------------------------------------------------------------------
-- Cancelling and re-sending invitations
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$
declare r record;
begin
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000098', 'Farah');
  perform set_config('pocky.farah', r.member_id::text, true);
  perform set_config('pocky.token_farah', r.invite_token, true);
end $$;
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.esha')),
  '42501', null, 'Members cannot cancel other people''s invitations');
select lives_ok(format('select public.remove_group_member(%L)', current_setting('pocky.farah')),
  'Whoever sent an invitation can cancel it');
select is_empty(format($$select 1 from public.get_group_members(%L) where full_name = 'Farah'$$, current_setting('pocky.flat')),
  'Cancelled invitations drop off the member list');

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select results_eq(format('select invite_status from public.get_group_invite(%L)', current_setting('pocky.token_farah')),
  $$values ('cancelled')$$, 'A cancelled link says so');

set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.token_farah')),
  'PKY09', null, 'A cancelled invitation cannot be accepted');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.token2', (select invite_token from public.resend_group_invite(current_setting('pocky.esha')::uuid)), true);
end $$;
select ok(current_setting('pocky.token2') <> current_setting('pocky.token1') and char_length(current_setting('pocky.token2')) = 43,
  'Inviting again issues a new link');
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select is_empty(format('select * from public.get_group_invite(%L)', current_setting('pocky.token1')),
  'The previous link stops working');

-- ---------------------------------------------------------------------------------------------
-- Expiry
-- ---------------------------------------------------------------------------------------------
set local role postgres;
update public.group_members set invite_expires_at = now() - interval '1 minute' where id = current_setting('pocky.esha')::uuid;
set local role anon;
select results_eq(format('select invite_status from public.get_group_invite(%L)', current_setting('pocky.token2')),
  $$values ('expired')$$, 'An expired link says so');
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.token2')),
  'PKY10', null, 'An expired invitation cannot be accepted');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.token3', (select invite_token from public.resend_group_invite(current_setting('pocky.esha')::uuid)), true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Accepting a link
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000e","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.token3')),
  '42501', null, 'You finish setting up your profile before joining');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select is(public.accept_group_invite(current_setting('pocky.token3')), current_setting('pocky.flat')::uuid,
  'Accepting a link joins the group');
set local role postgres;
select results_eq(
  format('select user_id, status from public.group_members where id = %L', current_setting('pocky.esha')),
  $$values ('d0000000-0000-4000-8000-00000000000d'::uuid, 'active')$$,
  'The account is attached to the pending membership itself');

set local role authenticated;
select is(public.accept_group_invite(current_setting('pocky.token3')), current_setting('pocky.flat')::uuid,
  'Opening the link again is harmless');
select results_eq(format('select invite_status from public.get_group_invite(%L)', current_setting('pocky.token3')),
  $$values ('joined')$$, 'The link tells the person who used it that they are in');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000f","role":"authenticated"}';
select throws_ok(format('select public.accept_group_invite(%L)', current_setting('pocky.token3')),
  'PKY11', null, 'A link works once: nobody else can use it afterwards');

set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select ok(
  exists (select 1 from public.get_group_activity(current_setting('pocky.flat')::uuid, 50)
           where kind = 'member_joined' and actor_id = 'd0000000-0000-4000-8000-00000000000d'),
  'Joining is recorded');

-- ---------------------------------------------------------------------------------------------
-- Verifying the invited number claims the pending membership
-- ---------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000097', 'Gita');
  perform set_config('pocky.gita', r.member_id::text, true);
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000096', 'Hari');
  perform set_config('pocky.hari', r.member_id::text, true);
  select * into r from public.add_group_member_by_phone(current_setting('pocky.flat')::uuid, '+919700000095', 'Ivy');
  perform set_config('pocky.ivy', r.member_id::text, true);
end $$;

set local role postgres;
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values ('d0000000-0000-4000-8000-000000000010', 'authenticated', 'authenticated', '919700000097', now(), '{"provider":"phone"}', now(), now());
select results_eq(
  format('select user_id, status from public.group_members where id = %L', current_setting('pocky.gita')),
  $$values ('d0000000-0000-4000-8000-000000000010'::uuid, 'active')$$,
  'Verifying the invited number at sign-up attaches the new account to the pending membership');

insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values ('d0000000-0000-4000-8000-000000000011', 'authenticated', 'authenticated', '919700000096', null, '{"provider":"phone"}', now(), now());
select is((select status from public.group_members where id = current_setting('pocky.hari')::uuid), 'pending',
  'An unverified number claims nothing');
update auth.users set phone_confirmed_at = now() where id = 'd0000000-0000-4000-8000-000000000011';
select is((select status from public.group_members where id = current_setting('pocky.hari')::uuid), 'active',
  '… until it is verified');

-- Chitra, already a member, verifies the number Ivy was invited on.
update auth.users set phone = '919700000095' where id = 'd0000000-0000-4000-8000-00000000000c';
select results_eq(
  format('select status, user_id is null from public.group_members where id = %L', current_setting('pocky.ivy')),
  $$values ('removed', true)$$,
  'A member who verifies an invited number keeps their own membership, and the invitation closes');
select is(
  (select count(*)::int from public.group_members
    where group_id = current_setting('pocky.flat')::uuid and user_id = 'd0000000-0000-4000-8000-00000000000c' and status = 'active'),
  1, '… and they are in the group once');

-- ---------------------------------------------------------------------------------------------
-- Leaving keeps the record
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000d","role":"authenticated"}';
select lives_ok(format('select public.leave_group(%L)', current_setting('pocky.flat')), 'Members can leave');
set local request.jwt.claims = '{"sub":"d0000000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format($$select status from public.get_group_members(%L) where user_id = 'd0000000-0000-4000-8000-00000000000d'$$, current_setting('pocky.flat')),
  $$values ('left')$$, 'Former members stay on the record');

-- ---------------------------------------------------------------------------------------------
-- Archived groups and limits
-- ---------------------------------------------------------------------------------------------
do $$ begin perform public.set_group_archived(current_setting('pocky.flat')::uuid, true); end $$;
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000094'),
  'PKY03', null, 'Archived groups cannot gain members');
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.bilal')),
  'PKY03', null, '… or lose them');
do $$ begin perform public.set_group_archived(current_setting('pocky.flat')::uuid, false); end $$;

set local role postgres;
insert into public.group_members (group_id, phone, status, role, joined_at, added_by, added_at)
select current_setting('pocky.cricket')::uuid, '+9196000' || lpad(i::text, 5, '0'), 'pending', 'member', null,
       'd0000000-0000-4000-8000-00000000000a', now()
  from generate_series(1, 50) i;
set local role authenticated;
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000094'),
  'PKY05', null, 'Adding people is rate-limited per person');

set local role postgres;
delete from public.group_members where group_id = current_setting('pocky.cricket')::uuid and phone like '+9196000%';
insert into public.group_members (group_id, phone, status, role, joined_at, added_by, added_at)
select current_setting('pocky.flat')::uuid, '+9196000' || lpad(i::text, 5, '0'), 'pending', 'member', null, null, now()
  from generate_series(1, 100) i;
set local role authenticated;
select throws_ok(
  format('select * from public.add_group_member_by_phone(%L, %L)', current_setting('pocky.flat'), '+919700000094'),
  'PKY04', null, 'A group holds at most 100 members and invitations');

select * from finish();
rollback;
