import { useEffect, useRef } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { useAuth } from '../auth/context'
import { GroupActionError } from '../lib/groups'
import {
  fetchDeletionBlockers,
  fetchNotifications,
  fetchNotificationSettings,
  type BlockingGroup,
  type NotificationKind,
  type NotificationPage,
  type NotificationSettings,
} from '../lib/notifications'
import type { PockyClient } from '../lib/supabase'
import { remote, SourceError, type Source } from './source'

/* Notifications (Phase 12). */

async function friendly<T>(load: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw new SourceError(fallback)
  }
}

/** Your latest notifications (`limit` of them), only unread ones if asked. */
export function notificationsSource(limit: number, unreadOnly: boolean): Source<NotificationPage> {
  return remote(`notifications:${limit}:${unreadOnly ? 'unread' : 'all'}`, ({ client, signal }) =>
    friendly(() => fetchNotifications(client, { limit, unreadOnly }, signal), "We couldn't load your notifications. Please try again."),
  )
}

/** How many are unread, for the bell. */
export const unreadCountSource: Source<number> = remote('notifications:unread', async ({ client, signal }) =>
  (await friendly(() => fetchNotifications(client, { limit: 0 }, signal), "We couldn't load your notifications.")).unread,
)

export const notificationSettingsSource: Source<NotificationSettings> = remote('notifications:settings', ({ client, signal }) =>
  friendly(() => fetchNotificationSettings(client, signal), "We couldn't load your notification settings. Please try again."),
)

export const deletionBlockersSource: Source<BlockingGroup[]> = remote('account:blockers', ({ client, signal }) =>
  friendly(() => fetchDeletionBlockers(client, signal), "We couldn't check your groups. Please try again."),
)

/* ------------------------------------------------------------------------------------------------
 * Something changed for you: a notification arrived (live, over your private Realtime channel
 * "user:<id>"), or you read some here. The bell, the notifications page and pages whose numbers a
 * notification can change (the dashboard, settlements) listen, so they're right without a reload.
 *
 * The channel's messages carry only { id, kind }: the notification itself is read through the API,
 * so every rule still applies. Only you can join your channel, and no client can send on it.
 * ---------------------------------------------------------------------------------------------- */

export type NotificationSignal = { kind: NotificationKind | null; id: string | null; source: 'live' | 'local' }

const listeners = new Set<(signal: NotificationSignal) => void>()

export function notificationsChanged(signal: NotificationSignal = { kind: null, id: null, source: 'local' }): void {
  for (const listener of listeners) listener(signal)
}

export function onNotificationsChanged(listener: (signal: NotificationSignal) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Calls `onSignal` whenever your notifications change, while mounted. */
export function useNotificationsChanged(onSignal: (signal: NotificationSignal) => void): void {
  const handler = useRef(onSignal)
  useEffect(() => {
    handler.current = onSignal
  })
  useEffect(() => onNotificationsChanged((s) => handler.current(s)), [])
}

/**
 * Reloads (in the background) when a notification arrives live: of one of `kinds`, or of any kind.
 * For pages whose numbers it can change: balances, budgets, what's waiting for you.
 */
export function useRefreshOnNotification(refresh: () => void, kinds?: readonly NotificationKind[]): void {
  useNotificationsChanged((s) => {
    if (s.source !== 'live') return
    if (kinds && s.kind !== null && !kinds.includes(s.kind)) return
    refresh()
  })
}

/** Notifications that mean money moved in a group: balances and plans may have changed. */
export const MONEY_KINDS: readonly NotificationKind[] = [
  'expense_approved',
  'settlement_plan_created',
  'payment_confirmation_requested',
  'payment_marked_paid',
]

const open = new WeakMap<PockyClient, { userId: string; channel: RealtimeChannel; users: number; closeTimer: ReturnType<typeof setTimeout> | null }>()

/**
 * Keeps your channel open while mounted (once, in the app shell). On joining (and rejoining after
 * a drop) it signals a change too: anything that arrived meanwhile sent no message to this page.
 */
export function useNotificationsLive(): void {
  const { client, user } = useAuth()
  const userId = user?.id ?? null
  useEffect(() => {
    if (!userId || typeof client.channel !== 'function') return
    let entry = open.get(client)
    if (entry && entry.userId !== userId) {
      void client.removeChannel(entry.channel)
      open.delete(client)
      entry = undefined
    }
    if (!entry) {
      const channel = client.channel(`user:${userId}`, { config: { private: true } })
      channel.on('broadcast', { event: 'notification' }, (message: { payload?: { id?: unknown; kind?: unknown } }) => {
        const p = message.payload ?? {}
        notificationsChanged({
          id: typeof p.id === 'string' ? p.id : null,
          kind: typeof p.kind === 'string' ? (p.kind as NotificationKind) : null,
          source: 'live',
        })
      })
      let joinedOnce = false
      channel.subscribe((state) => {
        if (state !== 'SUBSCRIBED') return
        if (joinedOnce) notificationsChanged({ id: null, kind: null, source: 'live' })
        joinedOnce = true
      })
      entry = { userId, channel, users: 0, closeTimer: null }
      open.set(client, entry)
    }
    const current = entry
    if (current.closeTimer) {
      clearTimeout(current.closeTimer)
      current.closeTimer = null
    }
    current.users++
    return () => {
      current.users--
      if (current.users > 0) return
      current.closeTimer = setTimeout(() => {
        if (current.users > 0 || open.get(client) !== current) return
        open.delete(client)
        void client.removeChannel(current.channel)
      }, 1000)
    }
  }, [client, userId])
}
