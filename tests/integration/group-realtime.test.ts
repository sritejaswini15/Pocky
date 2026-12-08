/**
 * Live group updates through the real Realtime server of the local stack, with real phone
 * sign-ups (OTP through the SMS sink). Checks that members of a group receive the database's
 * signals on the group's private channel, that two members can chat in real time, that outsiders
 * can't join the channel or read the messages, and that nobody can send on it from a client. The
 * access rules themselves are covered in supabase/tests/group_workspace.test.sql and
 * group_chat.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { backdateOtp, dbClient, deleteUsers, deleteTestGroups, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }
type Signal = { event: string; payload: Record<string, unknown> }

let sink: SmsSink
let asha: Person
let bilal: Person
let farid: Person
const users: string[] = []
const createdGroups: string[] = []
const channels: [Client, RealtimeChannel][] = []

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

/** Joins a group's private channel; resolves with how the join ended and the signals received. */
async function listen(person: Person, groupId: string) {
  const received: Signal[] = []
  const channel = person.client.channel(`group:${groupId}`, { config: { private: true } })
  channels.push([person.client, channel])
  for (const event of ['activity', 'members', 'group', 'ledger', 'deleted']) {
    channel.on('broadcast', { event }, (message: { payload?: Record<string, unknown> }) => received.push({ event, payload: message.payload ?? {} }))
  }
  const status = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve('NO ANSWER'), 10_000)
    channel.subscribe((state) => {
      if (state === 'SUBSCRIBED' || state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        clearTimeout(timer)
        resolve(state)
      }
    })
  })
  return { channel, status, received }
}

async function waitFor<T>(check: () => T | undefined, timeoutMs = 8000): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = check()
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a live signal')
    await new Promise((r) => setTimeout(r, 50))
  }
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  asha = await signUp('Asha')
  bilal = await signUp('Bilal')
  farid = await signUp('Farid')

  // The local Realtime server starts streaming the database's signals only once the first private
  // channel joins, a moment after it says SUBSCRIBED. Wait for that, so no test loses its first one.
  const { data: warmUp, error } = await asha.client.rpc('create_group', { p_name: 'Warm-up', p_emoji: '🎉', p_theme: 'sky', p_request_id: randomUUID() })
  if (error) throw error
  createdGroups.push(warmUp)
  const live = await listen(asha, warmUp)
  for (let i = 0; i < 40 && !live.received.some((s) => s.event === 'activity'); i++) {
    await asha.client.rpc('post_group_message', { p_group_id: warmUp, p_body: `warm-up ${i}`, p_request_id: randomUUID() })
    await new Promise((r) => setTimeout(r, 500))
  }
}, 60_000)

afterAll(async () => {
  for (const [client, channel] of channels) await client.removeChannel(channel)
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('live group updates', () => {
  it('members get a signal for each change, and reload the change through the API', async () => {
    const { data: groupId, error } = await asha.client.rpc('create_group', { p_name: 'Flat 4B', p_emoji: '🏠', p_theme: 'mint', p_request_id: randomUUID() })
    if (error) throw error
    createdGroups.push(groupId)
    const added = await asha.client.rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: bilal.phone })
    expect(added.error).toBeNull()

    const live = await listen(bilal, groupId)
    expect(live.status).toBe('SUBSCRIBED')

    // A message from Asha: Bilal gets "activity" with its id, then reads it through the API.
    const posted = await asha.client.rpc('post_group_message', { p_group_id: groupId, p_body: 'Rent is due Friday', p_request_id: randomUUID() })
    expect(posted.error).toBeNull()
    const activity = await waitFor(() => live.received.find((s) => s.event === 'activity'))
    expect(activity.payload.latest_id).toBe(posted.data)
    // Only ids: the message's own id from Realtime, and the newest activity id. No content.
    expect(Object.keys(activity.payload).sort()).toEqual(['id', 'latest_id'])
    const { data: feed } = await bilal.client.rpc('get_group_activity', { p_group_id: groupId, p_limit: 1 })
    expect(feed).toMatchObject([{ kind: 'message', body: 'Rent is due Friday', actor_name: 'Asha' }])

    // A rename and a new member: "group" and "members", with no group data in them.
    await asha.client.from('groups').update({ name: 'Flat 4C' }).eq('id', groupId).select('id')
    const group = await waitFor(() => live.received.find((s) => s.event === 'group'))
    expect(Object.keys(group.payload)).toEqual(['id'])
    await asha.client.rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: farid.phone })
    await waitFor(() => live.received.find((s) => s.event === 'members'))
  })

  it('two members exchange messages in real time; only members can read them', async () => {
    const { data: groupId, error } = await asha.client.rpc('create_group', { p_name: 'Dinner Club', p_emoji: '🍝', p_theme: 'butter', p_request_id: randomUUID() })
    if (error) throw error
    createdGroups.push(groupId)
    expect((await asha.client.rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: bilal.phone })).error).toBeNull()
    const ashaLive = await listen(asha, groupId)
    const bilalLive = await listen(bilal, groupId)
    expect([ashaLive.status, bilalLive.status]).toEqual(['SUBSCRIBED', 'SUBSCRIBED'])

    // Asha writes; Bilal is told at once and reads it, with who sent it and when.
    const first = await asha.client.rpc('post_group_message', { p_group_id: groupId, p_body: 'Dinner at 8?', p_request_id: randomUUID() })
    expect(first.error).toBeNull()
    await waitFor(() => bilalLive.received.find((s) => s.event === 'activity' && s.payload.latest_id === first.data))
    const { data: seenByBilal } = await bilal.client.rpc('get_group_activity', { p_group_id: groupId, p_limit: 1 })
    expect(seenByBilal).toMatchObject([{ kind: 'message', body: 'Dinner at 8?', actor_name: 'Asha', actor_avatar_emoji: '🦊' }])
    expect(Date.parse(seenByBilal![0]!.created_at)).toBeGreaterThan(Date.now() - 60_000)

    // Bilal replies; Asha is told and sees the conversation in order.
    const reply = await bilal.client.rpc('post_group_message', { p_group_id: groupId, p_body: 'Yes! Booking a table', p_request_id: randomUUID() })
    expect(reply.error).toBeNull()
    await waitFor(() => ashaLive.received.find((s) => s.event === 'activity' && s.payload.latest_id === reply.data))
    const { data: seenByAsha } = await asha.client.rpc('get_group_activity', { p_group_id: groupId })
    expect(
      seenByAsha!
        .filter((a) => a.kind === 'message')
        .reverse()
        .map((a) => [a.actor_name, a.body]),
    ).toEqual([
      ['Asha', 'Dinner at 8?'],
      ['Bilal', 'Yes! Booking a table'],
    ])

    // Straight from the table: members read the messages, but not the senders' retry keys;
    // an outsider reads nothing and can't post.
    const direct = await bilal.client.from('group_activity').select('body').eq('group_id', groupId).eq('kind', 'message').order('id')
    expect(direct.data).toEqual([{ body: 'Dinner at 8?' }, { body: 'Yes! Booking a table' }])
    expect((await bilal.client.from('group_activity').select('request_id').eq('group_id', groupId)).error?.code).toBe('42501')
    expect((await farid.client.from('group_activity').select('body').eq('group_id', groupId)).data).toEqual([])
    expect((await farid.client.rpc('post_group_message', { p_group_id: groupId, p_body: 'Hi?' })).error?.code).toBe('42501')
  })

  it("outsiders can't join a group's channel, and members can't send on it", async () => {
    const { data: groupId, error } = await asha.client.rpc('create_group', { p_name: 'Private', p_emoji: '🎉', p_theme: 'sky', p_request_id: randomUUID() })
    if (error) throw error
    createdGroups.push(groupId)
    const outsider = await listen(bilal, groupId)
    expect(outsider.status).toBe('CHANNEL_ERROR')

    const ashaLive = await listen(asha, groupId)
    expect(ashaLive.status).toBe('SUBSCRIBED')
    const sent = await ashaLive.channel.send({ type: 'broadcast', event: 'activity', payload: { latest_id: 1 } })
    await new Promise((r) => setTimeout(r, 1500))
    // Nothing a client sends is relayed: only the database's own signals arrive.
    expect(ashaLive.received).toEqual([])
    expect(sent === 'ok' && ashaLive.received.length > 0).toBe(false)
  })

  it('a member who is removed stops being able to join', async () => {
    const { data: groupId, error } = await asha.client.rpc('create_group', { p_name: 'Hiking', p_emoji: '🏔️', p_theme: 'peach', p_request_id: randomUUID() })
    if (error) throw error
    createdGroups.push(groupId)
    const { data: added } = await asha.client.rpc('add_group_member_by_phone', { p_group_id: groupId, p_phone: farid.phone }).single()
    expect((await listen(farid, groupId)).status).toBe('SUBSCRIBED')
    const live = await listen(asha, groupId)
    await asha.client.rpc('remove_group_member', { p_member_id: added!.member_id })
    await waitFor(() => live.received.find((s) => s.event === 'members'))

    // A new subscription is checked again, and refused.
    const fresh = signInAgain(farid)
    expect((await listen(await fresh, groupId)).status).toBe('CHANNEL_ERROR')
  })
})

/** The same user on a new client (as on another device), so the channel is joined from scratch. */
async function signInAgain(person: Person): Promise<Person> {
  // Past the 60 s resend interval since their first sign-in, however quickly the tests ran.
  const db = await dbClient()
  try {
    await backdateOtp(db, person.phone, 61)
  } finally {
    await db.end()
  }
  const { client } = await signInWithPhone(sink, person.phone)
  return { ...person, client }
}
