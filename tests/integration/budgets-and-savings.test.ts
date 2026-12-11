/**
 * Budgets, savings and safe to spend (Phase 9B) through the local stack, with the app's own code
 * and real phone sign-ups. Hari gives Pocky his balance and plan, then spends: a dinner he pays
 * for in a group with Rahul (only his share is spending; what he paid leaves his balance once),
 * Rahul paying him back (counted once it's confirmed), an expense of his own, a bill and savings.
 * Safe to spend follows every step; budgets warn at 80% and when used up; nobody else sees or
 * changes any of it. The full database rule set is in supabase/tests/budgets_and_savings.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import {
  deleteBudget,
  deleteSavingsMove,
  fetchMoneyOverview,
  moneyAlerts,
  payBill,
  recordBalance,
  saveBill,
  saveBudget,
  saveMoneySettings,
  saveSavingsMove,
  type MoneyOverview,
} from '../../src/lib/moneyPlan'
import { savePersonalExpense } from '../../src/lib/personalExpenses'
import { recordPayment, resolvePayment } from '../../src/lib/settlements'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { anonClient, approveExpense, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let goa: string
let mh: string
let mr: string
const users: string[] = []
const createdGroups: string[] = []

const TODAY = new Date().toISOString().slice(0, 10)

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

const overview = (person: Person): Promise<MoneyOverview> => fetchMoneyOverview(person.client, TODAY)
const figures = (o: MoneyOverview) => ({
  available: o.balance?.availablePaise ?? null,
  reserved: o.savings.reservedPaise,
  owe: o.groups.owePaise,
  owed: o.groups.owedPaise,
  billsDue: o.billsDue.totalPaise,
  safe: o.safeToSpend?.amountPaise ?? null,
  spent: o.month.spentPaise,
})

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')

  const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  goa = data
  createdGroups.push(goa)
  const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: rahul.phone })
  if (addError) throw addError
  const people = expenseMembers(await fetchGroupMembers(hari.client, goa))
  mh = people.find((p) => p.userId === hari.userId)!.memberId
  mr = people.find((p) => p.userId === rahul.userId)!.memberId
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('safe to spend', () => {
  it('starts from the balance you give, and follows group and personal spending, payments, bills and savings, each counted once', async () => {
    // Nothing known yet: Pocky never guesses a balance.
    const fresh = await overview(hari)
    expect(fresh.settings).toBeNull()
    expect(fresh.balance).toBeNull()
    expect(fresh.safeToSpend).toBeNull()

    const plan = { monthlyIncomePaise: 5_000_000, savingsTargetPaise: 1_000_000, reserveKind: 'percent' as const, reserveAmountPaise: null, reservePercent: 20, alertBelowPaise: 500_000, monthStartDay: 1 }
    expect(await saveMoneySettings(hari.client, null, plan)).toBe(1)
    await expect(saveMoneySettings(hari.client, null, plan)).rejects.toThrow(/Your settings were changed since you opened them/)
    const requestId = randomUUID()
    await recordBalance(hari.client, requestId, { paise: 3_000_000, asOf: TODAY })
    await recordBalance(hari.client, requestId, { paise: 3_000_000, asOf: TODAY })
    let o = await overview(hari)
    expect(o.checkins).toHaveLength(1)
    expect(o.savings.plannedPaise).toBe(1_000_000)
    expect(figures(o)).toEqual({ available: 3_000_000, reserved: 0, owe: 0, owed: 0, billsDue: 0, safe: 3_000_000, spent: 0 })

    // Hari pays ₹900 for dinner, half each (recorded after he gave his balance, on the same day).
    const draft = { ...newExpenseDraft(TODAY), title: 'Dinner', amount: '900', paidBy: mh, participants: [mh, mr] }
    const dinner = await createGroupExpense(hari.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluateDraft(draft, expenseMembers(await fetchGroupMembers(hari.client, goa)))))
    // Waiting for Rahul's approval, it isn't counted.
    expect(figures(await overview(hari))).toMatchObject({ available: 3_000_000, owed: 0, spent: 0 })
    await approveExpense(dinner)
    o = await overview(hari)
    // ₹900 left his balance; ₹450 is his spending; Rahul's ₹450 is expected in, not counted.
    expect(figures(o)).toEqual({ available: 2_910_000, reserved: 0, owe: 0, owed: 45_000, billsDue: 0, safe: 2_910_000, spent: 45_000 })
    expect(o.balance!.since).toMatchObject({ groupPaidPaise: -90_000, personalPaise: 0 })
    expect(o.month).toMatchObject({ personalPaise: 0, groupPaise: 45_000 })

    // Rahul pays him back: counted once Hari confirms it.
    const payment = await recordPayment(rahul.client, goa, randomUUID(), { fromId: mr, toId: mh, amountPaise: 45_000, date: TODAY, note: null, method: 'upi' })
    expect(figures(await overview(hari))).toMatchObject({ available: 2_910_000, owed: 45_000 })
    await resolvePayment(hari.client, 'confirm', payment)
    expect(figures(await overview(hari))).toMatchObject({ available: 2_955_000, owed: 0, spent: 45_000 })

    // Lunch of his own.
    await savePersonalExpense(hari.client, { id: null, requestId: randomUUID() }, { title: 'Lunch', amountPaise: 20_000, date: TODAY, category: 'food', merchant: null, paymentMethod: 'upi', note: null, receiptId: null })

    // Rent due today, and ₹5,000 set aside.
    const rent = await saveBill(hari.client, { id: null, requestId: randomUUID() }, { name: 'Rent', amountPaise: 1_000_000, category: 'rent', frequency: 'monthly', nextDue: TODAY })
    const move = await saveSavingsMove(hari.client, randomUUID(), { kind: 'reserve', amountPaise: 500_000, movedOn: TODAY, note: null })
    o = await overview(hari)
    expect(figures(o)).toEqual({ available: 2_935_000, reserved: 500_000, owe: 0, owed: 0, billsDue: 1_000_000, safe: 1_435_000, spent: 65_000 })
    expect(o.billsDue.items).toEqual([{ billId: rent, name: 'Rent', category: 'rent', amountPaise: 1_000_000, dueOn: TODAY, overdue: false }])
    await expect(saveSavingsMove(hari.client, randomUUID(), { kind: 'release', amountPaise: 500_001, movedOn: TODAY, note: null })).rejects.toThrow("That's more than you have set aside.")

    // Paid and recorded as an expense: off the balance and out of the bills due, so safe to spend
    // doesn't change. The rent counts once.
    const paid = await payBill(hari.client, rent, randomUUID(), TODAY, { amountPaise: 1_000_000, paidOn: TODAY, record: true, paymentMethod: 'net_banking' })
    expect(paid.expenseId).toEqual(expect.any(String))
    o = await overview(hari)
    expect(figures(o)).toEqual({ available: 1_935_000, reserved: 500_000, owe: 0, owed: 0, billsDue: 0, safe: 1_435_000, spent: 1_065_000 })
    expect(o.bills[0]).toMatchObject({ id: rent, paidThrough: TODAY })
    expect(o.bills[0]!.nextDue! > TODAY).toBe(true)

    // Undoing the savings frees them up again.
    await deleteSavingsMove(hari.client, move)
    expect(figures(await overview(hari))).toMatchObject({ reserved: 0, safe: 1_935_000 })
  })
})

describe('budgets', () => {
  it('count your own spending and your shares, warn at 80% and when used up, and are one per category a month', async () => {
    const food = await saveBudget(hari.client, null, { category: 'food', period: 'month', amountPaise: 60_000, startsOn: null, endsOn: null, name: null })
    const all = await saveBudget(hari.client, null, { category: null, period: 'month', amountPaise: 1_300_000, startsOn: null, endsOn: null, name: null })
    await expect(saveBudget(hari.client, null, { category: 'food', period: 'month', amountPaise: 1, startsOn: null, endsOn: null, name: null })).rejects.toThrow(
      'You already have a Food budget for each month.',
    )
    const o = await overview(hari)
    // Food: the ₹450 dinner share and the ₹200 lunch (not the ₹900 he paid). Everything: ₹10,650 of ₹13,000.
    expect(o.budgets.map((b) => [b.id, b.spentPaise, b.level])).toEqual([
      [all, 1_065_000, 'warning'],
      [food, 65_000, 'reached'],
    ])
    expect(moneyAlerts(o).map((a) => a.title)).toEqual(['🍜 Food: budget used up', 'Everything: 81% of the budget used'])
    await deleteBudget(hari.client, all)
    expect((await overview(hari)).budgets.map((b) => b.id)).toEqual([food])
  })
})

describe('privacy', () => {
  it('nobody else sees or changes your settings, balance, budgets, bills or savings', async () => {
    const mine = await overview(hari)
    for (const table of ['money_settings', 'balance_checkins', 'budgets', 'recurring_bills', 'recurring_bill_payments', 'savings_moves'] as const) {
      const { data, error } = await rahul.client.from(table).select('*')
      expect(error).toBeNull()
      expect(data, table).toEqual([])
    }
    await expect(deleteBudget(rahul.client, mine.budgets[0]!.id)).rejects.toThrow('You can only change your own budgets, bills and savings.')
    await expect(payBill(rahul.client, mine.bills[0]!.id, randomUUID(), mine.bills[0]!.nextDue!, { amountPaise: 1, paidOn: TODAY, record: false, paymentMethod: null })).rejects.toThrow(
      'You can only change your own budgets, bills and savings.',
    )

    // Rahul's own figures: his ₹450 share, nothing owed now, no balance given.
    const his = await overview(rahul)
    expect(figures(his)).toEqual({ available: null, reserved: 0, owe: 0, owed: 0, billsDue: 0, safe: null, spent: 45_000 })

    // Signed out, nothing at all.
    const { error } = await anonClient().rpc('get_money_overview', { p_today: TODAY })
    expect(error?.code).toBe('42501')
  })
})
