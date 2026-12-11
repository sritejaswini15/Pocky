-- Pocky · Phase 9B · Budgets, savings and safe to spend
--
-- What you have, what's spoken for, and what's safe to spend. Pocky doesn't connect to a bank: it
-- knows your balance only because you tell it, and keeps that figure up to date from what it
-- records afterwards.
--
-- Definitions (get_money_overview computes every figure; the app only shows them):
--
--   Available balance. The balance you last told Pocky (public.balance_checkins: an amount, as of
--   a date), plus the money in and less the money out that Pocky's books record after it:
--     · your personal expenses (the money you paid them with; Phase 5B's personal journal);
--     · in your groups (the group journal, your accounts only): what you paid for a group bill,
--       in full; payments you made and received to settle up; refunds you got back;
--     · savings you moved out of your balance (below).
--   "After it" means dated after that day, or dated that day and recorded after you told Pocky the
--   balance (what you'd recorded for that day by then is taken to be in it). Corrections are
--   dated like the entries they undo, so an edit of something from before your balance doesn't
--   change it. Every expense counts as money out when it's paid, however it's paid (a card bill
--   you'll pay later is still money spent).
--
--   Dues you owe / Expected in. In each group you're in, your balance is the sum of your
--   postings (private.member_balance_paise, as the dashboard's "You owe" and "You are owed"): a
--   negative balance is a due; a positive one is money expected in. Expected in is never counted
--   as available until it's actually paid to you (then it's a payment received, above).
--
--   Savings reserved (public.savings_moves). Money you set aside ('reserve'). It stays in your
--   balance, earmarked: it isn't safe to spend. You can use some of it after all ('release': back
--   to spending money) or move it out of your balance, to a savings account say ('moved_out': it
--   leaves your available balance and your reserved savings together, so safe to spend doesn't
--   change). Your savings for the month are what you set aside in it, less what you used.
--
--   Upcoming bills (public.recurring_bills). Every unpaid due date of your bills up to the end of
--   your budget month, overdue ones included, until you mark them paid (and, if you like, record
--   the payment as a personal expense in the same step, so it isn't counted twice).
--
--   Safe to spend = Available balance − Savings reserved − Dues you owe − Upcoming bills.
--   Unknown (null) until you've told Pocky a balance.
--
--   Spending, for budgets: your personal expenses and your share of each group expense, less your
--   part of any refund, on the day of the expense, in its category (a group expense's 'stay' is
--   Travel and 'fun' Entertainment). What you paid for others in a group isn't your spending (it's
--   expected back), and settling up isn't spending at all: so no group expense counts twice.
--
--   Periods. Your budget month starts on the day you choose (1–28: your payday, say); weekly
--   budgets run Monday to Sunday; a budget can also be for dates of your own (up to a year).
--   Alerts: a budget at 80% of its amount is a warning; at 100% it's used up. Safe to spend below
--   the amount you chose is an alert too.
--
-- Tables: money_settings (your income, savings target, how much you set aside each month, your
-- alert and when your month starts; versioned against stale edits), balance_checkins
-- (append-only), budgets, recurring_bills and recurring_bill_payments, savings_moves. Readable by
-- their owner only; written only through the functions below.
--
-- Functions (signed in): save_money_settings, record_balance, save_budget, delete_budget,
-- save_recurring_bill, delete_recurring_bill, pay_recurring_bill, save_savings_move,
-- delete_savings_move, get_money_overview.
--
-- Error codes used: 42501 not signed in, or not yours · 22023 a value isn't valid (the message says
-- which) · PKY31 changed since it was opened · PKY34 more than you have set aside · PKY35 that
-- isn't the bill's next due date any more · PKY36 you already have a budget like that.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.money_settings (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  -- What you earn in a month (optional): for setting aside a percentage of it.
  monthly_income_paise bigint,
  -- What you'd like to save each month (₹0: no target).
  savings_target_paise bigint not null,
  -- How much you set aside each month: none · amount (a fixed amount) · percent (of your income).
  reserve_kind text not null,
  reserve_amount_paise bigint,
  reserve_percent smallint,
  -- Warn when safe to spend falls below this (null: no warning).
  alert_below_paise bigint,
  -- The day your budget month starts (1–28).
  month_start_day smallint not null default 1,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint money_settings_income_valid check (monthly_income_paise is null or monthly_income_paise between 1 and 10000000000),
  constraint money_settings_target_valid check (savings_target_paise between 0 and 10000000000),
  constraint money_settings_reserve_kind_valid check (reserve_kind in ('none', 'amount', 'percent')),
  constraint money_settings_reserve_valid check (
    case reserve_kind
      when 'amount' then reserve_amount_paise between 1 and 10000000000 and reserve_percent is null
      when 'percent' then reserve_percent between 1 and 100 and reserve_amount_paise is null and monthly_income_paise is not null
      else reserve_amount_paise is null and reserve_percent is null
    end
  ),
  constraint money_settings_alert_valid check (alert_below_paise is null or alert_below_paise between 1 and 10000000000),
  constraint money_settings_month_start_valid check (month_start_day between 1 and 28),
  constraint money_settings_version_valid check (version >= 1)
);

comment on table public.money_settings is
  'Each person''s starting figures for budgeting: income, savings target and rule, safe-to-spend alert, month start. Saved through save_money_settings().';

create table public.balance_checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- What you said you had (it can be below zero: an overdraft).
  balance_paise bigint not null,
  as_of date not null,
  creation_request_id uuid not null,
  -- The clock time (not the transaction's), so that two in a row are told apart.
  created_at timestamptz not null default clock_timestamp(),

  constraint balance_checkins_amount_valid check (balance_paise between -10000000000 and 10000000000),
  constraint balance_checkins_date_valid check (as_of >= date '2000-01-01'),
  constraint balance_checkins_request_unique unique (user_id, creation_request_id)
);

comment on table public.balance_checkins is
  'The balances a person has told Pocky, as of a date. Append-only; the latest is where the available balance starts from.';

create index balance_checkins_latest on public.balance_checkins (user_id, created_at desc, id desc);

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- A personal category, or null: everything you spend.
  category text references public.personal_categories (id),
  -- month: each budget month · week: each week, Monday to Sunday · custom: from starts_on to ends_on
  period text not null,
  amount_paise bigint not null,
  starts_on date,
  ends_on date,
  -- A custom budget's name ("Goa trip"; optional).
  name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint budgets_amount_valid check (amount_paise between 1 and 10000000000),
  constraint budgets_period_valid check (period in ('month', 'week', 'custom')),
  constraint budgets_dates_valid check (
    case period
      when 'custom' then starts_on >= date '2000-01-01' and ends_on >= starts_on and ends_on - starts_on <= 365
      else starts_on is null and ends_on is null
    end
  ),
  constraint budgets_name_valid check (
    name is null
    or (period = 'custom' and name = btrim(regexp_replace(name, '\s+', ' ', 'g')) and char_length(name) between 1 and 40 and name !~ '[[:cntrl:]]')
  )
);

comment on table public.budgets is
  'Spending limits: overall or for one category, each month, each week, or for dates of your own. Saved through save_budget().';

-- One budget each month (and each week) for everything, and for each category.
create unique index budgets_one_per_period on public.budgets (user_id, coalesce(category, ''), period) where period <> 'custom';
create index budgets_by_user on public.budgets (user_id);

create table public.recurring_bills (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  name text not null,
  amount_paise bigint not null,
  category text not null references public.personal_categories (id),
  -- once · weekly · monthly · quarterly · yearly
  frequency text not null,
  -- The next due date when it was last saved; later ones follow from it (a month on from the 31st
  -- is the last day of a shorter month, then the 31st again).
  first_due date not null,
  -- The latest due date marked paid (null: none since it was saved).
  paid_through date,
  creation_request_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint recurring_bills_name_valid check (
    name = btrim(regexp_replace(name, '\s+', ' ', 'g')) and char_length(name) between 1 and 60 and name !~ '[[:cntrl:]]'
  ),
  constraint recurring_bills_amount_valid check (amount_paise between 1 and 10000000000),
  constraint recurring_bills_frequency_valid check (frequency in ('once', 'weekly', 'monthly', 'quarterly', 'yearly')),
  constraint recurring_bills_due_valid check (first_due >= date '2000-01-01'),
  constraint recurring_bills_paid_valid check (paid_through is null or paid_through >= first_due),
  constraint recurring_bills_request_unique unique (user_id, creation_request_id)
);

comment on table public.recurring_bills is
  'Bills you expect to pay (rent, a phone plan): counted in upcoming bills until marked paid. Saved through save_recurring_bill().';

create index recurring_bills_by_user on public.recurring_bills (user_id);

create table public.recurring_bill_payments (
  id uuid primary key default gen_random_uuid(),
  bill_id uuid not null references public.recurring_bills (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  due_on date not null,
  paid_on date not null,
  amount_paise bigint not null,
  -- The personal expense it was recorded as (null: not recorded, or since deleted).
  personal_expense_id uuid references public.personal_expenses (id) on delete set null,
  creation_request_id uuid not null,
  created_at timestamptz not null default now(),

  constraint recurring_bill_payments_amount_valid check (amount_paise between 1 and 10000000000),
  constraint recurring_bill_payments_request_unique unique (user_id, creation_request_id)
);

comment on table public.recurring_bill_payments is 'Due dates of a bill marked paid, and the personal expense each was recorded as.';

create index recurring_bill_payments_by_bill on public.recurring_bill_payments (bill_id, due_on);

create table public.savings_moves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- reserve: set aside · release: used for spending after all · moved_out: moved out of your balance
  kind text not null,
  amount_paise bigint not null,
  moved_on date not null,
  note text,
  creation_request_id uuid not null,
  created_at timestamptz not null default clock_timestamp(),

  constraint savings_moves_kind_valid check (kind in ('reserve', 'release', 'moved_out')),
  constraint savings_moves_amount_valid check (amount_paise between 1 and 10000000000),
  constraint savings_moves_date_valid check (moved_on >= date '2000-01-01'),
  constraint savings_moves_note_valid check (
    note is null or (note = btrim(regexp_replace(note, '\s+', ' ', 'g')) and char_length(note) between 1 and 100 and note !~ '[[:cntrl:]]')
  ),
  constraint savings_moves_request_unique unique (user_id, creation_request_id)
);

comment on table public.savings_moves is
  'Money set aside for savings, used after all, or moved out of the balance. Reserved savings are the sum. Saved through save_savings_move().';

create index savings_moves_by_user on public.savings_moves (user_id, moved_on desc, created_at desc);

-- A budget or bill may keep a category its owner later deleted, but can't be given one (or
-- someone else's). Null (a budget for everything) is always fine.
create or replace function private.money_category_check()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.category is not null
     and (tg_op = 'INSERT' or new.category is distinct from old.category)
     and not private.category_usable(new.user_id, new.category) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function private.money_category_check() from public, anon, authenticated;

create trigger budgets_category_check
  before insert or update of category on public.budgets
  for each row execute function private.money_category_check();
create trigger recurring_bills_category_check
  before insert or update of category on public.recurring_bills
  for each row execute function private.money_category_check();

-- ---------------------------------------------------------------------------------------------
-- Privileges and row-level security: owners read their own; nobody writes directly.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.money_settings, public.balance_checkins, public.budgets, public.recurring_bills,
  public.recurring_bill_payments, public.savings_moves from anon, authenticated;

grant select on table public.money_settings, public.balance_checkins, public.budgets, public.recurring_bills,
  public.recurring_bill_payments, public.savings_moves to authenticated;

alter table public.money_settings enable row level security;
alter table public.balance_checkins enable row level security;
alter table public.budgets enable row level security;
alter table public.recurring_bills enable row level security;
alter table public.recurring_bill_payments enable row level security;
alter table public.savings_moves enable row level security;

create policy "People can read their own money settings"
  on public.money_settings for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own balances"
  on public.balance_checkins for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own budgets"
  on public.budgets for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own bills"
  on public.recurring_bills for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own bill payments"
  on public.recurring_bill_payments for select to authenticated using (user_id = (select auth.uid()));
create policy "People can read their own savings"
  on public.savings_moves for select to authenticated using (user_id = (select auth.uid()));

-- No INSERT, UPDATE or DELETE policies: everything is written by the functions below.

-- ---------------------------------------------------------------------------------------------
-- Calculations
-- ---------------------------------------------------------------------------------------------

-- The budget month that p_day falls in, for a month that starts on day p_start_day (1–28):
-- with 25, 10 Dec is in 25 Nov – 24 Dec.
create or replace function private.budget_month(p_day date, p_start_day integer)
returns table (starts_on date, ends_on date)
language sql
immutable
set search_path = ''
as $$
  select s, (s + interval '1 month')::date - 1
    from (select case when extract(day from p_day) >= p_start_day
                      then date_trunc('month', p_day)::date + (p_start_day - 1)
                      else (date_trunc('month', p_day) - interval '1 month')::date + (p_start_day - 1)
                 end as s) x;
$$;

-- A bill's due dates after p_after (null: all of them) up to p_until, in order. They step on from
-- p_first_due: a week, a month, three months or a year at a time (a month on from 31 Jan is
-- 28 Feb, then 31 Mar: always counted from the first). A bill due once has just the one.
create or replace function private.bill_due_dates(p_frequency text, p_first_due date, p_after date, p_until date)
returns setof date
language sql
immutable
set search_path = ''
as $$
  select x.d
    from generate_series(
           0,
           case when p_frequency = 'once' then 0
                else least(2000, greatest(0, (p_until - p_first_due)
                     / case p_frequency when 'weekly' then 7 when 'monthly' then 28 when 'quarterly' then 89 else 365 end + 1))
           end) k
    cross join lateral (
      select case p_frequency
               when 'once' then p_first_due
               when 'weekly' then p_first_due + 7 * k
               when 'monthly' then (p_first_due + make_interval(months => k))::date
               when 'quarterly' then (p_first_due + make_interval(months => 3 * k))::date
               when 'yearly' then (p_first_due + make_interval(years => k))::date
             end as d
    ) x
   where x.d > coalesce(p_after, date '1999-12-31') and x.d <= p_until
   order by x.d;
$$;

-- A bill's next unpaid due date (null: a bill due once, and paid).
create or replace function private.bill_next_due(p_frequency text, p_first_due date, p_paid_through date)
returns date
language sql
immutable
set search_path = ''
as $$
  select case
           when p_paid_through is null then p_first_due
           when p_frequency = 'once' then null
           else (select min(d) from private.bill_due_dates(p_frequency, p_first_due, p_paid_through, p_paid_through + 400) d)
         end;
$$;

-- Every line of your money in Pocky's books, signed by its effect on you:
--   kind 'cash':  money in (+) or out (−). line: personal_paid (what you paid personal expenses
--                 with), paid (a group bill you paid), payment_sent, payment_received,
--                 refund_received, savings_moved_out.
--   kind 'spent': what you spent (+; a correction or refund −). line: personal (a personal
--                 expense), share (your share of a group expense), refund_share (your part of a
--                 refund of one).
-- on_date is the date it's for (a correction: the date of what it undoes); recorded_at when Pocky
-- recorded it; category a personal category (a group expense's, mapped), or null.
create or replace function private.money_lines(p_user uuid)
returns table (kind text, line text, on_date date, recorded_at timestamptz, category text, amount_paise bigint)
language sql
stable
set search_path = ''
as $$
  -- Your own books: spending debited (+), the money you paid with credited (−).
  select case p.account when 'wallet' then 'cash' else 'spent' end,
         case p.account when 'wallet' then 'personal_paid' else 'personal' end,
         j.entry_date, j.posted_at, e.category, p.amount_paise
    from public.personal_journal_entries j
    join public.personal_postings p on p.entry_id = j.id
    join public.personal_expenses e on e.id = j.personal_expense_id
   where j.user_id = p_user
  union all
  -- Your accounts in every group you're in or were in. A credit there (paid, payment_sent,
  -- refund_share) is money out of your pocket or less spent; a debit (share, payment_received,
  -- refund_received) the other way round: so each is negated.
  select case when p.kind in ('share', 'refund_share') then 'spent' else 'cash' end,
         p.kind,
         j.entry_date, j.posted_at,
         case x.category when 'stay' then 'travel' when 'fun' then 'entertainment' else x.category end,
         -p.amount_paise
    from public.group_members m
    join public.accounts a on a.member_id = m.id
    join public.postings p on p.account_id = a.id
    join public.journal_entries j on j.id = p.entry_id
    left join public.expenses x on x.id = j.expense_id
   where m.user_id = p_user
  union all
  select 'cash', 'savings_moved_out', s.moved_on, s.created_at, null, -s.amount_paise
    from public.savings_moves s
   where s.user_id = p_user and s.kind = 'moved_out';
$$;

-- Your savings set aside now: what you reserved, less what you used or moved out.
create or replace function private.savings_reserved(p_user uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(case s.kind when 'reserve' then s.amount_paise else -s.amount_paise end), 0)::bigint
    from public.savings_moves s
   where s.user_id = p_user;
$$;

revoke all on function private.budget_month(date, integer) from public, anon, authenticated;
revoke all on function private.bill_due_dates(text, date, date, date) from public, anon, authenticated;
revoke all on function private.bill_next_due(text, date, date) from public, anon, authenticated;
revoke all on function private.money_lines(uuid) from public, anon, authenticated;
revoke all on function private.savings_reserved(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: your starting figures and your balance
-- ---------------------------------------------------------------------------------------------

-- Saves your settings: the first time with p_base_version null, after that as the version after
-- p_base_version, which must still be the latest (PKY31). Returns the new version.
create or replace function public.save_money_settings(
  p_base_version integer,
  p_monthly_income_paise bigint,
  p_savings_target_paise bigint,
  p_reserve_kind text,
  p_reserve_amount_paise bigint,
  p_reserve_percent integer,
  p_alert_below_paise bigint,
  p_month_start_day integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_current public.money_settings;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save your settings.' using errcode = '42501';
  end if;
  if p_monthly_income_paise is not null and p_monthly_income_paise not between 1 and 10000000000 then
    raise exception 'Enter your monthly income (up to ₹10,00,00,000), or leave it out.' using errcode = '22023';
  end if;
  if p_savings_target_paise is null or p_savings_target_paise not between 0 and 10000000000 then
    raise exception 'Enter a savings target: ₹0 or more.' using errcode = '22023';
  end if;
  if p_reserve_kind is null or p_reserve_kind not in ('none', 'amount', 'percent') then
    raise exception 'Choose how you set money aside.' using errcode = '22023';
  end if;
  if p_reserve_kind = 'amount' and (p_reserve_amount_paise is null or p_reserve_amount_paise not between 1 and 10000000000) then
    raise exception 'Enter the amount you set aside each month.' using errcode = '22023';
  end if;
  if p_reserve_kind = 'percent' and (p_reserve_percent is null or p_reserve_percent not between 1 and 100) then
    raise exception 'Enter a percentage from 1 to 100.' using errcode = '22023';
  end if;
  if p_reserve_kind = 'percent' and p_monthly_income_paise is null then
    raise exception 'Add your monthly income to set aside a percentage of it.' using errcode = '22023';
  end if;
  if p_alert_below_paise is not null and p_alert_below_paise not between 1 and 10000000000 then
    raise exception 'Enter the amount to warn you at, or leave it out.' using errcode = '22023';
  end if;
  if p_month_start_day is null or p_month_start_day not between 1 and 28 then
    raise exception 'Pick the day your month starts: 1 to 28.' using errcode = '22023';
  end if;

  select * into v_current from public.money_settings s where s.user_id = v_user for update;
  if found then
    if p_base_version is distinct from v_current.version then
      raise exception 'Your settings were changed since you opened them. Look at them again, then make your change.' using errcode = 'PKY31';
    end if;
    update public.money_settings
       set monthly_income_paise = p_monthly_income_paise,
           savings_target_paise = p_savings_target_paise,
           reserve_kind = p_reserve_kind,
           reserve_amount_paise = case when p_reserve_kind = 'amount' then p_reserve_amount_paise end,
           reserve_percent = case when p_reserve_kind = 'percent' then p_reserve_percent end,
           alert_below_paise = p_alert_below_paise,
           month_start_day = p_month_start_day,
           version = v_current.version + 1,
           updated_at = now()
     where user_id = v_user;
    return v_current.version + 1;
  end if;
  if p_base_version is not null then
    raise exception 'Your settings were changed since you opened them. Look at them again, then make your change.' using errcode = 'PKY31';
  end if;
  insert into public.money_settings
    (user_id, monthly_income_paise, savings_target_paise, reserve_kind, reserve_amount_paise, reserve_percent, alert_below_paise, month_start_day)
  values (v_user, p_monthly_income_paise, p_savings_target_paise, p_reserve_kind,
          case when p_reserve_kind = 'amount' then p_reserve_amount_paise end,
          case when p_reserve_kind = 'percent' then p_reserve_percent end,
          p_alert_below_paise, p_month_start_day);
  return 1;
end;
$$;

-- Tells Pocky your balance as of a day (idempotent per p_request_id). Returns the check-in:
-- { id, balance_paise, as_of, created_at }.
create or replace function public.record_balance(p_request_id uuid, p_balance_paise bigint, p_as_of date)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_row public.balance_checkins;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save your balance.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_row from public.balance_checkins c where c.user_id = v_user and c.creation_request_id = p_request_id;
  if not found then
    if p_balance_paise is null or p_balance_paise not between -10000000000 and 10000000000 then
      raise exception 'Enter your balance (up to ₹10,00,00,000).' using errcode = '22023';
    end if;
    if p_as_of is null or p_as_of < date '2000-01-01' or p_as_of > current_date + 1 then
      raise exception 'Pick the day of the balance (not in the future).' using errcode = '22023';
    end if;
    insert into public.balance_checkins (user_id, balance_paise, as_of, creation_request_id)
    values (v_user, p_balance_paise, p_as_of, p_request_id)
    returning * into v_row;
  end if;
  return jsonb_build_object('id', v_row.id, 'balance_paise', v_row.balance_paise, 'as_of', v_row.as_of, 'created_at', v_row.created_at);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: budgets
-- ---------------------------------------------------------------------------------------------

-- Adds (p_budget_id null) or changes one of your budgets. p_category null: everything you spend.
-- p_period 'month' or 'week' (then no dates or name), or 'custom' with p_starts_on..p_ends_on (up
-- to a year) and an optional name. Returns its id.
create or replace function public.save_budget(
  p_budget_id uuid,
  p_category text,
  p_period text,
  p_amount_paise bigint,
  p_starts_on date default null,
  p_ends_on date default null,
  p_name text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_name text := private.clean_single_line(p_name);
  v_current public.budgets;
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save a budget.' using errcode = '42501';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'Enter the budget: more than ₹0, up to ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_period is null or p_period not in ('month', 'week', 'custom') then
    raise exception 'Pick how often the budget starts again.' using errcode = '22023';
  end if;
  if p_period = 'custom' then
    if p_starts_on is null or p_ends_on is null or p_starts_on < date '2000-01-01' or p_ends_on < p_starts_on then
      raise exception 'Pick the first and last day of the budget.' using errcode = '22023';
    end if;
    if p_ends_on - p_starts_on > 365 then
      raise exception 'A budget can cover up to a year.' using errcode = '22023';
    end if;
    if v_name is not null and (char_length(v_name) > 40 or v_name ~ '[[:cntrl:]]') then
      raise exception 'Keep the budget''s name to 40 characters.' using errcode = '22023';
    end if;
  end if;

  if p_budget_id is not null then
    select * into v_current from public.budgets b where b.id = p_budget_id for update;
    if not found or v_current.user_id <> v_user then
      raise exception 'You can only change your own budgets.' using errcode = '42501';
    end if;
  elsif (select count(*) from public.budgets b where b.user_id = v_user) >= 50 then
    raise exception 'You can have up to 50 budgets.' using errcode = '22023';
  end if;
  -- It may keep a category you've since deleted, but not be given one.
  if p_category is not null and not private.category_usable(v_user, p_category)
     and (p_budget_id is null or p_category is distinct from v_current.category) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;
  if p_period <> 'custom' and exists (
    select 1 from public.budgets b
     where b.user_id = v_user and b.period = p_period and b.category is not distinct from p_category
       and b.id is distinct from p_budget_id
  ) then
    if p_category is null then
      raise exception 'You already have an overall budget for each %.', p_period using errcode = 'PKY36';
    end if;
    raise exception 'You already have a % budget for each %.',
      (select c.name from public.personal_categories c where c.id = p_category), p_period
      using errcode = 'PKY36';
  end if;

  if p_budget_id is null then
    insert into public.budgets (user_id, category, period, amount_paise, starts_on, ends_on, name)
    values (v_user, p_category, p_period, p_amount_paise,
            case when p_period = 'custom' then p_starts_on end, case when p_period = 'custom' then p_ends_on end,
            case when p_period = 'custom' then v_name end)
    returning id into v_id;
    return v_id;
  end if;
  update public.budgets
     set category = p_category,
         period = p_period,
         amount_paise = p_amount_paise,
         starts_on = case when p_period = 'custom' then p_starts_on end,
         ends_on = case when p_period = 'custom' then p_ends_on end,
         name = case when p_period = 'custom' then v_name end,
         updated_at = now()
   where id = p_budget_id;
  return p_budget_id;
end;
$$;

create or replace function public.delete_budget(p_budget_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to delete a budget.' using errcode = '42501';
  end if;
  delete from public.budgets b where b.id = p_budget_id and b.user_id = v_user;
  if not found and exists (select 1 from public.budgets b where b.id = p_budget_id) then
    raise exception 'You can only delete your own budgets.' using errcode = '42501';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: bills
-- ---------------------------------------------------------------------------------------------

-- Adds (p_bill_id null; idempotent per p_request_id) or changes one of your bills, due next on
-- p_next_due (overdue is fine: it counts until you mark it paid). Saving starts its due dates
-- afresh from p_next_due. Returns its id.
create or replace function public.save_recurring_bill(
  p_bill_id uuid,
  p_request_id uuid,
  p_name text,
  p_amount_paise bigint,
  p_category text,
  p_frequency text,
  p_next_due date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_name text := private.clean_single_line(p_name);
  v_current public.recurring_bills;
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save a bill.' using errcode = '42501';
  end if;
  if p_bill_id is null then
    if p_request_id is null then
      raise exception 'A request id is required.' using errcode = '22023';
    end if;
    select b.id into v_id from public.recurring_bills b where b.user_id = v_user and b.creation_request_id = p_request_id;
    if v_id is not null then
      return v_id;
    end if;
  end if;
  if v_name is null or char_length(v_name) > 60 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Give the bill a name of up to 60 characters.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'Enter the bill''s amount: more than ₹0, up to ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_frequency is null or p_frequency not in ('once', 'weekly', 'monthly', 'quarterly', 'yearly') then
    raise exception 'Pick how often the bill comes.' using errcode = '22023';
  end if;
  if p_next_due is null or p_next_due < date '2000-01-01' or p_next_due > current_date + 3660 then
    raise exception 'Pick the day the bill is next due (within ten years).' using errcode = '22023';
  end if;

  if p_bill_id is not null then
    select * into v_current from public.recurring_bills b where b.id = p_bill_id for update;
    if not found or v_current.user_id <> v_user then
      raise exception 'You can only change your own bills.' using errcode = '42501';
    end if;
  elsif (select count(*) from public.recurring_bills b where b.user_id = v_user) >= 50 then
    raise exception 'You can have up to 50 bills.' using errcode = '22023';
  end if;
  if p_category is null
     or (not private.category_usable(v_user, p_category) and (p_bill_id is null or p_category is distinct from v_current.category)) then
    raise exception 'Pick one of your categories.' using errcode = '22023';
  end if;

  if p_bill_id is null then
    insert into public.recurring_bills (user_id, name, amount_paise, category, frequency, first_due, creation_request_id)
    values (v_user, v_name, p_amount_paise, p_category, p_frequency, p_next_due, p_request_id)
    returning id into v_id;
    return v_id;
  end if;
  update public.recurring_bills
     set name = v_name,
         amount_paise = p_amount_paise,
         category = p_category,
         frequency = p_frequency,
         first_due = p_next_due,
         paid_through = null,
         updated_at = now()
   where id = p_bill_id;
  return p_bill_id;
end;
$$;

-- Deletes one of your bills (the expenses its payments were recorded as stay).
create or replace function public.delete_recurring_bill(p_bill_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to delete a bill.' using errcode = '42501';
  end if;
  delete from public.recurring_bills b where b.id = p_bill_id and b.user_id = v_user;
  if not found and exists (select 1 from public.recurring_bills b where b.id = p_bill_id) then
    raise exception 'You can only delete your own bills.' using errcode = '42501';
  end if;
end;
$$;

-- Marks a bill's next due date (p_due_on: it must still be the next one, PKY35) paid on
-- p_paid_on, for p_amount_paise. With p_record, the payment is also recorded as a personal expense
-- in the bill's category (paid with p_payment_method), in the same step: from then on it's in your
-- spending and out of your balance, and no longer an upcoming bill. Idempotent per p_request_id.
-- Returns { payment_id, expense_id, next_due }.
create or replace function public.pay_recurring_bill(
  p_bill_id uuid,
  p_request_id uuid,
  p_due_on date,
  p_paid_on date,
  p_amount_paise bigint,
  p_record boolean,
  p_payment_method text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_bill public.recurring_bills;
  v_payment public.recurring_bill_payments;
  v_expense uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to mark a bill paid.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  select * into v_bill from public.recurring_bills b where b.id = p_bill_id for update;
  if not found or v_bill.user_id <> v_user then
    raise exception 'You can only mark your own bills paid.' using errcode = '42501';
  end if;
  select * into v_payment from public.recurring_bill_payments x where x.user_id = v_user and x.creation_request_id = p_request_id;
  if found then
    return jsonb_build_object('payment_id', v_payment.id, 'expense_id', v_payment.personal_expense_id,
                              'next_due', private.bill_next_due(v_bill.frequency, v_bill.first_due, v_bill.paid_through));
  end if;
  if p_due_on is distinct from private.bill_next_due(v_bill.frequency, v_bill.first_due, v_bill.paid_through) then
    raise exception 'This bill''s next due date has changed. Look at it again.' using errcode = 'PKY35';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'Enter what you paid: more than ₹0, up to ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on < date '2000-01-01' or p_paid_on > current_date + 1 then
    raise exception 'Pick the day you paid it (not in the future).' using errcode = '22023';
  end if;
  if coalesce(p_record, false) then
    v_expense := (public.save_personal_expense(null, p_request_id, null, v_bill.name, null, v_bill.category, null,
                                               p_payment_method, p_amount_paise, p_paid_on) ->> 'id')::uuid;
  end if;
  insert into public.recurring_bill_payments (bill_id, user_id, due_on, paid_on, amount_paise, personal_expense_id, creation_request_id)
  values (v_bill.id, v_user, p_due_on, p_paid_on, p_amount_paise, v_expense, p_request_id)
  returning * into v_payment;
  update public.recurring_bills set paid_through = p_due_on, updated_at = now() where id = v_bill.id;
  return jsonb_build_object('payment_id', v_payment.id, 'expense_id', v_expense,
                            'next_due', private.bill_next_due(v_bill.frequency, v_bill.first_due, p_due_on));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: savings
-- ---------------------------------------------------------------------------------------------

-- Sets money aside ('reserve'), uses some of it ('release') or records some moved out of your
-- balance ('moved_out'). You can't use or move out more than you have set aside (PKY34).
-- Idempotent per p_request_id. Returns its id.
create or replace function public.save_savings_move(
  p_request_id uuid,
  p_kind text,
  p_amount_paise bigint,
  p_moved_on date,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_note text := private.clean_single_line(p_note);
  v_id uuid;
begin
  if v_user is null or not exists (select 1 from public.profiles p where p.id = v_user) then
    raise exception 'Sign in to save money aside.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  -- One change to your savings at a time, so two can't both take the last rupee.
  perform pg_advisory_xact_lock(hashtextextended('pocky:savings:' || v_user::text, 0));
  select s.id into v_id from public.savings_moves s where s.user_id = v_user and s.creation_request_id = p_request_id;
  if v_id is not null then
    return v_id;
  end if;
  if p_kind is null or p_kind not in ('reserve', 'release', 'moved_out') then
    raise exception 'Choose what to do with your savings.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'Enter an amount: more than ₹0, up to ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_moved_on is null or p_moved_on < date '2000-01-01' or p_moved_on > current_date + 1 then
    raise exception 'Pick the day (not in the future).' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) > 100 or v_note ~ '[[:cntrl:]]') then
    raise exception 'Keep the note to 100 characters.' using errcode = '22023';
  end if;
  if p_kind <> 'reserve' and p_amount_paise > private.savings_reserved(v_user) then
    raise exception 'That''s more than you have set aside.' using errcode = 'PKY34';
  end if;
  insert into public.savings_moves (user_id, kind, amount_paise, moved_on, note, creation_request_id)
  values (v_user, p_kind, p_amount_paise, p_moved_on, v_note, p_request_id)
  returning id into v_id;
  return v_id;
end;
$$;

-- Undoes one of your savings moves. Undoing money set aside that you've since used or moved out
-- would leave less than nothing set aside: refused (PKY34).
create or replace function public.delete_savings_move(p_move_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_move public.savings_moves;
begin
  if v_user is null then
    raise exception 'Sign in to change your savings.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pocky:savings:' || v_user::text, 0));
  select * into v_move from public.savings_moves s where s.id = p_move_id;
  if not found then
    return;
  end if;
  if v_move.user_id <> v_user then
    raise exception 'You can only change your own savings.' using errcode = '42501';
  end if;
  if v_move.kind = 'reserve' and private.savings_reserved(v_user) - v_move.amount_paise < 0 then
    raise exception 'You''ve used or moved out some of this since, so it can''t be undone.' using errcode = 'PKY34';
  end if;
  delete from public.savings_moves s where s.id = p_move_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: the overview
-- ---------------------------------------------------------------------------------------------

-- Everything the budgets page and the dashboard show, worked out as of p_today (your local date;
-- null: the database's). See the definitions at the top. Returns:
-- { today, month: { starts_on, ends_on, spent_paise, personal_paise, group_paise },
--   week: { starts_on, ends_on }, settings (null until saved),
--   balance: null | { checkin, since: { personal_paise, group_paid_paise, payments_sent_paise,
--            payments_received_paise, refunds_received_paise, savings_moved_out_paise }, available_paise },
--   checkins (the latest 10), savings: { reserved_paise, this_month_paise, planned_paise, target_paise, moves },
--   groups: { owe_paise, owed_paise }, bills, bills_due: { total_paise, items },
--   safe_to_spend: null | { amount_paise, alert_below_paise, below_alert },
--   budgets, categories }
create or replace function public.get_money_overview(p_today date default null)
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
  v_checkin public.balance_checkins;
  v_month_start date;
  v_month_end date;
  v_week_start date := date_trunc('week', coalesce(p_today, current_date))::date;
  v_balance jsonb;
  v_available bigint;
  v_reserved bigint;
  v_saved_month bigint;
  v_planned bigint;
  v_owe bigint;
  v_owed bigint;
  v_due bigint;
  v_safe jsonb;
begin
  if v_user is null then
    raise exception 'Sign in to see your budgets.' using errcode = '42501';
  end if;
  if v_today not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'That isn''t a date Pocky can work with.' using errcode = '22023';
  end if;

  select * into v_settings from public.money_settings s where s.user_id = v_user;
  select m.starts_on, m.ends_on into v_month_start, v_month_end
    from private.budget_month(v_today, coalesce(v_settings.month_start_day, 1)) m;

  -- Available balance: your latest balance, and the money in and out recorded after it.
  select * into v_checkin from public.balance_checkins c where c.user_id = v_user order by c.created_at desc, c.id desc limit 1;
  if found then
    select v_checkin.balance_paise + coalesce(sum(l.amount_paise), 0)::bigint,
           jsonb_build_object(
             'checkin', jsonb_build_object('id', v_checkin.id, 'balance_paise', v_checkin.balance_paise,
                                           'as_of', v_checkin.as_of, 'created_at', v_checkin.created_at),
             'since', jsonb_build_object(
               'personal_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'personal_paid'), 0)::bigint,
               'group_paid_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'paid'), 0)::bigint,
               'payments_sent_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'payment_sent'), 0)::bigint,
               'payments_received_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'payment_received'), 0)::bigint,
               'refunds_received_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'refund_received'), 0)::bigint,
               'savings_moved_out_paise', coalesce(sum(l.amount_paise) filter (where l.line = 'savings_moved_out'), 0)::bigint))
      into v_available, v_balance
      from private.money_lines(v_user) l
     where l.kind = 'cash'
       and (l.on_date > v_checkin.as_of or (l.on_date = v_checkin.as_of and l.recorded_at > v_checkin.created_at));
    v_balance := v_balance || jsonb_build_object('available_paise', v_available);
  end if;

  -- Savings: set aside now, and this month's (what you set aside in it, less what you used).
  v_reserved := private.savings_reserved(v_user);
  select greatest(0, coalesce(sum(case s.kind when 'reserve' then s.amount_paise when 'release' then -s.amount_paise else 0 end), 0))::bigint
    into v_saved_month
    from public.savings_moves s
   where s.user_id = v_user and s.moved_on between v_month_start and v_month_end;
  v_planned := case v_settings.reserve_kind
                 when 'amount' then v_settings.reserve_amount_paise
                 when 'percent' then v_settings.monthly_income_paise * v_settings.reserve_percent / 100
               end;

  -- Your groups: what you owe, and what you're owed (not counted until it's paid to you).
  select coalesce(sum(greatest(0, -b.balance)), 0)::bigint, coalesce(sum(greatest(0, b.balance)), 0)::bigint
    into v_owe, v_owed
    from (select private.member_balance_paise(m.id) as balance
            from public.group_members m
           where m.user_id = v_user and m.status = 'active') b;

  -- Upcoming bills: every unpaid due date up to the end of the month.
  select coalesce(sum(b.amount_paise), 0)::bigint into v_due
    from public.recurring_bills b
    cross join lateral private.bill_due_dates(b.frequency, b.first_due, b.paid_through, v_month_end) d
   where b.user_id = v_user;

  if v_checkin.id is not null then
    v_safe := jsonb_build_object(
      'amount_paise', v_available - v_reserved - v_owe - v_due,
      'alert_below_paise', v_settings.alert_below_paise,
      'below_alert', v_settings.alert_below_paise is not null and v_available - v_reserved - v_owe - v_due < v_settings.alert_below_paise);
  end if;

  return (
    with spent as materialized (
      select l.line, l.on_date, l.category, l.amount_paise from private.money_lines(v_user) l where l.kind = 'spent'
    )
    select jsonb_build_object(
      'today', v_today,
      'month', jsonb_build_object(
        'starts_on', v_month_start,
        'ends_on', v_month_end,
        'spent_paise', (select coalesce(sum(s.amount_paise), 0)::bigint from spent s where s.on_date between v_month_start and v_month_end),
        'personal_paise', (select coalesce(sum(s.amount_paise), 0)::bigint from spent s
                            where s.line = 'personal' and s.on_date between v_month_start and v_month_end),
        'group_paise', (select coalesce(sum(s.amount_paise), 0)::bigint from spent s
                         where s.line <> 'personal' and s.on_date between v_month_start and v_month_end)),
      'week', jsonb_build_object('starts_on', v_week_start, 'ends_on', v_week_start + 6),
      'settings', case when v_settings.user_id is not null then jsonb_build_object(
        'version', v_settings.version,
        'monthly_income_paise', v_settings.monthly_income_paise,
        'savings_target_paise', v_settings.savings_target_paise,
        'reserve_kind', v_settings.reserve_kind,
        'reserve_amount_paise', v_settings.reserve_amount_paise,
        'reserve_percent', v_settings.reserve_percent,
        'alert_below_paise', v_settings.alert_below_paise,
        'month_start_day', v_settings.month_start_day) end,
      'balance', v_balance,
      'checkins', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'balance_paise', c.balance_paise, 'as_of', c.as_of, 'created_at', c.created_at)
                         order by c.created_at desc, c.id desc)
          from (select * from public.balance_checkins c where c.user_id = v_user order by c.created_at desc, c.id desc limit 10) c
      ), '[]'::jsonb),
      'savings', jsonb_build_object(
        'reserved_paise', v_reserved,
        'this_month_paise', v_saved_month,
        'planned_paise', v_planned,
        'target_paise', coalesce(v_settings.savings_target_paise, 0),
        'moves', coalesce((
          select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'amount_paise', s.amount_paise, 'moved_on', s.moved_on,
                                              'note', s.note, 'created_at', s.created_at)
                           order by s.moved_on desc, s.created_at desc)
            from (select * from public.savings_moves s where s.user_id = v_user order by s.moved_on desc, s.created_at desc limit 50) s
        ), '[]'::jsonb)),
      'groups', jsonb_build_object('owe_paise', v_owe, 'owed_paise', v_owed),
      'bills', coalesce((
        select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'amount_paise', b.amount_paise, 'category', b.category,
                                            'frequency', b.frequency, 'next_due', b.next_due, 'paid_through', b.paid_through)
                         order by b.next_due nulls last, lower(b.name), b.id)
          from (select b.*, private.bill_next_due(b.frequency, b.first_due, b.paid_through) as next_due
                  from public.recurring_bills b where b.user_id = v_user) b
      ), '[]'::jsonb),
      'bills_due', jsonb_build_object(
        'total_paise', v_due,
        'items', coalesce((
          select jsonb_agg(jsonb_build_object('bill_id', b.id, 'name', b.name, 'category', b.category, 'amount_paise', b.amount_paise,
                                              'due_on', d.d, 'overdue', d.d < v_today)
                           order by d.d, lower(b.name), b.id)
            from public.recurring_bills b
            cross join lateral private.bill_due_dates(b.frequency, b.first_due, b.paid_through, v_month_end) d(d)
           where b.user_id = v_user
        ), '[]'::jsonb)),
      'safe_to_spend', v_safe,
      'budgets', coalesce((
        select jsonb_agg(jsonb_build_object(
                 'id', x.id, 'category', x.category, 'period', x.period, 'amount_paise', x.amount_paise, 'name', x.name,
                 'starts_on', x.s, 'ends_on', x.e,
                 'state', case when v_today < x.s then 'upcoming' when v_today > x.e then 'ended' else 'current' end,
                 'spent_paise', x.spent,
                 'level', case when x.spent >= x.amount_paise then 'reached'
                               when x.spent * 100 >= x.amount_paise * 80 then 'warning'
                               else 'ok' end)
               order by case x.period when 'month' then 0 when 'week' then 1 else 2 end, x.category is not null,
                        x.position nulls last, lower(x.category_name), x.s, x.id)
          from (
            select b.id, b.category, b.period, b.amount_paise, b.name, w.s, w.e, c.position, c.name as category_name,
                   (select coalesce(sum(sp.amount_paise), 0)::bigint from spent sp
                     where sp.on_date between w.s and w.e and (b.category is null or sp.category = b.category)) as spent
              from public.budgets b
              left join public.personal_categories c on c.id = b.category
              cross join lateral (
                select case b.period when 'month' then v_month_start when 'week' then v_week_start else b.starts_on end as s,
                       case b.period when 'month' then v_month_end when 'week' then v_week_start + 6 else b.ends_on end as e
              ) w
             where b.user_id = v_user
          ) x
      ), '[]'::jsonb),
      'categories', coalesce((
        select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'emoji', c.emoji, 'built_in', c.user_id is null,
                                            'archived', c.archived_at is not null)
                         order by c.position nulls last, lower(c.name), c.id)
          from public.personal_categories c
         where c.user_id is null or c.user_id = v_user
      ), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.save_money_settings(integer, bigint, bigint, text, bigint, integer, bigint, integer) from public, anon;
revoke all on function public.record_balance(uuid, bigint, date) from public, anon;
revoke all on function public.save_budget(uuid, text, text, bigint, date, date, text) from public, anon;
revoke all on function public.delete_budget(uuid) from public, anon;
revoke all on function public.save_recurring_bill(uuid, uuid, text, bigint, text, text, date) from public, anon;
revoke all on function public.delete_recurring_bill(uuid) from public, anon;
revoke all on function public.pay_recurring_bill(uuid, uuid, date, date, bigint, boolean, text) from public, anon;
revoke all on function public.save_savings_move(uuid, text, bigint, date, text) from public, anon;
revoke all on function public.delete_savings_move(uuid) from public, anon;
revoke all on function public.get_money_overview(date) from public, anon;

grant execute on function public.save_money_settings(integer, bigint, bigint, text, bigint, integer, bigint, integer) to authenticated;
grant execute on function public.record_balance(uuid, bigint, date) to authenticated;
grant execute on function public.save_budget(uuid, text, text, bigint, date, date, text) to authenticated;
grant execute on function public.delete_budget(uuid) to authenticated;
grant execute on function public.save_recurring_bill(uuid, uuid, text, bigint, text, text, date) to authenticated;
grant execute on function public.delete_recurring_bill(uuid) to authenticated;
grant execute on function public.pay_recurring_bill(uuid, uuid, date, date, bigint, boolean, text) to authenticated;
grant execute on function public.save_savings_move(uuid, text, bigint, date, text) to authenticated;
grant execute on function public.delete_savings_move(uuid) to authenticated;
grant execute on function public.get_money_overview(date) to authenticated;
