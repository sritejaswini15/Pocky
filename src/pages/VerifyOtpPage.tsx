import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { describeAuthError } from '../lib/authErrors'
import { sendCodeErrorMessage } from '../lib/localDev'
import {
  clearPendingOtp,
  formatCountdown,
  otpSchema,
  OTP_LENGTH,
  readPendingOtp,
  savePendingOtp,
  secondsLeft,
  type PendingOtp,
} from '../lib/otp'
import { formatPhoneForDisplay } from '../lib/phone'
import { destinationFor } from '../lib/profile'
import { useNow } from '../lib/useNow'
import { OtpInput } from '../components/OtpInput'
import { useToast } from '../components/Toast'
import { AuthHeading, AuthIntro, AuthScreen, BrandMark, Button, Notice, Spinner } from '../components/ui'
import { CheckIcon } from '../components/icons'

type Phase = 'enter' | 'verifying' | 'success'

/** Minimum time the "You're in" confirmation stays on screen before moving on. */
const SUCCESS_PAUSE_MS = 700

export function VerifyOtpPage() {
  const auth = useAuth()
  const { client, config } = auth
  const navigate = useNavigate()
  const toast = useToast()
  const now = useNow(1000)
  const ids = { status: useId(), expiry: useId() }

  // Kept in state so clearing storage after success doesn't unmount the success screen.
  const [pending, setPending] = useState<PendingOtp | null>(() => readPendingOtp())
  const [code, setCode] = useState('')
  const [phase, setPhase] = useState<Phase>('enter')
  const [successAt, setSuccessAt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [resending, setResending] = useState(false)
  const [blockedUntil, setBlockedUntil] = useState(0)
  const [focusKey, setFocusKey] = useState(0)
  const inFlight = useRef(false)

  const purpose = pending?.purpose ?? 'sign-in'

  // After a successful sign-in, wait for the session + profile, then go where the user belongs.
  useEffect(() => {
    if (phase !== 'success') return
    if (auth.status !== 'signedIn' || auth.profile.status !== 'ready') return
    const target = purpose === 'add-phone' ? '/app/profile' : destinationFor(auth.profile.profile)
    const wait = Math.max(0, successAt + SUCCESS_PAUSE_MS - Date.now())
    const id = setTimeout(() => {
      if (purpose === 'add-phone') toast.show('Phone number verified and added ✨')
      navigate(target, { replace: true })
    }, wait)
    return () => clearTimeout(id)
  }, [phase, successAt, auth.status, auth.profile, purpose, navigate, toast])

  // --- Guards ---------------------------------------------------------------------------------
  if (!pending) {
    return <Navigate to={auth.status === 'signedIn' ? '/app' : '/login'} replace />
  }
  if (phase !== 'success') {
    if (purpose === 'add-phone' && auth.status === 'signedOut') return <Navigate to="/login" replace />
    if (purpose === 'sign-in' && auth.status === 'signedIn' && auth.profile.status === 'ready') {
      return <Navigate to={destinationFor(auth.profile.profile)} replace />
    }
  }

  const expiryLeft = secondsLeft(pending.sentAt, config.otpExpirySeconds, now)
  const cooldownLeft = Math.max(
    secondsLeft(pending.sentAt, config.otpResendSeconds, now),
    Math.max(0, Math.ceil((blockedUntil - now) / 1000)),
  )
  const prettyPhone = formatPhoneForDisplay(pending.phone)

  async function verify(token: string) {
    if (!pending || inFlight.current) return
    const parsed = otpSchema.safeParse(token)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? `Enter the ${OTP_LENGTH}-digit code.`)
      return
    }
    inFlight.current = true
    setPhase('verifying')
    setError(null)
    setInfo(null)
    const { error: verifyError } =
      pending.purpose === 'sign-in'
        ? await client.auth.verifyOtp({ phone: pending.phone, token: parsed.data, type: 'sms' })
        : await client.auth.verifyOtp({ phone: pending.phone, token: parsed.data, type: 'phone_change' })
    inFlight.current = false

    if (verifyError) {
      const friendly = describeAuthError(verifyError, 'otp')
      if (friendly.kind === 'otp-invalid') {
        setError(
          secondsLeft(pending.sentAt, config.otpExpirySeconds) === 0
            ? 'This code has expired. Request a new one below.'
            : "That code isn't right. Check the SMS and try again, or request a new code.",
        )
      } else {
        setError(friendly.message)
      }
      if (friendly.retryAfterSeconds) setBlockedUntil(Date.now() + friendly.retryAfterSeconds * 1000)
      setCode('')
      setPhase('enter')
      setFocusKey((k) => k + 1)
      return
    }

    clearPendingOtp()
    setSuccessAt(Date.now())
    setPhase('success')
    if (pending.purpose === 'add-phone') auth.reloadProfile()
  }

  async function resend() {
    if (!pending || resending || cooldownLeft > 0 || phase !== 'enter') return
    setResending(true)
    setError(null)
    setInfo(null)
    const { error: resendError } =
      pending.purpose === 'sign-in'
        ? await client.auth.signInWithOtp({ phone: pending.phone, options: { shouldCreateUser: true, channel: 'sms' } })
        : await client.auth.resend({ type: 'phone_change', phone: pending.phone })
    setResending(false)
    if (resendError) {
      const friendly = sendCodeErrorMessage(resendError, config)
      setError(friendly.message)
      if (friendly.retryAfterSeconds) setBlockedUntil(Date.now() + friendly.retryAfterSeconds * 1000)
      return
    }
    const next = { ...pending, sentAt: Date.now() }
    savePendingOtp(next)
    setPending(next)
    setCode('')
    setFocusKey((k) => k + 1)
    setInfo(`We sent a new code to ${prettyPhone}.`)
  }

  function changeNumber() {
    if (!pending) return
    clearPendingOtp()
    if (pending.purpose === 'sign-in') {
      navigate('/login', { replace: true, state: { view: 'phone', phone: pending.phone } })
    } else {
      navigate('/app/profile', { replace: true, state: { addPhone: pending.phone } })
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    void verify(code)
  }

  // --- Screen 3: success ------------------------------------------------------------------------
  if (phase === 'success') {
    return (
      <AuthScreen labelledBy="verify-success-title">
        <BrandMark />
        <div className="mx-auto mt-5 grid size-16 place-items-center rounded-full bg-good text-goodi">
          <CheckIcon className="size-8" />
        </div>
        <AuthHeading id="verify-success-title">
          {purpose === 'sign-in' ? "You're in! 🎉" : 'Number verified! 🎉'}
        </AuthHeading>
        <p role="status" className="mb-1 flex items-center justify-center gap-2 font-bold text-mute">
          <Spinner />
          {purpose === 'sign-in' ? 'Taking you to Pocky…' : 'Saving it to your account…'}
        </p>
      </AuthScreen>
    )
  }

  // --- Screen 2: enter the code -------------------------------------------------------------------
  return (
    <AuthScreen labelledBy="verify-title">
      <BrandMark />
      <AuthHeading id="verify-title">Enter your code</AuthHeading>
      <AuthIntro>
        We sent a {OTP_LENGTH}-digit code to <b className="whitespace-nowrap text-ink">{prettyPhone}</b>.
      </AuthIntro>

      {error && <Notice>{error}</Notice>}
      {info && !error && <Notice tone="success">{info}</Notice>}

      <form onSubmit={onSubmit} noValidate>
        <OtpInput
          value={code}
          onChange={(v) => {
            setCode(v)
            if (error) setError(null)
          }}
          onComplete={(v) => void verify(v)}
          disabled={phase === 'verifying'}
          invalid={!!error}
          autoFocus
          focusKey={focusKey}
          describedBy={ids.expiry}
        />
        <p id={ids.expiry} className="mt-3 mb-4 text-sm text-mute">
          {expiryLeft > 0 ? (
            <>
              Code expires in <span className="font-extrabold tabular-nums text-ink">{formatCountdown(expiryLeft)}</span>
            </>
          ) : (
            <span role="status" className="font-bold text-badi">
              This code has expired. Request a new one.
            </span>
          )}
        </p>
        <Button
          type="submit"
          variant="pink"
          wide
          loading={phase === 'verifying'}
          disabled={code.length !== OTP_LENGTH || expiryLeft === 0}
        >
          {phase === 'verifying' ? 'Checking…' : 'Verify'}
        </Button>
      </form>

      <div className="mt-2 grid gap-1">
        <Button variant="plain" wide onClick={resend} loading={resending} disabled={cooldownLeft > 0 || phase !== 'enter'}>
          {resending ? 'Sending…' : cooldownLeft > 0 ? (
            <span>
              Resend code in <span className="tabular-nums">{formatCountdown(cooldownLeft)}</span>
            </span>
          ) : (
            'Resend code'
          )}
        </Button>
        <Button variant="plain" wide onClick={changeNumber} disabled={phase !== 'enter'}>
          Change number
        </Button>
      </div>
      <span id={ids.status} className="sr-only" aria-live="polite">
        {phase === 'verifying' ? 'Checking your code' : ''}
      </span>
    </AuthScreen>
  )
}
