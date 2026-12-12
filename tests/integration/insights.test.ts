/**
 * Financial insights (Phase 10) through the local stack, with the app's own code and real phone
 * sign-ups. Hari records expenses of his own and shares a dinner with Rahul; the insights the app
 * works out from get_insights agree with the Budgets page's figures (get_money_overview), merge a
 * merchant's spellings, count only approved group spending, and are his alone. The full database
 * rule set is in supabase/tests/insights.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import {
  addDays,
  balanceSeries,
  budgetMonthOf,
  budgetPerformance,
  categoryBreakdown,
  dashboardFetchWindow,
  dashboardSpending,
  fetchInsights,
  groupBreakdown,
  monthComparison,
  spendTotals,
  topMerchants,
  type Insights,
} from '../../src/lib/insights'
import { fetchMoneyOverview, recordBalance, saveBudget, saveMoneySettings, saveSavingsMove } from '../../src/lib/moneyPlan'
import { savePersonalExpense } from '../../src/lib/personalExpenses'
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

// As the app does it: your local date.
const d = new Date()
const TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ago = (n: number) => addDays(TODAY, -n)

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

const own = (person: Person, title: string, rupees: number, daysAgo: number, category: string, merchant: string | null) =>
  savePersonalExpense(person.client, { id: null, requestId: randomUUID() }, { title, amountPaise: rupees * 100, date: ago(daysAgo), category, merchant, paymentMethod: 'upi', note: null, receiptId: null })

async function shared(by: Person, paidBy: string, title: string, rupees: number, daysAgo: number, category: 'food' | 'stay') {
  const draft = { ...newExpenseDraft(ago(daysAgo)), title, amount: String(rupees), category, paidBy, participants: [mh, mr] }
  return createGroupExpense(by.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluateDraft(draft, expenseMembers(await fetchGroupMembers(by.client, goa)))))
}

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

describe('insights', () => {
  let data: Insights
  const window = { from: ago(60), to: TODAY }

  it('add up what Hari recorded, agreeing with the Budgets page', async () => {
    await saveMoneySettings(hari.client, null, { monthlyIncomePaise: null, savingsTargetPaise: 300_000, reserveKind: 'none', reserveAmountPaise: null, reservePercent: null, alertBelowPaise: null, monthStartDay: 1 })
    await recordBalance(hari.client, randomUUID(), { paise: 2_000_000, asOf: ago(20) })
    await saveBudget(hari.client, null, { category: 'food', period: 'month', amountPaise: 500_000, startsOn: null, endsOn: null, name: null })
    await own(hari, 'Books', 800, 40, 'education', 'Sapna')
    await own(hari, 'Coffee', 250, 6, 'food', 'BLUE TOKAI')
    await own(hari, 'Coffee', 300, 1, 'food', 'Blue Tokai')
    await own(hari, 'Cab', 420, 0, 'travel', null)
    await saveSavingsMove(hari.client, randomUUID(), { kind: 'reserve', amountPaise: 100_000, movedOn: ago(2), note: null })
    // Dinner, Hari pays ₹1,800, half each; the hotel Rahul adds waits for Hari's approval.
    await approveExpense(await shared(hari, mh, 'Dinner', 1800, 3, 'food'))
    await shared(rahul, mr, 'Hotel', 5000, 3, 'stay')

    data = await fetchInsights(hari.client, window, TODAY)
    expect(data).toMatchObject({ today: TODAY, from: window.from, to: TODAY, monthStartDay: 1, firstOn: ago(40) })

    // Everything in the window: ₹1,770 of his own, ₹900 his half of the dinner; the hotel isn't spending yet.
    expect(spendTotals(data.lines, window.from, TODAY)).toEqual({ totalPaise: 267_000, personalPaise: 177_000, groupPaise: 90_000, expenses: 5 })

    // This month, as the Budgets page counts it.
    const overview = await fetchMoneyOverview(hari.client, TODAY)
    const month = budgetMonthOf(TODAY, 1)
    const inMonth = spendTotals(data.lines, month.from, TODAY)
    expect([inMonth.totalPaise, inMonth.personalPaise, inMonth.groupPaise]).toEqual([overview.month.spentPaise, overview.month.personalPaise, overview.month.groupPaise])
    expect(monthComparison(data.lines, TODAY, 1, data.firstOn).thisMonth.paise).toBe(overview.month.spentPaise)
    // The Food budget, now: the same as the Budgets page says.
    const [food] = budgetPerformance(data, TODAY, 1)
    expect(food!.current!.spentPaise).toBe(overview.budgets[0]!.spentPaise)
    // His balance today: what the Budgets page says he has.
    expect(balanceSeries(data, window.from, TODAY).at(-1)!.availablePaise).toBe(overview.balance!.availablePaise)
    expect(balanceSeries(data, window.from, TODAY)[0]!.on).toBe(ago(20))
  })

  it('by category, merchant and group', () => {
    const categories = categoryBreakdown(data.lines, window.from, TODAY, data.categories)
    expect(categories.rows.map((r) => [r.id, r.paise, r.percent])).toEqual([
      ['food', 145_000, 54],
      ['education', 80_000, 30],
      ['travel', 42_000, 16],
    ])
    expect(categories.highest?.name).toBe('Food')

    // The two spellings are one merchant, named as he last wrote it.
    const merchants = topMerchants(data, window.from, TODAY)
    expect(merchants.rows.map((r) => [r.name, r.paise, r.expenses])).toEqual([
      ['Sapna', 80_000, 1],
      ['Blue Tokai', 55_000, 2],
    ])
    expect(merchants.withoutMerchantPaise).toBe(132_000)

    const groups = groupBreakdown(data, { from: window.from, to: TODAY, bucket: 'week' }, 1, TODAY)
    expect(groups.rows.map((r) => [r.name, r.totalPaise, r.sharePaise, r.paidPaise, r.sharePercent])).toEqual([['Goa Trip', 180_000, 90_000, 180_000, 50]])
  })

  it('the dashboard’s spending panels come from the same figures', async () => {
    const dash = dashboardSpending(await fetchInsights(hari.client, dashboardFetchWindow(TODAY), TODAY))
    const month = budgetMonthOf(TODAY, 1)
    expect(dash.monthly[0]).toEqual({ label: 'So far', paise: spendTotals(data.lines, month.from, TODAY).totalPaise })
    expect(dash.categories.reduce((s, c) => s + c.paise, 0)).toBe(spendTotals(data.lines, month.from, TODAY).totalPaise)
  })

  it('are his alone: Rahul sees his own half of the dinner, and nothing of Hari’s', async () => {
    const theirs = await fetchInsights(rahul.client, window, TODAY)
    expect(theirs.lines.map((l) => [l.source, l.amountPaise])).toEqual([['group', 90_000]])
    expect(theirs.budgets).toEqual([])
    expect(theirs.balance).toEqual([])
    expect(theirs.savings.moves).toEqual([])
    expect(groupBreakdown(theirs, { from: window.from, to: TODAY, bucket: 'week' }, 1, TODAY).rows.map((r) => [r.totalPaise, r.paidPaise])).toEqual([[180_000, 0]])
  })

  it('says plainly what’s wrong with a period, and needs you signed in', async () => {
    await expect(fetchInsights(hari.client, { from: TODAY, to: ago(1) }, TODAY)).rejects.toThrow('Pick a last day on or after the first.')
    await expect(fetchInsights(hari.client, { from: '2020-01-01', to: TODAY }, TODAY)).rejects.toThrow('Pick a period of up to four years.')
    await expect(fetchInsights(anonClient(), window, TODAY)).rejects.toThrow("We couldn't work out your insights. Please try again.")
  })
})
