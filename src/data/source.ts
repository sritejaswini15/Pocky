import { useCallback, useEffect, useState } from 'react'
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

/** Loads a source for the signed-in user. Requests are aborted when the component unmounts. */
export function useSource<T>(source: Source<T>): Resource<T> & { retry: () => void } {
  const { client, user } = useAuth()
  const userId = user?.id ?? null
  const [attempt, setAttempt] = useState(0)
  const [state, setState] = useState<Resource<T>>(() =>
    source.kind === 'unavailable' ? { status: 'unavailable', feature: source.feature } : { status: 'loading' },
  )

  const sourceKey = source.kind === 'unavailable' ? `unavailable:${source.feature}` : `remote:${source.key}`

  useEffect(() => {
    if (source.kind === 'unavailable') {
      setState({ status: 'unavailable', feature: source.feature })
      return
    }
    if (!userId) return
    const controller = new AbortController()
    setState({ status: 'loading' })
    source
      .load({ client, userId, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ status: 'ready', data })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setState({ status: 'error', message: err instanceof SourceError ? err.message : DEFAULT_ERROR })
      })
    return () => controller.abort()
    // `source` is identified by sourceKey; sources are module-level constants.
  }, [client, userId, sourceKey, attempt]) // eslint-disable-line react-hooks/exhaustive-deps

  const retry = useCallback(() => setAttempt((a) => a + 1), [])
  return { ...state, retry }
}
