import { useEffect, useRef, useState } from 'react'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { useAuth } from '../auth/context'
import type { PockyClient } from '../lib/supabase'

/**
 * Live updates for a group, over its private Supabase Realtime channel ("group:<id>").
 *
 * The database sends content-free signals when something changes (see the group workspace
 * migration); the page then reloads what changed through the normal API, so every visibility rule
 * still applies. Only active members can join the channel, and no client can send on it.
 *
 *   activity  something was added to the feed
 *   members   someone joined, left, was added, invited, removed or changed role
 *   group     the group's details or settings changed
 *   ledger    something was posted to the group's books (an expense approved, corrected or undone):
 *             balances and the ledger may have changed
 *   deleted   the group was deleted
 *   resync    the channel joined, or rejoined after a drop: reload everything, since anything that
 *             changed before it joined (after the page loaded) sent no signal to this page
 */
export type GroupSignal = 'activity' | 'members' | 'group' | 'ledger' | 'deleted' | 'resync'
export type LiveStatus = 'connecting' | 'live' | 'reconnecting'

type Listener = {
  signal: (signal: GroupSignal, payload: Record<string, unknown>) => void
  status: (status: LiveStatus) => void
}

type Entry = {
  channel: RealtimeChannel
  listeners: Set<Listener>
  status: LiveStatus
  closeTimer: ReturnType<typeof setTimeout> | null
}

const EVENTS = ['activity', 'members', 'group', 'ledger', 'deleted'] as const

/**
 * One channel per client and group, shared by every component that listens, and kept open briefly
 * after the last one leaves. That makes remounts (React's development double-mount, moving between
 * a group's workspace and its info panel) reuse the connection instead of racing to close and
 * reopen the same topic.
 */
const channels = new WeakMap<PockyClient, Map<string, Entry>>()

function entryFor(client: PockyClient, groupId: string): Entry {
  let byGroup = channels.get(client)
  if (!byGroup) {
    byGroup = new Map()
    channels.set(client, byGroup)
  }
  const existing = byGroup.get(groupId)
  if (existing) return existing

  const channel = client.channel(`group:${groupId}`, { config: { private: true } })
  const entry: Entry = { channel, listeners: new Set(), status: 'connecting', closeTimer: null }
  const setStatus = (status: LiveStatus) => {
    entry.status = status
    for (const l of entry.listeners) l.status(status)
  }
  for (const event of EVENTS) {
    channel.on('broadcast', { event }, (message: { payload?: Record<string, unknown> }) => {
      for (const l of entry.listeners) l.signal(event, message.payload ?? {})
    })
  }
  channel.subscribe((state) => {
    if (state === 'SUBSCRIBED') {
      setStatus('live')
      for (const l of entry.listeners) l.signal('resync', {})
    } else if (state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
      // The client retries on its own; until then, the page may be out of date.
      setStatus('reconnecting')
    }
  })
  byGroup.set(groupId, entry)
  return entry
}

function listen(client: PockyClient, groupId: string, listener: Listener): () => void {
  const entry = entryFor(client, groupId)
  if (entry.closeTimer) {
    clearTimeout(entry.closeTimer)
    entry.closeTimer = null
  }
  entry.listeners.add(listener)
  listener.status(entry.status)
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size || entry.closeTimer) return
    entry.closeTimer = setTimeout(() => {
      entry.closeTimer = null
      if (entry.listeners.size) return
      channels.get(client)?.delete(groupId)
      void client.removeChannel(entry.channel)
    }, 1000)
  }
}

/**
 * Listens to a group's live signals while mounted; returns the connection status. `onSignal` may
 * change between renders (the latest one is called).
 */
export function useGroupLive(
  groupId: string | null,
  onSignal: (signal: GroupSignal, payload: Record<string, unknown>) => void,
): LiveStatus {
  const { client } = useAuth()
  const handler = useRef(onSignal)
  useEffect(() => {
    handler.current = onSignal
  })
  const [status, setStatus] = useState<LiveStatus>('connecting')

  useEffect(() => {
    if (!groupId) return
    return listen(client, groupId, {
      signal: (signal, payload) => handler.current(signal, payload),
      status: setStatus,
    })
  }, [client, groupId])

  return status
}
