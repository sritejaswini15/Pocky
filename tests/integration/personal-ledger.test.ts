/**
 * The personal ledger through the local stack, with the app's own code: personal expenses saved,
 * edited and deleted (reversals in your own books), a refund recorded through the
 * record-expense-refund Edge Function (parts worked out on the server), payments recorded,
 * confirmed and declined, and get_personal_ledger read back and turned into transactions
 * (personalTransactions): every type, the running balance ending at the balance on your group
 * cards, what you spent, pending items kept apart, filters, and nobody seeing anyone else's books.
 * The full database rule set is in supabase/tests/personal_ledger.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupMembers, listMyGroups } from '../../src/lib/groups'
import { fetchGroupLedger, positions } from '../../src/lib/ledger'
import { deletePersonalExpense, savePersonalExpense } from '../../src/lib/personalExpenses'
import { fetchPersonalLedger, matches, NO_FILTERS, personalTransactions, standing, totals, type Transaction } from '../../src/lib/personalLedger'
import { evaluateRefund, newRefundDraft, recordRefund, toRecordRefundRequest } from '../../src/lib/refunds'
import { recordPayment, resolvePayment } from '../../src/lib/settlements'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { approveExpense, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
const users: string[] = []
const createdGroups: string[] = []

let goa: string
let people: ExpenseMember[]
let mh: string, mr: string, mp: string
let dinner: string
let books: string

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

const ledgerOf = async (person: Person) => {
  const b = (await fetchPersonalLedger(person.client))!
  return { books: b, ...personalTransactions(b, person.userId) }
}
const shape = (t: Transaction) => [t.title, t.type, t.direction, t.amountPaise, t.spendingPaise, t.balancePaise]

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')

  const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  goa = data
  createdGroups.push(goa)
  for (const [phone, name] of [[rahul.phone, undefined], [randomIndianMobile(), 'Priya']] as const) {
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: phone, ...(name ? { p_name: name } : {}) })
    if (addError) throw addError
  }
  people = expenseMembers(await fetchGroupMembers(hari.client, goa))
  mh = people.find((p) => p.userId === hari.userId)!.memberId
  mr = people.find((p) => p.userId === rahul.userId)!.memberId
  mp = people.find((p) => p.invited)!.memberId

  const draft = { ...newExpenseDraft(), title: 'Dinner', amount: '900', paidBy: mh, participants: [mh, mr, mp] }
  const evaluation = evaluateDraft(draft, people)
  dinner = await createGroupExpense(hari.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluation))
  // Rahul accepts, and Hari confirms for Priya (invited): approved (Phase 8).
  await approveExpense(dinner)
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('personal expenses', () => {
  it('are posted to your own books, corrected by reversal, and deleted by reversal', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const request = randomUUID()
    const values = { title: 'Books', amountPaise: 50000, date: today, category: 'shopping', merchant: null, paymentMethod: 'upi' as const, note: null, receiptId: null }
    books = (await savePersonalExpense(hari.client, { id: null, requestId: request }, values)).id
    expect(await savePersonalExpense(hari.client, { id: null, requestId: request }, values)).toEqual({ id: books, version: 1, learned: null })
    await savePersonalExpense(hari.client, { id: books, baseVersion: 1 }, { ...values, amountPaise: 45000, note: 'Two novels' })
    const coffee = (await savePersonalExpense(hari.client, { id: null, requestId: randomUUID() }, { ...values, title: 'Coffee', amountPaise: 12000, category: 'food' })).id
    await deletePersonalExpense(hari.client, coffee)

    const { books: b, confirmed } = await ledgerOf(hari)
    expect(b.personalExpenses.map((e) => [e.title, e.amountPaise, e.status])).toEqual(
      expect.arrayContaining([
        ['Books', 45000, 'recorded'],
        ['Coffee', 12000, 'deleted'],
      ]),
    )
    const personal = confirmed.filter((t) => t.scope === 'personal')
    expect(personal.map((t) => [t.title, t.type, t.spendingPaise, t.correction]).reverse()).toEqual([
      ['Books', 'personal_expense', 50000, null],
      ['Books', 'adjustment', -50000, 'reversal'],
      ['Books', 'personal_expense', 45000, 'repost'],
      ['Coffee', 'personal_expense', 12000, null],
      ['Coffee', 'adjustment', -12000, 'reversal'],
    ])
    expect(personal.every((t) => t.balancePaise === 0)).toBe(true)
    expect(totals(personal).spentPaise).toBe(45000)
  })

  it('are nobody else’s business', async () => {
    const { data } = await rahul.client.from('personal_expenses').select('id')
    expect(data).toEqual([])
    await expect(deletePersonalExpense(rahul.client, books)).rejects.toThrow('You can only change your own expenses.')
    const { books: b } = await ledgerOf(rahul)
    expect(b.personalExpenses).toEqual([])
    expect(b.personalEntries).toEqual([])
  })
})

describe('refunds', () => {
  it('records ₹300 back on the dinner, divided by the server in proportion to everyone’s share', async () => {
    const ledger = (await fetchGroupLedger(hari.client, goa))!
    const expense = ledger.expenses.find((e) => e.id === dinner)!
    const draft = { ...newRefundDraft(expense), amount: '300', note: 'One dish was cancelled' }
    const evaluation = evaluateRefund(draft, ledger, expense)
    expect(evaluation.plan).toMatchObject({ ok: true, parts: [{ amountPaise: 10000 }, { amountPaise: 10000 }, { amountPaise: 10000 }] })
    await recordRefund(hari.client, toRecordRefundRequest(goa, expense, randomUUID(), draft, evaluation))

    const after = (await fetchGroupLedger(hari.client, goa))!
    expect(after.refunds).toHaveLength(1)
    expect(after.refunds[0]!.shares.map((s) => s.amountPaise)).toEqual([10000, 10000, 10000])
    const p = positions(after)
    expect([mh, mr, mp].map((m) => p.get(m)!.balancePaise)).toEqual([40000, -20000, -20000])
    expect((await listMyGroups(hari.client)).find((g) => g.id === goa)).toMatchObject({ totalSpentPaise: 60000, myBalancePaise: 40000 })
  })

  it('refuses more than is left to refund, whatever the client claims', async () => {
    const ledger = (await fetchGroupLedger(hari.client, goa))!
    const expense = ledger.expenses.find((e) => e.id === dinner)!
    const tooMuch = { groupId: goa, expenseId: dinner, requestId: randomUUID(), amountPaise: 20001, receivedBy: mh, forMembers: [mr], date: expense.expenseDate, note: null }
    await expect(recordRefund(hari.client, tooMuch)).rejects.toThrow("That's more than is left to refund on this expense.")
  })
})

describe('payments to settle up', () => {
  let paid: string

  it('Rahul records paying Hari ₹200: pending for both until Hari confirms it', async () => {
    paid = await recordPayment(rahul.client, goa, randomUUID(), { fromId: mr, toId: mh, amountPaise: 20000, date: new Date().toISOString().slice(0, 10), note: 'UPI' })
    const rahuls = await ledgerOf(rahul)
    expect(rahuls.pending.map(shape)).toEqual([['You paid Hari', 'settlement_paid', 'paid', 20000, 0, 20000]])
    expect(rahuls.pending[0]!.note).toBe('Waiting for Hari to confirm: not in any balance yet')
    expect(standing(rahuls.books).balancePaise).toBe(-20000)

    const haris = await ledgerOf(hari)
    expect(haris.pending.map((t) => t.note)).toEqual(['Waiting for you to confirm: not in any balance yet'])
    await expect(resolvePayment(rahul.client, 'confirm', paid)).rejects.toThrow('Only whoever was paid can confirm this payment.')
    await resolvePayment(hari.client, 'confirm', paid)
    await expect(resolvePayment(hari.client, 'confirm', paid)).rejects.toThrow('This payment has already been confirmed, declined or cancelled.')
  })

  it('a declined payment never counts', async () => {
    const declined = await recordPayment(rahul.client, goa, randomUUID(), { fromId: mr, toId: mh, amountPaise: 5000, date: new Date().toISOString().slice(0, 10), note: null })
    await resolvePayment(hari.client, 'decline', declined)
    const rahuls = await ledgerOf(rahul)
    expect(rahuls.pending).toEqual([])
    expect(rahuls.confirmed.some((t) => t.settlementId === declined)).toBe(false)
  })
})

describe('your ledger', () => {
  it('Rahul: his share, his part of the refund, the payment he made, ending at ₹0', async () => {
    const { books: b, confirmed } = await ledgerOf(rahul)
    expect(confirmed.map(shape).reverse()).toEqual([
      ['Dinner', 'group_share', 'owe', 30000, 30000, -30000],
      ['Refund: Dinner', 'refund', 'owed', 10000, -10000, 10000],
      ['You paid Hari', 'settlement_paid', 'paid', 20000, 0, 20000],
    ])
    expect(confirmed.map((t) => t.runningBalancePaise).reverse()).toEqual([-30000, -20000, 0])
    expect(standing(b).balancePaise).toBe(0)
    expect((await listMyGroups(rahul.client)).find((g) => g.id === goa)!.myBalancePaise).toBe(0)
    expect(totals(confirmed).spentPaise).toBe(20000)
  })

  it('Hari: personal expenses, the bill he paid for others, the refund he got and the payment he received', async () => {
    const { books: b, confirmed, pending } = await ledgerOf(hari)
    const group = confirmed.filter((t) => t.scope === 'group')
    expect(group.map(shape).reverse()).toEqual([
      ['Dinner', 'paid_for_others', 'paid', 90000, 30000, 60000],
      ['Refund: Dinner', 'refund', 'received', 30000, -10000, -20000],
      ['Rahul paid you', 'settlement_received', 'received', 20000, 0, -20000],
    ])
    expect(group.at(-1)!.components).toEqual([
      { type: 'group_share', amountPaise: 30000 },
      { type: 'paid_for_others', amountPaise: 60000 },
    ])
    expect(pending).toEqual([])
    // The running balance ends at his balance with others: the sum of his postings, as on his group card.
    const balance = (await listMyGroups(hari.client)).find((g) => g.id === goa)!.myBalancePaise
    expect(standing(b).balancePaise).toBe(balance)
    expect(confirmed[0]!.runningBalancePaise).toBe(balance)
    // Spent: ₹450 of books, his ₹300 share less ₹100 back.
    expect(totals(confirmed).spentPaise).toBe(65000)
    // Filters.
    expect(confirmed.filter((t) => matches(t, { ...NO_FILTERS, scope: 'personal', type: 'personal_expense' })).map((t) => t.title)).toEqual(['Coffee', 'Books', 'Books'])
    expect(confirmed.filter((t) => matches(t, { ...NO_FILTERS, type: 'group_share' })).map((t) => t.title)).toEqual(['Dinner'])
    expect(confirmed.filter((t) => matches(t, { ...NO_FILTERS, groupId: goa, category: 'food' })).map((t) => t.title)).toEqual(['Refund: Dinner', 'Dinner'])
  })
})
