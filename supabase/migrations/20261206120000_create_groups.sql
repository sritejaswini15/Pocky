-- Pocky · Phase 3A · Groups
--
-- Reusable groups (a trip, a flat, a family…) and who belongs to them.
--
--   public.groups          one row per group: name, emoji, colour theme, description, status
--   public.group_members   membership + role ('admin' | 'member'); leaving keeps the row (left_at)
--   public.group_activity  append-only history of what happened in a group (shown as "last activity")
--
-- Security model
--   * Membership-based RLS: a user can read a group, its members and its activity only while they
--     are an active member of it. Non-members cannot tell whether a group exists.
--   * Clients never insert or delete rows directly. Creating, archiving, restoring, leaving and
--     deleting go through the functions below, which check the caller and run each change in one
--     transaction. The one direct write is UPDATE of name / emoji / theme / description, limited by
--     column grants and to admins by RLS.
--   * A group with outstanding balances can never be deleted, and a member with an outstanding
--     balance cannot leave. Balances come from private.member_balance_paise().

-- RLS policies call helpers in the private schema with the caller's privileges, so signed-in users
-- need USAGE on it. Every function in it is still locked down individually, and the schema is not
-- exposed through the Data API.
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  emoji text not null,
  -- One of the design system's pastel tints (src/lib/groups.ts → GROUP_THEMES).
  theme text not null default 'lavender',
  description text,
  status text not null default 'active',
  archived_at timestamptz,
  -- The group's creator. Kept as null if they later delete their account; the group lives on.
  created_by uuid references public.profiles (id) on delete set null,
  -- Idempotency key sent by the client with create_group(): a retried or double-clicked
  -- submission returns the group already created instead of making a second one.
  creation_request_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint groups_name_valid check (
    name = btrim(name) and char_length(name) between 1 and 50 and name !~ '[[:cntrl:]]'
  ),
  -- One emoji (a grapheme can span several code points, e.g. 🧑🏽‍💻), never free text.
  constraint groups_emoji_valid check (
    char_length(emoji) between 1 and 16 and emoji !~ '[[:alnum:][:space:][:cntrl:]]'
  ),
  constraint groups_theme_valid check (theme in ('peach', 'mint', 'lavender', 'sky', 'blush', 'butter')),
  -- Optional; trimmed; line breaks allowed, other control characters not.
  constraint groups_description_valid check (
    description is null
    or (
      description = btrim(description)
      and char_length(description) between 1 and 300
      and replace(description, E'\n', '') !~ '[[:cntrl:]]'
    )
  ),
  constraint groups_status_valid check (status in ('active', 'archived')),
  constraint groups_archived_at_matches_status check ((status = 'archived') = (archived_at is not null)),
  constraint groups_creation_request_unique unique (created_by, creation_request_id)
);

comment on table public.groups is
  'A Pocky group. Readable by its active members; created via public.create_group().';
comment on column public.groups.creation_request_id is
  'Client-generated idempotency key for create_group(); prevents duplicate groups from repeated submissions.';

create table public.group_members (
  group_id uuid not null references public.groups (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null default 'member',
  joined_at timestamptz not null default now(),
  -- Set when the member leaves. The row stays so the group's history keeps its people.
  left_at timestamptz,
  primary key (group_id, user_id),
  constraint group_members_role_valid check (role in ('admin', 'member')),
  constraint group_members_left_after_joined check (left_at is null or left_at >= joined_at)
);

comment on table public.group_members is
  'Membership of a user in a group. Active while left_at is null. Admins can manage the group.';

create index group_members_active_by_user on public.group_members (user_id, group_id) where left_at is null;

create table public.group_activity (
  id bigint generated always as identity primary key,
  group_id uuid not null references public.groups (id) on delete cascade,
  -- Who did it; null for system actions (e.g. automatic admin hand-over) or deleted accounts.
  actor_id uuid references public.profiles (id) on delete set null,
  kind text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint group_activity_kind_valid check (
    kind in (
      'group_created', 'group_renamed', 'emoji_changed', 'theme_changed', 'description_changed',
      'group_archived', 'group_restored', 'member_joined', 'member_left', 'admin_assigned'
    )
  ),
  constraint group_activity_details_object check (jsonb_typeof(details) = 'object')
);

comment on table public.group_activity is
  'Append-only history of a group. Written only by the database; readable by active members.';

create index group_activity_latest on public.group_activity (group_id, id desc);

-- ---------------------------------------------------------------------------------------------
-- Privileges. Supabase grants ALL on new public tables by default, so revoke first.
-- ---------------------------------------------------------------------------------------------
revoke all on table public.groups, public.group_members, public.group_activity from anon, authenticated;
grant select on table public.groups, public.group_members, public.group_activity to authenticated;
grant update (name, emoji, theme, description) on table public.groups to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Membership helpers for RLS. Security definer so they can read group_members without recursing
-- into its own policies. Set-returning, so a policy evaluates them once per query.
-- ---------------------------------------------------------------------------------------------
create or replace function private.my_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id
    from public.group_members m
   where m.user_id = (select auth.uid())
     and m.left_at is null;
$$;

create or replace function private.my_admin_group_ids()
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select m.group_id
    from public.group_members m
   where m.user_id = (select auth.uid())
     and m.left_at is null
     and m.role = 'admin';
$$;

revoke all on function private.my_group_ids() from public, anon;
revoke all on function private.my_admin_group_ids() from public, anon;
grant execute on function private.my_group_ids() to authenticated;
grant execute on function private.my_admin_group_ids() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Balances
-- ---------------------------------------------------------------------------------------------
-- A member's net balance in a group, in integer paise: positive = they get money back, negative =
-- they owe. Pocky has no ledger yet (expenses and settlements arrive in later phases), so nothing
-- can be owed and every balance is exactly zero. The ledger phase replaces this body with a sum
-- over ledger entries; every guard and listing below already goes through this one function.
create or replace function private.member_balance_paise(p_group_id uuid, p_user_id uuid)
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
    select 1
      from public.group_members m
     where m.group_id = p_group_id
       and private.member_balance_paise(m.group_id, m.user_id) <> 0
  );
$$;

revoke all on function private.member_balance_paise(uuid, uuid) from public, anon, authenticated;
revoke all on function private.group_has_outstanding_balances(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.group_activity enable row level security;

create policy "Members can read their groups"
  on public.groups
  for select
  to authenticated
  using (id in (select private.my_group_ids()));

create policy "Admins can edit their groups"
  on public.groups
  for update
  to authenticated
  using (id in (select private.my_admin_group_ids()))
  with check (id in (select private.my_admin_group_ids()));

create policy "Members can see who is in their groups"
  on public.group_members
  for select
  to authenticated
  using (group_id in (select private.my_group_ids()));

create policy "Members can read their groups' activity"
  on public.group_activity
  for select
  to authenticated
  using (group_id in (select private.my_group_ids()));

-- No INSERT or DELETE policies: those go through the functions below.

-- ---------------------------------------------------------------------------------------------
-- Triggers on groups
-- ---------------------------------------------------------------------------------------------
-- Archived groups are read-only until restored; archived_at follows status; updated_at is kept.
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
          or new.description is distinct from old.description) then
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

create trigger groups_before_update
  before update on public.groups
  for each row
  execute function private.groups_before_update();

-- Records each change in the group's activity history, whichever path made it.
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
  if new.status is distinct from old.status then
    insert into public.group_activity (group_id, actor_id, kind)
    values (new.id, v_actor, case new.status when 'archived' then 'group_archived' else 'group_restored' end);
  end if;
  return null;
end;
$$;

create trigger groups_record_activity
  after update on public.groups
  for each row
  execute function private.groups_record_activity();

-- Last line of defence for "never delete a group that still has money in it", whoever deletes
-- (security definer so the check also runs for roles without access to the private schema).
create or replace function private.groups_before_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if private.group_has_outstanding_balances(old.id) then
    raise exception 'This group still has outstanding balances. Settle up before deleting it.'
      using errcode = 'PKY01';
  end if;
  return old;
end;
$$;

create trigger groups_before_delete
  before delete on public.groups
  for each row
  execute function private.groups_before_delete();

revoke all on function private.groups_before_update() from public, anon, authenticated;
revoke all on function private.groups_record_activity() from public, anon, authenticated;
revoke all on function private.groups_before_delete() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: actions
--
-- Error codes (SQLSTATE) the app maps to messages:
--   42501  not signed in / not a member / not an admin (non-members can't tell a group exists)
--   23514  a value failed validation (check constraint)
--   PKY01  outstanding balances: can't delete the group / can't leave yet
--   PKY02  last member can't leave (delete or archive the group instead)
--   PKY03  the group is archived and read-only
-- ---------------------------------------------------------------------------------------------

-- Creates a group with the caller as its admin. Idempotent per p_request_id: calling again with the
-- same id returns the group created the first time.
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
    -- A repeat of a request that already succeeded.
    select g.id into v_group_id
      from public.groups g
     where g.created_by = v_user and g.creation_request_id = p_request_id;
    return v_group_id;
  end if;

  insert into public.group_members (group_id, user_id, role) values (v_group_id, v_user, 'admin');
  insert into public.group_activity (group_id, actor_id, kind) values (v_group_id, v_user, 'group_created');
  return v_group_id;
end;
$$;

-- Archives (read-only, moved out of the active list) or restores a group. Admins only.
create or replace function public.set_group_archived(p_group_id uuid, p_archived boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = (select auth.uid()) and m.left_at is null and m.role = 'admin'
  ) then
    raise exception 'Only group admins can archive or restore a group.' using errcode = '42501';
  end if;
  update public.groups
     set status = case when p_archived then 'archived' else 'active' end
   where id = p_group_id
     and status <> case when p_archived then 'archived' else 'active' end;
end;
$$;

-- Leaves a group. Refused while the caller has an outstanding balance, or if they are its last
-- member. If the last admin leaves, the longest-standing remaining member becomes admin.
create or replace function public.leave_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_role text;
  v_successor uuid;
begin
  -- Serialise membership changes per group so two members can't both leave as "not the last".
  perform 1 from public.groups g where g.id = p_group_id for update;

  select m.role into v_role
    from public.group_members m
   where m.group_id = p_group_id and m.user_id = v_user and m.left_at is null;
  if not found then
    raise exception 'You are not a member of this group.' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.left_at is null and m.user_id <> v_user
  ) then
    raise exception 'You are the only member of this group. Archive or delete it instead.'
      using errcode = 'PKY02';
  end if;

  if private.member_balance_paise(p_group_id, v_user) <> 0 then
    raise exception 'Settle up before leaving this group.' using errcode = 'PKY01';
  end if;

  update public.group_members set left_at = now()
   where group_id = p_group_id and user_id = v_user;
  insert into public.group_activity (group_id, actor_id, kind) values (p_group_id, v_user, 'member_left');

  if v_role = 'admin' and not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.left_at is null and m.role = 'admin'
  ) then
    select m.user_id into v_successor
      from public.group_members m
     where m.group_id = p_group_id and m.left_at is null
     order by m.joined_at, m.user_id
     limit 1;
    update public.group_members set role = 'admin'
     where group_id = p_group_id and user_id = v_successor;
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (p_group_id, null, 'admin_assigned', jsonb_build_object('user_id', v_successor));
  end if;
end;
$$;

-- Permanently deletes a group with its memberships and history. Admins only, and never while any
-- member has an outstanding balance (also enforced by the groups_before_delete trigger).
create or replace function public.delete_group(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = (select auth.uid()) and m.left_at is null and m.role = 'admin'
  ) then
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

-- ---------------------------------------------------------------------------------------------
-- API: reads that combine groups with members' public profile details (name and avatar only;
-- never phone numbers or emails, which profiles RLS keeps private to their owner).
-- ---------------------------------------------------------------------------------------------

-- The caller's groups (active memberships), newest activity first, with everything a group card
-- shows. last_activity is null only if a group has no history at all.
create or replace function public.list_my_groups()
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
  my_role text,
  joined_at timestamptz,
  member_count integer,
  my_balance_paise bigint,
  last_activity jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select g.id, g.name, g.emoji, g.theme, g.description, g.status, g.archived_at, g.created_by,
         g.created_at, g.updated_at,
         me.role,
         me.joined_at,
         (select count(*)::integer from public.group_members m where m.group_id = g.id and m.left_at is null),
         private.member_balance_paise(g.id, me.user_id),
         case when a.id is not null then jsonb_build_object(
           'id', a.id,
           'kind', a.kind,
           'actor_id', a.actor_id,
           'actor_name', actor.full_name,
           'subject_name', subject.full_name,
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
     and me.left_at is null
   order by coalesce(a.created_at, g.created_at) desc, g.id;
$$;

-- Active members of a group the caller belongs to (admins first). Empty for non-members.
create or replace function public.get_group_members(p_group_id uuid)
returns table (
  user_id uuid,
  full_name text,
  avatar_emoji text,
  avatar_url text,
  role text,
  joined_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.user_id, p.full_name, p.avatar_emoji, p.avatar_url, m.role, m.joined_at
    from public.group_members m
    join public.profiles p on p.id = m.user_id
   where m.group_id = p_group_id
     and m.left_at is null
     and p_group_id in (select private.my_group_ids())
   order by (m.role = 'admin') desc, m.joined_at, m.user_id;
$$;

-- A group's recent history, newest first (at most 50). Empty for non-members.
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
  select a.id, a.kind, a.actor_id, actor.full_name, subject.full_name, a.details, a.created_at
    from public.group_activity a
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = (a.details ->> 'user_id')::uuid
   where a.group_id = p_group_id
     and p_group_id in (select private.my_group_ids())
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 20), 1), 50);
$$;

revoke all on function public.create_group(text, text, text, uuid, text) from public, anon;
revoke all on function public.set_group_archived(uuid, boolean) from public, anon;
revoke all on function public.leave_group(uuid) from public, anon;
revoke all on function public.delete_group(uuid) from public, anon;
revoke all on function public.list_my_groups() from public, anon;
revoke all on function public.get_group_members(uuid) from public, anon;
revoke all on function public.get_group_activity(uuid, integer) from public, anon;

grant execute on function public.create_group(text, text, text, uuid, text) to authenticated;
grant execute on function public.set_group_archived(uuid, boolean) to authenticated;
grant execute on function public.leave_group(uuid) to authenticated;
grant execute on function public.delete_group(uuid) to authenticated;
grant execute on function public.list_my_groups() to authenticated;
grant execute on function public.get_group_members(uuid) to authenticated;
grant execute on function public.get_group_activity(uuid, integer) to authenticated;
