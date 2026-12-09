-- Pocky · Phase 7B · Splitting a receipt item by item
--
-- A confirmed receipt (Phase 7A) is divided between the people who were there, item by item, and
-- saved as a group expense like any other: posted to the group's books, counted in balances and
-- in settling up. The bill splitter (supabase/functions/_shared/bill-split.ts) works the split out,
-- in the app for the live preview and again in the split-receipt Edge Function, on the receipt as
-- stored, before anything is saved:
--
--   items    each divided between the people who had it: equally, by quantity or by weights
--   charges  taxes, service charges and discounts in proportion to each person's subtotal; fees
--            (delivery, packing, other) in proportion or equally, as chosen; the round-off, and
--            any part of the total the bill's lines don't explain, in proportion
--
-- What this migration adds:
--
--   A sixth way an expense is split: RECEIPT (expenses.split_type). The bill is kept with the
--   expense, so the group can see how every share was worked out (the receipt itself, and its
--   photo, stay private to its owner):
--     public.expense_bill_items          the receipt's items: name, quantity, amount, how shared
--     public.expense_bill_item_shares    who had each item, their units or weight, and their part
--     public.expense_bill_charges        the taxes, charges, discounts, round-off and difference,
--                                        each with what it adds to the bill (negative: taken off)
--     public.expense_bill_charge_shares  everyone's part of each
--   Readable by the group's active members, like the other expense tables; written only by
--   save_receipt_split().
--
--   receipts.expense_id: the expense a receipt was split into (only its owner sees it). A receipt
--   is split once, and can't be changed after that (save_receipt: PKY28), so the receipt and the
--   expense never disagree. Deleting the receipt keeps the expense, which has its own copy.
--
--   public.save_receipt_split (service role only; the split-receipt Edge Function calls it): the
--   expense, with the parts the server worked out. Names, quantities and amounts are copied from
--   the receipt as stored, never taken from the caller, and every line must be there exactly once.
--
-- Checked by the database whoever writes (Studio included), when saving and again at commit
-- (private.assert_expense_consistent, PKY15): the items and charges add up to the total; each
-- line's parts add up to it, with units or weights as its method needs; each charge is divided
-- between everyone in the expense; everyone had at least one item; and each person's share is
-- their items plus their charges. The rounding isn't recalculated here: it lives in the splitter.
--
-- Error codes: 42501 not your receipt, or not a member · PKY03 the group is archived · PKY14 not in
-- the group · PKY15 doesn't add up · PKY28 not possible in the receipt's state (not confirmed,
-- already split, not in rupees) · 22023 a value that isn't valid.

-- ---------------------------------------------------------------------------------------------
-- The new method
-- ---------------------------------------------------------------------------------------------
alter table public.expenses drop constraint expenses_split_type_valid;
alter table public.expenses add constraint expenses_split_type_valid
  check (split_type in ('SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES', 'DUTCH', 'RECEIPT'));
comment on column public.expenses.split_type is
  'SPLIT: equal shares · UNEQUAL: exact amounts · PERCENTAGE: by percentage · SHARES: by number of shares · DUTCH: item by item · RECEIPT: a receipt''s items, taxes and charges.';

-- ---------------------------------------------------------------------------------------------
-- Tables: the bill of an expense split from a receipt
-- ---------------------------------------------------------------------------------------------
create table public.expense_bill_items (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  -- The receipt's order (1-based).
  position smallint not null,
  name text not null,
  -- As printed, up to three decimal places; null when none was printed (one).
  quantity numeric(12, 3),
  -- The line's amount as printed: usually positive, 0 for something on the house, negative for a
  -- line that takes money off (a returned item).
  amount_paise bigint not null,
  -- equal · units (by how many each had; the units add up to the quantity) · weights. Null: nobody
  -- had it, which only a ₹0 line can be.
  split_method text,
  constraint expense_bill_items_position_unique unique (expense_id, position),
  constraint expense_bill_items_id_expense_key unique (id, expense_id),
  constraint expense_bill_items_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_bill_items_position_valid check (position between 1 and 300),
  constraint expense_bill_items_name_valid check (char_length(name) between 1 and 120 and name !~ '[[:cntrl:]]'),
  constraint expense_bill_items_quantity_valid check (quantity is null or quantity between 0.001 and 100000),
  constraint expense_bill_items_amount_valid check (abs(amount_paise) <= 10000000000),
  constraint expense_bill_items_split_method_valid check (split_method is null or split_method in ('equal', 'units', 'weights')),
  constraint expense_bill_items_given_out check (split_method is not null or amount_paise = 0)
);

comment on table public.expense_bill_items is
  'The items of an expense split from a receipt, copied from the receipt. With the charges, they add up to the expense''s total.';

create table public.expense_bill_item_shares (
  item_id uuid not null,
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- units: how many they had · weights: their weight · equal: null.
  weight integer,
  -- Their part of the item (with the item's sign).
  share_paise bigint not null,
  primary key (item_id, member_id),
  constraint expense_bill_item_shares_item foreign key (item_id, expense_id)
    references public.expense_bill_items (id, expense_id) on delete cascade,
  constraint expense_bill_item_shares_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  -- Only the expense's participants can have its items.
  constraint expense_bill_item_shares_participant foreign key (expense_id, member_id)
    references public.expense_participants (expense_id, member_id) on update cascade on delete cascade,
  -- New expenses allow 1 to 999 (save_receipt_split); no upper limit here, since an invited
  -- person's units or weight are added to their own membership's if both had the item.
  constraint expense_bill_item_shares_weight_valid check (weight is null or weight >= 1),
  constraint expense_bill_item_shares_share_valid check (abs(share_paise) <= 10000000000)
);

comment on table public.expense_bill_item_shares is
  'Who had each item of an expense split from a receipt, and their part of it. Each item''s parts add up to its amount.';

create index expense_bill_item_shares_by_participant on public.expense_bill_item_shares (expense_id, member_id);
create index expense_bill_item_shares_by_member on public.expense_bill_item_shares (member_id);

create table public.expense_bill_charges (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  -- The receipt's charges in its order, then the round-off, then the difference.
  position smallint not null,
  -- tax · service_charge · delivery_fee · packing_fee · other_fee · discount (from the receipt) ·
  -- round_off · difference (what the bill's lines don't explain: total − everything else).
  kind text not null,
  label text not null,
  -- What it adds to the bill: a discount takes money off (negative); the round-off and the
  -- difference go either way. Included taxes and ₹0 charges change nothing, so aren't here.
  amount_paise bigint not null,
  -- proportional: in proportion to each person's subtotal · equal: the same for everyone (fees only).
  distribution text not null,
  constraint expense_bill_charges_position_unique unique (expense_id, position),
  constraint expense_bill_charges_id_expense_key unique (id, expense_id),
  constraint expense_bill_charges_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_bill_charges_position_valid check (position between 1 and 42),
  constraint expense_bill_charges_kind_valid check (
    kind in ('tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount', 'round_off', 'difference')
  ),
  constraint expense_bill_charges_label_valid check (char_length(label) between 1 and 60 and label !~ '[[:cntrl:]]'),
  constraint expense_bill_charges_amount_valid check (amount_paise <> 0 and abs(amount_paise) <= 10000000000),
  constraint expense_bill_charges_sign_valid check (
    case kind when 'discount' then amount_paise < 0 when 'round_off' then true when 'difference' then true else amount_paise > 0 end
  ),
  constraint expense_bill_charges_distribution_valid check (
    distribution = 'proportional' or (distribution = 'equal' and kind in ('delivery_fee', 'packing_fee', 'other_fee'))
  )
);

comment on table public.expense_bill_charges is
  'The taxes, charges, discounts, round-off and unexplained difference of an expense split from a receipt.';

create table public.expense_bill_charge_shares (
  charge_id uuid not null,
  expense_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- Their part (with the charge's sign; may be 0).
  share_paise bigint not null,
  primary key (charge_id, member_id),
  constraint expense_bill_charge_shares_charge foreign key (charge_id, expense_id)
    references public.expense_bill_charges (id, expense_id) on delete cascade,
  constraint expense_bill_charge_shares_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_bill_charge_shares_participant foreign key (expense_id, member_id)
    references public.expense_participants (expense_id, member_id) on update cascade on delete cascade,
  constraint expense_bill_charge_shares_share_valid check (abs(share_paise) <= 10000000000)
);

comment on table public.expense_bill_charge_shares is
  'Everyone''s part of each charge of an expense split from a receipt. Each charge''s parts add up to its amount.';

create index expense_bill_charge_shares_by_participant on public.expense_bill_charge_shares (expense_id, member_id);
create index expense_bill_charge_shares_by_member on public.expense_bill_charge_shares (member_id);

-- ---------------------------------------------------------------------------------------------
-- The receipt remembers the expense it was split into
-- ---------------------------------------------------------------------------------------------
alter table public.receipts
  add column expense_id uuid,
  add constraint receipts_expense_unique unique (expense_id),
  add constraint receipts_expense foreign key (expense_id) references public.expenses (id) on delete set null,
  add constraint receipts_split_confirmed check (expense_id is null or status = 'confirmed');

comment on column public.receipts.expense_id is
  'The group expense this receipt was split into (save_receipt_split). A split receipt can''t be changed.';

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security: like the other expense tables, readable by the group's
-- active members, written only by the database's functions.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.expense_bill_items, public.expense_bill_item_shares, public.expense_bill_charges,
  public.expense_bill_charge_shares from anon, authenticated;
grant select on table public.expense_bill_items, public.expense_bill_item_shares, public.expense_bill_charges,
  public.expense_bill_charge_shares to authenticated;

alter table public.expense_bill_items enable row level security;
alter table public.expense_bill_item_shares enable row level security;
alter table public.expense_bill_charges enable row level security;
alter table public.expense_bill_charge_shares enable row level security;

create policy "Members can read their groups' expense bills"
  on public.expense_bill_items for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read who had each item of a bill"
  on public.expense_bill_item_shares for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read their groups' expense charges"
  on public.expense_bill_charges for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read everyone's part of each charge"
  on public.expense_bill_charge_shares for select to authenticated
  using (group_id in (select private.my_group_ids()));

-- No INSERT, UPDATE or DELETE policies.

-- ---------------------------------------------------------------------------------------------
-- An expense split from a receipt adds up. Raises PKY15 otherwise.
-- ---------------------------------------------------------------------------------------------
create or replace function private.assert_bill_consistent(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_people integer;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  select count(*) into v_people from public.expense_participants p where p.expense_id = p_expense_id;

  -- The items and charges come to the total.
  if not exists (select 1 from public.expense_bill_items i where i.expense_id = p_expense_id)
     or (select coalesce(sum(i.amount_paise), 0) from public.expense_bill_items i where i.expense_id = p_expense_id)
        + (select coalesce(sum(c.amount_paise), 0) from public.expense_bill_charges c where c.expense_id = p_expense_id)
        <> v_expense.total_amount_paise then
    raise exception 'The bill of “%” must add up to its total.', v_expense.title using errcode = 'PKY15';
  end if;

  -- Each item is shared out exactly: units adding up to its quantity, weights for everyone who had
  -- it, none when shared equally. Only a ₹0 line is left with nobody.
  if exists (
    select 1
      from public.expense_bill_items i
      cross join lateral (
        select count(*) as n, coalesce(sum(s.share_paise), 0) as shared,
               count(s.weight) as weighted, coalesce(sum(s.weight), 0) as units
          from public.expense_bill_item_shares s
         where s.item_id = i.id
      ) s
     where i.expense_id = p_expense_id
       and case
             when i.split_method is null then s.n <> 0
             else s.n = 0
                  or s.shared <> i.amount_paise
                  or (i.split_method = 'equal' and s.weighted <> 0)
                  or (i.split_method in ('units', 'weights') and s.weighted <> s.n)
                  or (i.split_method = 'units' and coalesce(i.quantity, 1) <> s.units)
           end
  ) then
    raise exception 'Every item of “%” must be shared out exactly.', v_expense.title using errcode = 'PKY15';
  end if;

  -- Each charge is divided between everyone in the expense, exactly.
  if exists (
    select 1
      from public.expense_bill_charges c
      cross join lateral (
        select count(*) as n, coalesce(sum(s.share_paise), 0) as shared
          from public.expense_bill_charge_shares s
         where s.charge_id = c.id
      ) s
     where c.expense_id = p_expense_id
       and (s.n <> v_people or s.shared <> c.amount_paise)
  ) then
    raise exception 'Every charge of “%” must be divided between everyone in it.', v_expense.title using errcode = 'PKY15';
  end if;

  -- Everyone had something, and owes their items plus their part of the charges.
  if exists (
    select 1
      from public.expense_participants p
     where p.expense_id = p_expense_id
       and (
         not exists (select 1 from public.expense_bill_item_shares s where s.expense_id = p_expense_id and s.member_id = p.member_id)
         or p.share_paise <> (select coalesce(sum(s.share_paise), 0) from public.expense_bill_item_shares s
                               where s.expense_id = p_expense_id and s.member_id = p.member_id)
                           + (select coalesce(sum(s.share_paise), 0) from public.expense_bill_charge_shares s
                               where s.expense_id = p_expense_id and s.member_id = p.member_id)
       )
  ) then
    raise exception 'The shares of “%” must match its bill.', v_expense.title using errcode = 'PKY15';
  end if;
end;
$$;

-- Every expense adds up, and has exactly the inputs its method needs (Phase 4B), now with the bill
-- of an expense split from a receipt. Raises PKY15 otherwise.
create or replace function private.assert_expense_consistent(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_count integer;
  v_sum bigint;
  v_with_percentage integer;
  v_percentage bigint;
  v_with_shares integer;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;

  select count(*), coalesce(sum(p.share_paise), 0),
         count(p.percentage_basis_points), coalesce(sum(p.percentage_basis_points), 0),
         count(p.share_count)
    into v_count, v_sum, v_with_percentage, v_percentage, v_with_shares
    from public.expense_participants p where p.expense_id = p_expense_id;
  if v_count = 0 or v_sum <> v_expense.total_amount_paise then
    raise exception 'The shares of “%” must add up to its total.', v_expense.title using errcode = 'PKY15';
  end if;

  -- PERCENTAGE: everyone has a percentage, and together they make 100%. SHARES: everyone has a
  -- number of shares. Other methods: neither.
  if v_expense.split_type = 'PERCENTAGE' then
    if v_with_percentage <> v_count or v_percentage <> 10000 then
      raise exception 'The percentages of “%” must add up to 100%%.', v_expense.title using errcode = 'PKY15';
    end if;
  elsif v_with_percentage <> 0 then
    raise exception 'Only a percentage split has percentages (“%”).', v_expense.title using errcode = 'PKY15';
  end if;
  if v_expense.split_type = 'SHARES' then
    if v_with_shares <> v_count then
      raise exception 'Everyone in “%” must have a number of shares.', v_expense.title using errcode = 'PKY15';
    end if;
  elsif v_with_shares <> 0 then
    raise exception 'Only a split by shares has shares (“%”).', v_expense.title using errcode = 'PKY15';
  end if;

  -- RECEIPT: its bill. Other methods have none.
  if v_expense.split_type = 'RECEIPT' then
    perform private.assert_bill_consistent(p_expense_id);
  elsif exists (select 1 from public.expense_bill_items i where i.expense_id = p_expense_id)
        or exists (select 1 from public.expense_bill_charges c where c.expense_id = p_expense_id) then
    raise exception 'Only an expense split from a receipt has a bill (“%”).', v_expense.title using errcode = 'PKY15';
  end if;

  if v_expense.split_type <> 'DUTCH' then
    if exists (select 1 from public.expense_items i where i.expense_id = p_expense_id) then
      raise exception 'Only a Dutch expense has items.' using errcode = 'PKY15';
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

-- The same last line of defence as for the other expense tables: checked at commit, whoever writes.
create constraint trigger expense_bill_items_consistent
  after insert or update or delete on public.expense_bill_items
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_bill_item_shares_consistent
  after insert or update or delete on public.expense_bill_item_shares
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_bill_charges_consistent
  after insert or update or delete on public.expense_bill_charges
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();
create constraint trigger expense_bill_charge_shares_consistent
  after insert or update or delete on public.expense_bill_charge_shares
  deferrable initially deferred
  for each row execute function private.expenses_check_consistency();

-- ---------------------------------------------------------------------------------------------
-- The bill as JSON: in the version snapshot and the group's ledger
-- ---------------------------------------------------------------------------------------------
create or replace function private.expense_bill_json(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'items', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'position', i.position,
                 'name', i.name,
                 'quantity', i.quantity,
                 'amount_paise', i.amount_paise,
                 'split_method', i.split_method,
                 'shares', coalesce((
                   select jsonb_agg(jsonb_build_object('member_id', s.member_id, 'weight', s.weight, 'share_paise', s.share_paise) order by p.position)
                     from public.expense_bill_item_shares s
                     join public.expense_participants p on p.expense_id = s.expense_id and p.member_id = s.member_id
                    where s.item_id = i.id
                 ), '[]'::jsonb))
               order by i.position)
        from public.expense_bill_items i
       where i.expense_id = p_expense_id
    ), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'position', c.position,
                 'kind', c.kind,
                 'label', c.label,
                 'amount_paise', c.amount_paise,
                 'distribution', c.distribution,
                 'shares', coalesce((
                   select jsonb_agg(jsonb_build_object('member_id', s.member_id, 'share_paise', s.share_paise) order by p.position)
                     from public.expense_bill_charge_shares s
                     join public.expense_participants p on p.expense_id = s.expense_id and p.member_id = s.member_id
                    where s.charge_id = c.id
                 ), '[]'::jsonb))
               order by c.position)
        from public.expense_bill_charges c
       where c.expense_id = p_expense_id
    ), '[]'::jsonb)
  );
$$;

-- The version snapshot (Phase 4B), with the bill of an expense split from a receipt. Other
-- expenses' snapshots are as before.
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
      select jsonb_agg(jsonb_build_object('member_id', p.member_id, 'position', p.position, 'share_paise', p.share_paise,
                                          'percentage_basis_points', p.percentage_basis_points, 'share_count', p.share_count)
                       order by p.position)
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
  || case when e.split_type = 'RECEIPT' then jsonb_build_object('bill', private.expense_bill_json(e.id)) else '{}'::jsonb end
  from public.expenses e
  where e.id = p_expense_id;
$$;

-- An expense in the group's ledger (Phase 5B), with the bill of one split from a receipt. Other
-- expenses are as before.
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
         || case when e.split_type = 'RECEIPT' then jsonb_build_object('bill', private.expense_bill_json(e.id)) else '{}'::jsonb end
    from public.expenses e
    left join public.profiles creator on creator.id = e.created_by
   where e.id = p_expense_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already (Phase 5B): everything of theirs
-- moves to it, now including their parts of receipt bills. Where both memberships had a part of
-- the same line, they become one part (with both units or weights).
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

  -- Receipt bills: lines both had a part of, one row with both parts (and units or weights).
  update public.expense_bill_item_shares t
     set share_paise = t.share_paise + f.share_paise,
         weight = case when t.weight is null then null else t.weight + f.weight end
    from public.expense_bill_item_shares f
   where f.member_id = p_from and t.member_id = p_to and t.item_id = f.item_id;
  delete from public.expense_bill_item_shares f
   where f.member_id = p_from
     and exists (select 1 from public.expense_bill_item_shares t where t.item_id = f.item_id and t.member_id = p_to);
  update public.expense_bill_charge_shares t
     set share_paise = t.share_paise + f.share_paise
    from public.expense_bill_charge_shares f
   where f.member_id = p_from and t.member_id = p_to and t.charge_id = f.charge_id;
  delete from public.expense_bill_charge_shares f
   where f.member_id = p_from
     and exists (select 1 from public.expense_bill_charge_shares t where t.charge_id = f.charge_id and t.member_id = p_to);

  -- Expenses both were in: one participant with both shares (and percentages, or numbers of
  -- shares); the other items and lines move across.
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
  update public.expense_bill_item_shares f
     set member_id = p_to
   where f.member_id = p_from
     and exists (select 1 from public.expense_participants t where t.expense_id = f.expense_id and t.member_id = p_to);
  update public.expense_bill_charge_shares f
     set member_id = p_to
   where f.member_id = p_from
     and exists (select 1 from public.expense_participants t where t.expense_id = f.expense_id and t.member_id = p_to);
  delete from public.expense_participants f
   where f.member_id = p_from
     and exists (select 1 from public.expense_participants t where t.expense_id = f.expense_id and t.member_id = p_to);

  -- Everything else moves as it is (item and bill rows follow through the cascading foreign keys).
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

revoke all on function private.assert_bill_consistent(uuid) from public, anon, authenticated;
revoke all on function private.assert_expense_consistent(uuid) from public, anon, authenticated;
revoke all on function private.expense_bill_json(uuid) from public, anon, authenticated;
revoke all on function private.expense_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.ledger_expense_json(uuid) from public, anon, authenticated;
revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A split receipt can't be changed (Phase 7A's save_receipt, with that one check added).
-- ---------------------------------------------------------------------------------------------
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
  if v_receipt.expense_id is not null then
    raise exception 'This receipt has been split into a group expense, so it can''t be changed.' using errcode = 'PKY28';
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

revoke all on function public.save_receipt(uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_receipt(uuid, jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Saving a receipt's split as a group expense (the split-receipt Edge Function calls it, as the
-- service role, with the parts the bill splitter worked out).
--
--   p_participants  [{ "member_id": "<uuid>", "share_paise": 47143 }, …]   in display order
--   p_items         one per item of the receipt, in its order:
--                   [{ "position": 1, "split": "equal" | "units" | "weights" | null,
--                      "shares": [{ "member_id": "<uuid>", "weight": 2 | null, "share_paise": 40000 }, …] }, …]
--   p_charges       the receipt's charges that change the bill (not included taxes, not ₹0 ones),
--                   in its order, then its round-off (if any), then the difference (if any):
--                   [{ "kind": "tax", "distribution": "proportional" | "equal",
--                      "shares": [{ "member_id": "<uuid>", "share_paise": 2375 }, …] }, …]
--
-- Names, quantities, amounts and labels come from the receipt, and the total is the receipt's.
-- Sending the same request again returns the expense created first.
-- ---------------------------------------------------------------------------------------------
create or replace function public.save_receipt_split(
  p_user_id uuid,
  p_receipt_id uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_participants jsonb,
  p_items jsonb,
  p_charges jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt public.receipts;
  v_group public.groups;
  v_payer public.group_members;
  v_expense_id uuid;
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_members uuid[] := '{}';
  v_n integer;
  v_entry jsonb;
  v_share jsonb;
  v_pos integer;
  v_member uuid;
  v_num numeric;
  v_weight numeric;
  v_seen uuid[];
  v_split text;
  v_item public.receipt_items;
  v_expected jsonb;
  v_line jsonb;
  v_distribution text;
  v_difference bigint;
  v_participant_rows jsonb := '[]'::jsonb;
  v_item_rows jsonb := '[]'::jsonb;
  v_item_share_rows jsonb := '[]'::jsonb;
  v_charge_rows jsonb := '[]'::jsonb;
  v_charge_share_rows jsonb := '[]'::jsonb;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to split a receipt.' using errcode = '42501';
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

  -- The receipt: its owner's, confirmed, in rupees, and not split yet. Locked, so it can't change
  -- (or be split by another request) meanwhile.
  select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
  if not found or v_receipt.user_id <> p_user_id then
    raise exception 'You can only split your own receipts.' using errcode = '42501';
  end if;
  -- The same request, sent twice at the same moment: the first one has finished now.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = p_user_id and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;
  if v_receipt.status <> 'confirmed' then
    raise exception 'Confirm the receipt before splitting it.' using errcode = 'PKY28';
  end if;
  if v_receipt.expense_id is not null then
    raise exception 'This receipt has already been split into a group expense.' using errcode = 'PKY28';
  end if;
  if v_receipt.currency is distinct from 'INR' then
    raise exception 'Only a bill in rupees can be split in a group.' using errcode = 'PKY28';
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
  if p_category is null or p_category not in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other') then
    raise exception 'Pick a category.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;

  -- Who is in it, with what they owe: memberships of this group, current or invited, each once.
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' or jsonb_array_length(p_participants) not between 1 and 100 then
    raise exception 'Pick between 1 and 100 people to split the bill between.' using errcode = '22023';
  end if;
  for v_entry, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_participants) with ordinality as t loop
    v_member := case when jsonb_typeof(v_entry) = 'object' then private.try_uuid(v_entry ->> 'member_id') end;
    v_num := case when jsonb_typeof(v_entry) = 'object' then private.jsonb_whole_number(v_entry -> 'share_paise') end;
    if v_member is null or v_member = any (v_members) then
      raise exception 'Everyone in the bill must be listed once.' using errcode = '22023';
    end if;
    if v_num is null or v_num not between 1 and 10000000000 then
      raise exception 'Everyone in the bill must owe a whole number of paise above zero.' using errcode = '22023';
    end if;
    v_members := v_members || v_member;
    v_participant_rows := v_participant_rows || jsonb_build_object('member_id', v_member, 'position', v_pos, 'share', v_num::bigint);
  end loop;
  v_n := cardinality(v_members);

  perform 1 from public.group_members m
   where m.group_id = p_group_id and (m.id = any (v_members) or m.id = p_paid_by)
   for share;
  if (
    select count(*) from public.group_members m
     where m.group_id = p_group_id and m.id = any (v_members) and m.status in ('active', 'pending')
  ) <> v_n then
    raise exception 'Everyone in the bill must be in the group.' using errcode = 'PKY14';
  end if;
  select * into v_payer from public.group_members m
   where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending');
  if not found then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- The items: every line of the receipt, once, in its order, with who had it.
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) <> (select count(*) from public.receipt_items i where i.receipt_id = p_receipt_id) then
    raise exception 'Say who had every item of the receipt.' using errcode = '22023';
  end if;
  v_pos := 0;
  for v_item in select * from public.receipt_items i where i.receipt_id = p_receipt_id order by i.position loop
    v_pos := v_pos + 1;
    v_entry := p_items -> (v_pos - 1);
    if jsonb_typeof(v_entry) <> 'object' or private.jsonb_whole_number(v_entry -> 'position') is distinct from v_item.position then
      raise exception 'Item % of the receipt is missing.', v_item.position using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(v_entry -> 'split'), 'null') = 'null' then
      v_split := null;
    else
      v_split := v_entry ->> 'split';
      if v_split not in ('equal', 'units', 'weights') then
        raise exception 'Say how “%” is shared.', v_item.name using errcode = '22023';
      end if;
    end if;
    if jsonb_typeof(v_entry -> 'shares') is distinct from 'array' or jsonb_array_length(v_entry -> 'shares') > 100 then
      raise exception 'Say who had “%”.', v_item.name using errcode = '22023';
    end if;
    if (v_split is null) <> (jsonb_array_length(v_entry -> 'shares') = 0) or (v_split is null and v_item.line_total_minor <> 0) then
      raise exception 'Give “%” to someone.', v_item.name using errcode = '22023';
    end if;

    v_seen := '{}';
    for v_share in select s.value from jsonb_array_elements(v_entry -> 'shares') as s loop
      v_member := case when jsonb_typeof(v_share) = 'object' then private.try_uuid(v_share ->> 'member_id') end;
      if v_member is null or not (v_member = any (v_members)) then
        raise exception 'Everyone who had “%” must be in the bill.', v_item.name using errcode = '22023';
      end if;
      if v_member = any (v_seen) then
        raise exception 'Someone is on “%” twice.', v_item.name using errcode = '22023';
      end if;
      v_seen := v_seen || v_member;
      v_num := private.jsonb_whole_number(v_share -> 'share_paise');
      if v_num is null or abs(v_num) > 10000000000 then
        raise exception 'Every part of “%” must be a whole number of paise.', v_item.name using errcode = '22023';
      end if;
      v_weight := null;
      if v_split in ('units', 'weights') then
        v_weight := private.jsonb_whole_number(v_share -> 'weight');
        if v_weight is null or v_weight not between 1 and 999 then
          raise exception 'Give everyone who had “%” a number from 1 to 999.', v_item.name using errcode = '22023';
        end if;
      elsif coalesce(jsonb_typeof(v_share -> 'weight'), 'null') <> 'null' then
        raise exception '“%” is shared equally, so it has no weights.', v_item.name using errcode = '22023';
      end if;
      v_item_share_rows := v_item_share_rows || jsonb_build_object(
        'pos', v_item.position, 'member_id', v_member, 'weight', v_weight::integer, 'share', v_num::bigint);
    end loop;

    v_item_rows := v_item_rows || jsonb_build_object(
      'pos', v_item.position, 'name', v_item.name, 'quantity', v_item.quantity, 'amount', v_item.line_total_minor, 'split', v_split);
  end loop;

  -- The charges that change the bill, as the receipt has them, then its round-off, then what its
  -- lines don't explain (total − items − charges + discounts − round-off).
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', c.kind,
           'label', coalesce(nullif(c.label, ''), case c.kind when 'tax' then 'Tax' when 'service_charge' then 'Service charge'
                                                              when 'delivery_fee' then 'Delivery fee' when 'packing_fee' then 'Packing fee'
                                                              when 'other_fee' then 'Fee' else 'Discount' end),
           'amount', case when c.kind = 'discount' then -c.amount_minor else c.amount_minor end)
         order by c.position), '[]'::jsonb)
    into v_expected
    from public.receipt_charges c
   where c.receipt_id = p_receipt_id and not c.included and c.amount_minor <> 0;
  if coalesce(v_receipt.round_off_minor, 0) <> 0 then
    v_expected := v_expected || jsonb_build_array(jsonb_build_object('kind', 'round_off', 'label', 'Round-off', 'amount', v_receipt.round_off_minor));
  end if;
  v_difference := v_receipt.total_minor
    - (select coalesce(sum(i.line_total_minor), 0) from public.receipt_items i where i.receipt_id = p_receipt_id)
    - (select coalesce(sum(case when c.kind = 'discount' then -c.amount_minor else c.amount_minor end), 0)
         from public.receipt_charges c where c.receipt_id = p_receipt_id and not c.included)
    - coalesce(v_receipt.round_off_minor, 0);
  if v_difference <> 0 then
    v_expected := v_expected || jsonb_build_array(jsonb_build_object('kind', 'difference', 'label', 'Not itemised on the bill', 'amount', v_difference));
  end if;

  if p_charges is null or jsonb_typeof(p_charges) <> 'array' or jsonb_array_length(p_charges) <> jsonb_array_length(v_expected) then
    raise exception 'Divide every tax, charge and discount of the receipt.' using errcode = '22023';
  end if;
  for v_entry, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_charges) with ordinality as t loop
    v_line := v_expected -> (v_pos::integer - 1);
    if jsonb_typeof(v_entry) <> 'object' or v_entry ->> 'kind' is distinct from v_line ->> 'kind' then
      raise exception 'Line % of the charges doesn''t match the receipt.', v_pos using errcode = '22023';
    end if;
    v_distribution := v_entry ->> 'distribution';
    if v_distribution is null or v_distribution not in ('proportional', 'equal') then
      raise exception 'Say how “%” is divided.', v_line ->> 'label' using errcode = '22023';
    end if;
    if v_distribution = 'equal' and v_line ->> 'kind' not in ('delivery_fee', 'packing_fee', 'other_fee') then
      raise exception 'Only delivery, packing and other fees can be divided equally.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_entry -> 'shares') is distinct from 'array' or jsonb_array_length(v_entry -> 'shares') <> v_n then
      raise exception 'Divide “%” between everyone in the bill.', v_line ->> 'label' using errcode = '22023';
    end if;
    v_seen := '{}';
    for v_share in select s.value from jsonb_array_elements(v_entry -> 'shares') as s loop
      v_member := case when jsonb_typeof(v_share) = 'object' then private.try_uuid(v_share ->> 'member_id') end;
      if v_member is null or not (v_member = any (v_members)) or v_member = any (v_seen) then
        raise exception 'Divide “%” between everyone in the bill, once each.', v_line ->> 'label' using errcode = '22023';
      end if;
      v_seen := v_seen || v_member;
      v_num := private.jsonb_whole_number(v_share -> 'share_paise');
      if v_num is null or abs(v_num) > 10000000000 then
        raise exception 'Every part of “%” must be a whole number of paise.', v_line ->> 'label' using errcode = '22023';
      end if;
      v_charge_share_rows := v_charge_share_rows || jsonb_build_object('pos', v_pos, 'member_id', v_member, 'share', v_num::bigint);
    end loop;
    v_charge_rows := v_charge_rows || jsonb_build_object(
      'pos', v_pos, 'kind', v_line ->> 'kind', 'label', v_line ->> 'label', 'amount', (v_line ->> 'amount')::bigint, 'distribution', v_distribution);
  end loop;

  -- Write it all. Until expense approvals exist, an expense is approved as soon as it is saved.
  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, status, creation_request_id)
  values (p_group_id, p_user_id, p_paid_by, v_title, v_description, v_receipt.total_minor,
          p_category, p_expense_date, 'RECEIPT', 'approved', p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_expense_id;
  if v_expense_id is null then -- the same request id, used for another receipt at the same moment
    select e.id into v_expense_id from public.expenses e
     where e.created_by = p_user_id and e.creation_request_id = p_request_id;
    return v_expense_id;
  end if;

  insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise)
  select v_expense_id, p_group_id, r.member_id, r.position, r.share
    from jsonb_to_recordset(v_participant_rows) as r(member_id uuid, position smallint, share bigint);

  insert into public.expense_bill_items (expense_id, group_id, position, name, quantity, amount_paise, split_method)
  select v_expense_id, p_group_id, r.pos, r.name, r.quantity, r.amount, r.split
    from jsonb_to_recordset(v_item_rows) as r(pos smallint, name text, quantity numeric, amount bigint, split text);
  insert into public.expense_bill_item_shares (item_id, expense_id, group_id, member_id, weight, share_paise)
  select i.id, v_expense_id, p_group_id, r.member_id, r.weight, r.share
    from jsonb_to_recordset(v_item_share_rows) as r(pos smallint, member_id uuid, weight integer, share bigint)
    join public.expense_bill_items i on i.expense_id = v_expense_id and i.position = r.pos;

  insert into public.expense_bill_charges (expense_id, group_id, position, kind, label, amount_paise, distribution)
  select v_expense_id, p_group_id, r.pos, r.kind, r.label, r.amount, r.distribution
    from jsonb_to_recordset(v_charge_rows) as r(pos smallint, kind text, label text, amount bigint, distribution text);
  insert into public.expense_bill_charge_shares (charge_id, expense_id, group_id, member_id, share_paise)
  select c.id, v_expense_id, p_group_id, r.member_id, r.share
    from jsonb_to_recordset(v_charge_share_rows) as r(pos smallint, member_id uuid, share bigint)
    join public.expense_bill_charges c on c.expense_id = v_expense_id and c.position = r.pos;

  -- Everything adds up (also checked again at commit): otherwise nothing is saved (PKY15).
  perform private.assert_expense_consistent(v_expense_id);

  update public.receipts set expense_id = v_expense_id where id = p_receipt_id;

  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by)
  values (v_expense_id, p_group_id, 1, private.expense_snapshot(v_expense_id), p_user_id);

  -- Posted to the group's ledger: the payer credited the total, everyone debited their share.
  perform private.sync_expense_journal(v_expense_id, p_user_id);

  -- The feed card, as for any expense.
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, p_user_id, 'expense_created', jsonb_strip_nulls(jsonb_build_object(
    'expense_id', v_expense_id,
    'title', v_title,
    'amount_paise', v_receipt.total_minor,
    'category', p_category,
    'split_type', 'RECEIPT',
    'participant_count', v_n,
    'payer_member_id', v_payer.id,
    'user_id', v_payer.user_id,
    'name', case when v_payer.user_id is null then coalesce(v_payer.invited_name, private.mask_phone(v_payer.phone)) end
  )));

  return v_expense_id;
end;
$$;

revoke all on function public.save_receipt_split(uuid, uuid, uuid, uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_receipt_split(uuid, uuid, uuid, uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb)
  to service_role;
