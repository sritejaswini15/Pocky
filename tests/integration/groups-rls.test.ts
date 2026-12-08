/**
 * Groups through the real Data API with real user sessions (two phone users) against the local
 * Supabase stack: creation, idempotency, membership-based RLS, admin-only changes, archive, leave
 * and delete. The full rule set is covered in supabase/tests/groups.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { anonClient, dbClient, deleteUsers, deleteTestGroups, signInWithPhone, type Client } from './helpers'

let sink: SmsSink
let db: pg.Client
let asha: { client: Client; userId: string; phone: string }
let bilal: { client: Client; userId: string; phone: string }
const createdGroups: string[] = []

async function onboard(client: Client, userId: string, name: string) {
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', userId)
  if (error) throw error
}

async function create(client: Client, name: string, requestId = randomUUID()) {
  const { data, error } = await client.rpc('create_group', { p_name: name, p_emoji: '🏖️', p_theme: 'peach', p_request_id: requestId })
  if (error) throw error
  createdGroups.push(data)
  return data
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  db = await dbClient()
  const a = await signInWithPhone(sink)
  const b = await signInWithPhone(sink)
  asha = { client: a.client, userId: a.user.id, phone: a.phone }
  bilal = { client: b.client, userId: b.user.id, phone: b.phone }
  await onboard(asha.client, asha.userId, 'Asha')
  await onboard(bilal.client, bilal.userId, 'Bilal')
})

afterAll(async () => {
  // Groups outlive their members' accounts (created_by is set null), so remove them explicitly.
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers([asha?.userId, bilal?.userId].filter(Boolean) as string[])
  await sink?.stop()
  await db?.end()
})

describe('creating and listing groups', () => {
  it('creates a group with the creator as admin, and lists it with its card details', async () => {
    const id = await create(asha.client, 'Goa Trip')
    const { data, error } = await asha.client.rpc('list_my_groups').eq('id', id).single()
    expect(error).toBeNull()
    expect(data).toMatchObject({
      name: 'Goa Trip',
      emoji: '🏖️',
      theme: 'peach',
      status: 'active',
      created_by: asha.userId,
      my_role: 'admin',
      member_count: 1,
      my_balance_paise: 0,
    })
    expect(data!.last_activity).toMatchObject({ kind: 'group_created', actor_id: asha.userId, actor_name: 'Asha' })
  })

  it('repeating a request returns the same group instead of creating a second one', async () => {
    const requestId = randomUUID()
    const first = await create(asha.client, 'Roommates', requestId)
    const second = await create(asha.client, 'Roommates', requestId)
    expect(second).toBe(first)
    const { rows } = await db.query('select count(*)::int as n from public.groups where created_by = $1 and name = $2', [asha.userId, 'Roommates'])
    expect(rows[0].n).toBe(1)
  })

  it('validates names on the server too', async () => {
    const { error } = await asha.client.rpc('create_group', { p_name: '  ', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
    expect(error?.code).toBe('23514')
  })

  it('signed-out visitors cannot create or read groups', async () => {
    const anon = anonClient()
    const created = await anon.rpc('create_group', { p_name: 'Nope', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
    expect(created.error?.code).toBe('42501')
    const read = await anon.from('groups').select('id')
    expect(read.error?.code).toBe('42501')
  })

  it('groups persist across sessions: a fresh sign-in sees the same groups', async () => {
    const id = await create(asha.client, 'Family')
    await asha.client.auth.refreshSession()
    const { data } = await asha.client.rpc('list_my_groups')
    expect(data!.map((g) => g.id)).toContain(id)
  })
})

describe('membership-based access', () => {
  it("a user cannot see, list or change someone else's group", async () => {
    const id = await create(asha.client, 'Private Trip')
    expect((await bilal.client.from('groups').select('id').eq('id', id)).data).toEqual([])
    expect((await bilal.client.from('group_members').select('user_id').eq('group_id', id)).data).toEqual([])
    expect((await bilal.client.from('group_activity').select('id').eq('group_id', id)).data).toEqual([])
    expect((await bilal.client.rpc('list_my_groups')).data!.map((g) => g.id)).not.toContain(id)
    expect((await bilal.client.rpc('get_group_members', { p_group_id: id })).data).toEqual([])

    const renamed = await bilal.client.from('groups').update({ name: 'Hacked' }).eq('id', id).select('id')
    expect(renamed.data).toEqual([])
    expect((await bilal.client.rpc('set_group_archived', { p_group_id: id, p_archived: true })).error?.code).toBe('42501')
    expect((await bilal.client.rpc('delete_group', { p_group_id: id })).error?.code).toBe('42501')
    expect((await bilal.client.rpc('leave_group', { p_group_id: id })).error?.code).toBe('42501')
    const { rows } = await db.query('select name, status from public.groups where id = $1', [id])
    expect(rows[0]).toEqual({ name: 'Private Trip', status: 'active' })
  })

  it('clients cannot write membership or activity directly', async () => {
    const id = await create(asha.client, 'Locked')
    const join = await bilal.client.from('group_members').insert({ group_id: id, user_id: bilal.userId, role: 'admin' })
    expect(join.error?.code).toBe('42501')
    const promote = await asha.client.from('group_members').update({ role: 'member' }).eq('group_id', id)
    expect(promote.error?.code).toBe('42501')
    const fake = await asha.client.from('group_activity').insert({ group_id: id, kind: 'group_created' })
    expect(fake.error?.code).toBe('42501')
    const status = await asha.client.from('groups').update({ status: 'archived' }).eq('id', id)
    expect(status.error?.code).toBe('42501')
  })

  it("members see each other's name and avatar, but only the last digits of each other's numbers", async () => {
    const id = await create(asha.client, 'Shared')
    await db.query("insert into public.group_members (group_id, user_id, role) values ($1, $2, 'member')", [id, bilal.userId])
    const { data } = await bilal.client.rpc('get_group_members', { p_group_id: id })
    expect(data!.map((m) => m.full_name)).toEqual(['Asha', 'Bilal'])
    expect(data![0]).toMatchObject({ phone: null, phone_last4: asha.phone.slice(-4) })
    expect(JSON.stringify(data)).not.toContain(asha.phone.slice(0, -4))
    expect((await bilal.client.from('profiles').select('id')).data).toEqual([{ id: bilal.userId }])
  })
})

describe('managing a group', () => {
  it('an admin renames it, archives it (then it is read-only) and restores it', async () => {
    const id = await create(asha.client, 'Weekend')
    const renamed = await asha.client.from('groups').update({ name: 'Long Weekend', theme: 'mint' }).eq('id', id).select('name, theme')
    expect(renamed.data).toEqual([{ name: 'Long Weekend', theme: 'mint' }])

    expect((await asha.client.rpc('set_group_archived', { p_group_id: id, p_archived: true })).error).toBeNull()
    const frozen = await asha.client.from('groups').update({ name: 'Nope' }).eq('id', id).select('id')
    expect(frozen.error?.code).toBe('PKY03')
    expect((await asha.client.rpc('list_my_groups').eq('id', id).single()).data).toMatchObject({ status: 'archived' })

    expect((await asha.client.rpc('set_group_archived', { p_group_id: id, p_archived: false })).error).toBeNull()
    const { data: history } = await asha.client.rpc('get_group_activity', { p_group_id: id })
    expect(history!.map((a) => a.kind)).toEqual(['group_restored', 'group_archived', 'theme_changed', 'group_renamed', 'group_created'])
  })

  it('the only member cannot leave; an admin can delete a settled group', async () => {
    const id = await create(asha.client, 'Short-lived')
    expect((await asha.client.rpc('leave_group', { p_group_id: id })).error?.code).toBe('PKY02')
    expect((await asha.client.rpc('delete_group', { p_group_id: id })).error).toBeNull()
    const { rows } = await db.query('select count(*)::int as n from public.group_members where group_id = $1', [id])
    expect(rows[0].n).toBe(0)
  })

  it('leaving removes access; the remaining member becomes admin', async () => {
    const id = await create(asha.client, 'Hand-over')
    await db.query("insert into public.group_members (group_id, user_id, role) values ($1, $2, 'member')", [id, bilal.userId])
    expect((await asha.client.rpc('leave_group', { p_group_id: id })).error).toBeNull()
    expect((await asha.client.from('groups').select('id').eq('id', id)).data).toEqual([])
    expect((await bilal.client.rpc('list_my_groups').eq('id', id).single()).data).toMatchObject({ my_role: 'admin', member_count: 1 })
  })
})
