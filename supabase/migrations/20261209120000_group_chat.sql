-- Pocky · Phase 3D: group chat.
--
-- Messages are rows of public.group_activity with kind = 'message' and their text in body (added
-- in Phase 3C). A group's chat and its events (joins, expenses, payments, settlements…) share one
-- ordered timeline under one RLS policy, "Members can read their groups' activity": only active
-- members of the group can read it. Clients can't insert, update or delete rows; members post
-- through public.post_group_message, which checks membership, tidies the text, limits the rate
-- and makes retries safe.
--
-- This migration narrows what clients can read to the columns the app shows. request_id, the
-- sender's retry key, is only for the database's duplicate check.

revoke select on public.group_activity from authenticated;
grant select (id, group_id, actor_id, kind, details, body, created_at) on public.group_activity to authenticated;

comment on column public.group_activity.body is
  'The text of a group chat message (kind = ''message''); null for every other kind. Tidied by private.clean_message, 1–1000 characters.';
comment on column public.group_activity.request_id is
  'The sender''s retry key for a message: posting again with the same key returns the first message. Not readable by clients.';
