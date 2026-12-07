/**
 * Group expenses through the local stack: the create-group-expense Edge Function and the real Data
 * API, with real phone sign-ups (OTP through the SMS sink). Expenses are built and saved with the
 * app's own code (evaluateDraft, toCreateExpenseRequest, createGroupExpense), so this checks end to
 * end that what the form shows (the expense splitting engine in the browser) is exactly what the
 * server calculates and the database stores, paisa for paisa, including for a batch of generated
 * bills. Also: the server never trusts shares from the client, only it can save expenses, who can
 * read and add expenses, the group totals and feed card, and the live signal. The full database
 * rule set is covered in supabase/tests/group_expenses.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RealtimeChannel } from '@supabase/supabase-js'
import {
  createGroupExpense,
  evaluateDraft,
  expenseCardFacts,
  expenseMembers,
  newExpenseDraft,
  newItemDraft,
  toCreateExpenseRequest,
  type CreateExpenseRequest,
  type ExpenseDraft,
  type ExpenseMember,
  type ItemDraft,
} from '../../src/lib/expenses'
import { activityText, fetchGroupActivity, fetchGroupMembers, listMyGroups } from '../../src/lib/groups'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { adminClient, anonClient, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let asha: Person
let bilal: Person
let farid: Person
const users: string[] = []
const createdGroups: string[] = []
const channels: [Client, RealtimeChannel][] = []

let goa: string
let people: ExpenseMember[]
/** Membership ids in Goa Trip. */
let ma: string, mb: string, me: string
/** What each expense saved in Goa Trip came to, and who paid it, for the totals. */
const saved: { total: number; paidBy: string }[] = []

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function createGroup(person: Person, name: string) {
  const { data, error } = await person.client.rpc('create_group', { p_name: name, p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  createdGroups.push(data)
  return data
}

function draft(overrides: Partial<ExpenseDraft>): ExpenseDraft {
  return { ...newExpenseDraft(), title: 'Expense', paidBy: ma, participants: [ma, mb, me], ...overrides }
}

const item = (overrides: Partial<ItemDraft>): ItemDraft => ({ ...newItemDraft(), ...overrides })

/** Saves a draft the way the page does, and returns the expense id and what the form showed. */
async function save(d: ExpenseDraft, by: Person = asha, groupId = goa, members = people) {
  const evaluation = evaluateDraft(d, members)
  expect(evaluation.issues).toEqual([])
  const id = await createGroupExpense(by.client, toCreateExpenseRequest(groupId, randomUUID(), d, evaluation))
  if (groupId === goa) saved.push({ total: evaluation.summary.totalPaise!, paidBy: d.paidBy! })
  return { id, evaluation }
}

/** A request for the function as the app would send it, from a valid draft. */
function request(d: ExpenseDraft, groupId = goa, members = people): CreateExpenseRequest {
  return toCreateExpenseRequest(groupId, randomUUID(), d, evaluateDraft(d, members))
}

/** Calls the function directly with any body; returns its status and JSON. */
async function callFunction(body: unknown, token: string | null) {
  const { apiUrl, publishableKey } = readLocalStack()
  const response = await fetch(`${apiUrl}/functions/v1/create-group-expense`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: publishableKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, json: (await response.json()) as { id?: string; error?: { code: string; message: string; issues?: { code: string }[] } } }
}

const tokenOf = async (person: Person) => (await person.client.auth.getSession()).data.session!.access_token

/** Each person's share of a stored expense, by membership. */
const sharesOf = (rows: { member_id: string; share_paise: number }[]) => Object.fromEntries(rows.map((r) => [r.member_id, r.share_paise]))

/** What the database stored, read by Bilal (a member) through the Data API. */
async function stored(expenseId: string) {
  const [expense, participants, items, consumers] = await Promise.all([
    bilal.client.from('expenses').select('id, title, total_amount_paise, split_type, paid_by, created_by, category, description').eq('id', expenseId).single(),
    bilal.client.from('expense_participants').select('member_id, position, share_paise').eq('expense_id', expenseId).order('position'),
    bilal.client.from('expense_items').select('id, position, name, unit_price_paise, quantity, amount_paise, split_method').eq('expense_id', expenseId).order('position'),
    bilal.client.from('expense_item_consumers').select('item_id, member_id, units, share_paise').eq('expense_id', expenseId),
  ])
  for (const r of [expense, participants, items, consumers]) if (r.error) throw r.error
  return { expense: expense.data!, participants: participants.data!, items: items.data!, consumers: consumers.data! }
}

const toRupees = (paise: number) => `${Math.floor(paise / 100)}.${String(paise % 100).padStart(2, '0')}`

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  asha = await signUp('Asha')
  bilal = await signUp('Bilal')
  farid = await signUp('Farid')

  goa = await createGroup(asha, 'Goa Trip')
  for (const [phone, name] of [[bilal.phone, undefined], [randomIndianMobile(), 'Esha']] as const) {
    const { error } = await asha.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: phone, ...(name ? { p_name: name } : {}) })
    if (error) throw error
  }
  people = expenseMembers(await fetchGroupMembers(asha.client, goa))
  ma = people.find((p) => p.userId === asha.userId)!.memberId
  mb = people.find((p) => p.userId === bilal.userId)!.memberId
  me = people.find((p) => p.invited)!.memberId
}, 60_000)

afterAll(async () => {
  for (const [client, channel] of channels) await client.removeChannel(channel)
  if (createdGroups.length) await adminClient().from('groups').delete().in('id', createdGroups)
  await deleteUsers(users)
  await sink?.stop()
})

describe('adding expenses with the app’s code', () => {
  it('Split: stored exactly as the form showed it, and every member can read it', async () => {
    const { id, evaluation } = await save(draft({ title: '  Cab  ', amount: '100', category: 'travel', participants: [mb, me, ma], note: 'Airport run' }))
    const { expense, participants, items } = await stored(id)
    expect(expense).toMatchObject({ title: 'Cab', total_amount_paise: 10_000, split_type: 'SPLIT', paid_by: ma, created_by: asha.userId, category: 'travel', description: 'Airport run' })
    expect(items).toEqual([])
    // Stored in group order (Asha, Bilal, Esha); the leftover paisa went to the lowest membership id,
    // exactly as the form showed.
    expect(participants.map((p) => p.member_id)).toEqual([ma, mb, me])
    expect(participants.map((p) => [p.member_id, p.share_paise])).toEqual(evaluation.people!.map((p) => [p.memberId, p.amountPaise]))
    expect(sharesOf(participants)).toEqual(Object.fromEntries([ma, mb, me].map((id) => [id, id === [ma, mb, me].sort()[0] ? 3334 : 3333])))
  })

  it('Dutch: the spec’s dinner (A ₹500, B ₹200, C ₹200), with its items and who had them', async () => {
    const { id } = await save(
      draft({
        title: 'Dinner',
        amount: '900',
        splitType: 'DUTCH',
        paidBy: mb,
        items: [
          item({ name: 'Pasta 1', price: '400', consumers: [ma, mb] }),
          item({ name: 'Pasta 2', price: '400', consumers: [ma, me] }),
          item({ name: 'Coke', price: '100', consumers: [ma] }),
        ],
      }),
    )
    const { expense, participants, items, consumers } = await stored(id)
    expect(expense).toMatchObject({ total_amount_paise: 90_000, split_type: 'DUTCH', paid_by: mb })
    expect(participants.map((p) => p.share_paise)).toEqual([50_000, 20_000, 20_000])
    expect(items.map((i) => [i.name, i.unit_price_paise, i.quantity, i.amount_paise, i.split_method])).toEqual([
      ['Pasta 1', 40_000, 1, 40_000, 'equal'],
      ['Pasta 2', 40_000, 1, 40_000, 'equal'],
      ['Coke', 10_000, 1, 10_000, 'equal'],
    ])
    expect(consumers).toHaveLength(5)
  })

  it('the server works out the same shares as the form, paisa for paisa, for generated bills', async () => {
    let seed = 20261207
    const random = () => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) / 2 ** 31
    const pick = <T,>(list: T[]) => list.filter(() => random() < 0.6)
    const ids = [ma, mb, me]

    for (let n = 0; n < 12; n++) {
      let d: ExpenseDraft
      if (n % 3 === 0) {
        const chosen = pick(ids)
        d = draft({ title: `Split ${n}`, amount: toRupees(3 + Math.floor(random() * 5_000_000)), participants: chosen.length ? chosen : [me] })
      } else {
        const items = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, k) => {
          const quantity = 1 + Math.floor(random() * 4)
          const price = toRupees(100 + Math.floor(random() * 99_900))
          const had = pick(ids)
          const consumers = had.length ? had : [ids[k % 3]!]
          if (quantity > 1 && random() < 0.5) {
            // By quantity: hand out every unit to people who had some.
            const units: Record<string, number> = {}
            for (let u = 0; u < quantity; u++) {
              const who = consumers[Math.floor(random() * consumers.length)]!
              units[who] = (units[who] ?? 0) + 1
            }
            return item({ name: `Item ${k + 1}`, price, quantity: String(quantity), split: 'units', units })
          }
          return item({ name: `Item ${k + 1}`, price, quantity: String(quantity), consumers })
        })
        // Everyone in the split had something, and the amount is what the items come to.
        const onItems = new Set(items.flatMap((i) => (i.split === 'units' ? Object.keys(i.units) : i.consumers)))
        d = draft({ title: `Dutch ${n}`, splitType: 'DUTCH', participants: ids.filter((id) => onItems.has(id)), items })
        d.amount = toRupees(evaluateDraft(d, people).summary.itemsTotalPaise!)
      }

      const { id, evaluation } = await save(d)
      const db = await stored(id)
      expect(db.expense.total_amount_paise).toBe(evaluation.summary.totalPaise)
      expect(db.participants.map((p) => [p.member_id, p.share_paise])).toEqual(evaluation.people!.map((p) => [p.memberId, p.amountPaise]))
      d.items.forEach((it, k) => {
        if (d.splitType !== 'DUTCH') return
        const dbItem = db.items[k]!
        const dbShares = Object.fromEntries(db.consumers.filter((c) => c.item_id === dbItem.id).map((c) => [c.member_id, c.share_paise]))
        expect(dbShares).toEqual(Object.fromEntries(evaluation.items[it.key]!.shares))
      })
    }
  })

  it('a retried save returns the expense already created instead of adding it twice', async () => {
    const input = request(draft({ title: 'Water', amount: '60', participants: [mb] }))
    const first = await createGroupExpense(asha.client, input)
    const again = await createGroupExpense(asha.client, input)
    saved.push({ total: 6000, paidBy: ma })
    expect(again).toBe(first)
    const { count } = await bilal.client.from('expenses').select('id', { count: 'exact', head: true }).eq('group_id', goa).eq('title', 'Water')
    expect(count).toBe(1)
  })

  it('the group shows its total spending and what each person paid', async () => {
    const total = saved.reduce((sum, e) => sum + e.total, 0)
    const paid = (memberId: string) => saved.filter((e) => e.paidBy === memberId).reduce((sum, e) => sum + e.total, 0)
    const forAsha = (await listMyGroups(asha.client)).find((g) => g.id === goa)!
    const forBilal = (await listMyGroups(bilal.client)).find((g) => g.id === goa)!
    expect(forAsha).toMatchObject({ totalSpentPaise: total, myPaidPaise: paid(ma) })
    expect(forBilal).toMatchObject({ totalSpentPaise: total, myPaidPaise: paid(mb) })
    expect(paid(mb)).toBe(90_000)
  })

  it('the feed card says what it was, who paid and how it was split', async () => {
    const feed = await fetchGroupActivity(bilal.client, goa, { limit: 100 })
    const dinner = feed.find((a) => a.kind === 'expense_created' && a.details.title === 'Dinner')!
    expect(activityText(dinner, bilal.userId)).toBe('Asha added an expense of ₹900 for “Dinner”')
    expect(expenseCardFacts(dinner, bilal.userId)).toMatchObject({ paidBy: 'Paid by you', split: 'Dutch, item by item · 3 people' })
    const cab = feed.find((a) => a.kind === 'expense_created' && a.details.title === 'Cab')!
    expect(expenseCardFacts(cab, bilal.userId)).toMatchObject({ paidBy: 'Paid by Asha', split: 'Split equally · 3 people', category: { emoji: '🛺' } })
  })
})

describe('who can add and read expenses', () => {
  it('outsiders and signed-out visitors can neither read nor add them', async () => {
    const { data } = await farid.client.from('expenses').select('id').eq('group_id', goa)
    expect(data).toEqual([])
    const { data: shares } = await farid.client.from('expense_participants').select('member_id').eq('group_id', goa)
    expect(shares).toEqual([])
    await expect(createGroupExpense(farid.client, request(draft({ amount: '10' })))).rejects.toMatchObject({
      code: '42501',
      message: "You can't add expenses to this group. You may no longer be a member.",
    })
    const anon = await anonClient().from('expenses').select('id')
    expect(anon.error?.code).toBe('42501')
    await expect(createGroupExpense(anonClient(), request(draft({ amount: '10' })))).rejects.toMatchObject({
      message: 'Your session has ended. Please sign in again.',
    })
    expect(await callFunction(request(draft({ amount: '10' })), 'not-a-real-token')).toMatchObject({ status: 401, json: { error: { code: 'unauthenticated' } } })
  })

  it('only the server saves expenses: members can’t call the database function, and the old one is gone', async () => {
    const direct = await asha.client.rpc('save_group_expense' as never, {
      p_user_id: asha.userId,
      p_group_id: goa,
      p_request_id: randomUUID(),
      p_title: 'Sneaky',
      p_description: null,
      p_category: 'food',
      p_expense_date: '2026-12-01',
      p_paid_by: ma,
      p_split_type: 'SPLIT',
      p_total_paise: 1000,
      p_participants: [{ member_id: ma, share_paise: 1 }, { member_id: mb, share_paise: 999 }],
      p_items: null,
    } as never)
    expect(direct.error?.code).toBe('42501')
    const old = await asha.client.rpc('create_group_expense' as never, { p_group_id: goa } as never)
    expect(old.error?.code).toBe('PGRST202')
  })

  it('the server ignores shares sent by the client and calculates its own', async () => {
    const body = {
      ...request(draft({ title: 'Tampered', amount: '300', participants: [ma, mb, me] })),
      shares: [{ memberId: ma, sharePaise: 1 }],
      p_participants: [{ member_id: ma, share_paise: 1 }, { member_id: mb, share_paise: 1 }, { member_id: me, share_paise: 29_998 }],
    }
    const { status, json } = await callFunction(body, await tokenOf(asha))
    expect(status).toBe(200)
    saved.push({ total: 30_000, paidBy: ma })
    const { participants } = await stored(json.id!)
    expect(participants.map((p) => p.share_paise)).toEqual([10_000, 10_000, 10_000])
  })

  it('refuses malformed requests', async () => {
    const token = await tokenOf(asha)
    expect(await callFunction('{not json', token)).toMatchObject({ status: 400, json: { error: { code: '22023' } } })
    expect(await callFunction({ ...request(draft({ amount: '10' })), method: 'PERCENT' }, token)).toMatchObject({ status: 400, json: { error: { code: '22023' } } })
    const tooSmall = await callFunction({ ...request(draft({ amount: '10' })), totalPaise: 2 }, token)
    expect(tooSmall).toMatchObject({ status: 422, json: { error: { code: '22023', issues: [{ code: 'total_too_small' }] } } })
  })

  it('members read expenses but never write them directly, nor see the retry keys', async () => {
    const insert = await bilal.client.from('expenses').insert({ group_id: goa, paid_by: mb, title: 'Sneaky', total_amount_paise: 100, category: 'food', expense_date: '2026-12-01', split_type: 'SPLIT' })
    expect(insert.error?.code).toBe('42501')
    const update = await bilal.client.from('expense_participants').update({ share_paise: 1 }).eq('group_id', goa)
    expect(update.error?.code).toBe('42501')
    const keys = await bilal.client.from('expenses').select('creation_request_id').eq('group_id', goa)
    expect(keys.error?.code).toBe('42501')
  })

  it('refuses items that don’t add up (with the difference), people from outside the group, and archived groups', async () => {
    const base = request(draft({ amount: '10' }))
    const dosa = { id: 'dosa', name: 'Dosa', unitPricePaise: 1000, quantity: 1, sharing: 'equal' as const, consumers: [{ participantId: ma, units: null }] }
    await expect(createGroupExpense(asha.client, { ...base, method: 'DUTCH', totalPaise: 1500, items: [dosa], participants: [ma] })).rejects.toMatchObject({ code: 'PKY15' })
    const mismatch = await callFunction({ ...base, method: 'DUTCH', totalPaise: 1500, items: [dosa], participants: [ma] }, await tokenOf(asha))
    expect(mismatch).toMatchObject({ status: 422, json: { error: { code: 'PKY15', issues: [{ code: 'items_total_mismatch', differencePaise: -500 }] } } })

    const flat = await createGroup(farid, "Farid's flat")
    const outsider = expenseMembers(await fetchGroupMembers(farid.client, flat))[0]!.memberId
    await expect(createGroupExpense(asha.client, { ...base, requestId: randomUUID(), paidBy: outsider })).rejects.toMatchObject({ code: 'PKY14' })
    await expect(createGroupExpense(asha.client, { ...base, requestId: randomUUID(), participants: [ma, outsider] })).rejects.toMatchObject({ code: 'PKY14' })

    const old = await createGroup(asha, 'Old trip')
    const mine = expenseMembers(await fetchGroupMembers(asha.client, old))[0]!.memberId
    const { error } = await asha.client.rpc('set_group_archived', { p_group_id: old, p_archived: true })
    expect(error).toBeNull()
    await expect(createGroupExpense(asha.client, { ...base, requestId: randomUUID(), groupId: old, paidBy: mine, participants: [mine] })).rejects.toMatchObject({
      code: 'PKY03',
      message: 'This group is archived. Restore it before adding expenses.',
    })
  })
})

describe('live updates', () => {
  it('members hear "group" (spending changed) and "activity" when an expense is added', async () => {
    const live = await createGroup(asha, 'Live trip')
    const { error } = await asha.client.rpc('add_group_member_by_phone', { p_group_id: live, p_phone: bilal.phone })
    if (error) throw error
    const members = expenseMembers(await fetchGroupMembers(asha.client, live))
    const mine = members.find((p) => p.userId === asha.userId)!.memberId

    const received: string[] = []
    const channel = bilal.client.channel(`group:${live}`, { config: { private: true } })
    channels.push([bilal.client, channel])
    for (const event of ['group', 'activity']) channel.on('broadcast', { event }, () => received.push(event))
    const status = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('NO ANSWER'), 10_000)
      channel.subscribe((state) => {
        if (state === 'SUBSCRIBED' || state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          clearTimeout(timer)
          resolve(state)
        }
      })
    })
    expect(status).toBe('SUBSCRIBED')

    // The local Realtime server may take a moment to start streaming after SUBSCRIBED: add expenses
    // until the signals arrive.
    for (let i = 0; i < 30 && !(received.includes('group') && received.includes('activity')); i++) {
      const d = draft({ title: `Snack ${i}`, amount: '20', paidBy: mine, participants: [mine] })
      await save(d, asha, live, members)
      await new Promise((r) => setTimeout(r, 500))
    }
    expect(received).toContain('group')
    expect(received).toContain('activity')
  }, 60_000)
})
