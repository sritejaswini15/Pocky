/**
 * TEST-ONLY stand-in for Supabase Realtime channels (client.channel / client.removeChannel), so unit
 * tests can deliver the database's live signals to the UI. It must never be imported by app code.
 */
type StatusCallback = (status: 'SUBSCRIBED' | 'CHANNEL_ERROR' | 'TIMED_OUT' | 'CLOSED', err?: Error) => void
type Binding = { event: string; callback: (message: { type: 'broadcast'; event: string; payload: Record<string, unknown> }) => void }

export type FakeChannel = {
  topic: string
  params: unknown
  state: 'idle' | 'joined' | 'closed'
  on: (type: string, filter: { event: string }, callback: Binding['callback']) => FakeChannel
  subscribe: (callback?: StatusCallback) => FakeChannel
}

export function createFakeRealtime() {
  const open = new Map<string, { channel: FakeChannel; bindings: Binding[]; status: StatusCallback | null }>()

  function channel(topic: string, params: unknown = {}): FakeChannel {
    const bindings: Binding[] = []
    const entry: { channel: FakeChannel; bindings: Binding[]; status: StatusCallback | null } = { channel: null as unknown as FakeChannel, bindings, status: null }
    const ch: FakeChannel = {
      topic,
      params,
      state: 'idle',
      on(_type, filter, callback) {
        bindings.push({ event: filter.event, callback })
        return ch
      },
      subscribe(callback) {
        entry.status = callback ?? null
        queueMicrotask(() => {
          if (ch.state === 'closed') return
          ch.state = 'joined'
          entry.status?.('SUBSCRIBED')
        })
        return ch
      },
    }
    entry.channel = ch
    open.set(topic, entry)
    return ch
  }

  async function removeChannel(ch: FakeChannel) {
    ch.state = 'closed'
    if (open.get(ch.topic)?.channel === ch) open.delete(ch.topic)
    return 'ok' as const
  }

  return {
    channel,
    removeChannel,
    /** Delivers a broadcast from the database (e.g. 'activity', 'members') on a topic. */
    broadcast(topic: string, event: string, payload: Record<string, unknown> = {}) {
      const entry = open.get(topic)
      if (!entry || entry.channel.state !== 'joined') return false
      for (const b of entry.bindings) if (b.event === event) b.callback({ type: 'broadcast', event, payload })
      return true
    },
    /** Simulates the connection dropping ('CHANNEL_ERROR') or coming back ('SUBSCRIBED'). */
    setStatus(topic: string, status: Parameters<StatusCallback>[0]) {
      open.get(topic)?.status?.(status)
    },
    /** Topics with an open channel, and how each was opened. */
    channels() {
      return [...open.values()].map((e) => ({ topic: e.channel.topic, params: e.channel.params, state: e.channel.state }))
    },
  }
}

export type FakeRealtime = ReturnType<typeof createFakeRealtime>
