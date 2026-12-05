/**
 * Phone OTP authentication against the real local Supabase stack (GoTrue + Postgres).
 * SMS codes are delivered to the in-memory test sink via the local send-SMS hook.
 *
 * Requires: `npm run db:start` (stack running) and supabase/.env with the sink secret.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack, randomIndianMobile } from '../support/local-stack'
import {
  anonClient,
  authPhone,
  backdateOtp,
  dbClient,
  deleteUsers,
  profileRowCount,
  signInWithPhone,
  wrongCode,
} from './helpers'

let sink: SmsSink
let db: pg.Client
const createdUserIds = new Set<string>()

async function authUserFor(phone: string) {
  const { rows } = await db.query<{ id: string; phone_confirmed_at: Date | null }>(
    'select id, phone_confirmed_at from auth.users where phone = $1',
    [authPhone(phone)],
  )
  for (const r of rows) createdUserIds.add(r.id)
  return rows
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  db = await dbClient()
})

afterAll(async () => {
  await deleteUsers(createdUserIds)
  await sink?.stop()
  await db?.end()
})

describe('new user registers with phone OTP', () => {
  it('requesting a code creates no Pocky profile; verifying creates exactly one', async () => {
    const phone = randomIndianMobile()
    const client = anonClient()
    const sentAfter = Date.now() - 1000

    const { error } = await client.auth.signInWithOtp({ phone })
    expect(error).toBeNull()
    const otp = await sink.waitForCode(phone, { after: sentAfter })
    expect(otp).toMatch(/^\d{6}$/)

    // GoTrue has an *unconfirmed* auth user now; Pocky must not have a profile for it.
    const [pendingUser] = await authUserFor(phone)
    expect(pendingUser?.phone_confirmed_at).toBeNull()
    expect(await profileRowCount(db, pendingUser!.id)).toBe(0)

    const { data, error: verifyError } = await client.auth.verifyOtp({ phone, token: otp, type: 'sms' })
    expect(verifyError).toBeNull()
    expect(data.session?.access_token).toBeTruthy()
    expect(data.user?.id).toBe(pendingUser!.id)

    const { data: profile, error: profileError } = await client.from('profiles').select('*').eq('id', data.user!.id).single()
    expect(profileError).toBeNull()
    expect(profile).toMatchObject({
      id: data.user!.id,
      phone_number: phone,
      auth_provider: 'phone',
      email: null,
      full_name: null,
      avatar_url: null,
      onboarding_completed: false,
    })
    expect(await profileRowCount(db, data.user!.id)).toBe(1)
  })
})

describe('invalid and expired codes', () => {
  it('rejects a wrong code, issues no session and creates no profile', async () => {
    const phone = randomIndianMobile()
    const client = anonClient()
    const sentAfter = Date.now() - 1000
    await client.auth.signInWithOtp({ phone })
    const otp = await sink.waitForCode(phone, { after: sentAfter })

    const { data, error } = await client.auth.verifyOtp({ phone, token: wrongCode(otp), type: 'sms' })
    expect(error?.code).toBe('otp_expired') // GoTrue reports wrong and expired codes identically
    expect(data.session).toBeNull()
    const [user] = await authUserFor(phone)
    expect(user?.phone_confirmed_at).toBeNull()
    expect(await profileRowCount(db, user!.id)).toBe(0)
  })

  it('rejects the right code once it has expired', async () => {
    const phone = randomIndianMobile()
    const client = anonClient()
    const sentAfter = Date.now() - 1000
    await client.auth.signInWithOtp({ phone })
    const otp = await sink.waitForCode(phone, { after: sentAfter })

    // Make the code older than any expiry window (local GoTrue uses 6000 s, hosted 300 s).
    await backdateOtp(db, phone, 3 * 60 * 60)
    const { data, error } = await client.auth.verifyOtp({ phone, token: otp, type: 'sms' })
    expect(error?.code).toBe('otp_expired')
    expect(data.session).toBeNull()
    const [user] = await authUserFor(phone)
    expect(await profileRowCount(db, user!.id)).toBe(0)
  })

  it('a resent code replaces the previous one', async () => {
    const phone = randomIndianMobile()
    const client = anonClient()
    let after = Date.now() - 1000
    await client.auth.signInWithOtp({ phone })
    const first = await sink.waitForCode(phone, { after })

    await backdateOtp(db, phone, 120) // past the 60 s resend interval
    after = Date.now()
    await client.auth.signInWithOtp({ phone })
    const second = await sink.waitForCode(phone, { after })

    if (first !== second) {
      const old = await client.auth.verifyOtp({ phone, token: first, type: 'sms' })
      expect(old.error?.code).toBe('otp_expired')
    }
    const fresh = await client.auth.verifyOtp({ phone, token: second, type: 'sms' })
    expect(fresh.error).toBeNull()
    expect(fresh.data.session).toBeTruthy()
    await authUserFor(phone)
  })
})

describe('rate limits', () => {
  it('refuses a second SMS to the same number within the resend interval', async () => {
    const phone = randomIndianMobile()
    const client = anonClient()
    const after = Date.now() - 1000
    expect((await client.auth.signInWithOtp({ phone })).error).toBeNull()
    await sink.waitForCode(phone, { after })

    const again = await client.auth.signInWithOtp({ phone })
    expect(again.error?.status).toBe(429)
    expect(again.error?.code).toBe('over_sms_send_rate_limit')
    expect(sink.countFor(phone)).toBe(1)
    await authUserFor(phone)
  })
})

describe('existing phone user signs in again', () => {
  it('returns the same account and keeps the profile untouched', async () => {
    const first = await signInWithPhone(sink)
    createdUserIds.add(first.user.id)
    const { data: onboarded, error: updateError } = await first.client
      .from('profiles')
      .update({ full_name: 'Priya Sharma', avatar_emoji: '🌼', onboarding_completed: true })
      .eq('id', first.user.id)
      .select('*')
      .single()
    expect(updateError).toBeNull()
    await first.client.auth.signOut({ scope: 'local' })

    await backdateOtp(db, first.phone, 120)
    const second = await signInWithPhone(sink, first.phone)
    expect(second.user.id).toBe(first.user.id)

    const { data: profile } = await second.client.from('profiles').select('*').eq('id', second.user.id).single()
    expect(profile).toMatchObject({
      full_name: 'Priya Sharma',
      avatar_emoji: '🌼',
      onboarding_completed: true,
      phone_number: first.phone,
      created_at: onboarded!.created_at,
    })
    expect(await profileRowCount(db, first.user.id)).toBe(1)
  })
})

describe('sessions', () => {
  it('refreshes tokens, and sign-out revokes the session on the server', async () => {
    const { client, user, session } = await signInWithPhone(sink)
    createdUserIds.add(user.id)

    const refreshed = await client.auth.refreshSession({ refresh_token: session.refresh_token })
    expect(refreshed.error).toBeNull()
    const current = refreshed.data.session!
    expect(current.access_token).toBeTruthy()

    const { error: signOutError } = await client.auth.signOut({ scope: 'local' })
    expect(signOutError).toBeNull()

    // The refresh token is revoked…
    const reuse = await anonClient().auth.refreshSession({ refresh_token: current.refresh_token })
    expect(reuse.error).toBeTruthy()
    expect(reuse.data.session).toBeNull()
    // …and the Auth server no longer accepts the old access token's session.
    const { apiUrl, publishableKey } = readLocalStack()
    const res = await fetch(`${apiUrl}/auth/v1/user`, {
      headers: { apikey: publishableKey, Authorization: `Bearer ${current.access_token}` },
    })
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error_code?: string }).error_code).toBe('session_not_found')
    // supabase-js reports that as a missing session (the app then clears local state).
    const check = await anonClient().auth.getUser(current.access_token)
    expect(check.error?.name).toBe('AuthSessionMissingError')
  })
})

describe('sign out everywhere', () => {
  it('revokes the sessions on every device, not just the current one', async () => {
    const laptop = await signInWithPhone(sink)
    createdUserIds.add(laptop.user.id)
    await backdateOtp(db, laptop.phone, 120)
    const phone = await signInWithPhone(sink, laptop.phone) // same user, second device
    expect(phone.user.id).toBe(laptop.user.id)

    const { error } = await laptop.client.auth.signOut({ scope: 'global' })
    expect(error).toBeNull()

    // The other device's refresh token no longer works.
    const other = await anonClient().auth.refreshSession({ refresh_token: phone.session.refresh_token })
    expect(other.error).toBeTruthy()
    expect(other.data.session).toBeNull()
  })
})

describe('adding or changing a phone number on an existing account', () => {
  it('only reaches the profile after the new number is verified, and cannot take another user’s number', async () => {
    const owner = await signInWithPhone(sink)
    const other = await signInWithPhone(sink)
    createdUserIds.add(owner.user.id)
    createdUserIds.add(other.user.id)

    // Someone else's verified number is refused outright.
    const taken = await owner.client.auth.updateUser({ phone: other.phone })
    expect(taken.error?.code).toBe('phone_exists')

    const newPhone = randomIndianMobile()
    const after = Date.now() - 1000
    const { error } = await owner.client.auth.updateUser({ phone: newPhone })
    expect(error).toBeNull()
    const otp = await sink.waitForCode(newPhone, { after })

    // Pending, unverified: the profile still shows the old verified number.
    const before = await owner.client.from('profiles').select('phone_number').eq('id', owner.user.id).single()
    expect(before.data?.phone_number).toBe(owner.phone)

    const bad = await owner.client.auth.verifyOtp({ phone: newPhone, token: wrongCode(otp), type: 'phone_change' })
    expect(bad.error).toBeTruthy()
    const stillOld = await owner.client.from('profiles').select('phone_number').eq('id', owner.user.id).single()
    expect(stillOld.data?.phone_number).toBe(owner.phone)

    const good = await owner.client.auth.verifyOtp({ phone: newPhone, token: otp, type: 'phone_change' })
    expect(good.error).toBeNull()
    const after2 = await owner.client.from('profiles').select('phone_number').eq('id', owner.user.id).single()
    expect(after2.data?.phone_number).toBe(newPhone)
    expect(await profileRowCount(db, owner.user.id)).toBe(1)
  })
})
