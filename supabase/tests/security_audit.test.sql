-- Pocky · security audit of the whole schema (pgTAP). Run with: npm run test:db
--
-- Phase 12 hardening: rules that every table, function, bucket and channel must keep, checked
-- across the whole database so a later migration can't quietly break them:
--   · every table in public has row level security, and clients never write a table directly;
--   · every function pins its search_path; signed-out visitors can run only the three functions
--     behind invitation and share links; private functions are closed to clients (except the
--     helpers RLS policies call);
--   · invitation and share tokens are random and stored hashed (where a link must be shown again,
--     only in the private schema); the receipts bucket is private, per-person and limited;
--   · nobody can send on a Realtime channel;
--   · the books are append-only and every retryable action has its request id held unique.
begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

-- Tables
select is(
  (select coalesce(array_agg(c.relname::text order by c.relname), '{}') from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity),
  '{}'::text[],
  'Every table in public has row level security'
);
select is(
  (select coalesce(array_agg(distinct table_name::text order by table_name::text), '{}') from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated', 'public') and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')),
  '{}'::text[],
  'No client writes a table directly: every change goes through a checked function'
);
select is(
  (select coalesce(array_agg(distinct table_name::text order by table_name::text), '{}') from information_schema.role_table_grants
    where table_schema = 'public' and grantee = 'anon'),
  '{}'::text[],
  'Signed-out visitors can''t read any table'
);
select ok(
  not has_schema_privilege('anon', 'private', 'usage'),
  'Signed-out visitors can''t use the private schema at all'
);

-- Functions
select is(
  (select coalesce(array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '{}') from pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.prolang <> 13
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')),
  '{}'::text[],
  'Every function pins its search_path (no schema-shadowing tricks)'
);
select is(
  (select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text) from pg_proc p
    where p.pronamespace = 'public'::regnamespace and has_function_privilege('anon', p.oid, 'execute')),
  array['get_group_invite(text)', 'get_shared_expense(text)', 'respond_to_shared_expense(text,integer,text,text,bigint)'],
  'Signed out, only an invitation link or an expense share link can be opened (and answered)'
);
select is(
  (select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text) from pg_proc p
    where p.pronamespace = 'private'::regnamespace
      and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
  array['private.can_receive_group_topic(text)', 'private.my_admin_group_ids()', 'private.my_group_ids()'],
  'Private functions are closed to clients, except the helpers that RLS policies call'
);
select is(
  (select coalesce(array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text), '{}') from pg_proc p
    where p.pronamespace = 'public'::regnamespace and has_function_privilege('service_role', p.oid, 'execute')
      and not has_function_privilege('authenticated', p.oid, 'execute') and p.prorettype <> 'trigger'::regtype
      and p.proname not in ('save_group_expense', 'revise_group_expense', 'save_expense_refund', 'save_receipt_split', 'revise_receipt_split',
                            'save_settlement_round', 'get_settlement_snapshot', 'claim_push_notifications', 'finish_push_notifications',
                            'account_deletion_blockers_for')),
  '{}'::text[],
  'Server-only functions are exactly the ones the Edge Functions call (amounts are worked out on the server)'
);

-- Tokens
select ok(
  not exists (select 1 from information_schema.columns where table_schema = 'public' and column_name ilike '%token%'
                 and table_name <> 'push_tokens' and column_name not like '%token_hash')
  and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'group_members' and column_name = 'invite_token_hash')
  and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'expense_share_links' and column_name = 'token_hash'),
  'Invitation and share tokens are stored only as hashes in public (a group''s reusable link only in private, for its admins to show again)'
);
select ok(
  length(private.new_invite_token()) >= 43 and private.new_invite_token() <> private.new_invite_token()
  and private.new_invite_token() ~ '^[A-Za-z0-9_-]+$',
  'Tokens are 256 random bits, URL-safe'
);

-- Storage
select is(
  (select jsonb_build_object('public', public, 'limit', file_size_limit, 'types', allowed_mime_types) from storage.buckets where id = 'receipts'),
  jsonb_build_object('public', false, 'limit', 5242880, 'types', array['image/jpeg', 'image/png', 'image/webp']),
  'Receipt photos: a private bucket, images only, up to 5 MB'
);
select ok(
  (select bool_and(coalesce(qual, '') || coalesce(with_check, '') like '%(storage.foldername(name))[1] = %auth.uid()%' and roles = '{authenticated}')
     from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname ilike '%receipt%')
  and not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and cmd = 'UPDATE' and policyname ilike '%receipt%')
  and (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname ilike '%receipt%') = 3,
  'Each person reads, uploads and deletes only photos in their own folder; nobody overwrites one'
);

-- Realtime
select ok(
  not exists (select 1 from pg_policies where schemaname = 'realtime' and tablename = 'messages' and cmd <> 'SELECT')
  and (select count(*) from pg_policies where schemaname = 'realtime' and tablename = 'messages') = 2,
  'Clients only listen on Realtime (their groups'' channels and their own): nobody can send'
);

-- Books and retries
select ok(
  (select count(*) from pg_trigger where not tgisinternal and tgfoid = 'private.ledger_append_only()'::regprocedure) = 3
  and (select count(*) from pg_trigger where not tgisinternal and tgfoid = 'private.personal_ledger_append_only()'::regprocedure) >= 3
  and exists (select 1 from pg_trigger where tgname = 'journal_entries_balanced')
  and exists (select 1 from pg_trigger where tgname = 'postings_balanced'),
  'Group and personal books are append-only, and every entry must balance'
);
select is(
  (select coalesce(sum(amount_paise), 0)::bigint from public.postings),
  0::bigint,
  'Across every group, the books add up to zero'
);
select is(
  (select coalesce(array_agg(c.table_name::text || '.' || c.column_name::text order by c.table_name::text, c.column_name::text), '{}') from information_schema.columns c
    where c.table_schema = 'public' and c.column_name like '%request_id'
      and not exists (select 1 from pg_index i join pg_class t on t.oid = i.indrelid
                       join pg_attribute a on a.attrelid = t.oid and a.attnum = any (i.indkey)
                      where t.relname = c.table_name and t.relnamespace = 'public'::regnamespace and i.indisunique and a.attname = c.column_name)),
  '{}'::text[],
  'Every retryable action''s request id is unique: a double tap or a retry never makes two'
);

select * from finish();
rollback;
