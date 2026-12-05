import { useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { useAuthAvailability } from '../auth/useAuthAvailability'
import { describeAuthError } from '../lib/authErrors'
import { browser, oauthCallbackUrl, rememberOAuthIntent, takeOAuthIntent } from '../lib/browser'
import { sendCodeErrorMessage } from '../lib/localDev'
import { readPendingOtp, savePendingOtp, secondsLeft } from '../lib/otp'
import { splitE164 } from '../lib/phone'
import { usePageRestored } from '../lib/usePageRestored'
import { PhoneNumberForm } from '../components/PhoneNumberForm'
import { AuthHeading, AuthIntro, AuthScreen, BrandMark, Button, Notice } from '../components/ui'
import { GoogleLogo, PhoneIcon } from '../components/icons'

type LoginLocationState = { view?: 'phone'; phone?: string } | null

export function LoginPage() {
  const { client, config, notice, clearNotice } = useAuth()
  const availability = useAuthAvailability()
  const navigate = useNavigate()
  const location = useLocation()
  const locationState = location.state as LoginLocationState
  const prefill = locationState?.phone ? splitE164(locationState.phone) : null

  const [view, setView] = useState<'choose' | 'phone'>(locationState?.view === 'phone' ? 'phone' : 'choose')
  const [busy, setBusy] = useState<null | 'google' | 'phone'>(null)
  const [error, setError] = useState<string | null>(null)

  // Back from Google's page without choosing an account: the page is restored as it was left.
  usePageRestored(() => {
    takeOAuthIntent()
    setBusy(null)
  })

  const googleOff = availability.status === 'ready' && !availability.value.google
  const phoneOff = availability.status === 'ready' && !availability.value.phone

  async function continueWithGoogle() {
    if (busy) return
    clearNotice()
    setError(null)
    if (googleOff) {
      setError("Google sign-in isn't set up on this Pocky server yet.")
      return
    }
    setBusy('google')
    rememberOAuthIntent('sign-in')
    const { data, error: oauthError } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: oauthCallbackUrl(),
        skipBrowserRedirect: true,
        queryParams: { prompt: 'select_account' },
      },
    })
    if (oauthError || !data?.url) {
      takeOAuthIntent()
      setBusy(null)
      setError(describeAuthError(oauthError, 'google').message)
      return
    }
    // Leaving for Google: keep the button in its busy state until the page unloads.
    browser.assign(data.url)
  }

  async function sendCode(e164: string) {
    if (busy) return
    clearNotice()
    setError(null)
    if (phoneOff) {
      setError("Phone sign-in isn't set up on this Pocky server yet.")
      return
    }
    // A code for this number went out moments ago (e.g. "Change number" then Continue again):
    // reuse it instead of sending a second SMS.
    const pending = readPendingOtp()
    if (pending?.purpose === 'sign-in' && pending.phone === e164 && secondsLeft(pending.sentAt, config.otpResendSeconds) > 0) {
      navigate('/auth/verify')
      return
    }
    setBusy('phone')
    const { error: otpError } = await client.auth.signInWithOtp({
      phone: e164,
      options: { shouldCreateUser: true, channel: 'sms' },
    })
    if (otpError) {
      setBusy(null)
      setError(sendCodeErrorMessage(otpError, config).message)
      return
    }
    savePendingOtp({ phone: e164, purpose: 'sign-in', sentAt: Date.now() })
    navigate('/auth/verify')
  }

  return (
    <AuthScreen labelledBy="login-title">
      <BrandMark />
      <AuthHeading id="login-title">Welcome to Pocky</AuthHeading>
      <AuthIntro>
        Less awkward. More together. Track your own spending and split the shared stuff, all in one happy place.
      </AuthIntro>

      {notice && (
        <Notice tone="info">{notice}</Notice>
      )}
      {availability.status === 'error' && (
        <Notice
          action={
            <button type="button" className="font-extrabold underline" onClick={availability.retry}>
              Retry
            </button>
          }
        >
          Can't reach Pocky's server right now. Check your connection.
        </Notice>
      )}
      {error && <Notice>{error}</Notice>}

      {view === 'choose' ? (
        <div className="grid gap-2.5">
          <Button variant="pink" wide loading={busy === 'google'} disabled={busy !== null} onClick={continueWithGoogle}>
            {busy !== 'google' && <GoogleLogo />}
            {busy === 'google' ? 'Opening Google…' : 'Continue with Google'}
          </Button>
          <Button
            wide
            disabled={busy !== null}
            onClick={() => {
              setError(null)
              setView('phone')
            }}
          >
            <PhoneIcon />
            Continue with Phone Number
          </Button>
        </div>
      ) : (
        <>
          <PhoneNumberForm
            submitLabel="Send code"
            busyLabel="Sending code…"
            busy={busy === 'phone'}
            onSubmit={sendCode}
            initialCountry={prefill?.country}
            initialNumber={prefill?.national}
            autoFocus
            hint="We'll text you a 6-digit code to confirm it's you."
          />
          <Button
            variant="plain"
            wide
            className="mt-1"
            disabled={busy !== null}
            onClick={() => {
              setError(null)
              setView('choose')
            }}
          >
            Back
          </Button>
        </>
      )}

      <p className="mt-4 mb-0 text-[13px] text-mute">
        By continuing you agree to Pocky's{' '}
        <Link to="/legal/terms" className="font-bold text-ink underline underline-offset-2">
          Terms
        </Link>{' '}
        and{' '}
        <Link to="/legal/privacy" className="font-bold text-ink underline underline-offset-2">
          Privacy Policy
        </Link>
        .
      </p>
    </AuthScreen>
  )
}
