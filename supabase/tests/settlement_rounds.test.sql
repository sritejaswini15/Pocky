-- Pocky · finalizing group expenses and settlement rounds (pgTAP). Run with: npm run test:db
--
-- Phase 6B: save_settlement_round (server only: the finalize-settlement-round Edge Function works the
-- plan out and calls it), carry_forward_settlement_round, record_round_payment, record_settlement
-- linking to an open round, get_settlement_rounds, list_my_round_transfers and UPI IDs. A round is
-- a snapshot of every balance and a plan that settles them exactly; one round per snapshot; partial
-- payments never come to more than what is due; a round is settled once every payment in it is
-- confirmed; carrying forward keeps what was left; rounds are never rewritten. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(56);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari (admin of Goa Trip), Rahul and Priya; Sam, an outsider.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f6b00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000701', now(), '{"provider":"phone"}', now(), now()),
  ('f6b00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000702', now(), '{"provider":"phone"}', now(), now()),
  ('f6b00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000703', now(), '{"provider":"phone"}', now(), now()),
  ('f6b00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000704', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', onboarding_completed = true where id = 'f6b00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f6b00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Priya', onboarding_completed = true where id = 'f6b00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f6b00000-0000-4000-8000-00000000000d';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.shares(members, amounts)          [{member_id, share_paise}, …]
--   pg_temp.save(user, title, total, paid_by, participants)   an approved Goa Trip expense, exact amounts
--   pg_temp.plan(transfers)                   [{from_member_id, to_member_id, amount_paise}, …] from "from>to:amount" strings
--   pg_temp.finalize(user, carry_forward, transfers, request)  save_settlement_round with the group's snapshot as it stands
--   pg_temp.as(user)                          act as that user
--   pg_temp.head(), pg_temp.balances(), pg_temp.balance(member)   the group's latest entry, its balances, one member's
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
create function pg_temp.save(p_user uuid, p_title text, p_total bigint, p_paid_by text, p_participants jsonb) returns uuid
language sql as $$
  select pg_temp.approve(public.save_group_expense(p_user, current_setting('pocky.g')::uuid, gen_random_uuid(), p_title, null, 'food', current_date,
                                   p_paid_by::uuid, 'UNEQUAL', p_total, p_participants, null))
$$;
create function pg_temp.plan(p_transfers text[]) returns jsonb
language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'from_member_id', current_setting('pocky.' || split_part(split_part(x, ':', 1), '>', 1)),
           'to_member_id', current_setting('pocky.' || split_part(split_part(x, ':', 1), '>', 2)),
           'amount_paise', split_part(x, ':', 2)::bigint) order by n), '[]'::jsonb)
    from unnest(p_transfers) with ordinality as t(x, n)
$$;
-- The group's snapshot as it stands, and balances, read as the database itself (these are private).
create function pg_temp.head() returns bigint
language sql security definer as $$ select private.group_ledger_head(current_setting('pocky.g')::uuid) $$;
create function pg_temp.balances() returns jsonb
language sql security definer as $$ select private.group_balances_json(current_setting('pocky.g')::uuid) $$;
create function pg_temp.balance(p_member text) returns bigint
language sql security definer as $$ select private.member_balance_paise(current_setting('pocky.' || p_member)::uuid) $$;
create function pg_temp.finalize(p_user uuid, p_carry boolean, p_transfers jsonb, p_request uuid default gen_random_uuid()) returns uuid
language sql as $$
  select public.save_settlement_round(p_user, current_setting('pocky.g')::uuid, p_request,
           pg_temp.head(), pg_temp.balances(), p_transfers, p_carry)
$$;
create function pg_temp.as(p_user uuid) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'public.save_settlement_round(uuid, uuid, uuid, bigint, jsonb, jsonb, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.save_settlement_round(uuid, uuid, uuid, bigint, jsonb, jsonb, boolean)', 'execute')
  and has_function_privilege('service_role', 'public.get_settlement_snapshot(uuid, uuid, uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.get_settlement_snapshot(uuid, uuid, uuid)', 'execute'),
  'Only the server finalizes: it works out the plan itself'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.carry_forward_settlement_round(uuid)',
                       'public.record_round_payment(uuid, uuid, bigint, text, date, text)',
                       'public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text, text)',
                       'public.get_settlement_rounds(uuid)', 'public.list_my_round_transfers()']) as f),
  'Signed-in people carry forward, pay and read rounds through the API; signed-out visitors can''t'
);
select ok(
  has_table_privilege('authenticated', 'public.settlement_rounds', 'select')
  and not has_table_privilege('authenticated', 'public.settlement_rounds', 'insert')
  and not has_table_privilege('authenticated', 'public.settlement_rounds', 'update')
  and not has_table_privilege('authenticated', 'public.settlement_round_transfers', 'update')
  and not has_table_privilege('authenticated', 'public.settlement_round_balances', 'delete')
  and has_column_privilege('authenticated', 'public.profiles', 'upi_id', 'update'),
  'Members read rounds but write them only through the API; people set their own UPI ID'
);

-- ---------------------------------------------------------------------------------------------
-- The group: Hari pays ₹1,000 for tickets, ₹600 of it Rahul's and ₹400 Priya's. Sam has his own group.
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
do $$
begin
  perform set_config('pocky.g', public.create_group('Goa Trip', '🏖️', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.r', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000702'))::text, true);
  perform set_config('pocky.p', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000703'))::text, true);
  perform set_config('pocky.h', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                  where user_id = 'f6b00000-0000-4000-8000-00000000000a')::text, true);
end $$;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000d');
select set_config('pocky.sg', public.create_group('Sam''s flat', '🏠', 'sky', gen_random_uuid())::text, true);

set local role service_role;
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, '[]'::jsonb)$$,
  'PKY21', null, 'Nothing spent yet: there is nothing to finalize'
);
select pg_temp.save('f6b00000-0000-4000-8000-00000000000a', 'Tickets', 100000, current_setting('pocky.h'),
  pg_temp.shares(array[current_setting('pocky.r'), current_setting('pocky.p')], array[60000, 40000]));

-- ---------------------------------------------------------------------------------------------
-- Who may finalize, and with what
-- ---------------------------------------------------------------------------------------------
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000b', false, pg_temp.plan(array['r>h:60000', 'p>h:40000']))$$,
  '42501', 'Only admins can finalize the group''s expenses.', 'Rahul, not an admin, can''t finalize'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000d', false, pg_temp.plan(array['r>h:60000', 'p>h:40000']))$$,
  '42501', null, 'Sam, not a member, can''t either'
);
select throws_ok(
  format($$select public.save_settlement_round('f6b00000-0000-4000-8000-00000000000a', %L, gen_random_uuid(), %s - 1,
           pg_temp.balances(), pg_temp.plan(array['r>h:60000', 'p>h:40000']), false)$$,
         current_setting('pocky.g'), pg_temp.head()),
  'PKY20', null, 'A plan worked out from an older snapshot is refused'
);
select throws_ok(
  format($$select public.save_settlement_round('f6b00000-0000-4000-8000-00000000000a', %L, gen_random_uuid(), %s,
           '[{"member_id": "%s", "balance_paise": 100000}]'::jsonb, pg_temp.plan(array['r>h:60000', 'p>h:40000']), false)$$,
         current_setting('pocky.g'), pg_temp.head(), current_setting('pocky.h')),
  'PKY20', null, 'So are balances that aren''t the books as they stand'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>h:60000', 'p>h:30000']))$$,
  'PKY25', null, 'A plan that leaves someone owing is refused: it would lose money'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>h:60000', 'p>h:40000', 'h>r:1', 'r>h:1']))$$,
  'PKY25', null, 'So is one that pays someone who is owed, or the same two people twice'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>p:60000', 'p>h:100000']))$$,
  'PKY25', null, 'And one that passes money through someone who owes'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, '[{"from_member_id": "x", "amount_paise": 1.5}]'::jsonb)$$,
  'PKY25', null, 'And payments that aren''t well formed'
);

-- A payment waiting to be confirmed would change the balances under the plan.
set local role authenticated;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select set_config('pocky.s0', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.r')::uuid, current_setting('pocky.h')::uuid, 10000, current_date)::text, true);
set local role service_role;
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>h:60000', 'p>h:40000']))$$,
  'PKY22', null, 'Not while Rahul''s ₹100 payment is waiting for Hari to confirm it'
);
set local role authenticated;
select public.cancel_settlement(current_setting('pocky.s0')::uuid);
select is(
  (select method from public.settlements where id = current_setting('pocky.s0')::uuid), 'manual',
  'Payments recorded without saying how are "manual"'
);

-- ---------------------------------------------------------------------------------------------
-- Round 1: finalized
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select set_config('pocky.req1', gen_random_uuid()::text, true);
select set_config('pocky.round1', pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false,
  pg_temp.plan(array['r>h:60000', 'p>h:40000']), current_setting('pocky.req1')::uuid)::text, true);
select is(
  pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>h:60000', 'p>h:40000']), current_setting('pocky.req1')::uuid)::text,
  current_setting('pocky.round1'),
  'The same request again returns the same round'
);
select results_eq(
  format('select number, status, as_of_entry_id = pg_temp.head() from public.settlement_rounds where id = %L', current_setting('pocky.round1')),
  $$values (1, 'open', true)$$,
  'Round 1 is open, as of the group''s latest entry'
);
select results_eq(
  format('select balance_paise from public.settlement_round_balances where round_id = %L order by balance_paise desc', current_setting('pocky.round1')),
  $$values (100000::bigint), (-40000::bigint), (-60000::bigint)$$,
  'Its snapshot: Hari is owed ₹1,000, Priya owes ₹400 and Rahul ₹600'
);
select results_eq(
  format('select position, amount_paise from public.settlement_round_transfers where round_id = %L order by position', current_setting('pocky.round1')),
  $$values (1, 60000::bigint), (2, 40000::bigint)$$,
  'Its plan, largest first: Rahul pays Hari ₹600, Priya pays Hari ₹400'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false, pg_temp.plan(array['r>h:60000', 'p>h:40000']))$$,
  'PKY19', null, 'No second round while round 1 is open: the same snapshot can''t be finalized twice'
);
select throws_ok(
  format($$insert into public.settlement_rounds (group_id, number, as_of_entry_id, status, closed_at) values (%L, 9, %s, 'settled', now())$$,
         current_setting('pocky.g'), pg_temp.head()),
  '23505', null, 'Even written directly, two rounds can''t share a snapshot'
);
select is(
  (select count(*)::int from public.group_activity where group_id = current_setting('pocky.g')::uuid and kind = 'settlement_round_finalized'
      and details @> '{"number": 1, "amount_paise": 100000, "payment_count": 2}'),
  1, 'The feed says round 1 was finalized: ₹1,000 in 2 payments'
);

-- ---------------------------------------------------------------------------------------------
-- Reading rounds, and UPI IDs
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
update public.profiles set upi_id = 'hari.menon@okaxis' where id = 'f6b00000-0000-4000-8000-00000000000a';
select throws_ok(
  $$update public.profiles set upi_id = 'Hari Menon' where id = 'f6b00000-0000-4000-8000-00000000000a'$$,
  '23514', null, 'A UPI ID must look like name@bank'
);
select is(
  (with r as (select public.get_settlement_rounds(current_setting('pocky.g')::uuid) -> 0 as j)
   select (select count(*) from jsonb_array_elements(j -> 'transfers') t where t ? 'to_upi_id' and t ->> 'to_upi_id' is not null)::int from r),
  0, 'Hari sees round 1, but nobody''s UPI ID: he pays nobody'
);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select is(
  (select jsonb_agg(t ->> 'to_upi_id' order by t ->> 'amount_paise' desc)
     from jsonb_array_elements(public.get_settlement_rounds(current_setting('pocky.g')::uuid) -> 0 -> 'transfers') t),
  '["hari.menon@okaxis", null]'::jsonb,
  'Rahul sees Hari''s UPI ID on his own payment only, not on Priya''s'
);
select is(public.get_settlement_rounds(current_setting('pocky.sg')::uuid), '[]'::jsonb, 'Nobody sees the rounds of a group they aren''t in');
select pg_temp.as('f6b00000-0000-4000-8000-00000000000d');
select is_empty(
  format('select 1 from public.settlement_rounds where group_id = %L', current_setting('pocky.g')),
  'Sam can''t read Goa Trip''s rounds directly either'
);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select results_eq(
  'select round_number, amount_paise, paid_paise, pending_paise, to_upi_id, other_name from public.list_my_round_transfers()',
  $$values (1, 60000::bigint, 0::bigint, 0::bigint, 'hari.menon@okaxis'::text, 'Hari'::text)$$,
  'Rahul''s part across his groups: he pays Hari ₹600, nothing paid yet'
);

-- ---------------------------------------------------------------------------------------------
-- Partial payments
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.tr', (select id::text from public.settlement_round_transfers
                                where round_id = current_setting('pocky.round1')::uuid and from_member_id = current_setting('pocky.r')::uuid), true);
select set_config('pocky.tp', (select id::text from public.settlement_round_transfers
                                where round_id = current_setting('pocky.round1')::uuid and from_member_id = current_setting('pocky.p')::uuid), true);
select set_config('pocky.pay1', public.record_round_payment(current_setting('pocky.tr')::uuid, gen_random_uuid(), 25000, 'upi', current_date)::text, true);
select results_eq(
  format('select status, method, amount_paise, round_transfer_id::text from public.settlements where id = %L', current_setting('pocky.pay1')),
  format($$values ('pending', 'upi', 25000::bigint, %L)$$, current_setting('pocky.tr')),
  'Rahul marks ₹250 of his ₹600 paid by UPI: it waits for Hari, and counts towards his payment of the plan'
);
select is(
  pg_temp.balance('r'), -60000::bigint,
  'Marking it paid moves no money in the books: only Hari''s confirmation does'
);
select throws_ok(
  format($$select public.record_round_payment(%L, gen_random_uuid(), 35001, 'cash', current_date)$$, current_setting('pocky.tr')),
  'PKY23', null, 'Rahul can''t pay more than is left: ₹350 (₹250 is waiting)'
);
select throws_ok(
  format($$select public.record_round_payment(%L, gen_random_uuid(), 100, 'upi', current_date)$$, current_setting('pocky.tp')),
  '42501', null, 'Nor pay towards Priya''s payment'
);
select throws_ok(
  format($$select public.record_round_payment(%L, gen_random_uuid(), 100, 'cheque', current_date)$$, current_setting('pocky.tr')),
  '22023', null, 'Payment methods are UPI, cash, bank transfer or manual'
);

select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
select public.confirm_settlement(current_setting('pocky.pay1')::uuid);
select is(
  pg_temp.balance('r'), -35000::bigint,
  'Hari confirms it: posted, Rahul now owes ₹350'
);
-- Hari records ₹150 of cash from Rahul: it counts at once.
select public.record_round_payment(current_setting('pocky.tr')::uuid, gen_random_uuid(), 15000, 'cash', current_date, 'Cash at dinner');
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select results_eq(
  'select paid_paise, pending_paise from public.list_my_round_transfers() where amount_paise = 60000',
  $$values (40000::bigint, 0::bigint)$$,
  'Each part is tracked on its own: ₹250 by UPI and ₹150 in cash, ₹400 of ₹600 paid'
);
-- Rahul pays the last ₹200 through the old "Record a payment": it counts towards his payment of the plan.
select set_config('pocky.pay3', public.record_settlement(current_setting('pocky.g')::uuid, gen_random_uuid(),
  current_setting('pocky.r')::uuid, current_setting('pocky.h')::uuid, 20000, current_date, null, 'bank_transfer')::text, true);
select is(
  (select round_transfer_id::text from public.settlements where id = current_setting('pocky.pay3')::uuid), current_setting('pocky.tr'),
  'A payment recorded the usual way goes towards the open round''s payment between the same two people'
);
select throws_ok(
  format($$update public.settlements set round_transfer_id = %L where id = %L$$, current_setting('pocky.tp'), current_setting('pocky.pay3')),
  '42501', null, 'Nobody can move a payment to another payment of the plan'
);
reset role;
select throws_ok(
  format($$update public.settlements set round_transfer_id = %L where id = %L$$, current_setting('pocky.tp'), current_setting('pocky.pay3')),
  '22023', null, '… not even directly: it would count between other people'
);
set local role authenticated;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
select public.confirm_settlement(current_setting('pocky.pay3')::uuid);
select is(
  (select status from public.settlement_rounds where id = current_setting('pocky.round1')::uuid), 'open',
  'Rahul has paid in full, but Priya hasn''t: round 1 is still open'
);

-- ---------------------------------------------------------------------------------------------
-- Settled: Priya pays her ₹400, and the round closes itself
-- ---------------------------------------------------------------------------------------------
select pg_temp.as('f6b00000-0000-4000-8000-00000000000c');
select set_config('pocky.pay4', public.record_round_payment(current_setting('pocky.tp')::uuid, gen_random_uuid(), 40000, 'upi', current_date)::text, true);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
select public.confirm_settlement(current_setting('pocky.pay4')::uuid);
select results_eq(
  format('select status, closed_by from public.settlement_rounds where id = %L', current_setting('pocky.round1')),
  $$values ('settled', 'f6b00000-0000-4000-8000-00000000000a'::uuid)$$,
  'Once Hari confirms the last payment, round 1 is settled'
);
select ok(
  pg_temp.balance('h') = 0
  and pg_temp.balance('r') = 0
  and pg_temp.balance('p') = 0,
  'Everyone is at zero: the plan moved exactly what was owed'
);
select is(
  (select count(*)::int from public.group_activity where group_id = current_setting('pocky.g')::uuid and kind = 'settlement_round_settled'
      and details @> '{"number": 1, "amount_paise": 100000}'),
  1, 'The feed says round 1 is settled'
);
select throws_ok(
  format($$select public.record_round_payment(%L, gen_random_uuid(), 100, 'cash', current_date)$$, current_setting('pocky.tp')),
  'PKY24', null, 'No more payments by a settled round'
);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select is_empty('select 1 from public.list_my_round_transfers()', 'Rahul has nothing left to pay in any open round');

-- ---------------------------------------------------------------------------------------------
-- Round 2, carried forward part-paid; round 3 settles what was left
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select pg_temp.save('f6b00000-0000-4000-8000-00000000000a', 'Dinner', 90000, current_setting('pocky.p'),
  pg_temp.shares(array[current_setting('pocky.h'), current_setting('pocky.r')], array[45000, 45000]));
select set_config('pocky.round2', pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false,
  pg_temp.plan(array['h>p:45000', 'r>p:45000']))::text, true);
set local role authenticated;
select pg_temp.as('f6b00000-0000-4000-8000-00000000000c');
select public.record_round_payment((select id from public.settlement_round_transfers where round_id = current_setting('pocky.round2')::uuid
                                     and from_member_id = current_setting('pocky.h')::uuid), gen_random_uuid(), 10000, 'cash', current_date);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000b');
select throws_ok(
  format($$select public.carry_forward_settlement_round(%L)$$, current_setting('pocky.round2')),
  '42501', null, 'Only admins carry a round forward'
);
select pg_temp.as('f6b00000-0000-4000-8000-00000000000a');
select public.carry_forward_settlement_round(current_setting('pocky.round2')::uuid);
select results_eq(
  format('select status, (select array_agg(carried_forward_paise order by position) from public.settlement_round_transfers where round_id = r.id)
            from public.settlement_rounds r where id = %L', current_setting('pocky.round2')),
  $$values ('carried_forward', array[35000, 45000]::bigint[])$$,
  'Hari carries round 2 forward: ₹350 of his own ₹450 and all of Rahul''s ₹450 are kept outstanding'
);
select is(
  (select details ->> 'amount_paise' from public.group_activity where group_id = current_setting('pocky.g')::uuid
      and kind = 'settlement_round_carried_forward' order by id desc limit 1),
  '80000', 'The feed says ₹800 was carried forward'
);
select throws_ok(
  format($$select public.carry_forward_settlement_round(%L)$$, current_setting('pocky.round2')),
  'PKY24', null, 'A round is carried forward once'
);
select is(
  pg_temp.balance('p'), 80000::bigint,
  'Carrying forward moves no money: Priya is still owed ₹800'
);

-- Round 3: the group looks at the balances now (the ₹100 Priya got is in them) and keeps them for
-- later, straight away.
set local role service_role;
select set_config('pocky.round3', pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', true,
  pg_temp.plan(array['r>p:45000', 'h>p:35000']))::text, true);
select results_eq(
  format('select r3.number, r3.status, r3.as_of_entry_id = r2.as_of_entry_id,
                 (select array_agg(carried_forward_paise order by position) from public.settlement_round_transfers where round_id = r3.id)
            from public.settlement_rounds r3, public.settlement_rounds r2 where r3.id = %L and r2.id = %L',
         current_setting('pocky.round3'), current_setting('pocky.round2')),
  $$values (3, 'carried_forward', false, array[45000, 35000]::bigint[])$$,
  'Round 3, from the books as they now stand, is carried forward at once: all ₹800 kept outstanding'
);
select throws_ok(
  $$select pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', true, pg_temp.plan(array['r>p:45000', 'h>p:35000']))$$,
  'PKY19', null, 'Carrying the same balances forward again would be a duplicate'
);
-- Round 4: the same balances, settled after all.
select set_config('pocky.round4', pg_temp.finalize('f6b00000-0000-4000-8000-00000000000a', false,
  pg_temp.plan(array['r>p:45000', 'h>p:35000']))::text, true);
select is(
  (select count(*)::int from public.settlement_rounds where group_id = current_setting('pocky.g')::uuid
      and as_of_entry_id = (select as_of_entry_id from public.settlement_rounds where id = current_setting('pocky.round4')::uuid)),
  2, 'Balances carried forward can be finalized again to settle them, with nothing changed: round 4'
);

-- ---------------------------------------------------------------------------------------------
-- History is kept
-- ---------------------------------------------------------------------------------------------
reset role;
select throws_ok(
  format($$update public.settlement_round_transfers set amount_paise = 1 where round_id = %L$$, current_setting('pocky.round1')),
  'PKY16', null, 'A round''s plan can''t be rewritten'
);
select throws_ok(
  format($$update public.settlement_round_balances set balance_paise = 1 where round_id = %L$$, current_setting('pocky.round1')),
  'PKY16', null, 'Nor its snapshot'
);
select throws_ok(
  format($$update public.settlement_rounds set status = 'open', closed_at = null where id = %L$$, current_setting('pocky.round1')),
  'PKY16', null, 'A settled round stays settled'
);
select throws_ok(
  format($$delete from public.settlement_rounds where id = %L$$, current_setting('pocky.round2')),
  'PKY16', null, 'Rounds are never deleted'
);
select lives_ok(
  format($$update public.settlement_rounds set finalized_by = null, closed_by = null where id = %L$$, current_setting('pocky.round1')),
  'Only who finalized or closed a round can be forgotten (when they delete their account)'
);

select * from finish();
rollback;
