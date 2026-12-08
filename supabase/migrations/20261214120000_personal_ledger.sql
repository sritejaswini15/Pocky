-- Pocky · Phase 5B · The personal financial ledger
--
-- One place where a person sees every money event that affects them: their own expenses, their
-- shares of group expenses, what they paid on behalf of others, payments to settle up (made and
-- received), refunds and corrections, with pending items kept apart. Nothing new is stored as a
-- balance: the personal ledger is read from journal postings.
--
-- What this migration adds:
--
--   Settlements (public.settlements). A payment between two members of a group to settle up. Either
--   of the two can record it. Recorded by whoever received the money, it is confirmed at once;
--   recorded by whoever paid, it is pending until whoever received it confirms it (or declines it:
--   "it never arrived"). Whoever recorded a pending payment can cancel it. A confirmed payment is
--   posted to the group's books: the payer's account is credited ('payment_sent'), the receiver's
--   debited ('payment_received'). Rahul pays Hari ₹300: Rahul +₹300, Hari −₹300.
--
--   Refunds (public.expense_refunds, public.expense_refund_shares). Money back on an approved group
--   expense (a cancelled dish, a returned ticket). Someone in the group received it, and it reduces
--   the shares of the people it is for: divided in proportion to what is still refundable to each
--   of them, worked out by the expense splitting engine (splitRefund) in the record-expense-refund
--   Edge Function, which then calls save_expense_refund (server only). Posted as one entry: the
--   receiver debited the amount ('refund_received'), each person credited their part
--   ('refund_share'). The ₹900 dinner gets ₹300 back, received by Hari, for everyone:
--   Hari −₹300 +₹100, Rahul +₹100, Priya +₹100. Nobody can be refunded more than their share, and
--   an expense's refunds never add up to more than it cost. A refund counts only while its expense
--   is approved.
--
--   Personal expenses (public.personal_expenses) and the personal journal
--   (public.personal_journal_entries, public.personal_postings). Something you paid for yourself.
--   Each is posted to your own books, which nobody else can read: your spending is debited and the
--   money you paid it with credited (spending +₹500, wallet −₹500). Editing one reverses its entry
--   and posts it again; deleting it reverses it. The expense is kept, marked deleted, so the history
--   stays traceable.
--
--   The group journal now has four kinds of entry: 'expense', 'settlement', 'refund' and
--   'reversal'. Every entry names what it came from (its expense, settlement or refund; a refund
--   also names its expense); a reversal names the entry it undoes and the same source. The rules
--   from Phase 5A hold for all of them, whoever writes: every entry adds up to zero and has the
--   shape of its kind, nothing in the books is changed or deleted, corrections are reversals, and
--   each source has exactly one entry in force when it should count (an approved expense, a
--   confirmed payment, a refund of an approved expense) and none otherwise.
--
--   get_personal_ledger() returns everything the app needs to build the signed-in person's
--   ledger: their postings in every group they are or were in, with the entries, expenses,
--   payments and refunds behind them, and their personal books. get_group_ledger() also returns
--   the group's payments and refunds.
--
-- Error codes added:
--   PKY17  a refund is more than is left to refund (of the expense, or of someone's share)
--   PKY18  it can't be done to it now: a payment already confirmed, declined or cancelled, an
--          expense that isn't approved, or a personal expense that was deleted

-- ---------------------------------------------------------------------------------------------
-- Settlements
-- ---------------------------------------------------------------------------------------------
create table public.settlements (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  -- Who paid, and who received it: memberships of the group.
  from_member_id uuid not null,
  to_member_id uuid not null,
  amount_paise bigint not null,
  -- The day the money changed hands.
  settled_on date not null,
  note text,
  -- pending: waiting for whoever received it to confirm · confirmed: posted to the books ·
  -- declined: whoever received it says it never arrived · cancelled: withdrawn before it was confirmed
  status text not null,
  recorded_by uuid references public.profiles (id) on delete set null,
  -- Idempotency key sent by the client: a retried save returns the same payment.
  creation_request_id uuid,
  created_at timestamptz not null default now(),
  -- When it stopped being pending, and who confirmed, declined or cancelled it.
  resolved_at timestamptz,
  resolved_by uuid references public.profiles (id) on delete set null,

  constraint settlements_id_group_key unique (id, group_id),
  constraint settlements_from_in_group foreign key (from_member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint settlements_to_in_group foreign key (to_member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint settlements_two_people check (from_member_id <> to_member_id),
  constraint settlements_amount_valid check (amount_paise between 1 and 10000000000),
  constraint settlements_date_valid check (settled_on >= date '2000-01-01'),
  constraint settlements_status_valid check (status in ('pending', 'confirmed', 'declined', 'cancelled')),
  constraint settlements_resolution check ((status = 'pending') = (resolved_at is null)),
  constraint settlements_note_valid check (
    note is null
    or (note = btrim(note, E' \n') and char_length(note) between 1 and 500 and replace(note, E'\n', '') !~ '[[:cntrl:]]')
  ),
  constraint settlements_creation_request_unique unique (recorded_by, creation_request_id)
);

comment on table public.settlements is
  'Payments between members to settle up. Posted to the group''s books once confirmed by whoever received the money.';

create index settlements_by_group on public.settlements (group_id, settled_on desc, created_at desc);
create index settlements_by_from on public.settlements (from_member_id);
create index settlements_by_to on public.settlements (to_member_id);

-- ---------------------------------------------------------------------------------------------
-- Refunds
-- ---------------------------------------------------------------------------------------------
create table public.expense_refunds (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  -- The member who got the money back (usually whoever paid).
  received_by uuid not null,
  amount_paise bigint not null,
  refund_date date not null,
  note text,
  recorded_by uuid references public.profiles (id) on delete set null,
  creation_request_id uuid,
  created_at timestamptz not null default now(),

  constraint expense_refunds_id_group_key unique (id, group_id),
  constraint expense_refunds_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_refunds_receiver_in_group foreign key (received_by, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint expense_refunds_amount_valid check (amount_paise between 1 and 10000000000),
  constraint expense_refunds_date_valid check (refund_date >= date '2000-01-01'),
  constraint expense_refunds_note_valid check (
    note is null
    or (note = btrim(note, E' \n') and char_length(note) between 1 and 500 and replace(note, E'\n', '') !~ '[[:cntrl:]]')
  ),
  constraint expense_refunds_creation_request_unique unique (recorded_by, creation_request_id)
);

comment on table public.expense_refunds is
  'Money back on an approved group expense, received by a member and taken off the shares of the people it is for.';

create index expense_refunds_by_expense on public.expense_refunds (expense_id);
create index expense_refunds_by_receiver on public.expense_refunds (received_by);

create table public.expense_refund_shares (
  refund_id uuid not null,
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- How much of the refund comes off this person's share.
  amount_paise bigint not null,
  primary key (refund_id, member_id),
  constraint expense_refund_shares_refund foreign key (refund_id, group_id)
    references public.expense_refunds (id, group_id) on delete cascade,
  -- Only people in the expense can have part of its refund (checked at commit: an invited person's
  -- part moves to the membership they already had together with their share).
  constraint expense_refund_shares_participant foreign key (expense_id, member_id)
    references public.expense_participants (expense_id, member_id) deferrable initially deferred,
  constraint expense_refund_shares_amount_positive check (amount_paise > 0)
);

comment on table public.expense_refund_shares is
  'Who a refund is for, and how much of it comes off each one''s share. The parts add up to the refund.';

create index expense_refund_shares_by_expense on public.expense_refund_shares (expense_id, member_id);
create index expense_refund_shares_by_member on public.expense_refund_shares (member_id);

-- ---------------------------------------------------------------------------------------------
-- Personal expenses and the personal journal
-- ---------------------------------------------------------------------------------------------
create table public.personal_expenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  title text not null,
  description text,
  category text not null,
  amount_paise bigint not null,
  expense_date date not null,
  -- recorded: counts · deleted: removed by its owner (its entry reversed; kept for the history)
  status text not null default 'recorded',
  creation_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint personal_expenses_id_user_key unique (id, user_id),
  constraint personal_expenses_title_valid check (
    title = btrim(title) and char_length(title) between 1 and 60 and title !~ '[[:cntrl:]]'
  ),
  constraint personal_expenses_description_valid check (
    description is null
    or (
      description = btrim(description, E' \n')
      and char_length(description) between 1 and 500
      and replace(description, E'\n', '') !~ '[[:cntrl:]]'
    )
  ),
  constraint personal_expenses_category_valid check (
    category in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other')
  ),
  constraint personal_expenses_amount_valid check (amount_paise between 1 and 10000000000),
  constraint personal_expenses_date_valid check (expense_date >= date '2000-01-01'),
  constraint personal_expenses_status_valid check (status in ('recorded', 'deleted')),
  constraint personal_expenses_deleted check ((status = 'deleted') = (deleted_at is not null)),
  constraint personal_expenses_creation_request_unique unique (user_id, creation_request_id)
);

comment on table public.personal_expenses is
  'Something a person paid for themselves. Readable by its owner only; saved through save_personal_expense().';

create index personal_expenses_by_user on public.personal_expenses (user_id, expense_date desc, created_at desc);

create table public.personal_journal_entries (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- expense: a personal expense posted · reversal: an earlier entry undone
  kind text not null,
  personal_expense_id uuid not null,
  reverses_entry_id bigint,
  -- The expense's title when posted.
  description text not null,
  entry_date date not null,
  posted_at timestamptz not null default now(),

  constraint personal_journal_entries_id_user_key unique (id, user_id),
  constraint personal_journal_entries_reverses_unique unique (reverses_entry_id),
  constraint personal_journal_entries_kind_valid check (kind in ('expense', 'reversal')),
  constraint personal_journal_entries_reversal_target check ((kind = 'reversal') = (reverses_entry_id is not null)),
  constraint personal_journal_entries_expense foreign key (personal_expense_id, user_id)
    references public.personal_expenses (id, user_id) deferrable initially deferred,
  constraint personal_journal_entries_reverses foreign key (reverses_entry_id, user_id)
    references public.personal_journal_entries (id, user_id) deferrable initially deferred
);

comment on table public.personal_journal_entries is
  'A person''s own journal: append-only. Each entry''s postings add up to zero. Corrections are reversal entries.';

create index personal_journal_entries_by_user on public.personal_journal_entries (user_id, id);
create index personal_journal_entries_by_expense on public.personal_journal_entries (personal_expense_id);

create table public.personal_postings (
  id bigint generated always as identity primary key,
  entry_id bigint not null,
  user_id uuid not null,
  -- spending: what was spent (a debit, positive) · wallet: the money it was paid with (a credit, negative)
  account text not null,
  amount_paise bigint not null,

  constraint personal_postings_line_unique unique (entry_id, account),
  constraint personal_postings_entry foreign key (entry_id, user_id)
    references public.personal_journal_entries (id, user_id) on delete cascade,
  constraint personal_postings_account_valid check (account in ('spending', 'wallet')),
  constraint personal_postings_amount_valid check (amount_paise <> 0 and abs(amount_paise) <= 10000000000)
);

comment on table public.personal_postings is
  'The lines of a personal journal entry. Spending is the sum of the spending postings.';

-- ---------------------------------------------------------------------------------------------
-- The group journal: settlements and refunds as entries of their own
-- ---------------------------------------------------------------------------------------------
alter table public.journal_entries
  add column settlement_id uuid,
  add column refund_id uuid,
  alter column expense_id drop not null;

alter table public.journal_entries drop constraint journal_entries_kind_valid;
alter table public.journal_entries add constraint journal_entries_kind_valid
  check (kind in ('expense', 'settlement', 'refund', 'reversal'));
-- What each kind names: an expense; a payment; a refund and its expense. A reversal names the same
-- source as the entry it undoes (checked with its postings).
alter table public.journal_entries add constraint journal_entries_source_valid check (
  case kind
    when 'expense' then expense_id is not null and settlement_id is null and refund_id is null
    when 'settlement' then settlement_id is not null and expense_id is null and refund_id is null
    when 'refund' then refund_id is not null and expense_id is not null and settlement_id is null
    else num_nonnulls(expense_id, settlement_id) = 1 and (refund_id is null or expense_id is not null)
  end
);
alter table public.journal_entries
  add constraint journal_entries_settlement foreign key (settlement_id, group_id)
    references public.settlements (id, group_id) deferrable initially deferred,
  add constraint journal_entries_refund foreign key (refund_id, group_id)
    references public.expense_refunds (id, group_id) deferrable initially deferred;

comment on column public.journal_entries.kind is
  'expense: an approved expense · settlement: a confirmed payment · refund: a refund of an approved expense · reversal: an earlier entry undone.';

create index journal_entries_by_settlement on public.journal_entries (settlement_id) where settlement_id is not null;
create index journal_entries_by_refund on public.journal_entries (refund_id) where refund_id is not null;

alter table public.postings drop constraint postings_kind_valid;
alter table public.postings add constraint postings_kind_valid
  check (kind in ('paid', 'share', 'payment_sent', 'payment_received', 'refund_received', 'refund_share'));

comment on column public.postings.kind is
  'paid: paid an expense (credit) · share: their share of it (debit) · payment_sent: paid someone to settle up (credit) · '
  'payment_received: was paid (debit) · refund_received: got a refund back (debit) · refund_share: their part of a refund (credit).';

-- ---------------------------------------------------------------------------------------------
-- Feed cards for refunds
-- ---------------------------------------------------------------------------------------------
alter table public.group_activity drop constraint group_activity_kind_valid;
alter table public.group_activity add constraint group_activity_kind_valid check (
  kind in (
    'group_created', 'group_renamed', 'emoji_changed', 'theme_changed', 'description_changed',
    'group_archived', 'group_restored', 'member_joined', 'member_left', 'admin_assigned',
    'member_added', 'member_invited', 'member_removed', 'invitation_cancelled', 'role_changed',
    'permissions_changed',
    'message',
    'expense_created', 'expense_approved', 'expense_disputed', 'payment_recorded', 'settlement_completed',
    'expense_refunded',
    'invite_link_created', 'invite_link_disabled'
  )
);
alter table public.group_activity drop constraint group_activity_money_amount;
alter table public.group_activity add constraint group_activity_money_amount check (
  case
    when kind in ('expense_created', 'expense_approved', 'expense_disputed', 'payment_recorded', 'settlement_completed', 'expense_refunded') then
      case
        when jsonb_typeof(details -> 'amount_paise') = 'number' then
          (details ->> 'amount_paise')::numeric between 1 and 1e13
          and (details ->> 'amount_paise')::numeric = trunc((details ->> 'amount_paise')::numeric)
        else false
      end
    else true
  end
);

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security
-- ---------------------------------------------------------------------------------------------
revoke all on table public.settlements, public.expense_refunds, public.expense_refund_shares,
  public.personal_expenses, public.personal_journal_entries, public.personal_postings from anon, authenticated;

grant select (id, group_id, from_member_id, to_member_id, amount_paise, settled_on, note, status, recorded_by,
              created_at, resolved_at, resolved_by)
  on table public.settlements to authenticated;
grant select (id, expense_id, group_id, received_by, amount_paise, refund_date, note, recorded_by, created_at)
  on table public.expense_refunds to authenticated;
grant select on table public.expense_refund_shares to authenticated;
grant select (id, user_id, title, description, category, amount_paise, expense_date, status, created_at, updated_at, deleted_at)
  on table public.personal_expenses to authenticated;
grant select on table public.personal_journal_entries, public.personal_postings to authenticated;

alter table public.settlements enable row level security;
alter table public.expense_refunds enable row level security;
alter table public.expense_refund_shares enable row level security;
alter table public.personal_expenses enable row level security;
alter table public.personal_journal_entries enable row level security;
alter table public.personal_postings enable row level security;

create policy "Members can read their groups' payments"
  on public.settlements for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read their groups' refunds"
  on public.expense_refunds for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read who their groups' refunds are for"
  on public.expense_refund_shares for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "People can read their own expenses"
  on public.personal_expenses for select to authenticated
  using (user_id = (select auth.uid()));
create policy "People can read their own journal"
  on public.personal_journal_entries for select to authenticated
  using (user_id = (select auth.uid()));
create policy "People can read their own postings"
  on public.personal_postings for select to authenticated
  using (user_id = (select auth.uid()));

-- No INSERT, UPDATE or DELETE policies: everything is written by the functions below.

-- ---------------------------------------------------------------------------------------------
-- The personal books are append-only too. They go only with the person's profile.
-- ---------------------------------------------------------------------------------------------
create or replace function private.personal_ledger_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and not exists (select 1 from public.profiles p where p.id = old.user_id) then
    return old; -- the account is being deleted, and its books with it
  end if;
  raise exception 'The ledger can''t be changed: correct it with a reversal entry.' using errcode = 'PKY16';
end;
$$;

create trigger personal_journal_entries_append_only
  before update or delete on public.personal_journal_entries
  for each row execute function private.personal_ledger_append_only();
create trigger personal_postings_append_only
  before update or delete on public.personal_postings
  for each row execute function private.personal_ledger_append_only();

-- A personal expense is never deleted (it is marked deleted and its entry reversed), except with
-- its owner's account.
create trigger personal_expenses_keep
  before delete on public.personal_expenses
  for each row execute function private.personal_ledger_append_only();

create or replace function private.personal_expenses_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger personal_expenses_before_update
  before update on public.personal_expenses
  for each row execute function private.personal_expenses_before_update();

revoke all on function private.personal_ledger_append_only() from public, anon, authenticated;
revoke all on function private.personal_expenses_before_update() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Group journal helpers, for every kind of entry
-- ---------------------------------------------------------------------------------------------

-- A source's entry in force: its entry of that kind that hasn't been reversed (at most one).
create or replace function private.source_entry_in_force(p_kind text, p_source uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select j.id
    from public.journal_entries j
   where j.kind = p_kind
     and case p_kind
           when 'expense' then j.expense_id
           when 'settlement' then j.settlement_id
           when 'refund' then j.refund_id
         end = p_source
     and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = j.id)
   order by j.id desc
   limit 1;
$$;

-- How many entries of a source are in force (an approved expense, a confirmed payment, a refund of
-- an approved expense: one; anything else: none).
create or replace function private.source_entries_in_force(p_kind text, p_source uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::integer
    from public.journal_entries j
   where j.kind = p_kind
     and case p_kind
           when 'expense' then j.expense_id
           when 'settlement' then j.settlement_id
           when 'refund' then j.refund_id
         end = p_source
     and not exists (select 1 from public.journal_entries r where r.reverses_entry_id = j.id);
$$;

create or replace function private.expense_entry_in_force(p_expense_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select private.source_entry_in_force('expense', p_expense_id);
$$;

-- What a confirmed payment must post, in canonical form (see private.entry_postings). Null unless
-- it is confirmed.
create or replace function private.settlement_postings(p_settlement_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_agg(x.line order by x.line ->> 'member_id', x.line ->> 'kind')
    from public.settlements s
    cross join lateral (
      select jsonb_build_object('member_id', s.from_member_id, 'kind', 'payment_sent', 'amount_paise', s.amount_paise) as line
      union all
      select jsonb_build_object('member_id', s.to_member_id, 'kind', 'payment_received', 'amount_paise', -s.amount_paise)
    ) x
   where s.id = p_settlement_id and s.status = 'confirmed';
$$;

-- What a refund must post, in canonical form. Null unless its expense is approved.
create or replace function private.refund_postings(p_refund_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_agg(x.line order by x.line ->> 'member_id', x.line ->> 'kind')
    from public.expense_refunds r
    join public.expenses e on e.id = r.expense_id and e.status = 'approved'
    cross join lateral (
      select jsonb_build_object('member_id', r.received_by, 'kind', 'refund_received', 'amount_paise', -r.amount_paise) as line
      union all
      select jsonb_build_object('member_id', s.member_id, 'kind', 'refund_share', 'amount_paise', s.amount_paise)
        from public.expense_refund_shares s
       where s.refund_id = r.id
    ) x
   where r.id = p_refund_id;
$$;

-- Raises PKY15 unless the entry adds up to zero and has the shape of its kind:
--   expense     exactly one 'paid' credit, and 'share' debits
--   settlement  one 'payment_sent' credit and one 'payment_received' debit, on two accounts
--   refund      one 'refund_received' debit, and 'refund_share' credits
--   reversal    exactly the entry it names, negated, naming the same source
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
  v_accounts integer;
  v_paid integer;
  v_share integer;
  v_sent integer;
  v_received integer;
  v_refund_received integer;
  v_refund_share integer;
begin
  select * into v_entry from public.journal_entries j where j.id = p_entry_id;
  if not found then
    return;
  end if;

  select count(*), coalesce(sum(p.amount_paise), 0), count(distinct p.account_id),
         count(*) filter (where p.kind = 'paid'),
         count(*) filter (where p.kind = 'share'),
         count(*) filter (where p.kind = 'payment_sent'),
         count(*) filter (where p.kind = 'payment_received'),
         count(*) filter (where p.kind = 'refund_received'),
         count(*) filter (where p.kind = 'refund_share')
    into v_count, v_sum, v_accounts, v_paid, v_share, v_sent, v_received, v_refund_received, v_refund_share
    from public.postings p where p.entry_id = p_entry_id;
  if v_count = 0 or v_sum <> 0 then
    raise exception 'Journal entry % doesn''t balance: its postings must add up to zero.', p_entry_id using errcode = 'PKY15';
  end if;

  if v_entry.kind = 'reversal' then
    select * into v_original from public.journal_entries j where j.id = v_entry.reverses_entry_id;
    if v_original.kind is null or v_original.kind = 'reversal'
       or v_original.expense_id is distinct from v_entry.expense_id
       or v_original.settlement_id is distinct from v_entry.settlement_id
       or v_original.refund_id is distinct from v_entry.refund_id
       or private.entry_postings(p_entry_id) is distinct from (
         select jsonb_agg(jsonb_set(x, '{amount_paise}', to_jsonb(-(x ->> 'amount_paise')::bigint)) order by o)
           from jsonb_array_elements(private.entry_postings(v_original.id)) with ordinality as t(x, o)
       ) then
      raise exception 'Journal entry % must undo entry % exactly.', p_entry_id, v_entry.reverses_entry_id using errcode = 'PKY15';
    end if;
    return;
  end if;

  if v_entry.kind = 'expense' and (v_paid <> 1 or v_paid + v_share <> v_count) then
    raise exception 'Journal entry % must credit exactly one payer.', p_entry_id using errcode = 'PKY15';
  end if;
  if v_entry.kind = 'settlement' and (v_sent <> 1 or v_received <> 1 or v_count <> 2 or v_accounts <> 2) then
    raise exception 'Journal entry % must move money from one member to another.', p_entry_id using errcode = 'PKY15';
  end if;
  if v_entry.kind = 'refund' and (v_refund_received <> 1 or v_refund_share < 1 or v_refund_received + v_refund_share <> v_count) then
    raise exception 'Journal entry % must give one refund back to the people it is for.', p_entry_id using errcode = 'PKY15';
  end if;
  -- Paying (an expense, someone else, or getting a refund on your share) is a credit; the rest debits.
  if exists (
    select 1 from public.postings p
     where p.entry_id = p_entry_id
       and ((p.kind in ('paid', 'payment_sent', 'refund_share') and p.amount_paise < 0)
            or (p.kind in ('share', 'payment_received', 'refund_received') and p.amount_paise > 0))
  ) then
    raise exception 'Journal entry % posts an amount the wrong way round.', p_entry_id using errcode = 'PKY15';
  end if;
end;
$$;

-- Raises PKY15 unless a payment's entry in force is exactly what it should be: one matching it
-- once confirmed, none otherwise.
create or replace function private.assert_settlement_posted(p_settlement_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_settlement public.settlements;
  v_entry bigint;
begin
  select * into v_settlement from public.settlements s where s.id = p_settlement_id;
  if not found then
    return;
  end if;
  v_entry := private.source_entry_in_force('settlement', p_settlement_id);
  if v_settlement.status = 'confirmed' then
    if private.source_entries_in_force('settlement', p_settlement_id) <> 1
       or private.entry_postings(v_entry) is distinct from private.settlement_postings(p_settlement_id)
       or (select j.entry_date from public.journal_entries j where j.id = v_entry) <> v_settlement.settled_on then
      raise exception 'The ledger must show this payment exactly as it is.' using errcode = 'PKY15';
    end if;
  elsif private.source_entries_in_force('settlement', p_settlement_id) <> 0 then
    raise exception 'This payment isn''t confirmed, so it can''t be in the ledger.' using errcode = 'PKY15';
  end if;
end;
$$;

-- Raises PKY15 unless a refund's entry in force is exactly what it should be: one matching it while
-- its expense is approved, none otherwise.
create or replace function private.assert_refund_posted(p_refund_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_refund public.expense_refunds;
  v_wanted jsonb;
  v_entry bigint;
begin
  select * into v_refund from public.expense_refunds r where r.id = p_refund_id;
  if not found then
    return;
  end if;
  v_wanted := private.refund_postings(p_refund_id);
  v_entry := private.source_entry_in_force('refund', p_refund_id);
  if v_wanted is not null then
    if private.source_entries_in_force('refund', p_refund_id) <> 1
       or private.entry_postings(v_entry) is distinct from v_wanted
       or (select j.entry_date from public.journal_entries j where j.id = v_entry) <> v_refund.refund_date
       or (select j.expense_id from public.journal_entries j where j.id = v_entry) <> v_refund.expense_id then
      raise exception 'The ledger must show this refund exactly as it is.' using errcode = 'PKY15';
    end if;
  elsif private.source_entries_in_force('refund', p_refund_id) <> 0 then
    raise exception 'A refund of an expense that isn''t approved can''t be in the ledger.' using errcode = 'PKY15';
  end if;
end;
$$;

-- Raises unless an expense's refunds are consistent: each refund's parts add up to it (PKY15), and
-- nobody is refunded more than their share, and the refunds don't add up to more than the expense
-- (PKY17).
create or replace function private.assert_refunds_consistent(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;
  if exists (
    select 1 from public.expense_refunds r
     where r.expense_id = p_expense_id
       and r.amount_paise <> coalesce((select sum(s.amount_paise) from public.expense_refund_shares s where s.refund_id = r.id), 0)
  ) or exists (
    select 1 from public.expense_refund_shares s
     join public.expense_refunds r on r.id = s.refund_id
    where (s.expense_id = p_expense_id or r.expense_id = p_expense_id) and r.expense_id <> s.expense_id
  ) then
    raise exception 'The parts of a refund of “%” must add up to the refund.', v_expense.title using errcode = 'PKY15';
  end if;
  if (select coalesce(sum(r.amount_paise), 0) from public.expense_refunds r where r.expense_id = p_expense_id) > v_expense.total_amount_paise then
    raise exception 'The refunds of “%” can''t add up to more than it cost.', v_expense.title using errcode = 'PKY17';
  end if;
  if exists (
    select 1
      from (select s.member_id, sum(s.amount_paise) as refunded
              from public.expense_refund_shares s
             where s.expense_id = p_expense_id
             group by s.member_id) x
      left join public.expense_participants p on p.expense_id = p_expense_id and p.member_id = x.member_id
     where p.member_id is null or x.refunded > p.share_paise
  ) then
    raise exception 'Nobody can be refunded more than their share of “%”.', v_expense.title using errcode = 'PKY17';
  end if;
end;
$$;

-- Posts the undoing of an entry: the same source, every posting negated. Returns its id.
create or replace function private.reverse_journal_entry(p_entry_id bigint, p_actor uuid)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry public.journal_entries;
  v_id bigint;
begin
  select * into v_entry from public.journal_entries j where j.id = p_entry_id;
  insert into public.journal_entries (group_id, kind, expense_id, settlement_id, refund_id, reverses_entry_id, description, entry_date, posted_by)
  values (v_entry.group_id, 'reversal', v_entry.expense_id, v_entry.settlement_id, v_entry.refund_id, v_entry.id,
          v_entry.description, v_entry.entry_date, p_actor)
  returning id into v_id;
  insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
  select v_id, p.group_id, p.account_id, p.kind, -p.amount_paise
    from public.postings p where p.entry_id = v_entry.id
   order by p.id;
  perform private.assert_journal_entry_balanced(v_id);
  return v_id;
end;
$$;

-- Posts an entry with these lines ([{member_id, kind, amount_paise}], in this order) and returns its id.
create or replace function private.post_journal_entry(
  p_group_id uuid,
  p_kind text,
  p_expense_id uuid,
  p_settlement_id uuid,
  p_refund_id uuid,
  p_description text,
  p_entry_date date,
  p_actor uuid,
  p_lines jsonb
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  insert into public.journal_entries (group_id, kind, expense_id, settlement_id, refund_id, description, entry_date, posted_by)
  values (p_group_id, p_kind, p_expense_id, p_settlement_id, p_refund_id, p_description, p_entry_date, p_actor)
  returning id into v_id;
  insert into public.postings (entry_id, group_id, account_id, kind, amount_paise)
  select v_id, p_group_id, private.ledger_account((l.line ->> 'member_id')::uuid), l.line ->> 'kind', (l.line ->> 'amount_paise')::bigint
    from jsonb_array_elements(p_lines) with ordinality as l(line, ord)
   order by l.ord;
  perform private.assert_journal_entry_balanced(v_id);
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Bringing each source's entry in line with it. Nothing is ever changed in place: an entry that no
-- longer matches is reversed, and what should count now is posted. Each returns whether anything
-- was posted. What they write they check themselves (pocky.posting is 'on' meanwhile, so the
-- commit-time checks meant for other writers aren't queued).
-- ---------------------------------------------------------------------------------------------

create or replace function private.sync_settlement_journal(p_settlement_id uuid, p_actor uuid default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settlement public.settlements;
  v_current public.journal_entries;
  v_wanted jsonb;
  v_previous text := coalesce(current_setting('pocky.posting', true), '');
begin
  select * into v_settlement from public.settlements s where s.id = p_settlement_id for update;
  if not found then
    return false;
  end if;
  select * into v_current from public.journal_entries j where j.id = private.source_entry_in_force('settlement', p_settlement_id);
  v_wanted := private.settlement_postings(p_settlement_id);
  if (v_current.id is null and v_wanted is null)
     or (v_current.id is not null and v_wanted is not null
         and private.entry_postings(v_current.id) = v_wanted
         and v_current.entry_date = v_settlement.settled_on) then
    return false;
  end if;

  perform set_config('pocky.posting', 'on', true);
  if v_current.id is not null then
    perform private.reverse_journal_entry(v_current.id, p_actor);
  end if;
  if v_wanted is not null then
    -- The payer's credit first, then the receiver's debit.
    perform private.post_journal_entry(v_settlement.group_id, 'settlement', null, p_settlement_id, null, 'Payment',
      v_settlement.settled_on, p_actor,
      jsonb_build_array(
        jsonb_build_object('member_id', v_settlement.from_member_id, 'kind', 'payment_sent', 'amount_paise', v_settlement.amount_paise),
        jsonb_build_object('member_id', v_settlement.to_member_id, 'kind', 'payment_received', 'amount_paise', -v_settlement.amount_paise)));
  end if;
  perform private.assert_settlement_posted(p_settlement_id);
  perform set_config('pocky.posting', v_previous, true);
  return true;
end;
$$;

create or replace function private.sync_refund_journal(p_refund_id uuid, p_actor uuid default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_refund public.expense_refunds;
  v_title text;
  v_current public.journal_entries;
  v_wanted jsonb;
  v_previous text := coalesce(current_setting('pocky.posting', true), '');
begin
  select * into v_refund from public.expense_refunds r where r.id = p_refund_id for update;
  if not found then
    return false;
  end if;
  select * into v_current from public.journal_entries j where j.id = private.source_entry_in_force('refund', p_refund_id);
  v_wanted := private.refund_postings(p_refund_id);
  if (v_current.id is null and v_wanted is null)
     or (v_current.id is not null and v_wanted is not null
         and private.entry_postings(v_current.id) = v_wanted
         and v_current.entry_date = v_refund.refund_date) then
    return false;
  end if;

  perform set_config('pocky.posting', 'on', true);
  if v_current.id is not null then
    perform private.reverse_journal_entry(v_current.id, p_actor);
  end if;
  if v_wanted is not null then
    select e.title into v_title from public.expenses e where e.id = v_refund.expense_id;
    -- Whoever received it first, then each person's part in the expense's order.
    perform private.post_journal_entry(v_refund.group_id, 'refund', v_refund.expense_id, null, p_refund_id,
      'Refund: ' || v_title, v_refund.refund_date, p_actor,
      (select jsonb_agg(l.line order by l.ord)
         from (
           select jsonb_build_object('member_id', v_refund.received_by, 'kind', 'refund_received', 'amount_paise', -v_refund.amount_paise) as line, 0 as ord
           union all
           select jsonb_build_object('member_id', s.member_id, 'kind', 'refund_share', 'amount_paise', s.amount_paise),
                  coalesce(p.position, 1000)
             from public.expense_refund_shares s
             left join public.expense_participants p on p.expense_id = s.expense_id and p.member_id = s.member_id
            where s.refund_id = p_refund_id
         ) l));
  end if;
  perform private.assert_refund_posted(p_refund_id);
  perform set_config('pocky.posting', v_previous, true);
  return true;
end;
$$;

-- Phase 5A's expense sync, built on the helpers above, and now also bringing the expense's refunds
-- in line (they count only while it is approved).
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
  v_changed boolean := false;
  v_previous text := coalesce(current_setting('pocky.posting', true), '');
  r record;
begin
  -- One at a time per expense, so two writers can't both post it.
  select * into v_expense from public.expenses e where e.id = p_expense_id for update;
  if not found then
    return false; -- deleted along with its group
  end if;
  -- Only an expense (and refunds) that add up are posted.
  perform private.assert_expense_consistent(p_expense_id);
  perform private.assert_refunds_consistent(p_expense_id);

  select * into v_current from public.journal_entries j where j.id = private.expense_entry_in_force(p_expense_id);
  v_wanted := private.expense_postings(p_expense_id);

  if not ((v_current.id is null and v_wanted is null)
          or (v_current.id is not null and v_wanted is not null
              and private.entry_postings(v_current.id) = v_wanted
              and v_current.entry_date = v_expense.expense_date)) then
    perform set_config('pocky.posting', 'on', true);
    if v_current.id is not null then
      perform private.reverse_journal_entry(v_current.id, p_actor);
    end if;
    if v_wanted is not null then
      -- The payer's credit first, then the shares in the expense's order.
      perform private.post_journal_entry(v_expense.group_id, 'expense', p_expense_id, null, null, v_expense.title,
        v_expense.expense_date, p_actor,
        (select jsonb_agg(l.line order by l.ord)
           from (
             select jsonb_build_object('member_id', v_expense.paid_by, 'kind', 'paid', 'amount_paise', v_expense.total_amount_paise) as line, 0 as ord
             union all
             select jsonb_build_object('member_id', p.member_id, 'kind', 'share', 'amount_paise', -p.share_paise), p.position
               from public.expense_participants p where p.expense_id = p_expense_id
           ) l));
    end if;
    perform private.assert_expense_posted(p_expense_id);
    perform set_config('pocky.posting', v_previous, true);
    v_changed := true;
  end if;

  for r in select x.id from public.expense_refunds x where x.expense_id = p_expense_id order by x.created_at, x.id loop
    if private.sync_refund_journal(r.id, p_actor) then
      v_changed := true;
    end if;
  end loop;
  return v_changed;
end;
$$;

revoke all on function private.source_entry_in_force(text, uuid) from public, anon, authenticated;
revoke all on function private.source_entries_in_force(text, uuid) from public, anon, authenticated;
revoke all on function private.settlement_postings(uuid) from public, anon, authenticated;
revoke all on function private.refund_postings(uuid) from public, anon, authenticated;
revoke all on function private.assert_settlement_posted(uuid) from public, anon, authenticated;
revoke all on function private.assert_refund_posted(uuid) from public, anon, authenticated;
revoke all on function private.assert_refunds_consistent(uuid) from public, anon, authenticated;
revoke all on function private.reverse_journal_entry(bigint, uuid) from public, anon, authenticated;
revoke all on function private.post_journal_entry(uuid, text, uuid, uuid, uuid, text, date, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.sync_settlement_journal(uuid, uuid) from public, anon, authenticated;
revoke all on function private.sync_refund_journal(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Checks and corrections at commit, whoever writes (Studio included)
-- ---------------------------------------------------------------------------------------------

-- Any change to a payment brings its entry in line.
create or replace function private.settlements_sync_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sync_settlement_journal(new.id, (select auth.uid()));
  return null;
end;
$$;

create constraint trigger settlements_ledger
  after insert or update on public.settlements
  deferrable initially deferred
  for each row execute function private.settlements_sync_ledger();

-- Any change to a refund, or to who it is for, is checked and brings its entry in line.
create or replace function private.refunds_sync_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
  v_refund uuid;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
  end if;
  v_refund := coalesce(private.try_uuid(v_row ->> 'refund_id'), private.try_uuid(v_row ->> 'id'));
  perform private.assert_refunds_consistent(
    coalesce((select r.expense_id from public.expense_refunds r where r.id = v_refund), private.try_uuid(v_row ->> 'expense_id')));
  perform private.sync_refund_journal(v_refund, (select auth.uid()));
  return null;
end;
$$;

create constraint trigger expense_refunds_ledger
  after insert or update on public.expense_refunds
  deferrable initially deferred
  for each row execute function private.refunds_sync_ledger();
create constraint trigger expense_refund_shares_ledger
  after insert or update or delete on public.expense_refund_shares
  deferrable initially deferred
  for each row execute function private.refunds_sync_ledger();

-- Every entry written by anyone else is checked: it balances, and leaves its source posted exactly
-- as it should be.
create or replace function private.journal_entries_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry public.journal_entries;
begin
  select * into v_entry from public.journal_entries j
   where j.id = (to_jsonb(new) ->> case when tg_table_name = 'postings' then 'entry_id' else 'id' end)::bigint;
  if not found then
    return null;
  end if;
  perform private.assert_journal_entry_balanced(v_entry.id);
  if v_entry.refund_id is not null then
    perform private.assert_refund_posted(v_entry.refund_id);
  elsif v_entry.settlement_id is not null then
    perform private.assert_settlement_posted(v_entry.settlement_id);
  else
    perform private.assert_expense_posted(v_entry.expense_id);
  end if;
  return null;
end;
$$;

-- Live updates: a payment recorded, confirmed, declined or cancelled changes what members see in
-- the ledger even when nothing is posted.
create or replace function private.settlements_broadcast()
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

create trigger settlements_broadcast_insert
  after insert on public.settlements
  referencing new table as new_rows
  for each statement execute function private.settlements_broadcast();
create trigger settlements_broadcast_update
  after update on public.settlements
  referencing new table as new_rows
  for each statement execute function private.settlements_broadcast();

revoke all on function private.settlements_sync_ledger() from public, anon, authenticated;
revoke all on function private.refunds_sync_ledger() from public, anon, authenticated;
revoke all on function private.settlements_broadcast() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already: everything of theirs moves to it,
-- now including refunds and payments, and the books follow with reversals and new entries. A
-- payment between the two memberships is void (they are one person), so it is cancelled, and
-- undone in the books if it had been confirmed.
-- ---------------------------------------------------------------------------------------------
create or replace function private.move_member_expenses(p_from uuid, p_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expenses uuid[];
  v_settlements uuid[];
  v_expense uuid;
  v_settlement uuid;
  v_actor uuid;
begin
  if p_from is null or p_to is null or p_from = p_to then
    return;
  end if;
  v_actor := (select m.user_id from public.group_members m where m.id = p_to);

  v_expenses := array(
    select p.expense_id from public.expense_participants p where p.member_id = p_from
    union
    select e.id from public.expenses e where e.paid_by = p_from
    union
    select r.expense_id from public.expense_refunds r where r.received_by = p_from
  );
  v_settlements := array(
    select s.id from public.settlements s where p_from in (s.from_member_id, s.to_member_id)
  );

  -- Refunds both had a part of: one row with both parts; the others move across. (Before the
  -- participants move, whose rows these parts belong to.)
  update public.expense_refund_shares t
     set amount_paise = t.amount_paise + f.amount_paise
    from public.expense_refund_shares f
   where f.member_id = p_from and t.member_id = p_to and t.refund_id = f.refund_id;
  delete from public.expense_refund_shares f
   where f.member_id = p_from
     and exists (select 1 from public.expense_refund_shares t where t.refund_id = f.refund_id and t.member_id = p_to);
  update public.expense_refund_shares set member_id = p_to where member_id = p_from;
  update public.expense_refunds set received_by = p_to where received_by = p_from;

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

  -- Payments: void between the two; moved otherwise.
  update public.settlements
     set status = 'cancelled', resolved_at = coalesce(resolved_at, now())
   where status in ('pending', 'confirmed')
     and ((from_member_id = p_from and to_member_id = p_to) or (from_member_id = p_to and to_member_id = p_from));
  update public.settlements set from_member_id = p_to where from_member_id = p_from and to_member_id <> p_to;
  update public.settlements set to_member_id = p_to where to_member_id = p_from and from_member_id <> p_to;

  -- The books: each of those entries is reversed and posted again on the membership kept.
  foreach v_expense in array v_expenses loop
    perform private.sync_expense_journal(v_expense, v_actor);
  end loop;
  foreach v_settlement in array v_settlements loop
    perform private.sync_settlement_journal(v_settlement, v_actor);
  end loop;
end;
$$;

revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The personal journal
-- ---------------------------------------------------------------------------------------------

-- A personal expense's entry in force (at most one).
create or replace function private.personal_entry_in_force(p_expense_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select j.id
    from public.personal_journal_entries j
   where j.personal_expense_id = p_expense_id
     and j.kind = 'expense'
     and not exists (select 1 from public.personal_journal_entries r where r.reverses_entry_id = j.id)
   order by j.id desc
   limit 1;
$$;

-- A personal entry's postings in canonical form: [{account, amount_paise}] by account.
create or replace function private.personal_entry_postings(p_entry_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_agg(jsonb_build_object('account', p.account, 'amount_paise', p.amount_paise) order by p.account)
    from public.personal_postings p
   where p.entry_id = p_entry_id;
$$;

-- What a personal expense must post: spending debited, wallet credited. Null once deleted.
create or replace function private.personal_expense_postings(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_array(
           jsonb_build_object('account', 'spending', 'amount_paise', e.amount_paise),
           jsonb_build_object('account', 'wallet', 'amount_paise', -e.amount_paise))
    from public.personal_expenses e
   where e.id = p_expense_id and e.status = 'recorded';
$$;

-- Raises PKY15 unless a personal entry adds up to zero with one spending debit and one wallet
-- credit (a reversal: exactly the entry it undoes, negated).
create or replace function private.assert_personal_entry_balanced(p_entry_id bigint)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_entry public.personal_journal_entries;
  v_original public.personal_journal_entries;
  v_count integer;
  v_sum bigint;
begin
  select * into v_entry from public.personal_journal_entries j where j.id = p_entry_id;
  if not found then
    return;
  end if;
  select count(*), coalesce(sum(p.amount_paise), 0) into v_count, v_sum
    from public.personal_postings p where p.entry_id = p_entry_id;
  if v_count <> 2 or v_sum <> 0 then
    raise exception 'Personal journal entry % doesn''t balance.', p_entry_id using errcode = 'PKY15';
  end if;
  if v_entry.kind = 'reversal' then
    select * into v_original from public.personal_journal_entries j where j.id = v_entry.reverses_entry_id;
    if v_original.kind is distinct from 'expense'
       or v_original.personal_expense_id is distinct from v_entry.personal_expense_id
       or private.personal_entry_postings(p_entry_id) is distinct from (
         select jsonb_agg(jsonb_set(x, '{amount_paise}', to_jsonb(-(x ->> 'amount_paise')::bigint)) order by o)
           from jsonb_array_elements(private.personal_entry_postings(v_original.id)) with ordinality as t(x, o)
       ) then
      raise exception 'Personal journal entry % must undo entry % exactly.', p_entry_id, v_entry.reverses_entry_id using errcode = 'PKY15';
    end if;
  elsif not exists (select 1 from public.personal_postings p where p.entry_id = p_entry_id and p.account = 'spending' and p.amount_paise > 0) then
    raise exception 'Personal journal entry % must debit spending.', p_entry_id using errcode = 'PKY15';
  end if;
end;
$$;

-- Raises PKY15 unless a personal expense is posted exactly once, as it stands, while recorded, and
-- not at all once deleted.
create or replace function private.assert_personal_expense_posted(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.personal_expenses;
  v_in_force integer;
  v_entry bigint;
begin
  select * into v_expense from public.personal_expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;
  select count(*) into v_in_force
    from public.personal_journal_entries j
   where j.personal_expense_id = p_expense_id and j.kind = 'expense'
     and not exists (select 1 from public.personal_journal_entries r where r.reverses_entry_id = j.id);
  v_entry := private.personal_entry_in_force(p_expense_id);
  if v_expense.status = 'recorded' then
    if v_in_force <> 1
       or private.personal_entry_postings(v_entry) is distinct from private.personal_expense_postings(p_expense_id)
       or (select j.entry_date from public.personal_journal_entries j where j.id = v_entry) <> v_expense.expense_date then
      raise exception 'Your ledger must show “%” exactly as it is.', v_expense.title using errcode = 'PKY15';
    end if;
  elsif v_in_force <> 0 then
    raise exception '“%” was deleted, so it can''t be in your ledger.', v_expense.title using errcode = 'PKY15';
  end if;
end;
$$;

-- Brings a personal expense's entry in line with it: reversed if it changed or was deleted, and
-- posted again as it stands while recorded. Returns whether anything was posted.
create or replace function private.sync_personal_expense_journal(p_expense_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.personal_expenses;
  v_current public.personal_journal_entries;
  v_wanted jsonb;
  v_id bigint;
  v_previous text := coalesce(current_setting('pocky.posting', true), '');
begin
  select * into v_expense from public.personal_expenses e where e.id = p_expense_id for update;
  if not found then
    return false;
  end if;
  select * into v_current from public.personal_journal_entries j where j.id = private.personal_entry_in_force(p_expense_id);
  v_wanted := private.personal_expense_postings(p_expense_id);
  if (v_current.id is null and v_wanted is null)
     or (v_current.id is not null and v_wanted is not null
         and private.personal_entry_postings(v_current.id) = v_wanted
         and v_current.entry_date = v_expense.expense_date) then
    return false;
  end if;

  perform set_config('pocky.posting', 'on', true);
  if v_current.id is not null then
    insert into public.personal_journal_entries (user_id, kind, personal_expense_id, reverses_entry_id, description, entry_date)
    values (v_current.user_id, 'reversal', p_expense_id, v_current.id, v_current.description, v_current.entry_date)
    returning id into v_id;
    insert into public.personal_postings (entry_id, user_id, account, amount_paise)
    select v_id, p.user_id, p.account, -p.amount_paise from public.personal_postings p where p.entry_id = v_current.id order by p.id;
    perform private.assert_personal_entry_balanced(v_id);
  end if;
  if v_wanted is not null then
    insert into public.personal_journal_entries (user_id, kind, personal_expense_id, description, entry_date)
    values (v_expense.user_id, 'expense', p_expense_id, v_expense.title, v_expense.expense_date)
    returning id into v_id;
    insert into public.personal_postings (entry_id, user_id, account, amount_paise)
    values (v_id, v_expense.user_id, 'spending', v_expense.amount_paise),
           (v_id, v_expense.user_id, 'wallet', -v_expense.amount_paise);
    perform private.assert_personal_entry_balanced(v_id);
  end if;
  perform private.assert_personal_expense_posted(p_expense_id);
  perform set_config('pocky.posting', v_previous, true);
  return true;
end;
$$;

create or replace function private.personal_expenses_sync_ledger()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.sync_personal_expense_journal(new.id);
  return null;
end;
$$;

create constraint trigger personal_expenses_ledger
  after insert or update on public.personal_expenses
  deferrable initially deferred
  for each row execute function private.personal_expenses_sync_ledger();

create or replace function private.personal_journal_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_entry_id bigint;
begin
  v_entry_id := (to_jsonb(new) ->> case when tg_table_name = 'personal_postings' then 'entry_id' else 'id' end)::bigint;
  perform private.assert_personal_entry_balanced(v_entry_id);
  perform private.assert_personal_expense_posted(
    (select j.personal_expense_id from public.personal_journal_entries j where j.id = v_entry_id));
  return null;
end;
$$;

create constraint trigger personal_journal_entries_balanced
  after insert on public.personal_journal_entries
  deferrable initially deferred
  for each row when (coalesce(current_setting('pocky.posting', true), '') <> 'on')
  execute function private.personal_journal_check();
create constraint trigger personal_postings_balanced
  after insert on public.personal_postings
  deferrable initially deferred
  for each row when (coalesce(current_setting('pocky.posting', true), '') <> 'on')
  execute function private.personal_journal_check();

revoke all on function private.personal_entry_in_force(uuid) from public, anon, authenticated;
revoke all on function private.personal_entry_postings(bigint) from public, anon, authenticated;
revoke all on function private.personal_expense_postings(uuid) from public, anon, authenticated;
revoke all on function private.assert_personal_entry_balanced(bigint) from public, anon, authenticated;
revoke all on function private.assert_personal_expense_posted(uuid) from public, anon, authenticated;
revoke all on function private.sync_personal_expense_journal(uuid) from public, anon, authenticated;
revoke all on function private.personal_expenses_sync_ledger() from public, anon, authenticated;
revoke all on function private.personal_journal_check() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: personal expenses
--
-- Error codes: 42501 not signed in, or not your expense · 22023 a value is invalid (the message
-- says which) · PKY18 the expense was deleted.
-- ---------------------------------------------------------------------------------------------

-- Saves a personal expense and posts it to your books; returns its id. With p_expense_id null it
-- adds one (idempotent per p_request_id); otherwise it changes yours, and the change is posted as
-- a reversal of the old entry and a new one (only if its amount or date changed).
create or replace function public.save_personal_expense(
  p_expense_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_amount_paise bigint,
  p_expense_date date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_expense public.personal_expenses;
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save an expense.' using errcode = '42501';
  end if;
  if p_expense_id is null then
    if p_request_id is null then
      raise exception 'A request id is required.' using errcode = '22023';
    end if;
    select e.id into v_id from public.personal_expenses e where e.user_id = v_user and e.creation_request_id = p_request_id;
    if found then
      return v_id;
    end if;
  end if;

  if v_title is null or char_length(v_title) > 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Give the expense a title of up to 60 characters.' using errcode = '22023';
  end if;
  if v_description is not null and char_length(v_description) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_category is null or p_category not in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other') then
    raise exception 'Pick a category.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;

  if p_expense_id is null then
    insert into public.personal_expenses (user_id, title, description, category, amount_paise, expense_date, creation_request_id)
    values (v_user, v_title, v_description, p_category, p_amount_paise, p_expense_date, p_request_id)
    on conflict (user_id, creation_request_id) do nothing
    returning id into v_id;
    if v_id is null then -- the same request, sent twice at the same moment
      select e.id into v_id from public.personal_expenses e where e.user_id = v_user and e.creation_request_id = p_request_id;
      return v_id;
    end if;
  else
    select * into v_expense from public.personal_expenses e where e.id = p_expense_id for update;
    if not found or v_expense.user_id <> v_user then
      raise exception 'You can only change your own expenses.' using errcode = '42501';
    end if;
    if v_expense.status = 'deleted' then
      raise exception 'This expense was deleted.' using errcode = 'PKY18';
    end if;
    update public.personal_expenses
       set title = v_title, description = v_description, category = p_category,
           amount_paise = p_amount_paise, expense_date = p_expense_date
     where id = p_expense_id;
    v_id := p_expense_id;
  end if;

  perform private.sync_personal_expense_journal(v_id);
  return v_id;
end;
$$;

-- Deletes one of your personal expenses: it is marked deleted and its entry reversed. Deleting it
-- again does nothing.
create or replace function public.delete_personal_expense(p_expense_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expense public.personal_expenses;
begin
  if v_user is null then
    raise exception 'Sign in to delete an expense.' using errcode = '42501';
  end if;
  select * into v_expense from public.personal_expenses e where e.id = p_expense_id for update;
  if not found or v_expense.user_id <> v_user then
    raise exception 'You can only delete your own expenses.' using errcode = '42501';
  end if;
  if v_expense.status = 'deleted' then
    return;
  end if;
  update public.personal_expenses set status = 'deleted', deleted_at = now() where id = p_expense_id;
  perform private.sync_personal_expense_journal(p_expense_id);
end;
$$;

revoke all on function public.save_personal_expense(uuid, uuid, text, text, text, bigint, date) from public, anon;
grant execute on function public.save_personal_expense(uuid, uuid, text, text, text, bigint, date) to authenticated;
revoke all on function public.delete_personal_expense(uuid) from public, anon;
grant execute on function public.delete_personal_expense(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: payments to settle up
--
-- Error codes: 42501 not signed in, not a member, or not your payment to confirm, decline or
-- cancel · 22023 a value is invalid · PKY03 the group is archived · PKY14 someone isn't in the
-- group · PKY18 the payment isn't pending any more.
-- ---------------------------------------------------------------------------------------------

-- How a membership is named in a feed card: through user_id (their current name) or, for someone
-- invited by phone, the name they were invited under or their masked number.
create or replace function private.member_card(p_member_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
           'member_id', m.id,
           'user_id', m.user_id,
           'name', case when m.user_id is null then coalesce(m.invited_name, private.mask_phone(m.phone)) end))
    from public.group_members m
   where m.id = p_member_id;
$$;

revoke all on function private.member_card(uuid) from public, anon, authenticated;

-- Records a payment you made or received in a group, and returns its id. Recorded by whoever
-- received it, it is confirmed and posted at once; recorded by whoever paid, it waits for them to
-- confirm it. Idempotent per p_request_id.
create or replace function public.record_settlement(
  p_group_id uuid,
  p_request_id uuid,
  p_from_member uuid,
  p_to_member uuid,
  p_amount_paise bigint,
  p_settled_on date,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_group public.groups;
  v_me public.group_members;
  v_other uuid;
  v_note text := private.clean_message(p_note);
  v_status text;
  v_id uuid;
begin
  if v_user is null then
    raise exception 'Sign in to record a payment.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select s.id into v_id from public.settlements s where s.recorded_by = v_user and s.creation_request_id = p_request_id;
  if found then
    return v_id;
  end if;

  -- Members can't be removed, and the group can't be archived, while the payment is written.
  select * into v_group from public.groups g where g.id = p_group_id for share;
  select * into v_me from public.group_members m where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active';
  if v_group.id is null or v_me.id is null then
    raise exception 'Only members can record payments in this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before recording payments.' using errcode = 'PKY03';
  end if;

  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_settled_on is null or p_settled_on < date '2000-01-01' or p_settled_on > current_date + 1 then
    raise exception 'Pick the date of the payment (not in the future).' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_from_member is null or p_to_member is null or p_from_member = p_to_member then
    raise exception 'Choose who paid and who was paid: two different people.' using errcode = '22023';
  end if;
  if v_me.id <> p_from_member and v_me.id <> p_to_member then
    raise exception 'You can only record a payment you made or received.' using errcode = '42501';
  end if;
  perform 1 from public.group_members m where m.group_id = p_group_id and m.id in (p_from_member, p_to_member) for share;
  if not exists (select 1 from public.group_members m where m.id = p_from_member and m.group_id = p_group_id and m.status in ('active', 'pending')) then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;
  if not exists (select 1 from public.group_members m where m.id = p_to_member and m.group_id = p_group_id and m.status in ('active', 'pending')) then
    raise exception 'Whoever was paid must be in the group.' using errcode = 'PKY14';
  end if;

  v_status := case when v_me.id = p_to_member then 'confirmed' else 'pending' end;
  insert into public.settlements (group_id, from_member_id, to_member_id, amount_paise, settled_on, note, status,
                                  recorded_by, creation_request_id, resolved_at, resolved_by)
  values (p_group_id, p_from_member, p_to_member, p_amount_paise, p_settled_on, v_note, v_status,
          v_user, p_request_id,
          case when v_status = 'confirmed' then now() end, case when v_status = 'confirmed' then v_user end)
  on conflict (recorded_by, creation_request_id) do nothing
  returning id into v_id;
  if v_id is null then -- the same request, sent twice at the same moment
    select s.id into v_id from public.settlements s where s.recorded_by = v_user and s.creation_request_id = p_request_id;
    return v_id;
  end if;

  perform private.sync_settlement_journal(v_id, v_user);

  -- The feed card names the other person.
  v_other := case when v_me.id = p_from_member then p_to_member else p_from_member end;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, v_user, 'payment_recorded', private.member_card(v_other) || jsonb_build_object(
    'settlement_id', v_id,
    'amount_paise', p_amount_paise,
    'direction', case when v_me.id = p_from_member then 'paid' else 'received' end,
    'status', v_status));
  return v_id;
end;
$$;

-- Whoever received a pending payment confirms it: it is posted to the books.
create or replace function public.confirm_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_settlement public.settlements;
  v_group public.groups;
begin
  select * into v_settlement from public.settlements s where s.id = p_settlement_id for update;
  if not found or v_user is null
     or not exists (select 1 from public.group_members m where m.id = v_settlement.to_member_id and m.user_id = v_user and m.status = 'active') then
    raise exception 'Only whoever was paid can confirm a payment.' using errcode = '42501';
  end if;
  select * into v_group from public.groups g where g.id = v_settlement.group_id for share;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before confirming payments.' using errcode = 'PKY03';
  end if;
  if v_settlement.status <> 'pending' then
    raise exception 'This payment has already been %.', v_settlement.status using errcode = 'PKY18';
  end if;
  update public.settlements set status = 'confirmed', resolved_at = now(), resolved_by = v_user where id = p_settlement_id;
  perform private.sync_settlement_journal(p_settlement_id, v_user);

  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_settlement.group_id, v_user, 'settlement_completed', private.member_card(v_settlement.from_member_id) || jsonb_build_object(
    'settlement_id', p_settlement_id,
    'amount_paise', v_settlement.amount_paise));
end;
$$;

-- Whoever received a pending payment says it never arrived: it is never posted.
create or replace function public.decline_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_settlement public.settlements;
begin
  select * into v_settlement from public.settlements s where s.id = p_settlement_id for update;
  if not found or v_user is null
     or not exists (select 1 from public.group_members m where m.id = v_settlement.to_member_id and m.user_id = v_user and m.status = 'active') then
    raise exception 'Only whoever was paid can decline a payment.' using errcode = '42501';
  end if;
  if (select g.status from public.groups g where g.id = v_settlement.group_id) = 'archived' then
    raise exception 'This group is archived. Restore it before changing payments.' using errcode = 'PKY03';
  end if;
  if v_settlement.status <> 'pending' then
    raise exception 'This payment has already been %.', v_settlement.status using errcode = 'PKY18';
  end if;
  update public.settlements set status = 'declined', resolved_at = now(), resolved_by = v_user where id = p_settlement_id;
end;
$$;

-- Whoever recorded a pending payment withdraws it.
create or replace function public.cancel_settlement(p_settlement_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_settlement public.settlements;
begin
  select * into v_settlement from public.settlements s where s.id = p_settlement_id for update;
  if not found or v_user is null or v_settlement.recorded_by is distinct from v_user
     or not exists (select 1 from public.group_members m where m.group_id = v_settlement.group_id and m.user_id = v_user and m.status = 'active') then
    raise exception 'Only whoever recorded a payment can cancel it.' using errcode = '42501';
  end if;
  if (select g.status from public.groups g where g.id = v_settlement.group_id) = 'archived' then
    raise exception 'This group is archived. Restore it before changing payments.' using errcode = 'PKY03';
  end if;
  if v_settlement.status <> 'pending' then
    raise exception 'This payment has already been %.', v_settlement.status using errcode = 'PKY18';
  end if;
  update public.settlements set status = 'cancelled', resolved_at = now(), resolved_by = v_user where id = p_settlement_id;
end;
$$;

revoke all on function public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text) from public, anon;
grant execute on function public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text) to authenticated;
revoke all on function public.confirm_settlement(uuid) from public, anon;
grant execute on function public.confirm_settlement(uuid) to authenticated;
revoke all on function public.decline_settlement(uuid) from public, anon;
grant execute on function public.decline_settlement(uuid) to authenticated;
revoke all on function public.cancel_settlement(uuid) from public, anon;
grant execute on function public.cancel_settlement(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: refunds (server only)
--
-- Saves a refund of an approved expense with the parts the record-expense-refund Edge Function
-- worked out (splitRefund, in the expense splitting engine), posts it, and returns its id.
--   p_shares  [{ "member_id": "<uuid>", "amount_paise": 10000 }, …]: who it is for and how much
--             comes off each one's share; together exactly p_amount_paise.
-- Idempotent per (p_user_id, p_request_id).
--
-- Error codes: 42501 not a member · 22023 invalid · PKY03 archived · PKY14 the receiver isn't in
-- the group · PKY15 the parts don't add up · PKY17 more than is left to refund · PKY18 the expense
-- isn't approved.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_expense_refund(
  p_user_id uuid,
  p_group_id uuid,
  p_expense_id uuid,
  p_request_id uuid,
  p_received_by uuid,
  p_amount_paise bigint,
  p_refund_date date,
  p_note text,
  p_shares jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_expense public.expenses;
  v_note text := private.clean_message(p_note);
  v_share jsonb;
  v_member uuid;
  v_num numeric;
  v_members uuid[] := '{}';
  v_total bigint := 0;
  v_rows jsonb := '[]'::jsonb;
  v_id uuid;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to record a refund.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select r.id into v_id from public.expense_refunds r where r.recorded_by = p_user_id and r.creation_request_id = p_request_id;
  if found then
    return v_id;
  end if;

  select * into v_group from public.groups g where g.id = p_group_id for share;
  if not found or not exists (
    select 1 from public.group_members m where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active'
  ) then
    raise exception 'Only members can record refunds in this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before recording refunds.' using errcode = 'PKY03';
  end if;
  -- One refund at a time per expense, so two can't both take what's left.
  select * into v_expense from public.expenses e where e.id = p_expense_id and e.group_id = p_group_id for update;
  if not found then
    raise exception 'Choose an expense of this group.' using errcode = '22023';
  end if;
  if v_expense.status <> 'approved' then
    raise exception 'Only approved expenses can be refunded.' using errcode = 'PKY18';
  end if;

  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'The refund must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_refund_date is null or p_refund_date < v_expense.expense_date or p_refund_date > current_date + 1 then
    raise exception 'Pick the date of the refund: not before the expense, and not in the future.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  perform 1 from public.group_members m where m.id = p_received_by and m.group_id = p_group_id for share;
  if not exists (select 1 from public.group_members m where m.id = p_received_by and m.group_id = p_group_id and m.status in ('active', 'pending')) then
    raise exception 'Whoever got the refund must be in the group.' using errcode = 'PKY14';
  end if;

  if p_shares is null or jsonb_typeof(p_shares) <> 'array' or jsonb_array_length(p_shares) not between 1 and 100 then
    raise exception 'Say who the refund is for.' using errcode = '22023';
  end if;
  for v_share in select t.value from jsonb_array_elements(p_shares) as t loop
    v_member := case when jsonb_typeof(v_share) = 'object' then private.try_uuid(v_share ->> 'member_id') end;
    v_num := case when jsonb_typeof(v_share) = 'object' then private.jsonb_whole_number(v_share -> 'amount_paise') end;
    if v_member is null or v_member = any (v_members) then
      raise exception 'Everyone the refund is for must be listed once.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.expense_participants p where p.expense_id = p_expense_id and p.member_id = v_member) then
      raise exception 'A refund can only be for people in the expense.' using errcode = '22023';
    end if;
    if v_num is null or v_num not between 1 and 10000000000 then
      raise exception 'Every part of the refund must be a whole number of paise above zero.' using errcode = '22023';
    end if;
    v_members := v_members || v_member;
    v_total := v_total + v_num::bigint;
    v_rows := v_rows || jsonb_build_object('member_id', v_member, 'amount', v_num::bigint);
  end loop;
  if v_total <> p_amount_paise then
    raise exception 'The parts of the refund must add up to it.' using errcode = 'PKY15';
  end if;

  insert into public.expense_refunds (expense_id, group_id, received_by, amount_paise, refund_date, note, recorded_by, creation_request_id)
  values (p_expense_id, p_group_id, p_received_by, p_amount_paise, p_refund_date, v_note, p_user_id, p_request_id)
  on conflict (recorded_by, creation_request_id) do nothing
  returning id into v_id;
  if v_id is null then -- the same request, sent twice at the same moment
    select r.id into v_id from public.expense_refunds r where r.recorded_by = p_user_id and r.creation_request_id = p_request_id;
    return v_id;
  end if;
  insert into public.expense_refund_shares (refund_id, expense_id, group_id, member_id, amount_paise)
  select v_id, p_expense_id, p_group_id, r.member_id, r.amount
    from jsonb_to_recordset(v_rows) as r(member_id uuid, amount bigint);

  -- Nobody gets back more than their share, and the expense no more than it cost (PKY17).
  perform private.assert_refunds_consistent(p_expense_id);
  perform private.sync_refund_journal(v_id, p_user_id);

  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, p_user_id, 'expense_refunded', private.member_card(p_received_by) || jsonb_build_object(
    'expense_id', p_expense_id,
    'refund_id', v_id,
    'title', v_expense.title,
    'category', v_expense.category,
    'amount_paise', p_amount_paise,
    'people_count', cardinality(v_members)));
  return v_id;
end;
$$;

revoke all on function public.save_expense_refund(uuid, uuid, uuid, uuid, uuid, bigint, date, text, jsonb) from public, anon, authenticated;
grant execute on function public.save_expense_refund(uuid, uuid, uuid, uuid, uuid, bigint, date, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- list_my_groups: the same columns; spending and what you paid are now net of refunds.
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
         (select coalesce(sum(p.amount_paise), 0)::bigint from public.postings p
           where p.group_id = g.id and p.kind in ('paid', 'refund_received')),
         (select coalesce(sum(p.amount_paise), 0)::bigint
            from public.accounts a join public.postings p on p.account_id = a.id
           where a.member_id = me.id and p.kind in ('paid', 'refund_received')),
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
-- Reading the books: the JSON shapes shared by get_group_ledger and get_personal_ledger
-- ---------------------------------------------------------------------------------------------

-- A membership: { member_id, group_id, user_id, name, avatar_emoji, avatar_url, status }.
create or replace function private.ledger_member_json(p_member_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'member_id', m.id,
           'group_id', m.group_id,
           'user_id', m.user_id,
           'name', coalesce(p.full_name, m.invited_name, private.mask_phone(m.phone)),
           'avatar_emoji', p.avatar_emoji,
           'avatar_url', p.avatar_url,
           'status', m.status)
    from public.group_members m
    left join public.profiles p on p.id = m.user_id
   where m.id = p_member_id;
$$;

-- An expense with everything its shares were worked out from.
create or replace function private.ledger_expense_json(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', e.id,
           'group_id', e.group_id,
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
    from public.expenses e
    left join public.profiles creator on creator.id = e.created_by
   where e.id = p_expense_id;
$$;

-- A refund and who it is for.
create or replace function private.ledger_refund_json(p_refund_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', r.id,
           'group_id', r.group_id,
           'expense_id', r.expense_id,
           'received_by', r.received_by,
           'amount_paise', r.amount_paise,
           'refund_date', r.refund_date,
           'note', r.note,
           'recorded_by', r.recorded_by,
           'recorded_by_name', rec.full_name,
           'created_at', r.created_at,
           'shares', coalesce((
             select jsonb_agg(jsonb_build_object('member_id', s.member_id, 'amount_paise', s.amount_paise)
                              order by coalesce(ep.position, 1000), s.member_id)
               from public.expense_refund_shares s
               left join public.expense_participants ep on ep.expense_id = s.expense_id and ep.member_id = s.member_id
              where s.refund_id = r.id
           ), '[]'::jsonb))
    from public.expense_refunds r
    left join public.profiles rec on rec.id = r.recorded_by
   where r.id = p_refund_id;
$$;

-- A payment.
create or replace function private.ledger_settlement_json(p_settlement_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', s.id,
           'group_id', s.group_id,
           'from_member_id', s.from_member_id,
           'to_member_id', s.to_member_id,
           'amount_paise', s.amount_paise,
           'settled_on', s.settled_on,
           'note', s.note,
           'status', s.status,
           'recorded_by', s.recorded_by,
           'recorded_by_name', rec.full_name,
           'created_at', s.created_at,
           'resolved_at', s.resolved_at,
           'resolved_by', s.resolved_by,
           'resolved_by_name', res.full_name)
    from public.settlements s
    left join public.profiles rec on rec.id = s.recorded_by
    left join public.profiles res on res.id = s.resolved_by
   where s.id = p_settlement_id;
$$;

-- A journal entry with its postings.
create or replace function private.ledger_entry_json(p_entry_id bigint)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', j.id,
           'group_id', j.group_id,
           'kind', j.kind,
           'expense_id', j.expense_id,
           'settlement_id', j.settlement_id,
           'refund_id', j.refund_id,
           'reverses_entry_id', j.reverses_entry_id,
           'description', j.description,
           'entry_date', j.entry_date,
           'posted_at', j.posted_at,
           'postings', coalesce((
             select jsonb_agg(jsonb_build_object('member_id', a.member_id, 'kind', po.kind, 'amount_paise', po.amount_paise)
                              order by po.id)
               from public.postings po
               join public.accounts a on a.id = po.account_id
              where po.entry_id = j.id
           ), '[]'::jsonb))
    from public.journal_entries j
   where j.id = p_entry_id;
$$;

revoke all on function private.ledger_member_json(uuid) from public, anon, authenticated;
revoke all on function private.ledger_expense_json(uuid) from public, anon, authenticated;
revoke all on function private.ledger_refund_json(uuid) from public, anon, authenticated;
revoke all on function private.ledger_settlement_json(uuid) from public, anon, authenticated;
revoke all on function private.ledger_entry_json(bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: a group's ledger (Phase 5A), now with its payments and refunds
--
--   members      every membership in the books, an expense or a payment, and everyone current or invited
--   expenses     every expense, approved and pending, newest first
--   settlements  every payment (pending, confirmed, declined, cancelled), newest first
--   refunds      every refund, with who it is for, newest first
--   entries      the journal, in the order it was posted, each entry with its postings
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
      select jsonb_agg(private.ledger_member_json(m.id) - 'group_id'
             order by case m.status when 'active' then 0 when 'pending' then 1 else 2 end,
                      coalesce(m.joined_at, m.added_at), m.id)
        from public.group_members m
       where m.group_id = p_group_id
         and (m.status in ('active', 'pending')
              or exists (select 1 from public.accounts a where a.member_id = m.id)
              or exists (select 1 from public.expenses e where e.paid_by = m.id)
              or exists (select 1 from public.expense_participants ep where ep.member_id = m.id)
              or exists (select 1 from public.settlements s where m.id in (s.from_member_id, s.to_member_id))
              or exists (select 1 from public.expense_refunds r where r.received_by = m.id))
    ), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(private.ledger_expense_json(e.id) - 'group_id' order by e.expense_date desc, e.created_at desc, e.id)
        from public.expenses e
       where e.group_id = p_group_id
    ), '[]'::jsonb),
    'settlements', coalesce((
      select jsonb_agg(private.ledger_settlement_json(s.id) - 'group_id' order by s.settled_on desc, s.created_at desc, s.id)
        from public.settlements s
       where s.group_id = p_group_id
    ), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(private.ledger_refund_json(r.id) - 'group_id' order by r.refund_date desc, r.created_at desc, r.id)
        from public.expense_refunds r
       where r.group_id = p_group_id
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(private.ledger_entry_json(j.id) - 'group_id' order by j.id)
        from public.journal_entries j
       where j.group_id = p_group_id
    ), '[]'::jsonb)
  )
  where p_group_id in (select private.my_group_ids());
$$;

revoke all on function public.get_group_ledger(uuid) from public, anon;
grant execute on function public.get_group_ledger(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: your personal ledger
--
-- Everything the app needs to build the signed-in person's ledger (null when signed out):
--
--   groups             every group you are or were in (that still exists): { group_id, member_id,
--                      membership_status, name, emoji, theme, group_status }
--   members            everyone named below: { member_id, group_id, user_id, name, … }
--   entries            every group journal entry with a posting on one of your accounts (reversals
--                      included), with all of its postings, in the order posted
--   expenses           every group expense you paid for or are in, approved and pending
--   refunds            every refund of those expenses, or received by you
--   settlements        every payment you made or received (any status)
--   personal_expenses  your own expenses (deleted ones too, marked)
--   personal_entries   your personal journal, in the order posted, each entry with its postings
--
-- Nothing is added up here: the app works every figure out from the postings, so each one traces
-- back to its entries. Your balance in a group is the sum of your postings in it
-- (private.member_balance_paise, which the integration tests compare).
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_personal_ledger()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with mine as (
    select m.id, m.group_id, m.status
      from public.group_members m
     where m.user_id = (select auth.uid())
       and m.status in ('active', 'left', 'removed')
  ),
  my_entries as (
    select distinct p.entry_id as id
      from public.postings p
      join public.accounts a on a.id = p.account_id
      join mine on mine.id = a.member_id
  ),
  my_expenses as (
    select e.id from public.expenses e join mine on mine.id = e.paid_by
    union
    select ep.expense_id from public.expense_participants ep join mine on mine.id = ep.member_id
  ),
  my_refunds as (
    select r.id from public.expense_refunds r where r.expense_id in (select id from my_expenses)
    union
    select r.id from public.expense_refunds r join mine on mine.id = r.received_by
  ),
  my_settlements as (
    select s.id from public.settlements s join mine on mine.id in (s.from_member_id, s.to_member_id)
  ),
  people as (
    select mine.id from mine
    union select e.paid_by from public.expenses e where e.id in (select id from my_expenses)
    union select ep.member_id from public.expense_participants ep where ep.expense_id in (select id from my_expenses)
    union select r.received_by from public.expense_refunds r where r.id in (select id from my_refunds)
    union select s.member_id from public.expense_refund_shares s where s.refund_id in (select id from my_refunds)
    union select s.from_member_id from public.settlements s where s.id in (select id from my_settlements)
    union select s.to_member_id from public.settlements s where s.id in (select id from my_settlements)
    union select a.member_id from public.postings p join public.accounts a on a.id = p.account_id
           where p.entry_id in (select id from my_entries)
  )
  select jsonb_build_object(
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group_id', g.id,
               'member_id', mine.id,
               'membership_status', mine.status,
               'name', g.name,
               'emoji', g.emoji,
               'theme', g.theme,
               'group_status', g.status)
             order by g.name, g.id)
        from mine join public.groups g on g.id = mine.group_id
    ), '[]'::jsonb),
    'members', coalesce((
      select jsonb_agg(private.ledger_member_json(people.id) order by people.id) from people
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(private.ledger_entry_json(my_entries.id) order by my_entries.id) from my_entries
    ), '[]'::jsonb),
    'expenses', coalesce((
      select jsonb_agg(private.ledger_expense_json(e.id) order by e.expense_date desc, e.created_at desc, e.id)
        from public.expenses e where e.id in (select id from my_expenses)
    ), '[]'::jsonb),
    'refunds', coalesce((
      select jsonb_agg(private.ledger_refund_json(r.id) order by r.refund_date desc, r.created_at desc, r.id)
        from public.expense_refunds r where r.id in (select id from my_refunds)
    ), '[]'::jsonb),
    'settlements', coalesce((
      select jsonb_agg(private.ledger_settlement_json(s.id) order by s.settled_on desc, s.created_at desc, s.id)
        from public.settlements s where s.id in (select id from my_settlements)
    ), '[]'::jsonb),
    'personal_expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', e.id,
               'title', e.title,
               'description', e.description,
               'category', e.category,
               'amount_paise', e.amount_paise,
               'expense_date', e.expense_date,
               'status', e.status,
               'created_at', e.created_at,
               'updated_at', e.updated_at,
               'deleted_at', e.deleted_at)
             order by e.expense_date desc, e.created_at desc, e.id)
        from public.personal_expenses e
       where e.user_id = (select auth.uid())
    ), '[]'::jsonb),
    'personal_entries', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', j.id,
               'kind', j.kind,
               'personal_expense_id', j.personal_expense_id,
               'reverses_entry_id', j.reverses_entry_id,
               'description', j.description,
               'entry_date', j.entry_date,
               'posted_at', j.posted_at,
               'postings', coalesce((
                 select jsonb_agg(jsonb_build_object('account', p.account, 'amount_paise', p.amount_paise) order by p.id)
                   from public.personal_postings p where p.entry_id = j.id
               ), '[]'::jsonb))
             order by j.id)
        from public.personal_journal_entries j
       where j.user_id = (select auth.uid())
    ), '[]'::jsonb)
  )
  where (select auth.uid()) is not null;
$$;

revoke all on function public.get_personal_ledger() from public, anon;
grant execute on function public.get_personal_ledger() to authenticated;
