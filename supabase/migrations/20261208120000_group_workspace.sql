-- Pocky · Phase 3C · Group workspace: activity feed, messages, invite link and live updates
--
--   * Group messages: members post short text messages into the group's activity feed. They are
--     group_activity rows of kind 'message' with the text in `body`, written only through
--     post_group_message.
--   * Money events: the feed accepts expense_created, expense_approved, expense_disputed,
--     payment_recorded and settlement_completed rows. Nothing writes them yet: the expense,
--     approval and settlement phases will, from their own tables (details contract below).
--   * The feed is read a page at a time (get_group_activity with p_before).
--   * Group invite link: one shareable link per group that anyone can use to join until it
--     expires (7 days). People who may add members can create and share it; only admins can
--     reset or turn it off. People removed from the group can't use it to come back.
--   * Live updates (Supabase Realtime): one private broadcast channel per group, "group:<id>".
--     Database triggers send content-free signals (activity, members, group, deleted). Clients
--     then reload through the functions above, so every visibility rule still applies. Only active
--     members can subscribe, and nobody can send on the channel from a client.
--
-- Money event details (written by later phases; amount_paise is required and checked here):
--   { "amount_paise": 240000, "title": "Dinner at Thalassa", "expense_id": "<uuid>",
--     "user_id": "<the other person, for payments and settlements>", "reason": "<disputes>" }
--
-- Error codes added (see also the earlier group migrations):
--   PKY12  too many messages in a short time
--   PKY13  removed from the group, so its invite link can't be used to rejoin

-- ---------------------------------------------------------------------------------------------
-- group_activity: messages and money events
-- ---------------------------------------------------------------------------------------------
alter table public.group_activity
  add column body text,
  add column request_id uuid;

comment on column public.group_activity.body is 'The text of a message (kind = message); null for every other kind.';
comment on column public.group_activity.request_id is
  'Client-generated id of a message, so a retried send never posts it twice.';

alter table public.group_activity drop constraint group_activity_kind_valid;
alter table public.group_activity add constraint group_activity_kind_valid check (
  kind in (
    'group_created', 'group_renamed', 'emoji_changed', 'theme_changed', 'description_changed',
    'group_archived', 'group_restored', 'member_joined', 'member_left', 'admin_assigned',
    'member_added', 'member_invited', 'member_removed', 'invitation_cancelled', 'role_changed',
    'permissions_changed',
    'message',
    'expense_created', 'expense_approved', 'expense_disputed', 'payment_recorded', 'settlement_completed',
    'invite_link_created', 'invite_link_disabled'
  )
);
alter table public.group_activity add constraint group_activity_body_only_on_messages check (
  (kind = 'message') = (body is not null)
);
-- Trimmed, 1–1000 characters, line breaks allowed, other control characters not.
alter table public.group_activity add constraint group_activity_body_valid check (
  body is null
  or (
    body = btrim(body, E' \n')
    and char_length(body) between 1 and 1000
    and replace(body, E'\n', '') !~ '[[:cntrl:]]'
  )
);
-- Money events carry a positive whole number of paise.
alter table public.group_activity add constraint group_activity_money_amount check (
  case
    when kind in ('expense_created', 'expense_approved', 'expense_disputed', 'payment_recorded', 'settlement_completed') then
      case
        when jsonb_typeof(details -> 'amount_paise') = 'number' then
          (details ->> 'amount_paise')::numeric between 1 and 1e13
          and (details ->> 'amount_paise')::numeric = trunc((details ->> 'amount_paise')::numeric)
        else false
      end
    else true
  end
);

create unique index group_activity_message_request on public.group_activity (actor_id, request_id)
  where request_id is not null;
create index group_activity_messages_by_actor on public.group_activity (actor_id, created_at)
  where kind = 'message';

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

-- A uuid, or null for anything else (activity details are JSON, so never trust a cast).
create or replace function private.try_uuid(p_value text)
returns uuid
language sql
immutable
set search_path = ''
as $$
  select case
    when p_value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p_value::uuid
  end;
$$;

-- Tidies a message: Unix line breaks, tabs as spaces, no other control characters, no trailing
-- spaces on a line, at most one blank line in a row, trimmed. Empty → null.
create or replace function private.clean_message(p_raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    btrim(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            replace(replace(replace(coalesce(p_raw, ''), E'\r\n', E'\n'), E'\r', E'\n'), E'\t', ' '),
            '[\x01-\x09\x0b-\x1f\x7f]', '', 'g'),
          '[ ]+\n', E'\n', 'g'),
        '\n{3,}', E'\n\n', 'g'),
      E' \n'),
    '');
$$;

revoke all on function private.try_uuid(text) from public, anon, authenticated;
revoke all on function private.clean_message(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- API: the feed
-- ---------------------------------------------------------------------------------------------

-- Newest first, p_limit at a time (at most 100); pass the oldest id you have as p_before for the
-- page before it. Members only.
drop function public.get_group_activity(uuid, integer);
create function public.get_group_activity(p_group_id uuid, p_limit integer default 30, p_before bigint default null)
returns table (
  id bigint,
  kind text,
  actor_id uuid,
  actor_name text,
  actor_avatar_emoji text,
  actor_avatar_url text,
  subject_name text,
  details jsonb,
  body text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.kind, a.actor_id, actor.full_name, actor.avatar_emoji, actor.avatar_url,
         coalesce(subject.full_name, a.details ->> 'name'), a.details, a.body, a.created_at
    from public.group_activity a
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = private.try_uuid(a.details ->> 'user_id')
   where a.group_id = p_group_id
     and p_group_id in (select private.my_group_ids())
     and (p_before is null or a.id < p_before)
   order by a.id desc
   limit least(greatest(coalesce(p_limit, 30), 1), 100);
$$;

-- Posts a message to a group and returns its activity id. Active members of active groups only.
-- p_request_id makes it idempotent: sending the same request again returns the same message.
create or replace function public.post_group_message(p_group_id uuid, p_body text, p_request_id uuid default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_status text;
  v_body text;
  v_id bigint;
begin
  if p_request_id is not null then
    select a.id into v_id from public.group_activity a
     where a.actor_id = v_user and a.request_id = p_request_id and a.group_id = p_group_id;
    if found then
      return v_id;
    end if;
  end if;

  select g.status into v_status from public.groups g where g.id = p_group_id;
  if v_user is null or v_status is null or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active'
  ) then
    raise exception 'Only members can post in this group.' using errcode = '42501';
  end if;
  if v_status = 'archived' then
    raise exception 'This group is archived. Restore it before posting.' using errcode = 'PKY03';
  end if;

  v_body := private.clean_message(p_body);
  if v_body is null or char_length(v_body) > 1000 then
    raise exception 'Write a message of up to 1000 characters.' using errcode = '22023';
  end if;
  if (
    select count(*) from public.group_activity a
     where a.actor_id = v_user and a.kind = 'message' and a.created_at > now() - interval '1 minute'
  ) >= 20 then
    raise exception 'You''re sending messages quickly. Wait a moment and try again.' using errcode = 'PKY12';
  end if;

  insert into public.group_activity (group_id, actor_id, kind, body, request_id)
  values (p_group_id, v_user, 'message', v_body, p_request_id)
  on conflict (actor_id, request_id) where request_id is not null do nothing
  returning id into v_id;
  if v_id is null then -- the same request, sent twice at the same moment
    select a.id into v_id from public.group_activity a where a.actor_id = v_user and a.request_id = p_request_id;
  end if;
  return v_id;
end;
$$;

-- The group card's "last activity" now includes message text (shortened) and the actor's avatar.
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
           'actor_avatar_emoji', actor.avatar_emoji,
           'actor_avatar_url', actor.avatar_url,
           'subject_name', coalesce(subject.full_name, a.details ->> 'name'),
           'details', a.details,
           'body', left(a.body, 140),
           'created_at', a.created_at
         ) end
    from public.group_members me
    join public.groups g on g.id = me.group_id
    left join lateral (
      select ga.* from public.group_activity ga where ga.group_id = g.id order by ga.id desc limit 1
    ) a on true
    left join public.profiles actor on actor.id = a.actor_id
    left join public.profiles subject on subject.id = private.try_uuid(a.details ->> 'user_id')
   where me.user_id = (select auth.uid())
     and me.status = 'active'
   order by coalesce(a.created_at, g.created_at) desc, g.id;
$$;

-- ---------------------------------------------------------------------------------------------
-- Group invite link
-- ---------------------------------------------------------------------------------------------

-- One link per group. Kept in the private schema (not reachable through the API). Unlike a
-- person's invitation, the token is stored as is: people who may invite need to see and share it
-- again. Resetting replaces it; expired links stay until replaced so visitors are told so.
create table private.group_invite_links (
  group_id uuid primary key references public.groups (id) on delete cascade,
  token text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  constraint group_invite_links_token_format check (token ~ '^[A-Za-z0-9_-]{43}$')
);
create unique index group_invite_links_token on private.group_invite_links (token);
alter table private.group_invite_links enable row level security;
revoke all on table private.group_invite_links from public, anon, authenticated;

comment on table private.group_invite_links is
  'Each group''s shareable invite link: valid until expires_at, read and changed only through the group link functions.';

-- Whether the caller may see and share the group's link: an active member who may add people,
-- in an active group.
create or replace function private.can_share_group_link(p_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.group_members m
      join public.groups g on g.id = m.group_id
     where m.group_id = p_group_id and m.user_id = (select auth.uid()) and m.status = 'active'
       and g.status = 'active' and (m.role = 'admin' or g.members_can_add)
  );
$$;

revoke all on function private.can_share_group_link(uuid) from public, anon, authenticated;

-- The group's current link, for people who may share it. No row if there is none, it has
-- expired, or the caller may not see it.
create or replace function public.get_group_invite_link(p_group_id uuid)
returns table (token text, expires_at timestamptz, created_at timestamptz, created_by_name text)
language sql
stable
security definer
set search_path = ''
as $$
  select l.token, l.expires_at, l.created_at, p.full_name
    from private.group_invite_links l
    left join public.profiles p on p.id = l.created_by
   where l.group_id = p_group_id
     and l.expires_at > now()
     and private.can_share_group_link(p_group_id);
$$;

-- Returns the group's link, creating one if there is none (or it expired). p_reset replaces a
-- link that still works, so it stops working: admins only.
create or replace function public.create_group_invite_link(p_group_id uuid, p_reset boolean default false)
returns table (token text, expires_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  v_user uuid := (select auth.uid());
  v_link private.group_invite_links;
  v_live boolean;
begin
  perform 1 from public.groups g where g.id = p_group_id for update;
  if not private.can_share_group_link(p_group_id) then
    if exists (
      select 1 from public.group_members m join public.groups g on g.id = m.group_id
       where m.group_id = p_group_id and m.user_id = v_user and m.status = 'active' and g.status = 'archived'
    ) then
      raise exception 'This group is archived. Restore it before inviting people.' using errcode = 'PKY03';
    end if;
    raise exception 'You can''t invite people to this group.' using errcode = '42501';
  end if;

  select * into v_link from private.group_invite_links l where l.group_id = p_group_id;
  v_live := found and v_link.expires_at > now();
  if v_live and not coalesce(p_reset, false) then
    return query select v_link.token, v_link.expires_at;
    return;
  end if;
  if v_live and p_group_id not in (select private.my_admin_group_ids()) then
    raise exception 'Only admins can reset the invite link.' using errcode = '42501';
  end if;

  insert into private.group_invite_links as l (group_id, token, created_by, created_at, expires_at)
  values (p_group_id, private.new_invite_token(), v_user, now(), now() + interval '7 days')
  on conflict (group_id) do update
    set token = excluded.token, created_by = excluded.created_by,
        created_at = excluded.created_at, expires_at = excluded.expires_at
  returning l.* into v_link;

  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_group_id, v_user, 'invite_link_created', jsonb_build_object('reset', v_live));
  return query select v_link.token, v_link.expires_at;
end;
$$;

-- Turns the group's link off (admins). Doing nothing when there is no working link.
create or replace function public.disable_group_invite_link(p_group_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_group_id not in (select private.my_admin_group_ids()) then
    raise exception 'Only admins can turn off the invite link.' using errcode = '42501';
  end if;
  delete from private.group_invite_links l where l.group_id = p_group_id and l.expires_at > now();
  if found then
    insert into public.group_activity (group_id, actor_id, kind)
    values (p_group_id, (select auth.uid()), 'invite_link_disabled');
  end if;
  delete from private.group_invite_links l where l.group_id = p_group_id;
end;
$$;

-- When an admin limits adding people to admins, a link made by someone who isn't an admin stops
-- working too.
create or replace function private.groups_limit_invite_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.members_can_add and not new.members_can_add then
    delete from private.group_invite_links l
     where l.group_id = new.id
       and not exists (
         select 1 from public.group_members m
          where m.group_id = new.id and m.user_id = l.created_by and m.status = 'active' and m.role = 'admin'
       );
    if found then
      insert into public.group_activity (group_id, actor_id, kind, details)
      values (new.id, (select auth.uid()), 'invite_link_disabled', jsonb_build_object('automatic', true));
    end if;
  end if;
  return null;
end;
$$;

create trigger groups_limit_invite_link
  after update of members_can_add on public.groups
  for each row execute function private.groups_limit_invite_link();

revoke all on function private.groups_limit_invite_link() from public, anon, authenticated;

-- Joins a group with its invite link. Called by accept_group_invite once the token isn't a
-- person's invitation; the caller is signed in and onboarded.
create or replace function private.join_with_group_link(p_token text, p_user uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link private.group_invite_links;
  v_group public.groups;
  v_mine public.group_members;
  v_has_row boolean;
  v_id uuid;
begin
  select * into v_link from private.group_invite_links l where l.token = p_token;
  if not found then
    raise exception 'This invitation link isn''t valid.' using errcode = 'PKY09';
  end if;
  select * into v_group from public.groups g where g.id = v_link.group_id for update;
  -- Read again under the lock: the link may have been reset in the meantime.
  select * into v_link from private.group_invite_links l where l.group_id = v_group.id and l.token = p_token;
  if not found then
    raise exception 'This invitation link isn''t valid.' using errcode = 'PKY09';
  end if;

  select * into v_mine from public.group_members m where m.group_id = v_group.id and m.user_id = p_user for update;
  v_has_row := found;
  if v_has_row and v_mine.status = 'active' then
    return v_group.id;
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group isn''t taking new members right now.' using errcode = 'PKY09';
  end if;
  if v_link.expires_at <= now() then
    raise exception 'This invitation has expired.' using errcode = 'PKY10';
  end if;
  if v_has_row and v_mine.status = 'removed' then
    raise exception 'You were removed from this group. Ask an admin to add you back.' using errcode = 'PKY13';
  end if;
  if (select count(*) from public.group_members m where m.group_id = v_group.id and m.status in ('active', 'pending')) >= 100 then
    raise exception 'This group is full: it can have up to 100 members and invitations.' using errcode = 'PKY04';
  end if;

  if v_has_row then
    -- A former member comes back on their own row, with their history.
    update public.group_members
       set status = 'active', role = 'member', joined_at = now(), left_at = null, removed_by = null,
           added_by = v_link.created_by, added_at = now()
     where id = v_mine.id;
    v_id := v_mine.id;
  else
    insert into public.group_members (group_id, user_id, role, status, joined_at, added_by, added_at)
    values (v_group.id, p_user, 'member', 'active', now(), v_link.created_by, now())
    returning id into v_id;
  end if;
  insert into public.group_activity (group_id, actor_id, kind, details)
  values (v_group.id, p_user, 'member_joined', jsonb_build_object('member_id', v_id, 'via', 'link'));
  return v_group.id;
end;
$$;

revoke all on function private.join_with_group_link(text, uuid) from public, anon, authenticated;

-- get_group_invite and accept_group_invite now also understand group links.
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
     and m.invite_token_hash = private.invite_token_hash(p_token)
  union all
  select g.id, g.name, g.emoji, g.theme, null, creator.full_name,
         (select count(*)::integer from public.group_members x where x.group_id = g.id and x.status = 'active'),
         case
           when exists (
             select 1 from public.group_members x
              where x.group_id = g.id and x.user_id = (select auth.uid()) and x.status = 'active'
           ) then 'joined'
           when g.status = 'archived' then 'cancelled'
           when l.expires_at <= now() then 'expired'
           else 'pending'
         end,
         l.expires_at
    from private.group_invite_links l
    join public.groups g on g.id = l.group_id
    left join public.profiles creator on creator.id = l.created_by
   where p_token ~ '^[A-Za-z0-9_-]{43}$'
     and l.token = p_token;
$$;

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
    if p_token ~ '^[A-Za-z0-9_-]{43}$' then
      return private.join_with_group_link(p_token, v_user);
    end if;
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
-- Live updates (Supabase Realtime, broadcast from the database)
-- ---------------------------------------------------------------------------------------------

-- Who may subscribe to a group's channel: its active members. The topic is "group:<uuid>".
create or replace function private.can_receive_group_topic(p_topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when p_topic ~ '^group:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then exists (
      select 1 from public.group_members m
       where m.group_id = substr(p_topic, 7)::uuid
         and m.user_id = (select auth.uid())
         and m.status = 'active'
    )
    else false
  end;
$$;

revoke all on function private.can_receive_group_topic(text) from public, anon;
grant execute on function private.can_receive_group_topic(text) to authenticated;

-- Realtime checks this policy when a client joins a private channel. There is deliberately no
-- INSERT policy: clients can't broadcast (or track presence) on any private channel, so every
-- signal comes from the database.
create policy "Group members receive their group's updates"
  on realtime.messages
  for select
  to authenticated
  using (
    realtime.messages.extension = 'broadcast'
    and private.can_receive_group_topic((select realtime.topic()))
  );

-- The signals. Payloads carry no group data: clients reload what they show through the API.
--   activity  something was added to the feed (payload: latest_id)
--   members   someone joined, left, was added, invited, removed or changed role
--   group     the group's details or settings changed
--   deleted   the group was deleted
create or replace function private.group_activity_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in select n.group_id, max(n.id) as latest_id from new_rows n group by n.group_id loop
    perform realtime.send(jsonb_build_object('latest_id', r.latest_id), 'activity', 'group:' || r.group_id::text, true);
  end loop;
  return null;
end;
$$;

create or replace function private.group_members_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  for r in select distinct n.group_id from new_rows n loop
    perform realtime.send('{}'::jsonb, 'members', 'group:' || r.group_id::text, true);
  end loop;
  return null;
end;
$$;

create or replace function private.groups_broadcast()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r record;
begin
  if tg_op = 'DELETE' then
    for r in select o.id from old_rows o loop
      perform realtime.send('{}'::jsonb, 'deleted', 'group:' || r.id::text, true);
    end loop;
  else
    for r in select n.id from new_rows n loop
      perform realtime.send('{}'::jsonb, 'group', 'group:' || r.id::text, true);
    end loop;
  end if;
  return null;
end;
$$;

create trigger group_activity_broadcast
  after insert on public.group_activity
  referencing new table as new_rows
  for each statement execute function private.group_activity_broadcast();

create trigger group_members_broadcast_insert
  after insert on public.group_members
  referencing new table as new_rows
  for each statement execute function private.group_members_broadcast();

create trigger group_members_broadcast_update
  after update on public.group_members
  referencing new table as new_rows
  for each statement execute function private.group_members_broadcast();

create trigger groups_broadcast_update
  after update on public.groups
  referencing new table as new_rows
  for each statement execute function private.groups_broadcast();

create trigger groups_broadcast_delete
  after delete on public.groups
  referencing old table as old_rows
  for each statement execute function private.groups_broadcast();

revoke all on function private.group_activity_broadcast() from public, anon, authenticated;
revoke all on function private.group_members_broadcast() from public, anon, authenticated;
revoke all on function private.groups_broadcast() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Privileges for the API functions
-- ---------------------------------------------------------------------------------------------
revoke all on function public.get_group_activity(uuid, integer, bigint) from public, anon;
revoke all on function public.post_group_message(uuid, text, uuid) from public, anon;
revoke all on function public.get_group_invite_link(uuid) from public, anon;
revoke all on function public.create_group_invite_link(uuid, boolean) from public, anon;
revoke all on function public.disable_group_invite_link(uuid) from public, anon;

grant execute on function public.get_group_activity(uuid, integer, bigint) to authenticated;
grant execute on function public.post_group_message(uuid, text, uuid) to authenticated;
grant execute on function public.get_group_invite_link(uuid) to authenticated;
grant execute on function public.create_group_invite_link(uuid, boolean) to authenticated;
grant execute on function public.disable_group_invite_link(uuid) to authenticated;
