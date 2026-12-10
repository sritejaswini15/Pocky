import { z } from 'zod'
import { formatPaise } from './money'
import { formatPhoneForDisplay } from './phone'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Groups: options, validation, Supabase calls and display helpers.
 * The database is the authority (constraints, RLS and guards in supabase/migrations/…_create_groups.sql
 * and …_group_members_and_invitations.sql);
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
/** active: in the group · pending: invited by phone, not on Pocky yet · left · removed */
export type MemberStatus = 'active' | 'pending' | 'left' | 'removed'

/** Something in a group's activity feed: a message, a money event or a change to the group. */
export type GroupActivity = {
  id: number
  /** Known kinds are listed in activityText(); unknown future kinds still render. */
  kind: string
  actorId: string | null
  actorName: string | null
  actorAvatarEmoji: string | null
  actorAvatarUrl: string | null
  /** The member an event is about (e.g. who became admin, who was paid), if any. */
  subjectId: string | null
  subjectName: string | null
  details: Record<string, unknown>
  /** A message's text (kind 'message'); null otherwise. */
  body: string | null
  at: string
}

const activitySchema = z
  .object({
    id: z.number(),
    kind: z.string(),
    actor_id: z.string().nullable(),
    actor_name: z.string().nullable(),
    actor_avatar_emoji: z.string().nullable().optional(),
    actor_avatar_url: z.string().nullable().optional(),
    subject_name: z.string().nullable(),
    details: z.record(z.string(), z.unknown()).nullable(),
    body: z.string().nullable().optional(),
    created_at: z.string(),
  })
  .transform(
    (a): GroupActivity => ({
      id: a.id,
      kind: a.kind,
      actorId: a.actor_id,
      actorName: a.actor_name,
      actorAvatarEmoji: a.actor_avatar_emoji ?? null,
      actorAvatarUrl: a.actor_avatar_url ?? null,
      subjectId: typeof a.details?.user_id === 'string' ? a.details.user_id : null,
      subjectName: a.subject_name,
      details: a.details ?? {},
      body: a.body ?? null,
      at: a.created_at,
    }),
  )

/** Feed kinds about money, shown as cards. Written by the expense, approval and settlement phases. */
export const MONEY_ACTIVITY_KINDS = [
  'expense_created',
  'expense_approved',
  'expense_disputed',
  'expense_revised',
  'payment_recorded',
  'settlement_completed',
  'expense_refunded',
  'settlement_round_finalized',
  'settlement_round_carried_forward',
  'settlement_round_settled',
] as const
export type MoneyActivityKind = (typeof MONEY_ACTIVITY_KINDS)[number]

export function isMoneyActivity(activity: Pick<GroupActivity, 'kind'>): activity is GroupActivity & { kind: MoneyActivityKind } {
  return (MONEY_ACTIVITY_KINDS as readonly string[]).includes(activity.kind)
}

/** A money event's amount in paise, if it has a valid one. */
export function activityAmount(activity: Pick<GroupActivity, 'details'>): number | null {
  const amount = activity.details.amount_paise
  return typeof amount === 'number' && Number.isSafeInteger(amount) && amount > 0 ? amount : null
}

/** A money event's title (e.g. the expense's description), if any. */
export function activityTitle(activity: Pick<GroupActivity, 'details'> & Partial<Pick<GroupActivity, 'kind'>>): string | null {
  const title = activity.details.title
  if (typeof title === 'string' && title.trim()) return title.trim()
  // A settlement round is named by its number.
  const number = activity.details.number
  return activity.kind?.startsWith('settlement_round_') && typeof number === 'number' ? `Round ${number}` : null
}

const PAID_HOW: Record<string, string> = { upi: ' by UPI', cash: ' in cash', bank_transfer: ' by bank transfer' }

/* ---------- Messages ---------- */

export const MESSAGE_MAX = 1000

/** Tidies a message like the database does (private.clean_message); empty → ''. */
export function normalizeMessage(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .replace(/ +\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \n]+|[ \n]+$/g, '')
}

/** Characters as the database counts them (code points, not UTF-16 units). */
export function messageLength(text: string): number {
  return [...text].length
}

/** The group's shareable invite link (anyone with it can join until it expires). */
export type GroupInviteLink = { token: string; expiresAt: string; createdAt: string | null; createdByName: string | null }

const groupInviteLinkSchema = z
  .object({ token: z.string(), expires_at: z.string(), created_at: z.string().nullable().optional(), created_by_name: z.string().nullable().optional() })
  .transform(
    (l): GroupInviteLink => ({ token: l.token, expiresAt: l.expires_at, createdAt: l.created_at ?? null, createdByName: l.created_by_name ?? null }),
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
  /** Invitations sent to numbers that haven't joined yet. */
  pendingCount: number
  /** Group setting: every member may add people (otherwise admins only). */
  membersCanAdd: boolean
  /** Whether the signed-in user may add people right now. */
  canAddMembers: boolean
  /** Integer paise. Positive: the user gets money back. Negative: the user owes. */
  myBalancePaise: number
  /** What the group's expenses add up to, in paise. */
  totalSpentPaise: number
  /** What the user has paid for the group's expenses, in paise. */
  myPaidPaise: number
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
    members_can_add: z.boolean(),
    my_role: z.enum(['admin', 'member']),
    joined_at: z.string(),
    member_count: z.number().int(),
    pending_count: z.number().int(),
    can_add_members: z.boolean(),
    my_balance_paise: z.number().int(),
    total_spent_paise: z.number().int(),
    my_paid_paise: z.number().int(),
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
      pendingCount: g.pending_count,
      membersCanAdd: g.members_can_add,
      canAddMembers: g.can_add_members,
      myBalancePaise: g.my_balance_paise,
      totalSpentPaise: g.total_spent_paise,
      myPaidPaise: g.my_paid_paise,
      lastActivity: g.last_activity,
    }),
  )

/** Someone in a group's member list: a member, a pending invitation, or a former member. */
export type GroupMember = {
  /** The membership's id (used to manage it). */
  memberId: string
  /** Null for a pending invitation (no Pocky account attached yet). */
  userId: string | null
  /** Profile name, or the name the inviter typed for a pending invitation. */
  name: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  role: GroupRole
  status: MemberStatus
  joinedAt: string | null
  addedAt: string
  leftAt: string | null
  addedBy: string | null
  addedByName: string | null
  /** Full number, only where the database allows it (your own; a pending number for admins and its inviter). */
  phone: string | null
  phoneLast4: string | null
  inviteExpiresAt: string | null
}

const memberSchema = z
  .object({
    member_id: z.string(),
    user_id: z.string().nullable(),
    full_name: z.string().nullable(),
    avatar_emoji: z.string().nullable(),
    avatar_url: z.string().nullable(),
    role: z.enum(['admin', 'member']),
    status: z.enum(['active', 'pending', 'left', 'removed']),
    joined_at: z.string().nullable(),
    added_at: z.string(),
    left_at: z.string().nullable(),
    added_by: z.string().nullable(),
    added_by_name: z.string().nullable(),
    phone: z.string().nullable(),
    phone_last4: z.string().nullable(),
    invite_expires_at: z.string().nullable(),
  })
  .transform(
    (m): GroupMember => ({
      memberId: m.member_id,
      userId: m.user_id,
      name: m.full_name,
      avatarEmoji: m.avatar_emoji,
      avatarUrl: m.avatar_url,
      role: m.role,
      status: m.status,
      joinedAt: m.joined_at,
      addedAt: m.added_at,
      leftAt: m.left_at,
      addedBy: m.added_by,
      addedByName: m.added_by_name,
      phone: m.phone,
      phoneLast4: m.phone_last4,
      inviteExpiresAt: m.invite_expires_at,
    }),
  )

/** A Pocky user you share another group with, offered when adding people. */
export type MemberSuggestion = {
  userId: string
  name: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  phoneLast4: string | null
  sharedGroups: number
}

const suggestionSchema = z
  .object({
    user_id: z.string(),
    full_name: z.string().nullable(),
    avatar_emoji: z.string().nullable(),
    avatar_url: z.string().nullable(),
    phone_last4: z.string().nullable(),
    shared_groups: z.number().int(),
  })
  .transform(
    (s): MemberSuggestion => ({
      userId: s.user_id,
      name: s.full_name,
      avatarEmoji: s.avatar_emoji,
      avatarUrl: s.avatar_url,
      phoneLast4: s.phone_last4,
      sharedGroups: s.shared_groups,
    }),
  )

/** A new invitation link's secret, returned once when it's created. */
export type InviteLink = { token: string; expiresAt: string }

/** What an invitation link is for, shown on the join page (before or after signing in). */
export type InvitePreview = {
  groupId: string
  groupName: string
  groupEmoji: string
  groupTheme: GroupTheme
  invitedName: string | null
  inviterName: string | null
  memberCount: number
  /** joined: you're in the group · used: someone else accepted it */
  status: 'pending' | 'joined' | 'used' | 'expired' | 'cancelled'
  expiresAt: string | null
}

const invitePreviewSchema = z
  .object({
    group_id: z.string(),
    group_name: z.string(),
    group_emoji: z.string(),
    group_theme: groupThemeSchema.catch('lavender'),
    invited_name: z.string().nullable(),
    inviter_name: z.string().nullable(),
    member_count: z.number().int(),
    invite_status: z.enum(['pending', 'joined', 'used', 'expired', 'cancelled']),
    expires_at: z.string().nullable(),
  })
  .transform(
    (i): InvitePreview => ({
      groupId: i.group_id,
      groupName: i.group_name,
      groupEmoji: i.group_emoji,
      groupTheme: i.group_theme,
      invitedName: i.invited_name,
      inviterName: i.inviter_name,
      memberCount: i.member_count,
      status: i.invite_status,
      expiresAt: i.expires_at,
    }),
  )

export function isUuid(value: string | undefined): value is string {
  return !!value && z.uuid().safeParse(value).success
}

/* ---------- Errors ---------- */

export type GroupAction =
  | 'load'
  | 'create'
  | 'update'
  | 'archive'
  | 'restore'
  | 'leave'
  | 'delete'
  | 'add-member'
  | 'invite'
  | 'remove-member'
  | 'cancel-invite'
  | 'change-role'
  | 'join'
  | 'post'
  | 'link'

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
  'add-member': "We couldn't add them. Please try again.",
  invite: "We couldn't create a new invitation link. Please try again.",
  'remove-member': "We couldn't remove them. Please try again.",
  'cancel-invite': "We couldn't cancel the invitation. Please try again.",
  'change-role': "We couldn't change their role. Please try again.",
  join: "We couldn't open this invitation. Please try again.",
  post: "We couldn't send your message. Please try again.",
  link: "We couldn't update the invite link. Please try again.",
}

const NOT_ALLOWED: Partial<Record<GroupAction, string>> = {
  create: "You can't create groups right now. Make sure you're signed in and your profile is set up.",
  'add-member': "You can't add people to this group. Ask one of its admins.",
  invite: "You can't invite people to this group. Ask one of its admins.",
  'remove-member': "Only this group's admins can remove members.",
  'cancel-invite': 'Only admins, or whoever sent the invitation, can cancel it.',
  'change-role': "Only this group's admins can change roles.",
  join: 'Sign in and finish setting up your profile to join this group.',
  post: "You can't post in this group. You may no longer be a member.",
  link: "You can't change this group's invite link. Ask one of its admins.",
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
        return NOT_ALLOWED[action] ?? "Only this group's admins can do that, or you're no longer a member."
      case '23514':
        return 'Some details were not accepted. Please check them and try again.'
      case '22023':
        return action === 'add-member'
          ? 'Enter a valid mobile number with its country code.'
          : action === 'change-role'
            ? 'Only current members can be given a role.'
            : action === 'post'
              ? `Write a message of up to ${MESSAGE_MAX} characters.`
              : FALLBACK[action]
      case 'PKY01':
        return action === 'leave'
          ? 'You still have an unsettled balance in this group. Settle up before leaving.'
          : action === 'remove-member'
            ? 'They still have an unsettled balance in this group. Settle up before removing them.'
            : 'This group still has unsettled balances. Settle up before deleting it.'
      case 'PKY02':
        return "You're the only member of this group, so you can't leave it. Archive or delete it instead."
      case 'PKY03':
        return 'This group is archived. Restore it to make changes.'
      case 'PKY04':
        return 'This group is full. It can have up to 100 members and invitations.'
      case 'PKY05':
        return "You've added a lot of people in the last hour. Please try again a little later."
      case 'PKY06':
        return "They're already in this group, or that number has already been invited."
      case 'PKY07':
        return 'To remove yourself, leave the group instead.'
      case 'PKY08':
        return 'A group needs at least one admin. Make someone else an admin first.'
      case 'PKY09':
        return action === 'join'
          ? "This invitation isn't valid any more. Ask whoever invited you for a new link."
          : 'This invitation is no longer open.'
      case 'PKY10':
        return 'This invitation has expired. Ask whoever invited you for a new link.'
      case 'PKY11':
        return 'This invitation has already been used. Ask whoever invited you for a new link.'
      case 'PKY12':
        return "You're sending messages quickly. Wait a moment and try again."
      case 'PKY13':
        return 'You were removed from this group, so this link no longer works for you. Ask an admin to add you back.'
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

/** A page of the feed, newest first; `before` (an activity id) asks for the page before it. */
export async function fetchGroupActivity(
  client: PockyClient,
  groupId: string,
  { limit = 30, before, signal }: { limit?: number; before?: number; signal?: AbortSignal } = {},
): Promise<GroupActivity[]> {
  let query = client.rpc('get_group_activity', { p_group_id: groupId, p_limit: limit, ...(before !== undefined ? { p_before: before } : {}) })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(activitySchema).parse(data)
}

/**
 * Posts a message and returns its activity id. `requestId` makes it safe to retry: sending the
 * same request again returns the same message.
 */
export async function postGroupMessage(client: PockyClient, groupId: string, body: string, requestId: string): Promise<number> {
  const { data, error } = await client.rpc('post_group_message', { p_group_id: groupId, p_body: body, p_request_id: requestId })
  if (error) throw describeGroupError(error, 'post')
  return z.number().parse(data)
}

/** The group's working invite link, or null if there is none (or you may not share it). */
export async function fetchGroupInviteLink(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<GroupInviteLink | null> {
  let query = client.rpc('get_group_invite_link', { p_group_id: groupId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query.maybeSingle()
  if (error) throw describeGroupError(error, 'load')
  return data ? groupInviteLinkSchema.parse(data) : null
}

/** Returns the group's link, creating one if needed; `reset` replaces a working one (admins). */
export async function createGroupInviteLink(client: PockyClient, groupId: string, { reset = false } = {}): Promise<GroupInviteLink> {
  const { data, error } = await client.rpc('create_group_invite_link', { p_group_id: groupId, p_reset: reset }).maybeSingle()
  if (error) throw describeGroupError(error, 'link')
  if (!data) throw new GroupActionError(FALLBACK.link)
  return groupInviteLinkSchema.parse(data)
}

export async function disableGroupInviteLink(client: PockyClient, groupId: string): Promise<void> {
  const { error } = await client.rpc('disable_group_invite_link', { p_group_id: groupId })
  if (error) throw describeGroupError(error, 'link')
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

export type GroupPatch = Partial<GroupFormValues> & { members_can_add?: boolean }

/** Saves the given fields (admins only; enforced by RLS and column grants). */
export async function updateGroup(client: PockyClient, groupId: string, patch: GroupPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return
  const { data, error } = await client.from('groups').update(patch).eq('id', groupId).select('id')
  if (error) throw describeGroupError(error, 'update')
  // RLS hides the row from non-admins, so "no rows updated" means "not allowed".
  if (!data || data.length === 0) throw describeGroupError({ code: '42501' }, 'update')
}

/** The fields of `next` that differ from the group as it is. */
export function groupChanges(group: Pick<Group, 'name' | 'emoji' | 'theme' | 'description'>, next: GroupFormValues): Partial<GroupFormValues> {
  const patch: Partial<GroupFormValues> = {}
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

/* ---------- Members and invitations ---------- */

export type AddByPhoneResult =
  | { status: 'active'; memberId: string }
  | { status: 'pending'; memberId: string; invite: InviteLink }

const addByPhoneSchema = z.object({
  member_id: z.string(),
  member_status: z.enum(['active', 'pending']),
  invite_token: z.string().nullable(),
  invite_expires_at: z.string().nullable(),
})

/**
 * Adds someone by their E.164 number. A Pocky user with that verified number joins straight away;
 * anyone else gets a pending membership and an invitation link (returned only this once).
 */
export async function addMemberByPhone(client: PockyClient, groupId: string, phone: string, name?: string | null): Promise<AddByPhoneResult> {
  const { data, error } = await client
    .rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: phone, ...(name ? { p_name: name } : {}) })
    .maybeSingle()
  if (error) throw describeGroupError(error, 'add-member')
  const parsed = addByPhoneSchema.safeParse(data)
  if (!parsed.success) throw describeGroupError(null, 'add-member')
  const r = parsed.data
  if (r.member_status === 'active') return { status: 'active', memberId: r.member_id }
  if (!r.invite_token || !r.invite_expires_at) throw describeGroupError(null, 'add-member')
  return { status: 'pending', memberId: r.member_id, invite: { token: r.invite_token, expiresAt: r.invite_expires_at } }
}

/** Adds a Pocky user you already share a group with. */
export async function addMemberByUser(client: PockyClient, groupId: string, userId: string): Promise<void> {
  const { error } = await client.rpc('add_group_member_by_user', { p_group_id: groupId, p_user_id: userId })
  if (error) throw describeGroupError(error, 'add-member')
}

/** People you share other groups with who aren't in this one. */
export async function suggestMembers(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<MemberSuggestion[]> {
  let query = client.rpc('suggest_group_members', { p_group_id: groupId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(suggestionSchema).parse(data)
}

/** "Invite again": a fresh 7-day link for a pending invitation. The previous link stops working. */
export async function resendInvite(client: PockyClient, memberId: string): Promise<InviteLink> {
  const { data, error } = await client.rpc('resend_group_invite', { p_member_id: memberId }).maybeSingle()
  if (error) throw describeGroupError(error, 'invite')
  const parsed = z.object({ invite_token: z.string(), invite_expires_at: z.string() }).safeParse(data)
  if (!parsed.success) throw describeGroupError(null, 'invite')
  return { token: parsed.data.invite_token, expiresAt: parsed.data.invite_expires_at }
}

/** Removes a member (admins) or cancels a pending invitation (admins, or whoever sent it). */
export async function removeMember(client: PockyClient, memberId: string, { pending = false } = {}): Promise<void> {
  const { error } = await client.rpc('remove_group_member', { p_member_id: memberId })
  if (error) throw describeGroupError(error, pending ? 'cancel-invite' : 'remove-member')
}

export async function setMemberRole(client: PockyClient, memberId: string, role: GroupRole): Promise<void> {
  const { error } = await client.rpc('set_group_member_role', { p_member_id: memberId, p_role: role })
  if (error) throw describeGroupError(error, 'change-role')
}

/** What an invitation link is for, or null if the token is unknown (or was replaced). */
export async function fetchInvite(client: PockyClient, token: string, signal?: AbortSignal): Promise<InvitePreview | null> {
  let query = client.rpc('get_group_invite', { p_token: token })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query.maybeSingle()
  if (error) throw describeGroupError(error, 'join')
  if (!data) return null
  const parsed = invitePreviewSchema.safeParse(data)
  if (!parsed.success) throw describeGroupError(null, 'join')
  return parsed.data
}

/** Joins the group an invitation link is for and returns its id. */
export async function acceptInvite(client: PockyClient, token: string): Promise<string> {
  const { data, error } = await client.rpc('accept_group_invite', { p_token: token })
  if (error || typeof data !== 'string') throw describeGroupError(error, 'join')
  return data
}

/* ---------- Display ---------- */

/** An expense waiting for answers (Phase 8): not in any balance yet. */
function waitingText(status: unknown): string {
  return status === 'pending' ? ', waiting for approval' : status === 'disputed' ? ', disputed' : ''
}

/** "You created the group", "Priya renamed the group to “Goa 2026”", "Rahul is now an admin". */
export function activityText(activity: GroupActivity, myUserId: string | null): string {
  const who = activity.actorId && activity.actorId === myUserId ? 'You' : (activity.actorName ?? 'Someone')
  const to = typeof activity.details.to === 'string' ? activity.details.to : null
  const isMe = !!activity.subjectId && activity.subjectId === myUserId
  const whom = isMe ? 'you' : (activity.subjectName ?? 'a member')
  /** A pending invitee: the name the inviter typed, or a masked number. */
  const invitee = typeof activity.details.name === 'string' ? activity.details.name : 'someone'
  const amount = activityAmount(activity)
  const money = amount === null ? '' : ` ${formatPaise(amount)}`
  const title = activityTitle(activity)
  const forTitle = title ? ` for “${title}”` : ''
  switch (activity.kind) {
    case 'message':
      return activity.body ? `${who}: ${activity.body}` : `${who} sent a message`
    case 'expense_created':
      return `${who} added an expense${money ? ` of${money}` : ''}${forTitle}${waitingText(activity.details.status)}`
    case 'expense_approved':
      // The last answer needed approves it (Phase 8): everyone in it has agreed.
      if (activity.details.corrected === true) return `${who} approved the correction${title ? ` of “${title}”` : ''}${money ? `, now${money}` : ''}`
      return `${who} approved an expense${money ? ` of${money}` : ''}${forTitle}`
    case 'expense_disputed': {
      // Someone invited answers through a share link: no account, so their name is in the details.
      const by = activity.actorId ? who : typeof activity.details.name === 'string' ? activity.details.name : who
      const how = activity.details.via === 'link' ? ' (through a share link)' : ''
      if (activity.details.correction === true) return `${by} asked for a correction to an expense${money ? ` of${money}` : ''}${forTitle}${how}`
      return `${by} disputed an expense${money ? ` of${money}` : ''}${forTitle}${how}`
    }
    case 'expense_revised': {
      const version = typeof activity.details.version === 'number' ? ` (version ${activity.details.version})` : ''
      return `${who} corrected an expense${title ? ` “${title}”` : ''}${version}${money ? `: now${money}` : ''}${waitingText(activity.details.status)}`
    }
    case 'payment_recorded': {
      if (!(activity.subjectId || activity.subjectName)) return `${who} recorded a payment${money ? ` of${money}` : ''}`
      const waiting = activity.details.status === 'pending' ? ', waiting to be confirmed' : ''
      const how = typeof activity.details.method === 'string' ? (PAID_HOW[activity.details.method] ?? '') : ''
      // Recorded by whoever was paid: the other person (the subject) paid them.
      if (activity.details.direction === 'received') return `${isMe ? 'You' : whom} paid ${who === 'You' ? 'you' : who}${money}${how}${waiting}`
      return `${who} paid ${whom}${money}${how}${waiting}`
    }
    case 'settlement_round_finalized': {
      const count = typeof activity.details.payment_count === 'number' ? activity.details.payment_count : null
      return `${who} finalized the group's expenses${money ? `:${money} to settle` : ''}${count ? ` in ${count} ${count === 1 ? 'payment' : 'payments'}` : ''}`
    }
    case 'settlement_round_carried_forward':
      // Saved carried forward straight away when finalizing (with its payments), or an open round carried forward.
      if (typeof activity.details.payment_count === 'number') return `${who} saved the balances and carried them forward${money ? ` (${money.trim()})` : ''}`
      return `${who} carried the round forward${money ? `:${money} still to settle` : ''}`
    case 'settlement_round_settled':
      return `Everyone has paid: the round is settled${money ? ` (${money.trim()})` : ''}`
    case 'settlement_completed':
      if (typeof activity.details.settlement_id === 'string' && (activity.subjectId || activity.subjectName)) {
        return `${who} confirmed ${isMe ? 'your' : `${whom}'s`} payment${money ? ` of${money}` : ''}`
      }
      return activity.subjectId || activity.subjectName ? `${who} settled up with ${whom}${money ? ` (${money.trim()})` : ''}` : `${who} settled up${money ? ` (${money.trim()})` : ''}`
    case 'expense_refunded':
      return `${who} recorded${money || ' a refund'} back${title ? ` on “${title}”` : ''}${activity.subjectId || activity.subjectName ? `, received by ${whom}` : ''}`
    case 'invite_link_created':
      return activity.details.reset === true ? `${who} reset the invite link` : `${who} created an invite link`
    case 'invite_link_disabled':
      return activity.details.automatic === true ? 'The invite link was turned off' : `${who} turned off the invite link`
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
      return activity.details.via === 'link' ? `${who} joined with the invite link` : `${who} joined the group`
    case 'member_left':
      return `${who} left the group`
    case 'admin_assigned':
      if (isMe) return 'You are now an admin'
      return `${activity.subjectName ?? 'A member'} is now an admin`
    case 'member_added':
      return `${who} added ${whom}`
    case 'member_invited':
      return `${who} invited ${invitee}`
    case 'invitation_cancelled':
      return `${who} cancelled the invitation for ${invitee}`
    case 'member_removed':
      return `${who} removed ${whom}`
    case 'role_changed': {
      const admin = activity.details.role === 'admin'
      if (activity.subjectId && activity.subjectId === activity.actorId) return admin ? `${who} became an admin` : `${who} stepped down as admin`
      return admin ? `${who} made ${whom} an admin` : `${who} made ${whom} a member`
    }
    case 'permissions_changed':
      return activity.details.members_can_add === false
        ? `${who} let only admins add people`
        : `${who} let every member add people`
    default:
      return `${who} updated the group`
  }
}

export function memberCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'member' : 'members'}`
}

/** "3 members · 1 invited" */
export function membersSummary(group: Pick<Group, 'memberCount' | 'pendingCount'>): string {
  return group.pendingCount > 0 ? `${memberCountLabel(group.memberCount)} · ${group.pendingCount} invited` : memberCountLabel(group.memberCount)
}

/** "•••• 3210" for a number we may only show the end of. */
export function maskedPhone(last4: string | null): string | null {
  return last4 ? `•••• ${last4}` : null
}

/** How to refer to someone in the member list: their name, else their number (full or masked). */
export function memberDisplayName(member: Pick<GroupMember, 'name' | 'phone' | 'phoneLast4'>): string {
  return member.name ?? (member.phone ? formatPhoneForDisplay(member.phone) : (maskedPhone(member.phoneLast4) ?? 'Pocky member'))
}

/** "Link expires in 7 days", "Link expires in 5 hours", "Link expired". */
export function inviteExpiryLabel(expiresAt: string | null, now: number = Date.now()): string {
  if (!expiresAt) return 'Waiting to join'
  const ms = Date.parse(expiresAt) - now
  if (ms <= 0) return 'Link expired'
  if (ms < 3_600_000) return 'Link expires within an hour'
  if (ms < 86_400_000) {
    const hours = Math.round(ms / 3_600_000)
    return `Link expires in ${hours} ${hours === 1 ? 'hour' : 'hours'}`
  }
  const days = Math.round(ms / 86_400_000)
  return `Link expires in ${days} ${days === 1 ? 'day' : 'days'}`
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
