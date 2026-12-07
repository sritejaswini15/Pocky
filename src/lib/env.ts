/// <reference types="vite/client" />
import { z } from 'zod'

/** Public, browser-safe configuration. Secrets never belong here. */
export type PublicConfig = {
  supabaseUrl: string
  supabaseKey: string
  /** Must match Auth → Phone → SMS OTP expiry on the Supabase project. */
  otpExpirySeconds: number
  /** Must match Auth → Phone → minimum interval between SMS (max_frequency). */
  otpResendSeconds: number
}

export type ConfigResult = { ok: true; config: PublicConfig } | { ok: false; problems: string[] }

const optionalInt = (fallback: number, min: number, max: number) =>
  z.preprocess(
    (v) => (v === '' || v === undefined || v === null ? undefined : v),
    z.coerce.number().int().min(min).max(max).default(fallback),
  )

const envSchema = z.object({
  VITE_SUPABASE_URL: z.url({
    protocol: /^https?$/,
    error: 'VITE_SUPABASE_URL is missing or is not an http(s) URL.',
  }),
  VITE_SUPABASE_PUBLISHABLE_KEY: z
    .string({ error: 'VITE_SUPABASE_PUBLISHABLE_KEY is missing.' })
    .trim()
    .min(20, 'VITE_SUPABASE_PUBLISHABLE_KEY is missing or too short.'),
  VITE_OTP_EXPIRY_SECONDS: optionalInt(300, 30, 3600),
  VITE_OTP_RESEND_SECONDS: optionalInt(60, 5, 600),
})

/**
 * A service-role / secret key bypasses Row Level Security. It must never reach a browser bundle,
 * so the app refuses to start with one rather than silently running with admin rights.
 */
export function isSecretKey(key: string): boolean {
  if (key.startsWith('sb_secret_')) return true
  const parts = key.split('.')
  if (parts.length !== 3 || !parts[1]) return false
  try {
    const payload: unknown = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof payload === 'object' && payload !== null && (payload as { role?: unknown }).role === 'service_role'
  } catch {
    return false
  }
}

export function readPublicConfig(env: Record<string, unknown> = import.meta.env): ConfigResult {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    return { ok: false, problems: [...new Set(parsed.error.issues.map((i) => i.message))] }
  }
  const data = parsed.data
  if (isSecretKey(data.VITE_SUPABASE_PUBLISHABLE_KEY)) {
    return {
      ok: false,
      problems: [
        'VITE_SUPABASE_PUBLISHABLE_KEY is a secret (service-role) key. Use the publishable/anon key; secret keys must never be shipped to the browser.',
      ],
    }
  }
  return {
    ok: true,
    config: {
      supabaseUrl: data.VITE_SUPABASE_URL.replace(/\/+$/, ''),
      supabaseKey: data.VITE_SUPABASE_PUBLISHABLE_KEY,
      otpExpirySeconds: data.VITE_OTP_EXPIRY_SECONDS,
      otpResendSeconds: data.VITE_OTP_RESEND_SECONDS,
    },
  }
}
