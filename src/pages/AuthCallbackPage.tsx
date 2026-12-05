import { useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { describeOAuthCallbackError, oauthErrorFromUrl } from '../lib/authErrors'
import { peekOAuthIntent, takeOAuthIntent } from '../lib/browser'
import { destinationFor } from '../lib/profile'
import { useToast } from '../components/Toast'
import { ProfileProblem } from '../components/ProfileProblem'
import { AuthHeading, AuthIntro, AuthScreen, BrandMark, Button, FullScreenLoader, Notice } from '../components/ui'

/** If no session shows up within this time, stop waiting and say so. */
const CALLBACK_TIMEOUT_MS = 15_000

/**
 * Google sends the user back here. With PKCE the URL carries a one-time `code`, which the
 * Supabase client exchanges for a session while it initialises (only if this browser started the
 * flow). Errors (cancelled consent, account already linked elsewhere, …) arrive as URL params.
 */
export function AuthCallbackPage() {
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  const [oauthError] = useState(() => oauthErrorFromUrl(location.search, location.hash))
  const [intent] = useState(() => peekOAuthIntent())
  const [timedOut, setTimedOut] = useState(false)
  const handled = useRef(false)

  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), CALLBACK_TIMEOUT_MS)
    return () => clearTimeout(id)
  }, [])

  const ready = auth.status === 'signedIn' && auth.profile.status === 'ready'

  useEffect(() => {
    if (oauthError || !ready || auth.profile.status !== 'ready' || handled.current) return
    handled.current = true
    takeOAuthIntent()
    if (intent === 'link-google') {
      toast.show('Google is now connected to your Pocky account ✨')
      navigate('/app/profile', { replace: true })
    } else {
      navigate(destinationFor(auth.profile.profile), { replace: true })
    }
  }, [oauthError, ready, auth.profile, intent, navigate, toast])

  if (oauthError) {
    const backToApp = intent === 'link-google' && auth.status === 'signedIn'
    return (
      <AuthScreen labelledBy="callback-error-title">
        <BrandMark />
        <AuthHeading id="callback-error-title">
          {oauthError.code === 'access_denied' ? 'No worries' : "That didn't work"}
        </AuthHeading>
        <AuthIntro>{backToApp ? "Your Pocky account wasn't changed." : 'You are not signed in.'}</AuthIntro>
        <Notice tone={oauthError.code === 'access_denied' ? 'info' : 'error'}>
          {describeOAuthCallbackError(oauthError)}
        </Notice>
        <Button
          variant="pink"
          wide
          onClick={() => {
            takeOAuthIntent()
            navigate(backToApp ? '/app/profile' : '/login', { replace: true })
          }}
        >
          {backToApp ? 'Back to Pocky' : 'Back to sign in'}
        </Button>
      </AuthScreen>
    )
  }

  if (auth.status === 'signedIn') {
    if (auth.profile.status === 'missing') return <ProfileProblem message="We couldn't find your Pocky profile." />
    if (auth.profile.status === 'error') return <ProfileProblem message={auth.profile.message} />
    return <FullScreenLoader label={intent === 'link-google' ? 'Connecting Google…' : 'Signing you in…'} />
  }

  if (auth.status === 'loading' && !timedOut) return <FullScreenLoader label="Finishing sign-in…" />

  // Signed out with no error in the URL: the code was missing, already used, expired, or this
  // link was opened in a different browser from the one that started sign-in.
  if (!location.search && !location.hash && auth.status === 'signedOut') {
    return <Navigate to="/login" replace />
  }
  return (
    <AuthScreen labelledBy="callback-failed-title">
      <BrandMark />
      <AuthHeading id="callback-failed-title">Sign-in didn't finish</AuthHeading>
      <Notice>
        That sign-in link expired or was opened in a different browser from the one you started in. Please try again.
      </Notice>
      <Button
        variant="pink"
        wide
        onClick={() => {
          takeOAuthIntent()
          navigate('/login', { replace: true })
        }}
      >
        Back to sign in
      </Button>
    </AuthScreen>
  )
}
