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
        firebase: null,
      },
    })
  })

  it('reads the Firebase web configuration for push notifications only when all five values are set', () => {
    const base = { VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_abcdefghijklmnopqrstuvwxyz' }
    const firebase = {
      VITE_FIREBASE_API_KEY: ' AIzaSyExample ',
      VITE_FIREBASE_PROJECT_ID: 'pocky-app',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '1234567890',
      VITE_FIREBASE_APP_ID: '1:1234567890:web:abc',
      VITE_FIREBASE_VAPID_KEY: 'BExampleVapidKey',
    }
    const full = readPublicConfig({ ...base, ...firebase })
    expect(full.ok && full.config.firebase).toEqual({
      apiKey: 'AIzaSyExample',
      projectId: 'pocky-app',
      messagingSenderId: '1234567890',
      appId: '1:1234567890:web:abc',
      vapidKey: 'BExampleVapidKey',
    })
    const partial = readPublicConfig({ ...base, ...firebase, VITE_FIREBASE_VAPID_KEY: '' })
    expect(partial.ok && partial.config.firebase).toBeNull()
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
