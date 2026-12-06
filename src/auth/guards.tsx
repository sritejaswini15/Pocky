import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { useAuth } from './context'
import { destinationFor } from '../lib/profile'
import { FullScreenLoader } from '../components/ui'
import { ProfileProblem } from '../components/ProfileProblem'

/**
 * Routing rules (Phase 1):
 *  - signed out + protected route        → /login
 *  - signed in, onboarding not completed → /onboarding
 *  - signed in, onboarding completed     → /app
 *  - signed in visiting /login           → their destination above
 */

/**
 * Renders children only for a signed-in user whose profile has loaded. `loading` replaces the
 * default full-screen loader (the app uses a skeleton of its shell).
 */
export function RequireAuth({ children, loading }: { children: ReactNode; loading?: ReactNode }) {
  const auth = useAuth()
  const location = useLocation()

  if (auth.status === 'loading') return loading ?? <FullScreenLoader label="Opening Pocky…" />
  if (auth.status === 'signedOut') {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />
  }
  switch (auth.profile.status) {
    case 'idle':
    case 'loading':
      return loading ?? <FullScreenLoader label="Loading your profile…" />
    case 'missing':
      return <ProfileProblem message="We couldn't find your Pocky profile." />
    case 'error':
      return <ProfileProblem message={auth.profile.message} />
    case 'ready':
      return <>{children}</>
  }
}

/** Inside RequireAuth: send users who haven't finished onboarding there first. */
export function RequireOnboarded({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  if (profile.status === 'ready' && !profile.profile.onboarding_completed) {
    return <Navigate to="/onboarding" replace />
  }
  return <>{children}</>
}

/**
 * Inside RequireAuth: onboarding is only for users who haven't completed it. Finishing it sends
 * them on (to an invitation they opened first, or the dashboard): see destinationFor.
 */
export function RequireNotOnboarded({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  if (profile.status === 'ready' && profile.profile.onboarding_completed) {
    return <Navigate to={destinationFor(profile.profile)} replace />
  }
  return <>{children}</>
}

/** For /login: signed-in users never see the sign-in screen again. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const auth = useAuth()
  if (auth.status === 'loading') return <FullScreenLoader label="Opening Pocky…" />
  if (auth.status === 'signedIn') {
    switch (auth.profile.status) {
      case 'ready':
        return <Navigate to={destinationFor(auth.profile.profile)} replace />
      case 'missing':
        return <ProfileProblem message="We couldn't find your Pocky profile." />
      case 'error':
        return <ProfileProblem message={auth.profile.message} />
      default:
        return <FullScreenLoader label="Signing you in…" />
    }
  }
  return <>{children}</>
}

/** "/" sends everyone to the right place. */
export function RootRedirect() {
  const auth = useAuth()
  if (auth.status === 'loading') return <FullScreenLoader label="Opening Pocky…" />
  if (auth.status === 'signedOut') return <Navigate to="/login" replace />
  return <GuestOnly>{null}</GuestOnly>
}
