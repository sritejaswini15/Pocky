-- Pocky · Phase 12 · Your data: export and account deletion
--
-- Export. export_my_data() returns everything Pocky keeps about you, as JSON, for the "Download
-- your data" button: your profile; your groups and what you did in them (expenses you paid for or
-- were part of, with your share; payments you made or received; messages you wrote); your
-- personal expenses with their versions, categories and merchant rules; budgets, balances, bills
-- and savings; receipts as read (the photos are files: listed by path); your transaction inbox and
-- imports; your notifications, notification choices and push devices (by name, never the token).
-- Other people's phone numbers are never in it.
--
-- Deletion. The delete-account Edge Function deletes the account (auth.users, which removes the
-- profile and everything that's only yours), after removing your receipt photos from storage. The
-- app only offers it once you've left every group (leaving already needs your balance settled):
-- account_deletion_blockers() lists the groups you're still in, and the function refuses while
-- there are any.
--
-- Other people's books must still add up afterwards, so your past memberships aren't deleted: a
-- trigger before the profile goes keeps each of your membership rows, without you: no user, no
-- phone, named "Deleted account" (account_deleted_at says when). Expenses, payments, ledgers and
-- settlement rounds keep pointing at those rows. If an account is deleted while still in a group
-- (from the dashboard, say: the app never does this), its membership is ended first, and the group
-- keeps an admin.

-- ---------------------------------------------------------------------------------------------
-- Memberships that outlive their account
-- ---------------------------------------------------------------------------------------------
alter table public.group_members add column account_deleted_at timestamptz;

comment on column public.group_members.account_deleted_at is
  'When the account of this (former) member was deleted. The row stays, without user or phone, so the group''s books still add up.';

alter table public.group_members drop constraint group_members_identity;
alter table public.group_members add constraint group_members_identity check (
  case status
    when 'pending' then user_id is null and phone is not null
    when 'removed' then user_id is not null or phone is not null or account_deleted_at is not null
    when 'left' then user_id is not null or account_deleted_at is not null
    else user_id is not null
  end
);
alter table public.group_members add constraint group_members_deleted_account check (
  account_deleted_at is null or (user_id is null and phone is null and status in ('left', 'removed'))
);

create or replace function private.profiles_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.group_members;
  v_next uuid;
begin
  for r in select * from public.group_members m where m.user_id = old.id for update loop
    if r.status = 'active' then
      -- Deleted while still in the group: they leave it now, and the group keeps an admin.
      if r.role = 'admin' and not exists (
        select 1 from public.group_members x where x.group_id = r.group_id and x.status = 'active' and x.role = 'admin' and x.id <> r.id
      ) then
        select x.id into v_next from public.group_members x
         where x.group_id = r.group_id and x.status = 'active' and x.id <> r.id
         order by x.joined_at, x.id limit 1;
        if v_next is not null then
          update public.group_members set role = 'admin' where id = v_next;
        end if;
      end if;
      update public.group_members
         set status = 'left', role = 'member', left_at = greatest(now(), joined_at)
       where id = r.id;
    end if;
    update public.group_members
       set user_id = null, phone = null, invited_name = 'Deleted account', account_deleted_at = now(),
           invite_token_hash = null, invite_expires_at = null
     where id = r.id;
  end loop;
  -- Other people's notifications forget their name.
  update public.notifications n
     set data = n.data
                || case when n.actor_id = old.id or n.data ->> 'actor_user_id' = old.id::text
                        then jsonb_build_object('actor', 'Deleted account', 'actor_user_id', null) else '{}'::jsonb end
                || case when n.data ->> 'member_user_id' = old.id::text
                        then jsonb_build_object('member', 'Deleted account', 'member_user_id', null) else '{}'::jsonb end
                || case when n.data ->> 'to_user_id' = old.id::text
                        then jsonb_build_object('to', 'Deleted account', 'to_user_id', null) else '{}'::jsonb end
   where n.user_id <> old.id
     and (n.actor_id = old.id or n.data ->> 'actor_user_id' = old.id::text
          or n.data ->> 'member_user_id' = old.id::text or n.data ->> 'to_user_id' = old.id::text);
  return old;
end;
$$;

revoke all on function private.profiles_before_delete() from public, anon, authenticated;

create trigger profiles_before_delete
  before delete on public.profiles
  for each row execute function private.profiles_before_delete();

-- The group ledger stays append-only; like expense versions, answers and settlement rounds, an
-- entry only forgets who posted it, when their account is deleted (posted_by: on delete set null).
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
  -- (Read through to_jsonb: accounts and postings have no posted_by.)
  if tg_op = 'UPDATE' and tg_table_name = 'journal_entries'
     and to_jsonb(new) -> 'posted_by' = 'null'::jsonb and (to_jsonb(new) - 'posted_by') = (to_jsonb(old) - 'posted_by') then
    return new; -- the account that posted it was deleted
  end if;
  raise exception 'The ledger can''t be changed: correct it with a reversal entry.' using errcode = 'PKY16';
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- What stops you deleting your account
-- ---------------------------------------------------------------------------------------------

-- The groups you're still in. { groups: [{ id, name, emoji, role, balance_paise }] }
create or replace function public.account_deletion_blockers()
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
    raise exception 'Sign in to manage your account.' using errcode = '42501';
  end if;
  return jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'role', m.role,
                                        'balance_paise', private.member_balance_paise(m.id))
                     order by lower(g.name), g.id)
      from public.group_members m
      join public.groups g on g.id = m.group_id
     where m.user_id = v_user and m.status = 'active'
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.account_deletion_blockers() from public, anon;
grant execute on function public.account_deletion_blockers() to authenticated;

-- Server only (delete-account): the same, for a given user, read with the service role.
create or replace function public.account_deletion_blockers_for(p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('groups', coalesce((
    select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji) order by lower(g.name), g.id)
      from public.group_members m
      join public.groups g on g.id = m.group_id
     where m.user_id = p_user and m.status = 'active'
  ), '[]'::jsonb));
$$;

revoke all on function public.account_deletion_blockers_for(uuid) from public, anon, authenticated;
grant execute on function public.account_deletion_blockers_for(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Export
-- ---------------------------------------------------------------------------------------------
create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_mine uuid[];
begin
  if v_user is null then
    raise exception 'Sign in to download your data.' using errcode = '42501';
  end if;
  -- Your memberships, current and past.
  select coalesce(array_agg(m.id), '{}') into v_mine from public.group_members m where m.user_id = v_user;

  return jsonb_build_object(
    'format', 'pocky-export',
    'version', 1,
    'exported_at', now(),
    'profile', (
      select jsonb_build_object('id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone_number', p.phone_number,
                                'avatar_emoji', p.avatar_emoji, 'avatar_url', p.avatar_url, 'upi_id', p.upi_id,
                                'auth_provider', p.auth_provider, 'created_at', p.created_at, 'updated_at', p.updated_at)
        from public.profiles p where p.id = v_user),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'status', g.status,
                                          'your_role', m.role, 'your_membership', m.status,
                                          'joined_at', m.joined_at, 'left_at', m.left_at,
                                          'your_balance_paise', private.member_balance_paise(m.id))
                       order by m.joined_at nulls last, g.id)
        from public.group_members m join public.groups g on g.id = m.group_id
       where m.id = any (v_mine)), '[]'::jsonb),
    'group_expenses', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group_id', e.group_id, 'group', g.name, 'id', e.id, 'title', e.title, 'category', e.category,
               'date', e.expense_date, 'total_paise', e.total_amount_paise, 'status', e.status,
               'paid_by', private.notify_member_name(e.paid_by), 'you_paid', e.paid_by = any (v_mine),
               'your_share_paise', (select coalesce(sum(p.share_paise), 0) from public.expense_participants p
                                     where p.expense_id = e.id and p.member_id = any (v_mine)),
               'created_at', e.created_at)
             order by e.expense_date, e.created_at)
        from public.expenses e join public.groups g on g.id = e.group_id
       where e.paid_by = any (v_mine)
          or exists (select 1 from public.expense_participants p where p.expense_id = e.id and p.member_id = any (v_mine))), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'group_id', s.group_id, 'group', g.name, 'id', s.id,
               'direction', case when s.from_member_id = any (v_mine) then 'paid' else 'received' end,
               'other_person', private.notify_member_name(case when s.from_member_id = any (v_mine) then s.to_member_id else s.from_member_id end),
               'amount_paise', s.amount_paise, 'date', s.settled_on, 'status', s.status, 'note', s.note, 'created_at', s.created_at)
             order by s.settled_on, s.created_at)
        from public.settlements s join public.groups g on g.id = s.group_id
       where s.from_member_id = any (v_mine) or s.to_member_id = any (v_mine)), '[]'::jsonb),
    'group_messages', coalesce((
      select jsonb_agg(jsonb_build_object('group_id', a.group_id, 'group', g.name, 'message', a.body, 'sent_at', a.created_at)
                       order by a.created_at)
        from public.group_activity a join public.groups g on g.id = a.group_id
       where a.actor_id = v_user and a.kind = 'message'), '[]'::jsonb),
    'personal_expenses', coalesce((
      select jsonb_agg((to_jsonb(e) - 'user_id') || jsonb_build_object('versions', coalesce((
               select jsonb_agg(to_jsonb(v) - 'user_id' order by v.version) from public.personal_expense_versions v where v.expense_id = e.id), '[]'::jsonb))
             order by e.expense_date, e.created_at)
        from public.personal_expenses e where e.user_id = v_user), '[]'::jsonb),
    'personal_categories', coalesce((select jsonb_agg(to_jsonb(c) - 'user_id' order by c.position nulls last, c.name)
                                       from public.personal_categories c where c.user_id = v_user), '[]'::jsonb),
    'merchant_rules', coalesce((select jsonb_agg(to_jsonb(r) - 'user_id' order by r.created_at)
                                  from public.personal_merchant_rules r where r.user_id = v_user), '[]'::jsonb),
    'money_settings', (select to_jsonb(s) - 'user_id' from public.money_settings s where s.user_id = v_user),
    'balances', coalesce((select jsonb_agg(to_jsonb(b) - 'user_id' order by b.as_of, b.created_at)
                            from public.balance_checkins b where b.user_id = v_user), '[]'::jsonb),
    'budgets', coalesce((select jsonb_agg(to_jsonb(b) - 'user_id' order by b.created_at)
                           from public.budgets b where b.user_id = v_user), '[]'::jsonb),
    'bills', coalesce((select jsonb_agg((to_jsonb(b) - 'user_id') || jsonb_build_object('payments', coalesce((
                              select jsonb_agg(to_jsonb(p) - 'user_id' order by p.paid_on) from public.recurring_bill_payments p where p.bill_id = b.id), '[]'::jsonb))
                            order by b.created_at)
                         from public.recurring_bills b where b.user_id = v_user), '[]'::jsonb),
    'savings_moves', coalesce((select jsonb_agg(to_jsonb(s) - 'user_id' order by s.moved_on, s.created_at)
                                 from public.savings_moves s where s.user_id = v_user), '[]'::jsonb),
    'receipts', coalesce((
      select jsonb_agg((to_jsonb(r) - 'user_id') || jsonb_build_object(
               'items', coalesce((select jsonb_agg(to_jsonb(i) - 'receipt_id' order by i.position) from public.receipt_items i where i.receipt_id = r.id), '[]'::jsonb),
               'charges', coalesce((select jsonb_agg(to_jsonb(c) - 'receipt_id' order by c.position) from public.receipt_charges c where c.receipt_id = r.id), '[]'::jsonb))
             order by r.created_at)
        from public.receipts r where r.user_id = v_user), '[]'::jsonb),
    'statement_imports', coalesce((select jsonb_agg(to_jsonb(i) - 'user_id' order by i.created_at)
                                     from public.statement_imports i where i.user_id = v_user), '[]'::jsonb),
    'inbox_transactions', coalesce((select jsonb_agg(to_jsonb(t) - 'user_id' order by t.occurred_on, t.created_at)
                                      from public.inbox_transactions t where t.user_id = v_user), '[]'::jsonb),
    'notifications', coalesce((select jsonb_agg(jsonb_build_object('kind', n.kind, 'data', n.data, 'link', n.link,
                                                                   'created_at', n.created_at, 'read_at', n.read_at) order by n.created_at)
                                 from public.notifications n where n.user_id = v_user), '[]'::jsonb),
    'notification_preferences', coalesce((select jsonb_agg(jsonb_build_object('kind', p.kind, 'enabled', p.enabled, 'push', p.push) order by p.kind)
                                            from public.notification_preferences p where p.user_id = v_user), '[]'::jsonb),
    'push_devices', coalesce((select jsonb_agg(jsonb_build_object('label', t.label, 'created_at', t.created_at, 'last_seen_at', t.last_seen_at) order by t.created_at)
                                from public.push_tokens t where t.user_id = v_user), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;
