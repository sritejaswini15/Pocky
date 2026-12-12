import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, localDateInput, newExpenseDraft, toCreateExpenseRequest } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import { addDays, budgetMonthOf } from '../../src/lib/insights'
import { formatPaise } from '../../src/lib/money'
import { recordBalance, saveBudget, saveMoneySettings, saveSavingsMove } from '../../src/lib/moneyPlan'
import { savePersonalExpense } from '../../src/lib/personalExpenses'
import { approveExpense, signInWithPhone } from '../integration/helpers'
import { backdateOtp, expect, newPhone, requestCode, test, typeCode } from './fixtures'

/**
 * Insights (Phase 10) in the real app against the local stack. Meera has ten weeks of records:
 * expenses of her own (two at the same café, spelt differently), a Goa trip with Rahul (a dinner
 * she paid for, a hotel he did, half each), a balance she gave Pocky 40 days ago, savings and a
 * Food budget. Her insights add up to exactly what she recorded, for the last 30 days, by week,
 * by month, for dates of her own, and the 30 days before; the dashboard's spending panels are
 * real too. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true })
}

const T = localDateInput()
const ago = (n: number) => addDays(T, -n)

type Spend = { title: string; category: string; merchant: string | null; rupees: number; daysAgo: number }
// In the order they're recorded (the later spelling of a merchant is the one shown).
const MINE: Spend[] = [
  { title: 'Books', category: 'education', merchant: 'Sapna Book House', rupees: 500, daysAgo: 70 },
  { title: 'Shoes', category: 'shopping', merchant: 'Myntra', rupees: 2400, daysAgo: 45 },
  { title: 'Dinner', category: 'food', merchant: 'Toit', rupees: 1600, daysAgo: 35 },
  { title: 'Electricity', category: 'bills', merchant: null, rupees: 1800, daysAgo: 20 },
  { title: 'Movie', category: 'entertainment', merchant: 'PVR', rupees: 700, daysAgo: 12 },
  { title: 'Coffee', category: 'food', merchant: 'THIRD WAVE COFFEE', rupees: 280, daysAgo: 8 },
  { title: 'Cab', category: 'travel', merchant: 'Uber', rupees: 450, daysAgo: 5 },
  { title: 'Groceries', category: 'food', merchant: "Nature's Basket", rupees: 1250, daysAgo: 2 },
  { title: 'Coffee', category: 'food', merchant: 'Third Wave Coffee', rupees: 320, daysAgo: 1 },
]
// Her share of the Goa trip: the dinner she paid ₹3,000 for, the hotel Rahul paid ₹6,000 for.
const SHARES = [
  { category: 'food', rupees: 1500, daysAgo: 3 },
  { category: 'travel', rupees: 3000, daysAgo: 10 },
]
const spentBetween = (from: number, to: number, filter: (s: { category: string }) => boolean = () => true) =>
  [...MINE, ...SHARES].filter((s) => s.daysAgo <= from && s.daysAgo >= to && filter(s)).reduce((sum, s) => sum + s.rupees * 100, 0)
const daysAgoOf = (ymd: string) => Math.round((new Date(`${T}T00:00:00Z`).getTime() - new Date(`${ymd}T00:00:00Z`).getTime()) / 86_400_000)

test('insights add up what you recorded, for any period', async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(240_000)
  const meera = await signInWithPhone(sink, newPhone(createdPhones))
  const rahul = await signInWithPhone(sink, newPhone(createdPhones))
  for (const [p, name] of [[meera, 'Meera Iyer'], [rahul, 'Rahul Nair']] as const) {
    const { error } = await p.client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', p.user.id)
    if (error) throw error
  }

  // Her plan, her balance 40 days ago, and a Food budget.
  await saveMoneySettings(meera.client, null, { monthlyIncomePaise: null, savingsTargetPaise: 500_000, reserveKind: 'none', reserveAmountPaise: null, reservePercent: null, alertBelowPaise: null, monthStartDay: 1 })
  await recordBalance(meera.client, randomUUID(), { paise: 4_000_000, asOf: ago(40) })
  await saveBudget(meera.client, null, { category: 'food', period: 'month', amountPaise: 400_000, startsOn: null, endsOn: null, name: null })
  for (const s of MINE) {
    await savePersonalExpense(meera.client, { id: null, requestId: randomUUID() }, { title: s.title, amountPaise: s.rupees * 100, date: ago(s.daysAgo), category: s.category, merchant: s.merchant, paymentMethod: 'upi', note: null, receiptId: null })
  }
  await saveSavingsMove(meera.client, randomUUID(), { kind: 'reserve', amountPaise: 200_000, movedOn: ago(5), note: null })

  // The Goa trip: Meera pays for dinner, Rahul for the hotel, half each, both approved.
  const { data: goa, error } = await meera.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  const { error: addError } = await meera.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: rahul.phone })
  if (addError) throw addError
  const people = expenseMembers(await fetchGroupMembers(meera.client, goa))
  const mm = people.find((p) => p.userId === meera.user.id)!.memberId
  const mr = people.find((p) => p.userId === rahul.user.id)!.memberId
  for (const [who, title, amount, category, daysAgo, paidBy] of [
    [meera, 'Dinner', '3000', 'food', 3, mm],
    [rahul, 'Hotel', '6000', 'stay', 10, mr],
  ] as const) {
    const draft = { ...newExpenseDraft(ago(daysAgo)), title, amount, category, paidBy, participants: [mm, mr] }
    const id = await createGroupExpense(who.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluateDraft(draft, expenseMembers(await fetchGroupMembers(who.client, goa)))))
    await approveExpense(id)
  }

  // Meera signs in.
  await backdateOtp(db, meera.phone, 120)
  await page.goto('/login')
  await typeCode(page, await requestCode(page, sink, meera.phone))
  await expect(page).toHaveURL(/\/app$/)

  // The dashboard's spending panels are real now, and lead to Insights.
  const overview = page.getByRole('region', { name: 'Spending overview' })
  await expect(overview.getByText('Not tracking yet')).toHaveCount(0)
  const month = budgetMonthOf(T, 1)
  const thisMonth = spentBetween(daysAgoOf(month.from), 0)
  if (thisMonth > 0) await expect(overview.getByRole('listitem').filter({ hasText: 'So far' }).first()).toBeVisible()
  await overview.getByRole('link', { name: 'See insights' }).click()
  await expect(page).toHaveURL(/\/app\/insights$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Insights' })).toBeVisible()

  // This month, as of today.
  await expect(page.getByTestId('month-so-far')).toHaveText(formatPaise(thisMonth))
  await expect(page.getByRole('region', { name: 'Budgets', exact: true }).getByRole('listitem').first()).toContainText(`${formatPaise(spentBetween(daysAgoOf(month.from), 0, (s) => s.category === 'food'))} of ₹4,000`)
  await expect(page.getByTestId('savings-now')).toHaveText('₹2,000')

  // The last 30 days (daily, the default): ₹4,800 of her own and ₹4,500 in the group.
  const report = page.getByRole('region', { name: 'Spending', exact: true })
  await expect(page.getByRole('button', { name: 'Daily', pressed: true })).toBeVisible()
  await expect(page.getByTestId('report-total')).toHaveText('₹9,300')
  await expect(page.getByTestId('report-own')).toHaveText('₹4,800')
  await expect(page.getByTestId('report-group')).toHaveText('₹4,500')
  await expect(page.getByTestId('report-average')).toHaveText('₹310')
  // The 30 days before: ₹1,600 + ₹2,400.
  await expect(page.getByTestId('report-change')).toContainText('₹5,300 more than the period before')
  await expect(page.getByTestId('report-change')).toContainText('+133%')
  await expect(page.getByTestId('top-category')).toHaveText('Most went on 🛺 Travel: ₹3,450, 37% of ₹9,300.')
  const categories = page.getByRole('list', { name: 'Spending by category' })
  await expect(categories.getByRole('listitem')).toHaveCount(4)
  await expect(categories.getByRole('listitem').nth(1)).toContainText('Food')
  await expect(categories.getByRole('listitem').nth(1)).toContainText('₹3,350')
  // The café's two spellings are one merchant, shown as she last wrote it.
  const merchants = page.getByRole('list', { name: 'Spending by merchant' })
  await expect(merchants.getByRole('listitem').first()).toContainText("Nature's Basket")
  await expect(merchants.getByRole('listitem').filter({ hasText: 'Third Wave Coffee' })).toContainText('₹600')
  await expect(merchants.getByRole('listitem').filter({ hasText: 'Third Wave Coffee' })).toContainText('2 expenses')
  await expect(page.getByRole('region', { name: 'Where you spend most' })).toContainText('₹6,300 was spent without a merchant.')
  // The group: ₹9,000 spent, half hers, and she paid ₹3,000.
  await expect(page.getByTestId('groups-total')).toHaveText('₹9,000')
  await expect(page.getByTestId('groups-share')).toHaveText('₹4,500')
  await expect(page.getByTestId('groups-paid')).toHaveText('₹3,000')
  // Her balance: ₹40,000 less what she paid since (₹6,400 of her own, ₹3,000 for dinner); ₹2,000 of it set aside.
  await expect(page.getByTestId('balance-latest')).toHaveText('₹30,600')
  await expect(page.getByTestId('balance-free')).toHaveText('₹28,600')

  // A day's bar, read by hovering: today's spending.
  await report.getByTestId('chart-hit').last().hover()
  await expect(report.getByTestId('chart-tooltip')).toBeVisible()
  // And every number is in the table too.
  await report.getByText('Show the numbers').click()
  await expect(report.getByRole('table')).toBeVisible()
  await shot(page, '1-insights-daily')

  // The 30 days before.
  await page.getByRole('button', { name: '← Earlier' }).click()
  await expect(page).toHaveURL(new RegExp(`end=${ago(30)}$`))
  await expect(page.getByTestId('report-total')).toHaveText('₹4,000')
  await expect(page.getByRole('button', { name: 'Later →' })).toBeEnabled()
  await page.getByRole('button', { name: 'Later →' }).click()
  await expect(page.getByTestId('report-total')).toHaveText('₹9,300')
  await expect(page.getByRole('button', { name: 'Later →' })).toBeDisabled()

  // Weekly and monthly: everything recorded is in the last 12 weeks and months.
  await page.getByRole('button', { name: 'Weekly' }).click()
  await expect(page).toHaveURL(/view=weekly/)
  await expect(report).toContainText('By week')
  await expect(page.getByTestId('report-total')).toHaveText('₹13,800')
  await page.getByRole('button', { name: 'Monthly' }).click()
  await expect(page).toHaveURL(/view=monthly/)
  await expect(page.getByTestId('report-total')).toHaveText('₹13,800')
  await shot(page, '2-insights-monthly')

  // Dates of her own: the last ten days but today.
  await page.getByRole('button', { name: 'Custom' }).click()
  await page.getByLabel('From', { exact: true }).fill(ago(10))
  await page.getByLabel('To', { exact: true }).fill(ago(1))
  await page.getByRole('button', { name: 'Show' }).click()
  await expect(page).toHaveURL(new RegExp(`from=${ago(10)}&to=${ago(1)}`))
  await expect(page.getByTestId('report-total')).toHaveText(formatPaise(spentBetween(10, 1)))
  // A last day before the first is refused, and the report stays.
  await page.getByLabel('From', { exact: true }).fill(ago(1))
  await page.getByLabel('To', { exact: true }).fill(ago(3))
  await page.getByRole('button', { name: 'Show' }).click()
  await expect(page.getByText('Pick a last day on or after the first.')).toBeVisible()
  await expect(page.getByTestId('report-total')).toHaveText(formatPaise(spentBetween(10, 1)))
  await shot(page, '3-insights-custom')

  // The address keeps the period: a reload shows the same report.
  await page.reload()
  await expect(page.getByTestId('report-total')).toHaveText(formatPaise(spentBetween(10, 1)))
})
