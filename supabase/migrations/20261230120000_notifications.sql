-- Pocky · Phase 12 · Notifications
--
-- What happened that concerns you, in one list: in the app (the bell, /app/notifications), live
-- over Supabase Realtime, and as a push notification on the devices where you turned them on.
--
-- Kinds, and who gets them (never whoever did it):
--   group_invitation            you were added to a group (or joined one you'd been invited to by
--                               phone, on signing up)
--   new_member                  someone joined or was added to a group you're in
--   expense_added               an expense was added to a group you're in that you aren't part of
--   expense_awaiting_approval   an expense (or a correction of one) waits for your answer
--   expense_disputed            someone disputed, or asked for a correction to, an expense you added
--   expense_approved            an expense you're in (or added) was approved by everyone in it
--   settlement_plan_created     a group's expenses were finalized and you have something to pay or
--                               receive in its plan
--   payment_confirmation_requested   someone says they paid you: confirm it
--   payment_marked_paid         a payment you made was confirmed (or recorded as received)
--   budget_approaching          one of your budgets reached 80% (this period, at its amount)
--   budget_exceeded             one of your budgets reached 100%
--   settlement_reminder         you still owe in an open settlement round: 3 days after it was
--                               finalized, then weekly until you've paid
--
-- Group notifications come from the group's activity (one trigger on group_activity: every action
-- that the feed shows already writes a row there, in the same transaction). Budget alerts are
-- checked whenever your spending changes (a personal expense, or your share of a group expense
-- posted). Reminders are sent by a daily job (pg_cron, 09:00 IST).
--
-- Preferences (notification_preferences): each kind on or off in the app, and as a push
-- notification. Missing rows mean on. A kind that's off isn't recorded at all.
--
-- Push: push_tokens holds the Firebase Cloud Messaging token of each device where you turned push
-- notifications on. A new notification that wants a push (its kind's push preference is on, you
-- have a device, and push is configured on this project) is marked push_status 'pending', and the
-- database asks the send-push Edge Function to deliver it (pg_net, after commit). The function
-- needs the project's Firebase service account; the database needs to know where the function is:
-- the Vault secrets 'pocky_functions_url' and 'pocky_service_role_key' (README: Push
-- notifications). Without them nothing is pending and nothing is sent: the in-app list still works.
--
-- Live: each new notification is broadcast on the private Realtime channel "user:<your id>"
-- (content-free: {id, kind}); only you can join it.
--
-- Tables are readable by their owner only and written only through the functions below.
-- Error codes: 42501 not signed in · 22023 a value that isn't valid.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create or replace function private.notification_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'group_invitation', 'new_member',
    'expense_added', 'expense_awaiting_approval', 'expense_disputed', 'expense_approved',
    'settlement_plan_created', 'payment_confirmation_requested', 'payment_marked_paid', 'settlement_reminder',
    'budget_approaching', 'budget_exceeded'
  ];
$$;

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  -- The group it's about (none for budgets).
  group_id uuid references public.groups (id) on delete cascade,
  -- Who did it (none for budgets and reminders).
  actor_id uuid references public.profiles (id) on delete set null,
  -- What the app and the push message say it is: names, titles and amounts as they were.
  data jsonb not null default '{}'::jsonb,
  -- Where it leads in the app.
  link text not null,
  -- Sent once per key: a budget's level in a period, a reminder's week.
  dedupe_key text,
  -- The moment it was written (not the transaction's start): one action's notifications keep
  -- their order.
  created_at timestamptz not null default clock_timestamp(),
  read_at timestamptz,
  -- Push delivery: null (no push wanted), pending, sending, sent, failed or skipped (push isn't
  -- configured, or no device took it).
  push_status text,
  push_attempts integer not null default 0,
  pushed_at timestamptz,

  constraint notifications_kind_valid check (kind = any (private.notification_kinds())),
  constraint notifications_data_object check (jsonb_typeof(data) = 'object'),
  constraint notifications_link_valid check (link ~ '^/app(/[A-Za-z0-9/_?=&.-]*)?$' and char_length(link) <= 300),
  constraint notifications_push_status_valid check (push_status is null or push_status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  constraint notifications_dedupe_valid check (dedupe_key is null or char_length(dedupe_key) between 1 and 200)
);

comment on table public.notifications is
  'What happened that concerns a person: written by the database (group activity, budgets, reminders), read and marked read by them.';

create index notifications_latest on public.notifications (user_id, created_at desc, id desc);
create index notifications_unread on public.notifications (user_id) where read_at is null;
create unique index notifications_once on public.notifications (user_id, dedupe_key) where dedupe_key is not null;
create index notifications_push_pending on public.notifications (created_at) where push_status in ('pending', 'sending');

create table public.notification_preferences (
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  -- In the app's list (and so anywhere): off means it isn't recorded.
  enabled boolean not null default true,
  -- As a push notification, on devices where push is on.
  push boolean not null default true,
  updated_at timestamptz not null default now(),

  primary key (user_id, kind),
  constraint notification_preferences_kind_valid check (kind = any (private.notification_kinds()))
);

comment on table public.notification_preferences is
  'Which notifications a person wants, in the app and as push notifications. Missing rows mean on.';

create table public.push_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  -- The device's Firebase Cloud Messaging registration token.
  token text not null,
  -- How the person recognises the device: "Chrome on Android".
  label text,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),

  constraint push_tokens_token_unique unique (token),
  constraint push_tokens_token_valid check (char_length(token) between 20 and 4096 and token !~ '[[:space:][:cntrl:]]'),
  constraint push_tokens_label_valid check (label is null or (char_length(label) between 1 and 80 and label !~ '[[:cntrl:]]'))
);

comment on table public.push_tokens is
  'Devices where a person turned on push notifications (Firebase Cloud Messaging tokens).';

create index push_tokens_by_user on public.push_tokens (user_id);

alter table public.notifications enable row level security;
alter table public.notification_preferences enable row level security;
alter table public.push_tokens enable row level security;

revoke all on table public.notifications, public.notification_preferences, public.push_tokens from anon, authenticated;
grant select on table public.notifications, public.notification_preferences, public.push_tokens to authenticated;

create policy "People read their own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "People read their own notification preferences" on public.notification_preferences
  for select to authenticated using (user_id = (select auth.uid()));
create policy "People read their own devices" on public.push_tokens
  for select to authenticated using (user_id = (select auth.uid()));

-- Realtime: "user:<id>" is yours alone. As with groups, no client can send on it.
create policy "People receive their own notifications"
  on realtime.messages
  for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and (select realtime.topic()) = 'user:' || (select auth.uid())::text
  );

-- ---------------------------------------------------------------------------------------------
-- Writing a notification
-- ---------------------------------------------------------------------------------------------

-- A Vault secret, or null when it isn't set.
create or replace function private.app_secret(p_name text)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select nullif(btrim(s.decrypted_secret), '') from vault.decrypted_secrets s where s.name = p_name limit 1;
$$;

-- Whether this project can send push notifications at all (the database knows where send-push is).
create or replace function private.push_configured()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select private.app_secret('pocky_functions_url') is not null and private.app_secret('pocky_service_role_key') is not null;
$$;

-- Records a notification for p_user (unless it's their own doing, the kind is off for them, or one
-- with the same dedupe key was already sent), and broadcasts it on their channel.
create or replace function private.notify(
  p_user uuid,
  p_kind text,
  p_group uuid,
  p_actor uuid,
  p_data jsonb,
  p_link text,
  p_dedupe text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_pref public.notification_preferences;
  v_push boolean;
  v_id uuid;
begin
  if p_user is null or p_user is not distinct from p_actor then
    return null;
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user) then
    return null;
  end if;
  select * into v_pref from public.notification_preferences n where n.user_id = p_user and n.kind = p_kind;
  if found and not v_pref.enabled then
    return null;
  end if;
  v_push := coalesce(v_pref.push, true)
            and exists (select 1 from public.push_tokens t where t.user_id = p_user)
            and private.push_configured();

  insert into public.notifications (user_id, kind, group_id, actor_id, data, link, dedupe_key, push_status)
  values (p_user, p_kind, p_group, p_actor, coalesce(p_data, '{}'::jsonb), p_link, p_dedupe, case when v_push then 'pending' end)
  on conflict (user_id, dedupe_key) where dedupe_key is not null do nothing
  returning id into v_id;

  if v_id is not null then
    perform realtime.send(jsonb_build_object('id', v_id, 'kind', p_kind), 'notification', 'user:' || p_user::text, true);
  end if;
  return v_id;
end;
$$;

-- How a member is named in a notification: their profile's name, else the name they were invited
-- under, else their masked number.
create or replace function private.notify_member_name(p_member_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(nullif(p.full_name, ''), m.invited_name, private.mask_phone(m.phone), 'Someone')
    from public.group_members m
    left join public.profiles p on p.id = m.user_id
   where m.id = p_member_id;
$$;

create or replace function private.notify_user_name(p_user uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select nullif(p.full_name, '') from public.profiles p where p.id = p_user), 'Someone');
$$;

create or replace function private.notify_group(p_group uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji) from public.groups g where g.id = p_group;
$$;

-- An expense as notifications show it, from its latest version.
create or replace function private.notify_expense(p_expense uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'id', e.id,
           'title', coalesce(v.expense_snapshot ->> 'title', e.title),
           'amount_paise', coalesce((v.expense_snapshot ->> 'total_amount_paise')::bigint, e.total_amount_paise),
           'category', coalesce(v.expense_snapshot ->> 'category', e.category),
           'version', e.latest_version)
    from public.expenses e
    left join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
   where e.id = p_expense;
$$;

-- Everyone (with an account) who must answer the expense's latest version and hasn't accepted it.
create or replace function private.expense_waiting_on(p_expense uuid)
returns table (user_id uuid, member_id uuid, share_paise bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, m.id,
         coalesce((select sum((p.value ->> 'share_paise')::bigint)
                     from jsonb_array_elements(coalesce(v.expense_snapshot -> 'participants', '[]'::jsonb)) p
                    where (p.value ->> 'member_id')::uuid = m.id), 0)::bigint
    from public.expenses e
    join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
    join public.group_members m on m.id = any (private.version_approvers(v.expense_snapshot))
   where e.id = p_expense
     and v.status = 'pending'
     and m.user_id is not null
     and m.status = 'active'
     and not exists (select 1 from private.version_responses(e.id, v.version_number) r
                      where r.member_id = m.id and r.decision = 'accepted');
$$;

-- ---------------------------------------------------------------------------------------------
-- Group activity → notifications
-- ---------------------------------------------------------------------------------------------
create or replace function private.notify_from_activity(a public.group_activity)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group jsonb := private.notify_group(a.group_id);
  v_actor_name text := case when a.actor_id is not null then private.notify_user_name(a.actor_id) end;
  v_member public.group_members;
  v_expense public.expenses;
  v_exp jsonb;
  v_link text;
  v_settlement public.settlements;
  v_round uuid;
  v_number integer;
  r record;
begin
  if v_group is null then
    return;
  end if;

  case a.kind
  when 'member_added', 'member_joined' then
    select * into v_member from public.group_members m where m.id = (a.details ->> 'member_id')::uuid;
    if not found or v_member.user_id is null then
      return;
    end if;
    -- The person themselves: added by someone, or arriving through an invitation by phone.
    if a.kind = 'member_added' or (a.details ->> 'via') is null then
      perform private.notify(v_member.user_id, 'group_invitation', a.group_id,
                             case when a.kind = 'member_added' then a.actor_id else v_member.added_by end,
                             jsonb_build_object('group', v_group,
                                                'actor', private.notify_user_name(case when a.kind = 'member_added' then a.actor_id else v_member.added_by end)),
                             '/app/groups/' || a.group_id::text,
                             'group_invitation:' || v_member.id::text || ':' || coalesce(v_member.joined_at::text, ''));
    end if;
    -- Everyone else in the group.
    for r in
      select m.user_id from public.group_members m
       where m.group_id = a.group_id and m.status = 'active' and m.user_id is not null and m.user_id <> v_member.user_id
    loop
      perform private.notify(r.user_id, 'new_member', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group,
                                                'member', private.notify_member_name(v_member.id),
                                                'member_user_id', v_member.user_id,
                                                'actor', case when a.kind = 'member_added' then v_actor_name end),
                             '/app/groups/' || a.group_id::text);
    end loop;

  when 'expense_created', 'expense_revised' then
    select * into v_expense from public.expenses e where e.id = (a.details ->> 'expense_id')::uuid;
    if not found then
      return;
    end if;
    v_exp := private.notify_expense(v_expense.id);
    v_link := '/app/groups/' || a.group_id::text || '/expenses/' || v_expense.id::text;
    for r in select * from private.expense_waiting_on(v_expense.id) loop
      perform private.notify(r.user_id, 'expense_awaiting_approval', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group, 'expense', v_exp, 'actor', v_actor_name,
                                                'share_paise', r.share_paise, 'corrected', a.kind = 'expense_revised',
                                                'reason', a.details ->> 'reason'),
                             v_link,
                             'awaiting:' || v_expense.id::text || ':' || v_expense.latest_version::text);
    end loop;
    if a.kind = 'expense_created' then
      -- Everyone else in the group, who isn't asked about it.
      for r in
        select m.user_id from public.group_members m
         where m.group_id = a.group_id and m.status = 'active' and m.user_id is not null
           and not exists (
             select 1 from public.expense_versions v
              where v.expense_id = v_expense.id and v.version_number = v_expense.latest_version
                and m.id = any (private.version_approvers(v.expense_snapshot)))
      loop
        perform private.notify(r.user_id, 'expense_added', a.group_id, a.actor_id,
                               jsonb_build_object('group', v_group, 'expense', v_exp, 'actor', v_actor_name),
                               v_link);
      end loop;
    end if;

  when 'expense_disputed' then
    select * into v_expense from public.expenses e where e.id = (a.details ->> 'expense_id')::uuid;
    if not found then
      return;
    end if;
    perform private.notify(v_expense.created_by, 'expense_disputed', a.group_id, a.actor_id,
                           jsonb_build_object('group', v_group, 'expense', private.notify_expense(v_expense.id),
                                              'actor', coalesce(v_actor_name, a.details ->> 'name', private.notify_member_name((a.details ->> 'member_id')::uuid)),
                                              'reason', a.details ->> 'reason',
                                              'correction', coalesce((a.details ->> 'correction')::boolean, false)),
                           '/app/groups/' || a.group_id::text || '/expenses/' || v_expense.id::text);

  when 'expense_approved' then
    select * into v_expense from public.expenses e where e.id = (a.details ->> 'expense_id')::uuid;
    if not found then
      return;
    end if;
    v_exp := private.notify_expense(v_expense.id);
    for r in
      select distinct u.user_id from (
        select m.user_id
          from public.expense_versions v
          join public.group_members m on m.id = any (private.version_approvers(v.expense_snapshot))
         where v.expense_id = v_expense.id and v.version_number = (a.details ->> 'version')::integer
           and m.status = 'active'
        union
        select v_expense.created_by
      ) u
       where u.user_id is not null
    loop
      perform private.notify(r.user_id, 'expense_approved', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group, 'expense', v_exp,
                                                'corrected', coalesce((a.details ->> 'corrected')::boolean, false)),
                             '/app/groups/' || a.group_id::text || '/expenses/' || v_expense.id::text,
                             'approved:' || v_expense.id::text || ':' || (a.details ->> 'version'));
    end loop;

  when 'payment_recorded', 'settlement_completed' then
    select * into v_settlement from public.settlements s where s.id = (a.details ->> 'settlement_id')::uuid;
    if not found then
      return;
    end if;
    if a.kind = 'payment_recorded' and v_settlement.status = 'pending' then
      -- Whoever was paid: confirm it.
      perform private.notify((select m.user_id from public.group_members m where m.id = v_settlement.to_member_id),
                             'payment_confirmation_requested', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group, 'settlement_id', v_settlement.id,
                                                'amount_paise', v_settlement.amount_paise,
                                                'actor', private.notify_member_name(v_settlement.from_member_id),
                                                'actor_user_id', (select m.user_id from public.group_members m where m.id = v_settlement.from_member_id)),
                             '/app/settlements',
                             'confirm:' || v_settlement.id::text);
    elsif v_settlement.status = 'confirmed' then
      -- Whoever paid: it counts.
      perform private.notify((select m.user_id from public.group_members m where m.id = v_settlement.from_member_id),
                             'payment_marked_paid', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group, 'settlement_id', v_settlement.id,
                                                'amount_paise', v_settlement.amount_paise,
                                                'actor', private.notify_member_name(v_settlement.to_member_id),
                                                'actor_user_id', (select m.user_id from public.group_members m where m.id = v_settlement.to_member_id),
                                                'mode', case when a.kind = 'settlement_completed' then 'confirmed' else 'recorded' end),
                             '/app/groups/' || a.group_id::text || '/ledger',
                             'paid:' || v_settlement.id::text);
    end if;

  when 'settlement_round_finalized' then
    v_round := (a.details ->> 'round_id')::uuid;
    v_number := (a.details ->> 'number')::integer;
    for r in
      select m.user_id,
             coalesce((select sum(t.amount_paise) from public.settlement_round_transfers t where t.round_id = v_round and t.from_member_id = m.id), 0)::bigint as pay,
             coalesce((select sum(t.amount_paise) from public.settlement_round_transfers t where t.round_id = v_round and t.to_member_id = m.id), 0)::bigint as receive
        from public.settlement_round_balances b
        join public.group_members m on m.id = b.member_id
       where b.round_id = v_round and m.user_id is not null and m.status = 'active'
         -- Only who pays or receives something in it.
         and exists (select 1 from public.settlement_round_transfers t
                      where t.round_id = v_round and (t.from_member_id = m.id or t.to_member_id = m.id))
    loop
      perform private.notify(r.user_id, 'settlement_plan_created', a.group_id, a.actor_id,
                             jsonb_build_object('group', v_group, 'round', jsonb_build_object('id', v_round, 'number', v_number),
                                                'actor', v_actor_name, 'pay_paise', r.pay, 'receive_paise', r.receive),
                             '/app/groups/' || a.group_id::text || '/settle',
                             'round:' || v_round::text);
    end loop;

  else
    null;
  end case;
end;
$$;

-- Notifications must never stop what caused them: a failure is logged, and the action stands.
create or replace function private.group_activity_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.notify_from_activity(new);
  exception when others then
    raise warning 'Pocky: notifications for activity % (%) failed: %', new.id, new.kind, sqlerrm;
  end;
  return null;
end;
$$;

create trigger group_activity_notify
  after insert on public.group_activity
  for each row execute function private.group_activity_notify();

-- ---------------------------------------------------------------------------------------------
-- Budgets
-- ---------------------------------------------------------------------------------------------

-- "Today" for notifications the server sends on its own: India's date.
create or replace function private.notify_today()
returns date
language sql
stable
set search_path = ''
as $$
  select (now() at time zone 'Asia/Kolkata')::date;
$$;

-- Each current budget of p_user at 80% or more: a notification once per budget, period, level and
-- amount (as the Budgets page works it out: get_money_overview).
create or replace function private.check_budget_alerts(p_user uuid, p_today date default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := coalesce(p_today, private.notify_today());
  v_month_start date;
  v_month_end date;
  v_week_start date := date_trunc('week', v_today)::date;
  v_sent integer := 0;
  r record;
begin
  if p_user is null or not exists (select 1 from public.budgets b where b.user_id = p_user) then
    return 0;
  end if;
  select m.starts_on, m.ends_on into v_month_start, v_month_end
    from private.budget_month(v_today, coalesce((select s.month_start_day from public.money_settings s where s.user_id = p_user), 1)) m;

  for r in
    with spent as materialized (
      select l.on_date, l.category, l.amount_paise from private.money_lines(p_user) l where l.kind = 'spent'
    )
    select b.id, b.category, b.period, b.amount_paise, b.name, w.s, w.e,
           c.name as category_name, c.emoji,
           (select coalesce(sum(sp.amount_paise), 0)::bigint from spent sp
             where sp.on_date between w.s and w.e and (b.category is null or sp.category = b.category)) as spent
      from public.budgets b
      left join public.personal_categories c on c.id = b.category
      cross join lateral (
        select case b.period when 'month' then v_month_start when 'week' then v_week_start else b.starts_on end as s,
               case b.period when 'month' then v_month_end when 'week' then v_week_start + 6 else b.ends_on end as e
      ) w
     where b.user_id = p_user and v_today between w.s and w.e
  loop
    if r.spent * 100 >= r.amount_paise * 80 then
      if private.notify(p_user, case when r.spent >= r.amount_paise then 'budget_exceeded' else 'budget_approaching' end,
                        null, null,
                        jsonb_build_object('budget', jsonb_build_object(
                          'id', r.id, 'name', r.name, 'category', r.category, 'category_name', r.category_name, 'emoji', r.emoji,
                          'period', r.period, 'amount_paise', r.amount_paise, 'spent_paise', r.spent, 'starts_on', r.s, 'ends_on', r.e)),
                        '/app/budgets',
                        format('budget:%s:%s:%s:%s', r.id, r.s, case when r.spent >= r.amount_paise then 'exceeded' else 'approaching' end, r.amount_paise)) is not null then
        v_sent := v_sent + 1;
      end if;
    end if;
  end loop;
  return v_sent;
end;
$$;

create or replace function private.budget_alerts_for(p_users uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid;
begin
  foreach v_user in array coalesce(p_users, '{}') loop
    begin
      perform private.check_budget_alerts(v_user);
    exception when others then
      raise warning 'Pocky: budget alerts for % failed: %', v_user, sqlerrm;
    end;
  end loop;
end;
$$;

-- Your spending changed: a personal expense posted, or your share of a group expense. (On the
-- postings, not the entries: an entry is written before its postings, and spending is read from them.)
create or replace function private.personal_postings_budget_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.budget_alerts_for(array(select distinct n.user_id from new_postings n));
  return null;
end;
$$;

create trigger personal_postings_budget_alerts
  after insert on public.personal_postings
  referencing new table as new_postings
  for each statement execute function private.personal_postings_budget_alerts();

create or replace function private.postings_budget_alerts()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.budget_alerts_for(array(
    select distinct m.user_id
      from new_postings p
      join public.accounts a on a.id = p.account_id
      join public.group_members m on m.id = a.member_id
     where p.kind = 'share' and p.amount_paise < 0 and m.user_id is not null));
  return null;
end;
$$;

create trigger postings_budget_alerts
  after insert on public.postings
  referencing new table as new_postings
  for each statement execute function private.postings_budget_alerts();

-- ---------------------------------------------------------------------------------------------
-- Settlement reminders (daily)
-- ---------------------------------------------------------------------------------------------

-- Everyone who still owes in an open settlement round finalized at least 3 days ago: reminded on
-- day 3, then weekly (each reminder once). Returns how many were sent.
create or replace function private.send_settlement_reminders(p_now timestamptz default now())
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sent integer := 0;
  v_week integer;
  r record;
begin
  for r in
    select t.id as transfer_id, t.round_id, t.group_id, t.from_member_id, t.to_member_id, t.amount_paise,
           x.number, x.finalized_at, m.user_id,
           t.amount_paise - p.confirmed_paise - p.pending_paise as due
      from public.settlement_rounds x
      join public.settlement_round_transfers t on t.round_id = x.id
      join public.group_members m on m.id = t.from_member_id
      cross join lateral private.transfer_paid(t.id) p
     where x.status = 'open'
       and x.finalized_at <= p_now - interval '3 days'
       and m.user_id is not null and m.status = 'active'
  loop
    continue when r.due <= 0;
    v_week := floor(extract(epoch from (p_now - r.finalized_at - interval '3 days')) / 604800)::integer + 1;
    if private.notify(r.user_id, 'settlement_reminder', r.group_id, null,
                      jsonb_build_object('group', private.notify_group(r.group_id),
                                         'round', jsonb_build_object('id', r.round_id, 'number', r.number),
                                         'to', private.notify_member_name(r.to_member_id),
                                         'to_user_id', (select m.user_id from public.group_members m where m.id = r.to_member_id),
                                         'amount_paise', r.due,
                                         'days', floor(extract(epoch from (p_now - r.finalized_at)) / 86400)::integer),
                      '/app/groups/' || r.group_id::text || '/settle',
                      format('reminder:%s:%s', r.transfer_id, v_week)) is not null then
      v_sent := v_sent + 1;
    end if;
  end loop;
  return v_sent;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Push delivery
-- ---------------------------------------------------------------------------------------------

-- Asks the send-push Edge Function to deliver these notifications (sent by pg_net after commit).
create or replace function private.dispatch_push(p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text := private.app_secret('pocky_functions_url');
  v_key text := private.app_secret('pocky_service_role_key');
begin
  if v_url is null or v_key is null or coalesce(cardinality(p_ids), 0) = 0 then
    return;
  end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/send-push',
    body := jsonb_build_object('ids', to_jsonb(p_ids)),
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    timeout_milliseconds := 10000
  );
end;
$$;

create or replace function private.notifications_dispatch_push()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    perform private.dispatch_push(array(select n.id from new_notifications n where n.push_status = 'pending'));
  exception when others then
    raise warning 'Pocky: asking for push delivery failed: %', sqlerrm;
  end;
  return null;
end;
$$;

create trigger notifications_dispatch_push
  after insert on public.notifications
  referencing new table as new_notifications
  for each statement execute function private.notifications_dispatch_push();

-- Every 5 minutes: asks again for what's still pending (or stuck sending) after a minute, up to 3
-- tries; what's still undelivered after a day has failed.
create or replace function private.sweep_push()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications set push_status = 'failed'
   where push_status in ('pending', 'sending') and (created_at < now() - interval '1 day' or push_attempts >= 3);
  perform private.dispatch_push(array(
    select n.id from public.notifications n
     where n.push_status in ('pending', 'sending') and n.created_at < now() - interval '1 minute'
     order by n.created_at limit 500));
end;
$$;

-- Server only (send-push): claims notifications to deliver, with their recipients' devices.
create or replace function public.claim_push_notifications(p_ids uuid[], p_limit integer default 100)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  with picked as (
    select n.id from public.notifications n
     where n.push_status in ('pending', 'sending')
       and (p_ids is null or n.id = any (p_ids))
       and n.push_attempts < 3
     order by n.created_at
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
     for update skip locked
  ), claimed as (
    update public.notifications n
       set push_status = 'sending', push_attempts = n.push_attempts + 1
      from picked
     where n.id = picked.id
    returning n.*
  )
  select jsonb_agg(jsonb_build_object(
           'id', c.id, 'kind', c.kind, 'data', c.data, 'link', c.link, 'created_at', c.created_at,
           'unread', (select count(*) from public.notifications u where u.user_id = c.user_id and u.read_at is null),
           'tokens', coalesce((select jsonb_agg(t.token order by t.last_seen_at desc) from public.push_tokens t where t.user_id = c.user_id), '[]'::jsonb))
         order by c.created_at)
    into v_out
    from claimed c;
  return coalesce(v_out, '[]'::jsonb);
end;
$$;

-- Server only (send-push): what became of each, and the devices FCM says are gone.
create or replace function public.finish_push_notifications(p_results jsonb, p_dead_tokens text[] default '{}')
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.notifications n
     set push_status = r.status,
         pushed_at = case when r.status = 'sent' then now() else n.pushed_at end
    from jsonb_to_recordset(coalesce(p_results, '[]'::jsonb)) as r(id uuid, status text)
   where n.id = r.id and r.status in ('sent', 'failed', 'skipped', 'pending') and n.push_status = 'sending';
  delete from public.push_tokens t where t.token = any (coalesce(p_dead_tokens, '{}'));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API (signed in)
-- ---------------------------------------------------------------------------------------------
create or replace function private.notification_json(n public.notifications)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', n.id, 'kind', n.kind, 'group_id', n.group_id, 'data', n.data, 'link', n.link,
                            'created_at', n.created_at, 'read_at', n.read_at);
$$;

-- Your notifications, newest first: up to p_limit (0: only the count), before p_before (for more),
-- only unread ones if asked. { unread, notifications, has_more }
create or replace function public.get_notifications(p_limit integer default 50, p_before timestamptz default null, p_unread_only boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_list jsonb;
begin
  if v_user is null then
    raise exception 'Sign in to see your notifications.' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 0 and 200 then
    raise exception 'Ask for up to 200 notifications at a time.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(private.notification_json(x) order by x.created_at desc, x.id desc), '[]'::jsonb) into v_list
    from (
      select * from public.notifications n
       where n.user_id = v_user
         and (p_before is null or n.created_at < p_before)
         and (not coalesce(p_unread_only, false) or n.read_at is null)
       order by n.created_at desc, n.id desc
       limit p_limit + 1
    ) x;
  return jsonb_build_object(
    'unread', (select count(*) from public.notifications n where n.user_id = v_user and n.read_at is null),
    'notifications', case when jsonb_array_length(v_list) > p_limit
                          then (select coalesce(jsonb_agg(e order by o), '[]'::jsonb) from jsonb_array_elements(v_list) with ordinality t(e, o) where o <= p_limit)
                          else v_list end,
    'has_more', jsonb_array_length(v_list) > p_limit
  );
end;
$$;

-- Marks your notifications read (or unread again). Returns how many changed.
create or replace function public.set_notifications_read(p_ids uuid[], p_read boolean default true)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_count integer;
begin
  if v_user is null then
    raise exception 'Sign in to see your notifications.' using errcode = '42501';
  end if;
  if p_ids is null or cardinality(p_ids) > 500 then
    raise exception 'Choose up to 500 notifications at a time.' using errcode = '22023';
  end if;
  update public.notifications n
     set read_at = case when coalesce(p_read, true) then coalesce(n.read_at, now()) end
   where n.user_id = v_user and n.id = any (p_ids)
     and (n.read_at is null) = coalesce(p_read, true);
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create or replace function public.mark_all_notifications_read()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_count integer;
begin
  if v_user is null then
    raise exception 'Sign in to see your notifications.' using errcode = '42501';
  end if;
  update public.notifications n set read_at = now() where n.user_id = v_user and n.read_at is null;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- Every kind, with your choice for it (on unless you turned it off), and whether this project can
-- send push notifications. { push_available, kinds: [{ kind, enabled, push }], devices }
create or replace function public.get_notification_preferences()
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
    raise exception 'Sign in to change your notifications.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'push_available', private.push_configured(),
    'kinds', (
      select jsonb_agg(jsonb_build_object('kind', k.kind, 'enabled', coalesce(p.enabled, true), 'push', coalesce(p.push, true)) order by k.ord)
        from unnest(private.notification_kinds()) with ordinality as k(kind, ord)
        left join public.notification_preferences p on p.user_id = v_user and p.kind = k.kind),
    'devices', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'label', t.label, 'created_at', t.created_at, 'last_seen_at', t.last_seen_at) order by t.created_at)
        from public.push_tokens t where t.user_id = v_user), '[]'::jsonb)
  );
end;
$$;

create or replace function public.save_notification_preference(p_kind text, p_enabled boolean, p_push boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to change your notifications.' using errcode = '42501';
  end if;
  if p_kind is null or not (p_kind = any (private.notification_kinds())) then
    raise exception 'That isn''t a kind of notification Pocky sends.' using errcode = '22023';
  end if;
  if p_enabled is null or p_push is null then
    raise exception 'Say whether you want it, and as a push notification.' using errcode = '22023';
  end if;
  insert into public.notification_preferences (user_id, kind, enabled, push, updated_at)
  values (v_user, p_kind, p_enabled, p_push, now())
  on conflict (user_id, kind) do update set enabled = excluded.enabled, push = excluded.push, updated_at = now();
end;
$$;

-- This device can receive push notifications (its FCM token). A token moves to whoever registers
-- it last: one device, one person signed in.
create or replace function public.register_push_token(p_token text, p_label text default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_label text := nullif(btrim(regexp_replace(coalesce(p_label, ''), '[[:cntrl:]]', '', 'g')), '');
begin
  if v_user is null then
    raise exception 'Sign in to turn on push notifications.' using errcode = '42501';
  end if;
  if p_token is null or char_length(p_token) not between 20 and 4096 or p_token ~ '[[:space:][:cntrl:]]' then
    raise exception 'That isn''t a push token Pocky can use.' using errcode = '22023';
  end if;
  if (select count(*) from public.push_tokens t where t.user_id = v_user and t.token <> p_token) >= 10 then
    -- The oldest device makes room.
    delete from public.push_tokens t
     where t.id = (select x.id from public.push_tokens x where x.user_id = v_user order by x.last_seen_at limit 1);
  end if;
  insert into public.push_tokens (user_id, token, label)
  values (v_user, p_token, left(v_label, 80))
  on conflict (token) do update set user_id = v_user, label = coalesce(left(v_label, 80), public.push_tokens.label), last_seen_at = now();
end;
$$;

create or replace function public.unregister_push_token(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to turn off push notifications.' using errcode = '42501';
  end if;
  delete from public.push_tokens t where t.user_id = v_user and t.token = p_token;
end;
$$;

create or replace function public.remove_push_device(p_device_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null then
    raise exception 'Sign in to turn off push notifications.' using errcode = '42501';
  end if;
  delete from public.push_tokens t where t.user_id = v_user and t.id = p_device_id;
end;
$$;

-- Signing out everywhere: no device gets your notifications until you turn push on again there.
create or replace function public.remove_all_push_devices()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_count integer;
begin
  if v_user is null then
    raise exception 'Sign in to turn off push notifications.' using errcode = '42501';
  end if;
  delete from public.push_tokens t where t.user_id = v_user;
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges and schedules
-- ---------------------------------------------------------------------------------------------
revoke all on function private.notification_kinds() from public, anon, authenticated;
revoke all on function private.app_secret(text) from public, anon, authenticated;
revoke all on function private.push_configured() from public, anon, authenticated;
revoke all on function private.notify(uuid, text, uuid, uuid, jsonb, text, text) from public, anon, authenticated;
revoke all on function private.notify_member_name(uuid) from public, anon, authenticated;
revoke all on function private.notify_user_name(uuid) from public, anon, authenticated;
revoke all on function private.notify_group(uuid) from public, anon, authenticated;
revoke all on function private.notify_expense(uuid) from public, anon, authenticated;
revoke all on function private.expense_waiting_on(uuid) from public, anon, authenticated;
revoke all on function private.notify_from_activity(public.group_activity) from public, anon, authenticated;
revoke all on function private.group_activity_notify() from public, anon, authenticated;
revoke all on function private.notify_today() from public, anon, authenticated;
revoke all on function private.check_budget_alerts(uuid, date) from public, anon, authenticated;
revoke all on function private.budget_alerts_for(uuid[]) from public, anon, authenticated;
revoke all on function private.personal_postings_budget_alerts() from public, anon, authenticated;
revoke all on function private.postings_budget_alerts() from public, anon, authenticated;
revoke all on function private.send_settlement_reminders(timestamptz) from public, anon, authenticated;
revoke all on function private.dispatch_push(uuid[]) from public, anon, authenticated;
revoke all on function private.notifications_dispatch_push() from public, anon, authenticated;
revoke all on function private.sweep_push() from public, anon, authenticated;
revoke all on function private.notification_json(public.notifications) from public, anon, authenticated;

revoke all on function public.claim_push_notifications(uuid[], integer) from public, anon, authenticated;
revoke all on function public.finish_push_notifications(jsonb, text[]) from public, anon, authenticated;
grant execute on function public.claim_push_notifications(uuid[], integer) to service_role;
grant execute on function public.finish_push_notifications(jsonb, text[]) to service_role;

revoke all on function public.get_notifications(integer, timestamptz, boolean) from public, anon;
revoke all on function public.set_notifications_read(uuid[], boolean) from public, anon;
revoke all on function public.mark_all_notifications_read() from public, anon;
revoke all on function public.get_notification_preferences() from public, anon;
revoke all on function public.save_notification_preference(text, boolean, boolean) from public, anon;
revoke all on function public.register_push_token(text, text) from public, anon;
revoke all on function public.unregister_push_token(text) from public, anon;
revoke all on function public.remove_push_device(uuid) from public, anon;
revoke all on function public.remove_all_push_devices() from public, anon;
grant execute on function public.get_notifications(integer, timestamptz, boolean) to authenticated;
grant execute on function public.set_notifications_read(uuid[], boolean) to authenticated;
grant execute on function public.mark_all_notifications_read() to authenticated;
grant execute on function public.get_notification_preferences() to authenticated;
grant execute on function public.save_notification_preference(text, boolean, boolean) to authenticated;
grant execute on function public.register_push_token(text, text) to authenticated;
grant execute on function public.unregister_push_token(text) to authenticated;
grant execute on function public.remove_push_device(uuid) to authenticated;
grant execute on function public.remove_all_push_devices() to authenticated;

-- 09:00 in India every day; and the push sweep every 5 minutes.
select cron.schedule('pocky-settlement-reminders', '30 3 * * *', 'select private.send_settlement_reminders()');
select cron.schedule('pocky-push-sweep', '*/5 * * * *', 'select private.sweep_push()');
