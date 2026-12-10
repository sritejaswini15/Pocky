-- Pocky · expense approvals and disputes (pgTAP). Run with: npm run test:db
--
-- Phase 8: a shared expense counts once everyone in it, and whoever paid, has accepted it. It is
-- saved as version 1, waiting; anyone in it can accept it, dispute it or ask for a correction
-- (with a note); whoever added it corrects it with a new version, answered afresh; earlier
-- versions and every answer are kept for good. Only approved versions are in the books: an
-- approved expense can be corrected too, and its approved version stays in force until the
-- correction is approved (or withdrawn). Invited people without an account are confirmed for by
-- whoever added the expense, or answer through an expiring share link. Saves and corrections run
-- as the service role, as the Edge Functions do; answers as the authenticated role with a user's
-- claims (or anon, through a link); "Studio" as postgres. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(107);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin of Trip, who adds the expenses), Ben, Chitra and Dev (members), Isha
-- (invited by phone, no account), Sam (an outsider).
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f8a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000801', now(), '{"provider":"phone"}', now(), now()),
  ('f8a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000802', now(), '{"provider":"phone"}', now(), now()),
  ('f8a00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000803', now(), '{"provider":"phone"}', now(), now()),
  ('f8a00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000804', now(), '{"provider":"phone"}', now(), now()),
  ('f8a00000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919500000806', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'f8a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Ben', onboarding_completed = true where id = 'f8a00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', onboarding_completed = true where id = 'f8a00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Dev', onboarding_completed = true where id = 'f8a00000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f8a00000-0000-4000-8000-00000000000e';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.as(letter)                         the next statements run as a(sha), b(en), c(hitra), d(ev) or s(am)
--   pg_temp.anon()                             … or signed out
--   pg_temp.m(letter)                          a membership of Trip: a, b, c, d, i(sha, invited)
--   pg_temp.shares(letters, amounts)           [{member_id, share_paise}, …]
--   pg_temp.save(title, total, paid_by, letters, amounts)          save_group_expense (UNEQUAL), added by Asha
--   pg_temp.revise(expense, base, title, total, paid_by, letters, amounts, note, request, user)   revise_group_expense
--   pg_temp.respond(expense, version, decision, note, suggested)   respond_to_expense, as the caller
--   pg_temp.entries(expense)                   the kinds of its journal entries, in order
--   pg_temp.versions(expense)                  its versions: number, status, origin
create function pg_temp.uid(p_who text) returns uuid
language sql as $$ select ('f8a00000-0000-4000-8000-00000000000' || case p_who when 's' then 'e' else p_who end)::uuid $$;
create function pg_temp.as(p_who text) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.uid(p_who), 'role', 'authenticated')::text, true)
$$;
create function pg_temp.anon() returns void
language sql as $$ select set_config('request.jwt.claims', '{"role":"anon"}', true) $$;
create function pg_temp.m(p_who text) returns uuid
language sql as $$ select current_setting('pocky.m' || p_who)::uuid $$;
create function pg_temp.shares(p_members text[], p_amounts bigint[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', pg_temp.m(t.m), 'share_paise', t.s) order by t.n), '[]'::jsonb)
    from unnest(p_members, p_amounts) with ordinality as t(m, s, n)
$$;
create function pg_temp.save(p_title text, p_total bigint, p_paid_by text, p_members text[], p_amounts bigint[]) returns uuid
language sql as $$
  select public.save_group_expense(pg_temp.uid('a'), current_setting('pocky.g')::uuid, gen_random_uuid(), p_title, null, 'food',
                                   current_date, pg_temp.m(p_paid_by), 'UNEQUAL', p_total, pg_temp.shares(p_members, p_amounts), null)
$$;
create function pg_temp.revise(p_expense text, p_base integer, p_title text, p_total bigint, p_paid_by text, p_members text[],
                               p_amounts bigint[], p_note text default null, p_request uuid default gen_random_uuid(),
                               p_user text default 'a') returns jsonb
language sql as $$
  select public.revise_group_expense(pg_temp.uid(p_user), p_expense::uuid, p_base, p_request, p_note, p_title, null, 'food',
                                     current_date, pg_temp.m(p_paid_by), 'UNEQUAL', p_total, pg_temp.shares(p_members, p_amounts), null)
$$;
create function pg_temp.respond(p_expense text, p_version integer, p_decision text, p_note text default null, p_suggested bigint default null)
returns text
language sql as $$ select public.respond_to_expense(p_expense::uuid, p_version, p_decision, p_note, p_suggested) $$;
create function pg_temp.entries(p_expense text) returns table (kind text)
language sql as $$ select j.kind from public.journal_entries j where j.expense_id = p_expense::uuid order by j.id $$;
create function pg_temp.versions(p_expense text) returns table (version_number integer, status text, origin text)
language sql as $$
  select v.version_number, v.status, v.origin from public.expense_versions v where v.expense_id = p_expense::uuid order by v.version_number
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  has_any_column_privilege('authenticated', 'public.expense_approvals', 'select')
  and not (select bool_or(has_table_privilege('authenticated', 'public.expense_approvals', p))
             from unnest(array['insert', 'update', 'delete', 'truncate']) as p)
  and not has_any_column_privilege('anon', 'public.expense_approvals', 'select')
  and not has_any_column_privilege('authenticated', 'public.expense_share_links', 'select')
  and not has_any_column_privilege('anon', 'public.expense_share_links', 'select'),
  'Members read the answers; nobody writes them directly; share links are read by nobody'
);
select ok(
  has_column_privilege('authenticated', 'public.expense_versions', 'status', 'select')
  and has_column_privilege('authenticated', 'public.expense_versions', 'change_note', 'select')
  and not has_column_privilege('authenticated', 'public.expense_versions', 'creation_request_id', 'select')
  and has_column_privilege('authenticated', 'public.expenses', 'approved_version', 'select'),
  'Members read every version''s review, but not a correction''s retry key'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.respond_to_expense(uuid, integer, text, text, bigint)',
                       'public.confirm_expense_for_member(uuid, integer, uuid)',
                       'public.withdraw_expense_correction(uuid, integer)',
                       'public.create_expense_share_link(uuid, uuid)',
                       'public.get_expense_details(uuid)',
                       'public.list_my_expense_reviews()']) as f)
  and (select bool_and(has_function_privilege('anon', f, 'execute'))
         from unnest(array['public.get_shared_expense(text)', 'public.respond_to_shared_expense(text, integer, text, text, bigint)']) as f)
  and (select bool_and(has_function_privilege('service_role', f, 'execute') and not has_function_privilege('authenticated', f, 'execute'))
         from unnest(array['public.revise_group_expense(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, text, bigint, jsonb, jsonb)',
                           'public.revise_receipt_split(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, jsonb, jsonb, jsonb)']) as f)
  and not has_function_privilege('authenticated', 'private.review_expense(uuid, uuid, boolean)', 'execute'),
  'Members answer through functions; share links work signed out; only the server corrects (with the engine''s shares)'
);

-- ---------------------------------------------------------------------------------------------
-- The group
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('a');
do $$
begin
  perform set_config('pocky.g', public.create_group('Trip', '🏔️', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000802'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000803'))::text, true);
  perform set_config('pocky.md', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000804'))::text, true);
  perform set_config('pocky.mi', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000805', 'Isha'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f8a00000-0000-4000-8000-00000000000a')::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Saving: version 1, waiting for answers
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.dinner', pg_temp.save('Dinner', 90000, 'a', array['a', 'b', 'c'], array[30000, 30000, 30000])::text, true);
select set_config('pocky.book', pg_temp.save('Book', 50000, 'a', array['a'], array[50000])::text, true);
select set_config('pocky.cab', pg_temp.save('Cab', 40000, 'b', array['a', 'c'], array[20000, 20000])::text, true);

set local role postgres;
select results_eq(
  format('select status, latest_version, approved_version from public.expenses where id = %L', current_setting('pocky.dinner')),
  $$values ('pending', 1, null::integer)$$,
  'A shared expense is saved as version 1, waiting for answers'
);
select results_eq(
  format('select * from pg_temp.versions(%L)', current_setting('pocky.dinner')),
  $$values (1, 'pending', 'created')$$,
  '… version 1 is pending'
);
select results_eq(
  format('select member_id, decision, via, responded_by from public.expense_approvals where expense_id = %L', current_setting('pocky.dinner')),
  format($$values (%L::uuid, 'accepted', 'proposer', 'f8a00000-0000-4000-8000-00000000000a'::uuid)$$, pg_temp.m('a')),
  'Asha, who added it, accepted it by adding it'
);
select is(
  (select count(*) from public.journal_entries where expense_id = current_setting('pocky.dinner')::uuid), 0::bigint,
  '… and it is in nobody''s balance until everyone in it accepts'
);
select is(
  (select details ->> 'status' from public.group_activity where kind = 'expense_created' and details ->> 'expense_id' = current_setting('pocky.dinner')),
  'pending', 'Its feed card says it waits for approval'
);
select results_eq(
  format($$select e.status, e.approved_version, (select count(*) from public.journal_entries j where j.expense_id = e.id)
             from public.expenses e where e.id = %L$$, current_setting('pocky.book')),
  $$values ('approved', 1, 1::bigint)$$,
  'An expense only Asha is in is approved at once, and posted'
);
select is(
  (select private.version_approvers(v.expense_snapshot) from public.expense_versions v where v.expense_id = current_setting('pocky.cab')::uuid),
  array[pg_temp.m('a'), pg_temp.m('c'), pg_temp.m('b')],
  'Whoever paid must agree too, even when not in it: Asha and Chitra, then Ben'
);

-- ---------------------------------------------------------------------------------------------
-- What waits for whom
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('b');
select results_eq(
  $$select item ->> 'title', (item ->> 'my_share_paise')::bigint, (item ->> 'waiting_for_me')::boolean
      from jsonb_array_elements(public.list_my_expense_reviews()) item order by item ->> 'title'$$,
  $$values ('Cab', null::bigint, true), ('Dinner', 30000::bigint, true)$$,
  'Ben is asked about the Dinner (his share ₹300) and the Cab he paid for'
);
select ok(
  (select d -> 'my_member_id' = to_jsonb(pg_temp.m('b'))
          and jsonb_array_length(d -> 'versions') = 1
          and d #> '{versions,0,approvers}' = jsonb_build_array(pg_temp.m('a'), pg_temp.m('b'), pg_temp.m('c'))
          and d #>> '{versions,0,responses,0,via}' = 'proposer'
          and d #>> '{expense,review,status}' = 'pending'
          and d -> 'share_links' = '[]'::jsonb
     from public.get_expense_details(current_setting('pocky.dinner')::uuid) d),
  'Ben reads the expense with its versions, who must agree, and the answers so far'
);
select pg_temp.as('s');
select ok(
  public.get_expense_details(current_setting('pocky.dinner')::uuid) is null
  and not exists (select 1 from public.expense_approvals) and public.list_my_expense_reviews() = '[]'::jsonb,
  'An outsider sees nothing of it'
);
select throws_ok(format($$select pg_temp.respond(%L, 1, 'accepted')$$, current_setting('pocky.dinner')),
  '42501', null, '… and can''t answer it');

-- ---------------------------------------------------------------------------------------------
-- Answering: accept, dispute, or ask for a correction
-- ---------------------------------------------------------------------------------------------
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.dinner'), 1, 'accepted'), 'pending', 'Ben accepts: it still waits for Chitra');
select ok(
  pg_temp.respond(current_setting('pocky.dinner'), 1, 'accepted') = 'pending'
  and (select count(*) from public.expense_approvals where expense_id = current_setting('pocky.dinner')::uuid and member_id = pg_temp.m('b')) = 1,
  'Accepting twice records one answer'
);
select pg_temp.as('c');
select throws_ok(format($$select pg_temp.respond(%L, 1, 'disputed')$$, current_setting('pocky.dinner')),
  '22023', 'Say what''s wrong, so it can be put right.', 'A dispute needs a note');
select throws_ok(format($$select pg_temp.respond(%L, 1, 'disputed', 'Wrong', 5000)$$, current_setting('pocky.dinner')),
  '22023', null, 'Only a correction request suggests a share');
select throws_ok(format($$select pg_temp.respond(%L, 1, 'correction_requested', 'Too much', 90001)$$, current_setting('pocky.dinner')),
  '22023', null, 'A suggested share can''t be more than the total');
select throws_ok(format($$select pg_temp.respond(%L, 2, 'accepted')$$, current_setting('pocky.dinner')),
  'PKY30', null, 'There''s no version 2 to answer');
select is(pg_temp.respond(current_setting('pocky.dinner'), 1, 'disputed', 'I only had a soup'), 'disputed',
  'Chitra disputes it, saying why');

set local role postgres;
select is((select status from public.expenses where id = current_setting('pocky.dinner')::uuid), 'disputed', 'The expense is disputed');
select results_eq(
  $$select actor_id, details ->> 'reason', details ->> 'version' from public.group_activity where kind = 'expense_disputed'$$,
  $$values ('f8a00000-0000-4000-8000-00000000000c'::uuid, 'I only had a soup', '1')$$,
  'The dispute has a card in the feed, with its note'
);
select is((select count(*) from public.journal_entries where expense_id = current_setting('pocky.dinner')::uuid), 0::bigint,
  '… and it is still in nobody''s balance');

set local role authenticated;
select pg_temp.as('c');
select is(pg_temp.respond(current_setting('pocky.dinner'), 1, 'correction_requested', 'My share should be ₹200', 20000), 'disputed',
  'Chitra changes her answer to a correction request: her share should be ₹200');
select results_eq(
  format($$select decision, note, suggested_share_paise from public.expense_approvals
            where expense_id = %L and member_id = %L order by id$$, current_setting('pocky.dinner'), pg_temp.m('c')),
  $$values ('disputed', 'I only had a soup', null::bigint), ('correction_requested', 'My share should be ₹200', 20000::bigint)$$,
  'Both her answers are kept; the latest counts'
);
select pg_temp.as('a');
select results_eq(
  $$select item ->> 'title', (item ->> 'mine_to_fix')::boolean, (item ->> 'waiting_for_me')::boolean
      from jsonb_array_elements(public.list_my_expense_reviews()) item order by item ->> 'title'$$,
  $$values ('Dinner', true, false)$$,
  'Asha sees the disputed Dinner as hers to correct; not the Cab (she accepted it by adding it, and it isn''t disputed)'
);

-- ---------------------------------------------------------------------------------------------
-- Correcting: a new version, which everyone answers afresh
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select throws_ok(
  format($$select pg_temp.revise(%L, 1, 'Dinner', 90000, 'a', array['a', 'b', 'c'], array[40000, 30000, 20000], p_user => 'b')$$, current_setting('pocky.dinner')),
  '42501', null, 'Only whoever added it can correct it');
select throws_ok(
  format($$select pg_temp.revise(%L, 2, 'Dinner', 90000, 'a', array['a', 'b', 'c'], array[40000, 30000, 20000])$$, current_setting('pocky.dinner')),
  'PKY31', null, 'A correction must be made from the latest version');
select throws_ok(
  format($$select pg_temp.revise(%L, 1, 'Dinner', 90000, 'a', array['a', 'b', 'c'], array[30000, 30000, 30000])$$, current_setting('pocky.dinner')),
  '22023', 'Nothing has changed. Change something before sending a correction.', 'A correction must change something');
select set_config('pocky.req2', gen_random_uuid()::text, true);
select set_config('pocky.v2', pg_temp.revise(current_setting('pocky.dinner'), 1, 'Dinner', 90000, 'a', array['a', 'b', 'c'],
  array[40000, 30000, 20000], 'Chitra only had soup', current_setting('pocky.req2')::uuid)::text, true);
select is(current_setting('pocky.v2')::jsonb - 'id', '{"version": 2, "status": "pending"}'::jsonb,
  'Asha corrects it: version 2, waiting for answers');
select ok(
  pg_temp.revise(current_setting('pocky.dinner'), 1, 'Dinner', 90000, 'a', array['a', 'b', 'c'], array[40000, 30000, 20000],
                 'Chitra only had soup', current_setting('pocky.req2')::uuid) ->> 'version' = '2'
  and (select count(*) from public.expense_versions where expense_id = current_setting('pocky.dinner')::uuid) = 2,
  'Sending the same correction again returns the same version'
);

set local role postgres;
select results_eq(
  format($$select v.version_number, v.status, v.origin, v.decided_at is not null, v.change_note
             from public.expense_versions v where v.expense_id = %L order by v.version_number$$, current_setting('pocky.dinner')),
  $$values (1, 'superseded', 'created', true, null::text), (2, 'pending', 'corrected', false, 'Chitra only had soup')$$,
  'Version 1 is superseded; version 2 says what changed'
);
select ok(
  (select bool_and((p ->> 'share_paise')::bigint = 30000)
     from public.expense_versions v, jsonb_array_elements(v.expense_snapshot -> 'participants') p
    where v.expense_id = current_setting('pocky.dinner')::uuid and v.version_number = 1),
  'Version 1 is kept exactly as it was'
);
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.dinner')),
  format($$values (%L::uuid, 40000::bigint), (%L::uuid, 30000::bigint), (%L::uuid, 20000::bigint)$$, pg_temp.m('a'), pg_temp.m('b'), pg_temp.m('c')),
  'Before any version is approved, the expense shows its latest'
);
select results_eq(
  format('select member_id, via from public.expense_approvals where expense_id = %L and version_number = 2', current_setting('pocky.dinner')),
  format($$values (%L::uuid, 'proposer')$$, pg_temp.m('a')),
  'Only Asha has answered version 2 (by correcting it): Ben''s acceptance was of version 1'
);

set local role authenticated;
select pg_temp.as('b');
select throws_ok(format($$select pg_temp.respond(%L, 1, 'accepted')$$, current_setting('pocky.dinner')),
  'PKY30', null, 'Version 1 can''t be answered any more');
select is(pg_temp.respond(current_setting('pocky.dinner'), 2, 'accepted'), 'pending', 'Ben accepts version 2');
select pg_temp.as('c');
select is(pg_temp.respond(current_setting('pocky.dinner'), 2, 'accepted'), 'approved', 'Chitra accepts too: everyone agreed, so it is approved');

set local role postgres;
select results_eq(
  format($$select e.status, e.approved_version, v.decided_by from public.expenses e
             join public.expense_versions v on v.expense_id = e.id and v.version_number = 2 where e.id = %L$$, current_setting('pocky.dinner')),
  $$values ('approved', 2, 'f8a00000-0000-4000-8000-00000000000c'::uuid)$$,
  'Version 2 is in force, approved by Chitra''s answer'
);
select results_eq(
  format($$select a.member_id, p.kind, p.amount_paise from public.journal_entries j join public.postings p on p.entry_id = j.id
            join public.accounts a on a.id = p.account_id where j.expense_id = %L order by p.id$$, current_setting('pocky.dinner')),
  format($$values (%1$L::uuid, 'paid', 90000::bigint), (%1$L::uuid, 'share', -40000::bigint), (%2$L::uuid, 'share', -30000::bigint), (%3$L::uuid, 'share', -20000::bigint)$$,
         pg_temp.m('a'), pg_temp.m('b'), pg_temp.m('c')),
  'Only the approved version is posted'
);
select results_eq(
  $$select details ->> 'title', details ->> 'version' from public.group_activity where kind = 'expense_approved'$$,
  $$values ('Dinner', '2')$$,
  'Its approval has a card in the feed'
);
set local role authenticated;
select pg_temp.as('b');
select throws_ok(format($$select pg_temp.respond(%L, 2, 'disputed', 'Too late')$$, current_setting('pocky.dinner')),
  'PKY30', null, 'An approved version isn''t waiting for answers any more');

-- ---------------------------------------------------------------------------------------------
-- Correcting an approved expense: the approved version stays in force until the correction is
-- approved
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select is(
  pg_temp.revise(current_setting('pocky.dinner'), 2, 'Dinner', 96000, 'a', array['a', 'b', 'c'], array[40000, 36000, 20000], 'Ben''s dessert was missed') - 'id',
  '{"version": 3, "status": "pending"}'::jsonb,
  'Asha corrects the approved Dinner: version 3 waits for answers'
);
set local role postgres;
select results_eq(
  format('select status, approved_version, latest_version, total_amount_paise from public.expenses where id = %L', current_setting('pocky.dinner')),
  $$values ('approved', 2, 3, 90000::bigint)$$,
  'Version 2 stays in force while the correction waits'
);
select results_eq(format('select * from pg_temp.entries(%L)', current_setting('pocky.dinner')), $$values ('expense')$$,
  '… and the books are untouched');
set local role authenticated;
select pg_temp.as('b');
select ok(
  (select e #>> '{review,proposal,total_amount_paise}' = '96000' and e #>> '{review,status}' = 'pending' and e ->> 'status' = 'approved'
     from jsonb_array_elements(public.get_group_ledger(current_setting('pocky.g')::uuid) -> 'expenses') e
    where e ->> 'id' = current_setting('pocky.dinner'))
  and (select my_balance_paise from public.list_my_groups() where id = current_setting('pocky.g')::uuid) = -30000,
  'The ledger lists the correction''s figures apart; Ben''s balance still counts version 2 (and not the pending Cab)'
);
set local role service_role;
reset request.jwt.claims;
select throws_ok(
  format($$select public.save_expense_refund(%L, %L, %L, gen_random_uuid(), %L, 3000, current_date, null,
                                              jsonb_build_array(jsonb_build_object('member_id', %L, 'amount_paise', 3000)))$$,
         pg_temp.uid('a'), current_setting('pocky.g'), current_setting('pocky.dinner'), pg_temp.m('a'), pg_temp.m('b')),
  'PKY18', null, 'No refund while a correction waits for answers');
set local role authenticated;
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.dinner'), 3, 'disputed', 'I had no dessert'), 'disputed', 'Ben disputes the correction');
set local role postgres;
select results_eq(
  format($$select e.status, v.status from public.expenses e join public.expense_versions v on v.expense_id = e.id and v.version_number = 3
            where e.id = %L$$, current_setting('pocky.dinner')),
  $$values ('approved', 'disputed')$$,
  'A disputed correction leaves the expense approved as it was'
);
set local role authenticated;
select throws_ok(format('select public.withdraw_expense_correction(%L, 3)', current_setting('pocky.dinner')),
  '42501', null, 'Only whoever added it can withdraw a correction');
select pg_temp.as('a');
select is(public.withdraw_expense_correction(current_setting('pocky.dinner')::uuid, 3), 'withdrawn', 'Asha withdraws it');
select throws_ok(format('select public.withdraw_expense_correction(%L, 3)', current_setting('pocky.dinner')),
  'PKY30', null, '… once');
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.v4', pg_temp.revise(current_setting('pocky.dinner'), 3, 'Dinner', 93000, 'a', array['a', 'b', 'c'],
  array[40000, 33000, 20000], 'Half the dessert')::text, true);
set local role authenticated;
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.dinner'), 4, 'accepted'), 'pending', 'Ben accepts version 4');
select pg_temp.as('c');
select is(pg_temp.respond(current_setting('pocky.dinner'), 4, 'accepted'), 'approved', 'Chitra too: version 4 is approved');
set local role postgres;
select results_eq(format('select * from pg_temp.entries(%L)', current_setting('pocky.dinner')),
  $$values ('expense'), ('reversal'), ('expense')$$,
  'The version in force is reversed and the correction posted');
select results_eq(
  format('select share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.dinner')),
  $$values (40000::bigint), (33000::bigint), (20000::bigint)$$,
  'The expense is now version 4'
);
select results_eq(
  format($$select v.*, (select approved_version from public.expenses where id = %1$L) from pg_temp.versions(%1$L) v$$, current_setting('pocky.dinner')),
  $$values (1, 'superseded', 'created', 4), (2, 'approved', 'corrected', 4), (3, 'withdrawn', 'corrected', 4), (4, 'approved', 'corrected', 4)$$,
  'Its whole history is kept: superseded, approved, withdrawn, approved'
);
select lives_ok('set constraints all immediate', 'Every version and answer passes the commit-time checks');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Invited people: confirmed on their behalf, or answering through a share link
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select set_config('pocky.taxi', pg_temp.save('Taxi', 30000, 'a', array['a', 'i'], array[15000, 15000])::text, true);
select set_config('pocky.boat', pg_temp.save('Boat', 60000, 'a', array['a', 'b', 'i'], array[20000, 20000, 20000])::text, true);
select set_config('pocky.trek', pg_temp.save('Trek', 20000, 'a', array['a', 'i'], array[10000, 10000])::text, true);

set local role authenticated;
select pg_temp.as('b');
select throws_ok(format('select public.confirm_expense_for_member(%L, 1, %L)', current_setting('pocky.taxi'), pg_temp.m('i')),
  '42501', null, 'Only whoever added an expense can confirm it for someone');
select pg_temp.as('a');
select throws_ok(format('select public.confirm_expense_for_member(%L, 1, %L)', current_setting('pocky.cab'), pg_temp.m('c')),
  '22023', null, 'Someone with an account answers for themselves');
select is(public.confirm_expense_for_member(current_setting('pocky.taxi')::uuid, 1, pg_temp.m('i')), 'approved',
  'Asha confirms the Taxi for Isha (invited, no account): approved');
set local role postgres;
select results_eq(
  format('select decision, via, responded_by from public.expense_approvals where expense_id = %L and member_id = %L', current_setting('pocky.taxi'), pg_temp.m('i')),
  $$values ('accepted', 'on_behalf', 'f8a00000-0000-4000-8000-00000000000a'::uuid)$$,
  'The answer records that Asha confirmed it for Isha'
);

set local role authenticated;
select pg_temp.as('b');
select throws_ok(format('select public.create_expense_share_link(%L, %L)', current_setting('pocky.boat'), pg_temp.m('i')),
  '42501', null, 'Only whoever added an expense can share it');
select pg_temp.as('a');
select throws_ok(format('select public.create_expense_share_link(%L, %L)', current_setting('pocky.boat'), pg_temp.m('b')),
  '22023', null, 'Someone with an account answers in the app, not through a link');
select throws_ok(format('select public.create_expense_share_link(%L, %L)', current_setting('pocky.taxi'), pg_temp.m('i')),
  'PKY30', null, 'An approved expense isn''t shared for answers');
select set_config('pocky.link1', public.create_expense_share_link(current_setting('pocky.boat')::uuid, pg_temp.m('i')) ->> 'token', true);
select ok(
  (select jsonb_array_length(d -> 'share_links') = 1 and d #>> '{share_links,0,member_id}' = pg_temp.m('i')::text
          and not (d #> '{share_links,0}' ? 'token')
     from public.get_expense_details(current_setting('pocky.boat')::uuid) d),
  'Asha sees the link is out (never its token)'
);
set local role postgres;
select ok(
  not exists (select 1 from public.expense_share_links where token_hash = current_setting('pocky.link1'))
  and exists (select 1 from public.expense_share_links where token_hash = private.invite_token_hash(current_setting('pocky.link1'))
                                                       and expires_at between now() + interval '6 days 23 hours' and now() + interval '7 days'),
  'Only a hash of the token is kept; the link lasts 7 days'
);

set local role anon;
select pg_temp.anon();
select results_eq(
  format($$select r ->> 'state', r #>> '{you,name}', (r #>> '{version,number}')::integer, r #> '{version,snapshot}' ? 'id',
                  r ->> 'shared_by', jsonb_array_length(r -> 'people')
             from public.get_shared_expense(%L) r$$, current_setting('pocky.link1')),
  $$values ('ok', 'Isha', 1, false, 'Asha', 3)$$,
  'Signed out, the link shows Isha the Boat''s latest version, with everyone''s part (no ids of rows)'
);
select is(public.get_shared_expense('not-a-real-token-at-all-really') ->> 'state', 'invalid', 'A made-up token shows nothing');
select throws_ok($$select public.respond_to_shared_expense('not-a-real-token-at-all-really', 1, 'accepted')$$,
  'PKY32', null, '… and answers nothing');
select is(public.respond_to_shared_expense(current_setting('pocky.link1'), 1, 'disputed', 'I wasn''t on the boat'), 'disputed',
  'Isha disputes it through the link');
set local role postgres;
select results_eq(
  format('select decision, via, responded_by, share_link_id is not null from public.expense_approvals where expense_id = %L and member_id = %L',
         current_setting('pocky.boat'), pg_temp.m('i')),
  $$values ('disputed', 'link', null::uuid, true)$$,
  'Her answer records it came through the link'
);
select results_eq(
  format($$select actor_id, details ->> 'name', details ->> 'via' from public.group_activity
            where kind = 'expense_disputed' and details ->> 'expense_id' = %L$$, current_setting('pocky.boat')),
  $$values (null::uuid, 'Isha', 'link')$$,
  'Its card names her'
);

set local role authenticated;
select pg_temp.as('a');
select set_config('pocky.link2', public.create_expense_share_link(current_setting('pocky.boat')::uuid, pg_temp.m('i')) ->> 'token', true);
set local role anon;
select pg_temp.anon();
select is(public.get_shared_expense(current_setting('pocky.link1')) ->> 'state', 'replaced', 'A new link replaces the old one');
select throws_ok(format($$select public.respond_to_shared_expense(%L, 1, 'accepted')$$, current_setting('pocky.link1')),
  'PKY32', null, '… which answers nothing any more');
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.boat2', pg_temp.revise(current_setting('pocky.boat'), 1, 'Boat', 60000, 'a', array['a', 'b', 'i'],
  array[25000, 25000, 10000], 'Isha only had a drink on the jetty')::text, true);
set local role anon;
select pg_temp.anon();
select throws_ok(format($$select public.respond_to_shared_expense(%L, 1, 'accepted')$$, current_setting('pocky.link2')),
  'PKY30', null, 'The link shows the latest version: an answer to version 1 is refused');
select is(public.respond_to_shared_expense(current_setting('pocky.link2'), 2, 'accepted'), 'pending',
  'The same link works for the corrected version: Isha accepts version 2');
set local role authenticated;
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.boat'), 2, 'accepted'), 'approved', 'Ben accepts: the Boat is approved');

select pg_temp.as('a');
select set_config('pocky.link3', public.create_expense_share_link(current_setting('pocky.trek')::uuid, pg_temp.m('i')) ->> 'token', true);
set local role postgres;
update public.expense_share_links set created_at = now() - interval '8 days', expires_at = now() - interval '1 day'
 where token_hash = private.invite_token_hash(current_setting('pocky.link3'));
set local role anon;
select pg_temp.anon();
select is(public.get_shared_expense(current_setting('pocky.link3')) ->> 'state', 'expired', 'A link expires after 7 days');
select throws_ok(format($$select public.respond_to_shared_expense(%L, 1, 'accepted')$$, current_setting('pocky.link3')),
  'PKY32', null, '… and answers nothing after that');

-- ---------------------------------------------------------------------------------------------
-- Someone who left can't approve: the expense waits until it is corrected without them
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.museum', pg_temp.save('Museum', 30000, 'a', array['a', 'b', 'd'], array[10000, 10000, 10000])::text, true);
set local role authenticated;
select pg_temp.as('d');
select lives_ok(format('select public.leave_group(%L)', current_setting('pocky.g')),
  'Dev, who owes nothing yet (the Museum waits for answers), can leave');
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.museum'), 1, 'accepted'), 'pending', 'Ben accepts the Museum: it still waits for Dev, who has gone');
set local role service_role;
reset request.jwt.claims;
select throws_ok(
  format($$select pg_temp.revise(%L, 1, 'Museum', 30000, 'a', array['a', 'b', 'd'], array[15000, 5000, 10000])$$, current_setting('pocky.museum')),
  'PKY14', null, 'A correction can''t keep someone who has left');
select is(
  pg_temp.revise(current_setting('pocky.museum'), 1, 'Museum', 30000, 'a', array['a', 'b'], array[15000, 15000], 'Dev left') ->> 'status', 'pending',
  'Asha corrects it without Dev');
set local role authenticated;
select pg_temp.as('b');
select is(pg_temp.respond(current_setting('pocky.museum'), 2, 'accepted'), 'approved', '… and once Ben accepts, it is approved');

-- ---------------------------------------------------------------------------------------------
-- An archived group's expenses can't be answered
-- ---------------------------------------------------------------------------------------------
select pg_temp.as('a');
select public.set_group_archived(current_setting('pocky.g')::uuid, true);
select pg_temp.as('c');
select throws_ok(format($$select pg_temp.respond(%L, 1, 'accepted')$$, current_setting('pocky.cab')),
  'PKY03', null, 'An archived group''s expenses can''t be answered');
select is(public.list_my_expense_reviews(), '[]'::jsonb, '… and nothing waits for anyone there');
select pg_temp.as('a');
select public.set_group_archived(current_setting('pocky.g')::uuid, false);

-- ---------------------------------------------------------------------------------------------
-- The record can't be rewritten, whoever writes
-- ---------------------------------------------------------------------------------------------
set local role postgres;
reset request.jwt.claims;
set constraints all immediate;
select throws_ok(
  format($$update public.expense_versions set expense_snapshot = '{}' where expense_id = %L and version_number = 1$$, current_setting('pocky.dinner')),
  'PKY33', null, 'A version can''t be changed, even from Studio');
select throws_ok(
  format('delete from public.expense_versions where expense_id = %L', current_setting('pocky.dinner')),
  'PKY33', null, '… or deleted');
select throws_ok(
  format($$update public.expense_versions set status = 'pending', decided_at = null where expense_id = %L and version_number = 1$$, current_setting('pocky.dinner')),
  'PKY33', null, 'A superseded version stays superseded');
select throws_ok(
  format($$update public.expense_approvals set decision = 'disputed', note = 'Changed my mind' where expense_id = %L$$, current_setting('pocky.dinner')),
  'PKY33', null, 'An answer can''t be changed');
select throws_ok(
  format('delete from public.expense_approvals where expense_id = %L', current_setting('pocky.dinner')),
  'PKY33', null, '… or deleted');
select throws_ok(
  format($$insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, via, responded_by)
           values (%L, %L, 1, %L, 'accepted', 'member', 'f8a00000-0000-4000-8000-00000000000b')$$,
         current_setting('pocky.dinner'), current_setting('pocky.g'), pg_temp.m('b')),
  'PKY30', null, 'Only the latest version, while it waits, can be answered');
select throws_ok(
  format($$insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, via, responded_by)
           values (%L, %L, 1, %L, 'accepted', 'member', 'f8a00000-0000-4000-8000-00000000000b')$$,
         current_setting('pocky.cab'), current_setting('pocky.g'), pg_temp.m('c')),
  '42501', null, 'Nobody answers for someone else (with an account)');
select throws_ok(
  format($$update public.expenses set title = 'Edited' where id = %L$$, current_setting('pocky.dinner')),
  'PKY33', null, 'An approved expense changes only through a new version, even from Studio');
select throws_ok(
  format($$update public.expenses set status = 'approved', approved_version = 1 where id = %L$$, current_setting('pocky.cab')),
  'PKY33', null, 'An expense can''t be marked approved by hand');
select throws_ok(
  format($$with v as (update public.expense_versions set status = 'approved', decided_at = now() where expense_id = %1$L returning 1)
           update public.expenses set status = 'approved', approved_version = 1 where id = %1$L and exists (select 1 from v)$$, current_setting('pocky.cab')),
  'PKY33', null, '… nor its version, before everyone in it has accepted it');
select lives_ok('set constraints all immediate', 'Everything written through the functions passes the commit-time checks');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to be someone already in the group
-- ---------------------------------------------------------------------------------------------
select private.move_member_expenses(pg_temp.m('i'), pg_temp.m('b'));
select results_eq(format('select * from pg_temp.versions(%L)', current_setting('pocky.trek')),
  $$values (1, 'superseded', 'created'), (2, 'pending', 'membership_merged')$$,
  'A version still waiting for Isha is replaced by one naming Ben, which everyone answers afresh');
select results_eq(
  format($$select v.*, (select approved_version from public.expenses where id = %1$L) from pg_temp.versions(%1$L) v$$, current_setting('pocky.taxi')),
  $$values (1, 'approved', 'created', 2), (2, 'approved', 'membership_merged', 2)$$,
  'An approved expense gets an approved version as it now stands, without asking anyone again');
select ok(
  not exists (select 1 from public.expense_share_links where member_id = pg_temp.m('i') and revoked_at is null),
  'Her share links stop working'
);
select lives_ok('set constraints all immediate', 'Everything still agrees after the move');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- A share link stops working once its person joins Pocky: they answer in the app
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('a');
select set_config('pocky.mj', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000807', 'Jai'))::text, true);
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.kayak', pg_temp.save('Kayak', 20000, 'a', array['a', 'j'], array[10000, 10000])::text, true);
set local role authenticated;
select pg_temp.as('a');
select set_config('pocky.link4', public.create_expense_share_link(current_setting('pocky.kayak')::uuid, pg_temp.m('j')) ->> 'token', true);
-- Jai signs up with that number: his invitation becomes his membership.
set local role postgres;
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values ('f8a00000-0000-4000-8000-00000000000f', 'authenticated', 'authenticated', '919500000807', now(), '{"provider":"phone"}', now(), now());
set local role anon;
select pg_temp.anon();
select is(public.get_shared_expense(current_setting('pocky.link4')), jsonb_build_object('state', 'joined', 'shared_by', 'Asha'),
  'Once Jai joins Pocky, his link shows nothing of the expense');
select throws_ok(format($$select public.respond_to_shared_expense(%L, 1, 'accepted')$$, current_setting('pocky.link4')),
  'PKY32', null, '… and answers nothing');
set local role authenticated;
select pg_temp.as('f');
select is(pg_temp.respond(current_setting('pocky.kayak'), 1, 'accepted'), 'approved', 'Jai answers in the app instead: the Kayak is approved');

-- ---------------------------------------------------------------------------------------------
-- Live updates
-- ---------------------------------------------------------------------------------------------
select ok(
  (select count(*) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'ledger' and private) > 0
  and (select bool_and(payload - 'id' = '{}'::jsonb) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'ledger'),
  'Versions and answers signal "ledger" on the group''s private channel, with no data'
);

select * from finish();
rollback;
