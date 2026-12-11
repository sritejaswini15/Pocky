import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { EXPENSE_MAX_PAISE } from './expenses'
import {
  budgetPeriodLabel,
  budgetTitle,
  formatDay,
  formatRange,
  moneyAlerts,
  overallMonthlyBudget,
  parseMoneyOverview,
  percentOf,
  readMoney,
  reserveSummary,
  rupeesText,
  settingsDraft,
  shareOf,
  stillToSetAside,
  validateBill,
  validateBudget,
  validatePayBill,
  validateSavingsMove,
  validateSettings,
  type MoneyOverview,
} from './moneyPlan'

const CATEGORIES = [
  { id: 'food', name: 'Food', emoji: '🍜', built_in: true, archived: false },
  { id: 'travel', name: 'Travel', emoji: '🛺', built_in: true, archived: false },
]

/** get_money_overview's answer, as the database gives it. */
function raw(patch: Record<string, unknown> = {}) {
  return {
    today: '2026-12-11',
    month: { starts_on: '2026-12-01', ends_on: '2026-12-31', spent_paise: 450_000, personal_paise: 400_000, group_paise: 50_000 },
    week: { starts_on: '2026-12-07', ends_on: '2026-12-13' },
    settings: {
      version: 2,
      monthly_income_paise: 5_000_000,
      savings_target_paise: 1_000_000,
      reserve_kind: 'percent',
      reserve_amount_paise: null,
      reserve_percent: 20,
      alert_below_paise: 500_000,
      month_start_day: 1,
    },
    balance: {
      checkin: { id: 'c1', balance_paise: 3_000_000, as_of: '2026-12-01', created_at: '2026-12-01T10:00:00Z' },
      since: {
        personal_paise: -400_000,
        group_paid_paise: -90_000,
        payments_sent_paise: 0,
        payments_received_paise: 30_000,
        refunds_received_paise: 0,
        savings_moved_out_paise: 0,
      },
      available_paise: 2_540_000,
    },
    checkins: [{ id: 'c1', balance_paise: 3_000_000, as_of: '2026-12-01', created_at: '2026-12-01T10:00:00Z' }],
    savings: {
      reserved_paise: 600_000,
      this_month_paise: 600_000,
      planned_paise: 1_000_000,
      target_paise: 1_000_000,
      moves: [{ id: 'm1', kind: 'reserve', amount_paise: 600_000, moved_on: '2026-12-02', note: null, created_at: '2026-12-02T10:00:00Z' }],
    },
    groups: { owe_paise: 25_000, owed_paise: 60_000 },
    bills: [{ id: 'b1', name: 'Rent', amount_paise: 1_500_000, category: 'bills', frequency: 'monthly', next_due: '2026-12-15', paid_through: null }],
    bills_due: { total_paise: 1_500_000, items: [{ bill_id: 'b1', name: 'Rent', category: 'bills', amount_paise: 1_500_000, due_on: '2026-12-15', overdue: false }] },
    safe_to_spend: { amount_paise: 415_000, alert_below_paise: 500_000, below_alert: true },
    budgets: [
      { id: 'all', category: null, period: 'month', amount_paise: 2_000_000, name: null, starts_on: '2026-12-01', ends_on: '2026-12-31', state: 'current', spent_paise: 450_000, level: 'ok' },
      { id: 'food', category: 'food', period: 'month', amount_paise: 400_000, name: null, starts_on: '2026-12-01', ends_on: '2026-12-31', state: 'current', spent_paise: 350_000, level: 'warning' },
      { id: 'week', category: 'travel', period: 'week', amount_paise: 50_000, name: null, starts_on: '2026-12-07', ends_on: '2026-12-13', state: 'current', spent_paise: 60_000, level: 'reached' },
      { id: 'goa', category: 'travel', period: 'custom', amount_paise: 500_000, name: 'Goa trip', starts_on: '2026-12-20', ends_on: '2026-12-27', state: 'upcoming', spent_paise: 600_000, level: 'reached' },
    ],
    categories: CATEGORIES,
    ...patch,
  }
}

describe('parseMoneyOverview', () => {
  it('reads every figure the database works out', () => {
    const o = parseMoneyOverview(raw())
    expect(o.balance).toEqual({
      checkin: { id: 'c1', balancePaise: 3_000_000, asOf: '2026-12-01', createdAt: '2026-12-01T10:00:00Z' },
      since: { personalPaise: -400_000, groupPaidPaise: -90_000, paymentsSentPaise: 0, paymentsReceivedPaise: 30_000, refundsReceivedPaise: 0, savingsMovedOutPaise: 0 },
      availablePaise: 2_540_000,
    })
    expect(o.settings).toMatchObject({ version: 2, reserveKind: 'percent', reservePercent: 20, monthStartDay: 1 })
    expect(o.safeToSpend).toEqual({ amountPaise: 415_000, alertBelowPaise: 500_000, belowAlert: true })
    expect(o.billsDue.items[0]).toEqual({ billId: 'b1', name: 'Rent', category: 'bills', amountPaise: 1_500_000, dueOn: '2026-12-15', overdue: false })
    expect(o.budgets.map((b) => b.id)).toEqual(['all', 'food', 'week', 'goa'])
    expect(o.categories[0]).toEqual({ id: 'food', name: 'Food', emoji: '🍜', builtIn: true, archived: false })
  })

  it('reads a newcomer (nothing set up), and refuses an answer it doesn’t know', () => {
    const o = parseMoneyOverview(raw({ settings: null, balance: null, safe_to_spend: null, checkins: [], budgets: [] }))
    expect(o.settings).toBeNull()
    expect(o.balance).toBeNull()
    expect(o.safeToSpend).toBeNull()
    expect(() => parseMoneyOverview(raw({ safe_to_spend: { amount_paise: 1.5, alert_below_paise: null, below_alert: false } }))).toThrow()
    expect(() => parseMoneyOverview(raw({ budgets: [{ ...raw().budgets[0], level: 'fine' }] }))).toThrow()
  })
})

describe('Alerts', () => {
  it('puts a low safe to spend first, then used-up budgets, then those at 80%; only budgets counting now', () => {
    const alerts = moneyAlerts(parseMoneyOverview(raw()))
    expect(alerts.map((a) => [a.key, a.tone])).toEqual([
      ['safe-to-spend', 'danger'],
      ['budget-week', 'danger'],
      ['budget-food', 'warning'],
    ])
    expect(alerts[0]).toMatchObject({ title: 'Safe to spend is below ₹5,000', detail: '₹4,150 left after savings, dues and bills.' })
    expect(alerts[1]).toMatchObject({ title: '🛺 Travel: budget used up', detail: '₹600 of ₹500 this week (₹100 over).' })
    expect(alerts[2]).toMatchObject({ title: '🍜 Food: 87% of the budget used', detail: '₹500 left of ₹4,000 this month.' })
  })

  it('says nothing when all is well', () => {
    const o = parseMoneyOverview(raw({ safe_to_spend: { amount_paise: 900_000, alert_below_paise: 500_000, below_alert: false }, budgets: [raw().budgets[0]] }))
    expect(moneyAlerts(o)).toEqual([])
  })

  it('names a custom budget by its name and dates', () => {
    const goa = { ...raw().budgets[3], state: 'current' }
    const [alert] = moneyAlerts(parseMoneyOverview(raw({ safe_to_spend: null, budgets: [goa] })))
    expect(alert).toMatchObject({ title: 'Goa trip: budget used up', detail: '₹6,000 of ₹5,000 for 20 Dec – 27 Dec (₹1,000 over).' })
  })
})

describe('Reading the figures', () => {
  const o = parseMoneyOverview(raw())

  it('what’s still to set aside this month, by your monthly amount', () => {
    expect(stillToSetAside(o)).toBe(400_000)
    expect(stillToSetAside({ savings: { ...o.savings, thisMonthPaise: 1_200_000 } })).toBe(0)
    expect(stillToSetAside({ savings: { ...o.savings, plannedPaise: null } })).toBeNull()
  })

  it('titles and periods for budgets', () => {
    const [all, food, week, goa] = o.budgets as [MoneyOverview['budgets'][number], MoneyOverview['budgets'][number], MoneyOverview['budgets'][number], MoneyOverview['budgets'][number]]
    expect(budgetTitle(all, o.categories)).toBe('Everything')
    expect(budgetTitle(food, o.categories)).toBe('🍜 Food')
    expect(budgetTitle(goa, o.categories)).toBe('Goa trip')
    expect(budgetPeriodLabel(all, o.today)).toBe('This month')
    expect(budgetPeriodLabel(week, o.today)).toBe('This week')
    expect(budgetPeriodLabel(goa, o.today)).toBe('20 Dec – 27 Dec')
    expect(overallMonthlyBudget(o)?.id).toBe('all')
    expect(overallMonthlyBudget({ budgets: [food, goa] })).toBeNull()
  })

  it('dates: the year only when it isn’t this one', () => {
    expect(formatDay('2026-12-15', '2026-12-11')).toBe('15 Dec')
    expect(formatDay('2027-01-02', '2026-12-11')).toBe('2 Jan 2027')
    expect(formatRange('2026-11-25', '2026-12-24', '2026-12-11')).toBe('25 Nov – 24 Dec')
  })

  it('your monthly amount, in words', () => {
    expect(reserveSummary(o.settings!)).toBe('20% of your income (₹10,000 a month)')
    expect(reserveSummary({ reserveKind: 'amount', reserveAmountPaise: 800_000, reservePercent: null, monthlyIncomePaise: null })).toBe('₹8,000 a month')
    expect(reserveSummary({ reserveKind: 'none', reserveAmountPaise: null, reservePercent: null, monthlyIncomePaise: null })).toBeNull()
  })

  it('percentages in whole numbers, rounded down', () => {
    expect(percentOf(350_000, 400_000)).toBe(87)
    expect(percentOf(1, 3)).toBe(33)
    expect(percentOf(5, 0)).toBe(0)
    expect(percentOf(-5, 100)).toBe(0)
    expect(shareOf(5_000_000, 20)).toBe(1_000_000)
    expect(shareOf(333, 10)).toBe(33)
  })

  it('a share of an amount is whole paise, never more than the amount, and adds up to it at 100%', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: EXPENSE_MAX_PAISE }), fc.integer({ min: 1, max: 100 }), (amount, pct) => {
        const share = shareOf(amount, pct)
        expect(Number.isSafeInteger(share)).toBe(true)
        expect(share).toBeLessThanOrEqual(amount)
        expect(share).toBeGreaterThanOrEqual(0)
        if (pct === 100) expect(share).toBe(amount)
        // Rounded down: within a paisa of the exact share.
        expect(amount * pct - share * 100).toBeLessThan(100)
      }),
    )
  })

  it('an amount shown in a form reads back as the same paise', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: EXPENSE_MAX_PAISE }), (paise) => {
        expect(readMoney(rupeesText(paise), 'it', { allowZero: true })).toEqual({ ok: true, paise })
      }),
    )
  })
})

describe('Your starting point', () => {
  const draft = { ...settingsDraft(null, '2026-12-11'), balance: '30,000', target: '10000', reserveAmount: '8000' }

  it('the first time, needs your balance and the day of it', () => {
    expect(validateSettings({ ...draft, balance: '' }, { needsBalance: true, today: '2026-12-11' })).toEqual({ ok: false, errors: { balance: 'Enter your balance.' } })
    expect(validateSettings({ ...draft, asOf: '2026-12-12' }, { needsBalance: true, today: '2026-12-11' })).toEqual({
      ok: false,
      errors: { asOf: "Pick a date that isn't in the future." },
    })
    const ok = validateSettings(draft, { needsBalance: true, today: '2026-12-11' })
    expect(ok).toEqual({
      ok: true,
      values: {
        balance: { paise: 3_000_000, asOf: '2026-12-11' },
        monthlyIncomePaise: null,
        savingsTargetPaise: 1_000_000,
        reserveKind: 'amount',
        reserveAmountPaise: 800_000,
        reservePercent: null,
        alertBelowPaise: null,
        monthStartDay: 1,
      },
    })
    // Afterwards the balance isn't asked for (it's updated on its own).
    expect(validateSettings({ ...draft, balance: '' }, { needsBalance: false })).toMatchObject({ ok: true, values: { balance: null } })
  })

  it('a ₹0 target is fine; a percentage needs an income and a whole number from 1 to 100', () => {
    expect(validateSettings({ ...draft, target: '0', reserveKind: 'none' }, { needsBalance: false })).toMatchObject({ ok: true, values: { savingsTargetPaise: 0, reserveKind: 'none', reserveAmountPaise: null } })
    expect(validateSettings({ ...draft, reserveKind: 'percent', reservePercent: '20' }, { needsBalance: false })).toEqual({
      ok: false,
      errors: { income: 'Add your monthly income to set aside a percentage of it.' },
    })
    for (const bad of ['0', '101', '12.5', 'ten']) {
      expect(validateSettings({ ...draft, income: '50000', reserveKind: 'percent', reservePercent: bad }, { needsBalance: false })).toEqual({
        ok: false,
        errors: { reservePercent: 'Enter a whole percentage from 1 to 100.' },
      })
    }
    expect(validateSettings({ ...draft, income: '50000', reserveKind: 'percent', reservePercent: '20 %' }, { needsBalance: false })).toMatchObject({
      ok: true,
      values: { monthlyIncomePaise: 5_000_000, reservePercent: 20, reserveAmountPaise: null },
    })
  })

  it('checks the month’s first day and the alert', () => {
    expect(validateSettings({ ...draft, monthStartDay: '29' }, { needsBalance: false })).toEqual({ ok: false, errors: { monthStartDay: 'Pick a day from 1 to 28.' } })
    expect(validateSettings({ ...draft, alertBelow: '0' }, { needsBalance: false })).toEqual({ ok: false, errors: { alertBelow: 'Enter the amount to warn you at: more than ₹0.' } })
    expect(validateSettings({ ...draft, alertBelow: '2,000' }, { needsBalance: false })).toMatchObject({ ok: true, values: { alertBelowPaise: 200_000 } })
  })

  it('starts from the settings you have', () => {
    expect(settingsDraft(parseMoneyOverview(raw()).settings, '2026-12-11')).toEqual({
      balance: '',
      asOf: '2026-12-11',
      income: '50000',
      target: '10000',
      reserveKind: 'percent',
      reserveAmount: '',
      reservePercent: '20',
      alertBelow: '5000',
      monthStartDay: '1',
    })
  })
})

describe('Budgets, bills and savings forms', () => {
  it('a budget: everything or a category; dates of your own up to a year', () => {
    expect(validateBudget({ category: '', period: 'month', amount: '20000', startsOn: '', endsOn: '', name: 'ignored' })).toEqual({
      ok: true,
      values: { category: null, period: 'month', amountPaise: 2_000_000, startsOn: null, endsOn: null, name: null },
    })
    expect(validateBudget({ category: 'travel', period: 'custom', amount: '5000', startsOn: '2026-12-20', endsOn: '2026-12-27', name: '  Goa   trip ' })).toEqual({
      ok: true,
      values: { category: 'travel', period: 'custom', amountPaise: 500_000, startsOn: '2026-12-20', endsOn: '2026-12-27', name: 'Goa trip' },
    })
    expect(validateBudget({ category: '', period: 'custom', amount: '5000', startsOn: '2026-12-20', endsOn: '2026-12-19', name: '' })).toEqual({
      ok: false,
      errors: { endsOn: 'Pick a last day on or after the first.' },
    })
    expect(validateBudget({ category: '', period: 'custom', amount: '5000', startsOn: '2026-01-01', endsOn: '2027-01-02', name: '' })).toEqual({
      ok: false,
      errors: { endsOn: 'A budget can cover up to a year.' },
    })
    expect(validateBudget({ category: '', period: 'week', amount: '0', startsOn: '', endsOn: '', name: '' })).toEqual({ ok: false, errors: { amount: 'Enter the budget: more than ₹0.' } })
  })

  it('a bill: a name, an amount, a category and when it’s next due', () => {
    expect(validateBill({ name: ' Rent ', amount: '15000', category: 'rent', frequency: 'monthly', nextDue: '2026-12-15' })).toEqual({
      ok: true,
      values: { name: 'Rent', amountPaise: 1_500_000, category: 'rent', frequency: 'monthly', nextDue: '2026-12-15' },
    })
    expect(validateBill({ name: '', amount: '', category: '', frequency: 'once', nextDue: '' })).toEqual({
      ok: false,
      errors: { name: 'Name the bill (Rent, Phone, Netflix).', amount: "Enter the bill's amount.", category: 'Pick a category.', nextDue: 'Pick the day it’s next due.' },
    })
  })

  it('paying a bill: how you paid only when it’s recorded as an expense', () => {
    expect(validatePayBill({ amount: '15000', paidOn: '2026-12-11', record: true, paymentMethod: '' }, '2026-12-11')).toEqual({ ok: false, errors: { paymentMethod: 'Pick how you paid.' } })
    expect(validatePayBill({ amount: '15000', paidOn: '2026-12-11', record: false, paymentMethod: '' }, '2026-12-11')).toEqual({
      ok: true,
      values: { amountPaise: 1_500_000, paidOn: '2026-12-11', record: false, paymentMethod: null },
    })
    expect(validatePayBill({ amount: '15000', paidOn: '2026-12-12', record: true, paymentMethod: 'upi' }, '2026-12-11')).toEqual({
      ok: false,
      errors: { paidOn: "Pick a date that isn't in the future." },
    })
  })

  it('savings: a percentage of income becomes paise; you can’t use or move out more than is set aside', () => {
    const base = { kind: 'reserve' as const, mode: 'percent' as const, amount: '', percent: '15', movedOn: '2026-12-11', note: ' Rainy day ' }
    expect(validateSavingsMove(base, { incomePaise: 5_000_000, reservedPaise: 0, today: '2026-12-11' })).toEqual({
      ok: true,
      values: { kind: 'reserve', amountPaise: 750_000, movedOn: '2026-12-11', note: 'Rainy day' },
    })
    expect(validateSavingsMove(base, { incomePaise: null, reservedPaise: 0, today: '2026-12-11' })).toEqual({
      ok: false,
      errors: { percent: 'Add your monthly income in your settings to set aside a percentage of it.' },
    })
    const use = { ...base, kind: 'release' as const, mode: 'amount' as const, amount: '6000' }
    expect(validateSavingsMove(use, { incomePaise: null, reservedPaise: 500_000, today: '2026-12-11' })).toEqual({ ok: false, errors: { amount: 'You have ₹5,000 set aside.' } })
    expect(validateSavingsMove({ ...use, amount: '5000' }, { incomePaise: null, reservedPaise: 500_000, today: '2026-12-11' })).toMatchObject({ ok: true, values: { amountPaise: 500_000 } })
  })
})
