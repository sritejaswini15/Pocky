-- Pocky · the group financial ledger (pgTAP). Run with: npm run test:db
--
-- Double-entry books for every group: an approved expense is posted as one journal entry whose
-- postings add up to zero; balances are sums of postings; pending expenses are never posted;
-- corrections are reversal entries; the books are append-only; and every balance can be traced to
-- the entries and expenses it came from (get_group_ledger). Saves run as the service role, as the
-- create-group-expense Edge Function does; reads as the authenticated role with a user's claims;
-- "Studio" changes as postgres. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(64);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari (admin of Goa Trip), Rahul, Priya; Isha invited by phone (never signs up); Neel
-- invited by an old number and added by his account's number (he verifies the old one later);
-- Sam, an outsider with his own group.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f5a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000201', now(), '{"provider":"phone"}', now(), now()),
  ('f5a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000202', now(), '{"provider":"phone"}', now(), now()),
  ('f5a00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000203', now(), '{"provider":"phone"}', now(), now()),
  ('f5a00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000204', now(), '{"provider":"phone"}', now(), now()),
  ('f5a00000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919500000208', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', onboarding_completed = true where id = 'f5a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f5a00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Priya', onboarding_completed = true where id = 'f5a00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f5a00000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Neel', onboarding_completed = true where id = 'f5a00000-0000-4000-8000-00000000000e';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.shares(members, amounts)           [{member_id, share_paise}, …]
--   pg_temp.save(title, total, paid_by, participants)   save_group_expense for Goa Trip, added by Hari
--   pg_temp.lines(expense)                     the postings of an expense's entries: entry number (1, 2…), entry kind, member, kind, amount
--   pg_temp.balance(member)                    private.member_balance_paise
--   pg_temp.revise(expense, base, title, total, paid_by, participants, date)   revise_group_expense by Hari (UNEQUAL, food)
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
create function pg_temp.save(p_title text, p_total bigint, p_paid_by text, p_participants jsonb) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense('f5a00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
                                   p_title, null, 'food', current_date, p_paid_by::uuid, 'SPLIT', p_total, p_participants, null))
$$;
create function pg_temp.lines(p_expense text) returns table (n bigint, entry_kind text, member_id uuid, kind text, amount_paise bigint)
language sql as $$
  select dense_rank() over (order by j.id), j.kind, a.member_id, p.kind, p.amount_paise
    from public.journal_entries j
    join public.postings p on p.entry_id = j.id
    join public.accounts a on a.id = p.account_id
   where j.expense_id = p_expense::uuid
   order by j.id, p.id
$$;
create function pg_temp.balance(p_member text) returns bigint
language sql security definer as $$ select private.member_balance_paise(p_member::uuid) $$;
create function pg_temp.revise(p_expense text, p_base integer, p_title text, p_total bigint, p_paid_by text, p_participants jsonb,
                               p_date date default current_date) returns jsonb
language sql as $$
  select public.revise_group_expense('f5a00000-0000-4000-8000-00000000000a'::uuid, p_expense::uuid, p_base, gen_random_uuid(), 'Corrected',
                                     p_title, null, 'food', p_date, p_paid_by::uuid, 'UNEQUAL', p_total, p_participants, null)
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select')) from unnest(array['public.accounts', 'public.journal_entries', 'public.postings']) as t)
  and not (select bool_or(has_table_privilege('authenticated', t, p))
             from unnest(array['public.accounts', 'public.journal_entries', 'public.postings']) as t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) as p)
  and not (select bool_or(has_table_privilege('anon', t, 'select')) from unnest(array['public.accounts', 'public.journal_entries', 'public.postings']) as t),
  'Members may read the books; nobody writes them directly, and signed-out visitors can''t read them'
);
select ok(
  has_function_privilege('authenticated', 'public.get_group_ledger(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.get_group_ledger(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.sync_expense_journal(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.member_balance_paise(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.ledger_account(uuid)', 'execute'),
  'Members read the ledger through get_group_ledger; posting is internal to the database'
);

-- ---------------------------------------------------------------------------------------------
-- The group
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000202'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000203'))::text, true);
  perform set_config('pocky.mi', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000205', 'Isha'))::text, true);
  perform set_config('pocky.mnp', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000207', 'Neel (old number)'))::text, true);
  perform set_config('pocky.mnu', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000208'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f5a00000-0000-4000-8000-00000000000a')::text, true);
end $$;
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000d","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.sg', public.create_group('Sam''s flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.ms', (select member_id from public.get_group_members(current_setting('pocky.sg')::uuid))::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Hari pays ₹900 for three people
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.dinner', pg_temp.save('Dinner', 90000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[30000, 30000, 30000]))::text, true);

set local role postgres;
select results_eq(
  format('select kind, description, entry_date, posted_by, reverses_entry_id from public.journal_entries where expense_id = %L', current_setting('pocky.dinner')),
  $$values ('expense', 'Dinner', current_date, 'f5a00000-0000-4000-8000-00000000000a'::uuid, null::bigint)$$,
  'An approved expense is posted at once as one journal entry, naming the expense and who added it'
);
select results_eq(
  format('select member_id, kind, amount_paise from pg_temp.lines(%L)', current_setting('pocky.dinner')),
  format($$values (%1$L::uuid, 'paid', 90000::bigint), (%1$L::uuid, 'share', -30000::bigint),
                  (%2$L::uuid, 'share', -30000::bigint), (%3$L::uuid, 'share', -30000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'Hari is credited ₹900 for paying; Hari, Rahul and Priya are each debited their ₹300 share'
);
select is(
  (select sum(amount_paise) from pg_temp.lines(current_setting('pocky.dinner'))), 0::numeric,
  'The entry adds up to zero'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L, %L]) with ordinality as t(m, n) order by n',
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  $$values (60000::bigint), (-30000::bigint), (-30000::bigint)$$,
  'Balances come from the postings: Hari +₹600, Rahul −₹300, Priya −₹300'
);
select is(
  (select count(*) from public.accounts where group_id = current_setting('pocky.g')::uuid), 3::bigint,
  'Each member''s account was opened when they were first posted to'
);

set local role authenticated;
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format('select my_balance_paise, total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (60000::bigint, 90000::bigint, 90000::bigint)$$,
  'Hari''s group card: +₹600, ₹900 spent, ₹900 paid by him'
);
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select results_eq(
  format('select my_balance_paise, total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (-30000::bigint, 90000::bigint, 0::bigint)$$,
  'Rahul''s: −₹300'
);

-- ---------------------------------------------------------------------------------------------
-- More expenses: a payer outside the split, an invited person, one-paisa differences, ₹10 crore
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
do $$
begin
  perform set_config('pocky.cab', pg_temp.save('Cab', 30001, current_setting('pocky.mb'),
    pg_temp.shares(array[current_setting('pocky.mc'), current_setting('pocky.mi')], array[15001, 15000]))::text, true);
  perform set_config('pocky.snacks', pg_temp.save('Snacks', 10001, current_setting('pocky.mc'),
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[3334, 3334, 3333]))::text, true);
  perform set_config('pocky.villa', pg_temp.save('Villa', 10000000000, current_setting('pocky.ma'),
    pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[3333333334, 3333333333, 3333333333]))::text, true);
end $$;

set local role postgres;
select results_eq(
  format('select member_id, kind, amount_paise from pg_temp.lines(%L)', current_setting('pocky.cab')),
  format($$values (%1$L::uuid, 'paid', 30001::bigint), (%2$L::uuid, 'share', -15001::bigint), (%3$L::uuid, 'share', -15000::bigint)$$,
         current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.mi')),
  'Rahul pays a cab he isn''t in: credited the total; Priya and Isha (invited, not on Pocky yet) debited theirs'
);
select results_eq(
  format('select member_id, kind, amount_paise from pg_temp.lines(%L)', current_setting('pocky.villa')),
  format($$values (%1$L::uuid, 'paid', 10000000000::bigint), (%1$L::uuid, 'share', -3333333334::bigint),
                  (%2$L::uuid, 'share', -3333333333::bigint), (%3$L::uuid, 'share', -3333333333::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '₹10 crore is posted exactly, to the paisa'
);
select ok(
  (select bool_and(s = 0) from (select sum(p.amount_paise) as s from public.postings p where p.group_id = current_setting('pocky.g')::uuid group by p.entry_id) t),
  'Every journal entry adds up to zero'
);
select is(
  (select sum(pg_temp.balance(m.id::text)) from public.group_members m where m.group_id = current_setting('pocky.g')::uuid), 0::numeric,
  'The group''s balances add up to zero'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L, %L, %L]) with ordinality as t(m, n) order by n',
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.mi')),
  -- Hari: +90000 − 30000 − 3334 + 10000000000 − 3333333334 · Rahul: −30000 + 30001 − 3334 − 3333333333
  -- Priya: −30000 − 15001 + 10001 − 3333 − 3333333333 · Isha: −15000
  $$values (6666723332::bigint), (-3333336666::bigint), (-3333371666::bigint), (-15000::bigint)$$,
  'Each balance is what the member paid minus their shares'
);

-- ---------------------------------------------------------------------------------------------
-- Pending expenses don't touch balances
-- ---------------------------------------------------------------------------------------------
-- An expense waiting for answers (Phase 8: Hari added the kayaks; Rahul hasn't answered) is never posted.
set local role service_role;
select set_config('pocky.kayaks', public.save_group_expense('f5a00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid,
  gen_random_uuid(), 'Kayaks', null, 'fun', current_date, current_setting('pocky.ma')::uuid, 'SPLIT', 40000,
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[20000, 20000]), null)::text, true);
set local role postgres;
select lives_ok('set constraints all immediate', 'A pending expense passes the commit-time checks');
select is(
  (select count(*) from public.journal_entries where expense_id = current_setting('pocky.kayaks')::uuid), 0::bigint,
  '… and has nothing in the ledger'
);
select is(pg_temp.balance(current_setting('pocky.mb')), -3333336666::bigint, '… so Rahul''s balance doesn''t include it');
set constraints all deferred;

-- An approved expense never goes back to waiting: it is corrected with a new version, and the
-- version in force stays in the books until everyone has accepted the correction.
select throws_ok(
  format($$update public.expenses set status = 'pending' where id = %L$$, current_setting('pocky.snacks')),
  '23514', null, 'An approved expense can''t go back to waiting for approval, even from Studio'
);
set local role service_role;
select set_config('pocky.fix', pg_temp.revise(current_setting('pocky.snacks'), 1, 'Snacks', 12000, current_setting('pocky.mc'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[4000, 4000, 4000]))::text, true);
set local role postgres;
select is(
  current_setting('pocky.fix')::jsonb - 'id', '{"version": 2, "status": "pending"}'::jsonb,
  'Hari corrects the approved Snacks (₹120, ₹40 each): version 2 waits for Rahul and Priya'
);
select results_eq(
  format('select n, entry_kind, count(*) from pg_temp.lines(%L) group by n, entry_kind order by n', current_setting('pocky.snacks')),
  $$values (1::bigint, 'expense', 4::bigint)$$,
  'While the correction waits, the approved version''s entry stays in the books, untouched'
);
select results_eq(
  format('select status, total_amount_paise, approved_version, latest_version from public.expenses where id = %L', current_setting('pocky.snacks')),
  $$values ('approved', 10001::bigint, 1, 2)$$,
  '… and the expense is still its approved version (version 1 in force, version 2 the latest)'
);
select is(pg_temp.balance(current_setting('pocky.mc')), -3333371666::bigint, '… so Priya''s balance is as it was');
select lives_ok('set constraints all immediate', 'A correction waiting for answers passes the commit-time checks');
set constraints all deferred;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select results_eq(
  format('select total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (10000130002::bigint, 10001::bigint)$$,
  'Group spending counts approved versions only: not the pending Kayaks, nor the correction waiting'
);
select is(
  public.respond_to_expense(current_setting('pocky.snacks')::uuid, 2, 'accepted'), 'pending',
  'Priya accepts the correction: it still waits for Rahul'
);
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is(
  public.respond_to_expense(current_setting('pocky.snacks')::uuid, 2, 'accepted'), 'approved',
  'Rahul accepts too: everyone in it agreed, so the correction is approved'
);
set local role postgres;
reset request.jwt.claims;
select lives_ok('set constraints all immediate', 'The approved correction passes the commit-time checks');
select results_eq(
  format('select entry_kind, count(*), sum(amount_paise) from pg_temp.lines(%L) group by n, entry_kind order by n', current_setting('pocky.snacks')),
  $$values ('expense', 4::bigint, 0::numeric), ('reversal', 4::bigint, 0::numeric), ('expense', 4::bigint, 0::numeric)$$,
  '… so its history reads: posted, reversed, posted again as corrected; each entry balanced'
);
select is(pg_temp.balance(current_setting('pocky.mc')), -3333370334::bigint,
  '… and Priya''s balance counts the corrected Snacks (paid ₹120, her share ₹40)');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Corrections are reversal entries
-- ---------------------------------------------------------------------------------------------
-- An approved expense changes only through a new version, never in place.
set constraints all immediate;
select throws_ok(
  format($$update public.expense_participants
              set share_paise = case member_id when %2$L::uuid then 20000 else 40000 end
            where expense_id = %1$L and member_id in (%2$L, %3$L)$$,
         current_setting('pocky.dinner'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'PKY33', null, 'Changing an approved expense''s shares in place is refused at commit, even from Studio'
);
set constraints all deferred;
-- Rahul's and Priya's shares of Dinner are corrected to ₹200 and ₹400, and everyone accepts.
set local role service_role;
select pg_temp.approve((pg_temp.revise(current_setting('pocky.dinner'), 1, 'Dinner', 90000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[30000, 20000, 40000])) ->> 'id')::uuid);
set local role postgres;
select lives_ok('set constraints all immediate', 'Correcting an expense''s shares passes the commit-time checks');
select results_eq(
  format('select n, entry_kind, member_id, amount_paise from pg_temp.lines(%L) where kind = ''share''', current_setting('pocky.dinner')),
  format($$values (1::bigint, 'expense', %1$L::uuid, -30000::bigint), (1, 'expense', %2$L::uuid, -30000::bigint), (1, 'expense', %3$L::uuid, -30000::bigint),
                  (2, 'reversal', %1$L::uuid, 30000::bigint), (2, 'reversal', %2$L::uuid, 30000::bigint), (2, 'reversal', %3$L::uuid, 30000::bigint),
                  (3, 'expense', %1$L::uuid, -30000::bigint), (3, 'expense', %2$L::uuid, -20000::bigint), (3, 'expense', %3$L::uuid, -40000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  '… once approved, the old entry is reversed and the expense posted again as corrected'
);
select is(
  (select reverses_entry_id from public.journal_entries where expense_id = current_setting('pocky.dinner')::uuid and kind = 'reversal'),
  (select min(id) from public.journal_entries where expense_id = current_setting('pocky.dinner')::uuid),
  'The reversal names the entry it undoes'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.mb'), current_setting('pocky.mc')),
  $$values (-3333327332::bigint), (-3333380334::bigint)$$,
  'Rahul is ₹100 better off and Priya ₹100 worse off'
);
set constraints all deferred;
set local role service_role;
select pg_temp.approve((pg_temp.revise(current_setting('pocky.dinner'), 2, 'Dinner at Thalassa', 90000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[30000, 20000, 40000])) ->> 'id')::uuid);
set local role postgres;
select is(
  (select count(*) from public.journal_entries where expense_id = current_setting('pocky.dinner')::uuid), 3::bigint,
  'Renaming an expense (an approved version 3) posts nothing: its amounts haven''t changed'
);
set local role service_role;
select pg_temp.approve((pg_temp.revise(current_setting('pocky.dinner'), 3, 'Dinner at Thalassa', 90000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[30000, 20000, 40000]),
  current_date - 1) ->> 'id')::uuid);
set local role postgres;
select results_eq(
  format($$select kind, entry_date from public.journal_entries where expense_id = %L order by id desc limit 2$$, current_setting('pocky.dinner')),
  $$values ('expense', current_date - 1), ('reversal', current_date)$$,
  'Changing its date reverses the entry and posts it again on the new date'
);
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- The books are append-only, and balanced, whoever writes
-- ---------------------------------------------------------------------------------------------
select throws_ok(
  format('update public.postings set amount_paise = amount_paise + 1 where group_id = %L', current_setting('pocky.g')),
  'PKY16', null, 'A posting can''t be changed, even from Studio');
select throws_ok(
  format('delete from public.postings where group_id = %L', current_setting('pocky.g')),
  'PKY16', null, '… or deleted');
select throws_ok(
  format($$update public.journal_entries set description = 'Edited' where group_id = %L$$, current_setting('pocky.g')),
  'PKY16', null, 'A journal entry can''t be changed');
select throws_ok(
  format('delete from public.journal_entries where expense_id = %L', current_setting('pocky.villa')),
  'PKY16', null, '… or deleted');
select throws_ok(
  format('update public.accounts set member_id = %L where member_id = %L', current_setting('pocky.mi'), current_setting('pocky.mb')),
  'PKY16', null, 'An account can''t be moved to someone else');

set constraints all immediate;
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, description, entry_date)
             values (%1$L, 'expense', %2$L, 'Extra', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, (select id from public.accounts where member_id = %3$L), 'paid', 100 from e$$,
         current_setting('pocky.g'), current_setting('pocky.villa'), current_setting('pocky.ma')),
  'PKY15', null, 'An entry that doesn''t add up to zero is refused');
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, description, entry_date)
             values (%1$L, 'expense', %2$L, 'Extra', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'paid', 100::bigint), (%4$L::uuid, 'paid', -100::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.villa'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'An entry credits exactly one payer');
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, description, entry_date)
             values (%1$L, 'expense', %2$L, 'Again', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'paid', 100::bigint), (%4$L::uuid, 'share', -100::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.villa'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'A balanced entry that doesn''t match its expense (posting it twice) is refused');
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, reverses_entry_id, description, entry_date)
             values (%1$L, 'reversal', %2$L, (select max(id) from public.journal_entries where expense_id = %2$L), 'Villa', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'paid', -100::bigint), (%4$L::uuid, 'share', 100::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.villa'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'A reversal must undo its entry exactly');
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, description, entry_date)
             values (%1$L, 'expense', %2$L, 'Kayaks', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'paid', 40000::bigint), (%3$L::uuid, 'share', -20000::bigint), (%4$L::uuid, 'share', -20000::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.kayaks'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'A pending expense can''t be posted');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Neel was invited by his old number while he was already in the group: when he verifies it, his
-- part moves to his own membership, and so do his entries (reversed and posted again).
-- ---------------------------------------------------------------------------------------------
set local role service_role;
do $$
begin
  perform set_config('pocky.boat', pg_temp.save('Boat', 9000, current_setting('pocky.mnp'),
    pg_temp.shares(array[current_setting('pocky.mnp'), current_setting('pocky.mnu'), current_setting('pocky.ma')], array[3000, 3000, 3000]))::text, true);
  perform set_config('pocky.tea', pg_temp.save('Tea', 1000, current_setting('pocky.ma'),
    pg_temp.shares(array[current_setting('pocky.mnp'), current_setting('pocky.ma')], array[500, 500]))::text, true);
end $$;
set local role postgres;
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.mnp'), current_setting('pocky.mnu')),
  $$values (5500::bigint), (-3000::bigint)$$,
  'Before: the invitation is owed ₹55 (paid ₹90, shares ₹30 + ₹5); his own membership owes ₹30'
);
update auth.users set phone = '919500000207' where id = 'f5a00000-0000-4000-8000-00000000000e';
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.mnp'), current_setting('pocky.mnu')),
  $$values (0::bigint), (2500::bigint)$$,
  'After: the invitation''s account nets to zero and his membership is owed ₹25'
);
select results_eq(
  format('select n, entry_kind, member_id, kind, amount_paise from pg_temp.lines(%L) where n = 3', current_setting('pocky.boat')),
  format($$values (3::bigint, 'expense', %1$L::uuid, 'paid', 9000::bigint), (3, 'expense', %1$L::uuid, 'share', -6000::bigint),
                  (3, 'expense', %2$L::uuid, 'share', -3000::bigint)$$,
         current_setting('pocky.mnu'), current_setting('pocky.ma')),
  'The Boat is posted again on his membership, his two shares combined'
);
select is(
  (select count(*) from pg_temp.lines(current_setting('pocky.boat')) where member_id = current_setting('pocky.mnp')::uuid), 4::bigint,
  '… and what was posted to the invitation stays in the books, reversed'
);
select results_eq(
  format('select posted_by from public.journal_entries where expense_id = %L order by id desc limit 1', current_setting('pocky.tea')),
  $$values ('f5a00000-0000-4000-8000-00000000000e'::uuid)$$,
  'The corrections are posted on Neel''s behalf'
);
select lives_ok('set constraints all immediate', 'Everything still balances at commit');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Balances guard leaving, removing and deleting
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(format('select public.leave_group(%L)', current_setting('pocky.g')),
  'PKY01', null, 'Rahul owes money, so he can''t leave');
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.mc')),
  'PKY01', null, 'Priya owes money, so she can''t be removed');
select throws_ok(format('select public.remove_group_member(%L)', current_setting('pocky.mi')),
  'PKY01', null, 'Isha''s invitation can''t be cancelled while she owes for the cab');
select throws_ok(format('select public.delete_group(%L)', current_setting('pocky.g')),
  'PKY01', null, 'The group can''t be deleted while anyone owes anything');

-- ---------------------------------------------------------------------------------------------
-- Reading the ledger: members only
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.ledger', public.get_group_ledger(current_setting('pocky.g')::uuid)::text, true);
select ok(
  (select count(*) from jsonb_array_elements(current_setting('pocky.ledger')::jsonb -> 'entries'))
    = (select count(*) from public.journal_entries)
  and (select bool_and((select sum((p ->> 'amount_paise')::bigint) from jsonb_array_elements(e -> 'postings') p) = 0)
         from jsonb_array_elements(current_setting('pocky.ledger')::jsonb -> 'entries') e),
  'get_group_ledger gives a member every journal entry of the group with its postings (each adding up to zero)'
);
select results_eq(
  $$select e ->> 'title', e ->> 'status' from jsonb_array_elements(current_setting('pocky.ledger')::jsonb -> 'expenses') e order by e ->> 'title'$$,
  $$values ('Boat', 'approved'), ('Cab', 'approved'), ('Dinner at Thalassa', 'approved'), ('Kayaks', 'pending'),
           ('Snacks', 'approved'), ('Tea', 'approved'), ('Villa', 'approved')$$,
  '… every expense with its approval status, pending ones included'
);
select results_eq(
  format($$select m ->> 'name', m ->> 'status' from jsonb_array_elements(current_setting('pocky.ledger')::jsonb -> 'members') m
            where m ->> 'member_id' in (%L, %L)$$, current_setting('pocky.mi'), current_setting('pocky.mnp')),
  $$values ('Isha', 'pending'), ('Neel (old number)', 'removed')$$,
  '… and the name of everyone in the books, including invitations'
);
select is(
  (select sum((p ->> 'amount_paise')::bigint)
     from jsonb_array_elements(current_setting('pocky.ledger')::jsonb -> 'entries') e, jsonb_array_elements(e -> 'postings') p
    where p ->> 'member_id' = current_setting('pocky.mb')),
  (select my_balance_paise from public.list_my_groups() where id = current_setting('pocky.g')::uuid)::numeric,
  'Rahul''s postings in the ledger add up to the balance on his group card'
);
select ok(
  (select count(*) from public.postings) = (select count(*) from public.postings where group_id = current_setting('pocky.g')::uuid)
  and (select count(*) from public.postings) > 0,
  'A member reads the postings of their own groups through row-level security'
);
set local request.jwt.claims = '{"sub":"f5a00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select ok(
  public.get_group_ledger(current_setting('pocky.g')::uuid) is null
  and not exists (select 1 from public.postings) and not exists (select 1 from public.journal_entries)
  and not exists (select 1 from public.accounts),
  'An outsider gets nothing: no ledger, no entries, no postings, no accounts'
);
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok(format('select public.get_group_ledger(%L)', current_setting('pocky.g')),
  '42501', null, 'Signed-out visitors can''t read a ledger');

-- ---------------------------------------------------------------------------------------------
-- Live updates
-- ---------------------------------------------------------------------------------------------
set local role postgres;
reset request.jwt.claims;
select ok(
  (select count(*) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'ledger' and private) > 0
  and (select bool_and(payload - 'id' = '{}'::jsonb) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'ledger'),
  'Posting signals "ledger" on the group''s private channel, with no data'
);

select * from finish();
rollback;
