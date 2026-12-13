-- Pocky · your data: export and account deletion (pgTAP). Run with: npm run test:db
--
-- Phase 12: export_my_data() returns everything Pocky keeps about you, and nothing of anyone
-- else's beyond the names of who you shared with. An account is deleted (as the delete-account
-- Edge Function does, through auth.users) only after leaving every group; the books of the groups
-- it was in still add up: its past memberships stay, without the person, as "Deleted account".
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(22);

insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('fd200000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000911', now(), '{"provider":"phone"}', now(), now()),
  ('fd200000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000912', now(), '{"provider":"phone"}', now(), now()),
  ('fd200000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000913', now(), '{"provider":"phone"}', now(), now()),
  ('fd200000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000914', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'fd200000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Ben', onboarding_completed = true, upi_id = 'ben@okbank' where id = 'fd200000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', onboarding_completed = true where id = 'fd200000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', onboarding_completed = true where id = 'fd200000-0000-4000-8000-00000000000d';

create function pg_temp.uid(p_who text) returns uuid
language sql as $$ select ('fd200000-0000-4000-8000-00000000000' || p_who)::uuid $$;
create function pg_temp.as(p_who text) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(p_who), 'role', 'authenticated')::text, true)
$$;
create function pg_temp.balance(p_member uuid) returns bigint
language sql security definer as $$ select private.member_balance_paise(p_member) $$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.export_my_data()', 'public.account_deletion_blockers()']) f)
  and has_function_privilege('service_role', 'public.account_deletion_blockers_for(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.account_deletion_blockers_for(uuid)', 'execute'),
  'You export your own data and see what stops deletion; only the server checks for someone else'
);

-- ---------------------------------------------------------------------------------------------
-- Trip: Asha and Ben. Ben pays for dinner (₹900, half each); Asha pays him back.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('a');
do $$
begin
  perform set_config('pocky.g', public.create_group('Trip', '🏔️', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000912'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid) where user_id = 'fd200000-0000-4000-8000-00000000000a')::text, true);
end $$;
reset role;
set local role service_role;
select set_config('pocky.dinner', public.save_group_expense(pg_temp.uid('a'), current_setting('pocky.g')::uuid, gen_random_uuid(), 'Dinner', null, 'food',
  current_date, current_setting('pocky.mb')::uuid, 'UNEQUAL', 90000,
  jsonb_build_array(jsonb_build_object('member_id', current_setting('pocky.ma'), 'share_paise', 45000),
                    jsonb_build_object('member_id', current_setting('pocky.mb'), 'share_paise', 45000)), null)::text, true);
reset role;
set local role authenticated;
select pg_temp.as('b');
select public.respond_to_expense(current_setting('pocky.dinner')::uuid, 1, 'accepted', null, null);
select public.post_group_message(current_setting('pocky.g')::uuid, 'Dinner was great!');
select public.save_personal_expense(null, gen_random_uuid(), null, 'Books', null, 'education', null, 'upi', 120000, current_date);
select public.register_push_token('fcm-token-ben-phone-aaaaaaaaaaaaaaaaaaaa', 'Chrome on Android');
select pg_temp.as('a');
select public.save_personal_expense(null, gen_random_uuid(), null, 'Asha secret', null, 'food', null, 'upi', 5000, current_date);
select set_config('pocky.pay', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(), current_setting('pocky.ma')::uuid,
                                                        current_setting('pocky.mb')::uuid, 45000, current_date)::text, true);
select pg_temp.as('b');
select public.confirm_settlement(current_setting('pocky.pay')::uuid);

-- ---------------------------------------------------------------------------------------------
-- Export
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.export', public.export_my_data()::text, true);
select ok(
  (select array_agg(k order by k) from jsonb_object_keys(current_setting('pocky.export')::jsonb) k) @> array[
    'balances', 'bills', 'budgets', 'exported_at', 'format', 'group_expenses', 'group_messages', 'groups', 'inbox_transactions', 'merchant_rules',
    'notification_preferences', 'notifications', 'payments', 'personal_categories', 'personal_expenses', 'profile', 'push_devices', 'receipts',
    'savings_moves', 'statement_imports', 'version'],
  'The export has every part of your data'
);
select is(
  (current_setting('pocky.export')::jsonb -> 'profile') - array['id', 'created_at', 'updated_at', 'email', 'avatar_url', 'avatar_emoji', 'auth_provider'],
  jsonb_build_object('full_name', 'Ben', 'phone_number', '+919500000912', 'upi_id', 'ben@okbank'),
  'Your profile'
);
select is(
  (select jsonb_build_object('title', e ->> 'title', 'total', (e ->> 'total_paise')::bigint, 'you_paid', e -> 'you_paid', 'share', (e ->> 'your_share_paise')::bigint,
                             'status', e ->> 'status')
     from jsonb_array_elements(current_setting('pocky.export')::jsonb -> 'group_expenses') e),
  jsonb_build_object('title', 'Dinner', 'total', 90000, 'you_paid', true, 'share', 45000, 'status', 'approved'),
  'The group expenses you were in, with your share'
);
select is(
  (select jsonb_build_object('direction', p ->> 'direction', 'other', p ->> 'other_person', 'amount', (p ->> 'amount_paise')::bigint, 'status', p ->> 'status')
     from jsonb_array_elements(current_setting('pocky.export')::jsonb -> 'payments') p),
  jsonb_build_object('direction', 'received', 'other', 'Asha', 'amount', 45000, 'status', 'confirmed'),
  'Payments you made or received'
);
select ok(
  (current_setting('pocky.export')::jsonb #>> '{group_messages,0,message}') = 'Dinner was great!'
  and (current_setting('pocky.export')::jsonb #>> '{personal_expenses,0,title}') = 'Books'
  and jsonb_array_length(current_setting('pocky.export')::jsonb -> 'personal_expenses') = 1
  and (current_setting('pocky.export')::jsonb #>> '{personal_expenses,0,versions,0,title}') = 'Books'
  and (current_setting('pocky.export')::jsonb #>> '{push_devices,0,label}') = 'Chrome on Android'
  and jsonb_array_length(current_setting('pocky.export')::jsonb -> 'notifications') > 0,
  'Your messages, personal expenses (with versions), devices and notifications'
);
select ok(
  position('fcm-token-ben-phone' in current_setting('pocky.export')) = 0
  and position('919500000911' in current_setting('pocky.export')) = 0
  and position('Asha secret' in current_setting('pocky.export')) = 0,
  'Never a push token, another person''s phone number or anything of theirs'
);

-- ---------------------------------------------------------------------------------------------
-- Deletion: leave your groups first
-- ---------------------------------------------------------------------------------------------
select is(
  public.account_deletion_blockers(),
  jsonb_build_object('groups', jsonb_build_array(jsonb_build_object('id', current_setting('pocky.g')::uuid, 'name', 'Trip', 'emoji', '🏔️',
                                                                    'role', 'member', 'balance_paise', 0))),
  'Ben is still in Trip (settled)'
);
reset role;
set local role service_role;
select is(public.account_deletion_blockers_for(pg_temp.uid('b')) #>> '{groups,0,name}', 'Trip', 'The delete-account function sees the same');
reset role;
set local role authenticated;
select pg_temp.as('b');
select public.leave_group(current_setting('pocky.g')::uuid);
select is(public.account_deletion_blockers(), '{"groups": []}'::jsonb, 'Once he''s left, nothing stops deletion');
reset role;

select set_config('pocky.asha_balance', pg_temp.balance(current_setting('pocky.ma')::uuid)::text, true);
select set_config('pocky.entries', (select count(*) from public.journal_entries where group_id = current_setting('pocky.g')::uuid)::text, true);
select lives_ok($$ delete from auth.users where id = 'fd200000-0000-4000-8000-00000000000b' $$, 'Ben''s account is deleted (as delete-account does)');

select is(
  (select jsonb_build_object('user', user_id, 'phone', phone, 'name', invited_name, 'status', status, 'deleted', account_deleted_at is not null)
     from public.group_members where id = current_setting('pocky.mb')::uuid),
  jsonb_build_object('user', null, 'phone', null, 'name', 'Deleted account', 'status', 'left', 'deleted', true),
  'His membership of Trip stays, without him: "Deleted account"'
);
select ok(
  (select count(*) from public.journal_entries where group_id = current_setting('pocky.g')::uuid) = current_setting('pocky.entries')::bigint
  and (select count(*) from public.journal_entries where group_id = current_setting('pocky.g')::uuid and posted_by = pg_temp.uid('b')) = 0
  and exists (select 1 from public.expenses where id = current_setting('pocky.dinner')::uuid and status = 'approved'),
  'Trip''s books keep every entry; they only forget who posted them'
);
select is(
  (select coalesce(sum(p.amount_paise), 0)::bigint from public.postings p where p.group_id = current_setting('pocky.g')::uuid),
  0::bigint,
  'Trip''s books still balance'
);
select is(pg_temp.balance(current_setting('pocky.ma')::uuid), current_setting('pocky.asha_balance')::bigint, 'Asha''s balance is unchanged');
select ok(
  not exists (select 1 from public.profiles where id = pg_temp.uid('b'))
  and not exists (select 1 from public.personal_expenses where user_id = pg_temp.uid('b'))
  and not exists (select 1 from public.notifications where user_id = pg_temp.uid('b'))
  and not exists (select 1 from public.push_tokens where user_id = pg_temp.uid('b'))
  and not exists (select 1 from public.personal_journal_entries where user_id = pg_temp.uid('b')),
  'Everything that was only his is gone'
);
select ok(
  not exists (select 1 from public.notifications where data::text like '%"Ben"%')
  and exists (select 1 from public.notifications where user_id = pg_temp.uid('a') and data ->> 'actor' = 'Deleted account'),
  'Asha''s notifications no longer name him'
);
select ok(
  exists (select 1 from public.personal_expenses where user_id = pg_temp.uid('a') and title = 'Asha secret'),
  'Asha''s own data is untouched'
);

-- ---------------------------------------------------------------------------------------------
-- An account deleted while still in a group (from the dashboard: the app never does this)
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('c');
do $$
begin
  perform set_config('pocky.g2', public.create_group('Flat', '🏠', 'sky', gen_random_uuid())::text, true);
  perform set_config('pocky.md', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g2')::uuid, '+919500000914'))::text, true);
end $$;
reset role;
delete from auth.users where id = 'fd200000-0000-4000-8000-00000000000c';
select is(
  (select jsonb_agg(jsonb_build_object('name', coalesce(p.full_name, m.invited_name), 'status', m.status, 'role', m.role) order by m.status)
     from public.group_members m left join public.profiles p on p.id = m.user_id where m.group_id = current_setting('pocky.g2')::uuid),
  jsonb_build_array(jsonb_build_object('name', 'Dev', 'status', 'active', 'role', 'admin'),
                    jsonb_build_object('name', 'Deleted account', 'status', 'left', 'role', 'member')),
  'Its membership ends, and the group keeps an admin'
);
select ok(exists (select 1 from public.groups where id = current_setting('pocky.g2')::uuid), 'The group stays, for whoever is left');

select throws_ok(
  $$ update public.group_members set account_deleted_at = now() where id = current_setting('pocky.md')::uuid $$,
  '23514', null,
  'Only a past membership, without a person, can be a deleted account''s'
);
set local role anon;
select throws_ok($$ select public.export_my_data() $$, '42501', null, 'Signed-out visitors export nothing');
reset role;

select * from finish();
rollback;
