import { describe, expect, it } from 'vitest'
import { isLocalDevelopment, LOCAL_SMS_HELP, sendCodeErrorMessage } from './localDev'

const hookDown = { name: 'AuthApiError', code: 'hook_timeout_after_retry', message: 'Failed to reach hook after maximum retries', status: 422 }

describe('local development hints', () => {
  it('only applies to the dev server talking to a Supabase stack on this machine', () => {
    expect(isLocalDevelopment({ supabaseUrl: 'http://127.0.0.1:54321' }, true)).toBe(true)
    expect(isLocalDevelopment({ supabaseUrl: 'http://localhost:54321' }, true)).toBe(true)
    expect(isLocalDevelopment({ supabaseUrl: 'http://127.0.0.1:54321' }, false)).toBe(false)
    expect(isLocalDevelopment({ supabaseUrl: 'https://abcd.supabase.co' }, true)).toBe(false)
  })

  it('explains how to get a code locally when the local stack cannot send one', () => {
    expect(sendCodeErrorMessage(hookDown, { supabaseUrl: 'http://127.0.0.1:54321' }).message).toContain(LOCAL_SMS_HELP)
  })

  it('never shows the local hint against a hosted project or for other errors', () => {
    expect(sendCodeErrorMessage(hookDown, { supabaseUrl: 'https://abcd.supabase.co' }).message).not.toContain('Local development')
    const rateLimited = { name: 'AuthApiError', code: 'over_sms_send_rate_limit', message: 'only request this after 30 seconds', status: 429 }
    const result = sendCodeErrorMessage(rateLimited, { supabaseUrl: 'http://127.0.0.1:54321' })
    expect(result.message).not.toContain('Local development')
    expect(result.retryAfterSeconds).toBe(30)
  })
})
