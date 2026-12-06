import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/context'
import type { PockyClient } from '../lib/supabase'
import type { FeatureKey } from './features'

/**
 * A data source for a piece of UI.
 *
 *  - `notYet(feature)`: the backend for this data does not exist yet. The UI shows a labelled
 *    empty state. No request is made and no value is invented.
 *  - `remote(key, load)`: a real query against Supabase for the signed-in user.
 *
 * Future phases switch a source from `notYet` to `remote` without touching the components.
 */
export type SourceContext = { client: PockyClient; userId: string; signal: AbortSignal }

export type Source<T> =
  | { kind: 'unavailable'; feature: FeatureKey }
  | { kind: 'remote'; key: string; load: (ctx: SourceContext) => Promise<T> }

export type Resource<T> =
  | { status: 'unavailable'; feature: FeatureKey }
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; data: T }

export function notYet<T>(feature: FeatureKey): Source<T> {
  return { kind: 'unavailable', feature }
}

export function remote<T>(key: string, load: (ctx: SourceContext) => Promise<T>): Source<T> {
  return { kind: 'remote', key, load }
}

/** Thrown by `load` functions to show a specific, friendly message in the section's error state. */
export class SourceError extends Error {}

const DEFAULT_ERROR = "We couldn't load this right now."

/**
 * Loads a source for the signed-in user. Requests are aborted when the component unmounts.
 *   retry():   loads again from scratch (shows the loading state), e.g. after an error.
 *   refresh(): loads again but keeps showing the current data until the new data arrives, e.g.
 *              after the user changed something; if that load fails, the current data stays.
 *              Falls back to a normal load for a different source.
 */
export function useSource<T>(source: Source<T>): Resource<T> & { retry: () => void; refresh: () => void } {
  const { client, user } = useAuth()
  const userId = user?.id ?? null
  const [attempt, setAttempt] = useState({ n: 0, silent: false })
  const [state, setState] = useState<Resource<T>>(() =>
    source.kind === 'unavailable' ? { status: 'unavailable', feature: source.feature } : { status: 'loading' },
  )
  // Which source the data currently on screen belongs to (null while none is shown).
  const shownKey = useRef<string | null>(null)

  const sourceKey = source.kind === 'unavailable' ? `unavailable:${source.feature}` : `remote:${source.key}`

  useEffect(() => {
    if (source.kind === 'unavailable') {
      shownKey.current = null
      setState({ status: 'unavailable', feature: source.feature })
      return
    }
    if (!userId) return
    const controller = new AbortController()
    if (!(attempt.silent && shownKey.current === sourceKey)) {
      shownKey.current = null
      setState({ status: 'loading' })
    }
    source
      .load({ client, userId, signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        shownKey.current = sourceKey
        setState({ status: 'ready', data })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        // A background refresh that fails keeps what's on screen; the next one tries again.
        if (attempt.silent && shownKey.current === sourceKey) return
        shownKey.current = null
        setState({ status: 'error', message: err instanceof SourceError ? err.message : DEFAULT_ERROR })
      })
    return () => controller.abort()
    // `source` is identified by sourceKey: equal keys must load the same data.
  }, [client, userId, sourceKey, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = useCallback(() => setAttempt((a) => ({ n: a.n + 1, silent: false })), [])
  const refresh = useCallback(() => setAttempt((a) => ({ n: a.n + 1, silent: true })), [])
  return { ...state, retry, refresh }
}
