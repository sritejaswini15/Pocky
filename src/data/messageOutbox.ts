import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/context'
import { GroupActionError, postGroupMessage } from '../lib/groups'

/**
 * A message the user has written that the group's feed doesn't have yet. It shows in the chat
 * straight away ("Sending…"), then either turns into the real message when the feed catches up,
 * or stays as "Not sent" with the reason, to retry or remove.
 */
export type OutgoingMessage = {
  /** Also the request id sent to the server: a retry reuses it, so a message is never posted twice. */
  key: string
  body: string
  /** When it was written. */
  at: string
  status: 'queued' | 'sending' | 'sent' | 'failed'
  error: string | null
  /** The message's activity id, once the server has it. */
  id: number | null
}

const newKey = () => crypto.randomUUID()

/**
 * The messages being sent to a group. They go one at a time, in the order they were written, so
 * the conversation keeps that order; writing doesn't wait for the previous one to arrive.
 * `onPosted` runs after each one is stored (to fetch it into the feed).
 */
export function useMessageOutbox(groupId: string, onPosted: () => void) {
  const { client } = useAuth()
  const [items, setItems] = useState<OutgoingMessage[]>([])
  // The source of truth, so the sender loop sees changes immediately (state updates later).
  const list = useRef<OutgoingMessage[]>([])
  const running = useRef(false)
  const alive = useRef(true)
  const posted = useRef(onPosted)
  useEffect(() => {
    posted.current = onPosted
  })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const update = useCallback((change: (items: OutgoingMessage[]) => OutgoingMessage[]) => {
    list.current = change(list.current)
    setItems(list.current)
  }, [])
  const patch = useCallback(
    (key: string, values: Partial<OutgoingMessage>) => update((all) => all.map((m) => (m.key === key ? { ...m, ...values } : m))),
    [update],
  )

  const pump = useCallback(async () => {
    if (running.current) return
    running.current = true
    try {
      for (;;) {
        const next = list.current.find((m) => m.status === 'queued')
        if (!next || !alive.current) return
        patch(next.key, { status: 'sending', error: null })
        try {
          const id = await postGroupMessage(client, groupId, next.body, next.key)
          if (!alive.current) return
          patch(next.key, { status: 'sent', id })
          posted.current()
        } catch (err) {
          if (!alive.current) return
          patch(next.key, { status: 'failed', error: err instanceof GroupActionError ? err.message : "We couldn't send this message." })
        }
      }
    } finally {
      running.current = false
    }
  }, [client, groupId, patch])

  const send = useCallback(
    (body: string) => {
      update((all) => [...all, { key: newKey(), body, at: new Date().toISOString(), status: 'queued', error: null, id: null }])
      void pump()
    },
    [update, pump],
  )

  const retry = useCallback(
    (key: string) => {
      patch(key, { status: 'queued', error: null })
      void pump()
    },
    [patch, pump],
  )

  const remove = useCallback((key: string) => update((all) => all.filter((m) => m.key !== key || m.status !== 'failed')), [update])

  /** Forgets sent messages the feed has caught up with (`newestId` is the newest item it holds). */
  const settle = useCallback(
    (newestId: number) => {
      if (list.current.some((m) => m.status === 'sent' && m.id !== null && m.id <= newestId)) {
        update((all) => all.filter((m) => !(m.status === 'sent' && m.id !== null && m.id <= newestId)))
      }
    },
    [update],
  )

  return { items, send, retry, remove, settle }
}

/** What to show of the outbox: everything the feed (holding up to `newestId`) doesn't show yet. */
export function unsettled(items: OutgoingMessage[], newestId: number): OutgoingMessage[] {
  return items.filter((m) => !(m.status === 'sent' && m.id !== null && m.id <= newestId))
}
