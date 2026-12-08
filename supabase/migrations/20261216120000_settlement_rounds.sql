-- Pocky · Phase 6B · Finalize group expenses and settlements
--
--   Settlement rounds (public.settlement_rounds). Finalizing a group's expenses saves a round: a
--   snapshot of every member's balance as of the group's latest journal entry
--   (public.settlement_round_balances), and the simplified payment plan worked out from it
--   (public.settlement_round_transfers: who pays whom, how much). The plan is worked out on the
--   server, by the finalize-settlement-round Edge Function with the app's own debt simplification
--   (supabase/functions/_shared/debt-simplification.ts), which then calls save_settlement_round
--   (server only). That checks it again here: the snapshot is the group's books as they stand, and
--   the plan settles every balance in it exactly (no money created or lost).
--
--   A round is 'open' while people pay by it, 'settled' once every payment in it is confirmed, or
--   'carried_forward' when the group keeps what is left outstanding instead (an admin's choice, when
--   finalizing or later). What was still due on each payment then is kept
--   (carried_forward_paise). Balances themselves never move: they are always the sum of the
--   postings, so whatever is carried forward is simply in the next round's snapshot.
--
--   One round per snapshot: a group has at most one open round, and two rounds that aren't carried
--   forward never share a snapshot. Finalizing again with nothing changed is refused, except to
--   settle balances that were carried forward.
--
--   Payments (public.settlements, Phase 5B) now say how they were made (method: 'upi', 'cash',
--   'bank_transfer' or 'manual') and, when made by a round's plan, which of its payments they are
--   for (round_transfer_id). Several payments can go towards one (partial payments), each tracked on
--   its own; together they never come to more than it. The rules from 5B hold: recorded by whoever
--   paid, a payment waits for whoever received it to confirm it; only then is it posted to the
--   books. Opening a UPI app proves nothing: the payer marks it paid, and the receiver confirms.
--
--   UPI IDs (public.profiles.upi_id). Each person may add their own (only they can set it). It is
--   shown only to someone paying them in an open round, to build the UPI payment link. Pocky never
--   asks for or stores UPI PINs.
--
-- Error codes:
--   42501  not signed in, not a member, not an admin (finalizing, carrying forward), or not one of
--          the two people in a payment
--   22023  a value is invalid
--   PKY03  the group is archived
--   PKY14  someone in the payment isn't in the group any more
--   PKY19  a round is already open, or these balances were already finalized
--   PKY20  the balances changed since the plan was worked out
--   PKY21  nothing to settle: everyone is at zero
--   PKY22  payments are waiting to be confirmed (they would change the balances)
--   PKY23  more than is left to pay on this payment of the plan
--   PKY24  the round isn't open any more
--   PKY25  the plan doesn't settle the balances exactly

-- ---------------------------------------------------------------------------------------------
-- UPI IDs
-- ---------------------------------------------------------------------------------------------
alter table public.profiles add column upi_id text;
-- name@handle, lower case: "hari.menon@okaxis", "9876543210@ybl".
alter table public.profiles add constraint profiles_upi_id_valid check (
  upi_id is null or upi_id ~ '^[a-z0-9][a-z0-9._-]{0,99}@[a-z][a-z0-9]{1,63}$'
);
comment on column public.profiles.upi_id is
  'Your UPI ID (payment address), set by you. Shown only to someone paying you in an open settlement round.';
grant update (upi_id) on table public.profiles to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Settlement rounds
-- ---------------------------------------------------------------------------------------------
create table public.settlement_rounds (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups (id) on delete cascade,
  -- Round 1, 2, 3… in each group.
  number integer not null,
  -- The snapshot: the group's books as of this journal entry (its latest when finalized).
  as_of_entry_id bigint not null,
  -- open: people are paying by it · settled: every payment in it confirmed · carried_forward: what
  -- was left is kept outstanding
  status text not null,
  finalized_by uuid references public.profiles (id) on delete set null,
  finalized_at timestamptz not null default now(),
  -- When it was settled or carried forward, and by whom (settled: whoever confirmed the last payment).
  closed_at timestamptz,
  closed_by uuid references public.profiles (id) on delete set null,
  -- Idempotency key sent by the app: finalizing the same request again returns the same round.
  creation_request_id uuid,

  constraint settlement_rounds_id_group_key unique (id, group_id),
  constraint settlement_rounds_number_unique unique (group_id, number),
  constraint settlement_rounds_number_valid check (number >= 1),
  constraint settlement_rounds_status_valid check (status in ('open', 'settled', 'carried_forward')),
  constraint settlement_rounds_closed check ((status = 'open') = (closed_at is null)),
  constraint settlement_rounds_as_of foreign key (as_of_entry_id, group_id)
    references public.journal_entries (id, group_id) deferrable initially deferred,
  constraint settlement_rounds_request_unique unique (finalized_by, creation_request_id)
);

comment on table public.settlement_rounds is
  'A group''s expenses finalized: a snapshot of every balance and the simplified plan to settle them. Balances themselves stay the sum of the postings.';

-- At most one open round in a group.
create unique index settlement_rounds_one_open on public.settlement_rounds (group_id) where status = 'open';
-- Never two rounds for one snapshot, except after carrying one forward.
create unique index settlement_rounds_one_per_snapshot on public.settlement_rounds (group_id, as_of_entry_id)
  where status <> 'carried_forward';

create table public.settlement_round_balances (
  round_id uuid not null,
  group_id uuid not null,
  member_id uuid not null,
  -- Their balance in the snapshot (the sum of their postings then): never zero.
  balance_paise bigint not null,

  primary key (round_id, member_id),
  constraint settlement_round_balances_round foreign key (round_id, group_id)
    references public.settlement_rounds (id, group_id) on delete cascade,
  constraint settlement_round_balances_member foreign key (member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint settlement_round_balances_amount check (balance_paise <> 0 and balance_paise between -1000000000000000 and 1000000000000000)
);

comment on table public.settlement_round_balances is
  'Each member''s balance in a settlement round''s snapshot. They add up to zero.';

create table public.settlement_round_transfers (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null,
  group_id uuid not null,
  -- The plan's order: largest first.
  position integer not null,
  from_member_id uuid not null,
  to_member_id uuid not null,
  amount_paise bigint not null,
  -- carried_forward rounds: what was still due when it was carried forward.
  carried_forward_paise bigint,

  constraint settlement_round_transfers_round foreign key (round_id, group_id)
    references public.settlement_rounds (id, group_id) on delete cascade,
  constraint settlement_round_transfers_from foreign key (from_member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint settlement_round_transfers_to foreign key (to_member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint settlement_round_transfers_position unique (round_id, position),
  constraint settlement_round_transfers_pair unique (round_id, from_member_id, to_member_id),
  constraint settlement_round_transfers_two_people check (from_member_id <> to_member_id),
  constraint settlement_round_transfers_amount check (amount_paise between 1 and 1000000000000000),
  constraint settlement_round_transfers_carried check (carried_forward_paise is null or carried_forward_paise between 0 and amount_paise)
);

comment on table public.settlement_round_transfers is
  'A settlement round''s plan: who pays whom, and how much. Payments towards each are settlements naming it.';

create index settlement_round_transfers_by_from on public.settlement_round_transfers (from_member_id);
create index settlement_round_transfers_by_to on public.settlement_round_transfers (to_member_id);

-- ---------------------------------------------------------------------------------------------
-- Payments: how they were made, and which payment of a round they are for
-- ---------------------------------------------------------------------------------------------
alter table public.settlements
  add column method text not null default 'manual',
  add column round_transfer_id uuid;
alter table public.settlements add constraint settlements_method_valid
  check (method in ('upi', 'cash', 'bank_transfer', 'manual'));
-- Checked at commit, so a group's payments and rounds can be deleted with it in any order.
alter table public.settlements add constraint settlements_round_transfer
  foreign key (round_transfer_id) references public.settlement_round_transfers (id) deferrable initially deferred;
create index settlements_by_round_transfer on public.settlements (round_transfer_id) where round_transfer_id is not null;

-- Members read them like the rest of a payment (Phase 5B grants column by column).
grant select (method, round_transfer_id) on table public.settlements to authenticated;

comment on column public.settlements.method is 'How it was paid: upi, cash, bank_transfer or manual (any other way).';
comment on column public.settlements.round_transfer_id is 'The payment of a settlement round''s plan it goes towards, if any.';

-- ---------------------------------------------------------------------------------------------
-- Feed cards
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
    'settlement_round_finalized', 'settlement_round_carried_forward', 'settlement_round_settled',
    'invite_link_created', 'invite_link_disabled'
  )
);

-- ---------------------------------------------------------------------------------------------
-- Privileges and Row Level Security: members read their groups' rounds; only the functions below write.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.settlement_rounds from anon, authenticated;
revoke all on table public.settlement_round_balances from anon, authenticated;
revoke all on table public.settlement_round_transfers from anon, authenticated;
grant select on table public.settlement_rounds to authenticated;
grant select on table public.settlement_round_balances to authenticated;
grant select on table public.settlement_round_transfers to authenticated;

alter table public.settlement_rounds enable row level security;
alter table public.settlement_round_balances enable row level security;
alter table public.settlement_round_transfers enable row level security;

create policy "Members can read their groups' settlement rounds"
  on public.settlement_rounds for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read their groups' round balances"
  on public.settlement_round_balances for select to authenticated
  using (group_id in (select private.my_group_ids()));
create policy "Members can read their groups' round plans"
  on public.settlement_round_transfers for select to authenticated
  using (group_id in (select private.my_group_ids()));

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- Every non-zero balance in a group, [{ member_id, balance_paise }] by member id: the sum of each
-- member's postings (private.member_balance_paise for all of them at once).
create or replace function private.group_balances_json(p_group_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('member_id', b.member_id, 'balance_paise', b.balance_paise) order by b.member_id), '[]'::jsonb)
    from (select a.member_id, sum(po.amount_paise)::bigint as balance_paise
            from public.accounts a
            join public.postings po on po.account_id = a.id
           where a.group_id = p_group_id
           group by a.member_id
          having sum(po.amount_paise) <> 0) b;
$$;

-- The group's latest journal entry: what a snapshot is "as of". Null when nothing is posted.
create or replace function private.group_ledger_head(p_group_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select max(j.id) from public.journal_entries j where j.group_id = p_group_id;
$$;

-- What has been paid towards one payment of a plan: confirmed, and waiting to be confirmed.
create or replace function private.transfer_paid(p_transfer_id uuid, out confirmed_paise bigint, out pending_paise bigint)
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(s.amount_paise) filter (where s.status = 'confirmed'), 0)::bigint,
         coalesce(sum(s.amount_paise) filter (where s.status = 'pending'), 0)::bigint
    from public.settlements s
   where s.round_transfer_id = p_transfer_id;
$$;

-- A round is settled once every payment in its plan is confirmed in full.
create or replace function private.close_round_if_settled(p_round_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_round public.settlement_rounds;
  v_total bigint;
begin
  select * into v_round from public.settlement_rounds r where r.id = p_round_id for update;
  if not found or v_round.status <> 'open' then
    return;
  end if;
  if exists (select 1 from public.settlement_round_transfers t
              where t.round_id = p_round_id and (private.transfer_paid(t.id)).confirmed_paise < t.amount_paise) then
    return;
  end if;
  update public.settlement_rounds set status = 'settled', closed_at = now(), closed_by = (select auth.uid()) where id = p_round_id;
  select sum(t.amount_paise) into v_total from public.settlement_round_transfers t where t.round_id = p_round_id;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_round.group_id, (select auth.uid()), 'settlement_round_settled', jsonb_build_object(
    'round_id', p_round_id, 'number', v_round.number, 'amount_paise', v_total));
end;
$$;

-- Records a payment and posts it if it counts at once; returns its id. The callers have checked
-- everything. Recorded by whoever received it, it is confirmed at once; by whoever paid, it waits.
create or replace function private.insert_payment(
  p_user uuid,
  p_me uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_from uuid,
  p_to uuid,
  p_amount_paise bigint,
  p_paid_on date,
  p_note text,
  p_method text,
  p_transfer_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text := case when p_me = p_to then 'confirmed' else 'pending' end;
  v_id uuid;
begin
  insert into public.settlements (group_id, from_member_id, to_member_id, amount_paise, settled_on, note, status,
                                  recorded_by, creation_request_id, resolved_at, resolved_by, method, round_transfer_id)
  values (p_group_id, p_from, p_to, p_amount_paise, p_paid_on, p_note, v_status,
          p_user, p_request_id,
          case when v_status = 'confirmed' then now() end, case when v_status = 'confirmed' then p_user end,
          p_method, p_transfer_id)
  on conflict (recorded_by, creation_request_id) do nothing
  returning id into v_id;
  if v_id is null then -- the same request, sent twice at the same moment
    select s.id into v_id from public.settlements s where s.recorded_by = p_user and s.creation_request_id = p_request_id;
    return v_id;
  end if;

  perform private.sync_settlement_journal(v_id, p_user);

  -- The feed card names the other person.
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, p_user, 'payment_recorded',
          private.member_card(case when p_me = p_from then p_to else p_from end) || jsonb_build_object(
            'settlement_id', v_id,
            'amount_paise', p_amount_paise,
            'direction', case when p_me = p_from then 'paid' else 'received' end,
            'status', v_status,
            'method', p_method));
  return v_id;
end;
$$;

revoke all on function private.group_balances_json(uuid) from public, anon, authenticated;
revoke all on function private.group_ledger_head(uuid) from public, anon, authenticated;
revoke all on function private.transfer_paid(uuid) from public, anon, authenticated;
revoke all on function private.close_round_if_settled(uuid) from public, anon, authenticated;
revoke all on function private.insert_payment(uuid, uuid, uuid, uuid, uuid, uuid, bigint, date, text, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Checks and live updates, whoever writes
-- ---------------------------------------------------------------------------------------------

-- A payment of a plan that is confirmed may finish its round.
create or replace function private.settlements_round_progress()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.round_transfer_id is null or new.status <> 'confirmed' or (tg_op = 'UPDATE' and old.status = 'confirmed') then
    return null;
  end if;
  perform private.close_round_if_settled((select t.round_id from public.settlement_round_transfers t where t.id = new.round_transfer_id));
  return null;
end;
$$;

create trigger settlements_round_progress
  after insert or update of status on public.settlements
  for each row execute function private.settlements_round_progress();

-- A payment counts towards a payment of a plan only between the same two people, in the group, and
-- never past what it is for. Checked when it is linked (payments can move to another membership
-- later, when an invited person turns out to be a member already).
create or replace function private.settlements_round_check()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transfer public.settlement_round_transfers;
begin
  if new.round_transfer_id is null or (tg_op = 'UPDATE' and old.round_transfer_id is not distinct from new.round_transfer_id) then
    return new;
  end if;
  select * into v_transfer from public.settlement_round_transfers t where t.id = new.round_transfer_id;
  if not found or v_transfer.group_id <> new.group_id
     or v_transfer.from_member_id <> new.from_member_id or v_transfer.to_member_id <> new.to_member_id then
    raise exception 'A payment counts towards its plan only between the same two people.' using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger settlements_round_check
  before insert or update of round_transfer_id on public.settlements
  for each row execute function private.settlements_round_check();

-- Rounds and their payments change what members see on the settle-up and ledger pages.
create or replace function private.settlement_rounds_broadcast()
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

create trigger settlement_rounds_broadcast_insert
  after insert on public.settlement_rounds
  referencing new table as new_rows
  for each statement execute function private.settlement_rounds_broadcast();
create trigger settlement_rounds_broadcast_update
  after update on public.settlement_rounds
  referencing new table as new_rows
  for each statement execute function private.settlement_rounds_broadcast();

-- Rounds are history: their snapshot and plan never change. A round changes only once, when it is
-- settled or carried forward (its status, when and by whom; each payment's carried-forward amount),
-- and whoever finalized or closed it is forgotten if they delete their account.
create or replace function private.settlement_rounds_keep()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_closing constant text[] := array['status', 'closed_at', 'closed_by', 'finalized_by'];
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.groups g where g.id = old.group_id) then
      return old; -- the group is being deleted, and its rounds with it
    end if;
    raise exception 'Settlement rounds are kept: carry one forward instead.' using errcode = 'PKY16';
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  if tg_table_name = 'settlement_round_balances' then
    raise exception 'A settlement round''s snapshot can''t be changed.' using errcode = 'PKY16';
  elsif tg_table_name = 'settlement_rounds' then
    if (v_new - v_closing) <> (v_old - v_closing)
       -- settled or carried forward once, while open
       or ((v_new ->> 'status', v_new ->> 'closed_at') is distinct from (v_old ->> 'status', v_old ->> 'closed_at') and v_old ->> 'status' <> 'open')
       or (v_new -> 'closed_by' <> v_old -> 'closed_by' and v_new -> 'closed_by' <> 'null'::jsonb and v_old ->> 'status' <> 'open')
       -- people are only ever forgotten
       or (v_new -> 'finalized_by' <> v_old -> 'finalized_by' and v_new -> 'finalized_by' <> 'null'::jsonb) then
      raise exception 'A settlement round can only be settled or carried forward, once.' using errcode = 'PKY16';
    end if;
  elsif (v_new - 'carried_forward_paise') <> (v_old - 'carried_forward_paise') or v_old -> 'carried_forward_paise' <> 'null'::jsonb then
    raise exception 'A settlement round''s plan can''t be changed.' using errcode = 'PKY16';
  end if;
  return new;
end;
$$;

create trigger settlement_rounds_keep
  before update or delete on public.settlement_rounds
  for each row execute function private.settlement_rounds_keep();
create trigger settlement_round_balances_keep
  before update or delete on public.settlement_round_balances
  for each row execute function private.settlement_rounds_keep();
create trigger settlement_round_transfers_keep
  before update or delete on public.settlement_round_transfers
  for each row execute function private.settlement_rounds_keep();

revoke all on function private.settlements_round_progress() from public, anon, authenticated;
revoke all on function private.settlements_round_check() from public, anon, authenticated;
revoke all on function private.settlement_rounds_broadcast() from public, anon, authenticated;
revoke all on function private.settlement_rounds_keep() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: finalizing (server only)
--
-- The finalize-settlement-round Edge Function reads the snapshot, works out the plan with the
-- app's debt simplification, and saves both. Both functions are callable by the server only.
-- ---------------------------------------------------------------------------------------------

-- What finalizing a group starts from: its status, members (with roles), the snapshot (latest
-- entry and every non-zero balance), how many payments are waiting to be confirmed, the open
-- round's number, if any, and the round p_user_id already saved for p_request_id, if they did (a
-- retry after a lost response gets that round back, even once it is open). Null for no such group.
create or replace function public.get_settlement_snapshot(p_group_id uuid, p_user_id uuid default null, p_request_id uuid default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'group_status', g.status,
           'members', coalesce((
             select jsonb_agg(jsonb_build_object('id', m.id, 'user_id', m.user_id, 'status', m.status, 'role', m.role) order by m.id)
               from public.group_members m
              where m.group_id = g.id and m.status in ('active', 'pending')
           ), '[]'::jsonb),
           'as_of_entry_id', private.group_ledger_head(g.id),
           'balances', private.group_balances_json(g.id),
           'pending_payments', (select count(*) from public.settlements s where s.group_id = g.id and s.status = 'pending'),
           'open_round', (select r.number from public.settlement_rounds r where r.group_id = g.id and r.status = 'open'),
           'saved_round_id', (select r.id from public.settlement_rounds r
                               where r.group_id = g.id and r.finalized_by = p_user_id and r.creation_request_id = p_request_id))
    from public.groups g
   where g.id = p_group_id;
$$;

-- Saves a settlement round: the snapshot and the plan the Edge Function worked out from it, and
-- returns its id. Everything is checked again under a lock on the group:
--   - p_user_id is an admin and an active member; the group isn't archived;
--   - p_as_of_entry_id is still the group's latest entry, and p_balances are its balances now, all
--     of them ([{ member_id, balance_paise }]);
--   - nobody's payment is waiting to be confirmed, no round is open, and these balances weren't
--     finalized already (unless that round was carried forward and this one settles them);
--   - p_transfers ([{ from_member_id, to_member_id, amount_paise }], in the plan's order) go from
--     people who owe to people who are owed, each pair once, and leave every balance at exactly zero.
-- p_carry_forward saves it as carried forward straight away: the group keeps its balances.
-- Idempotent per (p_user_id, p_request_id).
create or replace function public.save_settlement_round(
  p_user_id uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_as_of_entry_id bigint,
  p_balances jsonb,
  p_transfers jsonb,
  p_carry_forward boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_group public.groups;
  v_me public.group_members;
  v_head bigint;
  v_current jsonb;
  v_given jsonb;
  v_latest public.settlement_rounds;
  v_open integer;
  v_number integer;
  v_total bigint;
  v_count integer;
begin
  if p_user_id is null or p_group_id is null or p_request_id is null or p_carry_forward is null then
    raise exception 'A user, group, request id and choice are required.' using errcode = '22023';
  end if;
  select r.id into v_id from public.settlement_rounds r where r.finalized_by = p_user_id and r.creation_request_id = p_request_id;
  if found then
    return v_id;
  end if;

  -- One finalization at a time in a group; payments and expenses wait for it.
  select * into v_group from public.groups g where g.id = p_group_id for update;
  select * into v_me from public.group_members m where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active';
  if v_group.id is null or v_me.id is null then
    raise exception 'Only members can finalize this group''s expenses.' using errcode = '42501';
  end if;
  if v_me.role <> 'admin' then
    raise exception 'Only admins can finalize the group''s expenses.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before finalizing.' using errcode = 'PKY03';
  end if;

  v_head := private.group_ledger_head(p_group_id);
  v_current := private.group_balances_json(p_group_id);
  if v_head is null or v_current = '[]'::jsonb then
    raise exception 'Everyone is settled up: there is nothing to finalize.' using errcode = 'PKY21';
  end if;
  if p_as_of_entry_id is distinct from v_head then
    raise exception 'The balances changed while you were looking at them. Check the new plan.' using errcode = 'PKY20';
  end if;
  if exists (select 1 from public.settlements s where s.group_id = p_group_id and s.status = 'pending') then
    raise exception 'Some payments are waiting to be confirmed. Confirm, decline or cancel them first.' using errcode = 'PKY22';
  end if;
  select r.number into v_open from public.settlement_rounds r where r.group_id = p_group_id and r.status = 'open';
  if found then
    raise exception 'Round % is still open. Settle it or carry it forward first.', v_open using errcode = 'PKY19';
  end if;
  select * into v_latest from public.settlement_rounds r where r.group_id = p_group_id order by r.number desc limit 1;
  if v_latest.id is not null and v_latest.as_of_entry_id = v_head
     and (v_latest.status <> 'carried_forward' or p_carry_forward) then
    raise exception 'These balances were already finalized in round %. Nothing has changed since.', v_latest.number using errcode = 'PKY19';
  end if;

  -- The snapshot given is the books as they stand.
  if jsonb_typeof(p_balances) is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_balances) e
                 where jsonb_typeof(e) <> 'object' or private.try_uuid(e ->> 'member_id') is null
                    or jsonb_typeof(e -> 'balance_paise') <> 'number'
                    or (e ->> 'balance_paise')::numeric <> trunc((e ->> 'balance_paise')::numeric)) then
    raise exception 'The balances must be a list of members and whole amounts in paise.' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('member_id', (e ->> 'member_id')::uuid, 'balance_paise', (e ->> 'balance_paise')::bigint)
                            order by (e ->> 'member_id')::uuid), '[]'::jsonb)
    into v_given
    from jsonb_array_elements(p_balances) e;
  if v_given <> v_current then
    raise exception 'The balances changed while you were looking at them. Check the new plan.' using errcode = 'PKY20';
  end if;

  -- The plan settles them exactly.
  if jsonb_typeof(p_transfers) is distinct from 'array' or jsonb_array_length(p_transfers) = 0
     or exists (select 1 from jsonb_array_elements(p_transfers) e
                 where jsonb_typeof(e) <> 'object'
                    or private.try_uuid(e ->> 'from_member_id') is null or private.try_uuid(e ->> 'to_member_id') is null
                    or jsonb_typeof(e -> 'amount_paise') <> 'number'
                    or (e ->> 'amount_paise')::numeric <> trunc((e ->> 'amount_paise')::numeric)
                    or (e ->> 'amount_paise')::numeric not between 1 and 1000000000000000) then
    raise exception 'Each payment needs who pays, who is paid and a whole amount in paise.' using errcode = 'PKY25';
  end if;
  if exists (
    with t as (
      select (e ->> 'from_member_id')::uuid as from_id, (e ->> 'to_member_id')::uuid as to_id, (e ->> 'amount_paise')::bigint as amount
        from jsonb_array_elements(p_transfers) e
    ),
    b as (
      select (e ->> 'member_id')::uuid as member_id, (e ->> 'balance_paise')::bigint as balance
        from jsonb_array_elements(v_current) e
    ),
    moved as (
      select member_id, sum(delta) as delta
        from (select from_id as member_id, amount as delta from t
              union all
              select to_id, -amount from t) d
       group by member_id
    )
    -- someone pays themselves, or the same two people twice
    select 1 from t where from_id = to_id
    union all
    select 1 from t group by from_id, to_id having count(*) > 1
    -- money goes from someone who owes to someone who is owed
    union all
    select 1 from t left join b on b.member_id = t.from_id where coalesce(b.balance, 0) >= 0
    union all
    select 1 from t left join b on b.member_id = t.to_id where coalesce(b.balance, 0) <= 0
    -- and leaves everyone at exactly zero
    union all
    select 1 from b left join moved m on m.member_id = b.member_id where b.balance + coalesce(m.delta, 0) <> 0
  ) then
    raise exception 'The plan doesn''t settle the balances exactly.' using errcode = 'PKY25';
  end if;

  select coalesce(max(r.number), 0) + 1 into v_number from public.settlement_rounds r where r.group_id = p_group_id;
  insert into public.settlement_rounds (group_id, number, as_of_entry_id, status, finalized_by, creation_request_id, closed_at, closed_by)
  values (p_group_id, v_number, v_head, case when p_carry_forward then 'carried_forward' else 'open' end, p_user_id, p_request_id,
          case when p_carry_forward then now() end, case when p_carry_forward then p_user_id end)
  on conflict (finalized_by, creation_request_id) do nothing
  returning id into v_id;
  if v_id is null then -- the same request, sent twice at the same moment
    select r.id into v_id from public.settlement_rounds r where r.finalized_by = p_user_id and r.creation_request_id = p_request_id;
    return v_id;
  end if;

  insert into public.settlement_round_balances (round_id, group_id, member_id, balance_paise)
  select v_id, p_group_id, (e ->> 'member_id')::uuid, (e ->> 'balance_paise')::bigint
    from jsonb_array_elements(v_current) e;
  insert into public.settlement_round_transfers (round_id, group_id, position, from_member_id, to_member_id, amount_paise, carried_forward_paise)
  select v_id, p_group_id, t.n, (t.e ->> 'from_member_id')::uuid, (t.e ->> 'to_member_id')::uuid, (t.e ->> 'amount_paise')::bigint,
         case when p_carry_forward then (t.e ->> 'amount_paise')::bigint end
    from jsonb_array_elements(p_transfers) with ordinality as t(e, n);

  select sum(t.amount_paise), count(*) into v_total, v_count from public.settlement_round_transfers t where t.round_id = v_id;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, p_user_id,
          case when p_carry_forward then 'settlement_round_carried_forward' else 'settlement_round_finalized' end,
          jsonb_build_object('round_id', v_id, 'number', v_number, 'amount_paise', v_total, 'payment_count', v_count));
  return v_id;
end;
$$;

revoke all on function public.get_settlement_snapshot(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_settlement_snapshot(uuid, uuid, uuid) to service_role;
revoke all on function public.save_settlement_round(uuid, uuid, uuid, bigint, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.save_settlement_round(uuid, uuid, uuid, bigint, jsonb, jsonb, boolean) to service_role;

-- ---------------------------------------------------------------------------------------------
-- API: carrying a round forward
-- ---------------------------------------------------------------------------------------------

-- An admin keeps what is left of an open round outstanding instead of settling it now. What was
-- still due on each of its payments (less what has been confirmed) is kept on the round; the
-- balances stay where they are, so it is all in the next round. Payments still waiting to be
-- confirmed keep counting once they are.
create or replace function public.carry_forward_settlement_round(p_round_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_round public.settlement_rounds;
  v_group public.groups;
  v_total bigint;
begin
  select * into v_round from public.settlement_rounds r where r.id = p_round_id;
  if not found or v_user is null
     or not exists (select 1 from public.group_members m
                     where m.group_id = v_round.group_id and m.user_id = v_user and m.status = 'active' and m.role = 'admin') then
    raise exception 'Only admins can carry a round forward.' using errcode = '42501';
  end if;
  select * into v_group from public.groups g where g.id = v_round.group_id for share;
  select * into v_round from public.settlement_rounds r where r.id = p_round_id for update;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before changing its rounds.' using errcode = 'PKY03';
  end if;
  if v_round.status <> 'open' then
    raise exception 'Round % is already %.', v_round.number, replace(v_round.status, '_', ' ') using errcode = 'PKY24';
  end if;

  update public.settlement_round_transfers t
     set carried_forward_paise = greatest(t.amount_paise - (private.transfer_paid(t.id)).confirmed_paise, 0)
   where t.round_id = p_round_id;
  update public.settlement_rounds set status = 'carried_forward', closed_at = now(), closed_by = v_user where id = p_round_id;

  select sum(t.carried_forward_paise) into v_total from public.settlement_round_transfers t where t.round_id = p_round_id;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_round.group_id, v_user, 'settlement_round_carried_forward',
          jsonb_build_object('round_id', p_round_id, 'number', v_round.number)
          || case when v_total > 0 then jsonb_build_object('amount_paise', v_total) else '{}'::jsonb end);
end;
$$;

revoke all on function public.carry_forward_settlement_round(uuid) from public, anon;
grant execute on function public.carry_forward_settlement_round(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: paying by a round's plan
-- ---------------------------------------------------------------------------------------------

-- Records a payment towards one payment of an open round's plan, all of what is left or a part,
-- and returns its id. Whoever pays marks it paid (it waits for whoever is paid to confirm it);
-- whoever is paid records it (it counts at once). Together a payment's parts, confirmed or
-- waiting, never come to more than it. Idempotent per p_request_id.
create or replace function public.record_round_payment(
  p_transfer_id uuid,
  p_request_id uuid,
  p_amount_paise bigint,
  p_method text,
  p_paid_on date,
  p_note text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_transfer public.settlement_round_transfers;
  v_round public.settlement_rounds;
  v_group public.groups;
  v_me public.group_members;
  v_note text := private.clean_message(p_note);
  v_left bigint;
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

  select * into v_transfer from public.settlement_round_transfers t where t.id = p_transfer_id;
  select * into v_me from public.group_members m
   where m.group_id = v_transfer.group_id and m.user_id = v_user and m.status = 'active'
     and m.id in (v_transfer.from_member_id, v_transfer.to_member_id);
  if v_transfer.id is null or v_me.id is null then
    raise exception 'Only whoever pays or is paid can record this payment.' using errcode = '42501';
  end if;
  -- The group, then the round (payments in a round one at a time), then the payment of the plan.
  select * into v_group from public.groups g where g.id = v_transfer.group_id for share;
  select * into v_round from public.settlement_rounds r where r.id = v_transfer.round_id for update;
  perform 1 from public.settlement_round_transfers t where t.id = p_transfer_id for update;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before recording payments.' using errcode = 'PKY03';
  end if;
  if v_round.status <> 'open' then
    raise exception 'Round % is %: pay by the open round instead.', v_round.number, replace(v_round.status, '_', ' ') using errcode = 'PKY24';
  end if;

  if p_method is null or p_method not in ('upi', 'cash', 'bank_transfer', 'manual') then
    raise exception 'Choose how it was paid: UPI, cash, bank transfer or another way.' using errcode = '22023';
  end if;
  if p_amount_paise is null or p_amount_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_paid_on is null or p_paid_on < date '2000-01-01' or p_paid_on > current_date + 1 then
    raise exception 'Pick the date of the payment (not in the future).' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  perform 1 from public.group_members m where m.id in (v_transfer.from_member_id, v_transfer.to_member_id) for share;
  if exists (select 1 from public.group_members m
              where m.id in (v_transfer.from_member_id, v_transfer.to_member_id) and m.status not in ('active', 'pending')) then
    raise exception 'Someone in this payment isn''t in the group any more.' using errcode = 'PKY14';
  end if;

  select v_transfer.amount_paise - p.confirmed_paise - p.pending_paise into v_left from private.transfer_paid(p_transfer_id) p;
  if p_amount_paise > v_left then
    raise exception 'That''s more than is left to pay: % paise.', greatest(v_left, 0) using errcode = 'PKY23';
  end if;

  return private.insert_payment(v_user, v_me.id, v_transfer.group_id, p_request_id, v_transfer.from_member_id, v_transfer.to_member_id,
                                p_amount_paise, p_paid_on, v_note, p_method, p_transfer_id);
end;
$$;

revoke all on function public.record_round_payment(uuid, uuid, bigint, text, date, text) from public, anon;
grant execute on function public.record_round_payment(uuid, uuid, bigint, text, date, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: recording a payment (Phase 5B), now with how it was paid. A payment between two people in
-- an open round's plan, in that direction and within what is left of it, goes towards it.
-- ---------------------------------------------------------------------------------------------
drop function public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text);

create or replace function public.record_settlement(
  p_group_id uuid,
  p_request_id uuid,
  p_from_member uuid,
  p_to_member uuid,
  p_amount_paise bigint,
  p_settled_on date,
  p_note text default null,
  p_method text default 'manual'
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
  v_note text := private.clean_message(p_note);
  v_round uuid;
  v_transfer public.settlement_round_transfers;
  v_link uuid;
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

  if p_method is null or p_method not in ('upi', 'cash', 'bank_transfer', 'manual') then
    raise exception 'Choose how it was paid: UPI, cash, bank transfer or another way.' using errcode = '22023';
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

  -- The open round's payment between them, if this fits in what is left of it.
  select r.id into v_round from public.settlement_rounds r where r.group_id = p_group_id and r.status = 'open' for update;
  if v_round is not null then
    select * into v_transfer from public.settlement_round_transfers t
     where t.round_id = v_round and t.from_member_id = p_from_member and t.to_member_id = p_to_member
       for update;
    if v_transfer.id is not null
       and p_amount_paise <= v_transfer.amount_paise - (select p.confirmed_paise + p.pending_paise from private.transfer_paid(v_transfer.id) p) then
      v_link := v_transfer.id;
    end if;
  end if;

  return private.insert_payment(v_user, v_me.id, p_group_id, p_request_id, p_from_member, p_to_member,
                                p_amount_paise, p_settled_on, v_note, p_method, v_link);
end;
$$;

revoke all on function public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text, text) from public, anon;
grant execute on function public.record_settlement(uuid, uuid, uuid, uuid, bigint, date, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: reading rounds
-- ---------------------------------------------------------------------------------------------

-- A payment now says how it was made and which payment of a round it is for.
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
           'method', s.method,
           'round_transfer_id', s.round_transfer_id,
           'round_id', t.round_id,
           'recorded_by', s.recorded_by,
           'recorded_by_name', rec.full_name,
           'created_at', s.created_at,
           'resolved_at', s.resolved_at,
           'resolved_by', s.resolved_by,
           'resolved_by_name', res.full_name)
    from public.settlements s
    left join public.settlement_round_transfers t on t.id = s.round_transfer_id
    left join public.profiles rec on rec.id = s.recorded_by
    left join public.profiles res on res.id = s.resolved_by
   where s.id = p_settlement_id;
$$;

-- A round, its snapshot and its plan. The receiver's UPI ID comes with a payment only for whoever
-- pays it, and only while the round is open.
create or replace function private.settlement_round_json(p_round_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', r.id,
           'number', r.number,
           'status', r.status,
           'as_of_entry_id', r.as_of_entry_id,
           'finalized_by', r.finalized_by,
           'finalized_by_name', fin.full_name,
           'finalized_at', r.finalized_at,
           'closed_at', r.closed_at,
           'closed_by', r.closed_by,
           'closed_by_name', clo.full_name,
           'balances', coalesce((
             select jsonb_agg(jsonb_build_object('member_id', b.member_id, 'balance_paise', b.balance_paise)
                              order by b.balance_paise desc, b.member_id)
               from public.settlement_round_balances b
              where b.round_id = r.id
           ), '[]'::jsonb),
           'transfers', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', t.id,
                      'from_member_id', t.from_member_id,
                      'to_member_id', t.to_member_id,
                      'amount_paise', t.amount_paise,
                      'carried_forward_paise', t.carried_forward_paise,
                      'to_upi_id', case when r.status = 'open' and payer.user_id = (select auth.uid()) and payer.status = 'active'
                                        then receiver.upi_id end)
                    order by t.position)
               from public.settlement_round_transfers t
               join public.group_members payer on payer.id = t.from_member_id
               left join public.group_members rm on rm.id = t.to_member_id
               left join public.profiles receiver on receiver.id = rm.user_id
              where t.round_id = r.id
           ), '[]'::jsonb))
    from public.settlement_rounds r
    left join public.profiles fin on fin.id = r.finalized_by
    left join public.profiles clo on clo.id = r.closed_by
   where r.id = p_round_id;
$$;

revoke all on function private.settlement_round_json(uuid) from public, anon, authenticated;

-- A group's settlement rounds, the latest first (null-free: [] for a group you aren't in).
create or replace function public.get_settlement_rounds(p_group_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(private.settlement_round_json(r.id) order by r.number desc), '[]'::jsonb)
    from public.settlement_rounds r
   where r.group_id = p_group_id
     and p_group_id in (select private.my_group_ids());
$$;

revoke all on function public.get_settlement_rounds(uuid) from public, anon;
grant execute on function public.get_settlement_rounds(uuid) to authenticated;

-- Your payments in open rounds, across your groups: what you should pay or be paid, how much of it
-- is confirmed and how much is waiting, the other person, and (when you pay) their UPI ID.
create or replace function public.list_my_round_transfers()
returns table (
  group_id uuid,
  round_id uuid,
  round_number integer,
  transfer_id uuid,
  from_member_id uuid,
  to_member_id uuid,
  amount_paise bigint,
  paid_paise bigint,
  pending_paise bigint,
  to_upi_id text,
  other_member_id uuid,
  other_user_id uuid,
  other_name text,
  other_avatar_emoji text,
  other_avatar_url text,
  other_status text
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.group_id, r.id, r.number, t.id, t.from_member_id, t.to_member_id, t.amount_paise,
         p.confirmed_paise, p.pending_paise,
         case when me.id = t.from_member_id then rp.upi_id end,
         o.id, o.user_id, coalesce(op.full_name, o.invited_name, private.mask_phone(o.phone)),
         op.avatar_emoji, op.avatar_url, o.status
    from public.group_members me
    join public.settlement_rounds r on r.group_id = me.group_id and r.status = 'open'
    join public.settlement_round_transfers t on t.round_id = r.id and me.id in (t.from_member_id, t.to_member_id)
    cross join lateral private.transfer_paid(t.id) p
    join public.group_members o on o.id = case when me.id = t.from_member_id then t.to_member_id else t.from_member_id end
    left join public.profiles op on op.id = o.user_id
    left join public.group_members rm on rm.id = t.to_member_id
    left join public.profiles rp on rp.id = rm.user_id
   where me.user_id = (select auth.uid())
     and me.status = 'active'
   order by r.group_id, t.position;
$$;

revoke all on function public.list_my_round_transfers() from public, anon;
grant execute on function public.list_my_round_transfers() to authenticated;
