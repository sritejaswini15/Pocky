/**
 * TEST-ONLY fake of the small part of the Supabase client the UI uses. It lets unit tests drive
 * auth events and server responses deterministically. It must never be imported by app code.
 */
import { vi } from 'vitest'
import type { AuthChangeEvent, Session, User } from '@supabase/supabase-js'
import type { PockyClient } from '../../src/lib/supabase'
import type { PublicConfig } from '../../src/lib/env'
import type { Profile } from '../../src/lib/profile'
import { createFakeGroups } from './fake-groups'
import { createFakeRealtime } from './fake-realtime'
import { createFakeReceipts } from './fake-receipts'

export const TEST_CONFIG: PublicConfig = {
  supabaseUrl: 'http://supabase.test',
  supabaseKey: 'sb_publishable_test_key_for_unit_tests',
  otpExpirySeconds: 300,
  otpResendSeconds: 60,
}

export const TEST_USER_ID = '11111111-1111-4111-8111-111111111111'

export function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: TEST_USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: { provider: 'phone', providers: ['phone'] },
    user_metadata: {},
    identities: [],
    created_at: '2026-12-01T10:00:00Z',
    phone: '919876543210',
    ...overrides,
  } as User
}

export function makeSession(user: User = makeUser()): Session {
  return {
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user,
  }
}

export function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: TEST_USER_ID,
    full_name: null,
    email: null,
    phone_number: '+919876543210',
    avatar_url: null,
    avatar_emoji: null,
    auth_provider: 'phone',
    onboarding_completed: false,
    upi_id: null,
    created_at: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    ...overrides,
  }
}

type Result<T> = Promise<{ data: T; error: unknown }>
const ok = <T>(data: T) => Promise.resolve({ data, error: null })

export function createFakeSupabase(initial: { session?: Session | null; profile?: Profile | null } = {}) {
  let session: Session | null = initial.session ?? null
  let profile: Profile | null = initial.profile ?? null
  let profileError: { code?: string; message: string } | null = null
  const listeners = new Set<(event: AuthChangeEvent, session: Session | null) => void>()

  const emit = (event: AuthChangeEvent, next: Session | null) => {
    session = next
    for (const l of listeners) l(event, next)
  }

  const auth = {
    onAuthStateChange: vi.fn((cb: (event: AuthChangeEvent, session: Session | null) => void) => {
      listeners.add(cb)
      queueMicrotask(() => cb('INITIAL_SESSION', session))
      return { data: { subscription: { unsubscribe: vi.fn(() => listeners.delete(cb)) } } }
    }),
    getUser: vi.fn((): Result<{ user: User | null }> => ok({ user: session?.user ?? null })),
    signInWithOAuth: vi.fn((): Result<{ provider: string; url: string | null }> =>
      ok({ provider: 'google', url: 'https://accounts.google.test/o/oauth2/auth?fake=1' }),
    ),
    linkIdentity: vi.fn((): Result<{ provider: string; url: string | null }> =>
      ok({ provider: 'google', url: 'https://accounts.google.test/o/oauth2/auth?link=1' }),
    ),
    signInWithOtp: vi.fn((): Result<{ user: null; session: null }> => ok({ user: null, session: null })),
    verifyOtp: vi.fn((): Result<{ user: User | null; session: Session | null }> => {
      const next = makeSession()
      queueMicrotask(() => emit('SIGNED_IN', next))
      return ok({ user: next.user, session: next })
    }),
    resend: vi.fn((): Result<object> => ok({})),
    updateUser: vi.fn((): Result<{ user: User | null }> => ok({ user: session?.user ?? null })),
    signOut: vi.fn(async () => {
      emit('SIGNED_OUT', null)
      return { error: null }
    }),
  }

  const groups = createFakeGroups({
    id: TEST_USER_ID,
    get name() {
      return profile?.full_name ?? 'Test User'
    },
    get emoji() {
      return profile?.avatar_emoji ?? null
    },
  })
  const receipts = createFakeReceipts({ id: TEST_USER_ID })
  const rpc = vi.fn((fn: string, args?: Record<string, unknown>) => (receipts.handles(fn) ? receipts.rpc(fn, args) : groups.rpc(fn, args)))
  const functions = { invoke: vi.fn(groups.invoke) }
  const realtime = createFakeRealtime()

  const from = vi.fn((table: string) => {
    if (table === 'groups') return groups.table()
    if (table === 'receipts' || table === 'receipt_items' || table === 'receipt_charges') return receipts.table(table)
    let patch: Partial<Profile> | null = null
    const builder = {
      select: () => builder,
      eq: () => builder,
      update: (p: Partial<Profile>) => {
        patch = p
        return builder
      },
      maybeSingle: () => Promise.resolve(profileError ? { data: null, error: profileError } : { data: profile, error: null }),
      single: () => {
        if (profileError) return Promise.resolve({ data: null, error: profileError })
        if (patch && profile) profile = { ...profile, ...patch, updated_at: new Date().toISOString() }
        return Promise.resolve({ data: profile, error: null })
      },
    }
    return builder
  })

  return {
    client: { auth, from, rpc, functions, storage: receipts.storage, channel: realtime.channel, removeChannel: realtime.removeChannel } as unknown as PockyClient,
    auth,
    from,
    rpc,
    functions,
    /** In-memory groups backend (see fake-groups.ts). */
    groups,
    /** Live channels (see fake-realtime.ts). */
    realtime,
    /** In-memory receipts and their photos (see fake-receipts.ts). */
    receipts,
    emit,
    setProfile(next: Profile | null) {
      profile = next
    },
    setProfileError(next: { code?: string; message: string } | null) {
      profileError = next
    },
    get profile() {
      return profile
    },
  }
}

export type FakeSupabase = ReturnType<typeof createFakeSupabase>

/** An AuthApiError-shaped object as returned by supabase-js. */
export function authApiError(code: string, message: string, status = 400) {
  return Object.assign(new Error(message), { name: 'AuthApiError', __isAuthError: true, code, status })
}
