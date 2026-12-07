-- Pocky · Phase 4A · Group expenses: creating shared expenses
--
-- Members add expenses to a group. Each expense records who paid, who took part and how much of
-- it is each person's share, in one of two ways:
--
--   SPLIT  the total is divided equally between the selected participants.
--   DUTCH  the bill is entered item by item. Each item is shared by the participants who had it:
--          equally between them, or (for items with a quantity above one) by how many units each
--          person had.
--
--   public.expenses                one row per expense: title, total, category, date, payer, method
--   public.expense_participants    who is in the expense and their share (integer paise)
--   public.expense_items           DUTCH only: the bill's items (name, unit price, quantity)
--   public.expense_item_consumers  DUTCH only: who had each item, their units and their share
--   public.expense_versions        append-only history: a full snapshot of each version
--
-- Money is integer paise throughout; nothing is ever computed in floating point.
--
-- People are memberships (group_members.id), not users, so someone invited by phone who hasn't
-- joined yet can pay or take part. Composite foreign keys tie every participant, payer and item
-- row to a membership of the expense's own group. When an invited person joins on another
-- membership they already had, their expense rows move to it (private.move_member_expenses).
--
-- Expenses are created only through public.create_group_expense, in one transaction. The
-- database computes every share itself from the participants and items it is given, so the
-- stored allocation is always the one described here, whatever the client sent. Deferred
-- constraint triggers check at commit that every expense adds up exactly (shares = total;
-- for DUTCH, items = total and each item is shared out in full), whichever path wrote it.
--
-- Rounding: when an amount doesn't divide equally, the leftover paise go one each to the people
-- who have received the fewest leftover paise in this expense so far, then in participant order.
-- For SPLIT that is simply the first people in the list. src/lib/expenses.ts implements the same
-- rule for the live preview; tests check that both give identical results.
--
-- Not in this phase: editing or deleting expenses, balances, settlements. Balances still come
-- from private.member_balance_paise(), which returns 0 until the ledger phase replaces it.
--
-- Error codes added (see also the earlier group migrations):
--   PKY14  the payer or a participant isn't in the group (any more)
--   PKY15  the amounts don't add up (shares, items and total disagree)

-- ---------------------------------------------------------------------------------------------
-- group_members: (id, group_id) as a key, so expense rows can point at a membership of their
-- own group.
-- ---------------------------------------------------------------------------------------------
alter table public.group_members add constraint group_members_id_group_key unique (id, group_id);

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  -- Who added it. Kept as null if they later delete their account.
  created_by uuid references public.profiles (id) on delete set null,
  -- Who actually paid: a membership of this group. Need not be a participant or the creator.
  paid_by uuid not null,
  title text not null,
  description text,
  total_amount_paise bigint not null,
  category text not null,
  expense_date date not null,
  split_type text not null,
  -- Idempotency key sent by the client: a retried or double-clicked save returns the same expense.
  creation_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint expenses_id_group_key unique (id, group_id),
  -- Checked at commit: deleting a group removes its memberships and its expenses in one go, and
  -- only at the end is it clear that nothing points at a deleted membership.
  constraint expenses_payer_in_group foreign key (paid_by, group_id) references public.group_members (id, group_id)
    deferrable initially deferred,
  constraint expenses_title_valid check (
    title = btrim(title) and char_length(title) between 1 and 60 and title !~ '[[:cntrl:]]'
  ),
  -- Optional note; trimmed; line breaks allowed, other control characters not.
  constraint expenses_description_valid check (
    description is null
    or (
      description = btrim(description, E' \n')
      and char_length(description) between 1 and 500
      and replace(description, E'\n', '') !~ '[[:cntrl:]]'
    )
  ),
  -- ₹0.01 to ₹10 crore.
  constraint expenses_total_valid check (total_amount_paise between 1 and 10000000000),
  constraint expenses_category_valid check (
    category in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other')
  ),
  constraint expenses_date_valid check (expense_date >= date '2000-01-01'),
  constraint expenses_split_type_valid check (split_type in ('SPLIT', 'DUTCH')),
  constraint expenses_creation_request_unique unique (created_by, creation_request_id)
);

comment on table public.expenses is
  'A shared expense in a group. Readable by the group''s active members; created via public.create_group_expense().';
comment on column public.expenses.paid_by is 'The membership (group_members.id) of whoever paid. May differ from the creator and the participants.';
comment on column public.expenses.split_type is 'SPLIT: equal shares between the participants · DUTCH: item by item.';
comment on column public.expenses.creation_request_id is
  'Client-generated idempotency key for create_group_expense(). Not readable by clients.';

create index expenses_by_group on public.expenses (group_id, expense_date desc, created_at desc);
create index expenses_by_payer on public.expenses (paid_by);

create table public.expense_participants (
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- Order in the split (1-based): the order leftover paise are given in.
  position smallint not null,
  -- This person's part of the expense, in paise. Always at least one paisa.
  share_paise bigint not null,
  primary key (expense_id, member_id),
  constraint expense_participants_position_unique unique (expense_id, position),
  constraint expense_participants_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_participants_member_in_group foreign key (member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint expense_participants_position_valid check (position between 1 and 100),
  constraint expense_participants_share_positive check (share_paise > 0)
);

comment on table public.expense_participants is
  'Who takes part in an expense and their share. The shares add up to the expense''s total.';

create index expense_participants_by_member on public.expense_participants (member_id);

create table public.expense_items (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  -- Order on the bill (1-based).
  position smallint not null,
  name text not null,
  unit_price_paise bigint not null,
  quantity integer not null,
  amount_paise bigint generated always as (unit_price_paise * quantity) stored,
  -- equal: its consumers share it equally · units: each consumer pays for the units they had.
  split_method text not null default 'equal',
  constraint expense_items_position_unique unique (expense_id, position),
  constraint expense_items_id_expense_key unique (id, expense_id),
  constraint expense_items_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_items_position_valid check (position between 1 and 100),
  constraint expense_items_name_valid check (
    name = btrim(name) and char_length(name) between 1 and 60 and name !~ '[[:cntrl:]]'
  ),
  constraint expense_items_unit_price_valid check (unit_price_paise between 1 and 10000000000),
  constraint expense_items_quantity_valid check (quantity between 1 and 999),
  constraint expense_items_split_method_valid check (split_method in ('equal', 'units'))
);

comment on table public.expense_items is
  'The items of a DUTCH expense. amount_paise = unit_price_paise × quantity; the items add up to the expense''s total.';

create table public.expense_item_consumers (
  item_id uuid not null,
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- How many of the item's units they had (split_method 'units'); null when shared equally.
  units integer,
  share_paise bigint not null,
  primary key (item_id, member_id),
  constraint expense_item_consumers_item foreign key (item_id, expense_id)
    references public.expense_items (id, expense_id) on delete cascade,
  constraint expense_item_consumers_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  -- Only the expense's participants can have its items.
  constraint expense_item_consumers_participant foreign key (expense_id, member_id)
    references public.expense_participants (expense_id, member_id) on update cascade on delete cascade,
  constraint expense_item_consumers_units_valid check (units is null or units between 1 and 999),
  constraint expense_item_consumers_share_positive check (share_paise > 0)
);

comment on table public.expense_item_consumers is
  'Who had each item of a DUTCH expense, and their share of it. Each item''s shares add up to its amount.';

create index expense_item_consumers_by_participant on public.expense_item_consumers (expense_id, member_id);
create index expense_item_consumers_by_member on public.expense_item_consumers (member_id);

create table public.expense_versions (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  version_number integer not null,
  -- The whole expense at this version: its fields, participants and shares, items and consumers.
  expense_snapshot jsonb not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  constraint expense_versions_number_unique unique (expense_id, version_number),
  constraint expense_versions_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_versions_number_valid check (version_number >= 1),
  constraint expense_versions_snapshot_object check (jsonb_typeof(expense_snapshot) = 'object')
);

comment on table public.expense_versions is
  'Append-only history of an expense: version 1 is the expense as created. Written only by the database.';

-- ---------------------------------------------------------------------------------------------
-- Privileges. Supabase grants ALL on new public tables by default, so revoke first. Clients read
-- through RLS and never write: expenses are created by create_group_expense().
-- ---------------------------------------------------------------------------------------------
revoke all on table public.expenses, public.expense_participants, public.expense_items,
  public.expense_item_consumers, public.expense_versions from anon, authenticated;

grant select (id, group_id, created_by, paid_by, title, description, total_amount_paise, category,
              expense_date, split_type, created_at, updated_at)
  on table public.expenses to authenticated;
grant select on table public.expense_participants, public.expense_items, public.expense_item_consumers,
  public.expense_versions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security: a group's expenses are readable by its active members only.
-- ---------------------------------------------------------------------------------------------
alter table public.expenses enable row level security;
alter table public.expense_participants enable row level security;
alter table public.expense_items enable row level security;
alter table public.expense_item_consumers enable row level security;
alter table public.expense_versions enable row level security;

create policy "Members can read their groups' expenses"
  on public.expenses for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read who is in their groups' expenses"
  on public.expense_participants for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read their groups' expense items"
  on public.expense_items for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read who had each item"
  on public.expense_item_consumers for select to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read their groups' expense history"
  on public.expense_versions for select to authenticated
  using (group_id in (select private.my_group_ids()));

-- No INSERT, UPDATE or DELETE policies.

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- A whole number from JSON, or null for anything else (a string, a fraction, a missing value).
create or replace function private.jsonb_whole_number(p_value jsonb)
returns numeric
language sql
immutable
set search_path = ''
as $$
  select case
    when jsonb_typeof(p_value) = 'number' and (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
      then (p_value #>> '{}')::numeric
  end;
$$;

-- Collapses runs of whitespace (including line breaks) to one space and trims. Empty → null.
create or replace function private.clean_single_line(p_raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(regexp_replace(coalesce(p_raw, ''), '\s+', ' ', 'g')), '');
$$;

-- The whole expense as one JSON document, for expense_versions.
create or replace function private.expense_snapshot(p_expense_id uuid)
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
    'total_amount_paise', e.total_amount_paise,
    'category', e.category,
    'expense_date', e.expense_date,
    'split_type', e.split_type,
    'paid_by', e.paid_by,
    'created_by', e.created_by,
    'created_at', e.created_at,
    'updated_at', e.updated_at,
    'participants', coalesce((
      select jsonb_agg(jsonb_build_object('member_id', p.member_id, 'position', p.position, 'share_paise', p.share_paise) order by p.position)
        from public.expense_participants p
       where p.expense_id = e.id
    ), '[]'::jsonb),
    'items', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'id', i.id,
                 'position', i.position,
                 'name', i.name,
                 'unit_price_paise', i.unit_price_paise,
                 'quantity', i.quantity,
                 'amount_paise', i.amount_paise,
                 'split_method', i.split_method,
                 'consumers', coalesce((
                   select jsonb_agg(jsonb_build_object('member_id', c.member_id, 'units', c.units, 'share_paise', c.share_paise) order by p.position)
                     from public.expense_item_consumers c
                     join public.expense_participants p on p.expense_id = c.expense_id and p.member_id = c.member_id
                    where c.item_id = i.id
                 ), '[]'::jsonb)
               )
               order by i.position)
        from public.expense_items i
       where i.expense_id = e.id
    ), '[]'::jsonb)
  )
  from public.expenses e
  where e.id = p_expense_id;
$$;

-- Raises PKY15 unless the expense adds up exactly. Nothing to check if it no longer exists.
create or replace function private.assert_expense_consistent(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_count integer;
  v_sum bigint;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;

  select count(*), coalesce(sum(p.share_paise), 0) into v_count, v_sum
    from public.expense_participants p where p.expense_id = p_expense_id;
  if v_count = 0 or v_sum <> v_expense.total_amount_paise then
    raise exception 'The shares of “%” must add up to its total.', v_expense.title using errcode = 'PKY15';
  end if;

  if v_expense.split_type = 'SPLIT' then
    if exists (select 1 from public.expense_items i where i.expense_id = p_expense_id) then
      raise exception 'A Split expense has no items.' using errcode = 'PKY15';
    end if;
    return;
  end if;

  select count(*), coalesce(sum(i.amount_paise), 0) into v_count, v_sum
    from public.expense_items i where i.expense_id = p_expense_id;
  if v_count = 0 or v_sum <> v_expense.total_amount_paise then
    raise exception 'The items of “%” must add up to its total.', v_expense.title using errcode = 'PKY15';
  end if;

  -- Each item: someone had it, its shares add up to its amount, and units match the method.
  if exists (
    select 1
      from public.expense_items i
      cross join lateral (
        select count(*) as n, coalesce(sum(c.share_paise), 0) as shared,
               count(c.units) as with_units, coalesce(sum(c.units), 0) as units
          from public.expense_item_consumers c
         where c.item_id = i.id
      ) c
     where i.expense_id = p_expense_id
       and (c.n = 0
            or c.shared <> i.amount_paise
            or (i.split_method = 'units' and (c.with_units <> c.n or c.units <> i.quantity))
            or (i.split_method = 'equal' and c.with_units <> 0))
  ) then
    raise exception 'Every item of “%” must be shared out exactly.', v_expense.title using errcode = 'PKY15';
  end if;

  -- By quantity: everyone pays for exactly the units they had.
  if exists (
    select 1
      from public.expense_item_consumers c
      join public.expense_items i on i.id = c.item_id
     where c.expense_id = p_expense_id
       and i.split_method = 'units'
       and c.share_paise <> i.unit_price_paise * c.units
  ) then
    raise exception 'Every item of “%” must be shared out exactly.', v_expense.title using errcode = 'PKY15';
  end if;

  -- A participant's share is what their items come to.
  if exists (
    select 1
      from public.expense_participants p
     where p.expense_id = p_expense_id
       and p.share_paise <> (
         select coalesce(sum(c.share_paise), 0)
           from public.expense_item_consumers c
          where c.expense_id = p_expense_id and c.member_id = p.member_id
       )
  ) then
    raise exception 'The shares of “%” must match its items.', v_expense.title using errcode = 'PKY15';
  end if;
end;
$$;

-- Moves a membership's part in expenses onto another membership of the same group, for when an
-- invited person turns out to already have a membership (see claim_pending_membership). Where both
-- were in the same expense, or had the same item, their shares (and units) are added together.
create or replace function private.move_member_expenses(p_from uuid, p_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_from is null or p_to is null or p_from = p_to then
    return;
  end if;

  -- Items both had: one row with both shares.
  update public.expense_item_consumers t
     set share_paise = t.share_paise + f.share_paise,
         units = case when t.units is null then null else t.units + f.units end
    from public.expense_item_consumers f
   where f.member_id = p_from and t.member_id = p_to and t.item_id = f.item_id;
  delete from public.expense_item_consumers f
   where f.member_id = p_from
     and exists (select 1 from public.expense_item_consumers t where t.item_id = f.item_id and t.member_id = p_to);

  -- Expenses both were in: one participant with both shares; the other items move across.
  update public.expense_participants t
     set share_paise = t.share_paise + f.share_paise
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
end;
$$;

revoke all on function private.jsonb_whole_number(jsonb) from public, anon, authenticated;
revoke all on function private.clean_single_line(text) from public, anon, authenticated;
revoke all on function private.expense_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.assert_expense_consistent(uuid) from public, anon, authenticated;
revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Triggers
-- ---------------------------------------------------------------------------------------------
create or replace function private.expenses_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger expenses_before_update
  before update on public.expenses
  for each row
  execute function private.expenses_before_update();

-- Last line of defence for "every expense adds up exactly", whoever writes (Studio included).
-- Deferred to commit, so an expense can be written row by row within one transaction.
create or replace function private.expenses_check_consistency()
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
  perform private.assert_expense_consistent(coalesce(private.try_uuid(v_row ->> 'expense_id'), private.try_uuid(v_row ->> 'id')));
  return null;
end;
$$;

create constraint trigger expenses_consistent
  after insert or update on public.expenses
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_participants_consistent
  after insert or update or delete on public.expense_participants
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_items_consistent
  after insert or update or delete on public.expense_items
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_item_consumers_consistent
  after insert or update or delete on public.expense_item_consumers
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();

-- Live updates: a new expense changes the group's spending figures, so members' pages reload the
-- group ("group" signal). The feed hears about it from its expense_created activity row.
create or replace function private.expenses_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in select distinct n.group_id from new_rows n loop
    perform realtime.send('{}'::jsonb, 'group', 'group:' || r.group_id::text, true);
  end loop;
  return null;
end;
$$;

create trigger expenses_broadcast_insert
  after insert on public.expenses
  referencing new table as new_rows
  for each statement execute function private.expenses_broadcast();

revoke all on function private.expenses_before_update() from public, anon, authenticated;
revoke all on function private.expenses_check_consistency() from public, anon, authenticated;
revoke all on function private.expenses_broadcast() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Claiming an invitation also moves the invitee's expenses (see 3B: "the ledger phase must move
-- the pending row's entries onto the user's row"). Otherwise unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function private.claim_pending_membership(p_member_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pending public.group_members;
  v_mine public.group_members;
begin
  select * into v_pending from public.group_members m where m.id = p_member_id and m.status = 'pending' for update;
  if not found then
    return;
  end if;
  select * into v_mine from public.group_members m
   where m.group_id = v_pending.group_id and m.user_id = p_user_id for update;

  if not found then
    update public.group_members
       set user_id = p_user_id, status = 'active', joined_at = now()
     where id = v_pending.id;
  else
    update public.group_members set status = 'removed', left_at = now() where id = v_pending.id;
    -- What they paid and took part in while invited is theirs on the membership they keep.
    perform private.move_member_expenses(v_pending.id, v_mine.id);
    if v_mine.status = 'active' then
      return; -- already in the group: nothing to announce
    end if;
    update public.group_members
       set status = 'active', role = 'member', joined_at = now(), left_at = null, removed_by = null
     where id = v_mine.id;
  end if;

  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_pending.group_id, p_user_id, 'member_joined', jsonb_build_object('member_id', coalesce(v_mine.id, v_pending.id)));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: creating an expense
--
-- Error codes (SQLSTATE) the app maps to messages:
--   42501  not signed in, or not an active member of the group
--   22023  a value is missing or invalid (the message says which)
--   PKY03  the group is archived and read-only
--   PKY14  the payer or a participant isn't in the group (any more)
--   PKY15  the amounts don't add up (DUTCH items vs the total)
-- ---------------------------------------------------------------------------------------------

-- Creates an expense with its participants, shares and (DUTCH) items, its first version and its
-- feed card, all in one transaction, and returns its id. Any active member of an active group
-- can add one. Shares are computed here (see the header for the rounding rule).
--
--   p_participants  memberships taking part, in split order (active or invited members only)
--   p_total_paise   SPLIT: the amount to divide · DUTCH: must equal the sum of the items
--   p_items         DUTCH only, 1–100 of:
--                   { "name": "Pasta", "unit_price_paise": 40000, "quantity": 1,
--                     "split": "equal" | "units",
--                     "consumers": [{ "member_id": "<uuid>", "units": null | 1–999 }, …] }
--                   equal: the consumers share the item equally (units null)
--                   units: each consumer's units; together they make up the quantity
--
-- Idempotent per p_request_id: calling again with the same id returns the expense created first.
create or replace function public.create_group_expense(
  p_group_id uuid,
  p_request_id uuid,
  p_title text,
  p_total_paise bigint,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_participants uuid[],
  p_items jsonb default null,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_group public.groups;
  v_payer public.group_members;
  v_expense_id uuid;
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_n integer := coalesce(cardinality(p_participants), 0);
  v_shares bigint[];
  v_extras integer[];
  v_item jsonb;
  v_pos integer;
  v_name text;
  v_num numeric;
  v_price bigint;
  v_qty integer;
  v_split text;
  v_amount bigint;
  v_items_total bigint := 0;
  v_consumer jsonb;
  v_idx integer;
  v_units integer;
  v_unit_sum integer;
  v_seen integer[];
  v_order integer[];
  v_count integer;
  v_base bigint;
  v_rest bigint;
  v_share bigint;
  v_k integer;
  v_item_rows jsonb := '[]'::jsonb;
  v_consumer_rows jsonb := '[]'::jsonb;
begin
  if v_user is null then
    raise exception 'Sign in to add an expense.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;

  -- A repeat of a request that already succeeded.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = v_user and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;

  -- Members can't be removed, and the group can't be archived, while the expense is written.
  select * into v_group from public.groups g where g.id = p_group_id for share;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active'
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
  if p_split_type is null or p_split_type not in ('SPLIT', 'DUTCH') then
    raise exception 'Choose how to split the expense.' using errcode = '22023';
  end if;

  -- Who is in it, and who paid: memberships of this group, current or invited.
  if v_n not between 1 and 100 or array_position(p_participants, null) is not null
     or (select count(distinct x) from unnest(p_participants) as x) <> v_n then
    raise exception 'Pick at least one person to split the expense with, each once.' using errcode = '22023';
  end if;
  perform 1 from public.group_members m
   where m.group_id = p_group_id and (m.id = any (p_participants) or m.id = p_paid_by)
   for share;
  if (
    select count(*) from public.group_members m
     where m.group_id = p_group_id and m.id = any (p_participants) and m.status in ('active', 'pending')
  ) <> v_n then
    raise exception 'Everyone in the expense must be in the group.' using errcode = 'PKY14';
  end if;
  select * into v_payer from public.group_members m
   where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending');
  if not found then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- Shares, in participant order.
  v_shares := array_fill(0::bigint, array[v_n]);

  if p_split_type = 'SPLIT' then
    if p_items is not null and jsonb_typeof(p_items) <> 'null'
       and not (jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) = 0) then
      raise exception 'A Split expense has no items.' using errcode = '22023';
    end if;
    if p_total_paise < v_n then
      raise exception 'The amount is too small to split between % people.', v_n using errcode = '22023';
    end if;
    v_base := p_total_paise / v_n;
    v_rest := p_total_paise % v_n;
    for v_k in 1..v_n loop
      v_shares[v_k] := v_base + case when v_k <= v_rest then 1 else 0 end;
    end loop;
  else
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
      raise exception 'Add between 1 and 100 items.' using errcode = '22023';
    end if;
    v_extras := array_fill(0, array[v_n]);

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

      v_amount := v_price * v_qty;
      v_items_total := v_items_total + v_amount;
      v_seen := '{}';
      v_unit_sum := 0;

      for v_consumer in select c.value from jsonb_array_elements(v_item -> 'consumers') as c loop
        v_idx := case when jsonb_typeof(v_consumer) = 'object'
                      then array_position(p_participants, private.try_uuid(v_consumer ->> 'member_id')) end;
        if v_idx is null then
          raise exception 'Everyone who had item % must be in the expense.', v_pos using errcode = '22023';
        end if;
        if v_idx = any (v_seen) then
          raise exception 'Someone is on item % twice.', v_pos using errcode = '22023';
        end if;
        v_seen := v_seen || v_idx;

        if v_split = 'units' then
          v_num := private.jsonb_whole_number(v_consumer -> 'units');
          if v_num is null or v_num not between 1 and 999 then
            raise exception 'Say how many of item % each person had.', v_pos using errcode = '22023';
          end if;
          v_units := v_num::integer;
          v_unit_sum := v_unit_sum + v_units;
          v_share := v_price * v_units;
          v_shares[v_idx] := v_shares[v_idx] + v_share;
          v_consumer_rows := v_consumer_rows
            || jsonb_build_object('pos', v_pos, 'idx', v_idx, 'units', v_units, 'share', v_share);
        elsif jsonb_typeof(v_consumer -> 'units') is not null and jsonb_typeof(v_consumer -> 'units') <> 'null' then
          raise exception 'Item % is shared equally, so it has no units.', v_pos using errcode = '22023';
        end if;
      end loop;

      v_count := cardinality(v_seen);
      if v_split = 'units' then
        if v_unit_sum <> v_qty then
          raise exception 'The units of item % must add up to its quantity (%).', v_pos, v_qty using errcode = '22023';
        end if;
      else
        if v_amount < v_count then
          raise exception 'Item % is too small to share between % people.', v_pos, v_count using errcode = '22023';
        end if;
        v_base := v_amount / v_count;
        v_rest := v_amount % v_count;
        -- Leftover paise: to whoever has had the fewest so far, then the earliest in the split.
        select array_agg(x order by v_extras[x], x) into v_order from unnest(v_seen) as x;
        for v_k in 1..v_count loop
          v_idx := v_order[v_k];
          v_share := v_base;
          if v_k <= v_rest then
            v_share := v_share + 1;
            v_extras[v_idx] := v_extras[v_idx] + 1;
          end if;
          v_shares[v_idx] := v_shares[v_idx] + v_share;
          v_consumer_rows := v_consumer_rows
            || jsonb_build_object('pos', v_pos, 'idx', v_idx, 'units', null, 'share', v_share);
        end loop;
      end if;

      v_item_rows := v_item_rows
        || jsonb_build_object('pos', v_pos, 'name', v_name, 'price', v_price, 'qty', v_qty, 'split', v_split);
    end loop;

    if v_items_total <> p_total_paise then
      raise exception 'The items add up to a different amount than the total.' using errcode = 'PKY15';
    end if;
    if 0 = any (v_shares) then
      raise exception 'Everyone in the expense needs at least one item.' using errcode = '22023';
    end if;
  end if;

  -- Write it all.
  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, creation_request_id)
  values (p_group_id, v_user, p_paid_by, v_title, v_description, p_total_paise,
          p_category, p_expense_date, p_split_type, p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_expense_id;
  if v_expense_id is null then -- the same request, sent twice at the same moment
    select e.id into v_expense_id from public.expenses e
     where e.created_by = v_user and e.creation_request_id = p_request_id;
    return v_expense_id;
  end if;

  insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise)
  select v_expense_id, p_group_id, u.member_id, u.position, v_shares[u.position]
    from unnest(p_participants) with ordinality as u(member_id, position);

  if p_split_type = 'DUTCH' then
    insert into public.expense_items (expense_id, group_id, position, name, unit_price_paise, quantity, split_method)
    select v_expense_id, p_group_id, r.pos, r.name, r.price, r.qty, r.split
      from jsonb_to_recordset(v_item_rows) as r(pos integer, name text, price bigint, qty integer, split text);

    insert into public.expense_item_consumers (item_id, expense_id, group_id, member_id, units, share_paise)
    select i.id, v_expense_id, p_group_id, p_participants[r.idx], r.units, r.share
      from jsonb_to_recordset(v_consumer_rows) as r(pos integer, idx integer, units integer, share bigint)
      join public.expense_items i on i.expense_id = v_expense_id and i.position = r.pos;
  end if;

  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by)
  values (v_expense_id, p_group_id, 1, private.expense_snapshot(v_expense_id), v_user);

  -- The feed card. The payer is named through user_id (their current name) or, for someone
  -- invited by phone, the name they were invited under or their masked number.
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, v_user, 'expense_created', jsonb_strip_nulls(jsonb_build_object(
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

revoke all on function public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text) from public, anon;
grant execute on function public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- list_my_groups: also each group's total spending and how much the caller has paid in it.
-- (Return type changes, so it is dropped and recreated.)
-- ---------------------------------------------------------------------------------------------
drop function public.list_my_groups();

create function public.list_my_groups()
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
         (select coalesce(sum(e.total_amount_paise), 0)::bigint from public.expenses e where e.group_id = g.id),
         (select coalesce(sum(e.total_amount_paise), 0)::bigint from public.expenses e where e.paid_by = me.id),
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
