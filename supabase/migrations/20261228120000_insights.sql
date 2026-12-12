-- Pocky · financial insights and analytics (Phase 10)
--
-- The Insights page reads what you spent, where and with whom, from the same books as everything
-- else: nothing is estimated and nothing is invented.
--
--   private.spending_lines(user)  Every line of your spending, signed by its effect on you, with
--                                 where it came from: your personal expenses, and your share of
--                                 each approved group expense (less your part of its refunds).
--                                 A group expense counts once, as your share: what you paid for
--                                 others is what they owe you, not your spending. This is now the
--                                 one definition of spending: private.money_lines (Phase 9B: the
--                                 budgets, the month, safe to spend) reads it too.
--   public.get_insights(from, to, today)
--                                 For a period (up to four years): your spending by day, source
--                                 (personal or group), category, group and merchant; each group's
--                                 spending and what you paid in it; the merchants' names; your
--                                 budgets; your savings set aside; and your available balance on
--                                 each day since you first gave Pocky one. The app adds these up
--                                 into reports, trends and charts (src/lib/insights.ts).
--
-- Error codes: 42501 not signed in · 22023 the period is invalid (the message says why).

-- ---------------------------------------------------------------------------------------------
-- Your spending, line by line
-- ---------------------------------------------------------------------------------------------

-- line: 'personal' (a personal expense: spending debited, + ; a correction −), 'share' (your share
-- of a group expense, +) or 'refund_share' (your part of a refund of one, −). on_date is the date
-- it's for (a correction: the date of what it corrects); recorded_at when Pocky recorded it;
-- category a personal category (a group expense's, mapped: Stay is Travel, Fun is Entertainment);
-- group_id the group (null for your own); expense_id the personal or group expense; merchant where
-- it was spent, as written (a personal expense's merchant; a group expense split from a receipt,
-- the receipt's), or null.
create or replace function private.spending_lines(p_user uuid)
returns table (line text, on_date date, recorded_at timestamptz, category text, amount_paise bigint,
               group_id uuid, expense_id uuid, merchant text)
language sql
stable
set search_path = ''
as $$
  select 'personal', j.entry_date, j.posted_at, e.category, p.amount_paise, null::uuid, e.id, e.merchant
    from public.personal_journal_entries j
    join public.personal_postings p on p.entry_id = j.id and p.account = 'spending'
    join public.personal_expenses e on e.id = j.personal_expense_id
   where j.user_id = p_user
  union all
  -- Your accounts in every group you're in or were in. Shares are debits there: negated.
  select p.kind, j.entry_date, j.posted_at,
         case x.category when 'stay' then 'travel' when 'fun' then 'entertainment' else x.category end,
         -p.amount_paise, j.group_id, j.expense_id, r.merchant
    from public.group_members m
    join public.accounts a on a.member_id = m.id
    join public.postings p on p.account_id = a.id and p.kind in ('share', 'refund_share')
    join public.journal_entries j on j.id = p.entry_id
    left join public.expenses x on x.id = j.expense_id
    left join public.receipts r on r.expense_id = j.expense_id
   where m.user_id = p_user;
$$;

revoke all on function private.spending_lines(uuid) from public, anon, authenticated;

-- private.money_lines (Phase 9B), unchanged in what it returns, now reads its spending from
-- private.spending_lines.
create or replace function private.money_lines(p_user uuid)
returns table (kind text, line text, on_date date, recorded_at timestamptz, category text, amount_paise bigint)
language sql
stable
set search_path = ''
as $$
  -- What you paid your personal expenses with (−).
  select 'cash', 'personal_paid', j.entry_date, j.posted_at, e.category, p.amount_paise
    from public.personal_journal_entries j
    join public.personal_postings p on p.entry_id = j.id and p.account = 'wallet'
    join public.personal_expenses e on e.id = j.personal_expense_id
   where j.user_id = p_user
  union all
  select 'spent', s.line, s.on_date, s.recorded_at, s.category, s.amount_paise
    from private.spending_lines(p_user) s
  union all
  -- Money in and out of your pocket in your groups: a credit there (paid, payment_sent) is money
  -- out, a debit (payment_received, refund_received) money in: so each is negated.
  select 'cash', p.kind, j.entry_date, j.posted_at,
         case x.category when 'stay' then 'travel' when 'fun' then 'entertainment' else x.category end,
         -p.amount_paise
    from public.group_members m
    join public.accounts a on a.member_id = m.id
    join public.postings p on p.account_id = a.id and p.kind not in ('share', 'refund_share')
    join public.journal_entries j on j.id = p.entry_id
    left join public.expenses x on x.id = j.expense_id
   where m.user_id = p_user
  union all
  select 'cash', 'savings_moved_out', s.moved_on, s.created_at, null, -s.amount_paise
    from public.savings_moves s
   where s.user_id = p_user and s.kind = 'moved_out';
$$;

revoke all on function private.money_lines(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: insights
-- ---------------------------------------------------------------------------------------------

-- Everything the Insights page adds up, for p_from..p_to (at most 1,500 days), as of p_today (your
-- local date; null: the database's). Returns:
-- { today, from, to, month_start_day,
--   first_on: the day of your first spending in Pocky (null: none yet),
--   lines: [{ on, source ('personal' | 'group'), category, group_id, merchant (a key, or null),
--             amount_paise, expenses }]: your spending in the period, added up by those; expenses
--             is how many expenses it's from (a corrected one once, where it now stands),
--   merchants: [{ key, name }]: each merchant in lines, as you last wrote it,
--   groups: [{ id, name, emoji, theme, archived, active }]: the groups you're in (active) or were in,
--   group_days: [{ group_id, on, total_paise, paid_paise }]: each group's spending that day
--             (everyone's: what was paid, less refunds; null for a group you've left) and what you
--             paid in it (less refunds you received),
--   categories: [{ id, name, emoji, built_in, archived }],
--   budgets: [{ id, category, period, amount_paise, name, starts_on, ends_on, created_at }],
--   savings: { target_paise, planned_paise, reserved_before_paise (set aside before the period),
--              moves: [{ on, kind, amount_paise }] in the period },
--   balance: [{ on, available_paise }]: your available balance at the end of each day of the
--             period up to today, from the first balance you gave (as get_money_overview works it
--             out: from the newest balance given for a day on or before it),
--   checkins: [{ as_of, balance_paise }] given for days in the period }
create or replace function public.get_insights(p_from date, p_to date, p_today date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_today date := coalesce(p_today, current_date);
  v_settings public.money_settings;
begin
  if v_user is null then
    raise exception 'Sign in to see your insights.' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from < date '2000-01-01' or p_to > date '2100-12-31'
     or v_today not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'That isn''t a period Pocky can work with.' using errcode = '22023';
  end if;
  if p_to < p_from then
    raise exception 'Pick a last day on or after the first.' using errcode = '22023';
  end if;
  if p_to - p_from > 1500 then
    raise exception 'Pick a period of up to four years.' using errcode = '22023';
  end if;

  select * into v_settings from public.money_settings s where s.user_id = v_user;

  return (
    with spending as materialized (
      select l.*, private.merchant_key(l.merchant) as merchant_key from private.spending_lines(v_user) l
    ),
    -- Each expense's lines on each day, netted: a correction made on its own date cancels out.
    per_expense as (
      select s.on_date, case when s.line = 'personal' then 'personal' else 'group' end as source, s.category, s.group_id,
             s.merchant_key, s.expense_id, sum(s.amount_paise)::bigint as amount
        from spending s
       where s.on_date between p_from and p_to
       group by 1, 2, 3, 4, 5, 6
    ),
    lines as (
      select e.on_date, e.source, e.category, e.group_id, e.merchant_key,
             sum(e.amount)::bigint as amount, count(*) filter (where e.amount > 0) as expenses
        from per_expense e
       group by 1, 2, 3, 4, 5
      having sum(e.amount) <> 0 or count(*) filter (where e.amount > 0) > 0
    ),
    my_groups as (
      select m.id as member_id, m.group_id, m.status = 'active' as active
        from public.group_members m
       where m.user_id = v_user and m.status in ('active', 'left', 'removed')
    ),
    group_days as (
      select j.group_id, j.entry_date as on_date,
             case when mg.active then coalesce(sum(p.amount_paise), 0)::bigint end as total,
             coalesce(sum(p.amount_paise) filter (where a.member_id = mg.member_id), 0)::bigint as paid
        from my_groups mg
        join public.journal_entries j on j.group_id = mg.group_id
        join public.postings p on p.entry_id = j.id and p.kind in ('paid', 'refund_received')
        join public.accounts a on a.id = p.account_id
       where j.entry_date between p_from and p_to
       group by j.group_id, j.entry_date, mg.active
    ),
    checkins as (
      select c.* from public.balance_checkins c where c.user_id = v_user
    ),
    span as (
      select min(c.as_of) as lo, least(p_to, v_today) as hi from checkins c
    ),
    cash as materialized (
      select l.on_date, l.recorded_at, l.amount_paise
        from private.money_lines(v_user) l, span
       where l.kind = 'cash' and l.on_date between span.lo and span.hi
    ),
    -- Money in and out up to the end of each day since the first balance.
    running as (
      select d.on_date, sum(coalesce(x.amount, 0)) over (order by d.on_date)::bigint as total
        from (select g::date as on_date from span, generate_series(span.lo, span.hi, interval '1 day') g) d
        left join (select c.on_date, sum(c.amount_paise)::bigint as amount from cash c group by c.on_date) x on x.on_date = d.on_date
    ),
    balance as (
      select r.on_date,
             a.balance_paise + r.total - before.total
               + (select coalesce(sum(k.amount_paise), 0)::bigint from cash k
                   where k.on_date = a.as_of and k.recorded_at > a.created_at) as available
        from running r
        cross join lateral (
          select c.balance_paise, c.as_of, c.created_at from checkins c
           where c.as_of <= r.on_date order by c.created_at desc, c.id desc limit 1
        ) a
        join running before on before.on_date = a.as_of
       where r.on_date >= p_from
    )
    select jsonb_build_object(
      'today', v_today,
      'from', p_from,
      'to', p_to,
      'month_start_day', coalesce(v_settings.month_start_day, 1),
      'first_on', (select min(x.on_date) from (
                     select s.on_date from spending s group by s.on_date, s.expense_id having sum(s.amount_paise) > 0) x),
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object('on', l.on_date, 'source', l.source, 'category', l.category, 'group_id', l.group_id,
                                            'merchant', l.merchant_key, 'amount_paise', l.amount, 'expenses', l.expenses)
                         order by l.on_date, l.source, l.category, l.group_id, l.merchant_key)
          from lines l
      ), '[]'::jsonb),
      'merchants', coalesce((
        select jsonb_agg(jsonb_build_object('key', m.merchant_key, 'name', m.name) order by m.merchant_key)
          from (select distinct on (s.merchant_key) s.merchant_key, btrim(s.merchant) as name
                  from spending s
                 where s.merchant_key in (select l.merchant_key from lines l)
                 order by s.merchant_key, s.recorded_at desc, s.on_date desc, s.merchant) m
      ), '[]'::jsonb),
      'groups', coalesce((
        select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'theme', g.theme,
                                            'archived', g.status = 'archived', 'active', mg.active)
                         order by lower(g.name), g.id)
          from my_groups mg
          join public.groups g on g.id = mg.group_id
      ), '[]'::jsonb),
      'group_days', coalesce((
        select jsonb_agg(jsonb_build_object('group_id', d.group_id, 'on', d.on_date, 'total_paise', d.total, 'paid_paise', d.paid)
                         order by d.group_id, d.on_date)
          from group_days d
         where coalesce(d.total, 0) <> 0 or d.paid <> 0
      ), '[]'::jsonb),
      'categories', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'emoji', c.emoji, 'built_in', c.user_id is null,
                                            'archived', c.archived_at is not null)
                         order by c.position nulls last, lower(c.name), c.id)
          from public.personal_categories c
         where c.user_id is null or c.user_id = v_user
      ), '[]'::jsonb),
      'budgets', coalesce((
        select jsonb_agg(jsonb_build_object('id', b.id, 'category', b.category, 'period', b.period, 'amount_paise', b.amount_paise,
                                            'name', b.name, 'starts_on', b.starts_on, 'ends_on', b.ends_on,
                                            'created_at', b.created_at)
                         order by b.created_at, b.id)
          from public.budgets b
         where b.user_id = v_user
      ), '[]'::jsonb),
      'savings', jsonb_build_object(
        'target_paise', coalesce(v_settings.savings_target_paise, 0),
        'planned_paise', case v_settings.reserve_kind
                           when 'amount' then v_settings.reserve_amount_paise
                           when 'percent' then v_settings.monthly_income_paise * v_settings.reserve_percent / 100
                         end,
        'reserved_before_paise', (
          select coalesce(sum(case s.kind when 'reserve' then s.amount_paise else -s.amount_paise end), 0)::bigint
            from public.savings_moves s
           where s.user_id = v_user and s.moved_on < p_from),
        'moves', coalesce((
          select jsonb_agg(jsonb_build_object('on', s.moved_on, 'kind', s.kind, 'amount_paise', s.amount_paise)
                           order by s.moved_on, s.created_at, s.id)
            from public.savings_moves s
           where s.user_id = v_user and s.moved_on between p_from and p_to
        ), '[]'::jsonb)),
      'balance', coalesce((
        select jsonb_agg(jsonb_build_object('on', b.on_date, 'available_paise', b.available) order by b.on_date)
          from balance b
      ), '[]'::jsonb),
      'checkins', coalesce((
        select jsonb_agg(jsonb_build_object('as_of', c.as_of, 'balance_paise', c.balance_paise) order by c.as_of, c.created_at)
          from checkins c
         where c.as_of between p_from and p_to
      ), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.get_insights(date, date, date) from public, anon;
grant execute on function public.get_insights(date, date, date) to authenticated;
