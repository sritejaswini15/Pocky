/**
 * Group members and invitations through the real Data API, with real phone sign-ups (OTP through
 * the SMS sink) against the local Supabase stack. The key journeys: several registered users in
 * one group; an unregistered number that becomes a pending membership and is claimed when that
 * person signs up and verifies the same number; single-use invitation links; and permissions that
 * can't be bypassed. The full rule set is covered in supabase/tests/group_members.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type pg from 'pg'
import { randomUUID } from 'node:crypto'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { anonClient, dbClient, deleteUsers, deleteTestGroups, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let db: pg.Client
let asha: Person
let bilal: Person
const users: string[] = []
const createdGroups: string[] = []

async function signUp(name: string, phone?: string): Promise<Person> {
  const { client, user, phone: verified } = await signInWithPhone(sink, phone)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone: verified }
}

async function create(client: Client, name: string) {
  const { data, error } = await client.rpc('create_group', { p_name: name, p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  createdGroups.push(data)
  return data
}

async function addByPhone(client: Client, groupId: string, phone: string, name?: string) {
  const { data, error } = await client.rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: phone, ...(name ? { p_name: name } : {}) }).single()
  if (error) throw error
  return data
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  db = await dbClient()
  asha = await signUp('Asha')
  bilal = await signUp('Bilal')
})

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
  await db?.end()
})

describe('registered users', () => {
  it('several Pocky users can belong to the same group', async () => {
    const id = await create(asha.client, 'Flatmates')
    const added = await addByPhone(asha.client, id, bilal.phone)
    expect(added).toMatchObject({ member_status: 'active', invite_token: null })

    const { data: bilalsView } = await bilal.client.rpc('list_my_groups').eq('id', id).single()
    expect(bilalsView).toMatchObject({ name: 'Flatmates', my_role: 'member', member_count: 2, pending_count: 0, can_add_members: true })

    const { data: list } = await bilal.client.rpc('get_group_members', { p_group_id: id })
    expect(list!.map((m) => [m.full_name, m.role, m.status])).toEqual([
      ['Asha', 'admin', 'active'],
      ['Bilal', 'member', 'active'],
    ])
    // Each member sees their own number; others only the last four digits.
    const byName = Object.fromEntries(list!.map((m) => [m.full_name, m]))
    expect(byName.Bilal).toMatchObject({ phone: bilal.phone, phone_last4: bilal.phone.slice(-4) })
    expect(byName.Asha).toMatchObject({ phone: null, phone_last4: asha.phone.slice(-4) })

    const { data: history } = await asha.client.rpc('get_group_activity', { p_group_id: id })
    expect(history![0]).toMatchObject({ kind: 'member_added', actor_name: 'Asha', subject_name: 'Bilal' })
  })
})

describe('people without Pocky', () => {
  it('a number with no account becomes a pending membership; signing up with it joins the group on that membership', async () => {
    const id = await create(asha.client, 'Goa Trip')
    const invitedPhone = randomIndianMobile()
    const invited = await addByPhone(asha.client, id, invitedPhone, 'Esha')
    expect(invited.member_status).toBe('pending')
    expect(invited.invite_token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    // Before signing up, the link shows what it's for, without revealing the number.
    const preview = await anonClient().rpc('get_group_invite', { p_token: invited.invite_token! }).single()
    expect(preview.data).toMatchObject({ group_name: 'Goa Trip', invited_name: 'Esha', inviter_name: 'Asha', member_count: 1, invite_status: 'pending' })
    expect(JSON.stringify(preview.data)).not.toContain(invitedPhone.slice(3))

    // The invited person signs up and verifies that number (real OTP).
    const esha = await signUp('Esha Nair', invitedPhone)
    const { data: mine } = await esha.client.rpc('list_my_groups').eq('id', id).single()
    expect(mine).toMatchObject({ name: 'Goa Trip', my_role: 'member', member_count: 2, pending_count: 0 })

    const { rows } = await db.query('select id, user_id, status from public.group_members where id = $1', [invited.member_id])
    expect(rows[0]).toEqual({ id: invited.member_id, user_id: esha.userId, status: 'active' })
    const { data: history } = await asha.client.rpc('get_group_activity', { p_group_id: id })
    expect(history!.map((a) => a.kind).slice(0, 2)).toEqual(['member_joined', 'member_invited'])
    expect((await esha.client.rpc('get_group_invite', { p_token: invited.invite_token! }).single()).data?.invite_status).toBe('joined')
  })

  it('an invitation link works once, for whoever opens it first', async () => {
    const id = await create(asha.client, 'Book Club')
    const invited = await addByPhone(asha.client, id, randomIndianMobile(), 'Chitra')

    // Chitra signed up with a different number than the one she was invited on.
    const chitra = await signUp('Chitra')
    const accepted = await chitra.client.rpc('accept_group_invite', { p_token: invited.invite_token! })
    expect(accepted).toMatchObject({ data: id, error: null })
    expect((await chitra.client.rpc('list_my_groups').eq('id', id).single()).data).toMatchObject({ name: 'Book Club' })

    const again = await bilal.client.rpc('accept_group_invite', { p_token: invited.invite_token! })
    expect(again.error?.code).toBe('PKY11')
    expect((await bilal.client.rpc('list_my_groups')).data!.map((g) => g.id)).not.toContain(id)
  })

  it('"invite again" replaces the link; signed-out visitors can look a link up but not accept it', async () => {
    const id = await create(asha.client, 'Cricket')
    const first = await addByPhone(asha.client, id, randomIndianMobile())
    const renewed = await asha.client.rpc('resend_group_invite', { p_member_id: first.member_id }).single()
    expect(renewed.error).toBeNull()
    expect(renewed.data!.invite_token).not.toBe(first.invite_token)

    const anon = anonClient()
    expect((await anon.rpc('get_group_invite', { p_token: first.invite_token! })).data).toEqual([])
    expect((await anon.rpc('get_group_invite', { p_token: renewed.data!.invite_token })).data).toHaveLength(1)
    expect((await anon.rpc('accept_group_invite', { p_token: renewed.data!.invite_token })).error?.code).toBe('42501')
    expect((await anon.rpc('add_group_member_by_phone', { p_group_id: id, p_phone: randomIndianMobile() })).error?.code).toBe('42501')
  })
})

describe('permissions', () => {
  it("members can't change roles, remove people or read numbers, through the API or the tables", async () => {
    const id = await create(asha.client, 'Office')
    await addByPhone(asha.client, id, bilal.phone)
    const { data: list } = await bilal.client.rpc('get_group_members', { p_group_id: id })
    const ashaRow = list!.find((m) => m.full_name === 'Asha')!
    const bilalRow = list!.find((m) => m.full_name === 'Bilal')!

    expect((await bilal.client.rpc('set_group_member_role', { p_member_id: bilalRow.member_id, p_role: 'admin' })).error?.code).toBe('42501')
    expect((await bilal.client.rpc('remove_group_member', { p_member_id: ashaRow.member_id })).error?.code).toBe('42501')
    expect((await bilal.client.from('group_members').update({ role: 'admin' }).eq('id', bilalRow.member_id)).error?.code).toBe('42501')
    expect((await bilal.client.from('group_members').select('phone').eq('group_id', id)).error?.code).toBe('42501')
    expect((await bilal.client.from('group_members').select('invite_token_hash').eq('group_id', id)).error?.code).toBe('42501')
    expect((await bilal.client.from('groups').update({ members_can_add: false }).eq('id', id).select('id')).data).toEqual([])

    // Once the admin limits adding to admins, Bilal can't add anyone.
    expect((await asha.client.from('groups').update({ members_can_add: false }).eq('id', id).select('id')).data).toHaveLength(1)
    expect((await bilal.client.rpc('add_group_member_by_phone', { p_group_id: id, p_phone: randomIndianMobile() })).error?.code).toBe('42501')

    const { rows } = await db.query("select role from public.group_members where group_id = $1 and status = 'active' order by role", [id])
    expect(rows).toEqual([{ role: 'admin' }, { role: 'member' }])
  })

  it('an admin can promote and remove; the removed member loses access but their record stays', async () => {
    const id = await create(asha.client, 'Hiking')
    const added = await addByPhone(asha.client, id, bilal.phone)
    expect((await asha.client.rpc('set_group_member_role', { p_member_id: added.member_id, p_role: 'admin' })).error).toBeNull()
    expect((await asha.client.rpc('set_group_member_role', { p_member_id: added.member_id, p_role: 'member' })).error).toBeNull()
    expect((await asha.client.rpc('remove_group_member', { p_member_id: added.member_id })).error).toBeNull()

    expect((await bilal.client.rpc('list_my_groups')).data!.map((g) => g.id)).not.toContain(id)
    expect((await bilal.client.rpc('get_group_members', { p_group_id: id })).data).toEqual([])
    const { rows } = await db.query('select status, removed_by from public.group_members where id = $1', [added.member_id])
    expect(rows[0]).toEqual({ status: 'removed', removed_by: asha.userId })
    const { data: past } = await asha.client.rpc('get_group_members', { p_group_id: id })
    expect(past!.find((m) => m.member_id === added.member_id)).toMatchObject({ full_name: 'Bilal', status: 'removed' })
  })
})
