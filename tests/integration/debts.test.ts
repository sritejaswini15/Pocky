/**
 * Who owes whom through the local stack, with the app's own code: expenses saved through the
 * create-group-expense Edge Function, balances read back two ways (every posting through
 * get_group_ledger, which the group's ledger page adds up, and list_my_group_balances, which the
 * Settlements page uses), and the same settlement plan worked out from both. Then the plan is
 * followed: a payment recorded, confirmed, and everyone left at zero. The database's own rules are
 * in supabase/tests/debt_calculation.test.sql; the algorithm's in src/lib/debtSimplification.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseDraft, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupMembers, listMyGroups } from '../../src/lib/groups'
import { debts, fetchGroupBalances, fetchGroupLedger, groupBalances, groupPlans, memberLedger, positions } from '../../src/lib/ledger'
import { fetchPersonalLedger, mySettlementPlan } from '../../src/lib/personalLedger'
import { recordPayment, resolvePayment } from '../../src/lib/settlements'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { approveExpense, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let priya: Person
const users: string[] = []
const createdGroups: string[] = []

/** Goa Trip, and its memberships: Hari, Rahul, Priya. */
let goa: string
let people: ExpenseMember[]
let mh: string, mr: string, mp: string

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function newGroup(name: string): Promise<{ id: string; people: ExpenseMember[] }> {
  const { data: id, error } = await hari.client.rpc('create_group', { p_name: name, p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  createdGroups.push(id)
  for (const p of [rahul, priya]) {
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: id, p_phone: p.phone })
    if (addError) throw addError
  }
  return { id, people: expenseMembers(await fetchGroupMembers(hari.client, id)) }
}

async function save(by: Person, groupId: string, members: ExpenseMember[], d: Partial<ExpenseDraft>) {
  const full: ExpenseDraft = { ...newExpenseDraft(), title: 'Expense', ...d }
  const evaluation = evaluateDraft(full, members)
  expect(evaluation.issues).toEqual([])
  const id = await createGroupExpense(by.client, toCreateExpenseRequest(groupId, randomUUID(), full, evaluation))
  // Everyone in it agrees (Phase 8): only then is it in the balances.
  await approveExpense(id)
  return id
}

/** The plan as the Settlements page works it out for `person`: from list_my_group_balances. */
async function plansFor(person: Person) {
  return groupPlans(await fetchGroupBalances(person.client))
}

const today = () => new Date().toISOString().slice(0, 10)

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
  priya = await signUp('Priya')
  ;({ id: goa, people } = await newGroup('Goa Trip'))
  mh = people.find((p) => p.userId === hari.userId)!.memberId
  mr = people.find((p) => p.userId === rahul.userId)!.memberId
  mp = people.find((p) => p.userId === priya.userId)!.memberId
}, 90_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('the spec example', () => {
  it('Rahul owes Hari ₹500 and Priya owes Hari ₹300: Hari is owed ₹800, and each pays him', async () => {
    const concert = await newGroup('Concert')
    const [h, r, p] = [hari, rahul, priya].map((x) => concert.people.find((m) => m.userId === x.userId)!.memberId)
    await save(hari, concert.id, concert.people, { title: 'Tickets', amount: '800', paidBy: h!, participants: [r!, p!], splitType: 'UNEQUAL', amounts: { [r!]: '500', [p!]: '300' } })

    const ledger = (await fetchGroupLedger(hari.client, concert.id))!
    const b = groupBalances(ledger)
    expect(b.owing).toEqual([
      { memberId: r, amountPaise: 50000 },
      { memberId: p, amountPaise: 30000 },
    ])
    expect(b.owed).toEqual([{ memberId: h, amountPaise: 80000 }])
    expect(b.plan).toEqual([
      { fromId: r, toId: h, amountPaise: 50000 },
      { fromId: p, toId: h, amountPaise: 30000 },
    ])
    // The Settlements page reads the same balances another way and gets the same plan.
    for (const person of [hari, rahul, priya]) {
      expect((await plansFor(person)).find((x) => x.groupId === concert.id)!.plan).toEqual(b.plan)
    }
  })
})

describe('Goa Trip: simplifying, then settling up by the plan', () => {
  it('Hari pays ₹900 for dinner for three, Rahul ₹600 for a cab for Rahul and Priya: one payment settles it all', async () => {
    await save(hari, goa, people, { title: 'Dinner', amount: '900', paidBy: mh, participants: [mh, mr, mp] })
    await save(rahul, goa, people, { title: 'Cab', amount: '600', paidBy: mr, participants: [mr, mp] })

    const ledger = (await fetchGroupLedger(priya.client, goa))!
    const byMember = positions(ledger)
    expect([mh, mr, mp].map((m) => byMember.get(m)!.balancePaise)).toEqual([60000, 0, -60000])
    // Person to person there are three debts…
    expect(debts(ledger)).toHaveLength(3)
    // …but by balance one payment settles everyone.
    const b = groupBalances(ledger)
    expect(b.plan).toEqual([{ fromId: mp, toId: mh, amountPaise: 60000 }])
    expect(b.settled).toEqual([mr])

    // list_my_group_balances: the same balances, Rahul (at zero) left out, the same plan for everyone.
    const rows = (await fetchGroupBalances(hari.client)).filter((x) => x.groupId === goa)
    expect(rows.map((x) => [x.memberId, x.name, x.balancePaise]).sort()).toEqual(
      [
        [mh, 'Hari', 60000],
        [mp, 'Priya', -60000],
      ].sort(),
    )
    for (const person of [hari, rahul, priya]) {
      expect((await plansFor(person)).find((x) => x.groupId === goa)!.plan).toEqual(b.plan)
    }

    // Each person's part, as their Settlements page and member ledger show it.
    const partOf = async (person: Person) =>
      mySettlementPlan((await fetchPersonalLedger(person.client))!, await plansFor(person))
        .filter(({ group }) => group.groupId === goa)
        .map(({ transfer }) => transfer)
    expect(await partOf(priya)).toEqual([{ fromId: mp, toId: mh, amountPaise: 60000 }])
    expect(await partOf(hari)).toEqual([{ fromId: mp, toId: mh, amountPaise: 60000 }])
    expect(await partOf(rahul)).toEqual([])
    expect(memberLedger(ledger, mp, undefined, b.plan)).toMatchObject({ toPayPaise: 60000, toReceivePaise: 0 })
    expect(memberLedger(ledger, mr, undefined, b.plan)).toMatchObject({ toPayPaise: 0, toReceivePaise: 0 })
  })

  it('Priya pays Hari ₹600: nothing changes until he confirms it, then everyone is at zero', async () => {
    const paid = await recordPayment(priya.client, goa, randomUUID(), { fromId: mp, toId: mh, amountPaise: 60000, date: today(), note: 'UPI' })
    // Waiting for Hari: still in the plan.
    const waiting = (await fetchGroupLedger(hari.client, goa))!
    expect(groupBalances(waiting).plan).toEqual([{ fromId: mp, toId: mh, amountPaise: 60000 }])
    expect(waiting.settlements.find((s) => s.id === paid)!.status).toBe('pending')

    await resolvePayment(hari.client, 'confirm', paid)
    const settled = (await fetchGroupLedger(rahul.client, goa))!
    const b = groupBalances(settled)
    expect(b).toMatchObject({ owing: [], owed: [], outstandingPaise: 0, plan: [] })
    expect((await fetchGroupBalances(priya.client)).filter((x) => x.groupId === goa)).toEqual([])
    for (const person of [hari, rahul, priya]) {
      expect((await listMyGroups(person.client)).find((g) => g.id === goa)!.myBalancePaise).toBe(0)
    }
    // Pair by pair it looks uneven (Priya's payment covered what she owed Rahul and what Rahul owed
    // Hari), which is why who owes whom comes from the balances, not from pairs.
    expect(debts(settled).map((d) => d.amountPaise)).toEqual([30000, 30000, 30000])
  })
})
