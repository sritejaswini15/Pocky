-- Pocky · Phase 6A · Debt calculation and who owes whom
--
-- Who owes whom is worked out, never stored: every member's balance is the sum of the postings on
-- their account (private.member_balance_paise, the one definition the leave, remove and delete
-- guards also use), and the app turns the balances into a settlement plan with its debt
-- simplification (src/lib/debtSimplification.ts: largest debtor pays largest creditor, in integer
-- paise, every balance ending at exactly zero). Nothing new is written to the books.
--
-- A group's own ledger page already reads every posting (get_group_ledger) and adds them up itself.
-- Settling up across all your groups (the Settlements page) needs every member's balance in each of
-- your groups, and the names of people you may never have shared an expense with (the plan can ask
-- you to pay someone you only know through the group): that is this function.
--
--   list_my_group_balances()   one row per member with a balance other than zero, in each group
--                              you are an active member of (archived groups included: what is owed
--                              is still owed). Each group's rows add up to zero.

create or replace function public.list_my_group_balances()
returns table (
  group_id uuid,
  member_id uuid,
  user_id uuid,
  name text,
  avatar_emoji text,
  avatar_url text,
  status text,
  balance_paise bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id, m.id, m.user_id,
         coalesce(p.full_name, m.invited_name, private.mask_phone(m.phone)),
         p.avatar_emoji, p.avatar_url, m.status, b.balance_paise
    from public.group_members me
    join public.group_members m on m.group_id = me.group_id
    -- Only memberships that have an account can have a balance.
    join public.accounts a on a.member_id = m.id
    cross join lateral (select private.member_balance_paise(m.id) as balance_paise) b
    left join public.profiles p on p.id = m.user_id
   where me.user_id = (select auth.uid())
     and me.status = 'active'
     and b.balance_paise <> 0
   order by m.group_id, m.id;
$$;

comment on function public.list_my_group_balances() is
  'Every non-zero member balance (the sum of their postings) in each group the caller is an active member of. Each group''s rows add up to zero.';

revoke all on function public.list_my_group_balances() from public, anon;
grant execute on function public.list_my_group_balances() to authenticated;
