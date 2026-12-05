import { useCallback, useEffect, useState } from 'react'
import { fetchAuthAvailability, type AuthAvailability } from '../lib/supabase'
import { useAuth } from './context'

export type AvailabilityState =
  | { status: 'loading' }
  | { status: 'ready'; value: AuthAvailability }
  | { status: 'error' }

/**
 * Asks the Supabase Auth server which sign-in methods are switched on, so the UI can say
 * "not set up yet" instead of sending people to a dead end. Also doubles as a connectivity check.
 */
export function useAuthAvailability(): AvailabilityState & { retry: () => void } {
  const { config } = useAuth()
  const [state, setState] = useState<AvailabilityState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setState({ status: 'loading' })
    fetchAuthAvailability(config, controller.signal)
      .then((value) => setState({ status: 'ready', value }))
      .catch(() => {
        if (!controller.signal.aborted) setState({ status: 'error' })
      })
    return () => controller.abort()
  }, [config, attempt])

  const retry = useCallback(() => setAttempt((a) => a + 1), [])
  return { ...state, retry }
}
