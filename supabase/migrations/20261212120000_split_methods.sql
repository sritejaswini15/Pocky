-- Pocky · Phase 4B: exact-amount, percentage and share-based splits
--
-- Three more ways to divide an expense between the people in it, worked out like the others by the
-- expense splitting engine (supabase/functions/_shared/expense-engine.ts), in the app for the live
-- preview and again in the create-group-expense Edge Function before anything is saved:
--
--   UNEQUAL     exact amounts: what each person owes, entered in rupees and stored in paise.
--               Together they must come to the total exactly.
--   PERCENTAGE  each person's percentage, in basis points (hundredths of a percent: 2500 = 25%).
--               Together exactly 100%. Amounts by largest remainder.
--   SHARES      each person's number of shares (2, 1, 1: half, a quarter, a quarter). Amounts by
--               largest remainder.
--
-- SPLIT (equally) and DUTCH (item by item) are unchanged, and so is every expense already saved.
--
-- What is stored: everyone's share in paise (expense_participants.share_paise), as before, and
-- what it was worked out from: percentage_basis_points (PERCENTAGE) or share_count (SHARES). For
-- UNEQUAL the amount entered is the share itself. The database checks, whoever writes, that the
-- shares add up to the total and that each method has exactly the inputs it needs, with a
-- percentage split's percentages adding up to 100% (private.assert_expense_consistent: when saving
-- and again at commit). It doesn't recalculate shares: the rounding rules live in the engine only.
--
-- Error codes: unchanged (22023 invalid input, PKY14 not in the group, PKY15 doesn't add up).

-- ---------------------------------------------------------------------------------------------
-- The new methods, and what each person's share was worked out from
-- ---------------------------------------------------------------------------------------------
alter table public.expenses drop constraint expenses_split_type_valid;
alter table public.expenses add constraint expenses_split_type_valid
  check (split_type in ('SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES', 'DUTCH'));
comment on column public.expenses.split_type is
  'SPLIT: equal shares · UNEQUAL: exact amounts · PERCENTAGE: by percentage · SHARES: by number of shares · DUTCH: item by item.';

alter table public.expense_participants
  add column percentage_basis_points integer,
  add column share_count integer,
  -- At most 100% each. (Their total, exactly 100%, is checked per expense below.)
  add constraint expense_participants_percentage_valid
    check (percentage_basis_points is null or percentage_basis_points between 1 and 10000),
  -- New expenses allow 1 to 999 shares a person (save_group_expense); no upper limit here, since
  -- an invited person's shares are added to their own membership's if both were in the expense.
  add constraint expense_participants_share_count_valid check (share_count is null or share_count >= 1);

comment on column public.expense_participants.percentage_basis_points is
  'PERCENTAGE expenses: this person''s percentage in basis points (2500 = 25%). Null otherwise.';
comment on column public.expense_participants.share_count is
  'SHARES expenses: how many shares this person has. Null otherwise.';

-- ---------------------------------------------------------------------------------------------
-- The version snapshot includes them.
-- ---------------------------------------------------------------------------------------------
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
  from public.expenses e
  where e.id = p_expense_id;
$$;

-- ---------------------------------------------------------------------------------------------
-- Every expense adds up, and has exactly the inputs its method needs. Raises PKY15 otherwise.
-- ---------------------------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to have a membership already: where both memberships were in
-- the same expense, their shares were already added together; now their percentages or shares
-- are too (so a percentage split still makes 100%).
-- ---------------------------------------------------------------------------------------------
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
end;
$$;

revoke all on function private.expense_snapshot(uuid) from public, anon, authenticated;
revoke all on function private.assert_expense_consistent(uuid) from public, anon, authenticated;
revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Saving: the same function, for all five methods. It takes the allocations the server worked
-- out, as before, plus each participant's percentage or number of shares.
--
--   p_participants  [{ "member_id": "<uuid>", "share_paise": 3334,
--                      "percentage_basis_points": 3333,   PERCENTAGE only (1–10000)
--                      "share_count": 2 }, …]             SHARES only (1–999)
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

  -- Write it all.
  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, creation_request_id)
  values (p_group_id, p_user_id, p_paid_by, v_title, v_description, p_total_paise,
          p_category, p_expense_date, p_split_type, p_request_id)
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

-- Only the server (the create-group-expense Edge Function, with the service role) saves expenses.
revoke all on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) to service_role;
