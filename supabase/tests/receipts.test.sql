-- Pocky · receipt scanning (pgTAP). Run with: npm run test:db
--
-- Phase 7A: receipts are read on their owner's device, so the database only stores them: created
-- by their owner with the bill as read (or blank) and how it was read, a photo only if they keep
-- one (uploaded only to that receipt's path, private to them, never overwritten), the bill saved
-- exactly as given and confirmed only when complete, and receipts private to their owner. Nothing
-- here reads receipts or calls any service. Owners run as authenticated. Everything is rolled back.
begin;
create extension if not exists pgtap with schema extensions;

select plan(80);

-- ---------------------------------------------------------------------------------------------
-- Fixtures: Asha and Ben.
-- ---------------------------------------------------------------------------------------------
insert into auth.users (id, aud, role, phone, phone_confirmed_at, raw_app_meta_data, created_at, updated_at)
values
  ('f7a00000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated', '919500000801', now(), '{"provider":"phone"}', now(), now()),
  ('f7a00000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated', '919500000802', now(), '{"provider":"phone"}', now(), now());
update public.profiles set full_name = 'Asha', onboarding_completed = true where id = 'f7a00000-0000-4000-8000-00000000000a';
update public.profiles set full_name = 'Ben', onboarding_completed = true where id = 'f7a00000-0000-4000-8000-00000000000b';

-- Test helpers (temporary, rolled back with everything else).
--   pg_temp.as(user)               the next statements run as this user
--   pg_temp.bill(items, charges, header)   a bill: header values over a complete default
--   pg_temp.read(patch)            how a receipt was read on the device: values over a default
--   pg_temp.receipt(id)            the receipt row, read as postgres
--   pg_temp.photo_stored(id)       whether the receipt's photo is in storage, seen as postgres
create function pg_temp.as(p_user uuid) returns void
language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true)
$$;
create function pg_temp.bill(p_items jsonb default null, p_charges jsonb default null, p_header jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object(
    'merchant', 'Paradise Biryani', 'date', '2026-12-06', 'receipt_number', 'PB/1188', 'payment_method', 'UPI', 'currency', 'INR',
    'items', coalesce(p_items, '[{"name":"Chicken Biryani","quantity":2,"unit_price_minor":26000,"line_total_minor":54000,"uncertain":false},
                                 {"name":"Double Ka Meetha","quantity":1,"unit_price_minor":12000,"line_total_minor":12000,"uncertain":true}]'),
    'charges', coalesce(p_charges, '[{"kind":"tax","label":"CGST 2.5%","amount_minor":1650,"included":false,"uncertain":false},
                                     {"kind":"discount","label":"Weekend offer","amount_minor":5000,"included":false,"uncertain":false}]'),
    'subtotal_minor', 66000, 'round_off_minor', 0, 'total_minor', 62650, 'uncertain_fields', '["date", "payment_method"]'::jsonb
  ) || p_header
$$;
create function pg_temp.read(p_patch jsonb default '{}') returns jsonb
language sql as $$
  select jsonb_build_object(
    'engine', 'tesseract.js 7.0.0 · eng 4.0.0_best_int', 'parser_version', 1, 'confidence', 92, 'rotation', 0, 'seconds', 1.2,
    'text', E'PARADISE BIRYANI\nChicken Biryani 2 260.00 540.00\nGRAND TOTAL 626.50'
  ) || p_patch
$$;
create function pg_temp.receipt(p_id uuid) returns public.receipts
language sql security definer as $$ select * from public.receipts where id = p_id $$;
create function pg_temp.photo_stored(p_id uuid) returns boolean
language sql security definer as $$
  select exists (
    select 1 from storage.objects o
     where o.bucket_id = 'receipts' and o.name = format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', p_id)
  )
$$;
grant execute on all functions in schema pg_temp to authenticated, anon;

-- ---------------------------------------------------------------------------------------------
-- Privileges, and nothing left of reading on the server
-- ---------------------------------------------------------------------------------------------
select ok(
  has_function_privilege('authenticated', 'public.create_receipt(uuid, jsonb, jsonb, text, integer)', 'execute')
  and has_function_privilege('authenticated', 'public.save_receipt(uuid, jsonb, boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.remove_receipt_photo(uuid)', 'execute')
  and has_function_privilege('authenticated', 'public.delete_receipt(uuid)', 'execute'),
  'Owners can create, save, remove the photo of and delete receipts'
);
select ok(
  not has_function_privilege('anon', 'public.create_receipt(uuid, jsonb, jsonb, text, integer)', 'execute')
  and not has_function_privilege('anon', 'public.save_receipt(uuid, jsonb, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.remove_receipt_photo(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.delete_receipt(uuid)', 'execute'),
  'Nobody signed out can'
);
select ok(
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'private')
       and p.proname in ('start_receipt', 'begin_receipt_reading', 'finish_receipt_reading', 'fail_receipt_reading')
  )
  and to_regclass('private.receipt_readings') is null,
  'Nothing reads receipts on the server: no reading functions, no reading quotas'
);
select ok(
  not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'receipts'
       and column_name in ('read_attempts', 'reading_started_at', 'read_at', 'reader_model', 'read_error_code', 'read_error')
  ),
  'and no reading state on receipts'
);
select ok(
  not has_table_privilege('authenticated', 'public.receipts', 'insert')
  and not has_table_privilege('authenticated', 'public.receipts', 'update')
  and not has_table_privilege('authenticated', 'public.receipts', 'delete')
  and not has_table_privilege('authenticated', 'public.receipt_items', 'insert')
  and not has_table_privilege('authenticated', 'public.receipt_charges', 'update')
  and not has_table_privilege('anon', 'public.receipts', 'select'),
  'Receipts are written only through the functions'
);
select results_eq(
  $$ select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'receipts' $$,
  $$ values (false, 5242880::bigint, array['image/jpeg', 'image/png', 'image/webp']) $$,
  'The receipts bucket is private: JPEG, PNG or WebP, up to 5 MB'
);
select ok(
  not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd = 'UPDATE' and policyname ilike '%receipt%'),
  'Receipt photos are never overwritten (no update policy)'
);

-- ---------------------------------------------------------------------------------------------
-- Creating a receipt
-- ---------------------------------------------------------------------------------------------
set local role authenticated;
select pg_temp.as('f7a00000-0000-4000-8000-00000000000a');

-- r1: read on the device, its photo kept.
select set_config('pocky.req', gen_random_uuid()::text, true);
select set_config('pocky.r1', (public.create_receipt(current_setting('pocky.req')::uuid, pg_temp.bill(), pg_temp.read(), 'image/jpeg', 800000) ->> 'id'), true);
select is(
  public.create_receipt(current_setting('pocky.req')::uuid, pg_temp.bill(null, null, '{"total_minor": 1}'), pg_temp.read(), 'image/jpeg', 800000),
  jsonb_build_object('id', current_setting('pocky.r1'), 'image_path', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r1'))),
  'A receipt whose photo is kept gets a path for it, <owner>/<receipt>.jpg; the same request gives the same receipt'
);
select is(
  ((pg_temp.receipt(current_setting('pocky.r1')::uuid)).status, (pg_temp.receipt(current_setting('pocky.r1')::uuid)).image_type,
   (pg_temp.receipt(current_setting('pocky.r1')::uuid)).image_bytes, (pg_temp.receipt(current_setting('pocky.r1')::uuid)).total_minor),
  ('review'::text, 'image/jpeg'::text, 800000, 62650::bigint),
  'It is ready to check, with the bill as read (the repeated request changed nothing)'
);
select is(
  ((pg_temp.receipt(current_setting('pocky.r1')::uuid)).receipt_number, (pg_temp.receipt(current_setting('pocky.r1')::uuid)).payment_method,
   (pg_temp.receipt(current_setting('pocky.r1')::uuid)).uncertain_fields),
  ('PB/1188'::text, 'UPI'::text, array['date', 'payment_method']),
  'with its receipt number, how it was paid, and what the reader was unsure of'
);
select results_eq(
  $$ select position, name, quantity, unit_price_minor, line_total_minor, uncertain from public.receipt_items
      where receipt_id = current_setting('pocky.r1')::uuid order by position $$,
  $$ values (1, 'Chicken Biryani'::text, 2.000::numeric, 26000::bigint, 54000::bigint, false), (2, 'Double Ka Meetha', 1.000, 12000, 12000, true) $$,
  'its items in order'
);
select results_eq(
  $$ select position, kind, label, amount_minor, included from public.receipt_charges where receipt_id = current_setting('pocky.r1')::uuid order by position $$,
  $$ values (1, 'tax'::text, 'CGST 2.5%'::text, 1650::bigint, false), (2, 'discount', 'Weekend offer', 5000, false) $$,
  'and its charges'
);
select is((pg_temp.receipt(current_setting('pocky.r1')::uuid)).extraction, pg_temp.read(), 'How it was read is kept as sent');

-- r2: read, its photo not kept; anything else sent with the reading is not kept.
select set_config('pocky.r2',
  (public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read('{"rotation": 270, "confidence": null, "secret": "x"}'), null, null) ->> 'id'), true);
select is(
  ((pg_temp.receipt(current_setting('pocky.r2')::uuid)).image_path, (pg_temp.receipt(current_setting('pocky.r2')::uuid)).image_type,
   (pg_temp.receipt(current_setting('pocky.r2')::uuid)).image_bytes),
  (null::text, null::text, null::integer),
  'A receipt whose photo isn''t kept has no photo at all'
);
select is(
  (pg_temp.receipt(current_setting('pocky.r2')::uuid)).extraction,
  pg_temp.read('{"rotation": 270, "confidence": null}'),
  'and only what is known of its reading is kept'
);

-- r3: typed in.
select set_config('pocky.r3',
  (public.create_receipt(gen_random_uuid(), '{"merchant": null, "date": null, "currency": "INR", "items": [], "charges": [], "uncertain_fields": []}', null, null, null) ->> 'id'), true);
select is(
  ((pg_temp.receipt(current_setting('pocky.r3')::uuid)).extraction, (pg_temp.receipt(current_setting('pocky.r3')::uuid)).currency,
   (select count(*)::int from public.receipt_items where receipt_id = current_setting('pocky.r3')::uuid)),
  (null::jsonb, 'INR'::text, 0),
  'A receipt can be typed in: blank, without a reading'
);

select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read(), 'image/gif', 1000) $$,
  '22023', 'Use a JPEG, PNG or WebP photo.', 'Other kinds of photo are refused'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read(), 'image/png', 6000000) $$,
  '22023', 'The photo must be smaller than 5 MB.', 'So are photos over 5 MB'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read(), 'image/png', null) $$,
  '22023', 'Send both the photo''s type and its size, or neither.', 'A photo comes with its type and size'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read('{"engine": null}'), null, null) $$,
  '22023', 'Name what read the receipt.', 'A reading names what read it'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read(jsonb_build_object('text', repeat('x', 20001))), null, null) $$,
  '22023', 'Keep the text that was read to 20,000 characters.', 'The text read is kept to 20,000 characters'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read('{"rotation": 45}'), null, null) $$,
  '22023', 'The rotation must be 0, 90, 180 or 270.', 'A photo is turned a quarter at a time'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read('{"confidence": 120}'), null, null) $$,
  '22023', 'The confidence must be from 0 to 100.', 'Confidence is from 0 to 100'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(null, null, '{"currency": "Rs"}'), pg_temp.read(), null, null) $$,
  '22023', 'The currency must be a three-letter code such as INR.', 'A bill that isn''t valid is refused'
);
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(null, null, jsonb_build_object('receipt_number', repeat('9', 41))), pg_temp.read(), null, null) $$,
  '22023', 'Keep the receipt number to 40 characters.', 'Receipt numbers are kept to 40 characters'
);
select is((select count(*)::int from public.receipts), 3, 'and nothing is left of a refused receipt');

-- ---------------------------------------------------------------------------------------------
-- Photos: only at the path of one's own receipt, and only for its owner
-- ---------------------------------------------------------------------------------------------
select lives_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r1')), 'f7a00000-0000-4000-8000-00000000000a') $$,
  'Asha uploads the photo she keeps with her receipt'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r1')), 'f7a00000-0000-4000-8000-00000000000a') $$,
  '23505', null, 'It can''t be uploaded over'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r2')), 'f7a00000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'A receipt that keeps no photo takes none'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', gen_random_uuid()), 'f7a00000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'and nothing goes where no receipt is'
);
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', 'f7a00000-0000-4000-8000-00000000000a/notes.txt', 'f7a00000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'not even in her own folder'
);
select is(
  (select count(*)::int from storage.objects where bucket_id = 'receipts' and name like 'f7a00000-0000-4000-8000-00000000000a/%'),
  1, 'Asha sees her photo'
);
select is((select count(*)::int from public.receipts), 3, 'and her receipts');

select pg_temp.as('f7a00000-0000-4000-8000-00000000000b');
select is(
  (select count(*)::int from storage.objects where bucket_id = 'receipts' and name like 'f7a00000-0000-4000-8000-00000000000a/%'),
  0, 'Ben can''t see Asha''s photos'
);
select is((select count(*)::int from public.receipts), 0, 'or her receipts');
select is((select count(*)::int from public.receipt_items), 0, 'or their items');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000b/%s.jpg', current_setting('pocky.r1')), 'f7a00000-0000-4000-8000-00000000000b') $$,
  '42501', null, 'and can''t upload a photo for her receipt'
);
-- The Storage API deletes through the table, as its user; so does this.
select set_config('storage.allow_delete_query', 'true', true);
delete from storage.objects where bucket_id = 'receipts' and name like 'f7a00000-0000-4000-8000-00000000000a/%';
select ok(pg_temp.photo_stored(current_setting('pocky.r1')::uuid), 'or delete her photo');
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(), false) $$,
  '42501', 'You can only change your own receipts.', 'or change her receipt'
);
select throws_ok(
  $$ select public.remove_receipt_photo(current_setting('pocky.r1')::uuid) $$,
  '42501', 'You can only change your own receipts.', 'or remove its photo'
);
select throws_ok(
  $$ select public.delete_receipt(current_setting('pocky.r1')::uuid) $$,
  '42501', 'You can only delete your own receipts.', 'or delete it'
);

-- ---------------------------------------------------------------------------------------------
-- Removing a photo: from storage first, so none is ever left behind unseen
-- ---------------------------------------------------------------------------------------------
select pg_temp.as('f7a00000-0000-4000-8000-00000000000a');
select throws_ok(
  $$ select public.remove_receipt_photo(current_setting('pocky.r1')::uuid) $$,
  'PKY28', 'The photo is still stored. Delete it first.', 'A photo is forgotten only once it is deleted from storage'
);
select throws_ok(
  $$ select public.delete_receipt(current_setting('pocky.r1')::uuid) $$,
  'PKY28', 'The receipt''s photo is still stored. Delete it first.', 'and so is a receipt with a photo'
);
delete from storage.objects where bucket_id = 'receipts' and name = format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r1'));
select ok(not pg_temp.photo_stored(current_setting('pocky.r1')::uuid), 'Asha deletes her photo from storage');
select lives_ok($$ select public.remove_receipt_photo(current_setting('pocky.r1')::uuid) $$, 'and the receipt forgets it');
select is(
  ((pg_temp.receipt(current_setting('pocky.r1')::uuid)).image_path, (pg_temp.receipt(current_setting('pocky.r1')::uuid)).image_type,
   (select count(*)::int from public.receipt_items where receipt_id = current_setting('pocky.r1')::uuid)),
  (null::text, null::text, 2),
  'keeping its bill'
);
select lives_ok($$ select public.remove_receipt_photo(current_setting('pocky.r1')::uuid) $$, 'Removing it again does nothing');
select throws_ok(
  $$ insert into storage.objects (bucket_id, name, owner_id)
     values ('receipts', format('f7a00000-0000-4000-8000-00000000000a/%s.jpg', current_setting('pocky.r1')), 'f7a00000-0000-4000-8000-00000000000a') $$,
  '42501', null, 'and no photo can be uploaded for it any more'
);

-- ---------------------------------------------------------------------------------------------
-- Checking, correcting and confirming
-- ---------------------------------------------------------------------------------------------
select is(
  public.save_receipt(current_setting('pocky.r3')::uuid, pg_temp.bill(), false),
  'review', 'A typed-in receipt is saved as a draft'
);
select is(
  ((pg_temp.receipt(current_setting('pocky.r3')::uuid)).total_minor, (pg_temp.receipt(current_setting('pocky.r3')::uuid)).uncertain_fields),
  (62650::bigint, array['date', 'payment_method']),
  'as given'
);
select is(
  public.save_receipt(current_setting('pocky.r1')::uuid,
    pg_temp.bill('[{"name":"  Chicken   Biryani ","quantity":0.535,"unit_price_minor":-100,"line_total_minor":null,"uncertain":false}]', '[]',
                 '{"merchant": null, "date": null, "receipt_number": null, "payment_method": "  Card  ", "currency": null,
                   "subtotal_minor": null, "round_off_minor": -40, "total_minor": null, "uncertain_fields": []}'),
    false),
  'review', 'A half-done draft can be saved'
);
select results_eq(
  $$ select name, quantity, unit_price_minor, line_total_minor from public.receipt_items where receipt_id = current_setting('pocky.r1')::uuid $$,
  $$ values ('Chicken Biryani'::text, 0.535::numeric, -100::bigint, null::bigint) $$,
  'with its values as typed (only spaces tidied)'
);
select is(
  ((pg_temp.receipt(current_setting('pocky.r1')::uuid)).merchant, (pg_temp.receipt(current_setting('pocky.r1')::uuid)).payment_method,
   (pg_temp.receipt(current_setting('pocky.r1')::uuid)).round_off_minor,
   (select count(*)::int from public.receipt_charges where receipt_id = current_setting('pocky.r1')::uuid)),
  (null::text, 'Card'::text, -40::bigint, 0),
  'and the rest replaced'
);
select is((pg_temp.receipt(current_setting('pocky.r1')::uuid)).extraction, pg_temp.read(), 'How it was read stays as it was');

select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"total_minor": 626.5}'), false) $$,
  '22023', 'The total isn''t a valid amount.', 'Amounts are whole numbers of paise'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, '[{"kind":"discount","label":"Offer","amount_minor":-5000}]'), false) $$,
  '22023', 'Charge 1: enter the amount without a minus sign (a discount is taken off by itself).', 'A discount is a positive amount'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill('[{"name":"Rice","quantity":0.0005,"line_total_minor":100}]'), false) $$,
  '22023', 'Item 1: the quantity must be more than 0, with up to 3 decimal places.', 'Quantities have up to 3 decimal places'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, '[{"kind":"tip","label":"Tip","amount_minor":100}]'), false) $$,
  '22023', 'Charge 1: pick what kind of charge it is.', 'Charges are of a known kind'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, '[{"kind":"packing_fee","label":"Box","amount_minor":100,"included":true}]'), false) $$,
  '22023', 'Charge 1: only a tax can be included in the prices.', 'Only a tax can be already in the prices'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"date": "2026-02-30"}'), false) $$,
  '22023', 'That date doesn''t exist.', 'Dates are real dates'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, jsonb_build_object('payment_method', repeat('x', 41))), false) $$,
  '22023', 'Keep how it was paid to 40 characters.', 'How it was paid is kept to 40 characters'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"receipt_number": 4521}'), false) $$,
  '22023', 'The receipt number must be text.', 'A receipt number is text'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"uncertain_fields": ["tip"]}'), false) $$,
  '22023', 'Unknown field marked as uncertain.', 'Only known fields can be marked uncertain'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid,
       pg_temp.bill((select jsonb_agg(jsonb_build_object('name', 'Item', 'line_total_minor', 100)) from generate_series(1, 301))), false) $$,
  '22023', 'A receipt has a list of up to 300 items.', 'A receipt has up to 300 items'
);

-- Confirming needs a complete bill (it needn't add up: that's for its owner to judge).
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill('[]'), true) $$,
  'PKY29', 'Add at least one item before confirming.', 'Confirming needs an item'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill('[{"name":"","line_total_minor":100}]'), true) $$,
  'PKY29', 'Give every item a name before confirming.', 'with a name'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill('[{"name":"Tea","quantity":2,"unit_price_minor":2000}]'), true) $$,
  'PKY29', 'Give every item an amount before confirming.', 'and an amount'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, '[{"kind":"tax","label":"GST"}]'), true) $$,
  'PKY29', 'Give every tax, charge and discount an amount before confirming.', 'every charge with an amount'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"currency": null}'), true) $$,
  'PKY29', 'Pick the receipt''s currency before confirming.', 'a currency'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, jsonb_build_object('date', (current_date + 7)::text)), true) $$,
  'PKY29', 'Enter the receipt''s date (not in the future) before confirming.', 'a date, not in the future'
);
select throws_ok(
  $$ select public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"total_minor": null}'), true) $$,
  'PKY29', 'Enter the receipt''s total before confirming.', 'and a total'
);
select is(
  (select count(*)::int from public.receipt_items where receipt_id = current_setting('pocky.r1')::uuid),
  1, 'A refused save changes nothing'
);
select is(
  public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(null, null, '{"total_minor": 99900}'), true),
  'confirmed', 'A complete bill is confirmed, even if it doesn''t add up'
);
select isnt((pg_temp.receipt(current_setting('pocky.r1')::uuid)).confirmed_at, null, 'with when');
select is(
  public.save_receipt(current_setting('pocky.r1')::uuid, pg_temp.bill(), false),
  'review', 'Changing a confirmed bill puts it back to check'
);
select is((pg_temp.receipt(current_setting('pocky.r1')::uuid)).confirmed_at, null, 'unconfirmed');

-- ---------------------------------------------------------------------------------------------
-- Deleting, and the daily limit
-- ---------------------------------------------------------------------------------------------
select lives_ok($$ select public.delete_receipt(current_setting('pocky.r2')::uuid) $$, 'Asha deletes a receipt without a photo');
select is(
  (select count(*)::int from public.receipt_items where receipt_id = current_setting('pocky.r2')::uuid)
  + (select count(*)::int from public.receipt_charges where receipt_id = current_setting('pocky.r2')::uuid),
  0, 'with its items and charges'
);
select lives_ok($$ select public.delete_receipt(current_setting('pocky.r2')::uuid) $$, 'Deleting it again does nothing');

reset role;
insert into public.receipts (user_id, creation_request_id)
select 'f7a00000-0000-4000-8000-00000000000a', gen_random_uuid()
  from generate_series(1, 60 - (select count(*)::int from public.receipts where user_id = 'f7a00000-0000-4000-8000-00000000000a'));
set local role authenticated;
select pg_temp.as('f7a00000-0000-4000-8000-00000000000a');
select throws_ok(
  $$ select public.create_receipt(gen_random_uuid(), pg_temp.bill(), pg_temp.read(), null, null) $$,
  'PKY27', 'You''ve added 60 receipts today. Try again tomorrow.', 'Up to 60 new receipts a day, against abuse'
);

select * from finish();
rollback;
