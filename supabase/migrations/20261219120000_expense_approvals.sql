-- Pocky · Phase 8 · Expense approvals and disputes
--
-- A shared expense counts only once everyone in it has agreed to it. Until then it waits, apart
-- from everyone's balances; anyone in it can dispute it or ask for a correction, and whoever added
-- it corrects it with a new version, which everyone answers again.
--
--   Draft     the expense as it is being entered in the app: nothing is saved or shared.
--   Pending   saved as version 1 and waiting for answers. Whoever added it has accepted it by
--             adding it; everyone else in it, and whoever paid, is asked.
--   Disputed  someone in it disputed it, or asked for a correction (with a note, and optionally
--             what they think their share should be).
--   Approved  everyone in it accepted this version: it is posted to the group's books.
--
-- A correction is a new version: version 2, 3… Nothing about an earlier version is ever changed.
-- The version it replaces, if still waiting, is 'superseded'; answers belong to the version they
-- were given for, so a new version starts a fresh round of answers. An approved expense can be
-- corrected too: its approved version stays in force (in the books, in balances) until the
-- correction is approved, and only then is its entry reversed and the corrected version posted.
-- Whoever added it can withdraw a correction that is still waiting.
--
-- What this migration adds:
--
--   expenses.status: 'pending', 'disputed' or 'approved' (approved: a version is in force and
--   posted). expenses.latest_version and expenses.approved_version (the version in force; null
--   until one is approved). The expense's own rows (participants, items, bill) are always exactly
--   the version it shows: the one in force, or, before any is approved, the latest. Checked at
--   commit whoever writes (PKY33): an expense changes only through a new version.
--
--   expense_versions (Phase 4A: a snapshot of every version) now also says where each version is
--   in its review (status), where it came from (origin: 'created', 'corrected', 'legacy' for
--   expenses saved before approvals existed, 'membership_merged' for the version recorded when an
--   invited person turns out to be someone already in the group), what changed (change_note),
--   and when and by whom it stopped waiting (decided_at, decided_by). Versions are kept for good.
--
--   public.expense_approvals: every answer, for the exact version it was given for. Append-only:
--   someone who changes their mind (while the version still waits) adds a new answer, and the
--   latest counts. Each answer records who gave it and how: 'member' (themselves, in the app),
--   'proposer' (whoever added or corrected the version, by doing so), 'on_behalf' (whoever added
--   the expense, confirming for someone invited by phone who has no account yet; their name is on
--   it) or 'link' (the invited person, through a share link).
--
--   public.expense_share_links: secure, expiring links to one expense, for one invited person
--   without an account, so they can review it and answer without signing in. Only a hash of the
--   token is stored; the token is shown once, to whoever added the expense, when the link is made.
--   A link lasts 7 days, works for that one expense (each new version of it), and stops working
--   when a new link is made for them or once they join Pocky.
--
-- Only approved versions are in the books: an expense is posted when its version is approved, and
-- an approved correction reverses the entry in force and posts the corrected version (Phase 5A's
-- sync_expense_journal). Pending and disputed amounts are never in a balance; the group's ledger
-- lists them apart, with each person's part, and each correction's proposed figures.
--
-- Refunds (Phase 5B) belong to the version in force: a correction must still cover what was
-- refunded (PKY17), and no refund can be recorded while a correction waits (PKY18).
--
-- Functions:
--   save_group_expense, save_receipt_split (server only, unchanged arguments): version 1 is
--     pending, unless nobody but whoever added it is in it (then it is approved at once).
--   revise_group_expense, revise_receipt_split (server only; the create-group-expense and
--     split-receipt Edge Functions call them with the splitter's parts): a new version.
--   respond_to_expense, confirm_expense_for_member, withdraw_expense_correction,
--   create_expense_share_link, get_expense_details, list_my_expense_reviews (signed in).
--   get_shared_expense, respond_to_shared_expense (anyone with a share link's token).
--
-- Error codes added:
--   PKY30  this version isn't waiting for answers (approved, replaced or withdrawn, or a newer one)
--   PKY31  the expense changed since it was opened (a newer version): look at it again
--   PKY32  the share link doesn't work any more (expired, replaced, or its person has joined)
--   PKY33  an expense changes only through a new version, and its versions and answers must agree

-- ---------------------------------------------------------------------------------------------
-- Comparing versions: an expense's content, without ids and timestamps
-- ---------------------------------------------------------------------------------------------

-- A snapshot's content: what the expense is, without what identifies a particular write of it.
create or replace function private.snapshot_content(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select (p_snapshot - array['id', 'group_id', 'created_by', 'created_at', 'updated_at'])
         || jsonb_build_object('items', coalesce((
              select jsonb_agg(i.value - 'id' order by i.ordinality)
                from jsonb_array_elements(coalesce(p_snapshot -> 'items', '[]'::jsonb)) with ordinality as i
            ), '[]'::jsonb));
$$;

-- Who must agree to a version: everyone in it, in its order, then whoever paid (if not in it).
create or replace function private.version_approvers(p_snapshot jsonb)
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select array(
    select x.member_id
      from (
        select (p.value ->> 'member_id')::uuid as member_id, p.ordinality as ord
          from jsonb_array_elements(coalesce(p_snapshot -> 'participants', '[]'::jsonb)) with ordinality as p
        union all
        select (p_snapshot ->> 'paid_by')::uuid, 1000000
      ) x
     where x.member_id is not null
     group by x.member_id
     order by min(x.ord)
  );
$$;

revoke all on function private.snapshot_content(jsonb) from public, anon, authenticated;
revoke all on function private.version_approvers(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- expenses: their review status, and which versions they show
-- ---------------------------------------------------------------------------------------------
alter table public.expenses drop constraint expenses_status_valid;
alter table public.expenses
  alter column status set default 'pending',
  add constraint expenses_status_valid check (status in ('pending', 'disputed', 'approved')),
  add column latest_version integer not null default 1,
  add column approved_version integer;

comment on column public.expenses.status is
  'pending: waiting for answers · disputed: someone in it disputed it · approved: a version is in force, posted to the group ledger. Pending and disputed expenses are in no balance.';
comment on column public.expenses.latest_version is 'The number of its latest version.';
comment on column public.expenses.approved_version is
  'The version in force (posted to the books); null until a version is approved. A correction waiting for answers is a later version.';

drop index public.expenses_pending;
create index expenses_not_approved on public.expenses (group_id) where status <> 'approved';

grant select (latest_version, approved_version) on table public.expenses to authenticated;

-- ---------------------------------------------------------------------------------------------
-- expense_versions: where each version is in its review
-- ---------------------------------------------------------------------------------------------
alter table public.expense_versions
  add column status text not null default 'approved',
  add column origin text not null default 'legacy',
  add column change_note text,
  -- Idempotency key of the correction that made it: a retried correction returns the same version.
  add column creation_request_id uuid,
  add column decided_at timestamptz,
  add column decided_by uuid references public.profiles (id) on delete set null;

-- Every expense so far was approved (or left pending) when it was saved, without anyone being
-- asked: its versions are 'legacy'. An expense with no version, or whose rows were changed after
-- its last one (directly, or when an invited person joined as someone already in the group), gets
-- one more legacy version: itself as it stands, which is what its books show.
insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by)
select e.id, e.group_id, coalesce(x.latest, 0) + 1, private.expense_snapshot(e.id), null
  from public.expenses e
  cross join lateral (select max(v.version_number) as latest from public.expense_versions v where v.expense_id = e.id) x
 where x.latest is null
    or private.snapshot_content(private.expense_snapshot(e.id)) is distinct from private.snapshot_content(
         (select v.expense_snapshot from public.expense_versions v where v.expense_id = e.id and v.version_number = x.latest));

update public.expense_versions v
   set status = case when e.status = 'approved' then 'approved'
                     when v.version_number = x.latest then 'pending'
                     else 'superseded' end,
       decided_at = case when e.status = 'approved' or v.version_number < x.latest then v.created_at end
  from public.expenses e
  cross join lateral (select max(w.version_number) as latest from public.expense_versions w where w.expense_id = e.id) x
 where e.id = v.expense_id;

-- (Without touching updated_at: nothing about the expenses themselves changes.)
alter table public.expenses disable trigger expenses_before_update;
update public.expenses e
   set latest_version = x.latest,
       approved_version = case when e.status = 'approved' then x.latest end
  from (select v.expense_id, max(v.version_number) as latest from public.expense_versions v group by v.expense_id) x
 where x.expense_id = e.id;
alter table public.expenses enable trigger expenses_before_update;

alter table public.expense_versions
  alter column status drop default,
  alter column origin drop default,
  add constraint expense_versions_status_valid
    check (status in ('pending', 'disputed', 'approved', 'superseded', 'withdrawn')),
  add constraint expense_versions_origin_valid check (
    (origin = 'created' and version_number = 1)
    or (origin = 'corrected' and version_number > 1)
    or origin in ('legacy', 'membership_merged')
  ),
  add constraint expense_versions_change_note_valid check (
    change_note is null
    or (
      change_note = btrim(change_note, E' \n')
      and char_length(change_note) between 1 and 500
      and replace(change_note, E'\n', '') !~ '[[:cntrl:]]'
    )
  ),
  -- Decided once it stops waiting for answers.
  add constraint expense_versions_decided check ((status in ('pending', 'disputed')) = (decided_at is null)),
  add constraint expense_versions_request_unique unique (expense_id, creation_request_id);

alter table public.expenses
  add constraint expenses_versions_valid check (latest_version >= 1 and (approved_version is null or approved_version between 1 and latest_version)),
  add constraint expenses_approved_in_force check ((status = 'approved') = (approved_version is not null));

comment on column public.expense_versions.status is
  'pending · disputed: waiting for answers (only the latest version) · approved: everyone agreed (the latest approved one is in force) · superseded: replaced by a correction before it was approved · withdrawn: a correction withdrawn before it was approved.';
comment on column public.expense_versions.origin is
  'created: version 1 · corrected: a correction by whoever added the expense · legacy: saved before approvals existed · membership_merged: recorded when an invited person joined as someone already in the group.';
comment on column public.expense_versions.change_note is 'What changed, in the words of whoever corrected it.';
comment on column public.expense_versions.decided_by is
  'Whose answer approved it, or who replaced or withdrew it (null: the database, or a share link).';

-- Clients read the history, but not the idempotency key.
revoke select on table public.expense_versions from authenticated;
grant select (id, expense_id, group_id, version_number, expense_snapshot, created_by, created_at,
              status, origin, change_note, decided_at, decided_by)
  on table public.expense_versions to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Share links (before the answers, which can name the link they came through)
-- ---------------------------------------------------------------------------------------------
create table public.expense_share_links (
  id uuid primary key default gen_random_uuid(),
  expense_id uuid not null,
  group_id uuid not null,
  -- The invited person (no account yet) it is for.
  member_id uuid not null,
  -- sha256 of the token, hex. The token itself is never stored.
  token_hash text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- When a newer link for the same person replaced it.
  revoked_at timestamptz,
  constraint expense_share_links_token_unique unique (token_hash),
  constraint expense_share_links_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_share_links_member foreign key (member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint expense_share_links_expiry check (expires_at > created_at)
);

comment on table public.expense_share_links is
  'Expiring links to one expense, for an invited person without an account to review it and answer. Only the token''s hash is kept. Not readable by clients.';

-- One link in use per person and expense.
create unique index expense_share_links_one_in_use on public.expense_share_links (expense_id, member_id) where revoked_at is null;

revoke all on table public.expense_share_links from anon, authenticated;
alter table public.expense_share_links enable row level security;
-- No policies: only the functions below read or write it.

-- ---------------------------------------------------------------------------------------------
-- Answers
-- ---------------------------------------------------------------------------------------------
create table public.expense_approvals (
  id bigint generated always as identity primary key,
  expense_id uuid not null,
  group_id uuid not null,
  -- The exact version answered.
  version_number integer not null,
  -- Whose answer it is: a membership in the version (or whoever paid).
  member_id uuid not null,
  -- accepted · disputed · correction_requested (with what they think their share should be, optionally)
  decision text not null,
  -- Why: required for a dispute or a correction; none for an acceptance.
  note text,
  suggested_share_paise bigint,
  -- member: themselves in the app · proposer: whoever added or corrected the version, by doing so ·
  -- on_behalf: whoever added the expense, for an invited person without an account · link: the
  -- invited person through a share link
  via text not null,
  -- The account that gave it (themselves, or whoever confirmed on their behalf); null through a link.
  responded_by uuid references public.profiles (id) on delete set null,
  share_link_id uuid references public.expense_share_links (id) on delete cascade,
  created_at timestamptz not null default now(),

  constraint expense_approvals_version foreign key (expense_id, version_number)
    references public.expense_versions (expense_id, version_number) on delete cascade,
  constraint expense_approvals_expense foreign key (expense_id, group_id)
    references public.expenses (id, group_id) on delete cascade,
  constraint expense_approvals_member_in_group foreign key (member_id, group_id)
    references public.group_members (id, group_id) deferrable initially deferred,
  constraint expense_approvals_decision_valid check (decision in ('accepted', 'disputed', 'correction_requested')),
  constraint expense_approvals_via_valid check (via in ('member', 'proposer', 'on_behalf', 'link')),
  constraint expense_approvals_note_valid check (
    case
      when decision = 'accepted' then note is null
      else note is not null
           and note = btrim(note, E' \n')
           and char_length(note) between 1 and 500
           and replace(note, E'\n', '') !~ '[[:cntrl:]]'
    end
  ),
  constraint expense_approvals_suggestion_valid check (
    suggested_share_paise is null
    or (decision = 'correction_requested' and suggested_share_paise between 0 and 10000000000)
  ),
  constraint expense_approvals_link check ((via = 'link') = (share_link_id is not null)),
  -- Confirming for someone, and proposing a version, can only be agreeing to it.
  constraint expense_approvals_only_accepts check (via not in ('proposer', 'on_behalf') or decision = 'accepted')
);

comment on table public.expense_approvals is
  'Every answer to every version of an expense: append-only; a person''s latest answer on a version counts.';

create index expense_approvals_by_version on public.expense_approvals (expense_id, version_number, member_id, id);
create index expense_approvals_by_member on public.expense_approvals (member_id);

revoke all on table public.expense_approvals from anon, authenticated;
grant select (id, expense_id, group_id, version_number, member_id, decision, note, suggested_share_paise,
              via, responded_by, created_at)
  on table public.expense_approvals to authenticated;

alter table public.expense_approvals enable row level security;
create policy "Members can read the answers to their groups' expenses"
  on public.expense_approvals for select to authenticated
  using (group_id in (select private.my_group_ids()));
-- No INSERT, UPDATE or DELETE policies.

-- Each person's latest answer on a version.
create or replace function private.version_responses(p_expense_id uuid, p_version integer)
returns table (
  id bigint,
  member_id uuid,
  decision text,
  note text,
  suggested_share_paise bigint,
  via text,
  responded_by uuid,
  share_link_id uuid,
  created_at timestamptz
)
language sql
stable
set search_path = ''
as $$
  select distinct on (a.member_id)
         a.id, a.member_id, a.decision, a.note, a.suggested_share_paise, a.via, a.responded_by, a.share_link_id, a.created_at
    from public.expense_approvals a
   where a.expense_id = p_expense_id and a.version_number = p_version
   order by a.member_id, a.id desc;
$$;

revoke all on function private.version_responses(uuid, integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Feed cards: a correction
-- ---------------------------------------------------------------------------------------------
alter table public.group_activity drop constraint group_activity_kind_valid;
alter table public.group_activity add constraint group_activity_kind_valid check (
  kind in (
    'group_created', 'group_renamed', 'emoji_changed', 'theme_changed', 'description_changed',
    'group_archived', 'group_restored', 'member_joined', 'member_left', 'admin_assigned',
    'member_added', 'member_invited', 'member_removed', 'invitation_cancelled', 'role_changed',
    'permissions_changed',
    'message',
    'expense_created', 'expense_approved', 'expense_disputed', 'expense_revised',
    'payment_recorded', 'settlement_completed', 'expense_refunded',
    'settlement_round_finalized', 'settlement_round_carried_forward', 'settlement_round_settled',
    'invite_link_created', 'invite_link_disabled'
  )
);

-- ---------------------------------------------------------------------------------------------
-- Writing a version into an expense
-- ---------------------------------------------------------------------------------------------

-- Replaces an expense's rows (participants, items and who had them, bill and its parts) with a
-- version's, in the snapshot's shape (private.expense_snapshot). Ids aren't kept: rows are new.
create or replace function private.write_expense_details(p_expense_id uuid, p_doc jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_group uuid;
begin
  select e.group_id into v_group from public.expenses e where e.id = p_expense_id;

  delete from public.expense_bill_charges where expense_id = p_expense_id;
  delete from public.expense_bill_items where expense_id = p_expense_id;
  delete from public.expense_items where expense_id = p_expense_id;
  delete from public.expense_participants where expense_id = p_expense_id;

  insert into public.expense_participants (expense_id, group_id, member_id, position, share_paise,
                                           percentage_basis_points, share_count)
  select p_expense_id, v_group, r.member_id, r.position, r.share_paise, r.percentage_basis_points, r.share_count
    from jsonb_to_recordset(coalesce(p_doc -> 'participants', '[]'::jsonb))
         as r(member_id uuid, position smallint, share_paise bigint, percentage_basis_points integer, share_count integer);

  insert into public.expense_items (expense_id, group_id, position, name, unit_price_paise, quantity, split_method)
  select p_expense_id, v_group, r.position, r.name, r.unit_price_paise, r.quantity, r.split_method
    from jsonb_to_recordset(coalesce(p_doc -> 'items', '[]'::jsonb))
         as r(position smallint, name text, unit_price_paise bigint, quantity integer, split_method text);
  insert into public.expense_item_consumers (item_id, expense_id, group_id, member_id, units, share_paise)
  select i.id, p_expense_id, v_group, c.member_id, c.units, c.share_paise
    from jsonb_array_elements(coalesce(p_doc -> 'items', '[]'::jsonb)) as t(item)
    join public.expense_items i on i.expense_id = p_expense_id and i.position = (t.item ->> 'position')::smallint
    cross join lateral jsonb_to_recordset(coalesce(t.item -> 'consumers', '[]'::jsonb))
         as c(member_id uuid, units integer, share_paise bigint);

  insert into public.expense_bill_items (expense_id, group_id, position, name, quantity, amount_paise, split_method)
  select p_expense_id, v_group, r.position, r.name, r.quantity, r.amount_paise, r.split_method
    from jsonb_to_recordset(coalesce(p_doc #> '{bill,items}', '[]'::jsonb))
         as r(position smallint, name text, quantity numeric, amount_paise bigint, split_method text);
  insert into public.expense_bill_item_shares (item_id, expense_id, group_id, member_id, weight, share_paise)
  select i.id, p_expense_id, v_group, s.member_id, s.weight, s.share_paise
    from jsonb_array_elements(coalesce(p_doc #> '{bill,items}', '[]'::jsonb)) as t(item)
    join public.expense_bill_items i on i.expense_id = p_expense_id and i.position = (t.item ->> 'position')::smallint
    cross join lateral jsonb_to_recordset(coalesce(t.item -> 'shares', '[]'::jsonb))
         as s(member_id uuid, weight integer, share_paise bigint);

  insert into public.expense_bill_charges (expense_id, group_id, position, kind, label, amount_paise, distribution)
  select p_expense_id, v_group, r.position, r.kind, r.label, r.amount_paise, r.distribution
    from jsonb_to_recordset(coalesce(p_doc #> '{bill,charges}', '[]'::jsonb))
         as r(position smallint, kind text, label text, amount_paise bigint, distribution text);
  insert into public.expense_bill_charge_shares (charge_id, expense_id, group_id, member_id, share_paise)
  select c.id, p_expense_id, v_group, s.member_id, s.share_paise
    from jsonb_array_elements(coalesce(p_doc #> '{bill,charges}', '[]'::jsonb)) as t(charge)
    join public.expense_bill_charges c on c.expense_id = p_expense_id and c.position = (t.charge ->> 'position')::smallint
    cross join lateral jsonb_to_recordset(coalesce(t.charge -> 'shares', '[]'::jsonb))
         as s(member_id uuid, share_paise bigint);
end;
$$;

-- Writes a version (its details and its rows) into the expense, and checks that it adds up, that
-- everyone in it is in the group, and that it still covers what was refunded.
create or replace function private.write_expense_version(p_expense_id uuid, p_doc jsonb)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_group uuid;
begin
  select e.group_id into v_group from public.expenses e where e.id = p_expense_id;
  if (
    select count(*) from public.group_members m
     where m.group_id = v_group and m.id = any (private.version_approvers(p_doc)) and m.status in ('active', 'pending')
  ) <> cardinality(private.version_approvers(p_doc)) then
    raise exception 'Everyone in the expense, and whoever paid, must be in the group.' using errcode = 'PKY14';
  end if;

  update public.expenses e
     set title = p_doc ->> 'title',
         description = p_doc ->> 'description',
         total_amount_paise = (p_doc ->> 'total_amount_paise')::bigint,
         category = p_doc ->> 'category',
         expense_date = (p_doc ->> 'expense_date')::date,
         split_type = p_doc ->> 'split_type',
         paid_by = (p_doc ->> 'paid_by')::uuid
   where e.id = p_expense_id;
  perform private.write_expense_details(p_expense_id, p_doc);

  perform private.assert_expense_consistent(p_expense_id);
  perform private.assert_refunds_consistent(p_expense_id);
end;
$$;

-- A new version's content, checked exactly as saving checks it, and its snapshot. Before any
-- version is approved the expense shows its latest version, so the new one is written into it.
-- Once a version is in force it stays as it is until the new one is approved: the new one is
-- written, checked and snapshotted inside a block that is then rolled back.
create or replace function private.stage_expense_version(p_expense_id uuid, p_doc jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_in_force integer;
  v_snapshot jsonb;
begin
  select e.approved_version into v_in_force from public.expenses e where e.id = p_expense_id;
  if v_in_force is null then
    perform private.write_expense_version(p_expense_id, p_doc);
    return private.expense_snapshot(p_expense_id);
  end if;

  begin
    perform private.write_expense_version(p_expense_id, p_doc);
    v_snapshot := private.expense_snapshot(p_expense_id);
    raise exception 'checked' using errcode = 'PKY99';
  exception when sqlstate 'PKY99' then
    null; -- undone: the version in force is untouched
  end;
  return v_snapshot;
end;
$$;

revoke all on function private.write_expense_details(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.write_expense_version(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.stage_expense_version(uuid, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Reviewing: where an expense's latest version stands, from the answers given
-- ---------------------------------------------------------------------------------------------

-- Brings the latest version's status (and the expense's) in line with its answers, and returns
-- it. Disputed when anyone in it disputes it; approved when everyone in it has accepted it (and
-- they're all still in the group): then a correction replaces the version in force, and the
-- expense is posted to the books as approved. p_announce: a feed card when it is approved.
create or replace function private.review_expense(p_expense_id uuid, p_actor uuid, p_announce boolean default true)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_version public.expense_versions;
  v_approvers uuid[];
  v_accepted integer;
  v_disputed integer;
  v_in_group integer;
  v_status text;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id for update;
  if not found then
    return null;
  end if;
  select * into v_version from public.expense_versions v
   where v.expense_id = p_expense_id and v.version_number = v_expense.latest_version
     for update;
  if v_version.status not in ('pending', 'disputed') then
    return v_version.status;
  end if;

  v_approvers := private.version_approvers(v_version.expense_snapshot);
  select count(*) filter (where r.decision = 'accepted'), count(*) filter (where r.decision <> 'accepted')
    into v_accepted, v_disputed
    from private.version_responses(p_expense_id, v_version.version_number) r
   where r.member_id = any (v_approvers);
  select count(*) into v_in_group
    from public.group_members m
   where m.id = any (v_approvers) and m.group_id = v_expense.group_id and m.status in ('active', 'pending');

  v_status := case
                when v_disputed > 0 then 'disputed'
                when v_accepted = cardinality(v_approvers) and v_in_group = cardinality(v_approvers) then 'approved'
                else 'pending'
              end;

  if v_status <> 'approved' then
    if v_version.status <> v_status then
      update public.expense_versions set status = v_status where id = v_version.id;
    end if;
    if v_expense.approved_version is null and v_expense.status <> v_status then
      update public.expenses set status = v_status where id = p_expense_id;
    end if;
    return v_status;
  end if;

  -- Approved. A correction of an approved expense replaces the version in force now.
  if v_expense.approved_version is not null then
    perform private.write_expense_version(p_expense_id, v_version.expense_snapshot);
  end if;
  update public.expense_versions set status = 'approved', decided_at = now(), decided_by = p_actor where id = v_version.id;
  update public.expenses set status = 'approved', approved_version = v_version.version_number where id = p_expense_id;
  -- Posted: the entry in force (if any) reversed, and this version posted.
  perform private.sync_expense_journal(p_expense_id, p_actor);

  if p_announce then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (v_expense.group_id, p_actor, 'expense_approved', jsonb_strip_nulls(jsonb_build_object(
      'expense_id', p_expense_id,
      'title', v_version.expense_snapshot ->> 'title',
      'amount_paise', (v_version.expense_snapshot ->> 'total_amount_paise')::bigint,
      'category', v_version.expense_snapshot ->> 'category',
      'version', v_version.version_number,
      'corrected', case when v_expense.approved_version is not null then true end
    )));
  end if;
  return 'approved';
end;
$$;

-- A version has just been proposed by p_user_id: if they are in it, they agree to it by proposing
-- it. Then it is reviewed (approved at once when nobody else needs to agree).
create or replace function private.start_review(p_expense_id uuid, p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_version public.expense_versions;
  v_member uuid;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  select * into v_version from public.expense_versions v
   where v.expense_id = p_expense_id and v.version_number = v_expense.latest_version;
  select m.id into v_member from public.group_members m
   where m.group_id = v_expense.group_id and m.user_id = p_user_id and m.status = 'active';
  if v_member = any (private.version_approvers(v_version.expense_snapshot)) then
    insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, via, responded_by)
    values (p_expense_id, v_expense.group_id, v_version.version_number, v_member, 'accepted', 'proposer', p_user_id);
  end if;
  return private.review_expense(p_expense_id, p_user_id, false);
end;
$$;

-- Records one person's answer to the latest version of an expense, checks it, and reviews the
-- expense. p_via: 'member', 'on_behalf' or 'link' (see expense_approvals). The same answer twice
-- changes nothing.
create or replace function private.record_response(
  p_expense_id uuid,
  p_version integer,
  p_member_id uuid,
  p_decision text,
  p_note text,
  p_suggested_share_paise bigint,
  p_via text,
  p_by uuid,
  p_link uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_group public.groups;
  v_version public.expense_versions;
  v_member public.group_members;
  v_note text := private.clean_message(p_note);
  v_latest record;
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id for update;
  if not found then
    raise exception 'There''s no such expense.' using errcode = '42501';
  end if;
  select * into v_group from public.groups g where g.id = v_expense.group_id;
  if v_group.status = 'archived' then
    raise exception 'This group is archived, so its expenses can''t be answered now.' using errcode = 'PKY03';
  end if;
  if p_version is null or p_version <> v_expense.latest_version then
    raise exception 'There''s a newer version of “%”. Look at it again before you answer.', v_expense.title using errcode = 'PKY30';
  end if;
  select * into v_version from public.expense_versions v where v.expense_id = p_expense_id and v.version_number = p_version;
  if v_version.status = 'approved' then
    raise exception '“%” is already approved: everyone has agreed to it.', v_version.expense_snapshot ->> 'title' using errcode = 'PKY30';
  elsif v_version.status = 'withdrawn' then
    raise exception 'This correction of “%” was withdrawn.', v_expense.title using errcode = 'PKY30';
  elsif v_version.status not in ('pending', 'disputed') then
    raise exception 'This version of “%” isn''t waiting for answers.', v_expense.title using errcode = 'PKY30';
  end if;
  if p_member_id is null or not (p_member_id = any (private.version_approvers(v_version.expense_snapshot))) then
    raise exception 'Only the people in “%”, and whoever paid, can answer it.', v_version.expense_snapshot ->> 'title' using errcode = '42501';
  end if;
  select * into v_member from public.group_members m where m.id = p_member_id;

  if p_decision is null or p_decision not in ('accepted', 'disputed', 'correction_requested') then
    raise exception 'Say whether you accept it, dispute it or ask for a correction.' using errcode = '22023';
  end if;
  if p_decision = 'accepted' then
    v_note := null;
    if p_suggested_share_paise is not null then
      raise exception 'Only a correction request suggests a share.' using errcode = '22023';
    end if;
  else
    if v_note is null then
      raise exception 'Say what''s wrong, so it can be put right.' using errcode = '22023';
    end if;
    if char_length(v_note) > 500 then
      raise exception 'Keep the note under 500 characters.' using errcode = '22023';
    end if;
    if p_suggested_share_paise is not null
       and (p_decision <> 'correction_requested'
            or p_suggested_share_paise not between 0 and (v_version.expense_snapshot ->> 'total_amount_paise')::bigint) then
      raise exception 'The share you suggest must be between ₹0 and the expense''s total.' using errcode = '22023';
    end if;
  end if;

  select * into v_latest from private.version_responses(p_expense_id, p_version) r where r.member_id = p_member_id;
  if found and v_latest.decision = p_decision and v_latest.note is not distinct from v_note
     and v_latest.suggested_share_paise is not distinct from p_suggested_share_paise then
    return v_version.status;
  end if;

  insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, note,
                                        suggested_share_paise, via, responded_by, share_link_id)
  values (p_expense_id, v_expense.group_id, p_version, p_member_id, p_decision, v_note,
          p_suggested_share_paise, p_via, p_by, p_link);

  if p_decision <> 'accepted' then
    insert into public.group_activity (group_id, actor_id, kind, details)
    values (v_expense.group_id, v_member.user_id, 'expense_disputed', jsonb_strip_nulls(jsonb_build_object(
      'expense_id', p_expense_id,
      'title', v_version.expense_snapshot ->> 'title',
      'amount_paise', (v_version.expense_snapshot ->> 'total_amount_paise')::bigint,
      'category', v_version.expense_snapshot ->> 'category',
      'version', p_version,
      'reason', v_note,
      'correction', case when p_decision = 'correction_requested' then true end,
      'suggested_share_paise', p_suggested_share_paise,
      'member_id', p_member_id,
      'via', case when p_via = 'link' then p_via end,
      'name', case when v_member.user_id is null then coalesce(v_member.invited_name, private.mask_phone(v_member.phone)) end
    )));
  end if;

  return private.review_expense(p_expense_id, p_by);
end;
$$;

revoke all on function private.review_expense(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function private.start_review(uuid, uuid) from public, anon, authenticated;
revoke all on function private.record_response(uuid, integer, uuid, text, text, bigint, text, uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- An expense's content from what was entered (shared by saving and correcting)
-- ---------------------------------------------------------------------------------------------

-- A group expense entered in the app (Phase 4A/4B: equally, exact amounts, percentages, shares,
-- or item by item), checked as save_group_expense always has, as a version's content (the
-- snapshot's shape). Raises 22023 for anything invalid, PKY14 for someone not in the group.
create or replace function private.group_expense_doc(
  p_group_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_total_paise bigint,
  p_participants jsonb,
  p_items jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_participant jsonb;
  v_percentage numeric;
  v_shares numeric;
  v_members uuid[] := '{}';
  v_n integer;
  v_item jsonb;
  v_pos integer;
  v_name text;
  v_num numeric;
  v_price bigint;
  v_qty integer;
  v_split text;
  v_consumer jsonb;
  v_member uuid;
  v_seen uuid[];
  v_participants jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_consumers jsonb;
begin
  if v_title is null or char_length(v_title) > 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Give the expense a title of up to 60 characters.' using errcode = '22023';
  end if;
  if v_description is not null and char_length(v_description) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_total_paise is null or p_total_paise not between 1 and 10000000000 then
    raise exception 'The amount must be between ₹0.01 and ₹10,00,00,000.' using errcode = '22023';
  end if;
  if p_category is null or p_category not in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other') then
    raise exception 'Pick a category.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;
  if p_split_type is null or p_split_type not in ('SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES', 'DUTCH') then
    raise exception 'Choose how to split the expense.' using errcode = '22023';
  end if;

  -- Who is in it, with their shares: memberships of this group, current or invited, each once.
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' or jsonb_array_length(p_participants) not between 1 and 100 then
    raise exception 'Pick between 1 and 100 people to split the expense with.' using errcode = '22023';
  end if;
  for v_participant, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_participants) with ordinality as t loop
    v_member := case when jsonb_typeof(v_participant) = 'object' then private.try_uuid(v_participant ->> 'member_id') end;
    v_num := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'share_paise') end;
    if v_member is null or v_member = any (v_members) then
      raise exception 'Everyone in the expense must be listed once.' using errcode = '22023';
    end if;
    if v_num is null or v_num not between 1 and 10000000000 then
      raise exception 'Every share must be a whole number of paise above zero.' using errcode = '22023';
    end if;
    -- What a percentage or share-based amount was worked out from; nothing for the other methods.
    v_percentage := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'percentage_basis_points') end;
    v_shares := case when jsonb_typeof(v_participant) = 'object' then private.jsonb_whole_number(v_participant -> 'share_count') end;
    if p_split_type = 'PERCENTAGE' then
      if v_percentage is null or v_percentage not between 1 and 10000 then
        raise exception 'Give everyone in the split a percentage from 0.01%% to 100%%.' using errcode = '22023';
      end if;
    elsif jsonb_typeof(v_participant -> 'percentage_basis_points') is not null and jsonb_typeof(v_participant -> 'percentage_basis_points') <> 'null' then
      raise exception 'Only a percentage split has percentages.' using errcode = '22023';
    end if;
    if p_split_type = 'SHARES' then
      if v_shares is null or v_shares not between 1 and 999 then
        raise exception 'Give everyone in the split from 1 to 999 shares.' using errcode = '22023';
      end if;
    elsif jsonb_typeof(v_participant -> 'share_count') is not null and jsonb_typeof(v_participant -> 'share_count') <> 'null' then
      raise exception 'Only a split by shares has shares.' using errcode = '22023';
    end if;
    v_members := v_members || v_member;
    v_participants := v_participants || jsonb_build_object(
      'member_id', v_member, 'position', v_pos, 'share_paise', v_num::bigint,
      'percentage_basis_points', case when p_split_type = 'PERCENTAGE' then v_percentage::integer end,
      'share_count', case when p_split_type = 'SHARES' then v_shares::integer end);
  end loop;
  v_n := cardinality(v_members);

  perform 1 from public.group_members m
   where m.group_id = p_group_id and (m.id = any (v_members) or m.id = p_paid_by)
   for share;
  if (
    select count(*) from public.group_members m
     where m.group_id = p_group_id and m.id = any (v_members) and m.status in ('active', 'pending')
  ) <> v_n then
    raise exception 'Everyone in the expense must be in the group.' using errcode = 'PKY14';
  end if;
  if not exists (
    select 1 from public.group_members m
     where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending')
  ) then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- The items (DUTCH only) and who had them, with their shares.
  if p_split_type <> 'DUTCH' then
    if p_items is not null and jsonb_typeof(p_items) <> 'null'
       and not (jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) = 0) then
      raise exception 'Only a Dutch expense has items.' using errcode = '22023';
    end if;
  else
    if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 100 then
      raise exception 'Add between 1 and 100 items.' using errcode = '22023';
    end if;
    for v_item, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_items) with ordinality as t loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'Item % isn''t valid.', v_pos using errcode = '22023';
      end if;
      v_name := case when jsonb_typeof(v_item -> 'name') = 'string' then private.clean_single_line(v_item ->> 'name') end;
      if v_name is null or char_length(v_name) > 60 or v_name ~ '[[:cntrl:]]' then
        raise exception 'Give item % a name of up to 60 characters.', v_pos using errcode = '22023';
      end if;
      v_num := private.jsonb_whole_number(v_item -> 'unit_price_paise');
      if v_num is null or v_num not between 1 and 10000000000 then
        raise exception 'Item % needs a price above zero.', v_pos using errcode = '22023';
      end if;
      v_price := v_num::bigint;
      v_num := private.jsonb_whole_number(v_item -> 'quantity');
      if v_num is null or v_num not between 1 and 999 then
        raise exception 'Item % needs a quantity from 1 to 999.', v_pos using errcode = '22023';
      end if;
      v_qty := v_num::integer;
      v_split := v_item ->> 'split';
      if v_split is null or v_split not in ('equal', 'units') then
        raise exception 'Say how item % is shared.', v_pos using errcode = '22023';
      end if;
      if jsonb_typeof(v_item -> 'consumers') is distinct from 'array'
         or jsonb_array_length(v_item -> 'consumers') not between 1 and 100 then
        raise exception 'Pick who had item %.', v_pos using errcode = '22023';
      end if;

      v_seen := '{}';
      v_consumers := '[]'::jsonb;
      for v_consumer in select c.value from jsonb_array_elements(v_item -> 'consumers') as c loop
        v_member := case when jsonb_typeof(v_consumer) = 'object' then private.try_uuid(v_consumer ->> 'member_id') end;
        if v_member is null or not (v_member = any (v_members)) then
          raise exception 'Everyone who had item % must be in the expense.', v_pos using errcode = '22023';
        end if;
        if v_member = any (v_seen) then
          raise exception 'Someone is on item % twice.', v_pos using errcode = '22023';
        end if;
        v_seen := v_seen || v_member;
        v_num := private.jsonb_whole_number(v_consumer -> 'share_paise');
        if v_num is null or v_num not between 1 and 10000000000 then
          raise exception 'Every share of item % must be a whole number of paise above zero.', v_pos using errcode = '22023';
        end if;
        if v_split = 'units' then
          if private.jsonb_whole_number(v_consumer -> 'units') is null
             or private.jsonb_whole_number(v_consumer -> 'units') not between 1 and 999 then
            raise exception 'Say how many of item % each person had.', v_pos using errcode = '22023';
          end if;
        elsif jsonb_typeof(v_consumer -> 'units') is not null and jsonb_typeof(v_consumer -> 'units') <> 'null' then
          raise exception 'Item % is shared equally, so it has no units.', v_pos using errcode = '22023';
        end if;
        v_consumers := v_consumers || jsonb_build_object(
          'member_id', v_member, 'share_paise', v_num::bigint,
          'units', case when v_split = 'units' then private.jsonb_whole_number(v_consumer -> 'units')::integer end);
      end loop;

      v_items := v_items || jsonb_build_object(
        'position', v_pos, 'name', v_name, 'unit_price_paise', v_price, 'quantity', v_qty,
        'amount_paise', v_price * v_qty, 'split_method', v_split, 'consumers', v_consumers);
    end loop;
  end if;

  return jsonb_build_object(
    'title', v_title,
    'description', v_description,
    'total_amount_paise', p_total_paise,
    'category', p_category,
    'expense_date', p_expense_date,
    'split_type', p_split_type,
    'paid_by', p_paid_by,
    'participants', v_participants,
    'items', v_items
  );
end;
$$;

-- A receipt split (Phase 7B) as a version's content: who had which line of the bill, with the
-- splitter's parts, checked against the bill's lines (p_lines: {total_amount_paise, items:
-- [{position, name, quantity, amount_paise}], charges: [{kind, label, amount_paise}]}, the charges
-- that change the bill, then the round-off, then the difference). Names, quantities and amounts
-- come from p_lines, never from the caller.
create or replace function private.receipt_split_doc(
  p_group_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_participants jsonb,
  p_items jsonb,
  p_charges jsonb,
  p_lines jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_title text := private.clean_single_line(p_title);
  v_description text := private.clean_message(p_description);
  v_members uuid[] := '{}';
  v_n integer;
  v_entry jsonb;
  v_share jsonb;
  v_pos integer;
  v_member uuid;
  v_num numeric;
  v_weight numeric;
  v_seen uuid[];
  v_split text;
  v_line jsonb;
  v_name text;
  v_amount bigint;
  v_distribution text;
  v_expected_items jsonb := coalesce(p_lines -> 'items', '[]'::jsonb);
  v_expected_charges jsonb := coalesce(p_lines -> 'charges', '[]'::jsonb);
  v_participants jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_charges jsonb := '[]'::jsonb;
  v_parts jsonb;
begin
  if v_title is null or char_length(v_title) > 60 or v_title ~ '[[:cntrl:]]' then
    raise exception 'Give the expense a title of up to 60 characters.' using errcode = '22023';
  end if;
  if v_description is not null and char_length(v_description) > 500 then
    raise exception 'Keep the note under 500 characters.' using errcode = '22023';
  end if;
  if p_category is null or p_category not in ('food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other') then
    raise exception 'Pick a category.' using errcode = '22023';
  end if;
  if p_expense_date is null or p_expense_date < date '2000-01-01' or p_expense_date > current_date + 1 then
    raise exception 'Pick the date of the expense (not in the future).' using errcode = '22023';
  end if;

  -- Who is in it, with what they owe: memberships of this group, current or invited, each once.
  if p_participants is null or jsonb_typeof(p_participants) <> 'array' or jsonb_array_length(p_participants) not between 1 and 100 then
    raise exception 'Pick between 1 and 100 people to split the bill between.' using errcode = '22023';
  end if;
  for v_entry, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_participants) with ordinality as t loop
    v_member := case when jsonb_typeof(v_entry) = 'object' then private.try_uuid(v_entry ->> 'member_id') end;
    v_num := case when jsonb_typeof(v_entry) = 'object' then private.jsonb_whole_number(v_entry -> 'share_paise') end;
    if v_member is null or v_member = any (v_members) then
      raise exception 'Everyone in the bill must be listed once.' using errcode = '22023';
    end if;
    if v_num is null or v_num not between 1 and 10000000000 then
      raise exception 'Everyone in the bill must owe a whole number of paise above zero.' using errcode = '22023';
    end if;
    v_members := v_members || v_member;
    v_participants := v_participants || jsonb_build_object(
      'member_id', v_member, 'position', v_pos, 'share_paise', v_num::bigint,
      'percentage_basis_points', null, 'share_count', null);
  end loop;
  v_n := cardinality(v_members);

  perform 1 from public.group_members m
   where m.group_id = p_group_id and (m.id = any (v_members) or m.id = p_paid_by)
   for share;
  if (
    select count(*) from public.group_members m
     where m.group_id = p_group_id and m.id = any (v_members) and m.status in ('active', 'pending')
  ) <> v_n then
    raise exception 'Everyone in the bill must be in the group.' using errcode = 'PKY14';
  end if;
  if not exists (
    select 1 from public.group_members m
     where m.id = p_paid_by and m.group_id = p_group_id and m.status in ('active', 'pending')
  ) then
    raise exception 'Whoever paid must be in the group.' using errcode = 'PKY14';
  end if;

  -- The items: every line of the bill, once, in its order, with who had it.
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) <> jsonb_array_length(v_expected_items) then
    raise exception 'Say who had every item of the receipt.' using errcode = '22023';
  end if;
  for v_line, v_pos in select t.value, t.ordinality from jsonb_array_elements(v_expected_items) with ordinality as t loop
    v_entry := p_items -> (v_pos::integer - 1);
    v_name := v_line ->> 'name';
    v_amount := (v_line ->> 'amount_paise')::bigint;
    if jsonb_typeof(v_entry) <> 'object'
       or private.jsonb_whole_number(v_entry -> 'position') is distinct from (v_line ->> 'position')::numeric then
      raise exception 'Item % of the receipt is missing.', v_line ->> 'position' using errcode = '22023';
    end if;
    if coalesce(jsonb_typeof(v_entry -> 'split'), 'null') = 'null' then
      v_split := null;
    else
      v_split := v_entry ->> 'split';
      if v_split not in ('equal', 'units', 'weights') then
        raise exception 'Say how “%” is shared.', v_name using errcode = '22023';
      end if;
    end if;
    if jsonb_typeof(v_entry -> 'shares') is distinct from 'array' or jsonb_array_length(v_entry -> 'shares') > 100 then
      raise exception 'Say who had “%”.', v_name using errcode = '22023';
    end if;
    if (v_split is null) <> (jsonb_array_length(v_entry -> 'shares') = 0) or (v_split is null and v_amount <> 0) then
      raise exception 'Give “%” to someone.', v_name using errcode = '22023';
    end if;

    v_seen := '{}';
    v_parts := '[]'::jsonb;
    for v_share in select s.value from jsonb_array_elements(v_entry -> 'shares') as s loop
      v_member := case when jsonb_typeof(v_share) = 'object' then private.try_uuid(v_share ->> 'member_id') end;
      if v_member is null or not (v_member = any (v_members)) then
        raise exception 'Everyone who had “%” must be in the bill.', v_name using errcode = '22023';
      end if;
      if v_member = any (v_seen) then
        raise exception 'Someone is on “%” twice.', v_name using errcode = '22023';
      end if;
      v_seen := v_seen || v_member;
      v_num := private.jsonb_whole_number(v_share -> 'share_paise');
      if v_num is null or abs(v_num) > 10000000000 then
        raise exception 'Every part of “%” must be a whole number of paise.', v_name using errcode = '22023';
      end if;
      v_weight := null;
      if v_split in ('units', 'weights') then
        v_weight := private.jsonb_whole_number(v_share -> 'weight');
        if v_weight is null or v_weight not between 1 and 999 then
          raise exception 'Give everyone who had “%” a number from 1 to 999.', v_name using errcode = '22023';
        end if;
      elsif coalesce(jsonb_typeof(v_share -> 'weight'), 'null') <> 'null' then
        raise exception '“%” is shared equally, so it has no weights.', v_name using errcode = '22023';
      end if;
      v_parts := v_parts || jsonb_build_object('member_id', v_member, 'weight', v_weight::integer, 'share_paise', v_num::bigint);
    end loop;

    v_items := v_items || jsonb_build_object(
      'position', (v_line ->> 'position')::integer, 'name', v_name, 'quantity', v_line -> 'quantity',
      'amount_paise', v_amount, 'split_method', v_split, 'shares', v_parts);
  end loop;

  -- The charges: each divided between everyone in the bill.
  if p_charges is null or jsonb_typeof(p_charges) <> 'array' or jsonb_array_length(p_charges) <> jsonb_array_length(v_expected_charges) then
    raise exception 'Divide every tax, charge and discount of the receipt.' using errcode = '22023';
  end if;
  for v_entry, v_pos in select t.value, t.ordinality from jsonb_array_elements(p_charges) with ordinality as t loop
    v_line := v_expected_charges -> (v_pos::integer - 1);
    if jsonb_typeof(v_entry) <> 'object' or v_entry ->> 'kind' is distinct from v_line ->> 'kind' then
      raise exception 'Line % of the charges doesn''t match the receipt.', v_pos using errcode = '22023';
    end if;
    v_distribution := v_entry ->> 'distribution';
    if v_distribution is null or v_distribution not in ('proportional', 'equal') then
      raise exception 'Say how “%” is divided.', v_line ->> 'label' using errcode = '22023';
    end if;
    if v_distribution = 'equal' and v_line ->> 'kind' not in ('delivery_fee', 'packing_fee', 'other_fee') then
      raise exception 'Only delivery, packing and other fees can be divided equally.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_entry -> 'shares') is distinct from 'array' or jsonb_array_length(v_entry -> 'shares') <> v_n then
      raise exception 'Divide “%” between everyone in the bill.', v_line ->> 'label' using errcode = '22023';
    end if;
    v_seen := '{}';
    v_parts := '[]'::jsonb;
    for v_share in select s.value from jsonb_array_elements(v_entry -> 'shares') as s loop
      v_member := case when jsonb_typeof(v_share) = 'object' then private.try_uuid(v_share ->> 'member_id') end;
      if v_member is null or not (v_member = any (v_members)) or v_member = any (v_seen) then
        raise exception 'Divide “%” between everyone in the bill, once each.', v_line ->> 'label' using errcode = '22023';
      end if;
      v_seen := v_seen || v_member;
      v_num := private.jsonb_whole_number(v_share -> 'share_paise');
      if v_num is null or abs(v_num) > 10000000000 then
        raise exception 'Every part of “%” must be a whole number of paise.', v_line ->> 'label' using errcode = '22023';
      end if;
      v_parts := v_parts || jsonb_build_object('member_id', v_member, 'share_paise', v_num::bigint);
    end loop;
    v_charges := v_charges || jsonb_build_object(
      'position', v_pos, 'kind', v_line ->> 'kind', 'label', v_line ->> 'label',
      'amount_paise', (v_line ->> 'amount_paise')::bigint, 'distribution', v_distribution, 'shares', v_parts);
  end loop;

  return jsonb_build_object(
    'title', v_title,
    'description', v_description,
    'total_amount_paise', (p_lines ->> 'total_amount_paise')::bigint,
    'category', p_category,
    'expense_date', p_expense_date,
    'split_type', 'RECEIPT',
    'paid_by', p_paid_by,
    'participants', v_participants,
    'items', '[]'::jsonb,
    'bill', jsonb_build_object('items', v_items, 'charges', v_charges)
  );
end;
$$;

-- The lines of the bill a version of a receipt split divides (see receipt_split_doc).
create or replace function private.version_bill_lines(p_snapshot jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_build_object(
    'total_amount_paise', p_snapshot -> 'total_amount_paise',
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('position', i -> 'position', 'name', i -> 'name', 'quantity', i -> 'quantity',
                                          'amount_paise', i -> 'amount_paise')
                       order by (i ->> 'position')::integer)
        from jsonb_array_elements(coalesce(p_snapshot #> '{bill,items}', '[]'::jsonb)) as i
    ), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(jsonb_build_object('kind', c -> 'kind', 'label', c -> 'label', 'amount_paise', c -> 'amount_paise')
                       order by (c ->> 'position')::integer)
        from jsonb_array_elements(coalesce(p_snapshot #> '{bill,charges}', '[]'::jsonb)) as c
    ), '[]'::jsonb)
  );
$$;

revoke all on function private.group_expense_doc(uuid, text, text, text, date, uuid, text, bigint, jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.receipt_split_doc(uuid, text, text, text, date, uuid, jsonb, jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function private.version_bill_lines(jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Saving an expense: version 1, waiting for answers
-- ---------------------------------------------------------------------------------------------

-- The feed card for a new expense (Phase 4A), now saying whether it waits for approval.
create or replace function private.announce_expense(p_expense_id uuid, p_user_id uuid, p_status text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.group_activity (group_id, actor_id, kind, details)
  select e.group_id, p_user_id, 'expense_created', jsonb_strip_nulls(jsonb_build_object(
           'expense_id', e.id,
           'title', e.title,
           'amount_paise', e.total_amount_paise,
           'category', e.category,
           'split_type', e.split_type,
           'participant_count', (select count(*) from public.expense_participants p where p.expense_id = e.id),
           'payer_member_id', payer.id,
           'user_id', payer.user_id,
           'name', case when payer.user_id is null then coalesce(payer.invited_name, private.mask_phone(payer.phone)) end,
           'status', p_status
         ))
    from public.expenses e
    join public.group_members payer on payer.id = e.paid_by
   where e.id = p_expense_id;
$$;

revoke all on function private.announce_expense(uuid, uuid, text) from public, anon, authenticated;

create or replace function public.save_group_expense(
  p_user_id uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_total_paise bigint,
  p_participants jsonb,
  p_items jsonb default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_group public.groups;
  v_expense_id uuid;
  v_doc jsonb;
  v_status text;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to add an expense.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;

  -- A repeat of a request that already succeeded.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = p_user_id and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;

  -- Members can't be removed, and the group can't be archived, while the expense is written.
  select * into v_group from public.groups g where g.id = p_group_id for share;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active'
  ) then
    raise exception 'Only members can add expenses to this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before adding expenses.' using errcode = 'PKY03';
  end if;

  v_doc := private.group_expense_doc(p_group_id, p_title, p_description, p_category, p_expense_date,
                                     p_paid_by, p_split_type, p_total_paise, p_participants, p_items);

  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, status, latest_version, creation_request_id)
  values (p_group_id, p_user_id, p_paid_by, v_doc ->> 'title', v_doc ->> 'description', p_total_paise,
          p_category, p_expense_date, p_split_type, 'pending', 1, p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_expense_id;
  if v_expense_id is null then -- the same request, sent twice at the same moment
    select e.id into v_expense_id from public.expenses e
     where e.created_by = p_user_id and e.creation_request_id = p_request_id;
    return v_expense_id;
  end if;

  perform private.write_expense_details(v_expense_id, v_doc);
  -- Everything adds up, percentages to 100% (also checked again at commit): otherwise nothing is
  -- saved (PKY15).
  perform private.assert_expense_consistent(v_expense_id);

  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by, status, origin)
  values (v_expense_id, p_group_id, 1, private.expense_snapshot(v_expense_id), p_user_id, 'pending', 'created');

  -- Whoever added it agrees to it; everyone else in it is asked. Approved (and posted) at once only
  -- when nobody else is in it.
  v_status := private.start_review(v_expense_id, p_user_id);
  perform private.announce_expense(v_expense_id, p_user_id, v_status);
  return v_expense_id;
end;
$$;

create or replace function public.save_receipt_split(
  p_user_id uuid,
  p_receipt_id uuid,
  p_group_id uuid,
  p_request_id uuid,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_participants jsonb,
  p_items jsonb,
  p_charges jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_receipt public.receipts;
  v_group public.groups;
  v_expense_id uuid;
  v_expected jsonb;
  v_difference bigint;
  v_lines jsonb;
  v_doc jsonb;
  v_status text;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to split a receipt.' using errcode = '42501';
  end if;
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;

  -- A repeat of a request that already succeeded.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = p_user_id and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;

  -- The receipt: its owner's, confirmed, in rupees, and not split yet. Locked, so it can't change
  -- (or be split by another request) meanwhile.
  select * into v_receipt from public.receipts r where r.id = p_receipt_id for update;
  if not found or v_receipt.user_id <> p_user_id then
    raise exception 'You can only split your own receipts.' using errcode = '42501';
  end if;
  -- The same request, sent twice at the same moment: the first one has finished now.
  select e.id into v_expense_id from public.expenses e
   where e.created_by = p_user_id and e.creation_request_id = p_request_id;
  if found then
    return v_expense_id;
  end if;
  if v_receipt.status <> 'confirmed' then
    raise exception 'Confirm the receipt before splitting it.' using errcode = 'PKY28';
  end if;
  if v_receipt.expense_id is not null then
    raise exception 'This receipt has already been split into a group expense.' using errcode = 'PKY28';
  end if;
  if v_receipt.currency is distinct from 'INR' then
    raise exception 'Only a bill in rupees can be split in a group.' using errcode = 'PKY28';
  end if;

  -- Members can't be removed, and the group can't be archived, while the expense is written.
  select * into v_group from public.groups g where g.id = p_group_id for share;
  if not found or not exists (
    select 1 from public.group_members m
     where m.group_id = p_group_id and m.user_id = p_user_id and m.status = 'active'
  ) then
    raise exception 'Only members can add expenses to this group.' using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before adding expenses.' using errcode = 'PKY03';
  end if;

  -- The receipt's lines: its items; the charges that change the bill, as the receipt has them,
  -- then its round-off, then what its lines don't explain (total − items − charges + discounts −
  -- round-off).
  select coalesce(jsonb_agg(jsonb_build_object(
           'kind', c.kind,
           'label', coalesce(nullif(c.label, ''), case c.kind when 'tax' then 'Tax' when 'service_charge' then 'Service charge'
                                                              when 'delivery_fee' then 'Delivery fee' when 'packing_fee' then 'Packing fee'
                                                              when 'other_fee' then 'Fee' else 'Discount' end),
           'amount_paise', case when c.kind = 'discount' then -c.amount_minor else c.amount_minor end)
         order by c.position), '[]'::jsonb)
    into v_expected
    from public.receipt_charges c
   where c.receipt_id = p_receipt_id and not c.included and c.amount_minor <> 0;
  if coalesce(v_receipt.round_off_minor, 0) <> 0 then
    v_expected := v_expected || jsonb_build_array(jsonb_build_object('kind', 'round_off', 'label', 'Round-off', 'amount_paise', v_receipt.round_off_minor));
  end if;
  v_difference := v_receipt.total_minor
    - (select coalesce(sum(i.line_total_minor), 0) from public.receipt_items i where i.receipt_id = p_receipt_id)
    - (select coalesce(sum(case when c.kind = 'discount' then -c.amount_minor else c.amount_minor end), 0)
         from public.receipt_charges c where c.receipt_id = p_receipt_id and not c.included)
    - coalesce(v_receipt.round_off_minor, 0);
  if v_difference <> 0 then
    v_expected := v_expected || jsonb_build_array(jsonb_build_object('kind', 'difference', 'label', 'Not itemised on the bill', 'amount_paise', v_difference));
  end if;
  v_lines := jsonb_build_object(
    'total_amount_paise', v_receipt.total_minor,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object('position', i.position, 'name', i.name, 'quantity', i.quantity, 'amount_paise', i.line_total_minor)
                       order by i.position)
        from public.receipt_items i where i.receipt_id = p_receipt_id
    ), '[]'::jsonb),
    'charges', v_expected);

  v_doc := private.receipt_split_doc(p_group_id, p_title, p_description, p_category, p_expense_date, p_paid_by,
                                     p_participants, p_items, p_charges, v_lines);

  insert into public.expenses (group_id, created_by, paid_by, title, description, total_amount_paise,
                               category, expense_date, split_type, status, latest_version, creation_request_id)
  values (p_group_id, p_user_id, p_paid_by, v_doc ->> 'title', v_doc ->> 'description', v_receipt.total_minor,
          p_category, p_expense_date, 'RECEIPT', 'pending', 1, p_request_id)
  on conflict (created_by, creation_request_id) do nothing
  returning id into v_expense_id;
  if v_expense_id is null then -- the same request id, used for another receipt at the same moment
    select e.id into v_expense_id from public.expenses e
     where e.created_by = p_user_id and e.creation_request_id = p_request_id;
    return v_expense_id;
  end if;

  perform private.write_expense_details(v_expense_id, v_doc);
  -- Everything adds up (also checked again at commit): otherwise nothing is saved (PKY15).
  perform private.assert_expense_consistent(v_expense_id);

  update public.receipts set expense_id = v_expense_id where id = p_receipt_id;

  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by, status, origin)
  values (v_expense_id, p_group_id, 1, private.expense_snapshot(v_expense_id), p_user_id, 'pending', 'created');

  v_status := private.start_review(v_expense_id, p_user_id);
  perform private.announce_expense(v_expense_id, p_user_id, v_status);
  return v_expense_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Correcting an expense: a new version, by whoever added it
-- ---------------------------------------------------------------------------------------------

-- The expense to correct, locked: the caller added it and is an active member of its group, and
-- the group is active.
create or replace function private.lock_expense_for_correction(p_expense_id uuid, p_user_id uuid)
returns public.expenses
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_group public.groups;
begin
  if p_user_id is null or not exists (select 1 from public.profiles p where p.id = p_user_id) then
    raise exception 'Sign in to correct an expense.' using errcode = '42501';
  end if;
  select * into v_expense from public.expenses e where e.id = p_expense_id for update;
  if not found then
    raise exception 'Only whoever added an expense can correct it.' using errcode = '42501';
  end if;
  select * into v_group from public.groups g where g.id = v_expense.group_id for share;
  if not exists (
    select 1 from public.group_members m
     where m.group_id = v_expense.group_id and m.user_id = p_user_id and m.status = 'active'
  ) then
    raise exception 'Only members can correct expenses in this group.' using errcode = '42501';
  end if;
  if v_expense.created_by is distinct from p_user_id then
    raise exception 'Only whoever added “%” can correct it.', v_expense.title using errcode = '42501';
  end if;
  if v_group.status = 'archived' then
    raise exception 'This group is archived. Restore it before correcting expenses.' using errcode = 'PKY03';
  end if;
  return v_expense;
end;
$$;

-- Records a new version of a locked expense from its content: the version it replaces (if still
-- waiting) is superseded, whoever corrected it agrees to it, and everyone else is asked again.
create or replace function private.propose_expense_version(
  p_expense public.expenses,
  p_doc jsonb,
  p_user_id uuid,
  p_request_id uuid,
  p_change_note text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_latest public.expense_versions;
  v_snapshot jsonb;
  v_number integer := p_expense.latest_version + 1;
  v_status text;
begin
  select * into v_latest from public.expense_versions v
   where v.expense_id = p_expense.id and v.version_number = p_expense.latest_version;

  v_snapshot := private.stage_expense_version(p_expense.id, p_doc);
  if private.snapshot_content(v_snapshot) = private.snapshot_content(v_latest.expense_snapshot) then
    raise exception 'Nothing has changed. Change something before sending a correction.' using errcode = '22023';
  end if;

  if v_latest.status in ('pending', 'disputed') then
    update public.expense_versions set status = 'superseded', decided_at = now(), decided_by = p_user_id where id = v_latest.id;
  end if;
  insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by, status, origin,
                                       change_note, creation_request_id)
  values (p_expense.id, p_expense.group_id, v_number, v_snapshot, p_user_id, 'pending', 'corrected',
          p_change_note, p_request_id);
  update public.expenses
     set latest_version = v_number,
         status = case when approved_version is null then 'pending' else status end
   where id = p_expense.id;

  v_status := private.start_review(p_expense.id, p_user_id);

  insert into public.group_activity (group_id, actor_id, kind, details)
  values (p_expense.group_id, p_user_id, 'expense_revised', jsonb_strip_nulls(jsonb_build_object(
    'expense_id', p_expense.id,
    'title', v_snapshot ->> 'title',
    'amount_paise', (v_snapshot ->> 'total_amount_paise')::bigint,
    'previous_amount_paise', (v_latest.expense_snapshot ->> 'total_amount_paise')::bigint,
    'category', v_snapshot ->> 'category',
    'version', v_number,
    'reason', p_change_note,
    'status', v_status
  )));
  return jsonb_build_object('id', p_expense.id, 'version', v_number, 'status', v_status);
end;
$$;

-- A correction of a group expense entered in the app (any method but RECEIPT), with the shares
-- the create-group-expense Edge Function worked out (server only). p_base_version: the version the
-- correction was made from, which must still be the latest (PKY31 otherwise). Returns
-- {id, version, status}; a retried request returns the version it made.
create or replace function public.revise_group_expense(
  p_user_id uuid,
  p_expense_id uuid,
  p_base_version integer,
  p_request_id uuid,
  p_change_note text,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_split_type text,
  p_total_paise bigint,
  p_participants jsonb,
  p_items jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_note text := private.clean_message(p_change_note);
  v_done public.expense_versions;
begin
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  v_expense := private.lock_expense_for_correction(p_expense_id, p_user_id);
  -- A repeat of a correction that already succeeded.
  select * into v_done from public.expense_versions v
   where v.expense_id = p_expense_id and v.creation_request_id = p_request_id and v.created_by = p_user_id;
  if found then
    return jsonb_build_object('id', p_expense_id, 'version', v_done.version_number, 'status', v_done.status);
  end if;
  if p_base_version is null or p_base_version <> v_expense.latest_version then
    raise exception '“%” has changed since you opened it. Look at it again, then correct it.', v_expense.title using errcode = 'PKY31';
  end if;
  if v_expense.split_type = 'RECEIPT' then
    raise exception 'An expense split from a receipt is corrected item by item, from its bill.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note on what changed under 500 characters.' using errcode = '22023';
  end if;

  return private.propose_expense_version(
    v_expense,
    private.group_expense_doc(v_expense.group_id, p_title, p_description, p_category, p_expense_date,
                              p_paid_by, p_split_type, p_total_paise, p_participants, p_items),
    p_user_id, p_request_id, v_note);
end;
$$;

-- A correction of an expense split from a receipt: the same bill (its lines never change),
-- divided again, with the parts the split-receipt Edge Function worked out (server only). The
-- bill's lines come from the latest version.
create or replace function public.revise_receipt_split(
  p_user_id uuid,
  p_expense_id uuid,
  p_base_version integer,
  p_request_id uuid,
  p_change_note text,
  p_title text,
  p_description text,
  p_category text,
  p_expense_date date,
  p_paid_by uuid,
  p_participants jsonb,
  p_items jsonb,
  p_charges jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_note text := private.clean_message(p_change_note);
  v_done public.expense_versions;
  v_latest public.expense_versions;
begin
  if p_request_id is null then
    raise exception 'A request id is required.' using errcode = '22023';
  end if;
  v_expense := private.lock_expense_for_correction(p_expense_id, p_user_id);
  select * into v_done from public.expense_versions v
   where v.expense_id = p_expense_id and v.creation_request_id = p_request_id and v.created_by = p_user_id;
  if found then
    return jsonb_build_object('id', p_expense_id, 'version', v_done.version_number, 'status', v_done.status);
  end if;
  if p_base_version is null or p_base_version <> v_expense.latest_version then
    raise exception '“%” has changed since you opened it. Look at it again, then correct it.', v_expense.title using errcode = 'PKY31';
  end if;
  if v_expense.split_type <> 'RECEIPT' then
    raise exception 'Only an expense split from a receipt is corrected from its bill.' using errcode = '22023';
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    raise exception 'Keep the note on what changed under 500 characters.' using errcode = '22023';
  end if;
  select * into v_latest from public.expense_versions v
   where v.expense_id = p_expense_id and v.version_number = v_expense.latest_version;

  return private.propose_expense_version(
    v_expense,
    private.receipt_split_doc(v_expense.group_id, p_title, p_description, p_category, p_expense_date, p_paid_by,
                              p_participants, p_items, p_charges, private.version_bill_lines(v_latest.expense_snapshot)),
    p_user_id, p_request_id, v_note);
end;
$$;

revoke all on function private.lock_expense_for_correction(uuid, uuid) from public, anon, authenticated;
revoke all on function private.propose_expense_version(public.expenses, jsonb, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.revise_group_expense(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, text, bigint, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.revise_group_expense(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, text, bigint, jsonb, jsonb)
  to service_role;
revoke all on function public.revise_receipt_split(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.revise_receipt_split(uuid, uuid, integer, uuid, text, text, text, text, date, uuid, jsonb, jsonb, jsonb)
  to service_role;

-- ---------------------------------------------------------------------------------------------
-- Answering
-- ---------------------------------------------------------------------------------------------

-- The signed-in member's answer to the latest version of an expense they're in (or paid):
-- 'accepted', 'disputed' or 'correction_requested' (a note required for the last two; a
-- correction may suggest what their share should be). Returns the version's status after it.
create or replace function public.respond_to_expense(
  p_expense_id uuid,
  p_version integer,
  p_decision text,
  p_note text default null,
  p_suggested_share_paise bigint default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_member uuid;
begin
  if v_user is null then
    raise exception 'Sign in to answer.' using errcode = '42501';
  end if;
  select m.id into v_member
    from public.expenses e
    join public.group_members m on m.group_id = e.group_id and m.user_id = v_user and m.status = 'active'
   where e.id = p_expense_id;
  if v_member is null then
    raise exception 'Only members of the group can answer its expenses.' using errcode = '42501';
  end if;
  return private.record_response(p_expense_id, p_version, v_member, p_decision, p_note, p_suggested_share_paise,
                                 'member', v_user, null);
end;
$$;

-- Whoever added an expense confirms it for someone in it who was invited by phone and has no
-- account yet (they agreed in person, or by message). The answer says who recorded it.
create or replace function public.confirm_expense_for_member(p_expense_id uuid, p_version integer, p_member_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expense public.expenses;
  v_member public.group_members;
begin
  if v_user is null then
    raise exception 'Sign in to answer.' using errcode = '42501';
  end if;
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found or not exists (
    select 1 from public.group_members m where m.group_id = v_expense.group_id and m.user_id = v_user and m.status = 'active'
  ) then
    raise exception 'Only members of the group can answer its expenses.' using errcode = '42501';
  end if;
  if v_expense.created_by is distinct from v_user then
    raise exception 'Only whoever added “%” can confirm it for someone.', v_expense.title using errcode = '42501';
  end if;
  select * into v_member from public.group_members m where m.id = p_member_id and m.group_id = v_expense.group_id;
  if not found or v_member.user_id is not null or v_member.status <> 'pending' then
    raise exception 'Only someone invited who hasn''t joined Pocky yet can be confirmed for. Everyone else answers for themselves.' using errcode = '22023';
  end if;
  return private.record_response(p_expense_id, p_version, p_member_id, 'accepted', null, null, 'on_behalf', v_user, null);
end;
$$;

-- Whoever added an approved expense withdraws a correction of it that is still waiting: the
-- version in force stays as it is. The correction is kept, marked withdrawn.
create or replace function public.withdraw_expense_correction(p_expense_id uuid, p_version integer)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expense public.expenses;
  v_version public.expense_versions;
begin
  v_expense := private.lock_expense_for_correction(p_expense_id, v_user);
  if v_expense.approved_version is null then
    raise exception 'Only a correction of an approved expense can be withdrawn. Correct “%” again instead.', v_expense.title using errcode = '22023';
  end if;
  select * into v_version from public.expense_versions v
   where v.expense_id = p_expense_id and v.version_number = p_version;
  if p_version is distinct from v_expense.latest_version or v_version.status not in ('pending', 'disputed') then
    raise exception 'That correction of “%” isn''t waiting for answers any more.', v_expense.title using errcode = 'PKY30';
  end if;
  update public.expense_versions set status = 'withdrawn', decided_at = now(), decided_by = v_user where id = v_version.id;
  return 'withdrawn';
end;
$$;

revoke all on function public.respond_to_expense(uuid, integer, text, text, bigint) from public, anon, authenticated;
grant execute on function public.respond_to_expense(uuid, integer, text, text, bigint) to authenticated;
revoke all on function public.confirm_expense_for_member(uuid, integer, uuid) from public, anon, authenticated;
grant execute on function public.confirm_expense_for_member(uuid, integer, uuid) to authenticated;
revoke all on function public.withdraw_expense_correction(uuid, integer) from public, anon, authenticated;
grant execute on function public.withdraw_expense_correction(uuid, integer) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Share links, for invited people without an account
-- ---------------------------------------------------------------------------------------------

-- Whoever added an expense makes a link for an invited person in its latest version (who has no
-- account) to review it and answer without signing in. Returns {token, expires_at}: the token is
-- shown this once. Any earlier link for them to this expense stops working.
create or replace function public.create_expense_share_link(p_expense_id uuid, p_member_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_expense public.expenses;
  v_version public.expense_versions;
  v_member public.group_members;
  v_token text;
  v_expires timestamptz := now() + interval '7 days';
begin
  v_expense := private.lock_expense_for_correction(p_expense_id, v_user);
  select * into v_member from public.group_members m where m.id = p_member_id and m.group_id = v_expense.group_id;
  if not found or v_member.user_id is not null or v_member.status <> 'pending' then
    raise exception 'Only someone invited who hasn''t joined Pocky yet needs a link. Everyone else answers in the app.' using errcode = '22023';
  end if;
  select * into v_version from public.expense_versions v
   where v.expense_id = p_expense_id and v.version_number = v_expense.latest_version;
  if v_version.status not in ('pending', 'disputed') then
    raise exception '“%” isn''t waiting for answers.', v_expense.title using errcode = 'PKY30';
  end if;
  if not (p_member_id = any (private.version_approvers(v_version.expense_snapshot))) then
    raise exception 'Only someone in “%” can be asked to answer it.', v_expense.title using errcode = '22023';
  end if;

  update public.expense_share_links set revoked_at = now()
   where expense_id = p_expense_id and member_id = p_member_id and revoked_at is null;
  v_token := private.new_invite_token();
  insert into public.expense_share_links (expense_id, group_id, member_id, token_hash, created_by, expires_at)
  values (p_expense_id, v_expense.group_id, p_member_id, private.invite_token_hash(v_token), v_user, v_expires);
  return jsonb_build_object('token', v_token, 'expires_at', v_expires);
end;
$$;

-- A share link, if it works: not replaced, not expired, and its person still invited without an
-- account.
create or replace function private.usable_share_link(p_token text)
returns public.expense_share_links
language plpgsql
stable
set search_path = ''
as $$
declare
  v_link public.expense_share_links;
begin
  if p_token is null or char_length(p_token) not between 20 and 200 then
    return null;
  end if;
  select * into v_link from public.expense_share_links l where l.token_hash = private.invite_token_hash(p_token);
  return v_link;
end;
$$;

-- What a share link shows: the expense's latest version, for the person it was made for, with
-- everyone's part, and their own answer so far. Works signed out. Anything that stops it working
-- comes back as a state ('invalid', 'replaced', 'expired', 'joined') with nothing of the expense.
create or replace function public.get_shared_expense(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_link public.expense_share_links;
  v_member public.group_members;
  v_expense public.expenses;
  v_group public.groups;
  v_version public.expense_versions;
  v_shared_by text;
  v_approvers uuid[];
begin
  v_link := private.usable_share_link(p_token);
  if v_link.id is null then
    return jsonb_build_object('state', 'invalid');
  end if;
  select p.full_name into v_shared_by from public.profiles p where p.id = v_link.created_by;
  if v_link.revoked_at is not null then
    return jsonb_build_object('state', 'replaced', 'shared_by', v_shared_by);
  end if;
  if v_link.expires_at <= now() then
    return jsonb_build_object('state', 'expired', 'shared_by', v_shared_by);
  end if;
  select * into v_member from public.group_members m where m.id = v_link.member_id;
  if v_member.user_id is not null then
    return jsonb_build_object('state', 'joined', 'shared_by', v_shared_by);
  end if;
  if v_member.status <> 'pending' then
    return jsonb_build_object('state', 'invalid');
  end if;

  select * into v_expense from public.expenses e where e.id = v_link.expense_id;
  select * into v_group from public.groups g where g.id = v_expense.group_id;
  select * into v_version from public.expense_versions v
   where v.expense_id = v_expense.id and v.version_number = v_expense.latest_version;
  v_approvers := private.version_approvers(v_version.expense_snapshot);

  return jsonb_build_object(
    'state', 'ok',
    'shared_by', v_shared_by,
    'expires_at', v_link.expires_at,
    'group', jsonb_build_object('name', v_group.name, 'emoji', v_group.emoji, 'archived', v_group.status = 'archived'),
    'you', jsonb_build_object('member_id', v_member.id, 'name', coalesce(v_member.invited_name, private.mask_phone(v_member.phone))),
    'expense', jsonb_build_object(
      'status', v_expense.status,
      'approved_version', v_expense.approved_version,
      'created_by_name', (select p.full_name from public.profiles p where p.id = v_expense.created_by)),
    'version', jsonb_build_object(
      'number', v_version.version_number,
      'status', v_version.status,
      'change_note', v_version.change_note,
      'proposed_at', v_version.created_at,
      'proposed_by_name', (select p.full_name from public.profiles p where p.id = v_version.created_by),
      'snapshot', private.snapshot_content(v_version.expense_snapshot),
      'approvers', to_jsonb(v_approvers)),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('member_id', m.id, 'name', coalesce(p.full_name, m.invited_name, private.mask_phone(m.phone)))
                       order by array_position(v_approvers, m.id))
        from public.group_members m
        left join public.profiles p on p.id = m.user_id
       where m.id = any (v_approvers)
    ), '[]'::jsonb),
    'response', (
      select jsonb_build_object('decision', r.decision, 'note', r.note, 'suggested_share_paise', r.suggested_share_paise,
                                'via', r.via, 'at', r.created_at)
        from private.version_responses(v_expense.id, v_version.version_number) r
       where r.member_id = v_member.id
    )
  );
end;
$$;

-- The invited person's answer, through their share link (signed out).
create or replace function public.respond_to_shared_expense(
  p_token text,
  p_version integer,
  p_decision text,
  p_note text default null,
  p_suggested_share_paise bigint default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.expense_share_links;
  v_member public.group_members;
begin
  v_link := private.usable_share_link(p_token);
  if v_link.id is not null then
    select * into v_member from public.group_members m where m.id = v_link.member_id;
  end if;
  if v_link.id is null or v_link.revoked_at is not null or v_link.expires_at <= now()
     or v_member.user_id is not null or v_member.status <> 'pending' then
    raise exception 'This link doesn''t work any more. Ask whoever sent it for a new one.' using errcode = 'PKY32';
  end if;
  return private.record_response(v_link.expense_id, p_version, v_link.member_id, p_decision, p_note, p_suggested_share_paise,
                                 'link', null, v_link.id);
end;
$$;

revoke all on function public.create_expense_share_link(uuid, uuid) from public, anon, authenticated;
grant execute on function public.create_expense_share_link(uuid, uuid) to authenticated;
revoke all on function private.usable_share_link(text) from public, anon, authenticated;
revoke all on function public.get_shared_expense(text) from public, anon, authenticated;
grant execute on function public.get_shared_expense(text) to anon, authenticated;
revoke all on function public.respond_to_shared_expense(text, integer, text, text, bigint) from public, anon, authenticated;
grant execute on function public.respond_to_shared_expense(text, integer, text, text, bigint) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Reading: an expense's review, its whole history, and what waits for you
-- ---------------------------------------------------------------------------------------------

-- Where an expense's latest version stands: who must agree, everyone's latest answer and, for a
-- correction of an approved expense, the figures it proposes (in no balance until approved).
create or replace function private.expense_review_json(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'version', v.version_number,
           'status', v.status,
           'origin', v.origin,
           'change_note', v.change_note,
           'proposed_by', v.created_by,
           'proposed_by_name', proposer.full_name,
           'proposed_at', v.created_at,
           'approvers', to_jsonb(private.version_approvers(v.expense_snapshot)),
           'responses', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'member_id', r.member_id,
                      'decision', r.decision,
                      'note', r.note,
                      'suggested_share_paise', r.suggested_share_paise,
                      'via', r.via,
                      'responded_by', r.responded_by,
                      'responded_by_name', by_whom.full_name,
                      'at', r.created_at)
                    order by r.id)
               from private.version_responses(e.id, v.version_number) r
               left join public.profiles by_whom on by_whom.id = r.responded_by
           ), '[]'::jsonb),
           'proposal', case when e.approved_version is not null and v.status in ('pending', 'disputed') then jsonb_build_object(
             'title', v.expense_snapshot -> 'title',
             'total_amount_paise', v.expense_snapshot -> 'total_amount_paise',
             'paid_by', v.expense_snapshot -> 'paid_by',
             'participants', coalesce((
               select jsonb_agg(jsonb_build_object('member_id', p -> 'member_id', 'share_paise', p -> 'share_paise')
                                order by (p ->> 'position')::integer)
                 from jsonb_array_elements(v.expense_snapshot -> 'participants') as p
             ), '[]'::jsonb)) end)
    from public.expenses e
    join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
    left join public.profiles proposer on proposer.id = v.created_by
   where e.id = p_expense_id;
$$;

-- An expense in the group's ledger (Phase 7B), now with its versions and its review.
create or replace function private.ledger_expense_json(p_expense_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
           'id', e.id,
           'group_id', e.group_id,
           'title', e.title,
           'description', e.description,
           'category', e.category,
           'expense_date', e.expense_date,
           'total_amount_paise', e.total_amount_paise,
           'split_type', e.split_type,
           'status', e.status,
           'paid_by', e.paid_by,
           'created_by', e.created_by,
           'created_by_name', creator.full_name,
           'created_at', e.created_at,
           'latest_version', e.latest_version,
           'approved_version', e.approved_version,
           'review', private.expense_review_json(e.id),
           'participants', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'member_id', ep.member_id,
                      'share_paise', ep.share_paise,
                      'percentage_basis_points', ep.percentage_basis_points,
                      'share_count', ep.share_count)
                    order by ep.position)
               from public.expense_participants ep where ep.expense_id = e.id
           ), '[]'::jsonb),
           'items', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'name', i.name,
                      'unit_price_paise', i.unit_price_paise,
                      'quantity', i.quantity,
                      'amount_paise', i.amount_paise,
                      'split_method', i.split_method,
                      'consumers', coalesce((
                        select jsonb_agg(jsonb_build_object('member_id', c.member_id, 'units', c.units, 'share_paise', c.share_paise)
                                         order by ep.position)
                          from public.expense_item_consumers c
                          join public.expense_participants ep on ep.expense_id = c.expense_id and ep.member_id = c.member_id
                         where c.item_id = i.id
                      ), '[]'::jsonb))
                    order by i.position)
               from public.expense_items i where i.expense_id = e.id
           ), '[]'::jsonb))
         || case when e.split_type = 'RECEIPT' then jsonb_build_object('bill', private.expense_bill_json(e.id)) else '{}'::jsonb end
    from public.expenses e
    left join public.profiles creator on creator.id = e.created_by
   where e.id = p_expense_id;
$$;

-- One expense with its whole history, for a member of its group: the expense as it stands (as in
-- the ledger), every version with its snapshot and every answer to it (who gave it, how, when),
-- the members it names, and, for whoever added it, the share links made for it (never a token).
create or replace function public.get_expense_details(p_expense_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'expense', private.ledger_expense_json(e.id) - 'group_id',
    'group', jsonb_build_object('id', g.id, 'name', g.name, 'emoji', g.emoji, 'status', g.status),
    'my_member_id', (select m.id from public.group_members m where m.group_id = e.group_id and m.user_id = (select auth.uid()) and m.status = 'active'),
    'members', coalesce((
      select jsonb_agg(private.ledger_member_json(m.id) - 'group_id'
                       order by case m.status when 'active' then 0 when 'pending' then 1 else 2 end, coalesce(m.joined_at, m.added_at), m.id)
        from public.group_members m
       where m.group_id = e.group_id
         and (m.status in ('active', 'pending')
              or exists (select 1 from public.expense_versions v where v.expense_id = e.id and m.id = any (private.version_approvers(v.expense_snapshot)))
              or exists (select 1 from public.expense_approvals a where a.expense_id = e.id and a.member_id = m.id))
    ), '[]'::jsonb),
    'versions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'version', v.version_number,
               'status', v.status,
               'origin', v.origin,
               'change_note', v.change_note,
               'created_by', v.created_by,
               'created_by_name', author.full_name,
               'created_at', v.created_at,
               'decided_at', v.decided_at,
               'decided_by', v.decided_by,
               'decided_by_name', decider.full_name,
               'snapshot', v.expense_snapshot,
               'approvers', to_jsonb(private.version_approvers(v.expense_snapshot)),
               'responses', coalesce((
                 select jsonb_agg(jsonb_build_object(
                          'id', a.id,
                          'member_id', a.member_id,
                          'decision', a.decision,
                          'note', a.note,
                          'suggested_share_paise', a.suggested_share_paise,
                          'via', a.via,
                          'responded_by', a.responded_by,
                          'responded_by_name', by_whom.full_name,
                          'at', a.created_at)
                        order by a.id)
                   from public.expense_approvals a
                   left join public.profiles by_whom on by_whom.id = a.responded_by
                  where a.expense_id = e.id and a.version_number = v.version_number
               ), '[]'::jsonb))
             order by v.version_number desc)
        from public.expense_versions v
        left join public.profiles author on author.id = v.created_by
        left join public.profiles decider on decider.id = v.decided_by
       where v.expense_id = e.id
    ), '[]'::jsonb),
    'share_links', case when e.created_by = (select auth.uid()) then coalesce((
      select jsonb_agg(jsonb_build_object('member_id', l.member_id, 'created_at', l.created_at, 'expires_at', l.expires_at,
                                          'expired', l.expires_at <= now())
                       order by l.created_at)
        from public.expense_share_links l
       where l.expense_id = e.id and l.revoked_at is null
    ), '[]'::jsonb) else '[]'::jsonb end
  )
    from public.expenses e
    join public.groups g on g.id = e.group_id
   where e.id = p_expense_id
     and e.group_id in (select private.my_group_ids());
$$;

-- Expenses that wait for the signed-in person, in their active groups: their answer is needed
-- (they haven't answered the latest version yet), or they added it and someone disputed it.
create or replace function public.list_my_expense_reviews()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.item order by x.at desc, x.expense_id), '[]'::jsonb)
    from (
      select e.id as expense_id, v.created_at as at,
             jsonb_build_object(
               'expense_id', e.id,
               'group_id', g.id,
               'group_name', g.name,
               'group_emoji', g.emoji,
               'title', v.expense_snapshot ->> 'title',
               'category', v.expense_snapshot ->> 'category',
               'total_amount_paise', (v.expense_snapshot ->> 'total_amount_paise')::bigint,
               'version', v.version_number,
               'status', v.status,
               'correction', e.approved_version is not null,
               'my_share_paise', (
                 select (p ->> 'share_paise')::bigint from jsonb_array_elements(v.expense_snapshot -> 'participants') as p
                  where (p ->> 'member_id')::uuid = me.id),
               'paid_by_name', (
                 select coalesce(pp.full_name, pm.invited_name, private.mask_phone(pm.phone))
                   from public.group_members pm left join public.profiles pp on pp.id = pm.user_id
                  where pm.id = (v.expense_snapshot ->> 'paid_by')::uuid),
               'proposed_by_name', (select p.full_name from public.profiles p where p.id = v.created_by),
               'proposed_at', v.created_at,
               'waiting_for_me', w.waiting,
               'mine_to_fix', e.created_by = me.user_id and v.status = 'disputed'
             ) as item
        from public.group_members me
        join public.groups g on g.id = me.group_id and g.status = 'active'
        join public.expenses e on e.group_id = me.group_id
        join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version and v.status in ('pending', 'disputed')
        cross join lateral (
          select me.id = any (private.version_approvers(v.expense_snapshot))
                 and not exists (select 1 from public.expense_approvals a
                                  where a.expense_id = e.id and a.version_number = v.version_number and a.member_id = me.id) as waiting
        ) w
       where me.user_id = (select auth.uid()) and me.status = 'active'
         and (w.waiting or (e.created_by = me.user_id and v.status = 'disputed'))
    ) x;
$$;

revoke all on function private.expense_review_json(uuid) from public, anon, authenticated;
revoke all on function public.get_expense_details(uuid) from public, anon, authenticated;
grant execute on function public.get_expense_details(uuid) to authenticated;
revoke all on function public.list_my_expense_reviews() from public, anon, authenticated;
grant execute on function public.list_my_expense_reviews() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- An invited person who turns out to be someone already in the group (Phase 4A/5B): their part in
-- expenses moves to that membership, which changes those expenses, so each gets a new version as
-- it now stands (origin 'membership_merged'). Same people, same amounts: an approved expense
-- stays approved (its new version in force, nobody asked again). A version still waiting is
-- replaced by the new one, which everyone answers afresh; a correction of an approved expense
-- that was waiting is withdrawn (whoever added it can correct it again). Their share links stop
-- working.
-- ---------------------------------------------------------------------------------------------

-- What moved the rows (Phase 7B's move_member_expenses) keeps doing so, under a new name; the
-- function of the old name now also records the versions, so no caller can do one without the
-- other.
alter function private.move_member_expenses(uuid, uuid) rename to move_member_expense_rows;

create or replace function private.move_member_reviews(p_from uuid, p_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.expenses;
  v_latest public.expense_versions;
  v_shown public.expense_versions;
  v_live jsonb;
  v_number integer;
begin
  if p_from is null or p_to is null or p_from = p_to then
    return;
  end if;
  update public.expense_share_links set revoked_at = now() where member_id = p_from and revoked_at is null;

  for r in
    select e.* from public.expenses e
     where exists (
             select 1 from public.expense_versions v
              where v.expense_id = e.id
                and v.version_number in (e.latest_version, coalesce(e.approved_version, e.latest_version))
                and p_from = any (private.version_approvers(v.expense_snapshot)))
     order by e.created_at, e.id
       for update
  loop
    select * into v_latest from public.expense_versions v where v.expense_id = r.id and v.version_number = r.latest_version;
    -- A correction waiting for answers that names them can't be approved as it is.
    if r.approved_version is not null and v_latest.status in ('pending', 'disputed')
       and p_from = any (private.version_approvers(v_latest.expense_snapshot)) then
      update public.expense_versions set status = 'withdrawn', decided_at = now(), decided_by = null where id = v_latest.id;
      v_latest.status := 'withdrawn';
    end if;

    select * into v_shown from public.expense_versions v
     where v.expense_id = r.id and v.version_number = coalesce(r.approved_version, r.latest_version);
    v_live := private.expense_snapshot(r.id);
    continue when private.snapshot_content(v_live) = private.snapshot_content(v_shown.expense_snapshot);

    if v_latest.status in ('pending', 'disputed') then
      update public.expense_versions
         set status = case when r.approved_version is null then 'superseded' else 'withdrawn' end,
             decided_at = now(), decided_by = null
       where id = v_latest.id;
    end if;
    v_number := r.latest_version + 1;
    insert into public.expense_versions (expense_id, group_id, version_number, expense_snapshot, created_by, status, origin, decided_at)
    values (r.id, r.group_id, v_number, v_live, null,
            case when r.approved_version is null then 'pending' else 'approved' end, 'membership_merged',
            case when r.approved_version is not null then now() end);
    update public.expenses
       set latest_version = v_number,
           approved_version = case when r.approved_version is not null then v_number end,
           status = case when r.approved_version is not null then 'approved' else 'pending' end
     where id = r.id;
  end loop;
end;
$$;

-- Moves an invited person's part in the group's expenses, payments and refunds to the membership
-- kept (claim_pending_membership), posts the books again, and records the versions it made.
create or replace function private.move_member_expenses(p_from uuid, p_to uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.move_member_expense_rows(p_from, p_to);
  perform private.move_member_reviews(p_from, p_to);
end;
$$;

revoke all on function private.move_member_expense_rows(uuid, uuid) from public, anon, authenticated;
revoke all on function private.move_member_reviews(uuid, uuid) from public, anon, authenticated;
revoke all on function private.move_member_expenses(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Refunds belong to the version in force: none while a correction of it waits for answers.
-- ---------------------------------------------------------------------------------------------
create or replace function private.expense_refunds_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.expenses e
      join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
     where e.id = new.expense_id and e.approved_version is not null and v.status in ('pending', 'disputed')
  ) then
    raise exception 'A correction of this expense is waiting for answers. Record the refund once it''s approved or withdrawn.' using errcode = 'PKY18';
  end if;
  return new;
end;
$$;

create trigger expense_refunds_review
  before insert on public.expense_refunds
  for each row execute function private.expense_refunds_before_insert();

revoke all on function private.expense_refunds_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Kept for good, whoever writes: versions change only as their review moves on; answers never.
-- ---------------------------------------------------------------------------------------------
create or replace function private.expense_versions_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.groups g where g.id = old.group_id) then
      return old; -- the group is being deleted, and its expenses with it
    end if;
    raise exception 'Versions of an expense are kept for good.' using errcode = 'PKY33';
  end if;
  if (new.id, new.expense_id, new.group_id, new.version_number, new.expense_snapshot, new.created_at, new.origin,
      new.change_note, new.creation_request_id)
     is distinct from (old.id, old.expense_id, old.group_id, old.version_number, old.expense_snapshot, old.created_at, old.origin,
      old.change_note, old.creation_request_id)
     or (new.created_by is distinct from old.created_by and new.created_by is not null)
     or (new.decided_by is distinct from old.decided_by and new.decided_by is not null and old.status not in ('pending', 'disputed'))
     or (old.decided_at is not null and new.decided_at is distinct from old.decided_at) then
    raise exception 'A version of an expense can''t be changed. Correct the expense with a new version.' using errcode = 'PKY33';
  end if;
  if new.status is distinct from old.status and old.status not in ('pending', 'disputed') then
    raise exception 'Version % of this expense is %, for good.', old.version_number, old.status using errcode = 'PKY33';
  end if;
  return new;
end;
$$;

create trigger expense_versions_guard
  before update or delete on public.expense_versions
  for each row execute function private.expense_versions_guard();

create or replace function private.expense_approvals_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.groups g where g.id = old.group_id) then
      return old;
    end if;
  elsif (to_jsonb(new) - 'responded_by') = (to_jsonb(old) - 'responded_by') and new.responded_by is null then
    return new; -- the account that gave it was deleted
  end if;
  raise exception 'Answers to an expense are kept for good: answer again instead.' using errcode = 'PKY33';
end;
$$;

create trigger expense_approvals_guard
  before update or delete on public.expense_approvals
  for each row execute function private.expense_approvals_guard();

-- An answer is to the latest version while it waits, by someone in it who is still in the group,
-- given as its 'via' says: by themselves, by whoever proposed the version, by whoever added the
-- expense for an invited person without an account, or through a link that works.
create or replace function private.expense_approvals_before_insert()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_version public.expense_versions;
  v_member public.group_members;
  v_link public.expense_share_links;
begin
  select * into v_expense from public.expenses e where e.id = new.expense_id;
  select * into v_version from public.expense_versions v where v.expense_id = new.expense_id and v.version_number = new.version_number;
  if v_version.version_number is distinct from v_expense.latest_version or v_version.status not in ('pending', 'disputed') then
    raise exception 'Only the latest version of an expense, while it waits for answers, can be answered.' using errcode = 'PKY30';
  end if;
  if not (new.member_id = any (private.version_approvers(v_version.expense_snapshot))) then
    raise exception 'Only the people in an expense, and whoever paid, can answer it.' using errcode = '42501';
  end if;
  select * into v_member from public.group_members m where m.id = new.member_id;
  if v_member.status not in ('active', 'pending') then
    raise exception 'Only someone still in the group can answer for it.' using errcode = 'PKY14';
  end if;
  if new.via = 'member' then
    if new.responded_by is null or new.responded_by is distinct from v_member.user_id or v_member.status <> 'active' then
      raise exception 'Only they can give their own answer.' using errcode = '42501';
    end if;
  elsif new.via = 'proposer' then
    if new.responded_by is null or new.responded_by is distinct from v_member.user_id or new.responded_by is distinct from v_version.created_by then
      raise exception 'Only whoever proposed a version agrees to it by proposing it.' using errcode = '42501';
    end if;
  elsif new.via = 'on_behalf' then
    if v_member.user_id is not null or v_member.status <> 'pending'
       or new.responded_by is null or new.responded_by is distinct from v_expense.created_by then
      raise exception 'Only whoever added an expense can confirm it, and only for someone invited who hasn''t joined Pocky.' using errcode = '42501';
    end if;
  elsif new.via = 'link' then
    select * into v_link from public.expense_share_links l where l.id = new.share_link_id;
    if v_link.id is null or v_link.expense_id <> new.expense_id or v_link.member_id <> new.member_id
       or v_link.revoked_at is not null or v_link.expires_at <= now() or v_member.user_id is not null or new.responded_by is not null then
      raise exception 'This link doesn''t work any more.' using errcode = 'PKY32';
    end if;
  end if;
  new.created_at := now();
  return new;
end;
$$;

create trigger expense_approvals_before_insert
  before insert on public.expense_approvals
  for each row execute function private.expense_approvals_before_insert();

revoke all on function private.expense_versions_guard() from public, anon, authenticated;
revoke all on function private.expense_approvals_guard() from public, anon, authenticated;
revoke all on function private.expense_approvals_before_insert() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Checked at commit, whoever writes: an expense's versions, answers and rows agree. Raises PKY33.
-- ---------------------------------------------------------------------------------------------
create or replace function private.assert_expense_versions(p_expense_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_expense public.expenses;
  v_count integer;
  v_max integer;
  v_latest public.expense_versions;
  v_shown public.expense_versions;
  v_version public.expense_versions;
  v_approvers uuid[];
begin
  select * into v_expense from public.expenses e where e.id = p_expense_id;
  if not found then
    return;
  end if;

  -- Every version kept, numbered 1, 2, 3…; the latest is the expense's.
  select count(*), max(v.version_number) into v_count, v_max from public.expense_versions v where v.expense_id = p_expense_id;
  if v_count = 0 or v_count <> v_max or v_max <> v_expense.latest_version then
    raise exception 'Every version of “%” must be kept, numbered from 1.', v_expense.title using errcode = 'PKY33';
  end if;
  select * into v_latest from public.expense_versions v where v.expense_id = p_expense_id and v.version_number = v_max;
  if v_latest.status = 'superseded'
     or exists (select 1 from public.expense_versions v
                 where v.expense_id = p_expense_id and v.version_number < v_max and v.status in ('pending', 'disputed')) then
    raise exception 'Only the latest version of “%” can be waiting for answers.', v_expense.title using errcode = 'PKY33';
  end if;

  -- Before anything is approved, the expense is its latest version, and has its status. Once a
  -- version is approved, the latest approved one is in force.
  if v_expense.approved_version is null then
    if v_latest.status not in ('pending', 'disputed') or v_expense.status <> v_latest.status
       or exists (select 1 from public.expense_versions v where v.expense_id = p_expense_id and v.status in ('approved', 'withdrawn')) then
      raise exception '“%” must have the status of its latest version.', v_expense.title using errcode = 'PKY33';
    end if;
    v_shown := v_latest;
  else
    select * into v_shown from public.expense_versions v where v.expense_id = p_expense_id and v.version_number = v_expense.approved_version;
    if v_expense.status <> 'approved' or v_shown.status is distinct from 'approved'
       or exists (select 1 from public.expense_versions v
                   where v.expense_id = p_expense_id and v.status = 'approved' and v.version_number > v_expense.approved_version) then
      raise exception 'The version of “%” in force must be its latest approved one.', v_expense.title using errcode = 'PKY33';
    end if;
  end if;

  -- The expense is exactly that version: it changes only through a new one.
  if private.snapshot_content(private.expense_snapshot(p_expense_id)) is distinct from private.snapshot_content(v_shown.expense_snapshot) then
    raise exception '“%” can only change through a new version.', v_expense.title using errcode = 'PKY33';
  end if;

  -- An approved version was accepted by everyone in it (not asked: legacy expenses, and the
  -- versions recorded when an invited person joined as someone already in the group).
  for v_version in
    select * from public.expense_versions v
     where v.expense_id = p_expense_id and v.status = 'approved' and v.origin in ('created', 'corrected')
  loop
    v_approvers := private.version_approvers(v_version.expense_snapshot);
    if (select count(*) from private.version_responses(p_expense_id, v_version.version_number) r
         where r.member_id = any (v_approvers) and r.decision = 'accepted') <> cardinality(v_approvers) then
      raise exception 'Version % of “%” can only be approved once everyone in it has accepted it.', v_version.version_number, v_expense.title
        using errcode = 'PKY33';
    end if;
  end loop;

  -- A version waiting for answers is disputed exactly when someone in it disputes it.
  if v_latest.status in ('pending', 'disputed') then
    v_approvers := private.version_approvers(v_latest.expense_snapshot);
    if (v_latest.status = 'disputed') <> exists (
      select 1 from private.version_responses(p_expense_id, v_latest.version_number) r
       where r.member_id = any (v_approvers) and r.decision <> 'accepted'
    ) then
      raise exception '“%” is disputed exactly when someone in it disputes it.', v_expense.title using errcode = 'PKY33';
    end if;
  end if;
end;
$$;

create or replace function private.expenses_check_versions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row jsonb;
begin
  if tg_op = 'DELETE' then
    v_row := to_jsonb(old);
  else
    v_row := to_jsonb(new);
  end if;
  perform private.assert_expense_versions(coalesce(private.try_uuid(v_row ->> 'expense_id'), private.try_uuid(v_row ->> 'id')));
  return null;
end;
$$;

revoke all on function private.assert_expense_versions(uuid) from public, anon, authenticated;
revoke all on function private.expenses_check_versions() from public, anon, authenticated;

-- Named to run after the consistency and ledger checks on the same rows (triggers run by name).
create constraint trigger expenses_versioned
  after insert or update on public.expenses
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_versions_versioned
  after insert or update on public.expense_versions
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_approvals_versioned
  after insert on public.expense_approvals
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_participants_versioned
  after insert or update or delete on public.expense_participants
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_items_versioned
  after insert or update or delete on public.expense_items
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_item_consumers_versioned
  after insert or update or delete on public.expense_item_consumers
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_bill_items_versioned
  after insert or update or delete on public.expense_bill_items
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_bill_item_shares_versioned
  after insert or update or delete on public.expense_bill_item_shares
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_bill_charges_versioned
  after insert or update or delete on public.expense_bill_charges
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();
create constraint trigger expense_bill_charge_shares_versioned
  after insert or update or delete on public.expense_bill_charge_shares
  deferrable initially deferred
  for each row execute function private.expenses_check_versions();

-- ---------------------------------------------------------------------------------------------
-- Live updates: a version proposed or decided, or an answer given, reloads the group's ledger and
-- expense pages ("ledger" signal), as a posting does.
-- ---------------------------------------------------------------------------------------------
create or replace function private.expense_reviews_broadcast()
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

create trigger expense_versions_broadcast_insert
  after insert on public.expense_versions
  referencing new table as new_rows
  for each statement execute function private.expense_reviews_broadcast();
create trigger expense_versions_broadcast_update
  after update on public.expense_versions
  referencing new table as new_rows
  for each statement execute function private.expense_reviews_broadcast();
create trigger expense_approvals_broadcast
  after insert on public.expense_approvals
  referencing new table as new_rows
  for each statement execute function private.expense_reviews_broadcast();

revoke all on function private.expense_reviews_broadcast() from public, anon, authenticated;
