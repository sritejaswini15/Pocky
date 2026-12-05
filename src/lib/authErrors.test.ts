import { describe, expect, it } from 'vitest'
import { describeAuthError, describeOAuthCallbackError, oauthErrorFromUrl } from './authErrors'

const apiError = (code: string, message: string, status = 400) => ({ name: 'AuthApiError', code, message, status })

describe('describeAuthError', () => {
  it('treats expired and invalid OTPs the same way the server does', () => {
    expect(describeAuthError(apiError('otp_expired', 'Token has expired or is invalid', 403), 'otp')).toMatchObject({ kind: 'otp-invalid' })
  })

  it('surfaces server rate limits with the wait time', () => {
    const e = describeAuthError(apiError('over_sms_send_rate_limit', 'For security purposes, you can only request this after 42 seconds.', 429))
    expect(e).toMatchObject({ kind: 'rate-limited', retryAfterSeconds: 42 })
    expect(e.message).toContain('42 seconds')
    expect(describeAuthError({ status: 429, message: 'Too many requests' })).toMatchObject({ kind: 'rate-limited' })
  })

  it('explains unconfigured providers honestly', () => {
    expect(describeAuthError(apiError('validation_failed', 'Unsupported provider: provider is not enabled'), 'google').message).toMatch(/Google sign-in isn't set up/)
    expect(describeAuthError(apiError('phone_provider_disabled', 'Unsupported phone provider'), 'phone').message).toMatch(/Phone sign-in isn't set up/)
    expect(describeAuthError(apiError('manual_linking_disabled', 'Manual linking is disabled')).kind).toBe('not-configured')
  })

  it('reports conflicts without merging accounts', () => {
    expect(describeAuthError(apiError('identity_already_exists', 'Identity is already linked to another user')).message).toMatch(/different Pocky account/)
    expect(describeAuthError(apiError('phone_exists', 'Phone already registered', 422)).message).toMatch(/another Pocky account/)
  })

  it('maps network failures and ended sessions', () => {
    expect(describeAuthError({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }).kind).toBe('network')
    expect(describeAuthError(apiError('session_not_found', 'Session from session_id claim in JWT does not exist', 403)).kind).toBe('session-ended')
  })

  it('reports SMS delivery failures (provider or send-SMS hook) as their own kind', () => {
    expect(describeAuthError(apiError('hook_timeout_after_retry', 'Failed to reach hook after maximum retries', 422), 'phone')).toMatchObject({
      kind: 'sms-failed',
      message: expect.stringMatching(/couldn't send a code/),
    })
    expect(describeAuthError(apiError('sms_send_failed', 'Error sending confirmation OTP to provider', 500), 'phone').kind).toBe('sms-failed')
  })

  it('never echoes the submitted code back', () => {
    const e = describeAuthError(apiError('otp_expired', 'Token 123456 has expired or is invalid', 403), 'otp')
    expect(e.message).not.toContain('123456')
  })
})

describe('OAuth callback errors', () => {
  it('reads errors from the query string or the hash', () => {
    expect(oauthErrorFromUrl('?error=access_denied&error_description=User+denied', '')).toEqual({ code: 'access_denied', description: 'User denied' })
    expect(oauthErrorFromUrl('', '#error=server_error&error_code=identity_already_exists&error_description=x')).toEqual({ code: 'identity_already_exists', description: 'x' })
    expect(oauthErrorFromUrl('?code=abc', '')).toBeNull()
  })

  it('explains cancellation and linking conflicts', () => {
    expect(describeOAuthCallbackError({ code: 'access_denied', description: '' })).toMatch(/cancelled/)
    expect(describeOAuthCallbackError({ code: 'identity_already_exists', description: '' })).toMatch(/different Pocky account/)
    expect(describeOAuthCallbackError({ code: 'flow_state_expired', description: '' })).toMatch(/different browser/)
  })

  it('blames the server configuration, not the user, when Google refuses the code exchange', () => {
    // What Supabase Auth reports when the Google client secret is wrong. The description carries
    // Google's one-time code, which must not be shown.
    const message = describeOAuthCallbackError({ code: 'unexpected_failure', description: 'Unable to exchange external code: 4/0AQSTgQ-secretish' })
    expect(message).toMatch(/isn't set up correctly/)
    expect(message).not.toContain('4/0AQ')
  })
})
