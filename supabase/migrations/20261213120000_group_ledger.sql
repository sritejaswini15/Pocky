-- Pocky · Phase 5A · The group financial ledger
--
-- Every group keeps double-entry books. Balances are never stored: a member's balance is the sum
-- of the postings on their account, and every posting belongs to a journal entry that names the
-- transaction it came from.
--
--   public.accounts         one per membership of the group (group_members.id), made when it is
--                           first posted to. Its balance: positive means the group owes them
--                           (they get money back); negative means they owe.
--   public.journal_entries  one per transaction posted: an approved expense ('expense'), or the
--                           undoing of an earlier entry ('reversal'). Each names its expense.
--   public.postings         the lines of an entry: an amount (integer paise, never zero) on one
--                           account, and what it is for ('paid' or 'share'). An entry's postings
--                           always add up to zero.
--
-- An approved expense is posted as one entry: the payer's account is credited the total ('paid'),
-- and everyone in the expense is debited their share ('share'). Hari pays ₹900 for Hari, Rahul and
-- Priya: Hari +₹900 paid, Hari −₹300, Rahul −₹300, Priya −₹300 share. The entry adds up to zero;
-- Hari's balance is +₹600, Rahul's and Priya's −₹300.
--
-- Approval. Expenses now have a status: 'approved' or 'pending'. Only approved expenses are
-- posted, so pending ones never touch balances. Reviewing expenses before they count is a later
-- phase (expense approvals); until then every expense is approved when it is saved, and existing
-- expenses are approved and posted by this migration.
--
-- Corrections. The books are append-only: nothing in them is ever updated or deleted (except all
-- of a group's books, when the group itself is deleted). When an expense changes after it was
-- posted, its entry is reversed (a 'reversal' entry with every posting negated) and, if it is
-- still approved, posted again as it now stands. private.sync_expense_journal does this; it runs
-- when an expense is saved, when an invited person's part in expenses moves to the membership
-- they already had, and, as a safety net, at commit after any other change to an expense or its
-- participants (Studio included).
--
-- Checked at commit, whoever writes: every entry adds up to zero and credits exactly one payer; a
-- reversal undoes exactly the entry it names; and every expense has exactly one entry in force
-- (posted and not reversed) if it is approved, none if it is pending, and that entry matches it.
--
-- Settlements (recording payments between members) are a later phase; they will be journal
-- entries of their own on the same accounts.
--
-- Error codes added:
--   PKY16  the ledger is append-only: post a reversal instead of changing or deleting an entry
--   (PKY15, "doesn't add up", also covers a journal entry that doesn't balance.)

-- ---------------------------------------------------------------------------------------------
-- Approval status
-- ---------------------------------------------------------------------------------------------
alter table public.expenses
  add column status text not null default 'approved'
  constraint expenses_status_valid check (status in ('pending', 'approved'));

comment on column public.expenses.status is
  'approved: posted to the group ledger and counted in balances · pending: waiting for approval, not in balances.';

grant select (status) on table public.expenses to authenticated;

create index expenses_pending on public.expenses (group_id) where status = 'pending';

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  -- The membership whose position in the group this account holds.
  member_id uuid not null,
  created_at timestamptz not null default now(),
  constraint accounts_member_unique unique (member_id),
  constraint accounts_id_group_key unique (id, group_id),
  constraint accounts_member_in_group foreign key (member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred
);

comment on table public.accounts is
  'A member''s account in their group''s ledger. Its balance is the sum of its postings: positive, the group owes them; negative, they owe.';

create table public.journal_entries (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.groups (id) on delete cascade,
  -- expense: an approved expense posted · reversal: an earlier entry undone
  kind text not null,
  -- The transaction this entry comes from.
  expense_id uuid not null,
  -- reversal only: the entry it undoes. An entry is reversed at most once.
  reverses_entry_id bigint,
  -- The expense's title when posted.
  description text not null,
  -- The date the entry is for: the expense's date (a reversal: the date of the entry it undoes).
  entry_date date not null,
  posted_at timestamptz not null default now(),
  -- Whose action posted it (null for the database's own corrections, or once they delete their account).
  posted_by uuid references public.profiles (id) on delete set null,

  constraint journal_entries_id_group_key unique (id, group_id),
  constraint journal_entries_reverses_unique unique (reverses_entry_id),
  constraint journal_entries_kind_valid check (kind in ('expense', 'reversal')),
  constraint journal_entries_reversal_target check ((kind = 'reversal') = (reverses_entry_id is not null)),
  -- Checked at commit: a group's books and its expenses are deleted together with the group.
  constraint journal_entries_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) deferrable initially deferred,
  constraint journal_entries_reverses foreign key (reverses_entry_id, group_id)
    references public.journal_entries (id, group_id) deferrable initially deferred
);

comment on table public.journal_entries is
  'The group ledger''s journal: append-only. Each entry''s postings add up to zero. Corrections are reversal entries.';

create index journal_entries_by_group on public.journal_entries (group_id, id);
create index journal_entries_by_expense on public.journal_entries (expense_id);

create table public.postings (
  id bigint generated always as identity primary key,
  entry_id bigint not null,
  group_id uuid not null,
  account_id uuid not null,
  -- paid: what the account's member paid · share: their share of the expense
  kind text not null,
  -- Integer paise, never zero. Positive: a credit (the group owes them more). Negative: a debit.
  amount_paise bigint not null,

  constraint postings_line_unique unique (entry_id, account_id, kind),
  constraint postings_entry foreign key (entry_id, group_id)
    references public.journal_entries (id, group_id) on delete cascade,
  constraint postings_account foreign key (account_id, group_id)
    references public.accounts (id, group_id) deferrable initially deferred,
  constraint postings_kind_valid check (kind in ('paid', 'share')),
  constraint postings_amount_valid check (amount_paise <> 0 and abs(amount_paise) <= 10000000000)
);

comment on table public.postings is
  'The lines of a journal entry: an amount in paise on one member''s account. A balance is the sum of an account''s postings.';

create index postings_by_account on public.postings (account_id);
create index postings_by_group on public.postings (group_id, kind);

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security: members read their groups' books; nobody writes them
-- directly (only the database's own functions do).
-- ---------------------------------------------------------------------------------------------
revoke all on table public.accounts, public.journal_entries, public.postings from anon, authenticated;
grant select on table public.accounts, public.journal_entries, public.postings to authenticated;

alter table public.accounts enable row level security;
alter table public.journal_entries enable row level security;
alter table public.postings enable row level security;

create policy "Members can read their groups' accounts"
  on public.accounts for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read their groups' journal"
  on public.journal_entries for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read their groups' postings"
  on public.postings for select to authenticated
  using (group_id in (select private.my_group_ids()));

-- ---------------------------------------------------------------------------------------------
-- Append-only, whoever writes. A whole group's books go only with the group itself.
-- ---------------------------------------------------------------------------------------------
create or replace function private.ledger_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.groups g where g.id = old.group_id) then
    return old; -- the group is being deleted, and its books with it
  end if;
  raise exception 'The ledger can''t be changed: correct it with a reversal entry.' using errcode = 'PKY16';
end;
$$;

create trigger accounts_append_only
  before update or delete on public.accounts
  for each row execute function private.ledger_append_only();
create trigger journal_entries_append_only
  before update or delete on public.journal_entries
  for each row execute function private.ledger_append_only();
create trigger postings_append_only
  before update or delete on public.postings
  for each row execute function private.ledger_append_only();

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- A membership's account in its group's ledger, opened the first time it is needed.
create or replace function private.ledger_account(p_member_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select a.id into v_id from public.accounts a where a.member_id = p_member_id;
  if v_id is null then
    insert into public.accounts (group_id, member_id)
    select m.group_id, m.id from public.group_members m where m.id = p_member_id
    on conflict (member_id) do nothing;
    select a.id into v_id from public.accounts a where a.member_id = p_member_id;
  end if;
  if v_id is null then
    raise exception 'No such membership: %.', p_member_id using errcode = '22023';
  end if;
  return v_id;
end;
$$;

-- What an expense's entry must post, as a canonical JSON array (sorted by member, then kind):
-- [{"member_id", "kind": "paid" | "share", "amount_paise"}, …]. Null unless the expense is approved.
create or replace function private.expense_postings(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_agg(x.line order by x.line ->> 'member_id', x.line ->> 'kind')
    from public.expenses e
    cross join lateral (
      select jsonb_build_object('member_id', e.paid_by, 'kind', 'paid', 'amount_paise', e.total_amount_paise) as line
      union all
      select jsonb_build_object('member_id', p.member_id, 'kind', 'share', 'amount_paise', -p.share_paise)
        from public.expense_participants p
       where p.expense_id = e.id
    ) x
   where e.id = p_expense_id and e.status = 'approved';
$$;

-- What a journal entry posts, in the same canonical form.
create or replace function private.entry_postings(p_entry_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_agg(jsonb_build_object('member_id', a.member_id, 'kind', p.kind, 'amount_paise', p.amount_paise)
                   order by a.member_id::text, p.kind)
    from public.postings p
    join public.accounts a on a.id = p.account_id
   where p.entry_id = p_entry_id;
$$;

-- An expense's entry in force: the expense entry for it that hasn't been reversed (at most one).
create or replace function private.expense_entry_in_force(p_expense_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select j.id
    from public.journal_entries j
   where j.expense_id = p_expense_id
     and j.kind = 'expense'
     and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = j.id)
   order by j.id desc
   limit 1;
$$;

-- Raises PKY15 unless the entry adds up to zero, credits exactly one payer and, for a reversal,
-- undoes exactly the expense entry it names.
create or replace function private.assert_journal_entry_balanced(p_entry_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_entry public.journal_entries;
  v_original public.journal_entries;
  v_count integer;
  v_sum bigint;
  v_paid integer;
begin
  select * into v_entry from public.journal_entries j where j.id = p_entry_id;
  if not found then
    return;
  end if;

  select count(*), coalesce(sum(p.amount_paise), 0), count(*) filter (where p.kind = 'paid')
    into v_count, v_sum, v_paid
    from public.postings p where p.entry_id = p_entry_id;
  if v_count = 0 or v_sum <> 0 then
    raise exception 'Journal entry % doesn''t balance: its postings must add up to zero.', p_entry_id using errcode = 'PKY15';
  end if;
  if v_paid <> 1 then
    raise exception 'Journal entry % must credit exactly one payer.', p_entry_id using errcode = 'PKY15';
  end if;

  if v_entry.kind = 'reversal' then
    select * into v_original from public.journal_entries j where j.id = v_entry.reverses_entry_id;
    if v_original.kind is distinct from 'expense'
       or v_original.expense_id is distinct from v_entry.expense_id
       or private.entry_postings(p_entry_id) is distinct from (
         select jsonb_agg(jsonb_set(x, '{amount_paise}', to_jsonb(-(x ->> 'amount_paise')::bigint)) order by o)
           from jsonb_array_elements(private.entry_postings(v_original.id)) with ordinality as t(x, o)
       ) then
      raise exception 'Journal entry % must undo entry % exactly.', p_entry_id, v_entry.reverses_entry_id using errcode = 'PKY15';
    end if;
  end if;
end;
$$;

-- Raises PKY15 unless the expense's entry in force is exactly what it should be: none while it is
-- pending; one matching its payer, total and shares once it is approved.
create or replace function private.assert_expense_posted(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_in_force integer;
  v_entry bigint;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;
  select count(*) into v_in_force
    from public.journal_entries j
   where j.expense_id = p_expense_id and j.kind = 'expense'
     and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = j.id);
  v_entry := private.expense_entry_in_force(p_expense_id);

  if v_expense.status = 'approved' then
    if v_in_force <> 1
       or private.entry_postings(v_entry) is distinct from private.expense_postings(p_expense_id)
       or (select j.entry_date from public.journal_entries j where j.id = v_entry) <> v_expense.expense_date then
      raise exception 'The ledger must show “%” exactly as it is.', v_expense.title using errcode = 'PKY15';
    end if;
  elsif v_in_force <> 0 then
    raise exception '“%” is pending, so it can''t be in the ledger.', v_expense.title using errcode = 'PKY15';
  end if;
end;
$$;

-- Brings an expense's ledger entry in line with the expense, and returns whether anything was
-- posted. If its entry in force no longer matches (its amounts, people or date changed, or it is
-- no longer approved), that entry is reversed; if it is approved, it is then posted as it stands.
-- Nothing is ever changed in place.
create or replace function private.sync_expense_journal(p_expense_id uuid, p_actor uuid default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_current public.journal_entries;
  v_wanted jsonb;
  v_reversal bigint;
  v_entry bigint;
begin
  -- One at a time per expense, so two writers can't both post it.
  select * into v_expense from public.expenses e where e.id = p_expense_id for update;
  if not found then
    return false; -- deleted along with its group
  end if;
  -- Only an expense that adds up is posted (PKY15 otherwise).
  perform private.assert_expense_consistent(p_expense_id);
  -- What this function writes, it checks itself before returning (below), so its rows don't queue
  -- the commit-time checks meant for anyone else writing to the books (see journal_entries_balanced).
  perform set_config('pocky.posting', 'on', true);

  select * into v_current from public.journal_entries j where j.id = private.expense_entry_in_force(p_expense_id);
  v_wanted := private.expense_postings(p_expense_id);

  if (v_current.id is null and v_wanted is null)
     or (v_current.id is not null and v_wanted is not null
         and private.entry_postings(v_current.id) = v_wanted
         and v_current.entry_date = v_expense.expense_date) then
    perform set_config('pocky.posting', '', true);
    return false;
  end if;

  if v_current.id is not null then
    insert into public.journal_entries (group_id, kind, expense_id, reverses_entry_id, description, entry_date, posted_by)
    values (v_current.group_id, 'reversal', p_expense_id, v_current.id, v_current.description, v_current.entry_date, p_actor)
    returning id into v_reversal;
    insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
    select v_reversal, p.group_id, p.account_id, p.kind, -p.amount_paise
      from public.postings p where p.entry_id = v_current.id
     order by p.id;
    perform private.assert_journal_entry_balanced(v_reversal);
  end if;

  if v_wanted is not null then
    insert into public.journal_entries (group_id, kind, expense_id, description, entry_date, posted_by)
    values (v_expense.group_id, 'expense', p_expense_id, v_expense.title, v_expense.expense_date, p_actor)
    returning id into v_entry;
    -- The payer's credit first, then the shares in the expense's order.
    insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
    select v_entry, v_expense.group_id, private.ledger_account(l.member_id), l.kind, l.amount_paise
      from (
        select v_expense.paid_by as member_id, 'paid' as kind, v_expense.total_amount_paise as amount_paise, 0 as ord
        union all
        select p.member_id, 'share', -p.share_paise, p.position
          from public.expense_participants p where p.expense_id = p_expense_id
      ) l
     order by l.ord;
    perform private.assert_journal_entry_balanced(v_entry);
  end if;
  perform private.assert_expense_posted(p_expense_id);
  perform set_config('pocky.posting', '', true);
  return true;
end;
$$;

-- A membership's net balance in integer paise (positive: gets money back; negative: owes): the sum
-- of the postings on its account. Every guard (leaving, removing, deleting a group) and listing
-- already goes through this one function.
create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(p.amount_paise), 0)::bigint
    from public.accounts a
    join public.postings p on p.account_id = a.id
   where a.member_id = p_member_id;
$$;

revoke all on function private.ledger_append_only() from public, anon, authenticated;
revoke all on function private.ledger_account(uuid) from public, anon, authenticated;
revoke all on function private.expense_postings(uuid) from public, anon, authenticated;
revoke all on function private.entry_postings(bigint) from public, anon, authenticated;
revoke all on function private.expense_entry_in_force(uuid) from public, anon, authenticated;
revoke all on function private.assert_journal_entry_balanced(bigint) from public, anon, authenticated;
revoke all on function private.assert_expense_posted(uuid) from public, anon, authenticated;
revoke all on function private.sync_expense_journal(uuid, uuid) from public, anon, authenticated;
revoke all on function private.member_balance_paise(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Checks and corrections at commit, whoever writes
-- ---------------------------------------------------------------------------------------------

-- Any change to an expense or its participants brings its ledger entry in line (a no-op when the
-- writer already did, as save_group_expense and the membership move do).
create or replace function private.expenses_sync_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
  end if;
  perform private.sync_expense_journal(
    coalesce(private.try_uuid(v_row ->> 'expense_id'), private.try_uuid(v_row ->> 'id')),
    (select auth.uid())
  );
  return null;
end;
$$;

create constraint trigger expenses_ledger
  after insert or update on public.expenses
  deferrable initially deferred
  for each row execute function private.expenses_sync_ledger();
create constraint trigger expense_participants_ledger
  after insert or update or delete on public.expense_participants
  deferrable initially deferred
  for each row execute function private.expenses_sync_ledger();

-- Every entry written balances, and leaves its expense posted exactly once, as it stands. Entries
-- written by private.sync_expense_journal are checked by it as it writes them (pocky.posting is
-- 'on' meanwhile), so these checks are only queued for anything else that writes to the books
-- (Studio included). A constraint trigger's WHEN is evaluated as the row is written.
create or replace function private.journal_entries_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry_id bigint;
begin
  v_entry_id := (to_jsonb(new) ->> case when tg_table_name = 'postings' then 'entry_id' else 'id' end)::bigint;
  perform private.assert_journal_entry_balanced(v_entry_id);
  perform private.assert_expense_posted((select j.expense_id from public.journal_entries j where j.id = v_entry_id));
  return null;
end;
$$;

create constraint trigger journal_entries_balanced
  after insert on public.journal_entries
  deferrable initially deferred
  for each row when (coalesce(current_setting('pocky.posting', true), '') <> 'on')
  execute function private.journal_entries_check();
create constraint trigger postings_balanced
  after insert on public.postings
  deferrable initially deferred
  for each row when (coalesce(current_setting('pocky.posting', true), '') <> 'on')
  execute function private.journal_entries_check();

-- Live updates: the group's books changed, so members' pages reload balances and the ledger.
create or replace function private.journal_entries_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in select distinct n.group_id from new_rows n loop
    perform realtime.send('{}'::jsonb, 'ledger', 'group:' || r.group_id::text, true);
  end loop;
  return null;
end;
$$;

create trigger journal_entries_broadcast
  after insert on public.journal_entries
  referencing new table as new_rows
  for each statement execute function private.journal_entries_broadcast();

revoke all on function private.expenses_sync_ledger() from public, anon, authenticated;
revoke all on function private.journal_entries_check() from public, anon, authenticated;
revoke all on function private.journal_entries_broadcast() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already: their part in expenses moves to
-- it (unchanged from Phase 4B), and the ledger follows with reversals and new entries.
-- ---------------------------------------------------------------------------------------------
create or replace function private.move_member_expenses(p_from uuid, p_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expenses uuid[];
  v_expense uuid;
begin
  if p_from is null or p_to is null or p_from = p_to then
    return;
  end if;

  v_expenses := array(
    select p.expense_id from public.expense_participants p where p.member_id = p_from
    union
    select e.id from public.expenses e where e.paid_by = p_from
  );

  -- Items both had: one row with both shares.
  update public.expense_item_consumers t
     set share_paise = t.share_paise + f.share_paise,
         units = case when t.units is null then null else t.units + f.units end
    from public.expense_item_consumers f
   where f.member_id = p_from and t.member_id = p_to and t.item_id = f.item_id;
  delete from public.expense_item_consumers f
   where f.member_id = p_from
     and exists (select 1 from public.expense_item_consumers t where t.item_id = f.item_id and t.member_id = p_to);

  -- Expenses both were in: one participant with both shares (and percentages, or numbers of
  -- shares); the other items move across.
  update public.expense_participants t
     set share_paise = t.share_paise + f.share_paise,
         percentage_basis_points = t.percentage_basis_points + f.percentage_basis_points,
         share_count = t.share_count + f.share_count
    from public.expense_participants f
   where f.member_id = p_from and t.member_id = p_to and t.expense_id = f.expense_id;
  update public.expense_item_consumers f
     set member_id = p_to
   where f.member_id = p_from
     and exists (select 1 from public.expense_participants t where t.expense_id = f.expense_id and t.member_id = p_to);
  delete from public.expense_participants f
   where f.member_id = p_from
     and exists (select 1 from public.expense_participants t where t.expense_id = f.expense_id and t.member_id = p_to);

  -- Everything else moves as it is (item rows follow through the cascading foreign key).
  update public.expense_participants set member_id = p_to where member_id = p_from;
  update public.expenses set paid_by = p_to where paid_by = p_from;

  -- The ledger: each of those expenses' entries is reversed and posted again on the membership kept.
  foreach v_expense in array v_expenses loop
    perform private.sync_expense_journal(v_expense, (select m.user_id from public.group_members m where m.id = p_to));
  end loop;
end;
$$;

revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Saving an expense (Phase 4B, unchanged apart from the last steps): it is approved and posted to
-- the ledger in the same transaction.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_group_expense(
  p_user_id uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_total_paise bigint,
  p_participants jsonb,
  p_items jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_payer public.group_members;
  v_expense_id uuid;
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_participant jsonb;
  v_percentage numeric;
  v_shares numeric;
  v_members uuid[] := '{}';
  v_n integer;
  v_item jsonb;
  v_pos integer;
  v_name text;
  v_num numeric;
  v_price bigint;
  v_qty integer;
  v_split text;
  v_consumer jsonb;
  v_member uuid;
  v_seen uuid[];
  v_item_rows jsonb := '[]'::jsonb;
  v_consumer_rows jsonb := '[]'::jsonb;
  v_participant_rows jsonb := '[]'::jsonb;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to add an expense.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;

  -- A repeat of a request that already succeeded.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = p_user_id and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;

  -- Members can't be removed, and the group can't be archived, while the expense is written.
  select * into v_group from public.groups g where g.id = p_group_id for share;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active'
  ) then
    raise exception 'Only members can add expenses to this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before adding expenses.' using errcode = 'PKY03';
  end if;

  -- The expense's details.
  if v_title is null or char_length(v_title) > 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Give the expense a title of up to 60 characters.' using errcode = '22023';
  end if;
  if v_description is not null and char_length(v_description) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_total_paise is null or p_total_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_category is null or p_category not in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other') then
    raise exception 'Pick a category.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;
  if p_split_type is null or p_split_type not in ('SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES', 'DUTCH') then
    raise exception 'Choose how to split the expense.' using errcode = '22023';
  end if;

  -- Who is in it, with their shares: memberships of this group, current or invited, each once.
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' or jsonb_array_length(p_participants) not between 1 and 100 then
    raise exception 'Pick between 1 and 100 people to split the expense with.' using errcode = '22023';
  end if;
  for v_participant, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_participants) with ordinality as t loop
    v_member := case when jsonb_typeof(v_participant) = 'object' then private.try_uuid(v_participant ->> 'member_id') end;
    v_num := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'share_paise') end;
    if v_member is null or v_member = any (v_members) then
      raise exception 'Everyone in the expense must be listed once.' using errcode = '22023';
    end if;
    if v_num is null or v_num not between 1 and 10000000000 then
      raise exception 'Every share must be a whole number of paise above zero.' using errcode = '22023';
    end if;
    -- What a percentage or share-based amount was worked out from; nothing for the other methods.
    v_percentage := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'percentage_basis_points') end;
    v_shares := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'share_count') end;
    if p_split_type = 'PERCENTAGE' then
      if v_percentage is null or v_percentage not between 1 and 10000 then
        raise exception 'Give everyone in the split a percentage from 0.01%% to 100%%.' using errcode = '22023';
      end if;
    elsif jsonb_typeof(v_participant -> 'percentage_basis_points') is not null and jsonb_typeof(v_participant -> 'percentage_basis_points') <> 'null' then
      raise exception 'Only a percentage split has percentages.' using errcode = '22023';
    end if;
    if p_split_type = 'SHARES' then
      if v_shares is null or v_shares not between 1 and 999 then
        raise exception 'Give everyone in the split from 1 to 999 shares.' using errcode = '22023';
      end if;
    elsif jsonb_typeof(v_participant -> 'share_count') is not null and jsonb_typeof(v_participant -> 'share_count') <> 'null' then
      raise exception 'Only a split by shares has shares.' using errcode = '22023';
    end if;
    v_members := v_members || v_member;
    v_participant_rows := v_participant_rows || jsonb_build_object(
      'member_id', v_member, 'position', v_pos, 'share', v_num::bigint,
      'percentage', case when p_split_type = 'PERCENTAGE' then v_percentage::integer end,
      'shares', case when p_split_type = 'SHARES' then v_shares::integer end);
  end loop;
  v_n := cardinality(v_members);

  perform 1 from public.group_members m
   where m.group_id = p_group_id and (m.id = any (v_members) or m.id = p_paid_by)
   for share;
  if (
    select count(*) from public.group_members m
     where m.group_id = p_group_id and m.id = any (v_members) and m.status in ('active', 'pending')
  ) <> v_n then
    raise exception 'Everyone in the expense must be in the group.' using errcode = 'PKY14';
  end if;
  select * into v_payer from public.group_members m
   where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending');
  if not found then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- The items (DUTCH only) and who had them, with their shares.
  if p_split_type <> 'DUTCH' then
    if p_items is not null and jsonb_typeof(p_items) <> 'null'
       and not (jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) = 0) then
      raise exception 'Only a Dutch expense has items.' using errcode = '22023';
    end if;
  else
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
      raise exception 'Add between 1 and 100 items.' using errcode = '22023';
    end if;
    for v_item, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_items) with ordinality as t loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'Item % isn''t valid.', v_pos using errcode = '22023';
      end if;
      v_name := case when jsonb_typeof(v_item -> 'name') = 'string' then private.clean_single_line(v_item ->> 'name') end;
      if v_name is null or char_length(v_name) > 60 or v_name ~ '[[:cntrl:]]' then
        raise exception 'Give item % a name of up to 60 characters.', v_pos using errcode = '22023';
      end if;
      v_num := private.jsonb_whole_number(v_item -> 'unit_price_paise');
      if v_num is null or v_num not between 1 and 10000000000 then
        raise exception 'Item % needs a price above zero.', v_pos using errcode = '22023';
      end if;
      v_price := v_num::bigint;
      v_num := private.jsonb_whole_number(v_item -> 'quantity');
      if v_num is null or v_num not between 1 and 999 then
        raise exception 'Item % needs a quantity from 1 to 999.', v_pos using errcode = '22023';
      end if;
      v_qty := v_num::integer;
      v_split := v_item ->> 'split';
      if v_split is null or v_split not in ('equal', 'units') then
        raise exception 'Say how item % is shared.', v_pos using errcode = '22023';
      end if;
      if jsonb_typeof(v_item -> 'consumers') is distinct from 'array'
         or jsonb_array_length(v_item -> 'consumers') not between 1 and 100 then
        raise exception 'Pick who had item %.', v_pos using errcode = '22023';
      end if;

      v_seen := '{}';
      for v_consumer in select c.value from jsonb_array_elements(v_item -> 'consumers') as c loop
        v_member := case when jsonb_typeof(v_consumer) = 'object' then private.try_uuid(v_consumer ->> 'member_id') end;
        if v_member is null or not (v_member = any (v_members)) then
          raise exception 'Everyone who had item % must be in the expense.', v_pos using errcode = '22023';
        end if;
        if v_member = any (v_seen) then
          raise exception 'Someone is on item % twice.', v_pos using errcode = '22023';
        end if;
        v_seen := v_seen || v_member;
        v_num := private.jsonb_whole_number(v_consumer -> 'share_paise');
        if v_num is null or v_num not between 1 and 10000000000 then
          raise exception 'Every share of item % must be a whole number of paise above zero.', v_pos using errcode = '22023';
        end if;
        if v_split = 'units' then
          if private.jsonb_whole_number(v_consumer -> 'units') is null
             or private.jsonb_whole_number(v_consumer -> 'units') not between 1 and 999 then
            raise exception 'Say how many of item % each person had.', v_pos using errcode = '22023';
          end if;
        elsif jsonb_typeof(v_consumer -> 'units') is not null and jsonb_typeof(v_consumer -> 'units') <> 'null' then
          raise exception 'Item % is shared equally, so it has no units.', v_pos using errcode = '22023';
        end if;
        v_consumer_rows := v_consumer_rows || jsonb_build_object(
          'pos', v_pos, 'member_id', v_member, 'share', v_num::bigint,
          'units', case when v_split = 'units' then private.jsonb_whole_number(v_consumer -> 'units')::integer end);
      end loop;

      v_item_rows := v_item_rows
        || jsonb_build_object('pos', v_pos, 'name', v_name, 'price', v_price, 'qty', v_qty, 'split', v_split);
    end loop;
  end if;

  -- Write it all. Until expense approvals exist, an expense is approved as soon as it is saved.
  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, status, creation_request_id)
  values (p_group_id, p_user_id, p_paid_by, v_title, v_description, p_total_paise,
          p_category, p_expense_date, p_split_type, 'approved', p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_expense_id;
  if v_expense_id is null then -- the same request, sent twice at the same moment
    select e.id into v_expense_id from public.expenses e
     where e.created_by = p_user_id and e.creation_request_id = p_request_id;
    return v_expense_id;
  end if;

  insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise,
                                           percentage_basis_points, share_count)
  select v_expense_id, p_group_id, r.member_id, r.position, r.share, r.percentage, r.shares
    from jsonb_to_recordset(v_participant_rows) as r(member_id uuid, position smallint, share bigint, percentage integer, shares integer);

  if p_split_type = 'DUTCH' then
    insert into public.expense_items (expense_id, group_id, position, name, unit_price_paise, quantity, split_method)
    select v_expense_id, p_group_id, r.pos, r.name, r.price, r.qty, r.split
      from jsonb_to_recordset(v_item_rows) as r(pos integer, name text, price bigint, qty integer, split text);

    insert into public.expense_item_consumers (item_id, expense_id, group_id, member_id, units, share_paise)
    select i.id, v_expense_id, p_group_id, r.member_id, r.units, r.share
      from jsonb_to_recordset(v_consumer_rows) as r(pos integer, member_id uuid, units integer, share bigint)
      join public.expense_items i on i.expense_id = v_expense_id and i.position = r.pos;
  end if;

  -- Everything adds up, percentages to 100% (also checked again at commit): otherwise nothing is
  -- saved (PKY15).
  perform private.assert_expense_consistent(v_expense_id);

  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by)
  values (v_expense_id, p_group_id, 1, private.expense_snapshot(v_expense_id), p_user_id);

  -- Posted to the group's ledger: the payer credited the total, everyone debited their share.
  perform private.sync_expense_journal(v_expense_id, p_user_id);

  -- The feed card. The payer is named through user_id (their current name) or, for someone
  -- invited by phone, the name they were invited under or their masked number.
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, p_user_id, 'expense_created', jsonb_strip_nulls(jsonb_build_object(
    'expense_id', v_expense_id,
    'title', v_title,
    'amount_paise', p_total_paise,
    'category', p_category,
    'split_type', p_split_type,
    'participant_count', v_n,
    'payer_member_id', v_payer.id,
    'user_id', v_payer.user_id,
    'name', case when v_payer.user_id is null then coalesce(v_payer.invited_name, private.mask_phone(v_payer.phone)) end
  )));

  return v_expense_id;
end;
$$;

revoke all on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- list_my_groups: the same columns; spending and what you paid now come from the ledger, so they
-- count approved expenses only (as balances do).
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_my_groups()
returns table (
  id uuid,
  name text,
  emoji text,
  theme text,
  description text,
  status text,
  archived_at timestamptz,
  created_by uuid,
  created_at timestamptz,
  updated_at timestamptz,
  members_can_add boolean,
  my_role text,
  joined_at timestamptz,
  member_count integer,
  pending_count integer,
  can_add_members boolean,
  my_balance_paise bigint,
  total_spent_paise bigint,
  my_paid_paise bigint,
  last_activity jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select g.id, g.name, g.emoji, g.theme, g.description, g.status, g.archived_at, g.created_by,
         g.created_at, g.updated_at, g.members_can_add,
         me.role,
         me.joined_at,
         (select count(*)::integer from public.group_members m where m.group_id = g.id and m.status = 'active'),
         (select count(*)::integer from public.group_members m where m.group_id = g.id and m.status = 'pending'),
         g.status = 'active' and (me.role = 'admin' or g.members_can_add),
         private.member_balance_paise(me.id),
         (select coalesce(sum(p.amount_paise), 0)::bigint from public.postings p where p.group_id = g.id and p.kind = 'paid'),
         (select coalesce(sum(p.amount_paise), 0)::bigint
            from public.accounts a join public.postings p on p.account_id = a.id
           where a.member_id = me.id and p.kind = 'paid'),
         case when a.id is not null then jsonb_build_object(
           'id', a.id,
           'kind', a.kind,
           'actor_id', a.actor_id,
           'actor_name', actor.full_name,
           'actor_avatar_emoji', actor.avatar_emoji,
           'actor_avatar_url', actor.avatar_url,
           'subject_name', coalesce(subject.full_name, a.details ->> 'name'),
           'details', a.details,
           'body', left(a.body, 140),
           'created_at', a.created_at
         ) end
    from public.group_members me
    join public.groups g on g.id = me.group_id
    left join lateral (
      select ga.* from public.group_activity ga where ga.group_id = g.id order by ga.id desc limit 1
    ) a on true
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = private.try_uuid(a.details ->> 'user_id')
   where me.user_id = (select auth.uid())
     and me.status = 'active'
   order by coalesce(a.created_at, g.created_at) desc, g.id;
$$;

revoke all on function public.list_my_groups() from public, anon;
grant execute on function public.list_my_groups() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: reading a group's ledger
--
-- Everything the app needs to show the group's books and explain every balance, for an active
-- member of the group (null for anyone else, so outsiders can't tell whether a group exists):
--
--   members   every membership in the books or in an expense, and everyone current or invited:
--             { member_id, user_id, name, avatar_emoji, avatar_url, status }. Invited people are
--             named as they were invited, or by their masked number.
--   expenses  every expense, approved and pending, newest first, with its participants (shares,
--             percentages, numbers of shares) and items: what each share was worked out from.
--   entries   the journal, in the order it was posted, each entry with its postings
--             { member_id, kind, amount_paise }.
--
-- The app adds up the postings itself, so every figure it shows is traceable to these entries;
-- the balances it shows equal private.member_balance_paise (the integration tests check that).
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_group_ledger(p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'member_id', m.id,
               'user_id', m.user_id,
               'name', coalesce(p.full_name, m.invited_name, private.mask_phone(m.phone)),
               'avatar_emoji', p.avatar_emoji,
               'avatar_url', p.avatar_url,
               'status', m.status)
             order by case m.status when 'active' then 0 when 'pending' then 1 else 2 end,
                      coalesce(m.joined_at, m.added_at), m.id)
        from public.group_members m
        left join public.profiles p on p.id = m.user_id
       where m.group_id = p_group_id
         and (m.status in ('active', 'pending')
              or exists (select 1 from public.accounts a where a.member_id = m.id)
              or exists (select 1 from public.expenses e where e.paid_by = m.id)
              or exists (select 1 from public.expense_participants ep where ep.member_id = m.id))
    ), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id,
               'title', e.title,
               'description', e.description,
               'category', e.category,
               'expense_date', e.expense_date,
               'total_amount_paise', e.total_amount_paise,
               'split_type', e.split_type,
               'status', e.status,
               'paid_by', e.paid_by,
               'created_by', e.created_by,
               'created_by_name', creator.full_name,
               'created_at', e.created_at,
               'participants', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'member_id', ep.member_id,
                          'share_paise', ep.share_paise,
                          'percentage_basis_points', ep.percentage_basis_points,
                          'share_count', ep.share_count)
                        order by ep.position)
                   from public.expense_participants ep where ep.expense_id = e.id
               ), '[]'::jsonb),
               'items', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'name', i.name,
                          'unit_price_paise', i.unit_price_paise,
                          'quantity', i.quantity,
                          'amount_paise', i.amount_paise,
                          'split_method', i.split_method,
                          'consumers', coalesce((
                            select jsonb_agg(jsonb_build_object('member_id', c.member_id, 'units', c.units, 'share_paise', c.share_paise)
                                             order by ep.position)
                              from public.expense_item_consumers c
                              join public.expense_participants ep on ep.expense_id = c.expense_id and ep.member_id = c.member_id
                             where c.item_id = i.id
                          ), '[]'::jsonb))
                        order by i.position)
                   from public.expense_items i where i.expense_id = e.id
               ), '[]'::jsonb))
             order by e.expense_date desc, e.created_at desc, e.id)
        from public.expenses e
        left join public.profiles creator on creator.id = e.created_by
       where e.group_id = p_group_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', j.id,
               'kind', j.kind,
               'expense_id', j.expense_id,
               'reverses_entry_id', j.reverses_entry_id,
               'description', j.description,
               'entry_date', j.entry_date,
               'posted_at', j.posted_at,
               'postings', (
                 select jsonb_agg(jsonb_build_object('member_id', a.member_id, 'kind', po.kind, 'amount_paise', po.amount_paise)
                                  order by po.id)
                   from public.postings po
                   join public.accounts a on a.id = po.account_id
                  where po.entry_id = j.id
               ))
             order by j.id)
        from public.journal_entries j
       where j.group_id = p_group_id
    ), '[]'::jsonb)
  )
  where p_group_id in (select private.my_group_ids());
$$;

revoke all on function public.get_group_ledger(uuid) from public, anon;
grant execute on function public.get_group_ledger(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Every expense saved so far is approved: post them all, in the order they were added.
-- ---------------------------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in select e.id, e.created_by from public.expenses e order by e.created_at, e.id loop
    perform private.sync_expense_journal(r.id, r.created_by);
  end loop;
end;
$$;
