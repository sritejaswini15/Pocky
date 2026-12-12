-- Pocky · Phase 11 · Transaction inbox and imports
--
-- Bank transactions waiting to be sorted. Pocky doesn't connect to a bank or a payment app: a
-- transaction gets here only because you typed it in, or chose to import it from a statement you
-- downloaded yourself. Nothing here is money spent until you classify it:
--
--   Personal. It becomes one of your personal expenses (save_personal_expense_from_inbox records
--     the expense and marks the transaction in one step), or is linked to one you'd already
--     recorded (link_inbox_transaction).
--   Group. It's linked to a group expense you added (after the create-group-expense Edge Function
--     saved it) or had already recorded and paid.
--   Ignore. It's left out of everything (a transfer to yourself, say, or a duplicate).
--
-- Budgets, insights, the ledgers and safe to spend count expenses, never inbox transactions, so a
-- transaction counts exactly once: as the expense it was classified into, or not at all.
--
-- Sources. 'manual' (typed in) and 'csv' (a bank statement, read on your device: only the rows you
-- chose are sent, never the file). PDF statements, Android payment notifications and Account
-- Aggregator consents are later phases; this table's source check grows with them.
--
-- Duplicates. When a transaction arrives it's compared with the ones you already have (any status),
-- of the same direction and amount:
--   · Same transaction: both carry the same bank reference (UTR, cheque or reference number,
--     compared without spaces, punctuation or leading zeros; at least six characters with a digit)
--     and their dates are within three days. It isn't added again: an import counts it as already
--     there (and lists its lines), and adding it by hand is refused (PKY37).
--   · Possible duplicate: not two different references, and either the same date and the same
--     merchant or recipient (private.merchant_key), or dates a day apart from different sources
--     (typed in and imported, say). It's added, marked with the one it may repeat, for you to
--     review: it's a duplicate (ignored) or it isn't (kept). Uncertain matches are never dropped.
-- Two transactions with different references are never duplicates.
--
-- Tables: statement_imports (each import: file name, the parser format that read it, an optional
-- account label, its counts, and when you consented) and inbox_transactions. Readable by their
-- owner only; written only through the functions below.
--
-- Functions (signed in): add_inbox_transaction, import_statement, classify_inbox_transactions,
-- link_inbox_transaction, unlink_inbox_transaction, save_personal_expense_from_inbox,
-- delete_inbox_transaction, delete_statement_import, get_inbox, get_inbox_transaction,
-- get_statement_imports.
--
-- Error codes used: 42501 not signed in, or not yours · 22023 a value isn't valid (the message says
-- which) · PKY37 already in your inbox · PKY38 the transaction's status doesn't allow that (it was
-- classified meanwhile, say) · PKY39 that expense is already linked to another transaction.

-- ---------------------------------------------------------------------------------------------
-- Matching keys
-- ---------------------------------------------------------------------------------------------

-- A bank reference to compare: letters and digits only, upper case, without leading zeros. Null
-- when it can't tell transactions apart (shorter than six characters, no digit, or one repeated
-- character, like 000000).
create or replace function private.inbox_reference_key(p_reference text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when k ~ '[0-9]' and char_length(k) >= 6 and k !~ '^(.)\1*$' then k end
    from (select ltrim(upper(regexp_replace(coalesce(p_reference, ''), '[^[:alnum:]]', '', 'g')), '0') as k) x;
$$;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.statement_imports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  source text not null default 'csv',
  file_name text not null,
  -- The parser format that read the file (src/lib/statements), e.g. 'split_columns'.
  format text not null,
  -- Which account it's from, in your words (optional): "HDFC savings".
  account_label text,
  -- Rows sent; added; left out as already there; added as possible duplicates.
  row_count integer not null,
  added_count integer not null,
  skipped_count integer not null,
  flagged_count integer not null,
  -- The statement's line numbers of the rows left out, to show which.
  skipped_lines integer[] not null default '{}',
  -- When you confirmed that these transactions may be saved.
  consented_at timestamptz not null,
  creation_request_id uuid not null,
  created_at timestamptz not null default now(),

  constraint statement_imports_source_valid check (source in ('csv')),
  constraint statement_imports_file_name_valid check (
    file_name = btrim(regexp_replace(file_name, '\s+', ' ', 'g')) and char_length(file_name) between 1 and 120 and file_name !~ '[[:cntrl:]]'),
  constraint statement_imports_format_valid check (format ~ '^[a-z][a-z0-9_]{1,39}$'),
  constraint statement_imports_account_valid check (account_label is null or (
    account_label = btrim(regexp_replace(account_label, '\s+', ' ', 'g')) and char_length(account_label) between 1 and 40 and account_label !~ '[[:cntrl:]]')),
  constraint statement_imports_counts_valid check (
    row_count between 1 and 2000 and added_count >= 0 and skipped_count >= 0 and flagged_count between 0 and added_count
    and added_count + skipped_count = row_count),
  constraint statement_imports_request_unique unique (user_id, creation_request_id),
  constraint statement_imports_id_user_key unique (id, user_id)
);

comment on table public.statement_imports is
  'Each bank statement a person chose to import into their transaction inbox: the file''s name (never the file), the format that read it, counts, and when they consented.';

create table public.inbox_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  source text not null,
  import_id uuid,
  -- Its line in the statement.
  line integer,
  occurred_on date not null,
  -- 'debit': money out of your account · 'credit': money in.
  direction text not null,
  amount_paise bigint not null,
  -- The merchant or person it was with, as read from the statement or typed in.
  counterparty text,
  -- The statement's own description (narration), as it was.
  description text,
  -- The bank's reference: a UPI reference (UTR), cheque or transaction number.
  reference text,
  reference_key text generated always as (private.inbox_reference_key(reference)) stored,
  counterparty_key text generated always as (private.merchant_key(coalesce(counterparty, description))) stored,
  -- unclassified · personal · group · ignored
  status text not null default 'unclassified',
  -- Why it's ignored: 'ignored' (you chose to) or 'duplicate'.
  ignored_reason text,
  personal_expense_id uuid,
  expense_id uuid references public.expenses (id) on delete set null,
  -- An earlier transaction it may repeat, to review (cleared once you've decided).
  possible_duplicate_of uuid references public.inbox_transactions (id) on delete set null,
  classified_at timestamptz,
  creation_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint inbox_transactions_source_valid check (source in ('manual', 'csv')),
  constraint inbox_transactions_import_source check (source = 'csv' or import_id is null),
  constraint inbox_transactions_manual_request check (source <> 'manual' or creation_request_id is not null),
  constraint inbox_transactions_line_valid check (line is null or line >= 1),
  constraint inbox_transactions_date_valid check (occurred_on >= date '2000-01-01'),
  constraint inbox_transactions_direction_valid check (direction in ('debit', 'credit')),
  constraint inbox_transactions_amount_valid check (amount_paise between 1 and 10000000000),
  constraint inbox_transactions_counterparty_valid check (counterparty is null or (
    counterparty = btrim(regexp_replace(counterparty, '\s+', ' ', 'g')) and char_length(counterparty) between 1 and 80 and counterparty !~ '[[:cntrl:]]')),
  constraint inbox_transactions_description_valid check (description is null or (
    description = btrim(regexp_replace(description, '\s+', ' ', 'g')) and char_length(description) between 1 and 300 and description !~ '[[:cntrl:]]')),
  constraint inbox_transactions_reference_valid check (reference is null or (
    reference = btrim(regexp_replace(reference, '\s+', ' ', 'g')) and char_length(reference) between 1 and 40 and reference !~ '[[:cntrl:]]')),
  constraint inbox_transactions_status_valid check (status in ('unclassified', 'personal', 'group', 'ignored')),
  constraint inbox_transactions_ignored check ((status = 'ignored') = (ignored_reason is not null)),
  constraint inbox_transactions_ignored_reason_valid check (ignored_reason is null or ignored_reason in ('ignored', 'duplicate')),
  constraint inbox_transactions_personal check ((status = 'personal') = (personal_expense_id is not null)),
  constraint inbox_transactions_group check (expense_id is null or status = 'group'),
  -- Only money out can be an expense.
  constraint inbox_transactions_expense_is_debit check (status not in ('personal', 'group') or direction = 'debit'),
  constraint inbox_transactions_not_itself check (possible_duplicate_of is distinct from id),
  constraint inbox_transactions_import foreign key (import_id, user_id)
    references public.statement_imports (id, user_id) on delete set null (import_id),
  constraint inbox_transactions_personal_expense foreign key (personal_expense_id, user_id)
    references public.personal_expenses (id, user_id),
  constraint inbox_transactions_request_unique unique (user_id, creation_request_id)
);

comment on table public.inbox_transactions is
  'Bank transactions a person typed in or imported, waiting to be classified as a personal expense, a group expense, or ignored. Not counted anywhere until classified.';

create index inbox_transactions_list on public.inbox_transactions (user_id, status, occurred_on desc, created_at desc);
create index inbox_transactions_match on public.inbox_transactions (user_id, direction, amount_paise, occurred_on);
create index inbox_transactions_by_import on public.inbox_transactions (import_id) where import_id is not null;
create index inbox_transactions_by_duplicate on public.inbox_transactions (possible_duplicate_of) where possible_duplicate_of is not null;
-- One transaction per expense.
create unique index inbox_transactions_one_per_personal_expense on public.inbox_transactions (personal_expense_id) where personal_expense_id is not null;
create unique index inbox_transactions_one_per_expense on public.inbox_transactions (expense_id) where expense_id is not null;

create or replace function private.inbox_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function private.inbox_touch() from public, anon, authenticated;

create trigger inbox_transactions_touch
  before update on public.inbox_transactions
  for each row execute function private.inbox_touch();

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security: owners read their own; nobody writes directly.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.statement_imports, public.inbox_transactions from anon, authenticated;
grant select on table public.statement_imports, public.inbox_transactions to authenticated;

alter table public.statement_imports enable row level security;
alter table public.inbox_transactions enable row level security;

create policy "People can read their own statement imports"
  on public.statement_imports for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own inbox"
  on public.inbox_transactions for select to authenticated using (user_id = (select auth.uid()));

-- No INSERT, UPDATE or DELETE policies: everything is written by the functions below.

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- What's wrong with a transaction's values (already cleaned), or null.
create or replace function private.inbox_problem(
  p_occurred_on date,
  p_direction text,
  p_amount_paise bigint,
  p_counterparty text,
  p_description text,
  p_reference text
)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_direction is null or p_direction not in ('debit', 'credit') then 'Say whether the money went out or came in.'
    when p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then 'The amount must be between ₹0.01 and ₹10,00,00,000.'
    when p_occurred_on is null or p_occurred_on < date '2000-01-01' or p_occurred_on > current_date + 1
      then 'Pick the date of the transaction (from 2000, and not in the future).'
    when p_counterparty is not null and (char_length(p_counterparty) > 80 or p_counterparty ~ '[[:cntrl:]]')
      then 'Keep who it was with to 80 characters.'
    when p_description is not null and (char_length(p_description) > 300 or p_description ~ '[[:cntrl:]]')
      then 'Keep the description to 300 characters.'
    when p_reference is not null and (char_length(p_reference) > 40 or p_reference ~ '[[:cntrl:]]')
      then 'Keep the reference to 40 characters.'
  end;
$$;

-- The transaction a new one would repeat: ('same', id) when it's certainly the same one (same
-- reference), ('possible', id) when it may be, or no row. See the header for the rules.
create or replace function private.inbox_match(
  p_user uuid,
  p_source text,
  p_occurred_on date,
  p_direction text,
  p_amount_paise bigint,
  p_counterparty text,
  p_description text,
  p_reference text
)
returns table (kind text, transaction_id uuid)
language sql
stable
set search_path = ''
as $$
  with mine as (
    select t.*, private.inbox_reference_key(p_reference) as new_ref, private.merchant_key(coalesce(p_counterparty, p_description)) as new_key
      from public.inbox_transactions t
     where t.user_id = p_user and t.direction = p_direction and t.amount_paise = p_amount_paise
       and t.occurred_on between p_occurred_on - 3 and p_occurred_on + 3
  )
  (select 'same', m.id from mine m
    where m.new_ref is not null and m.reference_key = m.new_ref
    order by abs(m.occurred_on - p_occurred_on), m.created_at
    limit 1)
  union all
  (select 'possible', m.id from mine m
    where not (m.reference_key is not null and m.new_ref is not null)
      and ((m.occurred_on = p_occurred_on and m.new_key is not null and m.counterparty_key = m.new_key)
           or (abs(m.occurred_on - p_occurred_on) <= 1 and m.source <> p_source))
      and not exists (select 1 from mine s where s.new_ref is not null and s.reference_key = s.new_ref)
    order by m.ignored_reason is not distinct from 'duplicate', abs(m.occurred_on - p_occurred_on),
             m.counterparty_key is not distinct from m.new_key desc, m.created_at
    limit 1);
$$;

-- A transaction as the app shows it. With p_candidates, an unclassified payment also carries the
-- expenses you may already have recorded for it: a personal expense, or a group expense you paid,
-- of the same amount within three days, not linked to another transaction.
create or replace function private.inbox_json(t public.inbox_transactions, p_candidates boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', t.id,
    'source', t.source,
    'import', (select jsonb_build_object('id', i.id, 'file_name', i.file_name, 'account_label', i.account_label)
                 from public.statement_imports i where i.id = t.import_id),
    'line', t.line,
    'date', t.occurred_on,
    'direction', t.direction,
    'amount_paise', t.amount_paise,
    'counterparty', t.counterparty,
    'description', t.description,
    'reference', t.reference,
    'status', t.status,
    'ignored_reason', t.ignored_reason,
    'classified_at', t.classified_at,
    'created_at', t.created_at,
    'duplicate_of', (
      select jsonb_build_object('id', d.id, 'source', d.source, 'file_name', di.file_name, 'account_label', di.account_label,
                                'date', d.occurred_on, 'direction', d.direction, 'amount_paise', d.amount_paise,
                                'counterparty', d.counterparty, 'description', d.description, 'reference', d.reference,
                                'status', d.status, 'ignored_reason', d.ignored_reason)
        from public.inbox_transactions d
        left join public.statement_imports di on di.id = d.import_id
       where d.id = t.possible_duplicate_of),
    'personal_expense', (
      select jsonb_build_object('id', e.id, 'title', e.title, 'category', e.category, 'amount_paise', e.amount_paise,
                                'date', e.expense_date, 'status', e.status)
        from public.personal_expenses e where e.id = t.personal_expense_id),
    'group_expense', (
      select jsonb_build_object('id', e.id, 'title', e.title, 'category', e.category, 'amount_paise', e.total_amount_paise,
                                'date', e.expense_date, 'status', e.status, 'group_id', g.id, 'group_name', g.name, 'group_emoji', g.emoji)
        from public.expenses e join public.groups g on g.id = e.group_id where e.id = t.expense_id),
    'recorded', case when p_candidates and t.status = 'unclassified' and t.direction = 'debit' then coalesce((
      select jsonb_agg(c.j order by c.gap, c.kind desc, c.created_at desc)
        from (
          (select jsonb_build_object('kind', 'personal', 'id', e.id, 'title', e.title, 'category', e.category,
                                     'amount_paise', e.amount_paise, 'date', e.expense_date) as j,
                  abs(e.expense_date - t.occurred_on) as gap, 'personal' as kind, e.created_at
             from public.personal_expenses e
            where e.user_id = t.user_id and e.status = 'recorded' and e.amount_paise = t.amount_paise
              and e.expense_date between t.occurred_on - 3 and t.occurred_on + 3
              and not exists (select 1 from public.inbox_transactions x where x.personal_expense_id = e.id))
          union all
          (select jsonb_build_object('kind', 'group', 'id', e.id, 'title', e.title, 'category', e.category,
                                     'amount_paise', e.total_amount_paise, 'date', e.expense_date,
                                     'group_id', g.id, 'group_name', g.name, 'group_emoji', g.emoji),
                  abs(e.expense_date - t.occurred_on), 'group', e.created_at
             from public.expenses e
             join public.group_members m on m.id = e.paid_by and m.user_id = t.user_id and m.status = 'active'
             join public.groups g on g.id = e.group_id
            where e.total_amount_paise = t.amount_paise
              and e.expense_date between t.occurred_on - 3 and t.occurred_on + 3
              and not exists (select 1 from public.inbox_transactions x where x.expense_id = e.id))
          order by 2, 4 desc
          limit 3
        ) c), '[]'::jsonb)
      else '[]'::jsonb end
  );
$$;

revoke all on function private.inbox_reference_key(text) from public, anon, authenticated;
revoke all on function private.inbox_problem(date, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function private.inbox_match(uuid, text, date, text, bigint, text, text, text) from public, anon, authenticated;
revoke all on function private.inbox_json(public.inbox_transactions, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: bringing transactions in
-- ---------------------------------------------------------------------------------------------

-- Adds a transaction you typed in. Refused when it's certainly one you already have (PKY37);
-- marked for review when it may be. Idempotent per p_request_id. Returns { id, possible_duplicate_of }.
create or replace function public.add_inbox_transaction(
  p_request_id uuid,
  p_direction text,
  p_amount_paise bigint,
  p_occurred_on date,
  p_counterparty text,
  p_reference text default null,
  p_description text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_counterparty text := private.clean_single_line(p_counterparty);
  v_reference text := private.clean_single_line(p_reference);
  v_description text := private.clean_single_line(p_description);
  v_problem text;
  v_existing public.inbox_transactions;
  v_match record;
  v_possible uuid;
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to add a transaction.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_existing from public.inbox_transactions t where t.user_id = v_user and t.creation_request_id = p_request_id;
  if found then
    return jsonb_build_object('id', v_existing.id, 'possible_duplicate_of', v_existing.possible_duplicate_of);
  end if;
  if v_counterparty is null then
    raise exception 'Say who it was paid to or received from.' using errcode = '22023';
  end if;
  v_problem := private.inbox_problem(p_occurred_on, p_direction, p_amount_paise, v_counterparty, v_description, v_reference);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '22023';
  end if;

  -- One at a time per person, so two arriving together are compared with each other.
  perform pg_advisory_xact_lock(hashtextextended('inbox:' || v_user::text, 0));
  for v_match in select * from private.inbox_match(v_user, 'manual', p_occurred_on, p_direction, p_amount_paise, v_counterparty, v_description, v_reference) loop
    if v_match.kind = 'same' then
      raise exception 'This transaction is already in your inbox: one with the same reference, amount and date.' using errcode = 'PKY37';
    end if;
    v_possible := v_match.transaction_id;
  end loop;

  insert into public.inbox_transactions
    (user_id, source, occurred_on, direction, amount_paise, counterparty, description, reference, possible_duplicate_of, creation_request_id)
  values (v_user, 'manual', p_occurred_on, p_direction, p_amount_paise, v_counterparty, v_description, v_reference, v_possible, p_request_id)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'possible_duplicate_of', v_possible);
end;
$$;

-- Imports the rows of a bank statement that you chose, after you confirmed they may be saved
-- (p_consent). p_rows: [{ line, date, direction, amount_paise, counterparty, description,
-- reference }], 1–2,000 of them, in the statement's order. A row that's certainly already in your
-- inbox is left out (and its line listed); one that may be is added for you to review. Idempotent
-- per p_request_id. Returns { import_id, added, skipped, flagged, skipped_lines }.
create or replace function public.import_statement(
  p_request_id uuid,
  p_consent boolean,
  p_file_name text,
  p_format text,
  p_account_label text,
  p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_file text := private.clean_single_line(p_file_name);
  v_account text := private.clean_single_line(p_account_label);
  v_import public.statement_imports;
  v_count integer;
  v_item record;
  v_row jsonb;
  v_line integer;
  v_date date;
  v_direction text;
  v_amount bigint;
  v_counterparty text;
  v_description text;
  v_reference text;
  v_problem text;
  v_match record;
  v_same boolean;
  v_possible uuid;
  v_id uuid := gen_random_uuid();
  v_added integer := 0;
  v_flagged integer := 0;
  v_skipped integer[] := '{}';
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to import a statement.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_import from public.statement_imports i where i.user_id = v_user and i.creation_request_id = p_request_id;
  if found then
    return jsonb_build_object('import_id', v_import.id, 'added', v_import.added_count, 'skipped', v_import.skipped_count,
                              'flagged', v_import.flagged_count, 'skipped_lines', to_jsonb(v_import.skipped_lines));
  end if;
  if p_consent is not true then
    raise exception 'Confirm that Pocky may save these transactions to your inbox.' using errcode = '22023';
  end if;
  if v_file is null or char_length(v_file) > 120 or v_file ~ '[[:cntrl:]]' then
    raise exception 'The file''s name must be up to 120 characters.' using errcode = '22023';
  end if;
  if p_format is null or p_format !~ '^[a-z][a-z0-9_]{1,39}$' then
    raise exception 'That isn''t a statement format Pocky knows.' using errcode = '22023';
  end if;
  if v_account is not null and (char_length(v_account) > 40 or v_account ~ '[[:cntrl:]]') then
    raise exception 'Keep the account''s name to 40 characters.' using errcode = '22023';
  end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Send the statement''s transactions as a list.' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rows);
  if v_count = 0 then
    raise exception 'Choose at least one transaction to import.' using errcode = '22023';
  end if;
  if v_count > 2000 then
    raise exception 'Import up to 2,000 transactions at a time.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('inbox:' || v_user::text, 0));
  insert into public.statement_imports
    (id, user_id, file_name, format, account_label, row_count, added_count, skipped_count, flagged_count, consented_at, creation_request_id)
  values (v_id, v_user, v_file, p_format, v_account, v_count, v_count, 0, 0, now(), p_request_id);

  for v_item in select x.value, x.ordinality from jsonb_array_elements(p_rows) with ordinality as x(value, ordinality) loop
    v_row := v_item.value;
    if jsonb_typeof(v_row) <> 'object' then
      raise exception 'Transaction % isn''t one Pocky can read.', v_item.ordinality using errcode = '22023';
    end if;
    v_line := case when (v_row ->> 'line') ~ '^[0-9]{1,7}$' then (v_row ->> 'line')::integer end;
    if v_line is null or v_line < 1 then
      raise exception 'Transaction % has no line number.', v_item.ordinality using errcode = '22023';
    end if;
    if not coalesce(pg_input_is_valid(v_row ->> 'date', 'date'), false) or (v_row ->> 'date') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'Line %: the date isn''t one Pocky can read.', v_line using errcode = '22023';
    end if;
    if (v_row ->> 'amount_paise') !~ '^[0-9]{1,12}$' then
      raise exception 'Line %: the amount isn''t one Pocky can read.', v_line using errcode = '22023';
    end if;
    v_date := (v_row ->> 'date')::date;
    v_amount := (v_row ->> 'amount_paise')::bigint;
    v_direction := v_row ->> 'direction';
    v_counterparty := private.clean_single_line(v_row ->> 'counterparty');
    v_description := private.clean_single_line(v_row ->> 'description');
    v_reference := private.clean_single_line(v_row ->> 'reference');
    v_problem := private.inbox_problem(v_date, v_direction, v_amount, v_counterparty, v_description, v_reference);
    if v_problem is not null then
      raise exception 'Line %: %', v_line, v_problem using errcode = '22023';
    end if;

    v_same := false;
    v_possible := null;
    for v_match in select * from private.inbox_match(v_user, 'csv', v_date, v_direction, v_amount, v_counterparty, v_description, v_reference) loop
      if v_match.kind = 'same' then v_same := true; else v_possible := v_match.transaction_id; end if;
    end loop;
    if v_same then
      v_skipped := v_skipped || v_line;
      continue;
    end if;
    insert into public.inbox_transactions
      (user_id, source, import_id, line, occurred_on, direction, amount_paise, counterparty, description, reference, possible_duplicate_of)
    values (v_user, 'csv', v_id, v_line, v_date, v_direction, v_amount, v_counterparty, v_description, v_reference, v_possible);
    v_added := v_added + 1;
    if v_possible is not null then
      v_flagged := v_flagged + 1;
    end if;
  end loop;

  update public.statement_imports
     set added_count = v_added, skipped_count = cardinality(v_skipped), flagged_count = v_flagged, skipped_lines = v_skipped
   where id = v_id;
  return jsonb_build_object('import_id', v_id, 'added', v_added, 'skipped', cardinality(v_skipped), 'flagged', v_flagged,
                            'skipped_lines', to_jsonb(v_skipped));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: classifying
-- ---------------------------------------------------------------------------------------------

-- Changes transactions of yours, all or none:
--   ignore:    unclassified → ignored (left out of everything);
--   duplicate: unclassified → ignored, as a duplicate;
--   keep:      not a duplicate after all: the possible duplicate it was marked with is cleared;
--   restore:   ignored → unclassified, back in the inbox.
-- Any already as asked are left as they are; any classified meanwhile refuse the lot (PKY38).
-- Returns how many changed.
create or replace function public.classify_inbox_transactions(p_ids uuid[], p_action text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_ids uuid[];
  v_changed integer;
begin
  if v_user is null then
    raise exception 'Sign in to sort your inbox.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('ignore', 'duplicate', 'keep', 'restore') then
    raise exception 'That isn''t something Pocky can do with a transaction.' using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(p_ids) x where x is not null;
  if cardinality(v_ids) = 0 then
    raise exception 'Choose at least one transaction.' using errcode = '22023';
  end if;
  if cardinality(v_ids) > 2000 then
    raise exception 'Choose up to 2,000 transactions at a time.' using errcode = '22023';
  end if;
  perform 1 from public.inbox_transactions t where t.id = any (v_ids) order by t.id for update;
  if (select count(*) from public.inbox_transactions t where t.id = any (v_ids) and t.user_id = v_user) <> cardinality(v_ids) then
    raise exception 'You can only sort your own transactions.' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.inbox_transactions t
     where t.id = any (v_ids)
       and case p_action
             when 'restore' then t.status not in ('ignored', 'unclassified')
             else t.status <> 'unclassified' and not (p_action = 'ignore' and t.ignored_reason is not distinct from 'ignored')
                                             and not (p_action = 'duplicate' and t.ignored_reason is not distinct from 'duplicate')
           end) then
    raise exception 'Some of these transactions were classified meanwhile. Look at your inbox again.' using errcode = 'PKY38';
  end if;

  update public.inbox_transactions t
     set status = case p_action when 'ignore' then 'ignored' when 'duplicate' then 'ignored' when 'restore' then 'unclassified' else t.status end,
         ignored_reason = case p_action when 'ignore' then 'ignored' when 'duplicate' then 'duplicate' when 'restore' then null else t.ignored_reason end,
         possible_duplicate_of = case when p_action in ('keep', 'restore') then null else t.possible_duplicate_of end,
         classified_at = case p_action when 'ignore' then now() when 'duplicate' then now() when 'restore' then null else t.classified_at end
   where t.id = any (v_ids)
     and case p_action
           when 'ignore' then t.status = 'unclassified'
           when 'duplicate' then t.status = 'unclassified'
           when 'keep' then t.status = 'unclassified' and t.possible_duplicate_of is not null
           else t.status = 'ignored'
         end;
  get diagnostics v_changed = row_count;
  return v_changed;
end;
$$;

-- Links a payment of yours to an expense: 'personal', one of your recorded personal expenses, or
-- 'group', a group expense you added or paid, in a group you're in. The expense mustn't be linked
-- to another transaction (PKY39). Linking it again to the same expense does nothing.
create or replace function public.link_inbox_transaction(p_transaction_id uuid, p_kind text, p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_t public.inbox_transactions;
begin
  if v_user is null then
    raise exception 'Sign in to sort your inbox.' using errcode = '42501';
  end if;
  if p_kind is null or p_kind not in ('personal', 'group') then
    raise exception 'A transaction can be a personal or a group expense.' using errcode = '22023';
  end if;
  select * into v_t from public.inbox_transactions t where t.id = p_transaction_id for update;
  if not found or v_t.user_id <> v_user then
    raise exception 'You can only sort your own transactions.' using errcode = '42501';
  end if;
  if (p_kind = 'personal' and v_t.personal_expense_id is not distinct from p_expense_id)
     or (p_kind = 'group' and v_t.status = 'group' and v_t.expense_id is not distinct from p_expense_id) then
    return;
  end if;
  if v_t.status <> 'unclassified' then
    raise exception 'This transaction has already been classified. Look at your inbox again.' using errcode = 'PKY38';
  end if;
  if v_t.direction <> 'debit' then
    raise exception 'Money you received can''t be an expense.' using errcode = '22023';
  end if;

  if p_kind = 'personal' then
    if not exists (select 1 from public.personal_expenses e where e.id = p_expense_id and e.user_id = v_user and e.status = 'recorded') then
      raise exception 'You can only link one of your own expenses.' using errcode = '42501';
    end if;
    if exists (select 1 from public.inbox_transactions x where x.personal_expense_id = p_expense_id) then
      raise exception 'That expense is already linked to another transaction.' using errcode = 'PKY39';
    end if;
    update public.inbox_transactions
       set status = 'personal', personal_expense_id = p_expense_id, possible_duplicate_of = null, classified_at = now()
     where id = v_t.id;
  else
    if not exists (
      select 1 from public.expenses e
        join public.group_members m on m.group_id = e.group_id and m.user_id = v_user and m.status = 'active'
       where e.id = p_expense_id and (e.created_by = v_user or e.paid_by = m.id)) then
      raise exception 'You can only link a group expense you added or paid, in a group you''re in.' using errcode = '42501';
    end if;
    if exists (select 1 from public.inbox_transactions x where x.expense_id = p_expense_id) then
      raise exception 'That expense is already linked to another transaction.' using errcode = 'PKY39';
    end if;
    update public.inbox_transactions
       set status = 'group', expense_id = p_expense_id, possible_duplicate_of = null, classified_at = now()
     where id = v_t.id;
  end if;
end;
$$;

-- Puts a classified transaction back in the inbox. Its expense isn't changed: delete that
-- yourself if you no longer want it. Doing it again does nothing.
create or replace function public.unlink_inbox_transaction(p_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_t public.inbox_transactions;
begin
  if v_user is null then
    raise exception 'Sign in to sort your inbox.' using errcode = '42501';
  end if;
  select * into v_t from public.inbox_transactions t where t.id = p_transaction_id for update;
  if not found or v_t.user_id <> v_user then
    raise exception 'You can only sort your own transactions.' using errcode = '42501';
  end if;
  if v_t.status = 'unclassified' then
    return;
  end if;
  if v_t.status = 'ignored' then
    raise exception 'This transaction is ignored, not classified. Bring it back instead.' using errcode = 'PKY38';
  end if;
  update public.inbox_transactions
     set status = 'unclassified', personal_expense_id = null, expense_id = null, classified_at = null
   where id = v_t.id;
end;
$$;

-- Records a payment of yours as a personal expense and marks it Personal, in one step (the same
-- checks and category learning as save_personal_expense). Idempotent per p_request_id. Returns
-- save_personal_expense's { id, version, learned }.
create or replace function public.save_personal_expense_from_inbox(
  p_transaction_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_merchant text,
  p_payment_method text,
  p_amount_paise bigint,
  p_expense_date date,
  p_receipt_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_t public.inbox_transactions;
  v_replay uuid;
  v_saved jsonb;
  v_expense uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save an expense.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_t from public.inbox_transactions t where t.id = p_transaction_id for update;
  if not found or v_t.user_id <> v_user then
    raise exception 'You can only sort your own transactions.' using errcode = '42501';
  end if;
  select e.id into v_replay from public.personal_expenses e where e.user_id = v_user and e.creation_request_id = p_request_id;
  if v_replay is not null and v_t.personal_expense_id is not distinct from v_replay then
    return public.save_personal_expense(null, p_request_id, null, p_title, p_description, p_category, p_merchant,
                                        p_payment_method, p_amount_paise, p_expense_date, p_receipt_id);
  end if;
  if v_t.status <> 'unclassified' then
    raise exception 'This transaction has already been classified. Look at your inbox again.' using errcode = 'PKY38';
  end if;
  if v_t.direction <> 'debit' then
    raise exception 'Money you received can''t be an expense.' using errcode = '22023';
  end if;
  v_saved := public.save_personal_expense(null, p_request_id, null, p_title, p_description, p_category, p_merchant,
                                          p_payment_method, p_amount_paise, p_expense_date, p_receipt_id);
  v_expense := (v_saved ->> 'id')::uuid;
  if exists (select 1 from public.inbox_transactions x where x.personal_expense_id = v_expense and x.id <> v_t.id) then
    raise exception 'That expense is already linked to another transaction.' using errcode = 'PKY39';
  end if;
  update public.inbox_transactions
     set status = 'personal', personal_expense_id = v_expense, possible_duplicate_of = null, classified_at = now()
   where id = v_t.id;
  return v_saved;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: removing
-- ---------------------------------------------------------------------------------------------

-- Deletes a transaction you typed in, while it's unclassified or ignored (one from a statement is
-- ignored instead, so importing the statement again doesn't bring it back). Deleting it again
-- does nothing.
create or replace function public.delete_inbox_transaction(p_transaction_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_t public.inbox_transactions;
begin
  if v_user is null then
    raise exception 'Sign in to sort your inbox.' using errcode = '42501';
  end if;
  select * into v_t from public.inbox_transactions t where t.id = p_transaction_id for update;
  if not found then
    return;
  end if;
  if v_t.user_id <> v_user then
    raise exception 'You can only delete your own transactions.' using errcode = '42501';
  end if;
  if v_t.source <> 'manual' then
    raise exception 'Only a transaction you added yourself can be deleted. Ignore this one instead.' using errcode = 'PKY38';
  end if;
  if v_t.status not in ('unclassified', 'ignored') then
    raise exception 'This transaction has been classified. Move it back to your inbox first.' using errcode = 'PKY38';
  end if;
  delete from public.inbox_transactions where id = v_t.id;
end;
$$;

-- Undoes an import: its transactions still unclassified or ignored are deleted; those you've
-- classified stay, with their expenses. Returns { removed, kept }.
create or replace function public.delete_statement_import(p_import_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_import public.statement_imports;
  v_removed integer;
  v_kept integer;
begin
  if v_user is null then
    raise exception 'Sign in to sort your inbox.' using errcode = '42501';
  end if;
  select * into v_import from public.statement_imports i where i.id = p_import_id for update;
  if not found or v_import.user_id <> v_user then
    raise exception 'You can only remove your own imports.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('inbox:' || v_user::text, 0));
  delete from public.inbox_transactions t where t.import_id = v_import.id and t.status in ('unclassified', 'ignored');
  get diagnostics v_removed = row_count;
  select count(*) into v_kept from public.inbox_transactions t where t.import_id = v_import.id;
  delete from public.statement_imports where id = v_import.id;
  return jsonb_build_object('removed', v_removed, 'kept', v_kept);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: reading
-- ---------------------------------------------------------------------------------------------

-- Your inbox: { counts: { open, duplicates, done, ignored }, transactions, has_more } for one view:
-- 'open' (unclassified), 'duplicates' (unclassified, possibly repeating another), 'done'
-- (personal or group) or 'ignored'; the newest first, up to p_limit (0: the counts only).
create or replace function public.get_inbox(p_view text default 'open', p_limit integer default 200)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_limit integer := coalesce(p_limit, 200);
  v_rows jsonb;
  v_more boolean;
begin
  if v_user is null then
    raise exception 'Sign in to see your inbox.' using errcode = '42501';
  end if;
  if p_view is null or p_view not in ('open', 'duplicates', 'done', 'ignored') then
    raise exception 'That isn''t a part of your inbox.' using errcode = '22023';
  end if;
  if v_limit not between 0 and 2000 then
    raise exception 'Ask for up to 2,000 transactions at a time.' using errcode = '22023';
  end if;

  with picked as (
    select t, row_number() over (order by t.occurred_on desc, t.created_at desc, t.line desc nulls last, t.id) as n
      from public.inbox_transactions t
     where t.user_id = v_user
       and case p_view
             when 'open' then t.status = 'unclassified'
             when 'duplicates' then t.status = 'unclassified' and t.possible_duplicate_of is not null
             when 'done' then t.status in ('personal', 'group')
             else t.status = 'ignored'
           end
     order by n
     limit v_limit + 1
  )
  select coalesce(jsonb_agg(private.inbox_json(p.t, p_view in ('open', 'duplicates')) order by p.n) filter (where p.n <= v_limit), '[]'::jsonb),
         coalesce(bool_or(p.n > v_limit), false)
    into v_rows, v_more
    from picked p;

  return jsonb_build_object(
    'counts', (
      select jsonb_build_object(
        'open', count(*) filter (where t.status = 'unclassified'),
        'duplicates', count(*) filter (where t.status = 'unclassified' and t.possible_duplicate_of is not null),
        'done', count(*) filter (where t.status in ('personal', 'group')),
        'ignored', count(*) filter (where t.status = 'ignored'))
        from public.inbox_transactions t where t.user_id = v_user),
    'transactions', v_rows,
    'has_more', v_more
  );
end;
$$;

-- One of your transactions, as get_inbox shows it; null when there's no such transaction of yours.
create or replace function public.get_inbox_transaction(p_transaction_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_t public.inbox_transactions;
begin
  if v_user is null then
    raise exception 'Sign in to see your inbox.' using errcode = '42501';
  end if;
  select * into v_t from public.inbox_transactions t where t.id = p_transaction_id and t.user_id = v_user;
  if not found then
    return null;
  end if;
  return private.inbox_json(v_t, true);
end;
$$;

-- The statements you've imported, the newest first: their counts, and how many of their
-- transactions are still unclassified, classified and ignored.
create or replace function public.get_statement_imports()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to see your imports.' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'file_name', i.file_name, 'format', i.format, 'account_label', i.account_label,
             'created_at', i.created_at, 'consented_at', i.consented_at, 'row_count', i.row_count,
             'added', i.added_count, 'skipped', i.skipped_count, 'flagged', i.flagged_count,
             'skipped_lines', to_jsonb(i.skipped_lines),
             'open', (select count(*) from public.inbox_transactions t where t.import_id = i.id and t.status = 'unclassified'),
             'classified', (select count(*) from public.inbox_transactions t where t.import_id = i.id and t.status in ('personal', 'group')),
             'ignored', (select count(*) from public.inbox_transactions t where t.import_id = i.id and t.status = 'ignored'))
           order by i.created_at desc, i.id)
      from public.statement_imports i where i.user_id = v_user), '[]'::jsonb);
end;
$$;

revoke all on function public.add_inbox_transaction(uuid, text, bigint, date, text, text, text) from public, anon;
revoke all on function public.import_statement(uuid, boolean, text, text, text, jsonb) from public, anon;
revoke all on function public.classify_inbox_transactions(uuid[], text) from public, anon;
revoke all on function public.link_inbox_transaction(uuid, text, uuid) from public, anon;
revoke all on function public.unlink_inbox_transaction(uuid) from public, anon;
revoke all on function public.save_personal_expense_from_inbox(uuid, uuid, text, text, text, text, text, bigint, date, uuid) from public, anon;
revoke all on function public.delete_inbox_transaction(uuid) from public, anon;
revoke all on function public.delete_statement_import(uuid) from public, anon;
revoke all on function public.get_inbox(text, integer) from public, anon;
revoke all on function public.get_inbox_transaction(uuid) from public, anon;
revoke all on function public.get_statement_imports() from public, anon;

grant execute on function public.add_inbox_transaction(uuid, text, bigint, date, text, text, text) to authenticated;
grant execute on function public.import_statement(uuid, boolean, text, text, text, jsonb) to authenticated;
grant execute on function public.classify_inbox_transactions(uuid[], text) to authenticated;
grant execute on function public.link_inbox_transaction(uuid, text, uuid) to authenticated;
grant execute on function public.unlink_inbox_transaction(uuid) to authenticated;
grant execute on function public.save_personal_expense_from_inbox(uuid, uuid, text, text, text, text, text, bigint, date, uuid) to authenticated;
grant execute on function public.delete_inbox_transaction(uuid) to authenticated;
grant execute on function public.delete_statement_import(uuid) to authenticated;
grant execute on function public.get_inbox(text, integer) to authenticated;
grant execute on function public.get_inbox_transaction(uuid) to authenticated;
grant execute on function public.get_statement_imports() to authenticated;
