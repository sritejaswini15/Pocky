-- Pocky · Phase 1 · User profiles
--
-- One profile per Supabase Auth user, created by the database itself (never by the client), and
-- only once the user has proven ownership of an identity: a confirmed Google email or a verified
-- phone OTP. Requesting an OTP creates an *unconfirmed* auth user in GoTrue; that alone never
-- creates a Pocky profile.
--
-- Identity fields (email, phone_number, auth_provider) mirror Supabase Auth's verified state and
-- cannot be written by clients. Users may only edit full_name, avatar_emoji and
-- onboarding_completed on their own row.

-- ---------------------------------------------------------------------------------------------
-- Private schema for helpers and trigger functions. It is not exposed through the Data API.
-- ---------------------------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  full_name text,
  email text,
  phone_number text,
  avatar_url text,
  avatar_emoji text,
  -- The provider the account was first created with. 'email' only occurs for users an
  -- administrator creates by hand; Pocky itself offers Google and phone.
  auth_provider text not null,
  onboarding_completed boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint profiles_full_name_valid check (
    full_name is null
    or (
      full_name = btrim(full_name)
      and char_length(full_name) between 1 and 60
      and full_name !~ '[[:cntrl:]]'
    )
  ),
  constraint profiles_email_valid check (
    email is null or (char_length(email) <= 320 and email ~ '^[^@[:space:]]+@[^@[:space:]]+$')
  ),
  -- E.164: '+' followed by 7–15 digits, first digit non-zero.
  constraint profiles_phone_e164 check (phone_number is null or phone_number ~ '^\+[1-9][0-9]{6,14}$'),
  constraint profiles_avatar_url_https check (
    avatar_url is null or (avatar_url ~ '^https://' and char_length(avatar_url) <= 2048)
  ),
  -- One emoji (a grapheme can span several code points, e.g. 🧑🏽‍💻), never free text.
  constraint profiles_avatar_emoji_valid check (
    avatar_emoji is null
    or (char_length(avatar_emoji) between 1 and 16 and avatar_emoji !~ '[[:alnum:][:space:][:cntrl:]]')
  ),
  constraint profiles_auth_provider_valid check (auth_provider in ('google', 'phone', 'email')),
  constraint profiles_onboarding_requires_name check (not onboarding_completed or full_name is not null)
);

comment on table public.profiles is
  'Pocky user profile, 1:1 with auth.users. Created by private.sync_profile_from_auth_user() once an identity is verified.';
comment on column public.profiles.email is 'Verified email from Supabase Auth (read-only for clients).';
comment on column public.profiles.phone_number is 'Verified phone in E.164 from Supabase Auth (read-only for clients).';
comment on column public.profiles.auth_provider is 'Provider the account was first created with (read-only).';

-- ---------------------------------------------------------------------------------------------
-- Privileges: clients may read their row and update three columns. No client inserts/deletes.
-- (Supabase grants ALL on new public tables by default, so revoke first.)
-- ---------------------------------------------------------------------------------------------
revoke all on table public.profiles from anon, authenticated;
grant select on table public.profiles to authenticated;
grant update (full_name, avatar_emoji, onboarding_completed) on table public.profiles to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------------------------------
alter table public.profiles enable row level security;

create policy "Users can read their own profile"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

create policy "Users can update their own profile"
  on public.profiles
  for update
  to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- No INSERT or DELETE policies: profiles are created by the trigger below and removed only
-- when the auth user is deleted (ON DELETE CASCADE).

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create or replace function private.clean_display_name(raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  -- Strip control characters, collapse whitespace, trim and cap at 60 characters.
  select nullif(
    btrim(left(btrim(regexp_replace(regexp_replace(coalesce(raw, ''), '[[:cntrl:]]', '', 'g'), '\s+', ' ', 'g')), 60)),
    ''
  );
$$;

create or replace function private.clean_avatar_url(raw text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when raw ~ '^https://' and char_length(raw) <= 2048 then raw
    else null
  end;
$$;

-- ---------------------------------------------------------------------------------------------
-- updated_at maintenance and onboarding guard
-- ---------------------------------------------------------------------------------------------
create or replace function private.profiles_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.onboarding_completed and not new.onboarding_completed then
    raise exception 'onboarding_completed cannot be reverted'
      using errcode = 'check_violation';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

create trigger profiles_before_update
  before update on public.profiles
  for each row
  execute function private.profiles_before_update();

-- ---------------------------------------------------------------------------------------------
-- Profile creation and identity sync from auth.users
-- ---------------------------------------------------------------------------------------------
create or replace function private.sync_profile_from_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := case
    when new.email_confirmed_at is not null then nullif(lower(btrim(new.email)), '')
  end;
  v_phone text := case
    when new.phone_confirmed_at is not null and nullif(btrim(new.phone), '') is not null
      then '+' || ltrim(btrim(new.phone), '+')
  end;
  v_provider text := coalesce(new.raw_app_meta_data ->> 'provider', 'email');
  v_meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text;
  v_avatar text;
begin
  if exists (select 1 from public.profiles where id = new.id) then
    -- Existing profile: keep everything the user chose; only mirror verified identities.
    update public.profiles
       set email = v_email,
           phone_number = v_phone
     where id = new.id
       and (email is distinct from v_email or phone_number is distinct from v_phone);
    return new;
  end if;

  -- No verified identity yet (e.g. an OTP was requested but not verified): no profile.
  if v_email is null and v_phone is null then
    return new;
  end if;

  -- Name/avatar are only taken from Google's claims. Phone sign-ups can attach arbitrary
  -- user metadata, so it is ignored for them; they choose a name during onboarding.
  if v_provider = 'google' then
    v_name := private.clean_display_name(coalesce(v_meta ->> 'full_name', v_meta ->> 'name'));
    v_avatar := private.clean_avatar_url(coalesce(v_meta ->> 'avatar_url', v_meta ->> 'picture'));
  end if;

  insert into public.profiles (id, full_name, email, phone_number, avatar_url, auth_provider)
  values (new.id, v_name, v_email, v_phone, v_avatar, v_provider)
  on conflict (id) do nothing;

  return new;
end;
$$;

create trigger on_auth_user_identity_change
  after insert or update of email, phone, email_confirmed_at, phone_confirmed_at
  on auth.users
  for each row
  execute function private.sync_profile_from_auth_user();

-- When a signed-in user links Google to an existing account, fill in a missing name/avatar from
-- Google's claims. Never overwrites what the user already has.
create or replace function private.fill_profile_from_linked_google()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.provider = 'google' then
    update public.profiles p
       set full_name = coalesce(
             p.full_name,
             private.clean_display_name(coalesce(new.identity_data ->> 'full_name', new.identity_data ->> 'name'))
           ),
           avatar_url = coalesce(
             p.avatar_url,
             private.clean_avatar_url(coalesce(new.identity_data ->> 'avatar_url', new.identity_data ->> 'picture'))
           )
     where p.id = new.user_id
       and (p.full_name is null or p.avatar_url is null);
  end if;
  return new;
end;
$$;

create trigger on_auth_identity_linked
  after insert on auth.identities
  for each row
  execute function private.fill_profile_from_linked_google();

-- Trigger functions are not callable through the API (private schema is not exposed), but lock
-- them down anyway.
revoke all on function private.sync_profile_from_auth_user() from public, anon, authenticated;
revoke all on function private.fill_profile_from_linked_google() from public, anon, authenticated;
revoke all on function private.profiles_before_update() from public, anon, authenticated;
revoke all on function private.clean_display_name(text) from public, anon, authenticated;
revoke all on function private.clean_avatar_url(text) from public, anon, authenticated;
