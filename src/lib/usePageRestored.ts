import { useEffect, useRef } from 'react'

/**
 * Calls `onRestore` when the browser shows this page again from its back/forward cache, e.g. when
 * someone leaves for Google's sign-in page and presses Back instead of choosing an account. The
 * page then comes back exactly as it was left (buttons still "Opening Google…"), so it must reset.
 */
export function usePageRestored(onRestore: () => void): void {
  const latest = useRef(onRestore)
  latest.current = onRestore
  useEffect(() => {
    const handler = (event: PageTransitionEvent) => {
      if (event.persisted) latest.current()
    }
    window.addEventListener('pageshow', handler)
    return () => window.removeEventListener('pageshow', handler)
  }, [])
}
