/**
 * Notifications, push delivery, export and account deletion (Phase 12) through the local stack,
 * with the app's own code and real phone sign-ups. Hari adds Rahul to a group: Rahul is told, live
 * on his private channel; Hari's expense asks Rahul to review it; Rahul's answer tells Hari. A
 * notification for a device with push on goes through the whole pipeline: the database asks the
 * send-push Edge Function (pg_net), which claims it and, with no Firebase service account here,
 * marks it skipped. Rahul can't delete his account while he's in the group; once he has left, he
 * can, and the group's books still add up. Double taps and concurrent answers never count twice.
 * The full rule set is in supabase/tests/notifications.test.sql and account_data.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RealtimeChannel } from '@supabase/supabase-js'
import { respondToExpense } from '../../src/lib/approvals'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest } from '../../src/lib/expenses'
import { fetchGroupMembers, leaveGroup } from '../../src/lib/groups'
import {
  AccountDeletionBlocked,
  deleteMyAccount,
  exportMyData,
  fetchDeletionBlockers,
  fetchNotifications,
  fetchNotificationSettings,
  markAllNotificationsRead,
  registerPushToken,
  saveNotificationPreference,
  setNotificationsRead,
} from '../../src/lib/notifications'
import { recordPayment, resolvePayment } from '../../src/lib/settlements'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { dbClient, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let goa: string
const users: string[] = []
const createdGroups: string[] = []
const channels: [Client, RealtimeChannel][] = []

const d = new Date()
const TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function until<T>(check: () => Promise<T | undefined> | T | undefined, timeoutMs = 15_000, what = 'it'): Promise<T> {
  const started = Date.now()
  for (;;) {
    const value = await check()
    if (value !== undefined) return value
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

/** Joins someone's private notifications channel. */
async function listen(person: Person, userId: string) {
  const received: { id: string; kind: string }[] = []
  const channel = person.client.channel(`user:${userId}`, { config: { private: true } })
  channels.push([person.client, channel])
  channel.on('broadcast', { event: 'notification' }, (m: { payload?: Record<string, unknown> }) => {
    if (m.payload) received.push({ id: String(m.payload.id), kind: String(m.payload.kind) })
  })
  const status = await new Promise<string>((resolve) => {
    const timer = setTimeout(() => resolve('NO ANSWER'), 10_000)
    channel.subscribe((state) => {
      if (state === 'SUBSCRIBED' || state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
        clearTimeout(timer)
        resolve(state)
      }
    })
  })
  return { status, received }
}

async function addDinner(amountPaise: number, requestId = randomUUID()) {
  const people = expenseMembers(await fetchGroupMembers(hari.client, goa))
  const draft = {
    ...newExpenseDraft(TODAY),
    title: 'Dinner',
    amount: String(amountPaise / 100),
    paidBy: people.find((p) => p.userId === hari.userId)!.memberId,
    participants: people.map((p) => p.memberId),
  }
  return createGroupExpense(hari.client, toCreateExpenseRequest(goa, requestId, draft, evaluateDraft(draft, people)))
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
}, 60_000)

afterAll(async () => {
  for (const [client, channel] of channels) await client.removeChannel(channel)
  const db = await dbClient()
  try {
    await db.query(`delete from vault.secrets where name in ('pocky_functions_url', 'pocky_service_role_key')`)
  } finally {
    await db.end()
  }
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('notifications', () => {
  it('Rahul is told he was added, live on his own channel, which nobody else can join', async () => {
    const live = await listen(rahul, rahul.userId)
    expect(live.status).toBe('SUBSCRIBED')
    const spy = await listen(hari, rahul.userId)
    expect(spy.status).toBe('CHANNEL_ERROR')

    const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
    if (error) throw error
    goa = data
    createdGroups.push(goa)
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: rahul.phone })
    if (addError) throw addError

    const page = await fetchNotifications(rahul.client, { limit: 10 })
    expect(page.unread).toBe(1)
    expect(page.notifications[0]).toMatchObject({ kind: 'group_invitation', title: 'You’re in 🏖️ Goa Trip', link: `/app/groups/${goa}` })
    const signal = await until(() => live.received.find((n) => n.kind === 'group_invitation'), 15_000, 'the live notification')
    expect(signal.id).toBe(page.notifications[0]!.id)
    expect((await fetchNotifications(hari.client, { limit: 10 })).notifications).toEqual([])
  })

  it('an expense asks Rahul to review it; his answer tells Hari it is approved', async () => {
    const dinner = await addDinner(90_000)
    const review = await until(async () => (await fetchNotifications(rahul.client, { limit: 10 })).notifications.find((n) => n.kind === 'expense_awaiting_approval'))
    expect(review).toMatchObject({ title: 'Review “Dinner”', link: `/app/groups/${goa}/expenses/${dinner}` })
    expect(review.body).toContain('Your share is ₹450')

    // Two taps at once: one answer, one approval, one notification.
    await Promise.allSettled([
      respondToExpense(rahul.client, dinner, 1, { decision: 'accepted', note: null, suggestedSharePaise: null }),
      respondToExpense(rahul.client, dinner, 1, { decision: 'accepted', note: null, suggestedSharePaise: null }),
    ])
    const approved = (await fetchNotifications(hari.client, { limit: 10 })).notifications.filter((n) => n.kind === 'expense_approved')
    expect(approved).toHaveLength(1)
    expect(approved[0]!.title).toBe('“Dinner” is approved')
    const db = await dbClient()
    try {
      const { rows } = await db.query(`select count(*)::int as n from public.journal_entries where expense_id = $1`, [dinner])
      expect(rows[0].n).toBe(1)
    } finally {
      await db.end()
    }
  })

  it('the same expense sent twice (a retry) is saved once, and asks once', async () => {
    const request = randomUUID()
    const [a, b] = await Promise.all([addDinner(20_000, request), addDinner(20_000, request)])
    expect(a).toBe(b)
    const reviews = (await fetchNotifications(rahul.client, { limit: 50 })).notifications.filter((n) => n.kind === 'expense_awaiting_approval' && n.link.endsWith(a))
    expect(reviews).toHaveLength(1)
    await respondToExpense(rahul.client, a, 1, { decision: 'accepted', note: null, suggestedSharePaise: null })
  })

  it('reading, marking read and choosing what you get', async () => {
    const page = await fetchNotifications(rahul.client, { limit: 10 })
    await setNotificationsRead(rahul.client, [page.notifications[0]!.id], true)
    expect((await fetchNotifications(rahul.client, { limit: 0 })).unread).toBe(page.unread - 1)
    expect(await markAllNotificationsRead(rahul.client)).toBe(page.unread - 1)
    expect((await fetchNotifications(rahul.client, { limit: 0 })).unread).toBe(0)

    await saveNotificationPreference(rahul.client, { kind: 'expense_added', enabled: false, push: false })
    const settings = await fetchNotificationSettings(rahul.client)
    expect(settings.kinds).toHaveLength(12)
    expect(settings.kinds.find((k) => k.kind === 'expense_added')).toEqual({ kind: 'expense_added', enabled: false, push: false })
    expect(settings.pushAvailable).toBe(false)
  })

  it('push: the database asks send-push, which (without Firebase here) marks it skipped', async () => {
    const stack = readLocalStack()
    const status = (await import('node:child_process')).execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    const serviceRoleKey = (JSON.parse(status.slice(status.indexOf('{'))) as Record<string, string>).SERVICE_ROLE_KEY!
    expect(serviceRoleKey).toBeTruthy()

    // Anyone but the database is refused.
    const refused = await fetch(`${stack.apiUrl}/functions/v1/send-push`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${stack.publishableKey}`, apikey: stack.publishableKey, 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(refused.status).toBe(401)

    const db = await dbClient()
    try {
      // Where the functions are, from inside the database's network.
      await db.query(`select vault.create_secret('http://kong:8000/functions/v1', 'pocky_functions_url')`)
      await db.query(`select vault.create_secret($1, 'pocky_service_role_key')`, [serviceRoleKey])
    } finally {
      await db.end()
    }
    expect((await fetchNotificationSettings(rahul.client)).pushAvailable).toBe(true)
    await registerPushToken(rahul.client, `fcm-test-token-${randomUUID()}`, 'Test browser')

    await addDinner(10_000)
    const db2 = await dbClient()
    try {
      const pushed = await until(
        async () => {
          const { rows } = await db2.query(
            `select push_status, push_attempts from public.notifications where user_id = $1 and kind = 'expense_awaiting_approval' order by created_at desc limit 1`,
            [rahul.userId],
          )
          return rows[0]?.push_status === 'skipped' ? rows[0] : undefined
        },
        20_000,
        'send-push to mark the notification skipped',
      )
      expect(pushed).toEqual({ push_status: 'skipped', push_attempts: 1 })
    } finally {
      await db2.end()
    }
  })

  it('payments: asked to confirm, then told it counts', async () => {
    const members = await fetchGroupMembers(hari.client, goa)
    const h = members.find((m) => m.userId === hari.userId)!.memberId
    const r = members.find((m) => m.userId === rahul.userId)!.memberId
    const db = await dbClient()
    let owed: number
    try {
      const { rows } = await db.query(`select -private.member_balance_paise($1)::bigint as owed`, [r])
      owed = Number(rows[0].owed)
    } finally {
      await db.end()
    }
    expect(owed).toBeGreaterThan(0)
    const request = randomUUID()
    const [id, again] = await Promise.all([
      recordPayment(rahul.client, goa, request, { fromId: r, toId: h, amountPaise: owed, date: TODAY, note: null, method: 'upi' }),
      recordPayment(rahul.client, goa, request, { fromId: r, toId: h, amountPaise: owed, date: TODAY, note: null, method: 'upi' }),
    ])
    expect(again).toBe(id)
    const ask = (await fetchNotifications(hari.client, { limit: 20 })).notifications.filter((n) => n.kind === 'payment_confirmation_requested')
    expect(ask).toHaveLength(1)
    expect(ask[0]!.link).toBe('/app/settlements')
    await resolvePayment(hari.client, 'confirm', id)
    const told = (await fetchNotifications(rahul.client, { limit: 20 })).notifications.find((n) => n.kind === 'payment_marked_paid')
    expect(told?.title).toMatch(/^Hari confirmed your ₹[\d,.]+ payment$/)
  })

  it('Rahul exports his data, can’t delete his account until he has left, then deletes it', async () => {
    const data = await exportMyData(rahul.client)
    expect(data).toMatchObject({ format: 'pocky-export', profile: { full_name: 'Rahul' } })
    expect(JSON.stringify(data)).not.toContain('fcm-test-token-')
    expect(JSON.stringify(data)).not.toContain(hari.phone.replace('+', ''))

    expect((await fetchDeletionBlockers(rahul.client)).map((g) => g.name)).toEqual(['Goa Trip'])
    const blocked = await deleteMyAccount(rahul.client).catch((e: unknown) => e)
    expect(blocked).toBeInstanceOf(AccountDeletionBlocked)
    expect((blocked as AccountDeletionBlocked).groups).toEqual([{ id: goa, name: 'Goa Trip', emoji: '🏖️' }])

    await leaveGroup(rahul.client, goa)
    expect(await fetchDeletionBlockers(rahul.client)).toEqual([])
    await deleteMyAccount(rahul.client)

    const db = await dbClient()
    try {
      const gone = await db.query(`select count(*)::int as n from auth.users where id = $1`, [rahul.userId])
      expect(gone.rows[0].n).toBe(0)
      const row = await db.query(`select user_id, invited_name, status from public.group_members where group_id = $1 and account_deleted_at is not null`, [goa])
      expect(row.rows).toEqual([{ user_id: null, invited_name: 'Deleted account', status: 'left' }])
      const books = await db.query(`select coalesce(sum(amount_paise), 0)::bigint as total from public.postings where group_id = $1`, [goa])
      expect(Number(books.rows[0].total)).toBe(0)
    } finally {
      await db.end()
    }
    // Signed in with a deleted account: the session no longer works.
    const { error } = await rahul.client.auth.getUser()
    expect(error).not.toBeNull()
  })
})
