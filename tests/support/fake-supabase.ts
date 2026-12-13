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
import { handleReviseReceiptSplit, handleSplitReceipt } from '../../supabase/functions/_shared/split-receipt.ts'
import type { BillChargeKind } from '../../supabase/functions/_shared/bill-split.ts'

export const TEST_CONFIG: PublicConfig = {
  supabaseUrl: 'http://supabase.test',
  supabaseKey: 'sb_publishable_test_key_for_unit_tests',
  otpExpirySeconds: 300,
  otpResendSeconds: 60,
  firebase: null,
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
  // split-receipt runs the real request handler (the same bill splitter and checks as the deployed
  // function) against both in-memory backends: the receipt from one, the group from the other.
  // A body naming an expense is a correction of one (Phase 8): the same bill, divided again.
  groups.defineFunction('split-receipt', (body) =>
    typeof body === 'object' && body !== null && 'expenseId' in body
      ? handleReviseReceiptSplit(body, {
          authenticate: async () => TEST_USER_ID,
          loadExpense: async (id) => groups.splitVersion(id),
          loadGroup: async (groupId) => groups.groupForExpense(groupId),
          revise: async (args) => groups.reviseReceiptSplit(args),
        })
      : handleSplitReceipt(body, {
      authenticate: async () => TEST_USER_ID,
      loadReceipt: async (id) => {
        const r = receipts.receipts.find((x) => x.id === id)
        if (!r) return null
        return {
          userId: r.user_id,
          status: r.status,
          currency: r.currency,
          totalMinor: r.total_minor,
          roundOffMinor: r.round_off_minor,
          items: receipts.itemsOf(id).map((i) => ({ id: i.id, position: i.position, name: i.name, quantity: i.quantity, lineTotalMinor: i.line_total_minor })),
          charges: receipts.chargesOf(id).map((c) => ({
            id: c.id,
            position: c.position,
            kind: c.kind as BillChargeKind,
            label: c.label,
            amountMinor: c.amount_minor,
            included: c.included,
          })),
        }
      },
      loadGroup: async (groupId) => groups.groupForExpense(groupId),
      save: async (args) => {
        const r = receipts.receipts.find((x) => x.id === args.p_receipt_id)
        if (!r || r.user_id !== args.p_user_id) return { ok: false, code: '42501', message: 'You can only split your own receipts.' }
        if (r.personal_expense_id) return { ok: false, code: 'PKY28', message: "This receipt is attached to a personal expense, so it can't be split in a group too." }
        const saved = groups.saveReceiptSplit(args, {
          status: r.status,
          expenseId: r.expense_id,
          currency: r.currency,
          totalMinor: r.total_minor,
          roundOffMinor: r.round_off_minor,
          items: receipts.itemsOf(r.id).map((i) => ({ position: i.position, name: i.name, quantity: i.quantity, lineTotalMinor: i.line_total_minor })),
          charges: receipts.chargesOf(r.id).map((c) => ({ kind: c.kind, label: c.label, amountMinor: c.amount_minor, included: c.included })),
        })
        if (saved.error) return { ok: false, code: saved.error.code ?? null, message: saved.error.message }
        const id = saved.data as string
        const name = groups.groupName(args.p_group_id)
        r.expense_id = id
        r.split = { id, group_id: args.p_group_id, title: args.p_title, group: name ? { name } : null }
        return { ok: true, id }
      },
    }),
  )
  // A receipt attached to a personal expense (Phase 9A), as save_personal_expense checks it.
  groups.linkReceipts({
    check(receiptId, expenseId) {
      const r = receipts.receipts.find((x) => x.id === receiptId)
      if (!r || r.user_id !== TEST_USER_ID) return { code: '42501', message: 'You can only attach your own receipts.' }
      if (r.expense_id) return { code: 'PKY28', message: "This receipt has been split into a group expense, so it can't be a personal expense too." }
      if (r.personal_expense_id && r.personal_expense_id !== expenseId) return { code: 'PKY28', message: 'This receipt is already attached to another expense.' }
      if (r.status !== 'confirmed') return { code: 'PKY28', message: 'Check and confirm the receipt before attaching it.' }
      return null
    },
    set(receiptId, expenseId) {
      const r = receipts.receipts.find((x) => x.id === receiptId)
      if (r) r.personal_expense_id = expenseId
    },
  })
  receipts.onDelete((_receiptId, expenseId) => {
    const e = groups.personalExpenses.find((x) => x.id === expenseId)
    if (e) e.receipt_id = null
  })
  const rpc = vi.fn((fn: string, args?: Record<string, unknown>) => (receipts.handles(fn) ? receipts.rpc(fn, args) : groups.rpc(fn, args)))
  const functions = { invoke: vi.fn(groups.invoke) }
  const realtime = createFakeRealtime()

  const from = vi.fn((table: string) => {
    if (table === 'groups') return groups.table()
    if (table === 'receipts' || table === 'receipt_items' || table === 'receipt_charges') return receipts.table(table)
    if (table === 'personal_merchant_rules' || table === 'personal_expense_versions') return groups.personalTable(table)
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
