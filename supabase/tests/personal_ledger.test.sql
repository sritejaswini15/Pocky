-- Pocky · the personal financial ledger (pgTAP). Run with: npm run test:db
--
-- Phase 5B: personal expenses posted to each person's own books (and corrected by reversal),
-- payments between members to settle up (pending until whoever was paid confirms them, then
-- posted), refunds of approved group expenses (never more than was paid or than anyone's share),
-- an invited person's payments and refunds moving with them, and get_personal_ledger, which gives
-- each person their own postings and nothing of anyone else's. Saves run as the user (or the service
-- role for refunds, as the record-expense-refund Edge Function does); "Studio" changes as postgres.
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(95);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari (admin of Goa Trip), Rahul, Priya; Isha invited by phone (never signs up); Neel
-- invited by an old number and added by his account's number; Sam, an outsider with his own group.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f5b00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000301', now(), '{"provider":"phone"}', now(), now()),
  ('f5b00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000302', now(), '{"provider":"phone"}', now(), now()),
  ('f5b00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000303', now(), '{"provider":"phone"}', now(), now()),
  ('f5b00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000304', now(), '{"provider":"phone"}', now(), now()),
  ('f5b00000-0000-4000-8000-00000000000e', 'authenticated', 'authenticated', '919500000308', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', onboarding_completed = true where id = 'f5b00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f5b00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Priya', onboarding_completed = true where id = 'f5b00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f5b00000-0000-4000-8000-00000000000d';
update public.profiles set full_name = 'Neel', onboarding_completed = true where id = 'f5b00000-0000-4000-8000-00000000000e';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.shares(members, amounts)       [{member_id, share_paise}, …]
--   pg_temp.parts(members, amounts)        [{member_id, amount_paise}, …]
--   pg_temp.save(title, total, paid_by, participants)   save_group_expense for Goa Trip, added by Hari
--   pg_temp.refund(expense, received_by, amount, parts, date)   save_expense_refund, recorded by Hari
--   pg_temp.lines(column, source)          the postings of a source's entries: entry number, entry kind, member, kind, amount
--   pg_temp.balance(member)                private.member_balance_paise
--   pg_temp.spending(user)                 the sum of a person's spending postings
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
create function pg_temp.parts(p_members text[], p_amounts bigint[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', t.m, 'amount_paise', t.s) order by t.n), '[]'::jsonb)
    from unnest(p_members, p_amounts) with ordinality as t(m, s, n)
$$;
create function pg_temp.save(p_title text, p_total bigint, p_paid_by text, p_participants jsonb) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense('f5b00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
                                   p_title, null, 'food', current_date, p_paid_by::uuid, 'SPLIT', p_total, p_participants, null))
$$;
create function pg_temp.refund(p_expense text, p_received_by text, p_amount bigint, p_parts jsonb, p_date date default current_date) returns uuid
language sql as $$
  select public.save_expense_refund('f5b00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, p_expense::uuid,
                                    gen_random_uuid(), p_received_by::uuid, p_amount, p_date, null, p_parts)
$$;
create function pg_temp.lines(p_column text, p_source text) returns table (n bigint, entry_kind text, member_id uuid, kind text, amount_paise bigint)
language sql as $$
  select dense_rank() over (order by j.id), j.kind, a.member_id, p.kind, p.amount_paise
    from public.journal_entries j
    join public.postings p on p.entry_id = j.id
    join public.accounts a on a.id = p.account_id
   where case p_column when 'settlement' then j.settlement_id when 'refund' then j.refund_id else j.expense_id end = p_source::uuid
   order by j.id, p.id
$$;
create function pg_temp.balance(p_member text) returns bigint
language sql security definer as $$ select private.member_balance_paise(p_member::uuid) $$;
create function pg_temp.spending(p_user uuid) returns bigint
language sql security definer as $$
  select coalesce(sum(p.amount_paise), 0)::bigint from public.personal_postings p where p.user_id = p_user and p.account = 'spending'
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_any_column_privilege('authenticated', t, 'select'))
     from unnest(array['public.settlements', 'public.expense_refunds', 'public.expense_refund_shares',
                       'public.personal_expenses', 'public.personal_journal_entries', 'public.personal_postings']) as t)
  and not (select bool_or(has_table_privilege(r, t, p))
             from unnest(array['anon', 'authenticated']) as r,
                  unnest(array['public.settlements', 'public.expense_refunds', 'public.expense_refund_shares',
                               'public.personal_expenses', 'public.personal_journal_entries', 'public.personal_postings']) as t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) as p)
  and not (select bool_or(has_any_column_privilege('anon', t, 'select'))
             from unnest(array['public.settlements', 'public.personal_expenses', 'public.personal_postings']) as t)
  and not has_column_privilege('authenticated', 'public.personal_expenses', 'creation_request_id', 'select')
  and not has_column_privilege('authenticated', 'public.settlements', 'creation_request_id', 'select'),
  'Members read payments and refunds, people read their own books; nobody writes any of them directly'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.get_personal_ledger()',
                       -- (Phase 9A added the version it was made from, the merchant, how it was paid and its receipt.)
                       'public.save_personal_expense(uuid, uuid, integer, text, text, text, text, text, bigint, date, uuid)',
                       'public.delete_personal_expense(uuid)',
                       -- (Phase 6B added how it was paid.)
                       'public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text, text)',
                       'public.confirm_settlement(uuid)', 'public.decline_settlement(uuid)', 'public.cancel_settlement(uuid)']) as f)
  and has_function_privilege('service_role', 'public.save_expense_refund(uuid, uuid, uuid, uuid, uuid, bigint, date, text, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.save_expense_refund(uuid, uuid, uuid, uuid, uuid, bigint, date, text, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'private.sync_settlement_journal(uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.sync_personal_expense_journal(uuid)', 'execute'),
  'Signed-in people use the API; refunds are saved by the server only; posting is internal'
);

-- ---------------------------------------------------------------------------------------------
-- The groups
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000302'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000303'))::text, true);
  perform set_config('pocky.mi', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000305', 'Isha'))::text, true);
  perform set_config('pocky.mnp', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000307', 'Neel (old number)'))::text, true);
  perform set_config('pocky.mnu', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000308'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f5b00000-0000-4000-8000-00000000000a')::text, true);
end $$;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000d","role":"authenticated"}';
do $$
begin
  perform set_config('pocky.sg', public.create_group('Sam''s flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.ms', (select member_id from public.get_group_members(current_setting('pocky.sg')::uuid))::text, true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Personal expenses: posted to your own books
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.lunch',
  public.save_personal_expense(null, current_setting('pocky.req')::uuid, null, '  Lunch   at Toit ', 'With the team', 'food', null, 'upi', 25000, current_date) ->> 'id', true);

select results_eq(
  format($$select j.kind, j.description, j.entry_date, p.account, p.amount_paise
             from public.personal_journal_entries j join public.personal_postings p on p.entry_id = j.id
            where j.personal_expense_id = %L order by j.id, p.id$$, current_setting('pocky.lunch')),
  $$values ('expense', 'Lunch at Toit', current_date, 'spending', 25000::bigint), ('expense', 'Lunch at Toit', current_date, 'wallet', -25000::bigint)$$,
  'A personal expense is posted at once as one entry: spending debited, the money it was paid with credited'
);
select is(
  (public.save_personal_expense(null, current_setting('pocky.req')::uuid, null, 'Lunch at Toit', null, 'food', null, 'upi', 25000, current_date) ->> 'id')::uuid,
  current_setting('pocky.lunch')::uuid,
  'Saving the same request again returns the same expense…'
);
select is((select count(*) from public.personal_journal_entries), 1::bigint, '… and posts nothing more');
select throws_ok($$select public.save_personal_expense(null, gen_random_uuid(), null, '   ', null, 'food', null, 'upi', 100, current_date)$$,
  '22023', null, 'A personal expense needs a title');
select throws_ok($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Coffee', null, 'food', null, 'upi', 0, current_date)$$,
  '22023', null, '… an amount above zero');
select throws_ok($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Coffee', null, 'food', null, 'upi', 100, current_date + 3)$$,
  '22023', null, '… and a date that isn''t in the future');
select throws_ok($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Coffee', null, 'snacks', null, 'upi', 100, current_date)$$,
  '22023', null, '… and one of the categories');

select lives_ok(
  format($$select public.save_personal_expense(%L, null, 1, 'Lunch at Toit', 'With the team', 'food', null, 'upi', 30000, current_date)$$, current_setting('pocky.lunch')),
  'Hari corrects the amount'
);
select results_eq(
  format($$select j.kind, j.reverses_entry_id is not null, p.amount_paise
             from public.personal_journal_entries j join public.personal_postings p on p.entry_id = j.id
            where j.personal_expense_id = %L and p.account = 'spending' order by j.id$$, current_setting('pocky.lunch')),
  $$values ('expense', false, 25000::bigint), ('reversal', true, -25000::bigint), ('expense', false, 30000::bigint)$$,
  'The correction is a reversal of the old entry and a new one: nothing is rewritten'
);
select lives_ok(
  format($$select public.save_personal_expense(%L, null, 2, 'Team lunch', null, 'entertainment', null, 'upi', 30000, current_date)$$, current_setting('pocky.lunch')),
  'Hari renames it and changes its category'
);
select ok(
  (select count(*) from public.personal_journal_entries) = 3
  and (select title || '/' || category from public.personal_expenses where id = current_setting('pocky.lunch')::uuid) = 'Team lunch/entertainment',
  'A new title or category changes no money, so nothing is posted'
);

set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select ok(
  not exists (select 1 from public.personal_expenses) and not exists (select 1 from public.personal_journal_entries)
  and not exists (select 1 from public.personal_postings),
  'Rahul can''t read Hari''s personal expenses or books'
);
select throws_ok(
  format($$select public.save_personal_expense(%L, null, 3, 'Mine now', null, 'food', null, 'upi', 1, current_date)$$, current_setting('pocky.lunch')),
  '42501', null, '… change them'
);
select throws_ok(format('select public.delete_personal_expense(%L)', current_setting('pocky.lunch')),
  '42501', null, '… or delete them');

set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select lives_ok(format('select public.delete_personal_expense(%L)', current_setting('pocky.lunch')), 'Hari deletes it');
select ok(
  (select status = 'deleted' and deleted_at is not null from public.personal_expenses where id = current_setting('pocky.lunch')::uuid)
  and (select count(*) from public.personal_journal_entries) = 4
  and pg_temp.spending('f5b00000-0000-4000-8000-00000000000a') = 0,
  'Deleting reverses its entry and keeps it, marked deleted: nothing spent now, and the history still there'
);
select lives_ok(format('select public.delete_personal_expense(%L)', current_setting('pocky.lunch')), 'Deleting it again does nothing…');
select is((select count(*) from public.personal_journal_entries), 4::bigint, '… and posts nothing');
select throws_ok(
  format($$select public.save_personal_expense(%L, null, 4, 'Back', null, 'food', null, 'upi', 100, current_date)$$, current_setting('pocky.lunch')),
  'PKY18', null, 'A deleted expense can''t be changed'
);
select set_config('pocky.books', public.save_personal_expense(null, gen_random_uuid(), null, 'Books', null, 'shopping', null, 'upi', 50000, current_date) ->> 'id', true);
select is(pg_temp.spending('f5b00000-0000-4000-8000-00000000000a'), 50000::bigint, 'Hari''s spending is the sum of his spending postings');

set local role postgres;
reset request.jwt.claims;
select throws_ok($$update public.personal_postings set amount_paise = 1 where account = 'spending'$$,
  'PKY16', null, 'A personal posting can''t be changed, even from Studio');
select throws_ok($$delete from public.personal_journal_entries$$, 'PKY16', null, '… nor a personal entry deleted');
select throws_ok(format('delete from public.personal_expenses where id = %L', current_setting('pocky.books')),
  'PKY16', null, '… nor a personal expense (it is marked deleted instead)');
set constraints all immediate;
select throws_ok(
  format($$with e as (
             insert into public.personal_journal_entries (user_id, kind, personal_expense_id, description, entry_date)
             values ('f5b00000-0000-4000-8000-00000000000a', 'expense', %L, 'Books', current_date) returning id, user_id)
           insert into public.personal_postings (entry_id, user_id, account, amount_paise)
           select e.id, e.user_id, l.account, l.amount from e, (values ('spending', 50000::bigint), ('wallet', -50000::bigint)) as l(account, amount)$$,
         current_setting('pocky.books')),
  'PKY15', null, 'A personal expense can''t be posted twice'
);
select throws_ok(
  format($$with e as (
             insert into public.personal_journal_entries (user_id, kind, personal_expense_id, description, entry_date)
             values ('f5b00000-0000-4000-8000-00000000000a', 'expense', %L, 'Books', current_date) returning id, user_id)
           insert into public.personal_postings (entry_id, user_id, account, amount_paise)
           select e.id, e.user_id, 'spending', 100 from e$$,
         current_setting('pocky.books')),
  'PKY15', null, 'A personal entry that doesn''t add up to zero is refused'
);
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Refunds: Hari pays ₹900 for dinner for three; ₹300 comes back
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select set_config('pocky.dinner', pg_temp.save('Dinner', 90000, current_setting('pocky.ma'),
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[30000, 30000, 30000]))::text, true);
-- The kayaks wait for Rahul's answer (Phase 8): saved by Hari, not approved yet.
select set_config('pocky.kayaks', public.save_group_expense('f5b00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid,
  gen_random_uuid(), 'Kayaks', null, 'food', current_date, current_setting('pocky.ma')::uuid, 'SPLIT', 40000,
  pg_temp.shares(array[current_setting('pocky.ma'), current_setting('pocky.mb')], array[20000, 20000]), null)::text, true);

set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format($$select public.save_expense_refund('f5b00000-0000-4000-8000-00000000000a', %L, %L, gen_random_uuid(), %L, 100, current_date, null,
                                            '[{"member_id": "%s", "amount_paise": 100}]')$$,
         current_setting('pocky.g'), current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '42501', null, 'Only the server saves refunds (with the parts the engine worked out)'
);

set local role service_role;
reset request.jwt.claims;
select set_config('pocky.refund', pg_temp.refund(current_setting('pocky.dinner'), current_setting('pocky.ma'), 30000,
  pg_temp.parts(array[current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')], array[10000, 10000, 10000]))::text, true);

set local role postgres;
select results_eq(
  format('select entry_kind, member_id, kind, amount_paise from pg_temp.lines(''refund'', %L)', current_setting('pocky.refund')),
  format($$values ('refund', %1$L::uuid, 'refund_received', -30000::bigint), ('refund', %1$L::uuid, 'refund_share', 10000::bigint),
                  ('refund', %2$L::uuid, 'refund_share', 10000::bigint), ('refund', %3$L::uuid, 'refund_share', 10000::bigint)$$,
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'A refund is one entry adding up to zero: whoever got it back debited, each person credited their part'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L, %L]) with ordinality as t(m, n) order by n',
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  $$values (40000::bigint), (-20000::bigint), (-20000::bigint)$$,
  'Balances after the dinner and the refund (the kayaks wait for approval): Hari +₹400, Rahul −₹200, Priya −₹200'
);
select results_eq(
  format($$select kind, details ->> 'title', (details ->> 'amount_paise')::bigint, details ->> 'refund_id'
             from public.group_activity where group_id = %L and kind = 'expense_refunded'$$, current_setting('pocky.g')),
  format($$values ('expense_refunded', 'Dinner', 30000::bigint, %L)$$, current_setting('pocky.refund')),
  'The refund has a card in the group''s feed'
);
select ok(
  (select total_amount_paise from public.expenses where id = current_setting('pocky.dinner')::uuid) = 90000
  and (select count(*) from public.journal_entries where kind = 'expense' and expense_id = current_setting('pocky.dinner')::uuid) = 1,
  'The expense itself is unchanged: the refund is an entry of its own'
);

set local role service_role;
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 60001, pg_temp.parts(array[%L, %L, %L], array[20001, 20000, 20000]))$$,
         current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  'PKY17', null, 'An expense''s refunds can''t add up to more than it cost'
);
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 25000, pg_temp.parts(array[%L], array[25000]))$$,
         current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY17', null, 'Nobody can be refunded more than what''s left of their share'
);
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 1000, pg_temp.parts(array[%L], array[500]))$$,
         current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'A refund''s parts must add up to it'
);
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 500, pg_temp.parts(array[%L], array[500]))$$,
         current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.mi')),
  '22023', null, 'A refund can only be for people in the expense'
);
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 500, pg_temp.parts(array[%L], array[500]))$$,
         current_setting('pocky.dinner'), current_setting('pocky.ms'), current_setting('pocky.mb')),
  'PKY14', null, 'Whoever got a refund must be in the group'
);
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 500, pg_temp.parts(array[%L], array[500]), current_date - 1)$$,
         current_setting('pocky.dinner'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  '22023', null, 'A refund can''t come before the expense'
);

-- The kayaks are waiting for approval.
select throws_ok(
  format($$select pg_temp.refund(%L, %L, 500, pg_temp.parts(array[%L], array[500]))$$,
         current_setting('pocky.kayaks'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY18', null, 'A pending expense can''t be refunded'
);

-- An approved expense stays approved (Phase 8: it is corrected with a new version, never taken
-- back), so its refund stays in the books.
set local role postgres;
select throws_ok(
  format($$update public.expenses set status = 'pending' where id = %L$$, current_setting('pocky.dinner')),
  '23514', null, 'An approved expense can''t go back to waiting for approval'
);
select results_eq(
  format('select n, entry_kind from pg_temp.lines(''refund'', %L) group by n, entry_kind order by n', current_setting('pocky.refund')),
  $$values (1::bigint, 'refund')$$,
  '… so its refund is posted once, and stays'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L, %L]) with ordinality as t(m, n) order by n',
         current_setting('pocky.ma'), current_setting('pocky.mb'), current_setting('pocky.mc')),
  $$values (40000::bigint), (-20000::bigint), (-20000::bigint)$$,
  'Dinner (₹900) with ₹300 back, received by Hari: Hari +₹400, Rahul −₹200, Priya −₹200'
);
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  format('select total_spent_paise, my_paid_paise from public.list_my_groups() where id = %L', current_setting('pocky.g')),
  $$values (60000::bigint, 60000::bigint)$$,
  'The group''s spending and what Hari paid are net of the refund'
);

-- ---------------------------------------------------------------------------------------------
-- Payments to settle up
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.s1', public.record_settlement(current_setting('pocky.g')::uuid, current_setting('pocky.req')::uuid,
  current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 20000, current_date, 'UPI')::text, true);
select results_eq(
  format('select status, recorded_by, resolved_at is null, note from public.settlements where id = %L', current_setting('pocky.s1')),
  $$values ('pending', 'f5b00000-0000-4000-8000-00000000000b'::uuid, true, 'UPI')$$,
  'Rahul records paying Hari ₹200: it waits for Hari to confirm'
);
select is(
  public.record_settlement(current_setting('pocky.g')::uuid, current_setting('pocky.req')::uuid,
    current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 20000, current_date, 'UPI'),
  current_setting('pocky.s1')::uuid,
  'Recording the same request again returns the same payment'
);
select ok(
  not exists (select 1 from public.journal_entries where settlement_id = current_setting('pocky.s1')::uuid)
  and pg_temp.balance(current_setting('pocky.mb')) = -20000,
  'A pending payment isn''t in the books: Rahul still owes ₹200'
);
select results_eq(
  format($$select actor_id, details ->> 'user_id', details ->> 'direction', details ->> 'status', (details ->> 'amount_paise')::bigint
             from public.group_activity where kind = 'payment_recorded' and details ->> 'settlement_id' = %L$$, current_setting('pocky.s1')),
  $$values ('f5b00000-0000-4000-8000-00000000000b'::uuid, 'f5b00000-0000-4000-8000-00000000000a', 'paid', 'pending', 20000::bigint)$$,
  'The feed says Rahul paid Hari, waiting for him to confirm'
);
select throws_ok(format('select public.confirm_settlement(%L)', current_setting('pocky.s1')),
  '42501', null, 'Rahul can''t confirm his own payment');
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select throws_ok(format('select public.confirm_settlement(%L)', current_setting('pocky.s1')),
  '42501', null, '… nor can Priya');
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 100, current_date)', current_setting('pocky.g'), current_setting('pocky.mb'), current_setting('pocky.ma')),
  '42501', null, 'Priya can''t record a payment between two other people'
);

set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select lives_ok(format('select public.confirm_settlement(%L)', current_setting('pocky.s1')), 'Hari confirms it');
select results_eq(
  format('select status, resolved_by from public.settlements where id = %L', current_setting('pocky.s1')),
  $$values ('confirmed', 'f5b00000-0000-4000-8000-00000000000a'::uuid)$$,
  'The payment is confirmed by Hari…'
);
set local role postgres;
select results_eq(
  format('select entry_kind, member_id, kind, amount_paise from pg_temp.lines(''settlement'', %L)', current_setting('pocky.s1')),
  format($$values ('settlement', %1$L::uuid, 'payment_sent', 20000::bigint), ('settlement', %2$L::uuid, 'payment_received', -20000::bigint)$$,
         current_setting('pocky.mb'), current_setting('pocky.ma')),
  '… and posted as one entry: Rahul credited for paying, Hari debited for receiving'
);
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.ma'), current_setting('pocky.mb')),
  $$values (20000::bigint), (0::bigint)$$,
  'Rahul is settled up; Hari is owed ₹200 (by Priya)'
);
select is(
  (select count(*) from public.group_activity where kind = 'settlement_completed' and details ->> 'settlement_id' = current_setting('pocky.s1')),
  1::bigint, 'The feed says Hari confirmed it'
);
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(format('select public.confirm_settlement(%L)', current_setting('pocky.s1')),
  'PKY18', null, 'A payment can be confirmed once');

select set_config('pocky.s2', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mc')::uuid, current_setting('pocky.ma')::uuid, 20000, current_date)::text, true);
select ok(
  (select status = 'confirmed' from public.settlements where id = current_setting('pocky.s2')::uuid)
  and pg_temp.balance(current_setting('pocky.mc')) = 0 and pg_temp.balance(current_setting('pocky.ma')) = 0,
  'Recorded by whoever received it (Hari, from Priya), a payment is confirmed and posted at once: everyone is settled'
);
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 100, current_date)', current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ma')),
  '22023', null, 'A payment is between two different people'
);
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 0, current_date)', current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  '22023', null, '… of an amount above zero'
);
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 100, current_date)', current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.ms')),
  'PKY14', null, '… with someone in the group'
);
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 100, current_date)', current_setting('pocky.g'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  '42501', null, 'An outsider can''t record payments in the group'
);

-- Hari pays Isha (invited, not on Pocky yet): it waits for her; Hari cancels it.
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.s3', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.ma')::uuid, current_setting('pocky.mi')::uuid, 10000, current_date)::text, true);
select is((select status from public.settlements where id = current_setting('pocky.s3')::uuid), 'pending',
  'A payment to someone invited waits until they join and confirm it');
select lives_ok(format('select public.cancel_settlement(%L)', current_setting('pocky.s3')), 'Whoever recorded it can cancel it');
select ok(
  (select status = 'cancelled' and resolved_by = 'f5b00000-0000-4000-8000-00000000000a'::uuid from public.settlements where id = current_setting('pocky.s3')::uuid)
  and not exists (select 1 from public.journal_entries where settlement_id = current_setting('pocky.s3')::uuid),
  'A cancelled payment is never posted'
);

-- Rahul says he paid ₹50 more; Hari says it never arrived.
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.s4', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 5000, current_date)::text, true);
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(format('select public.cancel_settlement(%L)', current_setting('pocky.s4')),
  '42501', null, 'Only whoever recorded a payment can cancel it');
select lives_ok(format('select public.decline_settlement(%L)', current_setting('pocky.s4')), 'Hari declines it');
select ok(
  (select status = 'declined' from public.settlements where id = current_setting('pocky.s4')::uuid)
  and not exists (select 1 from public.journal_entries where settlement_id = current_setting('pocky.s4')::uuid)
  and pg_temp.balance(current_setting('pocky.mb')) = 0,
  'A declined payment is never posted: Rahul''s balance is unchanged'
);
select throws_ok(format('select public.decline_settlement(%L)', current_setting('pocky.s4')),
  'PKY18', null, 'A payment that isn''t pending can''t be declined…');
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(format('select public.cancel_settlement(%L)', current_setting('pocky.s4')),
  'PKY18', null, '… or cancelled');

-- From Studio: books that don't match the payments are refused; a changed payment is corrected.
set local role postgres;
reset request.jwt.claims;
set constraints all immediate;
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, settlement_id, description, entry_date)
             values (%1$L, 'settlement', %2$L, 'Payment', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'payment_sent', 5000::bigint), (%4$L::uuid, 'payment_received', -5000::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.s4'), current_setting('pocky.mb'), current_setting('pocky.ma')),
  'PKY15', null, 'A declined payment can''t be posted'
);
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, settlement_id, description, entry_date)
             values (%1$L, 'settlement', %2$L, 'Payment', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%3$L::uuid, 'payment_sent', 5000::bigint), (%4$L::uuid, 'payment_sent', -5000::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.s1'), current_setting('pocky.mb'), current_setting('pocky.ma')),
  'PKY15', null, 'A payment''s entry moves money from one member to another'
);
select throws_ok(
  format($$with e as (
             insert into public.journal_entries (group_id, kind, expense_id, refund_id, description, entry_date)
             values (%1$L, 'refund', %2$L, %3$L, 'Refund', current_date) returning id, group_id)
           insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
           select e.id, e.group_id, a.id, l.kind, l.amount from e,
                  (values (%4$L::uuid, 'refund_received', 100::bigint), (%5$L::uuid, 'refund_share', -100::bigint)) as l(member_id, kind, amount)
                  join public.accounts a on a.member_id = l.member_id$$,
         current_setting('pocky.g'), current_setting('pocky.dinner'), current_setting('pocky.refund'), current_setting('pocky.ma'), current_setting('pocky.mb')),
  'PKY15', null, 'A refund''s entry can''t post amounts the wrong way round'
);
set constraints all deferred;
update public.settlements set amount_paise = 25000 where id = current_setting('pocky.s1')::uuid;
set constraints all immediate;
set constraints all deferred;
select results_eq(
  format('select n, entry_kind, kind, amount_paise from pg_temp.lines(''settlement'', %L) where member_id = %L', current_setting('pocky.s1'), current_setting('pocky.mb')),
  $$values (1::bigint, 'settlement', 'payment_sent', 20000::bigint), (2, 'reversal', 'payment_sent', -20000), (3, 'settlement', 'payment_sent', 25000)$$,
  'A payment changed after it was posted is corrected by reversal, whoever changed it'
);
update public.settlements set amount_paise = 20000 where id = current_setting('pocky.s1')::uuid;

-- An archived group is read-only.
update public.groups set status = 'archived', archived_at = now() where id = current_setting('pocky.g')::uuid;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format('select public.record_settlement(%L, gen_random_uuid(), %L, %L, 100, current_date)', current_setting('pocky.g'), current_setting('pocky.mb'), current_setting('pocky.ma')),
  'PKY03', null, 'Payments can''t be recorded in an archived group'
);
set local role postgres;
update public.groups set status = 'active', archived_at = null where id = current_setting('pocky.g')::uuid;

-- ---------------------------------------------------------------------------------------------
-- Neel was invited by his old number while he was already in the group: when he verifies it, his
-- refunds and payments move to his own membership with everything else.
-- ---------------------------------------------------------------------------------------------
set local role service_role;
do $$
begin
  perform set_config('pocky.boat', pg_temp.save('Boat', 9000, current_setting('pocky.ma'),
    pg_temp.shares(array[current_setting('pocky.mnp'), current_setting('pocky.mnu'), current_setting('pocky.ma')], array[3000, 3000, 3000]))::text, true);
  perform set_config('pocky.boatback', pg_temp.refund(current_setting('pocky.boat'), current_setting('pocky.ma'), 3000,
    pg_temp.parts(array[current_setting('pocky.mnp'), current_setting('pocky.mnu')], array[1500, 1500]))::text, true);
end $$;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.s6', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mnp')::uuid, current_setting('pocky.ma')::uuid, 1000, current_date)::text, true);
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000e","role":"authenticated"}';
select set_config('pocky.s7', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mnu')::uuid, current_setting('pocky.mnp')::uuid, 500, current_date)::text, true);

set local role postgres;
reset request.jwt.claims;
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.mnp'), current_setting('pocky.mnu')),
  $$values (-500::bigint), (-1500::bigint)$$,
  'Before: the invitation owes ₹5 (₹30 share, ₹15 back, paid ₹10); his own membership owes ₹15'
);
update auth.users set phone = '919500000307' where id = 'f5b00000-0000-4000-8000-00000000000e';
select results_eq(
  format('select pg_temp.balance(m) from unnest(array[%L, %L]) with ordinality as t(m, n) order by n', current_setting('pocky.mnp'), current_setting('pocky.mnu')),
  $$values (0::bigint), (-2000::bigint)$$,
  'After: the invitation nets to zero and his membership owes ₹20'
);
select results_eq(
  format('select member_id, amount_paise from public.expense_refund_shares where refund_id = %L', current_setting('pocky.boatback')),
  format($$values (%L::uuid, 3000::bigint)$$, current_setting('pocky.mnu')),
  'His two parts of the Boat''s refund are one now'
);
select results_eq(
  format('select from_member_id, status from public.settlements where id = %L', current_setting('pocky.s6')),
  format($$values (%L::uuid, 'confirmed')$$, current_setting('pocky.mnu')),
  'The payment he made from the invitation is his membership''s…'
);
select results_eq(
  format('select n, entry_kind, member_id from pg_temp.lines(''settlement'', %L) where kind = ''payment_sent''', current_setting('pocky.s6')),
  format($$values (1::bigint, 'settlement', %1$L::uuid), (2, 'reversal', %1$L::uuid), (3, 'settlement', %2$L::uuid)$$,
         current_setting('pocky.mnp'), current_setting('pocky.mnu')),
  '… reversed on the invitation and posted again on his membership'
);
select is((select status from public.settlements where id = current_setting('pocky.s7')::uuid), 'cancelled',
  'A payment between the invitation and his own membership is void: cancelled');
select lives_ok('set constraints all immediate', 'Everything still balances at commit');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Reading your personal ledger
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.hari_entries', (
  select count(distinct p.entry_id) from public.postings p join public.accounts a on a.id = p.account_id
   where a.member_id = current_setting('pocky.ma')::uuid)::text, true);
select set_config('pocky.messages', (select count(*) from realtime.messages
  where topic = 'group:' || current_setting('pocky.g') and event = 'ledger')::text, true);

set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.mine', public.get_personal_ledger()::text, true);
select results_eq(
  $$select g ->> 'name', g ->> 'member_id', g ->> 'membership_status', g ->> 'group_status'
      from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'groups') g$$,
  format($$values ('Goa Trip', %L, 'active', 'active')$$, current_setting('pocky.ma')),
  'Hari''s ledger covers the groups he is in, and only those'
);
select ok(
  jsonb_array_length(current_setting('pocky.mine')::jsonb -> 'entries') = current_setting('pocky.hari_entries')::int
  and (select bool_and(exists (select 1 from jsonb_array_elements(e -> 'postings') p where p ->> 'member_id' = current_setting('pocky.ma')))
         from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'entries') e)
  and (select bool_and((select sum((p ->> 'amount_paise')::bigint) from jsonb_array_elements(e -> 'postings') p) = 0)
         from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'entries') e),
  '… every group entry with a posting on his account, reversals included, each adding up to zero'
);
select is(
  (select sum((p ->> 'amount_paise')::bigint)
     from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'entries') e, jsonb_array_elements(e -> 'postings') p
    where p ->> 'member_id' = current_setting('pocky.ma')),
  (select my_balance_paise from public.list_my_groups() where id = current_setting('pocky.g')::uuid)::numeric,
  'His postings in it add up to his balance in the group'
);
select results_eq(
  $$select e ->> 'title', e ->> 'status' from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'expenses') e order by 1$$,
  $$values ('Boat', 'approved'), ('Dinner', 'approved'), ('Kayaks', 'pending')$$,
  '… the expenses he paid for or is in, pending ones included'
);
select results_eq(
  $$select s ->> 'status', (s ->> 'amount_paise')::bigint from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'settlements') s order by 2, 1$$,
  $$values ('confirmed', 1000::bigint), ('declined', 5000::bigint), ('cancelled', 10000::bigint), ('confirmed', 20000::bigint), ('confirmed', 20000::bigint)$$,
  '… every payment he made or received, whatever its status'
);
select results_eq(
  $$select (r ->> 'amount_paise')::bigint, jsonb_array_length(r -> 'shares') from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'refunds') r order by 1$$,
  $$values (3000::bigint, 1), (30000::bigint, 3)$$,
  '… the refunds of his expenses, with who they are for'
);
select results_eq(
  $$select e ->> 'title', e ->> 'status' from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_expenses') e order by 1$$,
  $$values ('Books', 'recorded'), ('Team lunch', 'deleted')$$,
  '… and his personal expenses, deleted ones marked'
);
select ok(
  jsonb_array_length(current_setting('pocky.mine')::jsonb -> 'personal_entries') = 5
  and (select bool_and((select sum((p ->> 'amount_paise')::bigint) from jsonb_array_elements(e -> 'postings') p) = 0)
         from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_entries') e)
  and (select sum((p ->> 'amount_paise')::bigint)
         from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_entries') e, jsonb_array_elements(e -> 'postings') p
        where p ->> 'account' = 'spending') = 50000,
  '… with his personal journal, every entry balanced, its spending postings adding up to what he spent'
);
select ok(
  (select count(*) from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'members') m
    where m ->> 'member_id' in (current_setting('pocky.mb'), current_setting('pocky.mc'), current_setting('pocky.mi'), current_setting('pocky.mnu'))) = 4,
  '… and the name of everyone they involve'
);

set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select set_config('pocky.rahuls', public.get_personal_ledger()::text, true);
select ok(
  jsonb_array_length(current_setting('pocky.rahuls')::jsonb -> 'personal_expenses') = 0
  and jsonb_array_length(current_setting('pocky.rahuls')::jsonb -> 'personal_entries') = 0
  and (select bool_and(exists (select 1 from jsonb_array_elements(e -> 'postings') p where p ->> 'member_id' = current_setting('pocky.mb')))
         from jsonb_array_elements(current_setting('pocky.rahuls')::jsonb -> 'entries') e)
  and (select count(*) from jsonb_array_elements(current_setting('pocky.rahuls')::jsonb -> 'settlements')) = 2,
  'Rahul''s ledger has his own postings and payments, and none of Hari''s personal books'
);
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000d","role":"authenticated"}';
select ok(
  (select jsonb_array_length(l -> 'entries') = 0 and jsonb_array_length(l -> 'expenses') = 0 and jsonb_array_length(l -> 'settlements') = 0
          and (l -> 'groups' -> 0 ->> 'name') = 'Sam''s flat' and jsonb_array_length(l -> 'groups') = 1
     from (select public.get_personal_ledger() as l) x),
  'Sam''s ledger has his own group and nothing from Goa Trip'
);
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok('select public.get_personal_ledger()', '42501', null, 'Signed-out visitors have no ledger');

-- The group's ledger lists its payments and refunds.
set local role authenticated;
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000c","role":"authenticated"}';
select ok(
  (select jsonb_array_length(l -> 'settlements') = 6 and jsonb_array_length(l -> 'refunds') = 2
          and (select count(*) from jsonb_array_elements(l -> 'entries') e where e ->> 'kind' in ('settlement', 'refund')) > 0
     from (select public.get_group_ledger(current_setting('pocky.g')::uuid) as l) x),
  'get_group_ledger gives members the group''s payments (any status) and refunds, and their entries'
);

-- Live updates: a payment recorded but not yet posted still signals the group's pages.
set local request.jwt.claims = '{"sub":"f5b00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.mb')::uuid, current_setting('pocky.ma')::uuid, 100, current_date);
set local role postgres;
reset request.jwt.claims;
select ok(
  (select count(*) from realtime.messages where topic = 'group:' || current_setting('pocky.g') and event = 'ledger')
    > current_setting('pocky.messages')::bigint,
  'Recording a payment signals "ledger" on the group''s channel, even before anything is posted'
);

select * from finish();
rollback;
