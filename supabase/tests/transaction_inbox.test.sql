-- Pocky · transaction inbox and imports (pgTAP). Run with: npm run test:db
--
-- Phase 11: transactions typed in or imported from a bank statement (with consent), each
-- classified as a personal expense, linked to a group expense, or ignored. Certain duplicates (the
-- same bank reference) are refused or left out and listed; uncertain ones are added and flagged
-- for review, never dropped. Everything is the owner's alone, written only through the functions,
-- and nothing counts as spending until it's classified. Calls run as the user (or the service role
-- for group expenses, as the Edge Function does). Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(69);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha and Rahul, who share a group, and Dev, who doesn't.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('fb100000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000501', now(), '{"provider":"phone"}', now(), now()),
  ('fb100000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000502', now(), '{"provider":"phone"}', now(), now()),
  ('fb100000-0000-4000-8000-00000000000c', 'authenticated', 'authenticated', '919500000503', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'fb100000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'fb100000-0000-4000-8000-00000000000b';
update public.profiles set full_name = 'Dev', onboarding_completed = true where id = 'fb100000-0000-4000-8000-00000000000c';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.add(amount, days ago, counterparty, reference, direction)   add_inbox_transaction: its result
--   pg_temp.row(line, days ago, direction, amount, counterparty, description, reference)   a statement row
--   pg_temp.tx(id)                                                     the stored transaction (as postgres)
--   pg_temp.id(setting)                                                a uuid saved with set_config
create function pg_temp.add(p_amount bigint, p_days integer, p_counterparty text, p_reference text default null, p_direction text default 'debit')
returns jsonb language sql as $$
  select public.add_inbox_transaction(gen_random_uuid(), p_direction, p_amount, current_date - p_days, p_counterparty, p_reference)
$$;
create function pg_temp.row(p_line integer, p_days integer, p_direction text, p_amount bigint, p_counterparty text, p_description text, p_reference text)
returns jsonb language sql as $$
  select jsonb_build_object('line', p_line, 'date', current_date - p_days, 'direction', p_direction, 'amount_paise', p_amount,
                            'counterparty', p_counterparty, 'description', p_description, 'reference', p_reference)
$$;
create function pg_temp.tx(p_id uuid) returns public.inbox_transactions
language sql security definer as $$ select * from public.inbox_transactions where id = p_id $$;
create function pg_temp.id(p_name text) returns uuid
language sql as $$ select current_setting('pocky.' || p_name)::uuid $$;
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges: owner-only reads, no direct writes.
-- ---------------------------------------------------------------------------------------------
select has_table('public', 'inbox_transactions', 'inbox_transactions exists');
select has_table('public', 'statement_imports', 'statement_imports exists');
select ok(
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.inbox_transactions'::regclass, 'public.statement_imports'::regclass)),
  'row level security is on for both'
);
select ok(
  not has_table_privilege('authenticated', 'public.inbox_transactions', 'insert')
  and not has_table_privilege('authenticated', 'public.inbox_transactions', 'update')
  and not has_table_privilege('authenticated', 'public.inbox_transactions', 'delete')
  and not has_table_privilege('authenticated', 'public.statement_imports', 'insert')
  and not has_table_privilege('authenticated', 'public.statement_imports', 'delete'),
  'nobody writes the tables directly: only the functions do'
);
select ok(
  not has_function_privilege('anon', 'public.get_inbox(text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.import_statement(uuid, boolean, text, text, text, jsonb)', 'execute')
  and has_function_privilege('authenticated', 'public.import_statement(uuid, boolean, text, text, text, jsonb)', 'execute'),
  'the functions are for signed-in people only'
);

set local role authenticated;
reset request.jwt.claims;
select throws_ok($$select public.get_inbox()$$, '42501', 'Sign in to see your inbox.', 'signed out: no inbox');

-- ---------------------------------------------------------------------------------------------
-- Typing transactions in
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"fb100000-0000-4000-8000-00000000000a","role":"authenticated"}';

select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.swiggy', (public.add_inbox_transaction(pg_temp.id('req'), 'debit', 45000, current_date - 2, '  Swiggy ', '0412 3456 78901', null) ->> 'id'), true);
select is(
  (select (t.source, t.direction, t.amount_paise, t.counterparty, t.reference_key, t.status, t.possible_duplicate_of)::text from pg_temp.tx(pg_temp.id('swiggy')) t),
  '(manual,debit,45000,Swiggy,412345678901,unclassified,)',
  'a typed-in payment is saved cleaned, its reference compared without spaces or leading zeros'
);
select is(
  public.add_inbox_transaction(pg_temp.id('req'), 'debit', 45000, current_date - 2, 'Swiggy', '0412 3456 78901', null) ->> 'id',
  current_setting('pocky.swiggy'),
  'sending it again with the same request id adds nothing'
);
select throws_ok(
  $$select pg_temp.add(45000, 1, 'SWIGGY BANGALORE', '412345678901')$$,
  'PKY37', 'This transaction is already in your inbox: one with the same reference, amount and date.',
  'the same reference and amount a day apart is the same payment: refused'
);
select set_config('pocky.swiggyb', pg_temp.add(45000, 2, 'Swiggy', '412345678999')::text, true);
select is(
  current_setting('pocky.swiggyb')::jsonb ->> 'possible_duplicate_of',
  null,
  'two different references are never duplicates, even with the same payee, amount and date'
);
select set_config('pocky.swiggy2', pg_temp.add(45000, 2, 'SWIGGY') ->> 'id', true);
select ok(
  (pg_temp.tx(pg_temp.id('swiggy2'))).possible_duplicate_of::text in (current_setting('pocky.swiggy'), current_setting('pocky.swiggyb')::jsonb ->> 'id'),
  'no reference, the same payee (any case), amount and date: added, flagged as a possible duplicate'
);
select set_config('pocky.tokai', pg_temp.add(28000, 1, 'Blue Tokai') ->> 'id', true);
select set_config('pocky.toit', pg_temp.add(300000, 3, 'Toit', '612345678901') ->> 'id', true);
select throws_ok($$select pg_temp.add(28000, 1, '   ')$$, '22023', 'Say who it was paid to or received from.', 'it needs a payee');
select throws_ok($$select pg_temp.add(28000, -3, 'Cafe')$$, '22023', 'Pick the date of the transaction (from 2000, and not in the future).', 'not in the future');
select throws_ok($$select pg_temp.add(0, 1, 'Cafe')$$, '22023', 'The amount must be between ₹0.01 and ₹10,00,00,000.', 'a real amount');
select throws_ok($$select pg_temp.add(100, 1, 'Cafe', null, 'sideways')$$, '22023', 'Say whether the money went out or came in.', 'a direction');

-- ---------------------------------------------------------------------------------------------
-- Importing a statement
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.expenses_before', (select count(*)::text from public.personal_expenses), true);
select throws_ok(
  format($$select public.import_statement(gen_random_uuid(), false, 'nov.csv', 'split_columns', null, jsonb_build_array(%L::jsonb))$$,
         pg_temp.row(3, 4, 'debit', 12000, 'Uber', null, null)),
  '22023', 'Confirm that Pocky may save these transactions to your inbox.',
  'an import needs your consent'
);
select throws_ok(
  format($$select public.import_statement(gen_random_uuid(), true, 'nov.csv', 'split_columns', null, jsonb_build_array(%L::jsonb, %L::jsonb))$$,
         pg_temp.row(3, 4, 'debit', 12000, 'Uber', null, null), pg_temp.row(5, 4, 'debit', 20000000000, 'Uber', null, null)),
  '22023', 'Line 5: The amount must be between ₹0.01 and ₹10,00,00,000.',
  'a row that isn''t valid is named by its line, and nothing is saved'
);
select throws_ok(
  format($$select public.import_statement(gen_random_uuid(), true, 'nov.csv', 'Bank Of X!', null, jsonb_build_array(%L::jsonb))$$,
         pg_temp.row(3, 4, 'debit', 12000, 'Uber', null, null)),
  '22023', 'That isn''t a statement format Pocky knows.',
  'the format is one of the parser''s names'
);

select set_config('pocky.ireq', gen_random_uuid()::text, true);
select set_config('pocky.import', public.import_statement(pg_temp.id('ireq'), true, 'nov.csv', 'split_columns', ' HDFC  savings ', jsonb_build_array(
  pg_temp.row(3, 2, 'debit', 45000, 'Swiggy', 'UPI/DR/412345678901/SWIGGY', '000412345678901'),   -- typed in already: left out
  pg_temp.row(4, 5, 'credit', 500000, null, 'IMPS/P2A/234567890123/RAHUL', '234567890123'),          -- money in
  pg_temp.row(5, 4, 'debit', 12000, 'Uber', 'UPI/DR/512345678901/UBER', '512345678901'),
  pg_temp.row(6, 4, 'debit', 12000, 'UBER INDIA', 'UPI/DR/512345678901/UBER', '512345678901'),       -- repeated in the file: left out
  pg_temp.row(7, 2, 'debit', 28000, 'ZOMATO', 'UPI/ZOMATO', null)                                   -- a day from Blue Tokai, typed in: flagged
))::text, true);
select is(
  current_setting('pocky.import')::jsonb - 'import_id',
  '{"added": 3, "skipped": 2, "flagged": 1, "skipped_lines": [3, 6]}'::jsonb,
  'the import adds what''s new, leaves out what was there (listing the lines), and flags what may be'
);
select is(
  public.import_statement(pg_temp.id('ireq'), true, 'nov.csv', 'split_columns', 'HDFC savings', '[]'::jsonb),
  current_setting('pocky.import')::jsonb,
  'sending the import again with its request id returns the same result'
);
select set_config('pocky.imp', current_setting('pocky.import')::jsonb ->> 'import_id', true);
select set_config('pocky.salary', (select id::text from public.inbox_transactions where import_id = pg_temp.id('imp') and line = 4), true);
select set_config('pocky.uber', (select id::text from public.inbox_transactions where import_id = pg_temp.id('imp') and line = 5), true);
select set_config('pocky.zomato', (select id::text from public.inbox_transactions where import_id = pg_temp.id('imp') and line = 7), true);
select is(
  (select (i.file_name, i.format, i.account_label, i.row_count, i.consented_at is not null)::text from public.statement_imports i where i.id = pg_temp.id('imp')),
  '(nov.csv,split_columns,"HDFC savings",5,t)',
  'the import keeps the file''s name (never the file), its format, the account and when you consented'
);
select is(
  (select count(*)::int from public.inbox_transactions where import_id = pg_temp.id('imp')),
  3,
  '… and the three transactions'
);
select is((pg_temp.tx(pg_temp.id('zomato'))).possible_duplicate_of::text, current_setting('pocky.tokai'), 'the flagged one points at the payment it may repeat');
select is((select count(*)::text from public.personal_expenses), current_setting('pocky.expenses_before'), 'importing records no spending');

-- ---------------------------------------------------------------------------------------------
-- Reviewing: ignore, duplicates, keep, bring back
-- ---------------------------------------------------------------------------------------------
select is(public.classify_inbox_transactions(array[pg_temp.id('salary')], 'ignore'), 1, 'money in can be ignored');
select is(
  (select (t.status, t.ignored_reason, t.classified_at is not null)::text from pg_temp.tx(pg_temp.id('salary')) t),
  '(ignored,ignored,t)',
  '… and is left out'
);
select is(public.classify_inbox_transactions(array[pg_temp.id('swiggy2')], 'duplicate'), 1, 'a possible duplicate can be marked a duplicate');
select is((pg_temp.tx(pg_temp.id('swiggy2'))).ignored_reason, 'duplicate', '… which ignores it as one');
select is(public.classify_inbox_transactions(array[pg_temp.id('zomato')], 'keep'), 1, 'or kept: it isn''t a duplicate');
select is(
  (select (t.status, t.possible_duplicate_of)::text from pg_temp.tx(pg_temp.id('zomato')) t),
  '(unclassified,)',
  '… and it stays to classify, no longer flagged'
);
select is(public.classify_inbox_transactions(array[pg_temp.id('salary')], 'restore'), 1, 'an ignored one can be brought back');
select is((pg_temp.tx(pg_temp.id('salary'))).status, 'unclassified', '… to be classified');
select throws_ok(
  format($$select public.classify_inbox_transactions(array[%L::uuid], 'archive')$$, current_setting('pocky.salary')),
  '22023', 'That isn''t something Pocky can do with a transaction.', 'only the four actions'
);

-- ---------------------------------------------------------------------------------------------
-- Personal: saved as a new expense, or linked to one already recorded
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.preq', gen_random_uuid()::text, true);
select set_config('pocky.cab', public.save_personal_expense_from_inbox(pg_temp.id('uber'), pg_temp.id('preq'), 'Cab', null, 'travel', 'Uber', 'upi', 12000, current_date - 4) ->> 'id', true);
select is(
  (select (t.status, t.personal_expense_id::text = current_setting('pocky.cab'), t.possible_duplicate_of)::text from pg_temp.tx(pg_temp.id('uber')) t),
  '(personal,t,)',
  'Personal: the expense is recorded and the transaction marked, in one step'
);
select is(
  (select (e.title, e.category, e.amount_paise, e.status)::text from public.personal_expenses e where e.id = pg_temp.id('cab')),
  '(Cab,travel,12000,recorded)',
  '… a real personal expense'
);
select is(
  public.save_personal_expense_from_inbox(pg_temp.id('uber'), pg_temp.id('preq'), 'Cab', null, 'travel', 'Uber', 'upi', 12000, current_date - 4) ->> 'id',
  current_setting('pocky.cab'),
  'sending it again with its request id records nothing new'
);
select throws_ok(
  format($$select public.save_personal_expense_from_inbox(%L, gen_random_uuid(), 'Cab', null, 'travel', 'Uber', 'upi', 12000, current_date)$$, current_setting('pocky.uber')),
  'PKY38', 'This transaction has already been classified. Look at your inbox again.',
  'a transaction becomes one expense only'
);
select throws_ok(
  format($$select public.save_personal_expense_from_inbox(%L, gen_random_uuid(), 'Salary', null, 'other', null, 'upi', 500000, current_date)$$, current_setting('pocky.salary')),
  '22023', 'Money you received can''t be an expense.',
  'money in can''t be an expense'
);
select throws_ok(
  format($$select public.classify_inbox_transactions(array[%L::uuid, %L::uuid], 'ignore')$$, current_setting('pocky.uber'), current_setting('pocky.salary')),
  'PKY38', 'Some of these transactions were classified meanwhile. Look at your inbox again.',
  'a classified transaction can''t be ignored, and then none of the others are either'
);
select is((pg_temp.tx(pg_temp.id('salary'))).status, 'unclassified', '… (all or none)');
select set_config('pocky.expenses_now', (select count(*)::text from public.personal_expenses), true);
select throws_like(
  format($$select public.save_personal_expense_from_inbox(%L, gen_random_uuid(), 'Lunch', null, 'no-such-category', null, 'upi', 28000, current_date)$$, current_setting('pocky.zomato')),
  '%',
  'an expense that can''t be saved…'
);
select is(
  (select ((pg_temp.tx(pg_temp.id('zomato'))).status, count(*)::text = current_setting('pocky.expenses_now'))::text from public.personal_expenses),
  '(unclassified,t)',
  '… leaves the transaction to classify, and no expense behind'
);

-- Already recorded: a personal lunch of the same amount, two days from the payment.
select set_config('pocky.lunch', public.save_personal_expense(null, gen_random_uuid(), null, 'Lunch', null, 'food', null, 'upi', 28000, current_date) ->> 'id', true);
select ok(
  (public.get_inbox_transaction(pg_temp.id('zomato')) -> 'recorded') @> jsonb_build_array(jsonb_build_object('kind', 'personal', 'id', current_setting('pocky.lunch'))),
  'a payment you''ve already recorded is offered, to link instead of recording it twice'
);
select lives_ok(format($$select public.link_inbox_transaction(%L, 'personal', %L)$$, current_setting('pocky.zomato'), current_setting('pocky.lunch')), 'linking it');
select is((pg_temp.tx(pg_temp.id('zomato'))).personal_expense_id::text, current_setting('pocky.lunch'), '… marks the transaction Personal, as that expense');
select throws_ok(
  format($$select public.link_inbox_transaction(%L, 'personal', %L)$$, current_setting('pocky.tokai'), current_setting('pocky.lunch')),
  'PKY39', 'That expense is already linked to another transaction.',
  'an expense is linked to one transaction only'
);
select ok(
  not ((public.get_inbox_transaction(pg_temp.id('tokai')) -> 'recorded') @> jsonb_build_array(jsonb_build_object('id', current_setting('pocky.lunch')))),
  '… so it''s no longer offered'
);
select lives_ok(format($$select public.unlink_inbox_transaction(%L)$$, current_setting('pocky.zomato')), 'a classified transaction can go back to the inbox');
select is(
  (select ((pg_temp.tx(pg_temp.id('zomato'))).status, (pg_temp.tx(pg_temp.id('zomato'))).personal_expense_id, e.status)::text from public.personal_expenses e where e.id = pg_temp.id('lunch')),
  '(unclassified,,recorded)',
  '… its expense stays as it was'
);

-- ---------------------------------------------------------------------------------------------
-- Group: linked to a group expense you added or paid
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.g', public.create_group('Goa', '🏖️', 'mint', gen_random_uuid())::text, true);
select set_config('pocky.ma', (select member_id::text from public.get_group_members(pg_temp.id('g')) where user_id = 'fb100000-0000-4000-8000-00000000000a'), true);
select set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(pg_temp.id('g'), '+919500000502'))::text, true);
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.dinner', public.save_group_expense('fb100000-0000-4000-8000-00000000000a'::uuid, pg_temp.id('g'), gen_random_uuid(),
  'Dinner', null, 'food', current_date - 3, pg_temp.id('ma'), 'SPLIT', 300000,
  jsonb_build_array(jsonb_build_object('member_id', pg_temp.id('ma'), 'share_paise', 150000), jsonb_build_object('member_id', pg_temp.id('mb'), 'share_paise', 150000)), null)::text, true);
select set_config('pocky.rahuls', public.save_group_expense('fb100000-0000-4000-8000-00000000000b'::uuid, pg_temp.id('g'), gen_random_uuid(),
  'Shack', null, 'food', current_date - 3, pg_temp.id('mb'), 'SPLIT', 300000,
  jsonb_build_array(jsonb_build_object('member_id', pg_temp.id('ma'), 'share_paise', 150000), jsonb_build_object('member_id', pg_temp.id('mb'), 'share_paise', 150000)), null)::text, true);
set local role authenticated;
set local request.jwt.claims = '{"sub":"fb100000-0000-4000-8000-00000000000a","role":"authenticated"}';

select is(
  (select array_agg(r ->> 'title' order by r ->> 'title') from jsonb_array_elements(public.get_inbox_transaction(pg_temp.id('toit')) -> 'recorded') r),
  array['Dinner'],
  'a group expense you paid of the same amount is offered; one Rahul paid isn''t'
);
select throws_ok(
  format($$select public.link_inbox_transaction(%L, 'group', %L)$$, current_setting('pocky.toit'), current_setting('pocky.rahuls')),
  '42501', 'You can only link a group expense you added or paid, in a group you''re in.',
  'Rahul''s expense, which he added and paid, isn''t your payment'
);
select lives_ok(format($$select public.link_inbox_transaction(%L, 'group', %L)$$, current_setting('pocky.toit'), current_setting('pocky.dinner')), 'Group: linked to the dinner');
select is(
  (select (t.status, t.expense_id::text = current_setting('pocky.dinner'))::text from pg_temp.tx(pg_temp.id('toit')) t),
  '(group,t)',
  '… the transaction is marked Group'
);
select is(
  (public.get_inbox_transaction(pg_temp.id('toit')) -> 'group_expense' ->> 'group_name'),
  'Goa',
  '… and shows the expense and its group'
);

-- ---------------------------------------------------------------------------------------------
-- Deleting
-- ---------------------------------------------------------------------------------------------
select throws_ok(
  format($$select public.delete_inbox_transaction(%L)$$, current_setting('pocky.salary')),
  'PKY38', 'Only a transaction you added yourself can be deleted. Ignore this one instead.',
  'an imported transaction is ignored, not deleted'
);
select throws_ok(
  format($$select public.delete_inbox_transaction(%L)$$, current_setting('pocky.toit')),
  'PKY38', 'This transaction has been classified. Move it back to your inbox first.',
  'a classified one is moved back first'
);
select lives_ok(format($$select public.delete_inbox_transaction(%L)$$, current_setting('pocky.tokai')), 'one you typed in can be deleted');
select is(
  public.delete_statement_import(pg_temp.id('imp')),
  '{"removed": 2, "kept": 1}'::jsonb,
  'removing an import deletes what wasn''t classified…'
);
select is(
  (select (t.status, t.import_id)::text from pg_temp.tx(pg_temp.id('uber')) t),
  '(personal,)',
  '… and keeps what was, with its expense'
);

-- ---------------------------------------------------------------------------------------------
-- The inbox's views
-- ---------------------------------------------------------------------------------------------
-- Left: Swiggy and Swiggy (different reference) to classify; the Swiggy duplicate ignored;
-- Uber personal; Toit group.
select is(
  public.get_inbox('open', 0),
  '{"counts": {"open": 2, "duplicates": 0, "done": 2, "ignored": 1}, "transactions": [], "has_more": true}'::jsonb,
  'counts for each view (a limit of 0 gives only those)'
);
select is(
  (select array_agg(t ->> 'status' order by t ->> 'status') from jsonb_array_elements(public.get_inbox('done') -> 'transactions') t),
  array['group', 'personal'],
  'Classified lists what became an expense'
);
select is(
  (select jsonb_agg(t ->> 'ignored_reason') from jsonb_array_elements(public.get_inbox('ignored') -> 'transactions') t),
  '["duplicate"]'::jsonb,
  'Ignored lists what was left out'
);
select is(
  (public.get_inbox('open', 1) ->> 'has_more')::boolean,
  true,
  'a limit says when there''s more'
);
select throws_ok($$select public.get_inbox('everything')$$, '22023', 'That isn''t a part of your inbox.', 'only the four views');

-- ---------------------------------------------------------------------------------------------
-- Yours alone
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"fb100000-0000-4000-8000-00000000000b","role":"authenticated"}';
select is(
  public.get_inbox('open', 0) -> 'counts',
  '{"open": 0, "duplicates": 0, "done": 0, "ignored": 0}'::jsonb,
  'Rahul''s inbox is his own: empty'
);
select is((select count(*)::int from public.inbox_transactions) + (select count(*)::int from public.statement_imports), 0, '… and he can''t read Asha''s rows');
select is(public.get_inbox_transaction(pg_temp.id('swiggy')), null, '… or fetch one of hers');
select throws_ok(
  format($$select public.classify_inbox_transactions(array[%L::uuid], 'ignore')$$, current_setting('pocky.swiggy')),
  '42501', 'You can only sort your own transactions.',
  '… or sort one'
);
set local request.jwt.claims = '{"sub":"fb100000-0000-4000-8000-00000000000c","role":"authenticated"}';
select set_config('pocky.devs', pg_temp.add(300000, 3, 'Toit') ->> 'id', true);
select throws_ok(
  format($$select public.link_inbox_transaction(%L, 'group', %L)$$, current_setting('pocky.devs'), current_setting('pocky.rahuls')),
  '42501', 'You can only link a group expense you added or paid, in a group you''re in.',
  'Dev, who isn''t in the group, can''t link its expenses'
);

select * from finish();
rollback;
