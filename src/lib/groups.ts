import { z } from 'zod'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Groups: options, validation, Supabase calls and display helpers.
 * The database is the authority (constraints, RLS, guards in supabase/migrations/…_create_groups.sql);
 * everything here mirrors it so people get instant, friendly feedback.
 * ---------------------------------------------------------------------------------------------- */

/** Cover colours: the design system's pastel tints. Text on them is always dark ink. */
export const GROUP_THEMES = {
  peach: { label: 'Peach', tint: '#FFE0C2' },
  mint: { label: 'Mint', tint: '#D4F5DD' },
  lavender: { label: 'Lavender', tint: '#E6DCFB' },
  sky: { label: 'Sky', tint: '#D6ECFB' },
  blush: { label: 'Blush', tint: '#FFD6E0' },
  butter: { label: 'Butter', tint: '#FFF1B8' },
} as const

export type GroupTheme = keyof typeof GROUP_THEMES
export const GROUP_THEME_KEYS = Object.keys(GROUP_THEMES) as GroupTheme[]

export function themeTint(theme: GroupTheme): string {
  return GROUP_THEMES[theme].tint
}

/** Group icons, starting with the prototype's set. UI options, not user data. */
export const GROUP_EMOJIS = [
  '🏖️', '🏠', '🎓', '💛', '🏔️', '🎉', '🍕', '✈️', '⚽', '🎮',
  '💼', '🍻', '🎂', '🚗', '🏕️', '🎬', '🛒', '🎵', '👯', '🪙',
] as const

export const GROUP_NAME_MAX = 50
export const GROUP_DESCRIPTION_MAX = 300

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const CONTROL_CHARS_EXCEPT_NEWLINE = /[\u0000-\u0009\u000b-\u001f\u007f]/

/** Collapses whitespace and trims, like the database expects (groups_name_valid). */
export const groupNameSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, 'Give your group a name.')
      .max(GROUP_NAME_MAX, `Keep it under ${GROUP_NAME_MAX} characters.`)
      .refine((v) => !CONTROL_CHARS.test(v), 'That name has characters we can’t use.'),
  )

/** Tidies a description: trims lines, keeps at most one blank line in a row; empty → null. */
export function normalizeDescription(raw: string): string | null {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return text === '' ? null : text
}

export const groupDescriptionSchema = z
  .string()
  .transform(normalizeDescription)
  .pipe(
    z
      .string()
      .max(GROUP_DESCRIPTION_MAX, `Keep it under ${GROUP_DESCRIPTION_MAX} characters.`)
      .refine((v) => !CONTROL_CHARS_EXCEPT_NEWLINE.test(v), 'That description has characters we can’t use.')
      .nullable(),
  )

export const groupThemeSchema = z.enum(GROUP_THEME_KEYS as [GroupTheme, ...GroupTheme[]], { error: 'Pick a colour.' })

/** Any single emoji-like value (as the database allows); new groups choose from GROUP_EMOJIS. */
export const groupEmojiSchema = z
  .string({ error: 'Pick an icon.' })
  .min(1, 'Pick an icon.')
  .max(16, 'Pick an icon.')
  .refine((v) => !/[\p{L}\p{N}\s]/u.test(v) && !CONTROL_CHARS.test(v), 'Pick an icon.')

export const groupFormSchema = z.object({
  name: groupNameSchema,
  emoji: groupEmojiSchema,
  theme: groupThemeSchema,
  description: groupDescriptionSchema,
})
export type GroupFormValues = z.output<typeof groupFormSchema>
export type GroupFormInput = z.input<typeof groupFormSchema>

/* ---------- Shapes returned by the database ---------- */

export type GroupStatus = 'active' | 'archived'
export type GroupRole = 'admin' | 'member'

export type GroupActivity = {
  id: number
  /** Known kinds are listed in activityText(); unknown future kinds still render. */
  kind: string
  actorId: string | null
  actorName: string | null
  /** The member an event is about (e.g. who became admin), if any. */
  subjectId: string | null
  subjectName: string | null
  details: Record<string, unknown>
  at: string
}

const activitySchema = z
  .object({
    id: z.number(),
    kind: z.string(),
    actor_id: z.string().nullable(),
    actor_name: z.string().nullable(),
    subject_name: z.string().nullable(),
    details: z.record(z.string(), z.unknown()).nullable(),
    created_at: z.string(),
  })
  .transform(
    (a): GroupActivity => ({
      id: a.id,
      kind: a.kind,
      actorId: a.actor_id,
      actorName: a.actor_name,
      subjectId: typeof a.details?.user_id === 'string' ? a.details.user_id : null,
      subjectName: a.subject_name,
      details: a.details ?? {},
      at: a.created_at,
    }),
  )

export type Group = {
  id: string
  name: string
  emoji: string
  theme: GroupTheme
  description: string | null
  status: GroupStatus
  archivedAt: string | null
  createdBy: string | null
  createdAt: string
  updatedAt: string
  myRole: GroupRole
  joinedAt: string
  memberCount: number
  /** Integer paise. Positive: the user gets money back. Negative: the user owes. */
  myBalancePaise: number
  lastActivity: GroupActivity | null
}

const groupSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    emoji: z.string(),
    theme: groupThemeSchema.catch('lavender'),
    description: z.string().nullable(),
    status: z.enum(['active', 'archived']),
    archived_at: z.string().nullable(),
    created_by: z.string().nullable(),
    created_at: z.string(),
    updated_at: z.string(),
    my_role: z.enum(['admin', 'member']),
    joined_at: z.string(),
    member_count: z.number().int(),
    my_balance_paise: z.number().int(),
    last_activity: activitySchema.nullable(),
  })
  .transform(
    (g): Group => ({
      id: g.id,
      name: g.name,
      emoji: g.emoji,
      theme: g.theme,
      description: g.description,
      status: g.status,
      archivedAt: g.archived_at,
      createdBy: g.created_by,
      createdAt: g.created_at,
      updatedAt: g.updated_at,
      myRole: g.my_role,
      joinedAt: g.joined_at,
      memberCount: g.member_count,
      myBalancePaise: g.my_balance_paise,
      lastActivity: g.last_activity,
    }),
  )

export type GroupMember = {
  userId: string
  name: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  role: GroupRole
  joinedAt: string
}

const memberSchema = z
  .object({
    user_id: z.string(),
    full_name: z.string().nullable(),
    avatar_emoji: z.string().nullable(),
    avatar_url: z.string().nullable(),
    role: z.enum(['admin', 'member']),
    joined_at: z.string(),
  })
  .transform(
    (m): GroupMember => ({
      userId: m.user_id,
      name: m.full_name,
      avatarEmoji: m.avatar_emoji,
      avatarUrl: m.avatar_url,
      role: m.role,
      joinedAt: m.joined_at,
    }),
  )

export function isUuid(value: string | undefined): value is string {
  return !!value && z.uuid().safeParse(value).success
}

/* ---------- Errors ---------- */

export type GroupAction = 'load' | 'create' | 'update' | 'archive' | 'restore' | 'leave' | 'delete'

/** A failure with a message that is safe and helpful to show as-is. */
export class GroupActionError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message)
    this.name = 'GroupActionError'
  }
}

type DbError = { code?: string; message?: string } | null | undefined

const FALLBACK: Record<GroupAction, string> = {
  load: "We couldn't load your groups. Please try again.",
  create: "We couldn't create the group. Please try again.",
  update: "We couldn't save your changes. Please try again.",
  archive: "We couldn't archive the group. Please try again.",
  restore: "We couldn't restore the group. Please try again.",
  leave: "We couldn't take you out of the group. Please try again.",
  delete: "We couldn't delete the group. Please try again.",
}

/** Maps a Supabase/PostgREST error (see the error codes in the groups migration) to a message. */
export function describeGroupError(error: DbError, action: GroupAction): GroupActionError {
  const code = error?.code ?? null
  const message = (() => {
    if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error?.message ?? '')) {
      return 'Your session has ended. Please sign in again.'
    }
    switch (code) {
      case '42501':
        return action === 'create'
          ? "You can't create groups right now. Make sure you're signed in and your profile is set up."
          : "Only this group's admins can do that, or you're no longer a member."
      case '23514':
        return 'Some details were not accepted. Please check them and try again.'
      case 'PKY01':
        return action === 'leave'
          ? 'You still have an unsettled balance in this group. Settle up before leaving.'
          : 'This group still has unsettled balances. Settle up before deleting it.'
      case 'PKY02':
        return "You're the only member of this group, so you can't leave it. Archive or delete it instead."
      case 'PKY03':
        return 'This group is archived. Restore it to make changes.'
      default:
        return FALLBACK[action]
    }
  })()
  return new GroupActionError(message, code)
}

/* ---------- Supabase calls ---------- */

export async function listMyGroups(client: PockyClient, signal?: AbortSignal): Promise<Group[]> {
  let query = client.rpc('list_my_groups')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  const parsed = z.array(groupSchema).safeParse(data)
  if (!parsed.success) throw new GroupActionError('Your groups came back in an unexpected shape. Please try again.')
  return parsed.data
}

/** One of the user's groups, or null if it doesn't exist or they aren't a member. */
export async function fetchGroup(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<Group | null> {
  if (!isUuid(groupId)) return null
  let query = client.rpc('list_my_groups').eq('id', groupId)
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query.maybeSingle()
  if (error) throw describeGroupError(error, 'load')
  if (!data) return null
  const parsed = groupSchema.safeParse(data)
  if (!parsed.success) throw new GroupActionError('This group came back in an unexpected shape. Please try again.')
  return parsed.data
}

export async function fetchGroupMembers(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<GroupMember[]> {
  let query = client.rpc('get_group_members', { p_group_id: groupId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(memberSchema).parse(data)
}

export async function fetchGroupActivity(
  client: PockyClient,
  groupId: string,
  { limit = 20, signal }: { limit?: number; signal?: AbortSignal } = {},
): Promise<GroupActivity[]> {
  let query = client.rpc('get_group_activity', { p_group_id: groupId, p_limit: limit })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(activitySchema).parse(data)
}

/**
 * Creates a group with the signed-in user as admin and returns its id. `requestId` makes the call
 * idempotent: repeating it (double click, retry after a lost response) returns the same group.
 */
export async function createGroup(client: PockyClient, values: GroupFormValues, requestId: string): Promise<string> {
  const { data, error } = await client.rpc('create_group', {
    p_name: values.name,
    p_emoji: values.emoji,
    p_theme: values.theme,
    p_request_id: requestId,
    ...(values.description ? { p_description: values.description } : {}),
  })
  if (error || typeof data !== 'string') throw describeGroupError(error, 'create')
  return data
}

export type GroupPatch = Partial<GroupFormValues>

/** Saves the given fields (admins only; enforced by RLS and column grants). */
export async function updateGroup(client: PockyClient, groupId: string, patch: GroupPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return
  const { data, error } = await client.from('groups').update(patch).eq('id', groupId).select('id')
  if (error) throw describeGroupError(error, 'update')
  // RLS hides the row from non-admins, so "no rows updated" means "not allowed".
  if (!data || data.length === 0) throw describeGroupError({ code: '42501' }, 'update')
}

/** The fields of `next` that differ from the group as it is. */
export function groupChanges(group: Pick<Group, 'name' | 'emoji' | 'theme' | 'description'>, next: GroupFormValues): GroupPatch {
  const patch: GroupPatch = {}
  if (next.name !== group.name) patch.name = next.name
  if (next.emoji !== group.emoji) patch.emoji = next.emoji
  if (next.theme !== group.theme) patch.theme = next.theme
  if (next.description !== group.description) patch.description = next.description
  return patch
}

export async function setGroupArchived(client: PockyClient, groupId: string, archived: boolean): Promise<void> {
  const { error } = await client.rpc('set_group_archived', { p_group_id: groupId, p_archived: archived })
  if (error) throw describeGroupError(error, archived ? 'archive' : 'restore')
}

export async function leaveGroup(client: PockyClient, groupId: string): Promise<void> {
  const { error } = await client.rpc('leave_group', { p_group_id: groupId })
  if (error) throw describeGroupError(error, 'leave')
}

export async function deleteGroup(client: PockyClient, groupId: string): Promise<void> {
  const { error } = await client.rpc('delete_group', { p_group_id: groupId })
  if (error) throw describeGroupError(error, 'delete')
}

/* ---------- Display ---------- */

/** "You created the group", "Priya renamed the group to “Goa 2026”", "Rahul is now an admin". */
export function activityText(activity: GroupActivity, myUserId: string | null): string {
  const who = activity.actorId && activity.actorId === myUserId ? 'You' : (activity.actorName ?? 'Someone')
  const to = typeof activity.details.to === 'string' ? activity.details.to : null
  switch (activity.kind) {
    case 'group_created':
      return `${who} created the group`
    case 'group_renamed':
      return to ? `${who} renamed the group to “${to}”` : `${who} renamed the group`
    case 'emoji_changed':
      return to ? `${who} changed the icon to ${to}` : `${who} changed the icon`
    case 'theme_changed': {
      const theme = to && to in GROUP_THEMES ? GROUP_THEMES[to as GroupTheme].label.toLowerCase() : null
      return theme ? `${who} changed the colour to ${theme}` : `${who} changed the colour`
    }
    case 'description_changed':
      return `${who} updated the description`
    case 'group_archived':
      return `${who} archived the group`
    case 'group_restored':
      return `${who} restored the group`
    case 'member_joined':
      return `${who} joined the group`
    case 'member_left':
      return `${who} left the group`
    case 'admin_assigned':
      if (activity.subjectId && activity.subjectId === myUserId) return 'You are now an admin'
      return `${activity.subjectName ?? 'A member'} is now an admin`
    default:
      return `${who} updated the group`
  }
}

export function memberCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'member' : 'members'}`
}

export type GroupStatusFilter = 'active' | 'archived' | 'all'
export type GroupSort = 'recent' | 'name'

/** Search (name and description, case- and accent-insensitive), status filter and sort. */
export function filterGroups(groups: Group[], { query, status, sort }: { query: string; status: GroupStatusFilter; sort: GroupSort }): Group[] {
  const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('en-IN')
  const terms = fold(query).split(/\s+/).filter(Boolean)
  const matches = groups.filter((g) => {
    if (status !== 'all' && g.status !== status) return false
    if (!terms.length) return true
    const haystack = fold(`${g.name} ${g.description ?? ''}`)
    return terms.every((t) => haystack.includes(t))
  })
  const lastAt = (g: Group) => Date.parse(g.lastActivity?.at ?? g.createdAt)
  return matches.sort((a, b) =>
    sort === 'name'
      ? a.name.localeCompare(b.name, 'en-IN', { sensitivity: 'base' }) || a.id.localeCompare(b.id)
      : lastAt(b) - lastAt(a) || a.id.localeCompare(b.id),
  )
}
