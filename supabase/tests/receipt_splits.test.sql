-- Pocky · splitting a receipt item by item (pgTAP). Run with: npm run test:db
--
-- Phase 7B: a confirmed receipt, divided between the people who were there item by item with its
-- taxes, charges, discounts, round-off and any unexplained difference, is saved as a group expense
-- (split_type RECEIPT) with its bill: names, quantities and amounts copied from the receipt, never
-- from the caller; every line there exactly once; everything adding up, at commit too; posted to
-- the books; readable by the group, not outsiders; a receipt split only once and locked after
-- that; and an invited person's parts moving to their membership. Saves run as the service role,
-- as the split-receipt Edge Function does; owners as authenticated; "Studio" as postgres.
-- Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(69);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha (admin of Dinner Club, who scans the bills), Ben and Chitra (members), Isha
-- (invited by phone, never signed up), Sam (an outsider with a group and a receipt of his own).
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f7b00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000901', now(), '{"provider":"phone"}', now(), now()),
  ('f7b00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000902', now(), '{"provider":"phone"}', now(), now()),
  ('f7b00000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000903', now(), '{"provider":"phone"}', now(), now()),
  ('f7b00000-0000-4000-8000-00000000000d', 'authenticated', 'authenticated', '919500000904', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'f7b00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Ben', onboarding_completed = true where id = 'f7b00000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Chitra', onboarding_completed = true where id = 'f7b00000-0000-4000-8000-00000000000c';
update public.profiles set full_name = 'Sam', onboarding_completed = true where id = 'f7b00000-0000-4000-8000-00000000000d';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.as(user)                          the next statements run as this user
--   pg_temp.m(letter)                         a membership of Dinner Club: a(sha), b(en), c(hitra), i(sha, invited)
--   pg_temp.people(a, b, c)                   p_participants for Asha, Ben and Chitra
--   pg_temp.shares(kind, distribution, a, b, c)   a charge line divided between Asha, Ben and Chitra
--   pg_temp.items() / pg_temp.charges()       the parts of the dinner, as the bill splitter works them out
--   pg_temp.split(receipt, …)                 save_receipt_split into Dinner Club, as Asha, paid by Asha
--   pg_temp.dinner_bill(patch)                the dinner's bill, for create_receipt / save_receipt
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
create function pg_temp.as(p_user uuid) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.m(p_who text) returns text
language sql as $$ select current_setting('pocky.m' || p_who) $$;
create function pg_temp.people(p_a bigint default 47143, p_b bigint default 27714, p_c bigint default 30143) returns jsonb
language sql as $$
  select jsonb_build_array(
    jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', p_a),
    jsonb_build_object('member_id', pg_temp.m('b'), 'share_paise', p_b),
    jsonb_build_object('member_id', pg_temp.m('c'), 'share_paise', p_c))
$$;
create function pg_temp.shares(p_kind text, p_distribution text, p_a bigint, p_b bigint, p_c bigint) returns jsonb
language sql as $$
  select jsonb_build_object('kind', p_kind, 'distribution', p_distribution, 'shares', jsonb_build_array(
    jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', p_a),
    jsonb_build_object('member_id', pg_temp.m('b'), 'share_paise', p_b),
    jsonb_build_object('member_id', pg_temp.m('c'), 'share_paise', p_c)))
$$;
-- Pizza: Asha · Burger: Ben · Pasta: Chitra · Cold Coffee (2): one each for Asha and Ben.
create function pg_temp.items(p_pizza bigint default 40000, p_coffee_units int[] default array[1, 1]) returns jsonb
language sql as $$
  select jsonb_build_array(
    jsonb_build_object('position', 1, 'split', 'equal', 'shares', jsonb_build_array(jsonb_build_object('member_id', pg_temp.m('a'), 'weight', null, 'share_paise', p_pizza))),
    jsonb_build_object('position', 2, 'split', 'equal', 'shares', jsonb_build_array(jsonb_build_object('member_id', pg_temp.m('b'), 'weight', null, 'share_paise', 20000))),
    jsonb_build_object('position', 3, 'split', 'equal', 'shares', jsonb_build_array(jsonb_build_object('member_id', pg_temp.m('c'), 'weight', null, 'share_paise', 30000))),
    jsonb_build_object('position', 4, 'split', 'units', 'shares', jsonb_build_array(
      jsonb_build_object('member_id', pg_temp.m('a'), 'weight', p_coffee_units[1], 'share_paise', 7500),
      jsonb_build_object('member_id', pg_temp.m('b'), 'weight', p_coffee_units[2], 'share_paise', 7500))))
$$;
-- Subtotals 475 / 275 / 300 of 1,050: GST, service and the discount in proportion; delivery ₹10
-- each; packing in proportion; round-off ₹1.50 (68 / 39 / 43 paise).
create function pg_temp.charges() returns jsonb
language sql as $$
  select jsonb_build_array(
    pg_temp.shares('tax', 'proportional', 2375, 1375, 1500),
    pg_temp.shares('service_charge', 'proportional', 4750, 2750, 3000),
    pg_temp.shares('discount', 'proportional', -9500, -5500, -6000),
    pg_temp.shares('delivery_fee', 'equal', 1000, 1000, 1000),
    pg_temp.shares('packing_fee', 'proportional', 950, 550, 600),
    pg_temp.shares('round_off', 'proportional', 68, 39, 43))
$$;
create function pg_temp.split(p_receipt text, p_request uuid default gen_random_uuid(), p_participants jsonb default null,
                              p_items jsonb default null, p_charges jsonb default null,
                              p_user uuid default 'f7b00000-0000-4000-8000-00000000000a', p_group text default null, p_paid_by text default null)
returns uuid
language sql as $$
  select public.save_receipt_split(p_user, p_receipt::uuid, coalesce(p_group, current_setting('pocky.g'))::uuid, p_request,
                                   'Dinner at Spice Garden', null, 'food', date '2026-12-08', coalesce(p_paid_by, pg_temp.m('a'))::uuid,
                                   coalesce(p_participants, pg_temp.people()), coalesce(p_items, pg_temp.items()), coalesce(p_charges, pg_temp.charges()))
$$;
create function pg_temp.dinner_bill(p_patch jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object(
    'merchant', 'Spice Garden', 'date', '2026-12-08', 'currency', 'INR',
    'items', '[{"name":"Pizza","quantity":null,"unit_price_minor":null,"line_total_minor":40000},
               {"name":"Burger","quantity":1,"unit_price_minor":20000,"line_total_minor":20000},
               {"name":"Pasta","quantity":1,"unit_price_minor":30000,"line_total_minor":30000},
               {"name":"Cold Coffee","quantity":2,"unit_price_minor":7500,"line_total_minor":15000}]'::jsonb,
    'charges', '[{"kind":"tax","label":"GST 5%","amount_minor":5250},
                 {"kind":"service_charge","label":"","amount_minor":10500},
                 {"kind":"discount","label":"Happy hour","amount_minor":21000},
                 {"kind":"delivery_fee","label":"","amount_minor":3000},
                 {"kind":"packing_fee","label":"Packing","amount_minor":2100},
                 {"kind":"tax","label":"CGST (in the prices)","amount_minor":900,"included":true},
                 {"kind":"discount","label":"Coupon","amount_minor":0}]'::jsonb,
    'subtotal_minor', 105000, 'round_off_minor', 150, 'total_minor', 105000, 'uncertain_fields', '[]'::jsonb
  ) || p_patch
$$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'public.save_receipt_split(uuid, uuid, uuid, uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public.save_receipt_split(uuid, uuid, uuid, uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb)', 'execute')
  and not has_function_privilege('anon', 'public.save_receipt_split(uuid, uuid, uuid, uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb)', 'execute'),
  'Only the server saves a receipt''s split (through the split-receipt Edge Function)'
);
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select'))
     from unnest(array['public.expense_bill_items', 'public.expense_bill_item_shares', 'public.expense_bill_charges', 'public.expense_bill_charge_shares']) as t)
  and not (select bool_or(has_table_privilege(r, t, p))
             from unnest(array['public.expense_bill_items', 'public.expense_bill_item_shares', 'public.expense_bill_charges', 'public.expense_bill_charge_shares']) as t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) as p,
                  unnest(array['authenticated', 'anon']) as r)
  and not (select bool_or(has_table_privilege('anon', t, 'select'))
             from unnest(array['public.expense_bill_items', 'public.expense_bill_item_shares', 'public.expense_bill_charges', 'public.expense_bill_charge_shares']) as t),
  'Members may read the bills of expenses; nobody writes them directly, and signed-out visitors can''t read them'
);
select ok(
  (select bool_and(c.relrowsecurity) from pg_class c
    where c.oid in ('public.expense_bill_items'::regclass, 'public.expense_bill_item_shares'::regclass,
                    'public.expense_bill_charges'::regclass, 'public.expense_bill_charge_shares'::regclass)),
  'Row-level security is on for every bill table'
);
select ok(
  not has_function_privilege('authenticated', 'private.assert_bill_consistent(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'private.expense_bill_json(uuid)', 'execute'),
  'The checks and the bill''s JSON are internal to the database'
);

-- ---------------------------------------------------------------------------------------------
-- The group and the receipts
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('f7b00000-0000-4000-8000-00000000000a');
do $$
begin
  perform set_config('pocky.g', public.create_group('Dinner Club', '🍕', 'peach', gen_random_uuid())::text, true);
  perform set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000902'))::text, true);
  perform set_config('pocky.mc', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000903'))::text, true);
  perform set_config('pocky.mi', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000905', 'Isha'))::text, true);
  perform set_config('pocky.ma', (select member_id from public.get_group_members(current_setting('pocky.g')::uuid)
                                   where user_id = 'f7b00000-0000-4000-8000-00000000000a')::text, true);
  -- The dinner, confirmed; the same bill still in review; a bill in dollars, confirmed.
  perform set_config('pocky.dinner', (public.create_receipt(gen_random_uuid(), pg_temp.dinner_bill(), null, null, null) ->> 'id'), true);
  perform public.save_receipt(current_setting('pocky.dinner')::uuid, pg_temp.dinner_bill(), true);
  perform set_config('pocky.draft', (public.create_receipt(gen_random_uuid(), pg_temp.dinner_bill(), null, null, null) ->> 'id'), true);
  perform set_config('pocky.usd', (public.create_receipt(gen_random_uuid(), pg_temp.dinner_bill('{"currency":"USD"}'), null, null, null) ->> 'id'), true);
  perform public.save_receipt(current_setting('pocky.usd')::uuid, pg_temp.dinner_bill('{"currency":"USD"}'), true);
  -- A chai stall: 3 chai, samosas, free water; the total is ₹10 more than the lines (no tax printed).
  perform set_config('pocky.chai', (public.create_receipt(gen_random_uuid(), jsonb_build_object(
    'merchant', 'Chai Point', 'date', '2026-12-08', 'currency', 'INR',
    'items', '[{"name":"Chai","quantity":3,"line_total_minor":9000},{"name":"Samosa","quantity":2,"line_total_minor":6000},
               {"name":"Water","quantity":1,"line_total_minor":0}]'::jsonb,
    'charges', '[]'::jsonb, 'round_off_minor', null, 'total_minor', 16000), null, null, null) ->> 'id'), true);
  perform public.save_receipt(current_setting('pocky.chai')::uuid, jsonb_build_object(
    'merchant', 'Chai Point', 'date', '2026-12-08', 'currency', 'INR',
    'items', '[{"name":"Chai","quantity":3,"line_total_minor":9000},{"name":"Samosa","quantity":2,"line_total_minor":6000},
               {"name":"Water","quantity":1,"line_total_minor":0}]'::jsonb,
    'charges', '[]'::jsonb, 'round_off_minor', null, 'total_minor', 16000), true);
end $$;
select pg_temp.as('f7b00000-0000-4000-8000-00000000000d');
do $$
begin
  perform set_config('pocky.sg', public.create_group('Sam''s flat', '🏠', 'mint', gen_random_uuid())::text, true);
  perform set_config('pocky.ms', (select member_id from public.get_group_members(current_setting('pocky.sg')::uuid))::text, true);
  perform set_config('pocky.sams', (public.create_receipt(gen_random_uuid(), pg_temp.dinner_bill(), null, null, null) ->> 'id'), true);
  perform public.save_receipt(current_setting('pocky.sams')::uuid, pg_temp.dinner_bill(), true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Whose receipt, in what state
-- ---------------------------------------------------------------------------------------------
set local role service_role;
reset request.jwt.claims;
select throws_ok($$select pg_temp.split(current_setting('pocky.draft'))$$,
  'PKY28', 'Confirm the receipt before splitting it.', 'A receipt still in review can''t be split');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_user => 'f7b00000-0000-4000-8000-00000000000b')$$,
  '42501', 'You can only split your own receipts.', 'Only its owner can split a receipt');
select throws_ok($$select pg_temp.split(current_setting('pocky.usd'))$$,
  'PKY28', 'Only a bill in rupees can be split in a group.', 'A bill in another currency can''t be split in a group (they keep their books in rupees)');
select throws_ok($$select pg_temp.split(current_setting('pocky.sams'), p_user => 'f7b00000-0000-4000-8000-00000000000d')$$,
  '42501', 'Only members can add expenses to this group.', 'Sam can''t split his receipt into a group he isn''t in');

-- ---------------------------------------------------------------------------------------------
-- Every line there once, as the receipt has it
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => pg_temp.items() - 3)$$,
  '22023', 'Say who had every item of the receipt.', 'Every item of the receipt must be there');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => jsonb_set(pg_temp.items(), '{1,position}', '5'))$$,
  '22023', 'Item 2 of the receipt is missing.', '… in the receipt''s order');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => jsonb_set(pg_temp.items(), '{0}', '{"position":1,"split":null,"shares":[]}'))$$,
  '22023', 'Give “Pizza” to someone.', 'An item with an amount must be given to someone');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'),
                    p_items => jsonb_set(pg_temp.items(), '{2,shares,0,member_id}', to_jsonb(pg_temp.m('i'))))$$,
  '22023', 'Everyone who had “Pasta” must be in the bill.', 'Only people in the bill can have an item');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => jsonb_set(pg_temp.items(), '{0,shares,0,weight}', '2'))$$,
  '22023', '“Pizza” is shared equally, so it has no weights.', 'An item shared equally has no weights');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => jsonb_set(pg_temp.items(), '{3,shares,0,weight}', '0'))$$,
  '22023', 'Give everyone who had “Cold Coffee” a number from 1 to 999.', 'Units and weights are 1 to 999');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_charges => pg_temp.charges() - 5)$$,
  '22023', 'Divide every tax, charge and discount of the receipt.', 'Every charge, and the round-off, must be there');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_charges => jsonb_set(pg_temp.charges(), '{0,kind}', '"service_charge"'))$$,
  '22023', 'Line 1 of the charges doesn''t match the receipt.', '… in the receipt''s order');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_charges => jsonb_set(pg_temp.charges(), '{0,distribution}', '"equal"'))$$,
  '22023', 'Only delivery, packing and other fees can be divided equally.', 'Taxes are divided in proportion');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_charges => pg_temp.charges() #- '{3,shares,2}')$$,
  '22023', 'Divide “Delivery fee” between everyone in the bill.', 'A charge is divided between everyone in the bill');

-- ---------------------------------------------------------------------------------------------
-- Adding up
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_participants => pg_temp.people(47142), p_items => pg_temp.items(39999))$$,
  'PKY15', null, 'Parts that don''t add up to the receipt''s total are refused');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => pg_temp.items(39999))$$,
  'PKY15', null, '… and so are item parts that don''t add up to the item');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_items => pg_temp.items(p_coffee_units => array[1, 2]))$$,
  'PKY15', 'Every item of “Dinner at Spice Garden” must be shared out exactly.', 'Units must add up to the item''s quantity');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_participants => pg_temp.people(47144, 27713))$$,
  'PKY15', 'The shares of “Dinner at Spice Garden” must match its bill.', 'Everyone owes exactly their items and their part of the charges');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'),
                    p_charges => jsonb_set(jsonb_set(pg_temp.charges(), '{0,shares,0,share_paise}', '2376'), '{0,shares,1,share_paise}', '1374'))$$,
  'PKY15', 'The shares of “Dinner at Spice Garden” must match its bill.', 'Moving a paisa of tax between people without moving their shares is refused');

-- ---------------------------------------------------------------------------------------------
-- Who is in it
-- ---------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'), p_paid_by => current_setting('pocky.ms'))$$,
  'PKY14', 'Whoever paid must be in the group.', 'Whoever paid must be in the group');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'),
                    p_participants => jsonb_set(pg_temp.people(), '{2,member_id}', to_jsonb(current_setting('pocky.ms'))))$$,
  'PKY14', 'Everyone in the bill must be in the group.', 'Everyone in the bill must be in the group');

-- ---------------------------------------------------------------------------------------------
-- Saving the dinner
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.e', pg_temp.split(current_setting('pocky.dinner'), current_setting('pocky.req')::uuid)::text, true);

set local role postgres;
select results_eq(
  format('select split_type, total_amount_paise, title, paid_by, status, category, expense_date from public.expenses where id = %L', current_setting('pocky.e')),
  format($$values ('RECEIPT', 105000::bigint, 'Dinner at Spice Garden', %L::uuid, 'pending', 'food', date '2026-12-08')$$, pg_temp.m('a')),
  'The split is saved as a group expense of the receipt''s total, waiting for Ben and Chitra to accept it (Phase 8)'
);
select results_eq(
  format('select member_id, position, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.e')),
  format($$values (%L::uuid, 1::smallint, 47143::bigint), (%L::uuid, 2::smallint, 27714::bigint), (%L::uuid, 3::smallint, 30143::bigint)$$,
         pg_temp.m('a'), pg_temp.m('b'), pg_temp.m('c')),
  'Asha owes ₹471.43, Ben ₹277.14 and Chitra ₹301.43: ₹1,050 together, exactly the bill''s total'
);
select results_eq(
  format('select position, name, quantity, amount_paise, split_method from public.expense_bill_items where expense_id = %L order by position', current_setting('pocky.e')),
  $$values (1::smallint, 'Pizza', null::numeric, 40000::bigint, 'equal'), (2::smallint, 'Burger', 1::numeric, 20000::bigint, 'equal'),
           (3::smallint, 'Pasta', 1::numeric, 30000::bigint, 'equal'), (4::smallint, 'Cold Coffee', 2::numeric, 15000::bigint, 'units')$$,
  'The items are the receipt''s: names, quantities and amounts copied from it, with how each was shared'
);
select results_eq(
  format($$select s.member_id, s.weight, s.share_paise from public.expense_bill_item_shares s
            join public.expense_bill_items i on i.id = s.item_id where i.expense_id = %L and i.name = 'Cold Coffee' order by s.share_paise, s.weight$$,
         current_setting('pocky.e')),
  format($$values (%L::uuid, 1, 7500::bigint), (%L::uuid, 1, 7500::bigint)$$, pg_temp.m('a'), pg_temp.m('b')),
  'A shared item: one Cold Coffee each for Asha and Ben'
);
select is(
  (select count(*) from public.expense_bill_item_shares s where s.expense_id = current_setting('pocky.e')::uuid and s.member_id = pg_temp.m('a')::uuid),
  2::bigint, 'One person with several items: Asha had the pizza and a coffee'
);
select results_eq(
  format('select position, kind, label, amount_paise, distribution from public.expense_bill_charges where expense_id = %L order by position', current_setting('pocky.e')),
  $$values (1::smallint, 'tax', 'GST 5%', 5250::bigint, 'proportional'), (2::smallint, 'service_charge', 'Service charge', 10500::bigint, 'proportional'),
           (3::smallint, 'discount', 'Happy hour', -21000::bigint, 'proportional'), (4::smallint, 'delivery_fee', 'Delivery fee', 3000::bigint, 'equal'),
           (5::smallint, 'packing_fee', 'Packing', 2100::bigint, 'proportional'), (6::smallint, 'round_off', 'Round-off', 150::bigint, 'proportional')$$,
  'The charges that change the bill, labelled as printed (or by kind), the discount taken off, then the round-off; not the tax already in the prices, nor the ₹0 coupon'
);
select is(
  (select sum(amount_paise) from public.expense_bill_items where expense_id = current_setting('pocky.e')::uuid)
  + (select sum(amount_paise) from public.expense_bill_charges where expense_id = current_setting('pocky.e')::uuid),
  105000::numeric,
  'Items and charges add up to the total'
);
select is(
  (select expense_id from public.receipts where id = current_setting('pocky.dinner')::uuid)::text, current_setting('pocky.e'),
  'The receipt remembers the expense it was split into'
);
select is(
  (select count(*) from public.journal_entries where expense_id = current_setting('pocky.e')::uuid), 0::bigint,
  'Until they do, it isn''t in the books'
);
select pg_temp.approve(current_setting('pocky.e')::uuid);
select results_eq(
  format($$select a.member_id, p.kind, p.amount_paise from public.journal_entries j join public.postings p on p.entry_id = j.id
            join public.accounts a on a.id = p.account_id where j.expense_id = %L order by p.id$$, current_setting('pocky.e')),
  format($$values (%1$L::uuid, 'paid', 105000::bigint), (%1$L::uuid, 'share', -47143::bigint), (%2$L::uuid, 'share', -27714::bigint), (%3$L::uuid, 'share', -30143::bigint)$$,
         pg_temp.m('a'), pg_temp.m('b'), pg_temp.m('c')),
  'Once they accept, it is posted to the group''s books like any expense: Asha credited ₹1,050, everyone debited what they owe'
);
select ok(
  (select jsonb_array_length(expense_snapshot -> 'bill' -> 'items') = 4 and jsonb_array_length(expense_snapshot -> 'bill' -> 'charges') = 6
          and expense_snapshot ->> 'split_type' = 'RECEIPT'
     from public.expense_versions where expense_id = current_setting('pocky.e')::uuid and version_number = 1),
  'Version 1 keeps the whole bill'
);
select is(
  (select details ->> 'split_type' from public.group_activity
    where group_id = current_setting('pocky.g')::uuid and kind = 'expense_created' and details ->> 'expense_id' = current_setting('pocky.e')),
  'RECEIPT', 'The feed has a card for it'
);

-- ---------------------------------------------------------------------------------------------
-- Once only, and locked after
-- ---------------------------------------------------------------------------------------------
set local role service_role;
select is(pg_temp.split(current_setting('pocky.dinner'), current_setting('pocky.req')::uuid)::text, current_setting('pocky.e'),
  'Sending the same request again returns the same expense');
select is((select count(*) from public.expenses where group_id = current_setting('pocky.g')::uuid), 1::bigint, '… and saves nothing new');
select throws_ok($$select pg_temp.split(current_setting('pocky.dinner'))$$,
  'PKY28', 'This receipt has already been split into a group expense.', 'A receipt is split only once');

set local role authenticated;
select pg_temp.as('f7b00000-0000-4000-8000-00000000000a');
select throws_ok(format($$select public.save_receipt(%L, pg_temp.dinner_bill(), true)$$, current_setting('pocky.dinner')),
  'PKY28', 'This receipt has been split into a group expense, so it can''t be changed.', 'A split receipt can''t be changed, so it never disagrees with its expense');
select is((select expense_id from public.receipts where id = current_setting('pocky.dinner')::uuid)::text, current_setting('pocky.e'),
  'Its owner sees which expense it became');

-- ---------------------------------------------------------------------------------------------
-- Who can read the bill
-- ---------------------------------------------------------------------------------------------
select pg_temp.as('f7b00000-0000-4000-8000-00000000000b');
select is(
  (select count(*) from public.expense_bill_items where expense_id = current_setting('pocky.e')::uuid)
  + (select count(*) from public.expense_bill_charges where expense_id = current_setting('pocky.e')::uuid),
  10::bigint, 'Ben, a member, can read the bill''s items and charges'
);
select is(
  (select count(*) from public.expense_bill_item_shares where expense_id = current_setting('pocky.e')::uuid)
  + (select count(*) from public.expense_bill_charge_shares where expense_id = current_setting('pocky.e')::uuid),
  5::bigint + 18, '… and everyone''s part of each'
);
select is((select count(*) from public.receipts where id = current_setting('pocky.dinner')::uuid), 0::bigint,
  'but not the receipt itself, which stays Asha''s');
select ok(
  (select e -> 'bill' -> 'items' -> 3 ->> 'name' = 'Cold Coffee'
          and jsonb_array_length(e -> 'bill' -> 'charges') = 6
          and e -> 'bill' -> 'charges' -> 2 ->> 'amount_paise' = '-21000'
          and jsonb_array_length(e -> 'bill' -> 'items' -> 3 -> 'shares') = 2
     from jsonb_array_elements(public.get_group_ledger(current_setting('pocky.g')::uuid) -> 'expenses') as e
    where e ->> 'id' = current_setting('pocky.e')),
  'The group''s ledger has the bill, so everyone can see how each share was worked out'
);
select pg_temp.as('f7b00000-0000-4000-8000-00000000000d');
select is(
  (select count(*) from public.expense_bill_items) + (select count(*) from public.expense_bill_item_shares)
  + (select count(*) from public.expense_bill_charges) + (select count(*) from public.expense_bill_charge_shares),
  0::bigint, 'Sam, not in the group, can read none of it'
);

-- ---------------------------------------------------------------------------------------------
-- A ₹0 line, an unexplained difference, and someone invited by phone
-- ---------------------------------------------------------------------------------------------
-- Chai (3): Ben 1, Isha 2 · Samosas: Asha and Isha · Water: nobody. The ₹10 the lines don't
-- explain, in proportion to 30 / 30 / 90: 2 / 2 / 6.
set local role service_role;
reset request.jwt.claims;
select throws_ok(
  format($$select public.save_receipt_split('f7b00000-0000-4000-8000-00000000000a', %L, %L, gen_random_uuid(), 'Chai', null, 'food', date '2026-12-08', %L,
    jsonb_build_array(jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', 3000), jsonb_build_object('member_id', pg_temp.m('b'), 'share_paise', 3000),
                      jsonb_build_object('member_id', pg_temp.m('i'), 'share_paise', 9000)),
    jsonb_build_array(
      jsonb_build_object('position', 1, 'split', 'units', 'shares', jsonb_build_array(
        jsonb_build_object('member_id', pg_temp.m('b'), 'weight', 1, 'share_paise', 3000), jsonb_build_object('member_id', pg_temp.m('i'), 'weight', 2, 'share_paise', 6000))),
      jsonb_build_object('position', 2, 'split', 'equal', 'shares', jsonb_build_array(
        jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', 3000), jsonb_build_object('member_id', pg_temp.m('i'), 'share_paise', 3000))),
      jsonb_build_object('position', 3, 'split', null, 'shares', '[]'::jsonb)),
    '[]'::jsonb)$$, current_setting('pocky.chai'), current_setting('pocky.g'), pg_temp.m('a')),
  '22023', 'Divide every tax, charge and discount of the receipt.', 'What the lines don''t explain must be divided too'
);
select set_config('pocky.ce', public.save_receipt_split('f7b00000-0000-4000-8000-00000000000a', current_setting('pocky.chai')::uuid, current_setting('pocky.g')::uuid,
  gen_random_uuid(), 'Chai', null, 'food', date '2026-12-08', pg_temp.m('c')::uuid,
  jsonb_build_array(jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', 3200), jsonb_build_object('member_id', pg_temp.m('b'), 'share_paise', 3200),
                    jsonb_build_object('member_id', pg_temp.m('i'), 'share_paise', 9600)),
  jsonb_build_array(
    jsonb_build_object('position', 1, 'split', 'units', 'shares', jsonb_build_array(
      jsonb_build_object('member_id', pg_temp.m('b'), 'weight', 1, 'share_paise', 3000), jsonb_build_object('member_id', pg_temp.m('i'), 'weight', 2, 'share_paise', 6000))),
    jsonb_build_object('position', 2, 'split', 'equal', 'shares', jsonb_build_array(
      jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', 3000), jsonb_build_object('member_id', pg_temp.m('i'), 'share_paise', 3000))),
    jsonb_build_object('position', 3, 'split', null, 'shares', '[]'::jsonb)),
  jsonb_build_array(jsonb_build_object('kind', 'difference', 'distribution', 'proportional', 'shares', jsonb_build_array(
    jsonb_build_object('member_id', pg_temp.m('a'), 'share_paise', 200), jsonb_build_object('member_id', pg_temp.m('b'), 'share_paise', 200),
    jsonb_build_object('member_id', pg_temp.m('i'), 'share_paise', 600)))))::text, true);

set local role postgres;
-- Everyone accepts (Isha, invited by phone, confirmed by Asha).
select pg_temp.approve(current_setting('pocky.ce')::uuid);
select results_eq(
  format('select kind, label, amount_paise from public.expense_bill_charges where expense_id = %L', current_setting('pocky.ce')),
  $$values ('difference', 'Not itemised on the bill', 1000::bigint)$$,
  'The ₹10 the lines don''t explain is a line of its own, divided like the round-off'
);
select results_eq(
  format($$select split_method, (select count(*) from public.expense_bill_item_shares s where s.item_id = i.id)
            from public.expense_bill_items i where i.expense_id = %L and i.name = 'Water'$$, current_setting('pocky.ce')),
  $$values (null::text, 0::bigint)$$,
  'A ₹0 line can be left with nobody'
);
select ok(
  not exists (select 1 from public.expense_participants where expense_id = current_setting('pocky.ce')::uuid and member_id = pg_temp.m('c')::uuid)
  and (select paid_by from public.expenses where id = current_setting('pocky.ce')::uuid) = pg_temp.m('c')::uuid,
  'Chitra, who wasn''t there, isn''t in the bill (she owes nothing), yet she can be the one who paid'
);

-- ---------------------------------------------------------------------------------------------
-- Every expense adds up, whoever writes (checked at commit)
-- ---------------------------------------------------------------------------------------------
select lives_ok('set constraints all immediate', 'Every expense saved adds up: the commit-time checks pass');
select throws_ok(
  format($$update public.expense_bill_item_shares set share_paise = share_paise + 1 where expense_id = %L and weight = 2$$, current_setting('pocky.ce')),
  'PKY15', null, 'Item parts that stop adding up are refused, even from Studio');
select throws_ok(
  format($$update public.expense_bill_charge_shares set share_paise = share_paise - 1 where expense_id = %L and share_paise = 600$$, current_setting('pocky.ce')),
  'PKY15', null, 'So are charge parts');
select throws_ok(
  format($$update public.expense_bill_item_shares set weight = 3 where expense_id = %L and weight = 2$$, current_setting('pocky.ce')),
  'PKY15', null, 'And units that stop adding up to the quantity');
select throws_ok(
  format($$delete from public.expense_bill_charges where expense_id = %L$$, current_setting('pocky.ce')),
  'PKY15', null, 'Removing a charge without changing the total is refused');
select throws_ok(
  format($$delete from public.expense_bill_charge_shares where expense_id = %L and member_id = %L and share_paise = 1000$$, current_setting('pocky.e'), pg_temp.m('c')),
  'PKY15', null, 'Leaving someone out of a charge is refused');
select throws_ok(
  format($$update public.expenses set split_type = 'SPLIT' where id = %L$$, current_setting('pocky.e')),
  'PKY15', null, 'An expense split from a receipt can''t turn into another kind and keep its bill');
select throws_ok(
  format($$insert into public.expense_bill_charges (expense_id, group_id, position, kind, label, amount_paise, distribution)
            values (%L, %L, 9, 'tax', 'GST', 500, 'equal')$$, current_setting('pocky.e'), current_setting('pocky.g')),
  '23514', null, 'A tax is never divided equally (constraint)');
select throws_ok(
  format($$insert into public.expense_bill_charges (expense_id, group_id, position, kind, label, amount_paise, distribution)
            values (%L, %L, 9, 'discount', 'Offer', 500, 'proportional')$$, current_setting('pocky.e'), current_setting('pocky.g')),
  '23514', null, 'A discount always takes money off (constraint)');
select throws_ok(
  format($$insert into public.expense_bill_items (expense_id, group_id, position, name, amount_paise, split_method)
            values (%L, %L, 9, 'Mystery', 500, null)$$, current_setting('pocky.e'), current_setting('pocky.g')),
  '23514', null, 'Only a ₹0 line can be left with nobody (constraint)');
select throws_ok(
  format($$update public.receipts set status = 'review', confirmed_at = null where id = %L$$, current_setting('pocky.dinner')),
  '23514', null, 'A split receipt stays confirmed (constraint)');

-- ---------------------------------------------------------------------------------------------
-- Isha turns out to be Ben (an invited person who already had a membership): her parts move to his
-- ---------------------------------------------------------------------------------------------
set constraints all deferred;
select private.move_member_expenses(pg_temp.m('i')::uuid, pg_temp.m('b')::uuid);
select results_eq(
  format('select member_id, share_paise from public.expense_participants where expense_id = %L order by position', current_setting('pocky.ce')),
  format($$values (%L::uuid, 3200::bigint), (%L::uuid, 12800::bigint)$$, pg_temp.m('a'), pg_temp.m('b')),
  'One participant with both shares: Ben owes ₹128'
);
select results_eq(
  format($$select i.name, s.weight, s.share_paise from public.expense_bill_item_shares s join public.expense_bill_items i on i.id = s.item_id
            where s.expense_id = %L and s.member_id = %L order by i.position$$, current_setting('pocky.ce'), pg_temp.m('b')),
  $$values ('Chai', 3, 9000::bigint), ('Samosa', null::integer, 3000::bigint)$$,
  'The chai both had is one part with all 3 units; the samosa only she had is now his'
);
select results_eq(
  format('select member_id, share_paise from public.expense_bill_charge_shares where expense_id = %L order by share_paise', current_setting('pocky.ce')),
  format($$values (%L::uuid, 200::bigint), (%L::uuid, 800::bigint)$$, pg_temp.m('a'), pg_temp.m('b')),
  'Their parts of the difference are one'
);
select results_eq(
  format($$select version_number, origin, status, (select approved_version from public.expenses where id = %1$L)
             from public.expense_versions where expense_id = %1$L order by version_number$$, current_setting('pocky.ce')),
  $$values (1, 'created', 'approved', 2), (2, 'membership_merged', 'approved', 2)$$,
  'The approved Chai gets a version as it now stands (Phase 8): approved, without asking anyone again'
);
select lives_ok('set constraints all immediate', 'Everything still adds up after the move');

-- ---------------------------------------------------------------------------------------------
-- Deleting the receipt keeps the expense
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('f7b00000-0000-4000-8000-00000000000a');
select lives_ok(format('select public.delete_receipt(%L)', current_setting('pocky.dinner')), 'Asha can still delete the receipt');
set local role postgres;
select ok(
  exists (select 1 from public.expenses where id = current_setting('pocky.e')::uuid)
  and (select count(*) from public.expense_bill_items where expense_id = current_setting('pocky.e')::uuid) = 4,
  'The expense, with its own copy of the bill, stays'
);

select * from finish();
rollback;
