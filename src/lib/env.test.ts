import { describe, expect, it } from 'vitest'
import { isSecretKey, readPublicConfig } from './env'

const b64url = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const jwt = (payload: object) => `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url(payload)}.signature`

describe('readPublicConfig', () => {
  it('reports what is missing instead of starting with fake data', () => {
    const result = readPublicConfig({})
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.problems.join(' ')).toMatch(/VITE_SUPABASE_URL/)
      expect(result.problems.join(' ')).toMatch(/VITE_SUPABASE_PUBLISHABLE_KEY/)
    }
  })

  it('accepts a URL + publishable key and applies OTP defaults', () => {
    const result = readPublicConfig({
      VITE_SUPABASE_URL: 'http://127.0.0.1:54321/',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz',
    })
    expect(result).toEqual({
      ok: true,
      config: {
        supabaseUrl: 'http://127.0.0.1:54321',
        supabaseKey: 'sb_publishable_abcdefghijklmnopqrstuvwxyz',
        otpExpirySeconds: 300,
        otpResendSeconds: 60,
      },
    })
  })

  it('refuses a service-role / secret key in the browser', () => {
    const secret = readPublicConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_secret_abcdefghijklmnopqrstuvwxyz' })
    expect(secret.ok).toBe(false)
    const legacy = readPublicConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ role: 'service_role' }) })
    expect(legacy.ok).toBe(false)
  })

  it('accepts the legacy anon JWT', () => {
    expect(isSecretKey(jwt({ role: 'anon' }))).toBe(false)
    expect(readPublicConfig({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: jwt({ role: 'anon' }) }).ok).toBe(true)
  })

  it('rejects non-http URLs and out-of-range OTP settings', () => {
    expect(readPublicConfig({ VITE_SUPABASE_URL: 'javascript:alert(1)', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz' }).ok).toBe(false)
    expect(
      readPublicConfig({
        VITE_SUPABASE_URL: 'https://x.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz',
        VITE_OTP_EXPIRY_SECONDS: '5',
      }).ok,
    ).toBe(false)
  })
})
