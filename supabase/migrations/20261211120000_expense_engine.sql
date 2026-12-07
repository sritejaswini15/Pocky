-- Pocky · Phase 4B: the expense splitting engine
--
-- How an expense is divided is now worked out in one place: the TypeScript expense splitting
-- engine (supabase/functions/_shared/expense-engine.ts). The app runs it for its live preview, and
-- the create-group-expense Edge Function runs it again on the server before saving. Phase 4A's
-- create_group_expense, which divided expenses here in SQL as well, is replaced by
-- save_group_expense, which stores the allocations the server worked out and only the server can
-- call. The database still guarantees, whoever writes:
--   - the caller is an active member of an active group, and the payer and everyone in the expense
--     are memberships of that group (checked here, under locks);
--   - every amount is whole paise and above zero, the participants' shares add up to the total,
--     a Dutch expense's items add up to the total, each item's shares add up to its amount, units
--     add up to its quantity and cost unit price × units, and each person's share is the sum of
--     their item shares (private.assert_expense_consistent: here, and again at commit).
-- Tables, constraints, row-level security and the feed card are unchanged from Phase 4A.

drop function public.create_group_expense(uuid, uuid, text, bigint, text, date, uuid, text, uuid[], jsonb, text);

-- Saves an expense with the allocations calculated by the expense splitting engine, its first
-- version and its feed card, all in one transaction, and returns its id.
--
--   p_user_id       who is adding it (verified by the Edge Function from their session)
--   p_participants  [{ "member_id": "<uuid>", "share_paise": 3334 }, …] in display order
--   p_items         DUTCH only:
--                   [{ "name": "Pasta", "unit_price_paise": 40000, "quantity": 1, "split": "equal" | "units",
--                      "consumers": [{ "member_id": "<uuid>", "units": null | 1–999, "share_paise": 20000 }, …] }, …]
--
-- Idempotent per (p_user_id, p_request_id): calling again returns the expense created first.
create function public.save_group_expense(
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
  if p_split_type is null or p_split_type not in ('SPLIT', 'DUTCH') then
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
    raise exception 'Everyone in the expense must be in the group.' using errcode = 'PKY14';
  end if;
  select * into v_payer from public.group_members m
   where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending');
  if not found then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- The items (DUTCH) and who had them, with their shares.
  if p_split_type = 'SPLIT' then
    if p_items is not null and jsonb_typeof(p_items) <> 'null'
       and not (jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) = 0) then
      raise exception 'A Split expense has no items.' using errcode = '22023';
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

  insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise)
  select v_expense_id, p_group_id, r.member_id, r.position, r.share
    from jsonb_to_recordset(v_participant_rows) as r(member_id uuid, position smallint, share bigint);

  if p_split_type = 'DUTCH' then
    insert into public.expense_items (expense_id, group_id, position, name, unit_price_paise, quantity, split_method)
    select v_expense_id, p_group_id, r.pos, r.name, r.price, r.qty, r.split
      from jsonb_to_recordset(v_item_rows) as r(pos integer, name text, price bigint, qty integer, split text);

    insert into public.expense_item_consumers (item_id, expense_id, group_id, member_id, units, share_paise)
    select i.id, v_expense_id, p_group_id, r.member_id, r.units, r.share
      from jsonb_to_recordset(v_consumer_rows) as r(pos integer, member_id uuid, units integer, share bigint)
      join public.expense_items i on i.expense_id = v_expense_id and i.position = r.pos;
  end if;

  -- Everything adds up (also checked again at commit): otherwise nothing is saved (PKY15).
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

-- Only the server (the create-group-expense Edge Function, with the service role) saves expenses:
-- clients can't send allocations of their own.
revoke all on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.save_group_expense(uuid, uuid, uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) to service_role;
