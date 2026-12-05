/**
 * Row Level Security and column privileges on public.profiles, exercised through the real Data
 * API with real user sessions (two phone users) against the local Supabase stack.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { anonClient, dbClient, deleteUsers, profileRowCount, signInWithPhone, type Client } from './helpers'

let sink: SmsSink
let db: pg.Client
let alice: { client: Client; userId: string; phone: string }
let bob: { client: Client; userId: string; phone: string }

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  db = await dbClient()
  const a = await signInWithPhone(sink)
  const b = await signInWithPhone(sink)
  alice = { client: a.client, userId: a.user.id, phone: a.phone }
  bob = { client: b.client, userId: b.user.id, phone: b.phone }
  await bob.client.from('profiles').update({ full_name: 'Bob', avatar_emoji: '🎸', onboarding_completed: true }).eq('id', bob.userId)
})

afterAll(async () => {
  await deleteUsers([alice?.userId, bob?.userId].filter(Boolean) as string[])
  await sink?.stop()
  await db?.end()
})

describe('reading profiles', () => {
  it('a user sees only their own profile', async () => {
    const { data, error } = await alice.client.from('profiles').select('id, phone_number')
    expect(error).toBeNull()
    expect(data).toEqual([{ id: alice.userId, phone_number: alice.phone }])
  })

  it("a user cannot read another user's profile, even by id", async () => {
    const { data, error } = await alice.client.from('profiles').select('*').eq('id', bob.userId)
    expect(error).toBeNull()
    expect(data).toEqual([])
  })

  it('signed-out visitors cannot read profiles at all', async () => {
    const { data, error } = await anonClient().from('profiles').select('*')
    expect(data).toBeNull()
    expect(error?.code).toBe('42501') // permission denied
  })
})

describe('changing profiles', () => {
  it('a user can update their own name, avatar and onboarding flag', async () => {
    const { data, error } = await alice.client
      .from('profiles')
      .update({ full_name: 'Alice Iyer', avatar_emoji: '🦊', onboarding_completed: true })
      .eq('id', alice.userId)
      .select('full_name, avatar_emoji, onboarding_completed, created_at, updated_at')
      .single()
    expect(error).toBeNull()
    expect(data).toMatchObject({ full_name: 'Alice Iyer', avatar_emoji: '🦊', onboarding_completed: true })
    expect(new Date(data!.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(data!.created_at).getTime())
  })

  it("a user cannot change someone else's profile", async () => {
    const { data, error } = await alice.client.from('profiles').update({ full_name: 'Hacked' }).eq('id', bob.userId).select('id')
    expect(error).toBeNull()
    expect(data).toEqual([]) // RLS: no row matched
    const { rows } = await db.query('select full_name from public.profiles where id = $1', [bob.userId])
    expect(rows[0]?.full_name).toBe('Bob')
  })

  it.each([
    ['email', { email: 'attacker@example.com' }],
    ['phone_number', { phone_number: '+919999999999' }],
    ['auth_provider', { auth_provider: 'google' }],
    ['avatar_url', { avatar_url: 'https://evil.example/x.png' }],
    ['created_at', { created_at: '2000-01-01T00:00:00Z' }],
    ['id', { id: '00000000-0000-4000-8000-000000000000' }],
  ])('identity field %s cannot be changed by the client', async (_field, patch) => {
    const { error } = await alice.client.from('profiles').update(patch as never).eq('id', alice.userId)
    expect(error?.code).toBe('42501')
    const { rows } = await db.query('select email, phone_number, auth_provider, avatar_url from public.profiles where id = $1', [alice.userId])
    expect(rows[0]).toMatchObject({ email: null, phone_number: alice.phone, auth_provider: 'phone', avatar_url: null })
  })

  it('clients cannot create or delete profiles', async () => {
    const insert = await alice.client
      .from('profiles')
      .insert({ id: '00000000-0000-4000-8000-000000000001', auth_provider: 'phone' })
    expect(insert.error?.code).toBe('42501')
    const del = await alice.client.from('profiles').delete().eq('id', alice.userId)
    expect(del.error?.code).toBe('42501')
    expect(await profileRowCount(db, alice.userId)).toBe(1)
  })

  it('the database rejects invalid values even if the UI is bypassed', async () => {
    const control = await alice.client.from('profiles').update({ full_name: 'Bad\u0007Name' }).eq('id', alice.userId)
    expect(control.error?.code).toBe('23514')
    const padded = await alice.client.from('profiles').update({ full_name: '  padded  ' }).eq('id', alice.userId)
    expect(padded.error?.code).toBe('23514')
    const textAvatar = await alice.client.from('profiles').update({ avatar_emoji: 'hello' }).eq('id', alice.userId)
    expect(textAvatar.error?.code).toBe('23514')
    const noName = await alice.client.from('profiles').update({ full_name: null }).eq('id', alice.userId)
    expect(noName.error?.code).toBe('23514') // onboarded users must keep a name
  })

  it('onboarding cannot be undone', async () => {
    const { error } = await alice.client.from('profiles').update({ onboarding_completed: false }).eq('id', alice.userId)
    expect(error?.code).toBe('23514')
  })
})
