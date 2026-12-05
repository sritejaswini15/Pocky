import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { Database } from './database.types'
import type { PublicConfig } from './env'
import { OAUTH_CALLBACK_PATH } from './browser'

export type PockyClient = SupabaseClient<Database>

/** localStorage key of the Supabase Auth session (access + refresh token). */
export const AUTH_STORAGE_KEY = 'pocky-auth'

export function createPockyClient(config: PublicConfig): PockyClient {
  return createClient<Database>(config.supabaseUrl, config.supabaseKey, {
    auth: {
      // PKCE: the OAuth callback carries a one-time code, not tokens in the URL.
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: true,
      // PKCE codes are only exchanged when this browser started the flow (code verifier present).
      // Token/error fragments are only honoured on the callback route, nowhere else.
      detectSessionInUrl: (url, params) =>
        url.pathname === OAUTH_CALLBACK_PATH &&
        Boolean(params.access_token || params.error || params.error_description || params.error_code),
      storageKey: AUTH_STORAGE_KEY,
    },
  })
}

/** Removes this device's stored session without a network call (used if sign-out can't reach the server). */
export function clearStoredSession(storage: Storage = localStorage): void {
  for (const key of [AUTH_STORAGE_KEY, `${AUTH_STORAGE_KEY}-code-verifier`, `${AUTH_STORAGE_KEY}-user`]) {
    storage.removeItem(key)
  }
}

/** Public Auth settings: which providers this Supabase project has switched on. */
export type AuthAvailability = { google: boolean; phone: boolean }

export async function fetchAuthAvailability(config: PublicConfig, signal?: AbortSignal): Promise<AuthAvailability> {
  const res = await fetch(`${config.supabaseUrl}/auth/v1/settings`, {
    headers: { apikey: config.supabaseKey },
    signal,
  })
  if (!res.ok) throw new Error(`Auth settings request failed (${res.status})`)
  const body: unknown = await res.json()
  const external =
    typeof body === 'object' && body !== null && 'external' in body && typeof body.external === 'object'
      ? (body.external as Record<string, unknown>)
      : {}
  return { google: external.google === true, phone: external.phone === true }
}
