-- Pocky · personal expense management (pgTAP). Run with: npm run test:db
--
-- Phase 9A: personal expenses with a merchant, a payment method and an optional receipt; the
-- built-in categories and each person's own; categories suggested from merchant rules (yours,
-- then the global ones, then words in the merchant's name or the title) and corrections learned as
-- your rules; every change a new version; a receipt used once (a personal expense or a group
-- split, never both); and personal money kept out of every group's books. Saves run as the user
-- (or the service role for group expenses, as the Edge Function does); "Studio" changes as
-- postgres. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(90);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Hari and Rahul, in a group together.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f9a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000401', now(), '{"provider":"phone"}', now(), now()),
  ('f9a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000402', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Hari', onboarding_completed = true where id = 'f9a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Rahul', onboarding_completed = true where id = 'f9a00000-0000-4000-8000-00000000000b';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.add(title, category, merchant, amount)   save_personal_expense, adding: its result
--   pg_temp.id(result)                               the expense's id from a result
--   pg_temp.versions(expense)                        version, change, title, category, amount, status
--   pg_temp.receipt(user, status)                    a receipt (as postgres): its id
--   pg_temp.group_books()                            every group posting and balance, as text
create function pg_temp.add(p_title text, p_category text, p_merchant text, p_amount bigint, p_method text default 'upi') returns jsonb
language sql as $$
  select public.save_personal_expense(null, gen_random_uuid(), null, p_title, null, p_category, p_merchant, p_method, p_amount, current_date)
$$;
create function pg_temp.id(p_result jsonb) returns uuid
language sql as $$ select (p_result ->> 'id')::uuid $$;
create function pg_temp.versions(p_expense uuid) returns table (version integer, change text, title text, category text, amount_paise bigint, status text)
language sql security definer as $$
  select v.version, v.change, v.title, v.category, v.amount_paise, v.status
    from public.personal_expense_versions v where v.expense_id = p_expense order by v.version
$$;
create function pg_temp.receipt(p_user uuid, p_status text default 'confirmed') returns uuid
language sql security definer as $$
  insert into public.receipts (user_id, status, creation_request_id, merchant, receipt_date, currency, total_minor, confirmed_at)
  values (p_user, p_status, gen_random_uuid(), 'Blue Tokai', current_date, 'INR', 42000, case when p_status = 'confirmed' then now() end)
  returning id
$$;
create function pg_temp.group_books() returns text
language sql security definer as $$
  select coalesce((select string_agg(format('%s:%s:%s', p.entry_id, p.kind, p.amount_paise), ',' order by p.id) from public.postings p), '')
         || '|' || coalesce((select string_agg(format('%s=%s', m.id, private.member_balance_paise(m.id)), ',' order by m.id) from public.group_members m), '')
         || '|' || (select count(*) from public.journal_entries)
$$;
-- Phase 8: everyone in an expense accepts its latest version (as the app does), then it is posted.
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
grant execute on all functions in schema pg_temp to service_role, authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------------------------
select ok(
  (select bool_and(has_table_privilege('authenticated', t, 'select'))
     from unnest(array['public.personal_categories', 'public.personal_expense_versions',
                       'public.merchant_category_rules', 'public.personal_merchant_rules']) as t)
  and not (select bool_or(has_table_privilege(r, t, p))
             from unnest(array['anon', 'authenticated']) as r,
                  unnest(array['public.personal_categories', 'public.personal_expense_versions',
                               'public.merchant_category_rules', 'public.personal_merchant_rules']) as t,
                  unnest(array['insert', 'update', 'delete', 'truncate']) as p)
  and not (select bool_or(has_any_column_privilege('anon', t, 'select'))
             from unnest(array['public.personal_categories', 'public.personal_expense_versions',
                               'public.merchant_category_rules', 'public.personal_merchant_rules']) as t)
  and has_column_privilege('authenticated', 'public.personal_expenses', 'merchant', 'select')
  and has_column_privilege('authenticated', 'public.personal_expenses', 'payment_method', 'select'),
  'Signed-in people read categories, versions and rules; nobody writes them directly'
);
select ok(
  (select bool_and(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'))
     from unnest(array['public.save_personal_expense(uuid, uuid, integer, text, text, text, text, text, bigint, date, uuid)',
                       'public.delete_personal_expense(uuid)', 'public.suggest_personal_category(text, text)',
                       'public.save_personal_category(text, text, text)', 'public.delete_personal_category(text)',
                       'public.save_merchant_rule(text, text)', 'public.delete_merchant_rule(uuid)']) as f)
  and not (select bool_or(has_function_privilege('authenticated', f, 'execute'))
             from unnest(array['private.suggest_category(uuid, text, text)', 'private.merchant_key(text)',
                               'private.category_usable(uuid, text)', 'private.assert_personal_expense_versioned(uuid)']) as f)
  and to_regprocedure('public.save_personal_expense(uuid, uuid, text, text, text, bigint, date)') is null,
  'Signed-in people use the API (the Phase 5B save is gone); matching and checks are internal'
);

-- ---------------------------------------------------------------------------------------------
-- Categories
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select results_eq(
  $$select id, name from public.personal_categories where user_id is null order by position$$,
  $$values ('food', 'Food'), ('groceries', 'Groceries'), ('travel', 'Travel'), ('shopping', 'Shopping'), ('entertainment', 'Entertainment'),
           ('education', 'Education'), ('healthcare', 'Healthcare'), ('bills', 'Bills'), ('rent', 'Rent'),
           ('subscriptions', 'Subscriptions'), ('other', 'Other')$$,
  'Eleven categories are built in, in order'
);
select set_config('pocky.pets', public.save_personal_category(null, '  Pet   care ', '🐶'), true);
select is((select name || ' ' || emoji from public.personal_categories where id = current_setting('pocky.pets')), 'Pet care 🐶',
  'Hari adds a category of his own (its name tidied)');
select is(public.save_personal_category(null, 'Pet care', '🐶'), current_setting('pocky.pets'), 'Adding it again returns it');
select throws_ok($$select public.save_personal_category(null, 'pet CARE', '🐱')$$, '22023', 'You already have a category called “Pet care”.',
  'A second category of the same name (whatever its case) is refused');
select throws_ok($$select public.save_personal_category(null, 'FOOD', '🍕')$$, '22023', '“Food” is already a category.',
  '… and so is one named like a built-in one');
select throws_ok($$select public.save_personal_category(null, '   ', '🐶')$$, '22023', null, 'A category needs a name…');
select throws_ok($$select public.save_personal_category(null, 'Plants', '')$$, '22023', null, '… and an emoji');
select throws_ok($$select public.save_personal_category('food', 'Meals', '🍕')$$, '42501', null, 'The built-in categories can''t be changed');

set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select ok(
  not exists (select 1 from public.personal_categories where id = current_setting('pocky.pets'))
  and (select count(*) from public.personal_categories) = 11,
  'Rahul sees the built-in categories, not Hari''s'
);
select throws_ok(format($$select public.save_personal_category(%L, 'Mine', '🙂')$$, current_setting('pocky.pets')), '42501', null,
  '… can''t change Hari''s…');
select throws_ok(format($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Vet', null, %L, null, 'upi', 100, current_date)$$,
                        current_setting('pocky.pets')),
  '22023', 'Pick one of your categories.', '… or file an expense under it');

-- ---------------------------------------------------------------------------------------------
-- Adding an expense: merchant, payment method, version 1
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.biryani', pg_temp.add('Biryani', 'food', '  Swiggy  ', 32000)::text, true);
select is(current_setting('pocky.biryani')::jsonb - 'id', '{"version": 1, "learned": null}'::jsonb,
  'Saving returns the expense, its version, and no rule (Food is what Swiggy suggests)');
select is(
  (select merchant || ' · ' || payment_method || ' · ' || version from public.personal_expenses where id = pg_temp.id(current_setting('pocky.biryani')::jsonb)),
  'Swiggy · upi · 1', 'Its merchant (tidied) and payment method are saved; it is version 1'
);
select results_eq(
  format('select * from pg_temp.versions(%L)', pg_temp.id(current_setting('pocky.biryani')::jsonb)),
  $$values (1, 'created', 'Biryani', 'food', 32000::bigint, 'recorded')$$,
  'Version 1 is the expense as added'
);
select throws_ok($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Cash', null, 'food', null, null, 100, current_date)$$,
  '22023', 'Pick how you paid.', 'A payment method is needed…');
select throws_ok($$select pg_temp.add('Tea', 'food', null, 100, 'cheque')$$, '22023', 'Pick how you paid.', '… one of the payment methods');
select throws_ok(format($$select pg_temp.add('Tea', 'food', %L, 100)$$, repeat('m', 81)), '22023', null, 'A merchant''s name is up to 80 characters');
select throws_ok($$select pg_temp.add('Tea', 'fun', null, 100)$$, '22023', 'Pick one of your categories.', '''fun'' isn''t a personal category any more');
select lives_ok($$select pg_temp.add('Vet visit', current_setting('pocky.pets'), null, 150000, 'credit_card')$$, 'Hari files one under his own category');
select lives_ok($$select pg_temp.add('Bus pass', 'travel', null, 50000, 'cash')$$, 'An expense without a merchant is fine');

-- ---------------------------------------------------------------------------------------------
-- Suggestions: your rules, then the global ones, then words; Other when nothing matches
-- ---------------------------------------------------------------------------------------------
select is(public.suggest_personal_category('Swiggy', null), '{"category": "food", "source": "global", "pattern": "swiggy"}'::jsonb,
  'A global rule suggests Food for Swiggy');
select is(public.suggest_personal_category('SWIGGY INSTAMART — HSR', null) ->> 'category', 'groceries',
  'The longest rule wins: Swiggy Instamart is Groceries');
select is(public.suggest_personal_category('Amazon Prime', null) ->> 'category', 'subscriptions', '… Amazon Prime is Subscriptions…');
select is(public.suggest_personal_category('Amazon.in', null) ->> 'category', 'shopping', '… and Amazon, Shopping');
select is(public.suggest_personal_category('Domino''s Pizza Pvt. Ltd.', null) ->> 'pattern', 'dominos',
  'Names are compared without punctuation, case or company suffixes');
select is(public.suggest_personal_category('Swiggyx', null) ->> 'source', 'none', 'A rule matches whole words only');
select is(public.suggest_personal_category(null, 'Netflix'), '{"category": "subscriptions", "source": "global", "pattern": "netflix"}'::jsonb,
  'With no merchant, the title is matched against the merchant rules');
select is(public.suggest_personal_category('Sri Sai Medical Stores', null), '{"category": "healthcare", "source": "keyword", "pattern": "medical"}'::jsonb,
  'As the fallback, a word in the merchant''s name suggests a category…');
select is(public.suggest_personal_category('Toit', 'Restaurant bill'), '{"category": "food", "source": "keyword", "pattern": "restaurant"}'::jsonb,
  '… or a word in the title (the longest word wins)');
select is(public.suggest_personal_category('Toit', 'Saturday'), '{"category": "other", "source": "none", "pattern": null}'::jsonb,
  'Nothing matches: Other');

-- ---------------------------------------------------------------------------------------------
-- Corrections become your rules
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.coffee', pg_temp.add('Coffee with Asha', 'entertainment', 'Starbucks', 45000)::text, true);
select is(current_setting('pocky.coffee')::jsonb -> 'learned', '{"merchant": "Starbucks", "category": "entertainment"}'::jsonb,
  'Filing Starbucks (Food, by the global rules) under Entertainment is a correction, and the save says what was learned…');
select results_eq(
  $$select merchant, merchant_key, category, origin from public.personal_merchant_rules$$,
  $$values ('Starbucks', 'starbucks', 'entertainment', 'learned')$$,
  '… it is saved as Hari''s rule for Starbucks…'
);
select is(public.suggest_personal_category('Starbucks Reserve', null), '{"category": "entertainment", "source": "yours", "pattern": "Starbucks"}'::jsonb,
  '… which comes before the global rules');
select is(pg_temp.add('Coffee again', 'entertainment', 'starbucks', 30000) -> 'learned', 'null'::jsonb,
  'Taking the suggestion teaches nothing');
select is(pg_temp.add('Saturday night', 'food', 'Toit', 120000) -> 'learned', '{"merchant": "Toit", "category": "food"}'::jsonb,
  'Picking a category where nothing was suggested (Other) is remembered too');
select is(public.suggest_personal_category('TOIT', 'Saturday') ->> 'category', 'food', '… so Toit is Food from now on');
select is(pg_temp.add('Bus pass', 'travel', null, 50000) -> 'learned', 'null'::jsonb, 'Without a merchant, nothing is learned');

set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select ok(
  not exists (select 1 from public.personal_merchant_rules)
  and public.suggest_personal_category('Starbucks', null) ->> 'category' = 'food',
  'Rahul can''t see Hari''s rules, and they don''t apply to him'
);
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';

-- Rules made by hand.
select set_config('pocky.rule', public.save_merchant_rule('Starbucks', 'food')::text, true);
select results_eq($$select category, origin from public.personal_merchant_rules where merchant_key = 'starbucks'$$,
  $$values ('food', 'manual')$$, 'Hari changes his Starbucks rule by hand: the same rule, now his own choice');
select lives_ok(format($$select public.save_merchant_rule('Happy Paws', %L)$$, current_setting('pocky.pets')), 'He adds one for his own category');
select throws_ok($$select public.save_merchant_rule('!!!', 'food')$$, '22023', null, 'A rule needs a merchant''s name');
select throws_ok($$select public.save_merchant_rule('Zara', 'snacks')$$, '22023', 'Pick one of your categories.', '… and one of your categories');
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select throws_ok(format('select public.delete_merchant_rule(%L)', current_setting('pocky.rule')), '42501', null, 'Rahul can''t delete Hari''s rule');
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select lives_ok(format('select public.delete_merchant_rule(%L)', current_setting('pocky.rule')), 'Hari deletes it…');
select is(public.suggest_personal_category('Starbucks', null) ->> 'source', 'global', '… and the global rule applies again');

-- ---------------------------------------------------------------------------------------------
-- Editing: a new version each time
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.b', current_setting('pocky.biryani')::jsonb ->> 'id', true);
select is(
  public.save_personal_expense(current_setting('pocky.b')::uuid, null, 1, 'Biryani', null, 'food', 'Swiggy', 'upi', 32000, current_date) - 'id',
  '{"version": 1, "learned": null}'::jsonb,
  'Saving it unchanged makes no new version'
);
select is(
  public.save_personal_expense(current_setting('pocky.b')::uuid, null, 1, 'Biryani for two', 'Sunday', 'food', 'Swiggy', 'debit_card', 36000, current_date) - 'id',
  '{"version": 2, "learned": null}'::jsonb,
  'Changing it makes version 2'
);
select results_eq(
  format('select * from pg_temp.versions(%L)', current_setting('pocky.b')),
  $$values (1, 'created', 'Biryani', 'food', 32000::bigint, 'recorded'), (2, 'edited', 'Biryani for two', 'food', 36000::bigint, 'recorded')$$,
  'Version 1 is kept as it was; version 2 is the expense as it is now'
);
select results_eq(
  format($$select j.kind, p.amount_paise from public.personal_journal_entries j join public.personal_postings p on p.entry_id = j.id
            where j.personal_expense_id = %L and p.account = 'spending' order by j.id$$, current_setting('pocky.b')),
  $$values ('expense', 32000::bigint), ('reversal', -32000::bigint), ('expense', 36000::bigint)$$,
  'The new amount is posted as a correction: the old entry reversed, the new one posted'
);
select throws_ok(
  format($$select public.save_personal_expense(%L, null, 1, 'Biryani', null, 'food', 'Swiggy', 'upi', 30000, current_date)$$, current_setting('pocky.b')),
  'PKY31', null, 'An edit made from an older version is refused'
);
select is(
  public.save_personal_expense(current_setting('pocky.b')::uuid, null, 2, 'Biryani for two', 'Sunday', 'travel', 'Swiggy', 'debit_card', 36000, current_date) -> 'learned',
  '{"merchant": "Swiggy", "category": "travel"}'::jsonb,
  'Changing its category to one Swiggy doesn''t suggest is a correction, learned'
);
select is(
  public.save_personal_expense(current_setting('pocky.b')::uuid, null, 3, 'Biryani for two', 'Sunday', 'travel', 'Swiggy', 'debit_card', 36000, current_date) ->> 'version',
  '3', '(an edit that changes nothing is still version 3)'
);
select lives_ok($$select public.save_merchant_rule('Swiggy', 'shopping')$$, 'Later Hari''s Swiggy rule says Shopping…');
select is(
  public.save_personal_expense(current_setting('pocky.b')::uuid, null, 3, 'Biryani for two', null, 'travel', 'Swiggy', 'debit_card', 36000, current_date) -> 'learned',
  'null'::jsonb,
  '… and an edit that leaves the merchant and category alone teaches nothing'
);
select is((select category from public.personal_merchant_rules where merchant_key = 'swiggy'), 'shopping', '(the rule is as he left it)');

set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select ok(not exists (select 1 from public.personal_expense_versions), 'Rahul can''t read Hari''s versions');
select throws_ok(
  format($$select public.save_personal_expense(%L, null, 4, 'Mine', null, 'food', null, 'upi', 1, current_date)$$, current_setting('pocky.b')),
  '42501', null, '… or change his expense'
);

-- ---------------------------------------------------------------------------------------------
-- Deleting your own category
-- ---------------------------------------------------------------------------------------------
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.vet', (select id::text from public.personal_expenses where title = 'Vet visit'), true);
select lives_ok(format('select public.delete_personal_category(%L)', current_setting('pocky.pets')), 'Hari deletes his Pet care category');
select ok(
  (select category from public.personal_expenses where id = current_setting('pocky.vet')::uuid) = current_setting('pocky.pets')
  and (select archived_at is not null from public.personal_categories where id = current_setting('pocky.pets'))
  and not exists (select 1 from public.personal_merchant_rules where category = current_setting('pocky.pets')),
  'Its expense keeps it; it is marked deleted, and his rule for it is gone'
);
select throws_ok(format($$select pg_temp.add('Vet again', %L, null, 100)$$, current_setting('pocky.pets')),
  '22023', 'Pick one of your categories.', 'It can''t be picked again');
select lives_ok(
  format($$select public.save_personal_expense(%L, null, 1, 'Vet visit', 'Vaccines', %L, null, 'credit_card', 150000, current_date)$$,
         current_setting('pocky.vet'), current_setting('pocky.pets')),
  '… but the expense that has it can still be edited, keeping it'
);
select is(public.save_personal_category(null, 'Pet care', '🐾'), current_setting('pocky.pets'), 'Adding it again brings the same category back');

-- ---------------------------------------------------------------------------------------------
-- Receipts: attached to one personal expense, or split in a group, never both
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.r1', pg_temp.receipt('f9a00000-0000-4000-8000-00000000000a')::text, true);
select set_config('pocky.r2', pg_temp.receipt('f9a00000-0000-4000-8000-00000000000a')::text, true);
select set_config('pocky.rr', pg_temp.receipt('f9a00000-0000-4000-8000-00000000000a', 'review')::text, true);
select set_config('pocky.rahul_r', pg_temp.receipt('f9a00000-0000-4000-8000-00000000000b')::text, true);
select set_config('pocky.latte',
  public.save_personal_expense(null, gen_random_uuid(), null, 'Latte', null, 'food', 'Blue Tokai', 'upi', 42000, current_date, current_setting('pocky.r1')::uuid) ->> 'id', true);
select is((select personal_expense_id::text from public.receipts where id = current_setting('pocky.r1')::uuid), current_setting('pocky.latte'),
  'A confirmed receipt is attached to the expense');
select throws_ok(
  format($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Latte', null, 'food', null, 'upi', 42000, current_date, %L)$$, current_setting('pocky.r1')),
  'PKY28', 'This receipt is already attached to another expense.', 'A receipt is attached to one expense only');
select throws_ok(
  format($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Latte', null, 'food', null, 'upi', 42000, current_date, %L)$$, current_setting('pocky.rr')),
  'PKY28', 'Check and confirm the receipt before attaching it.', 'A receipt still in review can''t be attached');
select throws_ok(
  format($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Latte', null, 'food', null, 'upi', 42000, current_date, %L)$$, current_setting('pocky.rahul_r')),
  '42501', null, 'Nor someone else''s');
select lives_ok(
  format($$select public.save_personal_expense(%L, null, 1, 'Latte', null, 'food', 'Blue Tokai', 'upi', 42000, current_date, %L)$$,
         current_setting('pocky.latte'), current_setting('pocky.r2')),
  'Hari swaps the receipt for the other one'
);
select ok(
  (select personal_expense_id is null from public.receipts where id = current_setting('pocky.r1')::uuid)
  and (select personal_expense_id::text from public.receipts where id = current_setting('pocky.r2')::uuid) = current_setting('pocky.latte')
  and (select version from public.personal_expenses where id = current_setting('pocky.latte')::uuid) = 1,
  'The first is free again, the second attached (the expense itself didn''t change: still version 1)'
);
select lives_ok(format('select public.delete_personal_expense(%L)', current_setting('pocky.latte')), 'Hari deletes the expense…');
select ok(
  (select personal_expense_id is null from public.receipts where id = current_setting('pocky.r2')::uuid)
  and (select change || '/' || status from public.personal_expense_versions where expense_id = current_setting('pocky.latte')::uuid and version = 2) = 'deleted/deleted',
  '… its receipt is freed, and its last version marks it deleted'
);

-- A receipt split into a group expense can't be attached, and the other way round, whoever writes.
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.g', public.create_group('Flat', '🏠', 'mint', gen_random_uuid())::text, true);
select set_config('pocky.ma', (select member_id::text from public.get_group_members(current_setting('pocky.g')::uuid) where user_id = 'f9a00000-0000-4000-8000-00000000000a'), true);
select set_config('pocky.mb', (select member_id from public.add_group_member_by_phone(current_setting('pocky.g')::uuid, '+919500000402'))::text, true);
set local role service_role;
reset request.jwt.claims;
select set_config('pocky.rent', public.save_group_expense('f9a00000-0000-4000-8000-00000000000a'::uuid, current_setting('pocky.g')::uuid, gen_random_uuid(),
  'Rent', null, 'stay', current_date, current_setting('pocky.ma')::uuid, 'SPLIT', 2000000,
  jsonb_build_array(jsonb_build_object('member_id', current_setting('pocky.ma'), 'share_paise', 1000000),
                    jsonb_build_object('member_id', current_setting('pocky.mb'), 'share_paise', 1000000)), null)::text, true);
set local role postgres;
select pg_temp.approve(current_setting('pocky.rent')::uuid);
select ok(pg_temp.group_books() like '%=1000000%=-1000000%' or pg_temp.group_books() like '%=-1000000%=1000000%',
  '(the rent is approved and posted: Hari is owed ₹10,000 by Rahul)');
update public.receipts set expense_id = current_setting('pocky.rent')::uuid where id = current_setting('pocky.r1')::uuid;
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select throws_ok(
  format($$select public.save_personal_expense(null, gen_random_uuid(), null, 'Rent', null, 'rent', null, 'net_banking', 1000000, current_date, %L)$$, current_setting('pocky.r1')),
  'PKY28', 'This receipt has been split into a group expense, so it can''t be a personal expense too.',
  'A receipt split in a group can''t be a personal expense too (it would count twice)');
select set_config('pocky.tea', public.save_personal_expense(null, gen_random_uuid(), null, 'Tea', null, 'food', null, 'cash', 4000, current_date,
  current_setting('pocky.r2')::uuid) ->> 'id', true);
set local role postgres;
reset request.jwt.claims;
select throws_ok(
  format('update public.receipts set expense_id = %L where id = %L', current_setting('pocky.rent'), current_setting('pocky.r2')),
  'PKY28', 'This receipt is attached to a personal expense, so it can''t be split in a group too.',
  '… and one attached to a personal expense can''t be split, even from Studio');
select lives_ok(format('delete from public.receipts where id = %L', current_setting('pocky.r2')), 'Deleting a receipt…');
select is((select status from public.personal_expenses where id = current_setting('pocky.tea')::uuid), 'recorded', '… keeps its expense');

-- ---------------------------------------------------------------------------------------------
-- Studio: the expense is always its latest version; versions are kept for good
-- ---------------------------------------------------------------------------------------------
set constraints all immediate;
select throws_ok(format($$update public.personal_expenses set title = 'Sneaky' where id = %L$$, current_setting('pocky.b')),
  'PKY33', null, 'A personal expense changes only through a new version, even from Studio');
select throws_ok(format($$update public.personal_expenses set category = 'nope' where id = %L$$, current_setting('pocky.b')),
  '22023', null, '… and only to a category its owner can use');
select throws_ok(format($$update public.personal_expense_versions set title = 'Sneaky' where expense_id = %L$$, current_setting('pocky.b')),
  'PKY16', null, 'A version can''t be changed…');
select throws_ok(format($$delete from public.personal_expense_versions where expense_id = %L$$, current_setting('pocky.b')),
  'PKY16', null, '… or deleted');
select throws_ok(
  format($$insert into public.personal_expense_versions (expense_id, user_id, version, change, title, category, amount_paise, expense_date, status)
           values (%L, 'f9a00000-0000-4000-8000-00000000000a', 9, 'edited', 'Skipped', 'food', 1, current_date, 'recorded')$$, current_setting('pocky.b')),
  'PKY33', null, '… nor a version added out of turn');
select throws_ok(
  $$update public.personal_categories set user_id = 'f9a00000-0000-4000-8000-00000000000b' where user_id = 'f9a00000-0000-4000-8000-00000000000a'$$,
  '22023', null, 'A category can''t change hands');
set constraints all deferred;

-- ---------------------------------------------------------------------------------------------
-- Personal money never reaches a group's books
-- ---------------------------------------------------------------------------------------------
select set_config('pocky.before', pg_temp.group_books(), true);
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.p', pg_temp.add('Groceries', 'groceries', 'BigBasket', 250000)::text, true);
select public.save_personal_expense(pg_temp.id(current_setting('pocky.p')::jsonb), null, 1, 'Groceries', null, 'groceries', 'BigBasket', 'upi', 260000, current_date - 1);
select public.delete_personal_expense(pg_temp.id(current_setting('pocky.p')::jsonb));
set local role postgres;
reset request.jwt.claims;
select is(pg_temp.group_books(), current_setting('pocky.before'),
  'Adding, editing and deleting personal expenses changes no group posting and no one''s balance');
select ok(
  not exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name in ('personal_expenses', 'personal_journal_entries', 'personal_postings', 'personal_expense_versions')
                 and column_name in ('group_id', 'member_id', 'account_id', 'expense_id') and not (table_name = 'personal_expense_versions' and column_name = 'expense_id')),
  'The personal books name no group, member or group account'
);

-- ---------------------------------------------------------------------------------------------
-- Your ledger
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000a","role":"authenticated"}';
select set_config('pocky.mine', public.get_personal_ledger()::text, true);
select is(
  (select jsonb_build_object('merchant', e -> 'merchant', 'payment_method', e -> 'payment_method', 'version', e -> 'version', 'category', e -> 'category')
     from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_expenses') e where e ->> 'id' = current_setting('pocky.b')),
  '{"merchant": "Swiggy", "payment_method": "debit_card", "version": 4, "category": "travel"}'::jsonb,
  'Each of your expenses comes with its merchant, payment method, version and category…'
);
select is(
  (select e ->> 'receipt_id' from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_expenses') e where e ->> 'id' = current_setting('pocky.tea')),
  null, '… and its receipt (none, once deleted)'
);
select ok(
  (select count(*) from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_categories') c where (c ->> 'built_in')::boolean) = 11
  and (select c from jsonb_array_elements(current_setting('pocky.mine')::jsonb -> 'personal_categories') c where c ->> 'id' = current_setting('pocky.pets'))
      = jsonb_build_object('id', current_setting('pocky.pets'), 'name', 'Pet care', 'emoji', '🐾', 'built_in', false, 'archived', false),
  'Your ledger has the built-in categories and yours'
);
set local request.jwt.claims = '{"sub":"f9a00000-0000-4000-8000-00000000000b","role":"authenticated"}';
select ok(
  (select jsonb_array_length(l -> 'personal_categories') = 11 and jsonb_array_length(l -> 'personal_expenses') = 0 from (select public.get_personal_ledger() as l) x),
  'Rahul''s has the built-in categories and none of Hari''s'
);
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select throws_ok($$select public.suggest_personal_category('Swiggy', null)$$, '42501', null, 'Signed-out visitors get no suggestions');

select * from finish();
rollback;
