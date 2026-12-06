import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/context'
import { fetchGroupActivity, GroupActionError, type GroupActivity } from '../lib/groups'

export const FEED_PAGE_SIZE = 30

export type FeedState = {
  status: 'loading' | 'error' | 'ready'
  /** Oldest first (chronological). */
  items: GroupActivity[]
  /** Whether there is older activity to load. */
  hasOlder: boolean
  loadingOlder: boolean
  /** A failure to load older activity, or to catch up with new activity, shown in the feed. */
  notice: string | null
  error: string | null
}

const INITIAL: FeedState = { status: 'loading', items: [], hasOlder: false, loadingOlder: false, notice: null, error: null }

function message(err: unknown, fallback: string) {
  return err instanceof GroupActionError ? err.message : fallback
}

/**
 * A group's activity feed, a page at a time. `syncLatest()` fetches what's new (after a live
 * signal, or after posting) and appends it; if more arrived than one page holds, the feed restarts
 * from the newest page. `loadOlder()` prepends the page before the oldest item.
 */
export function useGroupFeed(groupId: string) {
  const { client } = useAuth()
  const [state, setState] = useState<FeedState>(INITIAL)
  const stateRef = useRef(state)
  useEffect(() => {
    stateRef.current = state
  })
  const [attempt, setAttempt] = useState(0)
  const syncing = useRef<Promise<void> | null>(null)
  const syncAgain = useRef(false)
  /** A signal that arrived while the first page was loading: caught up once it's loaded. */
  const pendingSync = useRef(false)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setState(INITIAL)
    fetchGroupActivity(client, groupId, { limit: FEED_PAGE_SIZE, signal: controller.signal })
      .then((page) => {
        if (controller.signal.aborted) return
        setState({ ...INITIAL, status: 'ready', items: [...page].reverse(), hasOlder: page.length === FEED_PAGE_SIZE })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setState({ ...INITIAL, status: 'error', error: message(err, "We couldn't load this group's activity.") })
      })
    return () => controller.abort()
  }, [client, groupId, attempt])

  const syncLatest = useCallback((): Promise<void> => {
    if (stateRef.current.status !== 'ready') {
      pendingSync.current = true
      return Promise.resolve()
    }
    // One request at a time; a signal that arrives meanwhile triggers one more afterwards.
    if (syncing.current) {
      syncAgain.current = true
      return syncing.current
    }
    const run = async () => {
      do {
        syncAgain.current = false
        let page: GroupActivity[]
        try {
          page = await fetchGroupActivity(client, groupId, { limit: FEED_PAGE_SIZE })
        } catch (err) {
          if (alive.current) setState((s) => ({ ...s, notice: message(err, "We couldn't load the latest activity.") }))
          return
        }
        if (!alive.current) return
        setState((s) => {
          const newest = s.items.at(-1)?.id ?? 0
          const fresh = page.filter((a) => a.id > newest).reverse()
          if (!fresh.length) return s.notice ? { ...s, notice: null } : s
          // A full page of new items may have skipped some: start again from the newest page.
          if (page.length === FEED_PAGE_SIZE && fresh.length === page.length) {
            return { ...s, items: fresh, hasOlder: true, notice: null }
          }
          return { ...s, items: [...s.items, ...fresh], notice: null }
        })
      } while (syncAgain.current && alive.current)
    }
    syncing.current = run().finally(() => {
      syncing.current = null
    })
    return syncing.current
  }, [client, groupId])

  useEffect(() => {
    if (state.status === 'ready' && pendingSync.current) {
      pendingSync.current = false
      void syncLatest()
    }
  }, [state.status, syncLatest])

  const loadOlder = useCallback(async () => {
    const s = stateRef.current
    const oldestLoaded = s.items[0]
    if (s.status !== 'ready' || s.loadingOlder || !s.hasOlder || !oldestLoaded) return
    setState((x) => ({ ...x, loadingOlder: true, notice: null }))
    try {
      const page = await fetchGroupActivity(client, groupId, { limit: FEED_PAGE_SIZE, before: oldestLoaded.id })
      if (!alive.current) return
      setState((x) => {
        const oldest = x.items[0]?.id ?? Infinity
        const older = page.filter((a) => a.id < oldest).reverse()
        return { ...x, items: [...older, ...x.items], hasOlder: page.length === FEED_PAGE_SIZE, loadingOlder: false }
      })
    } catch (err) {
      if (alive.current) setState((x) => ({ ...x, loadingOlder: false, notice: message(err, "We couldn't load earlier activity.") }))
    }
  }, [client, groupId])

  const retry = useCallback(() => setAttempt((n) => n + 1), [])

  return { ...state, syncLatest, loadOlder, retry }
}
