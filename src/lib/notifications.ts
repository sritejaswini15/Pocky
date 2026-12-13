import { z } from 'zod'
import {
  describeNotification,
  isNotificationKind,
  NOTIFICATION_KINDS,
  NOTIFICATION_TOPICS,
  type NotificationKind,
} from '../../supabase/functions/_shared/notification-text'
import { readFunctionError } from './expenses'
import { GroupActionError } from './groups'
import type { PockyClient } from './supabase'

/**
 * Notifications (Phase 12): what happened that concerns you, written by the database (group
 * activity, budgets, settlement reminders: see supabase/migrations/20261230120000_notifications.sql),
 * read and marked read here. Their text comes from supabase/functions/_shared/notification-text.ts,
 * which the push messages use too.
 */

export { describeNotification, NOTIFICATION_KINDS, NOTIFICATION_TOPICS, type NotificationKind }

export type AppNotification = {
  id: string
  kind: NotificationKind
  groupId: string | null
  data: Record<string, unknown>
  /** Where it leads in the app: always a path under /app. */
  link: string
  createdAt: string
  readAt: string | null
  title: string
  body: string
}

export type NotificationPage = { unread: number; notifications: AppNotification[]; hasMore: boolean }

export type NotificationPreference = { kind: NotificationKind; enabled: boolean; push: boolean }

export type PushDevice = { id: string; label: string | null; createdAt: string; lastSeenAt: string }

export type NotificationSettings = { pushAvailable: boolean; kinds: NotificationPreference[]; devices: PushDevice[] }

/** Only paths inside the app: a notification never sends you anywhere else. */
export function safeLink(link: string): string {
  return /^\/app(\/[A-Za-z0-9/_?=&.-]*)?$/.test(link) && !link.includes('//') && !link.includes('..') ? link : '/app/notifications'
}

const notificationSchema = z.object({
  id: z.string(),
  kind: z.string(),
  group_id: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
  link: z.string(),
  created_at: z.string(),
  read_at: z.string().nullable(),
})

const pageSchema = z.object({
  unread: z.number().int().min(0),
  notifications: z.array(notificationSchema),
  has_more: z.boolean(),
})

const settingsSchema = z.object({
  push_available: z.boolean(),
  kinds: z.array(z.object({ kind: z.string(), enabled: z.boolean(), push: z.boolean() })),
  devices: z.array(z.object({ id: z.string(), label: z.string().nullable(), created_at: z.string(), last_seen_at: z.string() })),
})

export function parseNotificationPage(data: unknown): NotificationPage {
  const page = pageSchema.parse(data)
  return {
    unread: page.unread,
    hasMore: page.has_more,
    notifications: page.notifications.flatMap((n) => {
      if (!isNotificationKind(n.kind)) return []
      const text = describeNotification(n.kind, n.data)
      return [
        {
          id: n.id,
          kind: n.kind,
          groupId: n.group_id,
          data: n.data,
          link: safeLink(n.link),
          createdAt: n.created_at,
          readAt: n.read_at,
          title: text.title,
          body: text.body,
        },
      ]
    }),
  }
}

export function parseNotificationSettings(data: unknown): NotificationSettings {
  const s = settingsSchema.parse(data)
  return {
    pushAvailable: s.push_available,
    kinds: s.kinds.flatMap((k) => (isNotificationKind(k.kind) ? [{ kind: k.kind, enabled: k.enabled, push: k.push }] : [])),
    devices: s.devices.map((d) => ({ id: d.id, label: d.label, createdAt: d.created_at, lastSeenAt: d.last_seen_at })),
  }
}

type DbError = { code?: string; message?: string }

function describe(error: DbError, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) {
    return new GroupActionError('Your session has ended. Please sign in again.', code)
  }
  if ((code === '22023' || code === '42501') && error.message) return new GroupActionError(error.message, code)
  return new GroupActionError(fallback, code)
}

const READ_FAILED = "We couldn't load your notifications. Please try again."

/** Your notifications, newest first: up to `limit` (0: just the unread count), before `before`. */
export async function fetchNotifications(
  client: PockyClient,
  options: { limit: number; before?: string | null; unreadOnly?: boolean },
  signal?: AbortSignal,
): Promise<NotificationPage> {
  let request = client.rpc('get_notifications', {
    p_limit: options.limit,
    p_before: options.before ?? undefined,
    p_unread_only: options.unreadOnly ?? false,
  })
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describe(error, READ_FAILED)
  try {
    return parseNotificationPage(data)
  } catch {
    throw new GroupActionError(READ_FAILED)
  }
}

export async function setNotificationsRead(client: PockyClient, ids: string[], read: boolean): Promise<void> {
  if (ids.length === 0) return
  const { error } = await client.rpc('set_notifications_read', { p_ids: ids, p_read: read })
  if (error) throw describe(error, read ? "We couldn't mark that as read. Please try again." : "We couldn't mark that as unread. Please try again.")
}

export async function markAllNotificationsRead(client: PockyClient): Promise<number> {
  const { data, error } = await client.rpc('mark_all_notifications_read')
  if (error) throw describe(error, "We couldn't mark your notifications as read. Please try again.")
  return typeof data === 'number' ? data : 0
}

export async function fetchNotificationSettings(client: PockyClient, signal?: AbortSignal): Promise<NotificationSettings> {
  let request = client.rpc('get_notification_preferences')
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describe(error, "We couldn't load your notification settings. Please try again.")
  try {
    return parseNotificationSettings(data)
  } catch {
    throw new GroupActionError("We couldn't load your notification settings. Please try again.")
  }
}

export async function saveNotificationPreference(client: PockyClient, pref: NotificationPreference): Promise<void> {
  const { error } = await client.rpc('save_notification_preference', { p_kind: pref.kind, p_enabled: pref.enabled, p_push: pref.push })
  if (error) throw describe(error, "We couldn't save that. Please try again.")
}

export async function registerPushToken(client: PockyClient, token: string, label: string | null): Promise<void> {
  const { error } = await client.rpc('register_push_token', { p_token: token, p_label: label ?? undefined })
  if (error) throw describe(error, "We couldn't turn on push notifications. Please try again.")
}

export async function unregisterPushToken(client: PockyClient, token: string): Promise<void> {
  const { error } = await client.rpc('unregister_push_token', { p_token: token })
  if (error) throw describe(error, "We couldn't turn off push notifications. Please try again.")
}

export async function removePushDevice(client: PockyClient, deviceId: string): Promise<void> {
  const { error } = await client.rpc('remove_push_device', { p_device_id: deviceId })
  if (error) throw describe(error, "We couldn't remove that device. Please try again.")
}

/* ---------- Your data ---------- */

/** Everything Pocky keeps about you, as the export_my_data function returns it. */
export async function exportMyData(client: PockyClient): Promise<Record<string, unknown>> {
  const { data, error } = await client.rpc('export_my_data')
  if (error) throw describe(error, "We couldn't prepare your data. Please try again.")
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new GroupActionError("We couldn't prepare your data. Please try again.")
  return data as Record<string, unknown>
}

/** pocky-data-2026-12-12.json */
export function exportFileName(today: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `pocky-data-${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.json`
}

export type BlockingGroup = { id: string; name: string; emoji: string | null; role?: string; balancePaise?: number }

const blockersSchema = z.object({
  groups: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      emoji: z.string().nullable(),
      role: z.string().optional(),
      balance_paise: z.number().int().optional(),
    }),
  ),
})

/** The groups you're still in: you can delete your account once there are none. */
export async function fetchDeletionBlockers(client: PockyClient, signal?: AbortSignal): Promise<BlockingGroup[]> {
  let request = client.rpc('account_deletion_blockers')
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describe(error, "We couldn't check your groups. Please try again.")
  const parsed = blockersSchema.safeParse(data)
  if (!parsed.success) throw new GroupActionError("We couldn't check your groups. Please try again.")
  return parsed.data.groups.map((g) => ({ id: g.id, name: g.name, emoji: g.emoji, role: g.role, balancePaise: g.balance_paise }))
}

export class AccountDeletionBlocked extends GroupActionError {
  constructor(
    message: string,
    readonly groups: BlockingGroup[],
  ) {
    super(message, 'in_groups')
    this.name = 'AccountDeletionBlocked'
  }
}

/** Deletes your account for good (the delete-account Edge Function). */
export async function deleteMyAccount(client: PockyClient): Promise<void> {
  const { data, error } = await client.functions.invoke<{ deleted?: unknown }>('delete-account', { body: { confirm: 'DELETE' } })
  if (error) {
    const body = (await readFunctionError(error)) as { code?: string; message?: string; groups?: BlockingGroup[] } | null
    if (body?.code === 'in_groups') throw new AccountDeletionBlocked(body.message ?? 'Leave your groups first.', body.groups ?? [])
    if (body?.code === 'unauthorized' || body?.code === '401') throw new GroupActionError('Your session has ended. Please sign in again.', 'unauthorized')
    if (body?.code === 'network') throw new GroupActionError("We couldn't reach Pocky. Check your connection and try again.", 'network')
    throw new GroupActionError('Your account couldn’t be deleted just now. Please try again.', body?.code ?? null)
  }
  if (!data || data.deleted !== true) throw new GroupActionError('Your account couldn’t be deleted just now. Please try again.')
}

/* ---------- Showing them ---------- */

/** "Just now", "5 min ago", "3 h ago", "Yesterday", "4 Dec", "4 Dec 2025". */
export function notificationAge(iso: string, now: Date): string {
  const at = new Date(iso)
  const seconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000))
  if (seconds < 60) return 'Just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (at.getTime() >= startOfToday) return `${Math.floor(seconds / 3600)} h ago`
  if (at.getTime() >= startOfToday - 86_400_000) return 'Yesterday'
  const sameYear = at.getFullYear() === now.getFullYear()
  return at.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
}

/** What the notification is about, for its icon. */
export function notificationTopic(kind: NotificationKind): 'group' | 'expense' | 'payment' | 'budget' {
  switch (kind) {
    case 'group_invitation':
    case 'new_member':
      return 'group'
    case 'expense_added':
    case 'expense_awaiting_approval':
    case 'expense_disputed':
    case 'expense_approved':
      return 'expense'
    case 'budget_approaching':
    case 'budget_exceeded':
      return 'budget'
    default:
      return 'payment'
  }
}
