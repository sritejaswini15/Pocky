-- Pocky · profile creation and identity sync (pgTAP). Run with: npm run test:db
--
-- These tests write auth.users / auth.identities rows directly, shaped like the rows Supabase
-- Auth writes for Google and phone sign-ups, to exercise the triggers without a live OAuth
-- provider. Everything runs inside a transaction and is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(22);

-- ---------------------------------------------------------------------------------------------
-- Google sign-up: GoTrue inserts the user, adds the identity, then confirms the email.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (
  'a0000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', 'Ananya.Rao@Gmail.com',
  '{"provider":"google","providers":["google"]}',
  '{"full_name":"  Ananya   Rao ","avatar_url":"https://lh3.googleusercontent.com/a/photo","email_verified":true}',
  now(), now()
);

select is(
  (select count(*)::int from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'),
  0,
  'Google user with an unconfirmed email has no profile yet'
);

update auth.users set email_confirmed_at = now() where id = 'a0000000-0000-4000-8000-00000000000a';

select results_eq(
  $$select full_name, email, phone_number, avatar_url, auth_provider, onboarding_completed
      from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'$$,
  $$values ('Ananya Rao'::text, 'ananya.rao@gmail.com'::text, null::text,
            'https://lh3.googleusercontent.com/a/photo'::text, 'google'::text, false)$$,
  'Confirmed Google user gets one profile with cleaned name, verified email and avatar'
);

-- Signing in again (GoTrue touches the row) must not duplicate or overwrite anything.
update public.profiles set full_name = 'Ananya', avatar_emoji = '🦋', onboarding_completed = true
 where id = 'a0000000-0000-4000-8000-00000000000a';
update auth.users
   set email_confirmed_at = now(), raw_user_meta_data = raw_user_meta_data || '{"full_name":"Changed At Google"}'
 where id = 'a0000000-0000-4000-8000-00000000000a';

select is(
  (select count(*)::int from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'),
  1,
  'Returning Google user still has exactly one profile'
);
select is(
  (select full_name from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'),
  'Ananya',
  'Returning user keeps the name they chose'
);

-- ---------------------------------------------------------------------------------------------
-- Google user created already-confirmed (single insert) also gets exactly one profile.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (
  'a0000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', 'kabir@example.com', now(),
  '{"provider":"google","providers":["google"]}',
  '{"name":"Kabir Mehta","picture":"http://insecure.example/p.png"}',
  now(), now()
);
select results_eq(
  $$select full_name, avatar_url from public.profiles where id = 'a0000000-0000-4000-8000-00000000000b'$$,
  $$values ('Kabir Mehta'::text, null::text)$$,
  'Falls back to the "name" claim and refuses non-https avatar URLs'
);

-- ---------------------------------------------------------------------------------------------
-- Phone sign-up: requesting an OTP creates an unconfirmed user; verifying confirms it.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values (
  'b0000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919876500001',
  '{"provider":"phone","providers":["phone"]}',
  '{"full_name":"Injected Name","avatar_url":"https://evil.example/x.png"}',
  now(), now()
);

select is(
  (select count(*)::int from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'),
  0,
  'Requesting an OTP (unconfirmed phone) creates no profile'
);

update auth.users set phone_confirmed_at = now() where id = 'b0000000-0000-4000-8000-00000000000a';

select results_eq(
  $$select phone_number, email, full_name, avatar_url, auth_provider
      from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'$$,
  $$values ('+919876500001'::text, null::text, null::text, null::text, 'phone'::text)$$,
  'Verified phone user gets a profile with the E.164 number; client-supplied metadata is ignored'
);

-- A pending phone change is not the profile number until verified.
update auth.users set phone_change = '919876500002', phone_change_sent_at = now()
 where id = 'b0000000-0000-4000-8000-00000000000a';
select is(
  (select phone_number from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'),
  '+919876500001',
  'Unverified new number does not reach the profile'
);
update auth.users set phone = '919876500002', phone_change = '', phone_confirmed_at = now()
 where id = 'b0000000-0000-4000-8000-00000000000a';
select is(
  (select phone_number from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'),
  '+919876500002',
  'Verified phone change updates the profile number'
);

-- ---------------------------------------------------------------------------------------------
-- Linking Google to a phone account fills only missing details (never overwrites).
-- ---------------------------------------------------------------------------------------------
insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
values (
  'google-sub-123', 'b0000000-0000-4000-8000-00000000000a',
  '{"sub":"google-sub-123","email":"phone.user@gmail.com","full_name":"From Google","avatar_url":"https://lh3.googleusercontent.com/a/linked"}',
  'google', now(), now()
);
select results_eq(
  $$select full_name, avatar_url from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'$$,
  $$values ('From Google'::text, 'https://lh3.googleusercontent.com/a/linked'::text)$$,
  'Linking Google fills a missing name and avatar'
);
update auth.users set email = 'phone.user@gmail.com', email_confirmed_at = now()
 where id = 'b0000000-0000-4000-8000-00000000000a';
select is(
  (select email from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'),
  'phone.user@gmail.com',
  'Verified email from the linked Google account is mirrored'
);
select is(
  (select auth_provider from public.profiles where id = 'b0000000-0000-4000-8000-00000000000a'),
  'phone',
  'auth_provider keeps the original sign-up method'
);

insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
values (
  'google-sub-456', 'a0000000-0000-4000-8000-00000000000a',
  '{"sub":"google-sub-456","full_name":"Other","avatar_url":"https://lh3.googleusercontent.com/a/other"}',
  'google', now(), now()
);
select results_eq(
  $$select full_name, avatar_url from public.profiles where id = 'a0000000-0000-4000-8000-00000000000a'$$,
  $$values ('Ananya'::text, 'https://lh3.googleusercontent.com/a/photo'::text)$$,
  'Linking never overwrites existing name or avatar'
);

-- ---------------------------------------------------------------------------------------------
-- Constraints and privileges
-- ---------------------------------------------------------------------------------------------
select throws_ok(
  $$update public.profiles set onboarding_completed = false where id = 'a0000000-0000-4000-8000-00000000000a'$$,
  '23514', null, 'Onboarding cannot be reverted'
);
select throws_ok(
  $$update public.profiles set full_name = repeat('x', 61) where id = 'a0000000-0000-4000-8000-00000000000b'$$,
  '23514', null, 'Names longer than 60 characters are rejected'
);
select lives_ok(
  $$update public.profiles set avatar_emoji = '🧑🏽‍💻' where id = 'a0000000-0000-4000-8000-00000000000b'$$,
  'Multi-code-point emoji avatars are accepted'
);
select throws_ok(
  $$update public.profiles set phone_number = '9876500001' where id = 'b0000000-0000-4000-8000-00000000000a'$$,
  '23514', null, 'Phone numbers must be E.164'
);

select ok(
  (select relrowsecurity from pg_class where oid = 'public.profiles'::regclass),
  'RLS is enabled on profiles'
);
select ok(
  not has_table_privilege('anon', 'public.profiles', 'select'),
  'anon has no access to profiles'
);
select ok(
  not has_table_privilege('authenticated', 'public.profiles', 'insert')
  and not has_table_privilege('authenticated', 'public.profiles', 'delete'),
  'authenticated users cannot insert or delete profiles'
);
select ok(
  has_column_privilege('authenticated', 'public.profiles', 'full_name', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'email', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'phone_number', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'auth_provider', 'update'),
  'authenticated users may update only the permitted columns'
);

-- Deleting the auth user removes the profile.
delete from auth.users where id = 'a0000000-0000-4000-8000-00000000000b';
select is(
  (select count(*)::int from public.profiles where id = 'a0000000-0000-4000-8000-00000000000b'),
  0,
  'Profile is removed with its auth user'
);

select * from finish();
rollback;
