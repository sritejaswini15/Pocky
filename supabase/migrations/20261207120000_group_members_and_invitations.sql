-- Pocky · Phase 3B · Group members and invitations
--
-- Adds member management to groups:
--   * Members are added by phone number or picked from people the adder already shares a group
--     with. A registered Pocky user is added straight away.
--   * A phone number with no Pocky account becomes a *pending* ("shadow") membership: a real
--     group_members row with a phone and no user. When someone verifies that number (sign-up or
--     adding a phone to their account), the database attaches their account to that same row.
--     Future ledger entries for a pending member therefore follow them when they join.
--   * Each pending membership has an invitation link: a random 256-bit token, stored only as a
--     SHA-256 hash, valid for 7 days and usable once. "Invite again" replaces it.
--   * Admins remove members and change roles. Leaving or being removed never deletes the row,
--     so a member's history (and, later, their financial history) stays with the group.
--
-- Error codes added (see also 20261206120000_create_groups.sql):
--   PKY04  the group is full (100 members and invitations)
--   PKY05  too many people added in the last hour
--   PKY06  already a member / that number is already invited
--   PKY07  removing yourself (leave the group instead)
--   PKY08  a group needs at least one admin
--   PKY09  invitation not found or cancelled
--   PKY10  invitation expired
--   PKY11  invitation already used by someone else

-- ---------------------------------------------------------------------------------------------
-- group_members: one row per person per group, including pending (phone-only) members
-- ---------------------------------------------------------------------------------------------
alter table public.group_members drop constraint group_members_pkey;

alter table public.group_members
  add column id uuid not null default gen_random_uuid(),
  -- active: in the group · pending: invited by phone, no account attached yet
  -- left: left the group · removed: removed by an admin, or an invitation that was cancelled
  add column status text not null default 'active',
  -- The invited number (E.164). Kept after the invitation is accepted, as a record.
  add column phone text,
  -- Name the inviter typed for a pending member; the member's profile name replaces it on joining.
  add column invited_name text,
  add column added_by uuid references public.profiles (id) on delete set null,
  add column added_at timestamptz not null default now(),
  add column removed_by uuid references public.profiles (id) on delete set null,
  -- SHA-256 (hex) of the invitation token. The token itself is never stored.
  add column invite_token_hash text,
  add column invite_expires_at timestamptz;

update public.group_members
   set status = case when left_at is null then 'active' else 'left' end,
       role = case when left_at is null then role else 'member' end,
       added_at = joined_at;

alter table public.group_members add primary key (id);
alter table public.group_members alter column user_id drop not null;
alter table public.group_members alter column joined_at drop not null;

alter table public.group_members
  add constraint group_members_one_row_per_user unique (group_id, user_id),
  add constraint group_members_status_valid check (status in ('active', 'pending', 'left', 'removed')),
  -- Active and former members are people with accounts; pending ones are phone numbers.
  add constraint group_members_identity check (
    case status
      when 'pending' then user_id is null and phone is not null
      when 'removed' then user_id is not null or phone is not null
      else user_id is not null
    end
  ),
  add constraint group_members_ended_matches_status check ((status in ('left', 'removed')) = (left_at is not null)),
  add constraint group_members_active_has_joined check (status <> 'active' or joined_at is not null),
  -- Only active members hold a role other than member.
  add constraint group_members_only_active_admins check (status = 'active' or role = 'member'),
  add constraint group_members_phone_e164 check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$'),
  add constraint group_members_invited_name_valid check (
    invited_name is null
    or (invited_name = btrim(invited_name) and char_length(invited_name) between 1 and 60 and invited_name !~ '[[:cntrl:]]')
  ),
  add constraint group_members_invite_complete check ((invite_token_hash is null) = (invite_expires_at is null));

drop index if exists public.group_members_active_by_user;
create index group_members_active_by_user on public.group_members (user_id, group_id) where status = 'active';
create unique index group_members_one_pending_per_phone on public.group_members (group_id, phone) where status = 'pending';
create index group_members_pending_by_phone on public.group_members (phone) where status = 'pending';
create unique index group_members_invite_token on public.group_members (invite_token_hash) where invite_token_hash is not null;
create index group_members_added_recently on public.group_members (added_by, added_at);

comment on column public.group_members.status is
  'active | pending (invited by phone, no account yet) | left | removed. Rows are never deleted while the group exists.';
comment on column public.group_members.invite_token_hash is
  'SHA-256 of the invitation token. Only the hash is stored; the token is shown once to the inviter.';

-- Clients read memberships through RLS, but only these columns. Phone numbers, invitation hashes
-- and inviter details are served by get_group_members(), which decides who may see what.
revoke select on table public.group_members from authenticated;
grant select (id, group_id, user_id, role, status, joined_at, left_at) on table public.group_members to authenticated;

-- ---------------------------------------------------------------------------------------------
-- groups: who may add members
-- ---------------------------------------------------------------------------------------------
alter table public.groups add column members_can_add boolean not null default true;
comment on column public.groups.members_can_add is 'true: every member can add people · false: only admins can.';
grant update (members_can_add) on table public.groups to authenticated;

-- ---------------------------------------------------------------------------------------------
-- group_activity: membership events
-- ---------------------------------------------------------------------------------------------
alter table public.group_activity drop constraint group_activity_kind_valid;
alter table public.group_activity add constraint group_activity_kind_valid check (
  kind in (
    'group_created', 'group_renamed', 'emoji_changed', 'theme_changed', 'description_changed',
    'group_archived', 'group_restored', 'member_joined', 'member_left', 'admin_assigned',
    'member_added', 'member_invited', 'member_removed', 'invitation_cancelled', 'role_changed',
    'permissions_changed'
  )
);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create or replace function private.my_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id from public.group_members m
   where m.user_id = (select auth.uid()) and m.status = 'active';
$$;

create or replace function private.my_admin_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id from public.group_members m
   where m.user_id = (select auth.uid()) and m.status = 'active' and m.role = 'admin';
$$;

-- A membership's net balance in integer paise (positive: gets money back; negative: owes).
-- Keyed by membership so pending members can have balances once expenses exist. No ledger yet,
-- so every balance is zero; the ledger phase replaces this body.
create or replace function private.member_balance_paise(p_member_id uuid)
returns bigint
language sql
stable
set search_path = ''
as $$
  select 0::bigint;
$$;

create or replace function private.group_has_outstanding_balances(p_group_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and private.member_balance_paise(m.id) <> 0
  );
$$;

drop function private.member_balance_paise(uuid, uuid);

-- "•••• 3210": enough to tell people apart without revealing the number.
create or replace function private.mask_phone(p_phone text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_phone is null then null else '•••• ' || right(p_phone, 4) end;
$$;

create or replace function private.new_invite_token()
returns text
language sql
volatile
set search_path = ''
as $$
  -- 32 random bytes, base64url without padding (43 characters).
  select translate(rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='), '+/', '-_');
$$;

create or replace function private.invite_token_hash(p_token text)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(convert_to(p_token, 'UTF8'), 'sha256'), 'hex');
$$;

-- Where an invitation stands, from its membership row:
--   pending · expired · used (accepted, by phone or link; also once that person left or was
--   removed) · cancelled (an admin or the inviter cancelled it).
-- When a link is accepted by someone already in the group, the pending row is closed with no user
-- and no remover (see claim_pending_membership), which counts as used.
create or replace function private.invite_state(p_status text, p_user_id uuid, p_removed_by uuid, p_expires_at timestamptz)
returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_status = 'pending' and p_expires_at <= now() then 'expired'
    when p_status = 'pending' then 'pending'
    when p_status = 'removed' and p_user_id is null and p_removed_by is not null then 'cancelled'
    else 'used'
  end;
$$;

-- Checks that the caller may add people to the group right now. Locks the group row so
-- concurrent additions can't push it past the size limit.
create or replace function private.assert_can_add_members(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_group public.groups;
begin
  select * into v_group from public.groups g where g.id = p_group_id for update;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active'
       and (m.role = 'admin' or v_group.members_can_add)
  ) then
    raise exception 'You can''t add people to this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before making changes.' using errcode = 'PKY03';
  end if;
  if (select count(*) from public.group_members m where m.group_id = p_group_id and m.status in ('active', 'pending')) >= 100 then
    raise exception 'This group is full: it can have up to 100 members and invitations.' using errcode = 'PKY04';
  end if;
  if (select count(*) from public.group_members m where m.added_by = v_user and m.added_at > now() - interval '1 hour') >= 50 then
    raise exception 'You''ve added a lot of people recently. Try again in a little while.' using errcode = 'PKY05';
  end if;
end;
$$;

-- Adds (or re-adds) a registered user. Callers have already checked permissions.
create or replace function private.add_registered_member(p_group_id uuid, p_user_id uuid, p_name text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_row public.group_members;
  v_id uuid;
begin
  select * into v_row from public.group_members m where m.group_id = p_group_id and m.user_id = p_user_id for update;
  if found then
    if v_row.status = 'active' then
      raise exception 'They''re already in this group.' using errcode = 'PKY06';
    end if;
    -- A former member comes back on their own row, with their history.
    update public.group_members
       set status = 'active', role = 'member', joined_at = now(), left_at = null, removed_by = null,
           added_by = v_actor, added_at = now(), invited_name = coalesce(p_name, invited_name)
     where id = v_row.id;
    v_id := v_row.id;
  else
    -- invited_name: shown until they finish setting up their profile.
    insert into public.group_members (group_id, user_id, invited_name, role, status, joined_at, added_by, added_at)
    values (p_group_id, p_user_id, p_name, 'member', 'active', now(), v_actor, now())
    returning id into v_id;
  end if;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, v_actor, 'member_added', jsonb_build_object('user_id', p_user_id, 'member_id', v_id));
  return v_id;
end;
$$;

-- Attaches a user's account to a pending membership: by verified phone (trigger) or by accepting
-- an invitation link. If the user already has a row in the group, that row is kept (and
-- reactivated) and the pending row is closed. There is no ledger yet; the ledger phase must move
-- the pending row's entries onto the user's row at this point.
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

revoke all on function private.member_balance_paise(uuid) from public, anon, authenticated;
revoke all on function private.group_has_outstanding_balances(uuid) from public, anon, authenticated;
revoke all on function private.mask_phone(text) from public, anon, authenticated;
revoke all on function private.new_invite_token() from public, anon, authenticated;
revoke all on function private.invite_token_hash(text) from public, anon, authenticated;
revoke all on function private.assert_can_add_members(uuid) from public, anon, authenticated;
revoke all on function private.add_registered_member(uuid, uuid, text) from public, anon, authenticated;
revoke all on function private.invite_state(text, uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function private.claim_pending_membership(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- A verified phone claims its pending memberships. profiles.phone_number only ever holds a number
-- whose OTP was verified (see the profiles migration), so this is the proof of ownership.
-- ---------------------------------------------------------------------------------------------
create or replace function private.claim_memberships_for_verified_phone()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member_id uuid;
begin
  if new.phone_number is null or (tg_op = 'UPDATE' and new.phone_number is not distinct from old.phone_number) then
    return null;
  end if;
  for v_member_id in
    select m.id from public.group_members m where m.phone = new.phone_number and m.status = 'pending'
  loop
    perform private.claim_pending_membership(v_member_id, new.id);
  end loop;
  return null;
end;
$$;

create trigger profiles_claim_group_memberships
  after insert or update of phone_number on public.profiles
  for each row
  execute function private.claim_memberships_for_verified_phone();

revoke all on function private.claim_memberships_for_verified_phone() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Group triggers: also guard and record the "who can add members" setting
-- ---------------------------------------------------------------------------------------------
create or replace function private.groups_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status = 'archived' and new.status = 'archived'
     and (new.name is distinct from old.name
          or new.emoji is distinct from old.emoji
          or new.theme is distinct from old.theme
          or new.description is distinct from old.description
          or new.members_can_add is distinct from old.members_can_add) then
    raise exception 'This group is archived. Restore it before making changes.'
      using errcode = 'PKY03';
  end if;
  if new.status is distinct from old.status then
    new.archived_at := case when new.status = 'archived' then now() end;
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create or replace function private.groups_record_activity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
begin
  if new.name is distinct from old.name then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (new.id, v_actor, 'group_renamed', jsonb_build_object('from', old.name, 'to', new.name));
  end if;
  if new.emoji is distinct from old.emoji then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (new.id, v_actor, 'emoji_changed', jsonb_build_object('from', old.emoji, 'to', new.emoji));
  end if;
  if new.theme is distinct from old.theme then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (new.id, v_actor, 'theme_changed', jsonb_build_object('from', old.theme, 'to', new.theme));
  end if;
  if new.description is distinct from old.description then
    insert into public.group_activity (group_id, actor_id, kind)
    values (new.id, v_actor, 'description_changed');
  end if;
  if new.members_can_add is distinct from old.members_can_add then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (new.id, v_actor, 'permissions_changed', jsonb_build_object('members_can_add', new.members_can_add));
  end if;
  if new.status is distinct from old.status then
    insert into public.group_activity (group_id, actor_id, kind)
    values (new.id, v_actor, case new.status when 'archived' then 'group_archived' else 'group_restored' end);
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Existing API functions, updated for membership status
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_group(
  p_name text,
  p_emoji text,
  p_theme text,
  p_request_id uuid,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_group_id uuid;
begin
  if v_user is null then
    raise exception 'Sign in to create a group.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_user and p.onboarding_completed) then
    raise exception 'Finish setting up your profile before creating a group.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;

  insert into public.groups (name, emoji, theme, description, created_by, creation_request_id)
  values (p_name, p_emoji, p_theme, p_description, v_user, p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_group_id;

  if v_group_id is null then
    select g.id into v_group_id
      from public.groups g
     where g.created_by = v_user and g.creation_request_id = p_request_id;
    return v_group_id;
  end if;

  insert into public.group_members (group_id, user_id, role, status, joined_at, added_by, added_at)
  values (v_group_id, v_user, 'admin', 'active', now(), v_user, now());
  insert into public.group_activity (group_id, actor_id, kind) values (v_group_id, v_user, 'group_created');
  return v_group_id;
end;
$$;

create or replace function public.set_group_archived(p_group_id uuid, p_archived boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_group_id not in (select private.my_admin_group_ids()) then
    raise exception 'Only group admins can archive or restore a group.' using errcode = '42501';
  end if;
  update public.groups
     set status = case when p_archived then 'archived' else 'active' end
   where id = p_group_id
     and status <> case when p_archived then 'archived' else 'active' end;
end;
$$;

create or replace function public.leave_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_member_id uuid;
  v_role text;
  v_successor uuid;
begin
  perform 1 from public.groups g where g.id = p_group_id for update;

  select m.id, m.role into v_member_id, v_role
    from public.group_members m
   where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active';
  if not found then
    raise exception 'You are not a member of this group.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.status = 'active' and m.id <> v_member_id
  ) then
    raise exception 'You are the only member of this group. Archive or delete it instead.'
      using errcode = 'PKY02';
  end if;

  if private.member_balance_paise(v_member_id) <> 0 then
    raise exception 'Settle up before leaving this group.' using errcode = 'PKY01';
  end if;

  -- The row stays (status 'left'), keeping the member's history with the group.
  update public.group_members set status = 'left', role = 'member', left_at = now() where id = v_member_id;
  insert into public.group_activity (group_id, actor_id, kind) values (p_group_id, v_user, 'member_left');

  if v_role = 'admin' and not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.status = 'active' and m.role = 'admin'
  ) then
    select m.user_id into v_successor
      from public.group_members m
     where m.group_id = p_group_id and m.status = 'active'
     order by m.joined_at, m.id
     limit 1;
    update public.group_members set role = 'admin'
     where group_id = p_group_id and user_id = v_successor;
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (p_group_id, null, 'admin_assigned', jsonb_build_object('user_id', v_successor));
  end if;
end;
$$;

create or replace function public.delete_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_group_id not in (select private.my_admin_group_ids()) then
    raise exception 'Only group admins can delete a group.' using errcode = '42501';
  end if;
  perform 1 from public.groups g where g.id = p_group_id for update;
  if private.group_has_outstanding_balances(p_group_id) then
    raise exception 'This group still has outstanding balances. Settle up before deleting it.'
      using errcode = 'PKY01';
  end if;
  delete from public.groups where id = p_group_id;
end;
$$;

-- Return types change, so these are dropped and recreated.
drop function public.list_my_groups();
drop function public.get_group_members(uuid);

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
         case when a.id is not null then jsonb_build_object(
           'id', a.id,
           'kind', a.kind,
           'actor_id', a.actor_id,
           'actor_name', actor.full_name,
           'subject_name', coalesce(subject.full_name, a.details ->> 'name'),
           'details', a.details,
           'created_at', a.created_at
         ) end
    from public.group_members me
    join public.groups g on g.id = me.group_id
    left join lateral (
      select ga.* from public.group_activity ga where ga.group_id = g.id order by ga.id desc limit 1
    ) a on true
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = (a.details ->> 'user_id')::uuid
   where me.user_id = (select auth.uid())
     and me.status = 'active'
   order by coalesce(a.created_at, g.created_at) desc, g.id;
$$;

-- Everyone in a group the caller is in: active, pending (invited) and former members.
-- Phone numbers: a member sees their own; admins and the inviter see a pending invitee's (they
-- typed it); everyone else gets the last four digits only.
create function public.get_group_members(p_group_id uuid)
returns table (
  member_id uuid,
  user_id uuid,
  full_name text,
  avatar_emoji text,
  avatar_url text,
  role text,
  status text,
  joined_at timestamptz,
  added_at timestamptz,
  left_at timestamptz,
  added_by uuid,
  added_by_name text,
  phone text,
  phone_last4 text,
  invite_expires_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with me as (
    select m.role from public.group_members m
     where m.group_id = p_group_id and m.user_id = (select auth.uid()) and m.status = 'active'
  )
  select m.id, m.user_id, coalesce(p.full_name, m.invited_name), p.avatar_emoji, p.avatar_url,
         m.role, m.status, m.joined_at, m.added_at, m.left_at, m.added_by, adder.full_name,
         case
           when m.user_id = (select auth.uid()) then p.phone_number
           when m.status = 'pending' and ((select role from me) = 'admin' or m.added_by = (select auth.uid())) then m.phone
         end,
         right(coalesce(p.phone_number, m.phone), 4),
         case when m.status = 'pending' then m.invite_expires_at end
    from public.group_members m
    left join public.profiles p on p.id = m.user_id
    left join public.profiles adder on adder.id = m.added_by
   where m.group_id = p_group_id
     and exists (select 1 from me)
     and not (m.status = 'removed' and m.user_id is null) -- cancelled invitations
   order by case m.status when 'active' then 0 when 'pending' then 1 else 2 end,
            (m.role = 'admin') desc, coalesce(m.joined_at, m.added_at), m.id;
$$;

create or replace function public.get_group_activity(p_group_id uuid, p_limit integer default 20)
returns table (
  id bigint,
  kind text,
  actor_id uuid,
  actor_name text,
  subject_name text,
  details jsonb,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.kind, a.actor_id, actor.full_name, coalesce(subject.full_name, a.details ->> 'name'), a.details, a.created_at
    from public.group_activity a
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = (a.details ->> 'user_id')::uuid
   where a.group_id = p_group_id
     and p_group_id in (select private.my_group_ids())
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

-- ---------------------------------------------------------------------------------------------
-- API: adding members
-- ---------------------------------------------------------------------------------------------

-- Adds someone by phone number (E.164). A registered Pocky user with that verified number joins
-- straight away; otherwise a pending membership is created and its invitation token returned
-- (once) for the inviter to share.
create or replace function public.add_group_member_by_phone(p_group_id uuid, p_phone text, p_name text default null)
returns table (member_id uuid, member_status text, invite_token text, invite_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_target uuid;
  v_name text := private.clean_display_name(p_name);
  v_token text;
  v_expires timestamptz := now() + interval '7 days';
  v_id uuid;
begin
  perform private.assert_can_add_members(p_group_id);
  if p_phone is null or p_phone !~ '^\+[1-9][0-9]{6,14}$' then
    raise exception 'Enter a valid mobile number with its country code.' using errcode = '22023';
  end if;

  select p.id into v_target from public.profiles p where p.phone_number = p_phone;
  if v_target is not null then
    return query select private.add_registered_member(p_group_id, v_target, v_name), 'active'::text, null::text, null::timestamptz;
    return;
  end if;

  if exists (select 1 from public.group_members m where m.group_id = p_group_id and m.phone = p_phone and m.status = 'pending') then
    raise exception 'That number has already been invited to this group.' using errcode = 'PKY06';
  end if;

  v_token := private.new_invite_token();
  insert into public.group_members (group_id, user_id, phone, invited_name, role, status, joined_at, added_by, added_at, invite_token_hash, invite_expires_at)
  values (p_group_id, null, p_phone, v_name, 'member', 'pending', null, v_user, now(), private.invite_token_hash(v_token), v_expires)
  returning id into v_id;

  -- Activity is visible to every member: name or masked number only, never the full number.
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, v_user, 'member_invited', jsonb_build_object('member_id', v_id, 'name', coalesce(v_name, private.mask_phone(p_phone))));

  return query select v_id, 'pending'::text, v_token, v_expires;
end;
$$;

-- Adds a registered user the caller already shares a group with ("people you know").
create or replace function public.add_group_member_by_user(p_group_id uuid, p_user_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.assert_can_add_members(p_group_id);
  if p_user_id is null or not exists (
    select 1
      from public.group_members mine
      join public.group_members theirs on theirs.group_id = mine.group_id
     where mine.user_id = (select auth.uid()) and mine.status = 'active'
       and theirs.user_id = p_user_id and theirs.status = 'active'
  ) then
    raise exception 'You can only add people you share a group with. Add others by phone number.' using errcode = '42501';
  end if;
  return private.add_registered_member(p_group_id, p_user_id);
end;
$$;

-- People the caller shares other groups with, who aren't in this group yet.
create or replace function public.suggest_group_members(p_group_id uuid)
returns table (user_id uuid, full_name text, avatar_emoji text, avatar_url text, phone_last4 text, shared_groups integer)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, p.full_name, p.avatar_emoji, p.avatar_url, right(p.phone_number, 4), count(distinct theirs.group_id)::integer
    from public.group_members mine
    join public.group_members theirs
      on theirs.group_id = mine.group_id and theirs.status = 'active' and theirs.user_id <> mine.user_id
    join public.profiles p on p.id = theirs.user_id
   where mine.user_id = (select auth.uid())
     and mine.status = 'active'
     and p_group_id in (select private.my_group_ids())
     and not exists (
       select 1 from public.group_members x where x.group_id = p_group_id and x.user_id = p.id and x.status = 'active'
     )
   group by p.id
   order by count(distinct theirs.group_id) desc, p.full_name nulls last, p.id
   limit 50;
$$;

-- "Invite again": a new link (7 days) for a pending member; the previous link stops working.
create or replace function public.resend_group_invite(p_member_id uuid)
returns table (invite_token text, invite_expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.group_members;
  v_group public.groups;
  v_token text := private.new_invite_token();
  v_expires timestamptz := now() + interval '7 days';
begin
  select * into v_row from public.group_members m where m.id = p_member_id;
  select * into v_group from public.groups g where g.id = v_row.group_id;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = v_row.group_id and m.user_id = (select auth.uid()) and m.status = 'active'
       and (m.role = 'admin' or v_group.members_can_add or v_row.added_by = (select auth.uid()))
  ) then
    raise exception 'You can''t invite people to this group.' using errcode = '42501';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'This invitation is no longer open.' using errcode = 'PKY09';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before making changes.' using errcode = 'PKY03';
  end if;
  update public.group_members
     set invite_token_hash = private.invite_token_hash(v_token), invite_expires_at = v_expires
   where id = v_row.id;
  return query select v_token, v_expires;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: managing members
-- ---------------------------------------------------------------------------------------------

-- Removes a member (admins), or cancels a pending invitation (admins, or whoever sent it).
-- The row is kept with status 'removed', so their history stays with the group.
create or replace function public.remove_group_member(p_member_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_row public.group_members;
  v_group public.groups;
  v_is_admin boolean;
begin
  select * into v_row from public.group_members m where m.id = p_member_id;
  select * into v_group from public.groups g where g.id = v_row.group_id for update;
  select * into v_row from public.group_members m where m.id = p_member_id for update;

  v_is_admin := v_row.group_id in (select private.my_admin_group_ids());
  if v_row.id is null or not (
    v_is_admin
    or (v_row.status = 'pending' and v_row.added_by = v_user and v_row.group_id in (select private.my_group_ids()))
  ) then
    raise exception 'Only group admins can remove members.' using errcode = '42501';
  end if;
  if v_row.user_id = v_user then
    raise exception 'To remove yourself, leave the group instead.' using errcode = 'PKY07';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before making changes.' using errcode = 'PKY03';
  end if;
  if v_row.status not in ('active', 'pending') then
    return; -- already gone
  end if;
  if private.member_balance_paise(v_row.id) <> 0 then
    raise exception 'This member still has an unsettled balance. Settle up before removing them.' using errcode = 'PKY01';
  end if;

  update public.group_members
     set status = 'removed', role = 'member', left_at = now(), removed_by = v_user
   where id = v_row.id;

  if v_row.status = 'pending' then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (v_row.group_id, v_user, 'invitation_cancelled',
            jsonb_build_object('member_id', v_row.id, 'name', coalesce(v_row.invited_name, private.mask_phone(v_row.phone))));
  else
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (v_row.group_id, v_user, 'member_removed', jsonb_build_object('user_id', v_row.user_id, 'member_id', v_row.id));
  end if;
end;
$$;

-- Makes an active member an admin, or an admin a member. Admins only; a group keeps at least one admin.
create or replace function public.set_group_member_role(p_member_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row public.group_members;
  v_group public.groups;
begin
  if p_role is null or p_role not in ('admin', 'member') then
    raise exception 'Unknown role.' using errcode = '22023';
  end if;
  select * into v_row from public.group_members m where m.id = p_member_id;
  select * into v_group from public.groups g where g.id = v_row.group_id for update;
  select * into v_row from public.group_members m where m.id = p_member_id for update;

  if v_row.id is null or v_row.group_id not in (select private.my_admin_group_ids()) then
    raise exception 'Only group admins can change roles.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before making changes.' using errcode = 'PKY03';
  end if;
  if v_row.status <> 'active' then
    raise exception 'Only current members can have a role.' using errcode = '22023';
  end if;
  if v_row.role = p_role then
    return;
  end if;
  if p_role = 'member' and not exists (
    select 1 from public.group_members m
     where m.group_id = v_row.group_id and m.status = 'active' and m.role = 'admin' and m.id <> v_row.id
  ) then
    raise exception 'A group needs at least one admin. Make someone else an admin first.' using errcode = 'PKY08';
  end if;

  update public.group_members set role = p_role where id = v_row.id;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_row.group_id, (select auth.uid()), 'role_changed', jsonb_build_object('user_id', v_row.user_id, 'role', p_role));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- API: invitation links
-- ---------------------------------------------------------------------------------------------

-- What an invitation link points to, for the join page. Callable before signing in (the token is
-- the secret). Returns no row for an unknown token. Never returns phone numbers.
--   status: pending | joined (the caller is in the group) | used (someone else accepted it)
--           | expired | cancelled
create or replace function public.get_group_invite(p_token text)
returns table (
  group_id uuid,
  group_name text,
  group_emoji text,
  group_theme text,
  invited_name text,
  inviter_name text,
  member_count integer,
  invite_status text,
  expires_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select g.id, g.name, g.emoji, g.theme, m.invited_name, inviter.full_name,
         (select count(*)::integer from public.group_members x where x.group_id = g.id and x.status = 'active'),
         case
           when exists (
             select 1 from public.group_members x
              where x.group_id = g.id and x.user_id = (select auth.uid()) and x.status = 'active'
           ) then 'joined'
           else private.invite_state(m.status, m.user_id, m.removed_by, m.invite_expires_at)
         end,
         m.invite_expires_at
    from public.group_members m
    join public.groups g on g.id = m.group_id
    left join public.profiles inviter on inviter.id = m.added_by
   where char_length(p_token) between 20 and 100
     and m.invite_token_hash = private.invite_token_hash(p_token);
$$;

-- Accepts an invitation link: attaches the caller's account to the pending membership and returns
-- the group id. Single use; refused once expired, cancelled or used by someone else.
create or replace function public.accept_group_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_row public.group_members;
begin
  if v_user is null then
    raise exception 'Sign in to accept this invitation.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.profiles p where p.id = v_user and p.onboarding_completed) then
    raise exception 'Finish setting up your profile before joining a group.' using errcode = '42501';
  end if;

  select * into v_row from public.group_members m
   where char_length(p_token) between 20 and 100 and m.invite_token_hash = private.invite_token_hash(p_token);
  if not found then
    raise exception 'This invitation link isn''t valid.' using errcode = 'PKY09';
  end if;
  perform 1 from public.groups g where g.id = v_row.group_id for update;
  select * into v_row from public.group_members m where m.id = v_row.id for update;

  if exists (
    select 1 from public.group_members x
     where x.group_id = v_row.group_id and x.user_id = v_user and x.status = 'active'
  ) then
    return v_row.group_id; -- already in (e.g. joined by verifying the invited number)
  end if;

  case private.invite_state(v_row.status, v_row.user_id, v_row.removed_by, v_row.invite_expires_at)
    when 'pending' then
      perform private.claim_pending_membership(v_row.id, v_user);
      return v_row.group_id;
    when 'expired' then
      raise exception 'This invitation has expired.' using errcode = 'PKY10';
    when 'used' then
      raise exception 'This invitation has already been used.' using errcode = 'PKY11';
    else
      raise exception 'This invitation was cancelled.' using errcode = 'PKY09';
  end case;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Privileges for the API functions
-- ---------------------------------------------------------------------------------------------
revoke all on function public.list_my_groups() from public, anon;
revoke all on function public.get_group_members(uuid) from public, anon;
revoke all on function public.add_group_member_by_phone(uuid, text, text) from public, anon;
revoke all on function public.add_group_member_by_user(uuid, uuid) from public, anon;
revoke all on function public.suggest_group_members(uuid) from public, anon;
revoke all on function public.resend_group_invite(uuid) from public, anon;
revoke all on function public.remove_group_member(uuid) from public, anon;
revoke all on function public.set_group_member_role(uuid, text) from public, anon;
revoke all on function public.accept_group_invite(text) from public, anon;
revoke all on function public.get_group_invite(text) from public;

grant execute on function public.list_my_groups() to authenticated;
grant execute on function public.get_group_members(uuid) to authenticated;
grant execute on function public.add_group_member_by_phone(uuid, text, text) to authenticated;
grant execute on function public.add_group_member_by_user(uuid, uuid) to authenticated;
grant execute on function public.suggest_group_members(uuid) to authenticated;
grant execute on function public.resend_group_invite(uuid) to authenticated;
grant execute on function public.remove_group_member(uuid) to authenticated;
grant execute on function public.set_group_member_role(uuid, text) to authenticated;
grant execute on function public.accept_group_invite(text) to authenticated;
-- The join page shows what an invitation is for before the person signs in.
grant execute on function public.get_group_invite(text) to anon, authenticated;
