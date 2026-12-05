/**
 * Turns Supabase Auth errors into short, friendly messages. Messages never echo user input
 * (and therefore never echo an OTP).
 */

export type FriendlyError = {
  message: string
  /** Seconds the server asked us to wait, when it said so. */
  retryAfterSeconds?: number
  kind:
    | 'rate-limited'
    | 'otp-invalid'
    | 'network'
    | 'not-configured'
    | 'session-ended'
    | 'conflict'
    | 'invalid-input'
    /** Supabase Auth could not hand the code to its SMS provider (or send-SMS hook). */
    | 'sms-failed'
    | 'unknown'
}

type ErrorLike = { code?: unknown; status?: unknown; message?: unknown; name?: unknown }

const SMS_FAILED = "We couldn't send a code to this number right now. Please try again shortly."

function asErrorLike(error: unknown): ErrorLike {
  return typeof error === 'object' && error !== null ? (error as ErrorLike) : {}
}

export function retryAfterFromMessage(message: string): number | undefined {
  const m = /after (\d+) seconds?/i.exec(message)
  return m ? Number(m[1]) : undefined
}

export function describeAuthError(error: unknown, context: 'google' | 'phone' | 'otp' | 'general' = 'general'): FriendlyError {
  const e = asErrorLike(error)
  const code = typeof e.code === 'string' ? e.code : ''
  const status = typeof e.status === 'number' ? e.status : 0
  const message = typeof e.message === 'string' ? e.message : ''
  const name = typeof e.name === 'string' ? e.name : ''

  if (name === 'AuthRetryableFetchError' || (status === 0 && /fetch|network|load failed/i.test(message))) {
    return { kind: 'network', message: "Can't reach Pocky's server. Check your connection and try again." }
  }

  switch (code) {
    case 'over_sms_send_rate_limit':
    case 'over_request_rate_limit':
    case 'over_email_send_rate_limit': {
      const retryAfterSeconds = retryAfterFromMessage(message)
      return {
        kind: 'rate-limited',
        retryAfterSeconds,
        message: retryAfterSeconds
          ? `Too many attempts. Please wait ${retryAfterSeconds} seconds and try again.`
          : 'Too many attempts. Please wait a little and try again.',
      }
    }
    case 'otp_expired':
      return { kind: 'otp-invalid', message: "That code didn't work. It may be wrong or expired." }
    case 'otp_disabled':
    case 'signup_disabled':
      return { kind: 'not-configured', message: 'New sign-ups are paused on this Pocky server.' }
    case 'phone_provider_disabled':
      return { kind: 'not-configured', message: "Phone sign-in isn't set up on this Pocky server yet." }
    case 'provider_disabled':
      return { kind: 'not-configured', message: "Google sign-in isn't set up on this Pocky server yet." }
    case 'manual_linking_disabled':
      return { kind: 'not-configured', message: "Connecting another sign-in method isn't enabled on this Pocky server yet." }
    case 'sms_send_failed':
    case 'hook_timeout':
    case 'hook_timeout_after_retry':
    case 'hook_payload_invalid_content_type':
    case 'hook_payload_over_size_limit':
      return { kind: 'sms-failed', message: SMS_FAILED }
    case 'identity_already_exists':
      return {
        kind: 'conflict',
        message: 'That Google account is already connected to a different Pocky account.',
      }
    case 'phone_exists':
      return { kind: 'conflict', message: 'That phone number already belongs to another Pocky account.' }
    case 'single_identity_not_deletable':
      return { kind: 'conflict', message: 'You need at least one way to sign in.' }
    case 'validation_failed':
      if (/provider is not enabled|unsupported provider/i.test(message)) {
        return {
          kind: 'not-configured',
          message:
            context === 'phone' || context === 'otp'
              ? "Phone sign-in isn't set up on this Pocky server yet."
              : "Google sign-in isn't set up on this Pocky server yet.",
        }
      }
      if (/phone/i.test(message)) return { kind: 'invalid-input', message: "That phone number doesn't look right." }
      return { kind: 'invalid-input', message: 'Some details were not accepted. Please check and try again.' }
    case 'session_not_found':
    case 'session_expired':
    case 'refresh_token_not_found':
    case 'refresh_token_already_used':
    case 'bad_jwt':
    case 'user_not_found':
      return { kind: 'session-ended', message: 'Your session has ended. Please sign in again.' }
    default:
      break
  }

  if (status === 429) {
    const retryAfterSeconds = retryAfterFromMessage(message)
    return {
      kind: 'rate-limited',
      retryAfterSeconds,
      message: retryAfterSeconds
        ? `Too many attempts. Please wait ${retryAfterSeconds} seconds and try again.`
        : 'Too many attempts. Please wait a little and try again.',
    }
  }
  if (/hook|sms provider|error sending/i.test(message)) {
    return { kind: 'sms-failed', message: SMS_FAILED }
  }
  if (/expired|invalid/i.test(message) && context === 'otp') {
    return { kind: 'otp-invalid', message: "That code didn't work. It may be wrong or expired." }
  }
  if (/unsupported phone provider/i.test(message)) {
    return { kind: 'not-configured', message: "Phone sign-in isn't set up on this Pocky server yet." }
  }
  return { kind: 'unknown', message: 'Something went wrong. Please try again.' }
}

/** OAuth providers report failures in the callback URL's query string or hash. */
export function oauthErrorFromUrl(search: string, hash: string): { code: string; description: string } | null {
  const fromQuery = new URLSearchParams(search)
  const fromHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  const read = (key: string) => fromQuery.get(key) ?? fromHash.get(key)
  const error = read('error')
  const errorCode = read('error_code')
  if (!error && !errorCode) return null
  return { code: errorCode || error || 'unknown', description: read('error_description') ?? '' }
}

export function describeOAuthCallbackError(err: { code: string; description: string }): string {
  if (err.code === 'access_denied' || /denied|cancel/i.test(err.description)) {
    return 'Google sign-in was cancelled, so nothing was changed. You can try again whenever you like.'
  }
  if (err.code === 'identity_already_exists' || /already linked/i.test(err.description)) {
    return 'That Google account is already connected to a different Pocky account.'
  }
  if (err.code === 'provider_disabled' || /provider is not enabled/i.test(err.description)) {
    return "Google sign-in isn't set up on this Pocky server yet."
  }
  if (err.code === 'manual_linking_disabled') {
    return "Connecting another sign-in method isn't enabled on this Pocky server yet."
  }
  if (err.code === 'bad_oauth_state' || err.code === 'flow_state_not_found' || err.code === 'flow_state_expired') {
    return 'That sign-in link expired or was opened in a different browser. Please start again.'
  }
  // Supabase reached Google but Google refused to hand over the account: almost always a wrong
  // client secret (or a client deleted in Google Cloud) on the Pocky server, not a user mistake.
  if (/exchange external code|error getting user (profile|email) from external provider/i.test(err.description)) {
    return "Google sign-in isn't set up correctly on this Pocky server, so you weren't signed in. Please try again later."
  }
  return "We couldn't complete Google sign-in. Please try again."
}
