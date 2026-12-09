-- Pocky · Phase 7A · Receipt scanning
--
-- Someone photographs a restaurant bill, a shopping receipt or an invoice; Pocky reads it on their
-- own device (Tesseract OCR in the browser, then rules that find the bill in the text) and shows
-- the bill to check, correct and confirm. No AI service or API reads it, and nothing is uploaded to
-- be read. Nothing here touches the books: a confirmed receipt is a structured bill, ready for
-- splitting by item (a later phase).
--
-- What this migration adds:
--
--   Receipts (public.receipts) with their items (public.receipt_items) and charges
--   (public.receipt_charges: taxes, service charges, delivery and packing fees, other fees, and
--   discounts). Readable by their owner only; written only by the functions below.
--
--   A receipt is created already read (or blank, to type in), in review; its owner checks and
--   corrects it and confirms it:
--     review     the bill is there to check and correct
--     confirmed  its owner checked and confirmed it (it can still be changed: saving it again puts
--                it back in review)
--
--   How it was read is kept with it (receipts.extraction, written once, when it is created): what
--   read it, how sure it was, which way up, and the text it read. The bill in the items and charges
--   is what its owner sees and corrects. The database never changes a value to make the numbers
--   add up; the app shows where they don't.
--
--   The photo is kept only if its owner chooses to. A private Storage bucket, receipts: each photo
--   is stored at <owner's user id>/<receipt id>.<ext>, and only its owner can read or delete it. A
--   photo can only be uploaded to the path of one of its owner's receipts, and never overwritten.
--   JPEG, PNG or WebP, up to 5 MB. A receipt without a photo has none of image_path, image_type
--   and image_bytes.
--
--   Money is an integer number of hundredths of the receipt's currency (paise for rupees), like
--   everywhere else in Pocky. Quantities have up to three decimal places (0.535 kg).
--
-- Functions (all for the receipt's owner):
--   create_receipt        a new receipt: the bill as read (or blank), how it was read, and the
--                         photo to be uploaded, if it is to be kept
--   save_receipt          the bill as corrected, as a draft or confirmed
--   remove_receipt_photo  forgets the photo (removed through Storage first)
--   delete_receipt        the receipt (its photo is removed through Storage first)
--
-- Limit: 60 new receipts a day for each person, against abuse (reading costs nothing).
--
-- Error codes: 22023 a value that isn't valid · 42501 not yours · PKY27 the daily limit reached ·
-- PKY28 not possible in the receipt's state · PKY29 the bill isn't complete enough to confirm.

-- ---------------------------------------------------------------------------------------------
-- The photos
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.receipts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'review',
  creation_request_id uuid not null,
  -- The photo, if its owner keeps it
  image_path text,
  image_type text,
  image_bytes integer,
  -- How it was read, on the device: { engine, parser_version, confidence, rotation, seconds, text }
  extraction jsonb,
  -- The bill, as checked and corrected by its owner
  merchant text,
  receipt_date date,
  receipt_number text,
  payment_method text,
  currency text,
  subtotal_minor bigint,
  round_off_minor bigint,
  total_minor bigint,
  uncertain_fields text[] not null default '{}',
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint receipts_status_valid check (status in ('review', 'confirmed')),
  constraint receipts_request_unique unique (user_id, creation_request_id),
  constraint receipts_image_path_unique unique (image_path),
  constraint receipts_photo_whole check ((image_path is null) = (image_type is null) and (image_path is null) = (image_bytes is null)),
  constraint receipts_image_type_valid check (image_type is null or image_type in ('image/jpeg', 'image/png', 'image/webp')),
  constraint receipts_image_bytes_valid check (image_bytes is null or image_bytes between 1 and 5242880),
  constraint receipts_extraction_valid check (
    extraction is null or (jsonb_typeof(extraction) = 'object' and octet_length(extraction::text) <= 100000)
  ),
  constraint receipts_confirmed check ((status = 'confirmed') = (confirmed_at is not null)),
  constraint receipts_merchant_valid check (merchant is null or (char_length(merchant) between 1 and 120 and merchant !~ '[[:cntrl:]]')),
  constraint receipts_date_valid check (receipt_date is null or receipt_date between date '1900-01-01' and date '2100-12-31'),
  constraint receipts_number_valid check (
    receipt_number is null or (char_length(receipt_number) between 1 and 40 and receipt_number !~ '[[:cntrl:]]')
  ),
  constraint receipts_payment_method_valid check (
    payment_method is null or (char_length(payment_method) between 1 and 40 and payment_method !~ '[[:cntrl:]]')
  ),
  constraint receipts_currency_valid check (currency is null or currency ~ '^[A-Z]{3}$'),
  constraint receipts_amounts_valid check (
    coalesce(abs(subtotal_minor), 0) <= 10000000000
    and coalesce(abs(round_off_minor), 0) <= 10000000000
    and coalesce(abs(total_minor), 0) <= 10000000000
  ),
  constraint receipts_uncertain_fields_valid check (
    uncertain_fields <@ array['merchant', 'date', 'receipt_number', 'payment_method', 'currency', 'subtotal', 'round_off', 'total']::text[]
  )
);

comment on table public.receipts is
  'A bill read from a photo on its owner''s device (or typed in), as they checked it. Readable by its owner only; written through create_receipt() and save_receipt().';

create index receipts_by_user on public.receipts (user_id, created_at desc);

create table public.receipt_items (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.receipts (id) on delete cascade,
  position integer not null,
  name text not null default '',
  quantity numeric(12, 3),
  unit_price_minor bigint,
  line_total_minor bigint,
  uncertain boolean not null default false,

  constraint receipt_items_position_unique unique (receipt_id, position),
  constraint receipt_items_position_valid check (position between 1 and 300),
  constraint receipt_items_name_valid check (char_length(name) <= 120 and name !~ '[[:cntrl:]]'),
  constraint receipt_items_quantity_valid check (quantity is null or quantity between 0.001 and 100000),
  constraint receipt_items_amounts_valid check (
    coalesce(abs(unit_price_minor), 0) <= 10000000000 and coalesce(abs(line_total_minor), 0) <= 10000000000
  )
);

comment on table public.receipt_items is 'The lines of a receipt, in the order printed. Written by create_receipt() and save_receipt().';

create table public.receipt_charges (
  id uuid primary key default gen_random_uuid(),
  receipt_id uuid not null references public.receipts (id) on delete cascade,
  position integer not null,
  -- tax (GST, VAT, cess…) · service_charge · delivery_fee · packing_fee · other_fee: added to the
  -- bill · discount: taken off it. A tax that is "included" is already in the prices (shown for
  -- information, as many shops print it), so it isn't added again.
  kind text not null,
  label text not null default '',
  amount_minor bigint,
  included boolean not null default false,
  uncertain boolean not null default false,

  constraint receipt_charges_position_unique unique (receipt_id, position),
  constraint receipt_charges_position_valid check (position between 1 and 40),
  constraint receipt_charges_kind_valid check (kind in ('tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount')),
  constraint receipt_charges_label_valid check (char_length(label) <= 60 and label !~ '[[:cntrl:]]'),
  constraint receipt_charges_amount_valid check (amount_minor is null or amount_minor between 0 and 10000000000),
  constraint receipt_charges_included_valid check (not included or kind = 'tax')
);

comment on table public.receipt_charges is
  'Taxes, charges, fees and discounts on a receipt, in the order printed. Written by create_receipt() and save_receipt().';

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security
-- ---------------------------------------------------------------------------------------------
revoke all on table public.receipts, public.receipt_items, public.receipt_charges from anon, authenticated;

grant select on table public.receipts, public.receipt_items, public.receipt_charges to authenticated;

alter table public.receipts enable row level security;
alter table public.receipt_items enable row level security;
alter table public.receipt_charges enable row level security;

create policy "People can read their own receipts"
  on public.receipts for select to authenticated
  using (user_id = (select auth.uid()));
create policy "People can read their own receipts' items"
  on public.receipt_items for select to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_id and r.user_id = (select auth.uid())));
create policy "People can read their own receipts' charges"
  on public.receipt_charges for select to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_id and r.user_id = (select auth.uid())));

-- No INSERT, UPDATE or DELETE policies: everything is written by the functions below.

-- The photos: in the owner's own folder, only at the path of one of their receipts, and never
-- overwritten (no UPDATE policy).
create policy "People can upload the photo of their own receipt"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'receipts'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from public.receipts r
       where r.image_path = objects.name and r.user_id = (select auth.uid())
    )
  );
create policy "People can see their own receipt photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "People can delete their own receipt photos"
  on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

create or replace function private.receipts_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger receipts_before_update
  before update on public.receipts
  for each row execute function private.receipts_before_update();

revoke all on function private.receipts_before_update() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- An amount from JSON: null when missing or null; otherwise a whole number of hundredths within
-- ±₹10,00,00,000 (or 22023, naming what it is).
create or replace function private.receipt_amount(p_value jsonb, p_what text)
returns bigint
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_amount numeric;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return null;
  end if;
  v_amount := private.jsonb_whole_number(p_value);
  if v_amount is null or abs(v_amount) > 10000000000 then
    raise exception '% isn''t a valid amount.', p_what using errcode = '22023';
  end if;
  return v_amount::bigint;
end;
$$;

-- A yes/no from JSON (missing or null: no).
create or replace function private.receipt_flag(p_value jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return false;
  end if;
  if jsonb_typeof(p_value) <> 'boolean' then
    raise exception 'A flag must be true or false.' using errcode = '22023';
  end if;
  return p_value::text::boolean;
end;
$$;

-- Replaces a receipt's bill (header, items and charges) with the one given, checking every value.
-- Values are taken as they are: none is changed to make the numbers add up.
-- p_bill: { merchant, date (YYYY-MM-DD), receipt_number, payment_method, currency, subtotal_minor,
-- round_off_minor, total_minor, uncertain_fields: [...], items: [{ name, quantity, unit_price_minor,
-- line_total_minor, uncertain }], charges: [{ kind, label, amount_minor, included, uncertain }] }.
create or replace function private.write_receipt_bill(p_receipt_id uuid, p_bill jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_items jsonb := p_bill -> 'items';
  v_charges jsonb := p_bill -> 'charges';
  v_fields jsonb := coalesce(p_bill -> 'uncertain_fields', '[]'::jsonb);
  v_merchant text;
  v_number text;
  v_payment text;
  v_date_text text;
  v_date date;
  v_currency text;
  v_item jsonb;
  v_charge jsonb;
  v_position integer;
  v_name text;
  v_label text;
  v_quantity numeric;
  v_kind text;
  v_included boolean;
begin
  if p_bill is null or jsonb_typeof(p_bill) <> 'object' then
    raise exception 'Send the bill as a JSON object.' using errcode = '22023';
  end if;
  if v_items is null or jsonb_typeof(v_items) <> 'array' or jsonb_array_length(v_items) > 300 then
    raise exception 'A receipt has a list of up to 300 items.' using errcode = '22023';
  end if;
  if v_charges is null or jsonb_typeof(v_charges) <> 'array' or jsonb_array_length(v_charges) > 40 then
    raise exception 'A receipt has a list of up to 40 taxes, charges and discounts.' using errcode = '22023';
  end if;
  if jsonb_typeof(v_fields) <> 'array'
     or exists (
       select 1 from jsonb_array_elements(v_fields) f
        where jsonb_typeof(f) <> 'string'
           or f #>> '{}' not in ('merchant', 'date', 'receipt_number', 'payment_method', 'currency', 'subtotal', 'round_off', 'total')
     ) then
    raise exception 'Unknown field marked as uncertain.' using errcode = '22023';
  end if;

  if (p_bill ? 'merchant') and jsonb_typeof(p_bill -> 'merchant') not in ('string', 'null') then
    raise exception 'The merchant must be text.' using errcode = '22023';
  end if;
  v_merchant := private.clean_single_line(p_bill ->> 'merchant');
  if v_merchant is not null and (char_length(v_merchant) > 120 or v_merchant ~ '[[:cntrl:]]') then
    raise exception 'Keep the merchant''s name to 120 characters.' using errcode = '22023';
  end if;

  if (p_bill ? 'receipt_number') and jsonb_typeof(p_bill -> 'receipt_number') not in ('string', 'null') then
    raise exception 'The receipt number must be text.' using errcode = '22023';
  end if;
  v_number := private.clean_single_line(p_bill ->> 'receipt_number');
  if v_number is not null and (char_length(v_number) > 40 or v_number ~ '[[:cntrl:]]') then
    raise exception 'Keep the receipt number to 40 characters.' using errcode = '22023';
  end if;

  if (p_bill ? 'payment_method') and jsonb_typeof(p_bill -> 'payment_method') not in ('string', 'null') then
    raise exception 'How it was paid must be text.' using errcode = '22023';
  end if;
  v_payment := private.clean_single_line(p_bill ->> 'payment_method');
  if v_payment is not null and (char_length(v_payment) > 40 or v_payment ~ '[[:cntrl:]]') then
    raise exception 'Keep how it was paid to 40 characters.' using errcode = '22023';
  end if;

  v_date_text := p_bill ->> 'date';
  if v_date_text is not null then
    if v_date_text !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'The date must look like 2026-12-08.' using errcode = '22023';
    end if;
    begin
      v_date := v_date_text::date;
    exception when others then
      raise exception 'That date doesn''t exist.' using errcode = '22023';
    end;
    if v_date not between date '1900-01-01' and date '2100-12-31' then
      raise exception 'That date is out of range.' using errcode = '22023';
    end if;
  end if;

  v_currency := p_bill ->> 'currency';
  if v_currency is not null and v_currency !~ '^[A-Z]{3}$' then
    raise exception 'The currency must be a three-letter code such as INR.' using errcode = '22023';
  end if;

  update public.receipts
     set merchant = v_merchant,
         receipt_date = v_date,
         receipt_number = v_number,
         payment_method = v_payment,
         currency = v_currency,
         subtotal_minor = private.receipt_amount(p_bill -> 'subtotal_minor', 'The subtotal'),
         round_off_minor = private.receipt_amount(p_bill -> 'round_off_minor', 'The round-off'),
         total_minor = private.receipt_amount(p_bill -> 'total_minor', 'The total'),
         uncertain_fields = array(select distinct f from jsonb_array_elements_text(v_fields) f order by f)
   where id = p_receipt_id;

  delete from public.receipt_items i where i.receipt_id = p_receipt_id;
  delete from public.receipt_charges c where c.receipt_id = p_receipt_id;

  v_position := 0;
  for v_item in select value from jsonb_array_elements(v_items) loop
    v_position := v_position + 1;
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Item % isn''t valid.', v_position using errcode = '22023';
    end if;
    if (v_item ? 'name') and jsonb_typeof(v_item -> 'name') not in ('string', 'null') then
      raise exception 'Item %: the name must be text.', v_position using errcode = '22023';
    end if;
    v_name := coalesce(private.clean_single_line(v_item ->> 'name'), '');
    if char_length(v_name) > 120 or v_name ~ '[[:cntrl:]]' then
      raise exception 'Item %: keep the name to 120 characters.', v_position using errcode = '22023';
    end if;
    v_quantity := null;
    if (v_item -> 'quantity') is not null and jsonb_typeof(v_item -> 'quantity') <> 'null' then
      if jsonb_typeof(v_item -> 'quantity') <> 'number' then
        raise exception 'Item %: the quantity must be a number.', v_position using errcode = '22023';
      end if;
      v_quantity := (v_item ->> 'quantity')::numeric;
      if v_quantity <> round(v_quantity, 3) or v_quantity not between 0.001 and 100000 then
        raise exception 'Item %: the quantity must be more than 0, with up to 3 decimal places.', v_position using errcode = '22023';
      end if;
    end if;
    insert into public.receipt_items (receipt_id, position, name, quantity, unit_price_minor, line_total_minor, uncertain)
    values (
      p_receipt_id, v_position, v_name, v_quantity,
      private.receipt_amount(v_item -> 'unit_price_minor', format('Item %s: the price', v_position)),
      private.receipt_amount(v_item -> 'line_total_minor', format('Item %s: the amount', v_position)),
      private.receipt_flag(v_item -> 'uncertain')
    );
  end loop;

  v_position := 0;
  for v_charge in select value from jsonb_array_elements(v_charges) loop
    v_position := v_position + 1;
    if jsonb_typeof(v_charge) <> 'object' then
      raise exception 'Charge % isn''t valid.', v_position using errcode = '22023';
    end if;
    v_kind := v_charge ->> 'kind';
    if v_kind is null or v_kind not in ('tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount') then
      raise exception 'Charge %: pick what kind of charge it is.', v_position using errcode = '22023';
    end if;
    if (v_charge ? 'label') and jsonb_typeof(v_charge -> 'label') not in ('string', 'null') then
      raise exception 'Charge %: the label must be text.', v_position using errcode = '22023';
    end if;
    v_label := coalesce(private.clean_single_line(v_charge ->> 'label'), '');
    if char_length(v_label) > 60 or v_label ~ '[[:cntrl:]]' then
      raise exception 'Charge %: keep the label to 60 characters.', v_position using errcode = '22023';
    end if;
    v_included := private.receipt_flag(v_charge -> 'included');
    if v_included and v_kind <> 'tax' then
      raise exception 'Charge %: only a tax can be included in the prices.', v_position using errcode = '22023';
    end if;
    if private.receipt_amount(v_charge -> 'amount_minor', format('Charge %s', v_position)) < 0 then
      raise exception 'Charge %: enter the amount without a minus sign (a discount is taken off by itself).', v_position using errcode = '22023';
    end if;
    insert into public.receipt_charges (receipt_id, position, kind, label, amount_minor, included, uncertain)
    values (
      p_receipt_id, v_position, v_kind, v_label,
      private.receipt_amount(v_charge -> 'amount_minor', format('Charge %s', v_position)),
      v_included,
      private.receipt_flag(v_charge -> 'uncertain')
    );
  end loop;
end;
$$;

-- What a bill still needs before it can be confirmed (PKY29), or nothing.
create or replace function private.check_receipt_confirmable(p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt public.receipts;
begin
  select * into v_receipt from public.receipts r where r.id = p_receipt_id;
  if not exists (select 1 from public.receipt_items i where i.receipt_id = p_receipt_id) then
    raise exception 'Add at least one item before confirming.' using errcode = 'PKY29';
  end if;
  if exists (select 1 from public.receipt_items i where i.receipt_id = p_receipt_id and i.name = '') then
    raise exception 'Give every item a name before confirming.' using errcode = 'PKY29';
  end if;
  if exists (select 1 from public.receipt_items i where i.receipt_id = p_receipt_id and i.line_total_minor is null) then
    raise exception 'Give every item an amount before confirming.' using errcode = 'PKY29';
  end if;
  if exists (select 1 from public.receipt_charges c where c.receipt_id = p_receipt_id and c.amount_minor is null) then
    raise exception 'Give every tax, charge and discount an amount before confirming.' using errcode = 'PKY29';
  end if;
  if v_receipt.currency is null then
    raise exception 'Pick the receipt''s currency before confirming.' using errcode = 'PKY29';
  end if;
  if v_receipt.receipt_date is null or v_receipt.receipt_date not between date '2000-01-01' and current_date + 1 then
    raise exception 'Enter the receipt''s date (not in the future) before confirming.' using errcode = 'PKY29';
  end if;
  if v_receipt.total_minor is null or v_receipt.total_minor <= 0 then
    raise exception 'Enter the receipt''s total before confirming.' using errcode = 'PKY29';
  end if;
end;
$$;

-- How a receipt was read, as sent by the app, checked and kept in this shape alone:
-- { engine, parser_version, confidence, rotation, seconds, text }. Null: typed in.
create or replace function private.receipt_extraction(p_extraction jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_engine text;
  v_text text;
  v_confidence jsonb;
begin
  if p_extraction is null or jsonb_typeof(p_extraction) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_extraction) <> 'object' then
    raise exception 'Send how the receipt was read as a JSON object.' using errcode = '22023';
  end if;
  v_engine := p_extraction ->> 'engine';
  if jsonb_typeof(p_extraction -> 'engine') is distinct from 'string' or char_length(v_engine) not between 1 and 100 then
    raise exception 'Name what read the receipt.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_extraction -> 'text') is distinct from 'string' then
    raise exception 'Send the text that was read.' using errcode = '22023';
  end if;
  v_text := p_extraction ->> 'text';
  if char_length(v_text) > 20000 then
    raise exception 'Keep the text that was read to 20,000 characters.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_extraction -> 'parser_version') is distinct from 'number'
     or (p_extraction ->> 'parser_version')::numeric not between 1 and 1000 then
    raise exception 'Send the version of the rules that found the bill.' using errcode = '22023';
  end if;
  v_confidence := coalesce(p_extraction -> 'confidence', 'null'::jsonb);
  if jsonb_typeof(v_confidence) not in ('number', 'null')
     or (jsonb_typeof(v_confidence) = 'number' and (v_confidence #>> '{}')::numeric not between 0 and 100) then
    raise exception 'The confidence must be from 0 to 100.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_extraction -> 'rotation') is distinct from 'number'
     or (p_extraction ->> 'rotation') not in ('0', '90', '180', '270') then
    raise exception 'The rotation must be 0, 90, 180 or 270.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_extraction -> 'seconds') is distinct from 'number'
     or (p_extraction ->> 'seconds')::numeric not between 0 and 3600 then
    raise exception 'Send how long reading took, in seconds.' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'engine', v_engine,
    'parser_version', p_extraction -> 'parser_version',
    'confidence', v_confidence,
    'rotation', p_extraction -> 'rotation',
    'seconds', p_extraction -> 'seconds',
    'text', v_text
  );
end;
$$;

revoke all on function private.receipt_amount(jsonb, text) from public, anon, authenticated;
revoke all on function private.receipt_flag(jsonb) from public, anon, authenticated;
revoke all on function private.write_receipt_bill(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.check_receipt_confirmable(uuid) from public, anon, authenticated;
revoke all on function private.receipt_extraction(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Creating a receipt
-- ---------------------------------------------------------------------------------------------

-- A new receipt, in review: the bill as read on the device (or a blank one, to type in), how it
-- was read (null when typed in), and, if its owner keeps the photo, the photo's type and size.
-- Returns { id, image_path }: the photo goes to image_path in the receipts bucket (null: no photo).
-- Sending the same request again returns the same receipt and changes nothing.
create or replace function public.create_receipt(
  p_request_id uuid,
  p_bill jsonb,
  p_extraction jsonb,
  p_photo_type text,
  p_photo_bytes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_receipt public.receipts;
  v_id uuid := gen_random_uuid();
  v_extraction jsonb;
  v_path text;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to scan a receipt.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_receipt from public.receipts r where r.user_id = v_user and r.creation_request_id = p_request_id;
  if found then
    return jsonb_build_object('id', v_receipt.id, 'image_path', v_receipt.image_path);
  end if;
  if (p_photo_type is null) <> (p_photo_bytes is null) then
    raise exception 'Send both the photo''s type and its size, or neither.' using errcode = '22023';
  end if;
  if p_photo_type is not null then
    if p_photo_type not in ('image/jpeg', 'image/png', 'image/webp') then
      raise exception 'Use a JPEG, PNG or WebP photo.' using errcode = '22023';
    end if;
    if p_photo_bytes not between 1 and 5242880 then
      raise exception 'The photo must be smaller than 5 MB.' using errcode = '22023';
    end if;
    v_path := format('%s/%s.%s', v_user, v_id, case p_photo_type when 'image/jpeg' then 'jpg' when 'image/png' then 'png' else 'webp' end);
  end if;
  v_extraction := private.receipt_extraction(p_extraction);
  if (select count(*) from public.receipts r where r.user_id = v_user and r.created_at > now() - interval '1 day') >= 60 then
    raise exception 'You''ve added 60 receipts today. Try again tomorrow.' using errcode = 'PKY27';
  end if;

  insert into public.receipts (id, user_id, creation_request_id, image_path, image_type, image_bytes, extraction)
  values (v_id, v_user, p_request_id, v_path, p_photo_type, p_photo_bytes, v_extraction)
  on conflict (user_id, creation_request_id) do nothing
  returning * into v_receipt;
  if v_receipt.id is null then -- the same request, sent twice at the same moment
    select * into v_receipt from public.receipts r where r.user_id = v_user and r.creation_request_id = p_request_id;
    return jsonb_build_object('id', v_receipt.id, 'image_path', v_receipt.image_path);
  end if;
  perform private.write_receipt_bill(v_id, p_bill);
  return jsonb_build_object('id', v_receipt.id, 'image_path', v_receipt.image_path);
end;
$$;

revoke all on function public.create_receipt(uuid, jsonb, jsonb, text, integer) from public, anon;
grant execute on function public.create_receipt(uuid, jsonb, jsonb, text, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Checking, correcting and confirming
-- ---------------------------------------------------------------------------------------------

-- Saves the bill as its owner corrected it. p_confirm: confirm it too (everything it needs must be
-- there: PKY29 otherwise); without, it is a draft, in review. Returns the receipt's status.
create or replace function public.save_receipt(p_receipt_id uuid, p_bill jsonb, p_confirm boolean)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_receipt public.receipts;
  v_status text := case when coalesce(p_confirm, false) then 'confirmed' else 'review' end;
begin
  select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
  if not found or v_user is null or v_receipt.user_id <> v_user then
    raise exception 'You can only change your own receipts.' using errcode = '42501';
  end if;

  perform private.write_receipt_bill(p_receipt_id, p_bill);
  if v_status = 'confirmed' then
    perform private.check_receipt_confirmable(p_receipt_id);
  end if;
  update public.receipts
     set status = v_status,
         confirmed_at = case when v_status = 'confirmed' then now() end
   where id = p_receipt_id;
  return v_status;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Removing a photo, deleting a receipt
-- ---------------------------------------------------------------------------------------------

-- Forgets a receipt's photo once it has been removed from Storage (the app removes it first; PKY28
-- while it is still stored, so it is never left behind unseen). The bill stays. Doing it again, or
-- for a receipt without a photo, does nothing.
create or replace function public.remove_receipt_photo(p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_receipt public.receipts;
begin
  select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
  if not found or v_user is null or v_receipt.user_id <> v_user then
    raise exception 'You can only change your own receipts.' using errcode = '42501';
  end if;
  if v_receipt.image_path is null then
    return;
  end if;
  if exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = v_receipt.image_path) then
    raise exception 'The photo is still stored. Delete it first.' using errcode = 'PKY28';
  end if;
  update public.receipts set image_path = null, image_type = null, image_bytes = null where id = p_receipt_id;
end;
$$;

-- Deletes one of your receipts, with its items and charges, once its photo (if any) has been
-- removed from Storage (the app removes it first; PKY28 while it is still stored). Deleting it
-- again does nothing.
create or replace function public.delete_receipt(p_receipt_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_receipt public.receipts;
begin
  if v_user is null then
    raise exception 'Sign in to delete a receipt.' using errcode = '42501';
  end if;
  select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
  if not found then
    return;
  end if;
  if v_receipt.user_id <> v_user then
    raise exception 'You can only delete your own receipts.' using errcode = '42501';
  end if;
  if v_receipt.image_path is not null
     and exists (select 1 from storage.objects o where o.bucket_id = 'receipts' and o.name = v_receipt.image_path) then
    raise exception 'The receipt''s photo is still stored. Delete it first.' using errcode = 'PKY28';
  end if;
  delete from public.receipts r where r.id = p_receipt_id;
end;
$$;

revoke all on function public.save_receipt(uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_receipt(uuid, jsonb, boolean) to authenticated;
revoke all on function public.remove_receipt_photo(uuid) from public, anon;
grant execute on function public.remove_receipt_photo(uuid) to authenticated;
revoke all on function public.delete_receipt(uuid) from public, anon;
grant execute on function public.delete_receipt(uuid) to authenticated;
