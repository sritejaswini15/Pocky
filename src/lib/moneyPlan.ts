import { z } from 'zod'
import { EARLIEST_EXPENSE_DATE, EXPENSE_MAX_PAISE, localDateInput, normalizeLine } from './expenses'
import { describeGroupError, GroupActionError } from './groups'
import { formatPaise, parseRupees } from './money'
import { isPaymentMethod, type PaymentMethod } from './personalExpenses'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Budgets, savings and safe to spend (Phase 9B). The database works out every figure
 * (get_money_overview); this module reads them, checks the forms and saves.
 *
 *   Available balance = the balance you last told Pocky + money in − money out recorded after it
 *   Safe to spend     = Available balance − Savings reserved − Dues you owe − Upcoming bills
 *   Expected in       = what others owe you in your groups: shown, never counted until it's paid
 *
 * Budgets count what you spent: your personal expenses and your share of group expenses (what you
 * paid for others is expected back, and settling up isn't spending), so no group expense counts
 * twice.
 * ---------------------------------------------------------------------------------------------- */

export type ReserveKind = 'none' | 'amount' | 'percent'
export type BudgetPeriod = 'month' | 'week' | 'custom'
export type BudgetLevel = 'ok' | 'warning' | 'reached'
export type BillFrequency = 'once' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'
export type SavingsMoveKind = 'reserve' | 'release' | 'moved_out'

export const BUDGET_PERIODS: Record<BudgetPeriod, { label: string; every: string }> = {
  month: { label: 'Every month', every: 'this month' },
  week: { label: 'Every week', every: 'this week' },
  custom: { label: 'Dates I choose', every: '' },
}

export const BILL_FREQUENCIES: Record<BillFrequency, string> = {
  monthly: 'Every month',
  weekly: 'Every week',
  quarterly: 'Every three months',
  yearly: 'Every year',
  once: 'Just once',
}
export const BILL_FREQUENCY_KEYS = Object.keys(BILL_FREQUENCIES) as BillFrequency[]

export const SAVINGS_MOVES: Record<SavingsMoveKind, { label: string; emoji: string; verb: string }> = {
  reserve: { label: 'Set aside', emoji: '🐷', verb: 'Set aside' },
  release: { label: 'Used for spending', emoji: '💸', verb: 'Use' },
  moved_out: { label: 'Moved to savings account', emoji: '🏦', verb: 'Move out' },
}

/** The most budgets, and the most bills, each person can have. */
export const BUDGETS_MAX = 50
export const BILLS_MAX = 50
export const BUDGET_NAME_MAX = 40
export const BILL_NAME_MAX = 60
export const SAVINGS_NOTE_MAX = 100
/** A budget's warning level: this share of it used. */
export const WARNING_PERCENT = 80

/* ---------- The overview ---------- */

const paise = z.number().int()
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const overviewSchema = z.object({
  today: ymd,
  month: z.object({ starts_on: ymd, ends_on: ymd, spent_paise: paise, personal_paise: paise, group_paise: paise }),
  week: z.object({ starts_on: ymd, ends_on: ymd }),
  settings: z
    .object({
      version: z.number().int(),
      monthly_income_paise: paise.nullable(),
      savings_target_paise: paise,
      reserve_kind: z.enum(['none', 'amount', 'percent']),
      reserve_amount_paise: paise.nullable(),
      reserve_percent: z.number().int().nullable(),
      alert_below_paise: paise.nullable(),
      month_start_day: z.number().int(),
    })
    .nullable(),
  balance: z
    .object({
      checkin: z.object({ id: z.string(), balance_paise: paise, as_of: ymd, created_at: z.string() }),
      since: z.object({
        personal_paise: paise,
        group_paid_paise: paise,
        payments_sent_paise: paise,
        payments_received_paise: paise,
        refunds_received_paise: paise,
        savings_moved_out_paise: paise,
      }),
      available_paise: paise,
    })
    .nullable(),
  checkins: z.array(z.object({ id: z.string(), balance_paise: paise, as_of: ymd, created_at: z.string() })),
  savings: z.object({
    reserved_paise: paise,
    this_month_paise: paise,
    planned_paise: paise.nullable(),
    target_paise: paise,
    moves: z.array(
      z.object({
        id: z.string(),
        kind: z.enum(['reserve', 'release', 'moved_out']),
        amount_paise: paise,
        moved_on: ymd,
        note: z.string().nullable(),
        created_at: z.string(),
      }),
    ),
  }),
  groups: z.object({ owe_paise: paise, owed_paise: paise }),
  bills: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      amount_paise: paise,
      category: z.string(),
      frequency: z.enum(['once', 'weekly', 'monthly', 'quarterly', 'yearly']),
      next_due: ymd.nullable(),
      paid_through: ymd.nullable(),
    }),
  ),
  bills_due: z.object({
    total_paise: paise,
    items: z.array(z.object({ bill_id: z.string(), name: z.string(), category: z.string(), amount_paise: paise, due_on: ymd, overdue: z.boolean() })),
  }),
  safe_to_spend: z.object({ amount_paise: paise, alert_below_paise: paise.nullable(), below_alert: z.boolean() }).nullable(),
  budgets: z.array(
    z.object({
      id: z.string(),
      category: z.string().nullable(),
      period: z.enum(['month', 'week', 'custom']),
      amount_paise: paise,
      name: z.string().nullable(),
      starts_on: ymd,
      ends_on: ymd,
      state: z.enum(['current', 'upcoming', 'ended']),
      spent_paise: paise,
      level: z.enum(['ok', 'warning', 'reached']),
    }),
  ),
  categories: z.array(z.object({ id: z.string(), name: z.string(), emoji: z.string(), built_in: z.boolean(), archived: z.boolean() })),
})

export type MoneySettings = {
  version: number
  monthlyIncomePaise: number | null
  savingsTargetPaise: number
  reserveKind: ReserveKind
  reserveAmountPaise: number | null
  reservePercent: number | null
  alertBelowPaise: number | null
  monthStartDay: number
}
export type BalanceCheckin = { id: string; balancePaise: number; asOf: string; createdAt: string }
/** Money in (+) and out (−) recorded after your balance, by where it came from. */
export type BalanceSince = {
  personalPaise: number
  groupPaidPaise: number
  paymentsSentPaise: number
  paymentsReceivedPaise: number
  refundsReceivedPaise: number
  savingsMovedOutPaise: number
}
export type SavingsMove = { id: string; kind: SavingsMoveKind; amountPaise: number; movedOn: string; note: string | null; createdAt: string }
export type BudgetStatus = {
  id: string
  /** A personal category's id, or null: everything you spend. */
  category: string | null
  period: BudgetPeriod
  amountPaise: number
  name: string | null
  /** The period it's counting now (a custom budget: its own dates). */
  startsOn: string
  endsOn: string
  state: 'current' | 'upcoming' | 'ended'
  spentPaise: number
  level: BudgetLevel
}
export type Bill = { id: string; name: string; amountPaise: number; category: string; frequency: BillFrequency; nextDue: string | null; paidThrough: string | null }
export type BillDue = { billId: string; name: string; category: string; amountPaise: number; dueOn: string; overdue: boolean }
export type MoneyCategory = { id: string; name: string; emoji: string; builtIn: boolean; archived: boolean }

export type MoneyOverview = {
  today: string
  month: { startsOn: string; endsOn: string; spentPaise: number; personalPaise: number; groupPaise: number }
  week: { startsOn: string; endsOn: string }
  settings: MoneySettings | null
  balance: { checkin: BalanceCheckin; since: BalanceSince; availablePaise: number } | null
  checkins: BalanceCheckin[]
  savings: { reservedPaise: number; thisMonthPaise: number; plannedPaise: number | null; targetPaise: number; moves: SavingsMove[] }
  groups: { owePaise: number; owedPaise: number }
  bills: Bill[]
  billsDue: { totalPaise: number; items: BillDue[] }
  safeToSpend: { amountPaise: number; alertBelowPaise: number | null; belowAlert: boolean } | null
  budgets: BudgetStatus[]
  categories: MoneyCategory[]
}

const checkinOf = (c: { id: string; balance_paise: number; as_of: string; created_at: string }): BalanceCheckin => ({
  id: c.id,
  balancePaise: c.balance_paise,
  asOf: c.as_of,
  createdAt: c.created_at,
})

/** Reads get_money_overview's answer (throws if it isn't the shape the app knows). */
export function parseMoneyOverview(raw: unknown): MoneyOverview {
  const o = overviewSchema.parse(raw)
  const s = o.settings
  return {
    today: o.today,
    month: { startsOn: o.month.starts_on, endsOn: o.month.ends_on, spentPaise: o.month.spent_paise, personalPaise: o.month.personal_paise, groupPaise: o.month.group_paise },
    week: { startsOn: o.week.starts_on, endsOn: o.week.ends_on },
    settings: s && {
      version: s.version,
      monthlyIncomePaise: s.monthly_income_paise,
      savingsTargetPaise: s.savings_target_paise,
      reserveKind: s.reserve_kind,
      reserveAmountPaise: s.reserve_amount_paise,
      reservePercent: s.reserve_percent,
      alertBelowPaise: s.alert_below_paise,
      monthStartDay: s.month_start_day,
    },
    balance: o.balance && {
      checkin: checkinOf(o.balance.checkin),
      since: {
        personalPaise: o.balance.since.personal_paise,
        groupPaidPaise: o.balance.since.group_paid_paise,
        paymentsSentPaise: o.balance.since.payments_sent_paise,
        paymentsReceivedPaise: o.balance.since.payments_received_paise,
        refundsReceivedPaise: o.balance.since.refunds_received_paise,
        savingsMovedOutPaise: o.balance.since.savings_moved_out_paise,
      },
      availablePaise: o.balance.available_paise,
    },
    checkins: o.checkins.map(checkinOf),
    savings: {
      reservedPaise: o.savings.reserved_paise,
      thisMonthPaise: o.savings.this_month_paise,
      plannedPaise: o.savings.planned_paise,
      targetPaise: o.savings.target_paise,
      moves: o.savings.moves.map((m) => ({ id: m.id, kind: m.kind, amountPaise: m.amount_paise, movedOn: m.moved_on, note: m.note, createdAt: m.created_at })),
    },
    groups: { owePaise: o.groups.owe_paise, owedPaise: o.groups.owed_paise },
    bills: o.bills.map((b) => ({ id: b.id, name: b.name, amountPaise: b.amount_paise, category: b.category, frequency: b.frequency, nextDue: b.next_due, paidThrough: b.paid_through })),
    billsDue: {
      totalPaise: o.bills_due.total_paise,
      items: o.bills_due.items.map((d) => ({ billId: d.bill_id, name: d.name, category: d.category, amountPaise: d.amount_paise, dueOn: d.due_on, overdue: d.overdue })),
    },
    safeToSpend: o.safe_to_spend && { amountPaise: o.safe_to_spend.amount_paise, alertBelowPaise: o.safe_to_spend.alert_below_paise, belowAlert: o.safe_to_spend.below_alert },
    budgets: o.budgets.map((b) => ({
      id: b.id,
      category: b.category,
      period: b.period,
      amountPaise: b.amount_paise,
      name: b.name,
      startsOn: b.starts_on,
      endsOn: b.ends_on,
      state: b.state,
      spentPaise: b.spent_paise,
      level: b.level,
    })),
    categories: o.categories.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji, builtIn: c.built_in, archived: c.archived })),
  }
}

export async function fetchMoneyOverview(client: PockyClient, today: string = localDateInput(), signal?: AbortSignal): Promise<MoneyOverview> {
  let request = client.rpc('get_money_overview', { p_today: today })
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describeGroupError(error, 'load')
  try {
    return parseMoneyOverview(data)
  } catch {
    throw new GroupActionError("We couldn't read your budgets. Please try again.")
  }
}

/* ---------- Reading the figures ---------- */

/** Whether you've told Pocky enough to work out safe to spend. */
export const isSetUp = (o: Pick<MoneyOverview, 'settings' | 'balance'>) => o.settings !== null && o.balance !== null

/** What's still to set aside this month (by your monthly amount), or null with none planned. */
export function stillToSetAside(o: Pick<MoneyOverview, 'savings'>): number | null {
  const planned = o.savings.plannedPaise
  return planned === null ? null : Math.max(0, planned - o.savings.thisMonthPaise)
}

/** A whole percentage of `part` in `whole` (rounded down; 0 for nothing to measure against). */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0
  return Math.floor((Math.max(0, part) * 100) / whole)
}

/** `pct` percent of `amount`, in whole paise (rounded down). */
export function shareOf(amount: number, pct: number): number {
  return Math.floor((amount * pct) / 100)
}

/** "11 Dec" (or "11 Dec 2027" in another year than `today`'s), for a YYYY-MM-DD date. */
export function formatDay(ymdDate: string, today = localDateInput()): string {
  const date = new Date(`${ymdDate}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return ymdDate
  const sameYear = ymdDate.slice(0, 4) === today.slice(0, 4)
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }), timeZone: 'UTC' })
}

/** "25 Nov – 24 Dec" */
export function formatRange(from: string, to: string, today = localDateInput()): string {
  return `${formatDay(from, today)} – ${formatDay(to, today)}`
}

export function categoryById(categories: readonly MoneyCategory[], id: string | null): MoneyCategory | null {
  if (!id) return null
  return categories.find((c) => c.id === id) ?? { id, name: 'Other', emoji: '🪙', builtIn: true, archived: false }
}

/** "🍜 Food", "Everything", or a custom budget's own name. */
export function budgetTitle(b: Pick<BudgetStatus, 'category' | 'name'>, categories: readonly MoneyCategory[]): string {
  if (b.name) return b.name
  const c = categoryById(categories, b.category)
  return c ? `${c.emoji} ${c.name}` : 'Everything'
}

/** "This month", "This week", or the budget's dates. */
export function budgetPeriodLabel(b: Pick<BudgetStatus, 'period' | 'startsOn' | 'endsOn'>, today = localDateInput()): string {
  if (b.period === 'month') return 'This month'
  if (b.period === 'week') return 'This week'
  return formatRange(b.startsOn, b.endsOn, today)
}

/** What a custom budget covers, when it has a name and a category ("Goa trip · 🛺 Travel"). */
export function budgetSubject(b: Pick<BudgetStatus, 'category' | 'name'>, categories: readonly MoneyCategory[]): string | null {
  if (!b.name) return null
  const c = categoryById(categories, b.category)
  return c ? `${c.emoji} ${c.name}` : 'Everything'
}

export type MoneyAlert = { key: string; tone: 'warning' | 'danger'; title: string; detail: string }

/**
 * What needs your attention: safe to spend below the amount you chose; budgets that are used up
 * (100%), then those at 80% or more. Only budgets counting now.
 */
export function moneyAlerts(o: MoneyOverview, today = o.today): MoneyAlert[] {
  const alerts: MoneyAlert[] = []
  const safe = o.safeToSpend
  if (safe?.belowAlert && safe.alertBelowPaise !== null) {
    alerts.push({
      key: 'safe-to-spend',
      tone: 'danger',
      title: `Safe to spend is below ${formatPaise(safe.alertBelowPaise)}`,
      detail: `${formatPaise(safe.amountPaise)} left after savings, dues and bills.`,
    })
  }
  const current = o.budgets.filter((b) => b.state === 'current')
  for (const level of ['reached', 'warning'] as const) {
    for (const b of current.filter((x) => x.level === level)) {
      const title = budgetTitle(b, o.categories)
      // "this month", "this week", or "for 20 Dec – 27 Dec".
      const period = b.period === 'custom' ? `for ${budgetPeriodLabel(b, today)}` : budgetPeriodLabel(b, today).toLowerCase()
      const left = b.amountPaise - b.spentPaise
      alerts.push(
        level === 'reached'
          ? {
              key: `budget-${b.id}`,
              tone: 'danger',
              title: `${title}: budget used up`,
              detail: `${formatPaise(b.spentPaise)} of ${formatPaise(b.amountPaise)} ${period}${left < 0 ? ` (${formatPaise(-left)} over)` : ''}.`,
            }
          : {
              key: `budget-${b.id}`,
              tone: 'warning',
              title: `${title}: ${percentOf(b.spentPaise, b.amountPaise)}% of the budget used`,
              detail: `${formatPaise(left)} left of ${formatPaise(b.amountPaise)} ${period}.`,
            },
      )
    }
  }
  return alerts
}

/** The budget the dashboard shows: your overall monthly one. */
export function overallMonthlyBudget(o: Pick<MoneyOverview, 'budgets'>): BudgetStatus | null {
  return o.budgets.find((b) => b.period === 'month' && b.category === null) ?? null
}

/* ---------- Amounts in forms ---------- */

type AmountResult = { ok: true; paise: number } | { ok: false; message: string }

/** An amount typed in rupees: more than ₹0 (or ₹0 too, with `allowZero`), up to the most Pocky takes. */
export function readMoney(text: string, what: string, { allowZero = false }: { allowZero?: boolean } = {}): AmountResult {
  const parsed = parseRupees(text)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.reason === 'empty' ? `Enter ${what}.` : parsed.reason === 'precision' ? 'Use at most two decimal places (paise).' : `Enter ${what} in rupees, like 2500 or 99.50.`,
    }
  }
  if (!allowZero && parsed.paise < 1) return { ok: false, message: `Enter ${what}: more than ₹0.` }
  if (parsed.paise > EXPENSE_MAX_PAISE) return { ok: false, message: `That's more than ${formatPaise(EXPENSE_MAX_PAISE)}.` }
  return { ok: true, paise: parsed.paise }
}

/** An optional amount: null when left empty. */
function readOptionalMoney(text: string, what: string): { ok: true; paise: number | null } | { ok: false; message: string } {
  if (text.trim() === '') return { ok: true, paise: null }
  return readMoney(text, what)
}

const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(`${value}T00:00:00Z`).getTime())

/** A date for something that has happened: a real date, from 2000, not in the future. */
function pastDateProblem(value: string, today: string): string | null {
  if (!isDate(value)) return 'Pick a date.'
  if (value < EARLIEST_EXPENSE_DATE) return 'Pick a date from 2000 onwards.'
  if (value > today) return "Pick a date that isn't in the future."
  return null
}

/** Paise as a form shows them: "2500", "99.50", "" for nothing. */
export function rupeesText(amount: number | null): string {
  if (amount === null) return ''
  return (amount / 100).toFixed(2).replace(/\.00$/, '')
}

/* ---------- Your starting point (settings and first balance) ---------- */

export type SettingsDraft = {
  /** Only the first time (afterwards the balance is updated on its own). */
  balance: string
  asOf: string
  income: string
  target: string
  reserveKind: ReserveKind
  reserveAmount: string
  reservePercent: string
  alertBelow: string
  monthStartDay: string
}

export type SettingsValues = {
  balance: { paise: number; asOf: string } | null
  monthlyIncomePaise: number | null
  savingsTargetPaise: number
  reserveKind: ReserveKind
  reserveAmountPaise: number | null
  reservePercent: number | null
  alertBelowPaise: number | null
  monthStartDay: number
}

export type SettingsErrors = Partial<Record<'balance' | 'asOf' | 'income' | 'target' | 'reserveAmount' | 'reservePercent' | 'alertBelow' | 'monthStartDay', string>>

export function settingsDraft(settings: MoneySettings | null, today = localDateInput()): SettingsDraft {
  return {
    balance: '',
    asOf: today,
    income: rupeesText(settings?.monthlyIncomePaise ?? null),
    target: settings ? rupeesText(settings.savingsTargetPaise) : '',
    reserveKind: settings?.reserveKind ?? 'amount',
    reserveAmount: rupeesText(settings?.reserveAmountPaise ?? null),
    reservePercent: settings?.reservePercent ? String(settings.reservePercent) : '',
    alertBelow: rupeesText(settings?.alertBelowPaise ?? null),
    monthStartDay: String(settings?.monthStartDay ?? 1),
  }
}

export function validateSettings(
  draft: SettingsDraft,
  { needsBalance, today = localDateInput() }: { needsBalance: boolean; today?: string },
): { ok: true; values: SettingsValues } | { ok: false; errors: SettingsErrors } {
  const errors: SettingsErrors = {}
  let balance: SettingsValues['balance'] = null
  if (needsBalance) {
    const amount = readMoney(draft.balance, 'your balance', { allowZero: true })
    if (!amount.ok) errors.balance = amount.message
    const date = pastDateProblem(draft.asOf, today)
    if (date) errors.asOf = date
    if (amount.ok && !date) balance = { paise: amount.paise, asOf: draft.asOf }
  }
  const income = readOptionalMoney(draft.income, 'your monthly income')
  if (!income.ok) errors.income = income.message
  const target = readMoney(draft.target, 'a savings target (₹0 for none)', { allowZero: true })
  if (!target.ok) errors.target = target.message
  let reserveAmountPaise: number | null = null
  let reservePercent: number | null = null
  if (draft.reserveKind === 'amount') {
    const amount = readMoney(draft.reserveAmount, 'how much you set aside each month')
    if (!amount.ok) errors.reserveAmount = amount.message
    else reserveAmountPaise = amount.paise
  }
  if (draft.reserveKind === 'percent') {
    const text = draft.reservePercent.trim().replace(/\s*%$/, '')
    const pct = /^\d{1,3}$/.test(text) ? Number(text) : NaN
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) errors.reservePercent = 'Enter a whole percentage from 1 to 100.'
    else reservePercent = pct
    if (income.ok && income.paise === null) errors.income = 'Add your monthly income to set aside a percentage of it.'
  }
  const alert = readOptionalMoney(draft.alertBelow, 'the amount to warn you at')
  if (!alert.ok) errors.alertBelow = alert.message
  const day = /^\d{1,2}$/.test(draft.monthStartDay.trim()) ? Number(draft.monthStartDay.trim()) : NaN
  if (!Number.isInteger(day) || day < 1 || day > 28) errors.monthStartDay = 'Pick a day from 1 to 28.'
  if (Object.keys(errors).length || !income.ok || !target.ok || !alert.ok) return { ok: false, errors }
  return {
    ok: true,
    values: {
      balance,
      monthlyIncomePaise: income.paise,
      savingsTargetPaise: target.paise,
      reserveKind: draft.reserveKind,
      reserveAmountPaise,
      reservePercent,
      alertBelowPaise: alert.paise,
      monthStartDay: day,
    },
  }
}

/** How much your monthly amount is, as words: "₹8,000 a month", "20% of your income (₹10,000)". */
export function reserveSummary(settings: Pick<MoneySettings, 'reserveKind' | 'reserveAmountPaise' | 'reservePercent' | 'monthlyIncomePaise'>): string | null {
  if (settings.reserveKind === 'amount' && settings.reserveAmountPaise !== null) return `${formatPaise(settings.reserveAmountPaise)} a month`
  if (settings.reserveKind === 'percent' && settings.reservePercent !== null && settings.monthlyIncomePaise !== null) {
    return `${settings.reservePercent}% of your income (${formatPaise(shareOf(settings.monthlyIncomePaise, settings.reservePercent))} a month)`
  }
  return null
}

/* ---------- Balance ---------- */

export type BalanceDraft = { balance: string; asOf: string }

export function validateBalance(
  draft: BalanceDraft,
  today = localDateInput(),
): { ok: true; values: { paise: number; asOf: string } } | { ok: false; errors: Partial<Record<'balance' | 'asOf', string>> } {
  const errors: Partial<Record<'balance' | 'asOf', string>> = {}
  const amount = readMoney(draft.balance, 'your balance', { allowZero: true })
  if (!amount.ok) errors.balance = amount.message
  const date = pastDateProblem(draft.asOf, today)
  if (date) errors.asOf = date
  if (!amount.ok || date) return { ok: false, errors }
  return { ok: true, values: { paise: amount.paise, asOf: draft.asOf } }
}

/* ---------- Budgets ---------- */

export type BudgetDraft = { category: string; period: BudgetPeriod; amount: string; startsOn: string; endsOn: string; name: string }
export type BudgetValues = { category: string | null; period: BudgetPeriod; amountPaise: number; startsOn: string | null; endsOn: string | null; name: string | null }
export type BudgetErrors = Partial<Record<'category' | 'amount' | 'startsOn' | 'endsOn' | 'name', string>>

/** Days from one YYYY-MM-DD date to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

export function budgetDraft(budget: BudgetStatus | null, today = localDateInput()): BudgetDraft {
  if (!budget) return { category: '', period: 'month', amount: '', startsOn: today, endsOn: today, name: '' }
  return {
    category: budget.category ?? '',
    period: budget.period,
    amount: rupeesText(budget.amountPaise),
    startsOn: budget.period === 'custom' ? budget.startsOn : today,
    endsOn: budget.period === 'custom' ? budget.endsOn : today,
    name: budget.name ?? '',
  }
}

export function validateBudget(draft: BudgetDraft): { ok: true; values: BudgetValues } | { ok: false; errors: BudgetErrors } {
  const errors: BudgetErrors = {}
  const amount = readMoney(draft.amount, 'the budget')
  if (!amount.ok) errors.amount = amount.message
  const custom = draft.period === 'custom'
  const name = normalizeLine(draft.name)
  if (custom) {
    if (!isDate(draft.startsOn) || draft.startsOn < EARLIEST_EXPENSE_DATE) errors.startsOn = 'Pick the first day.'
    if (!isDate(draft.endsOn)) errors.endsOn = 'Pick the last day.'
    else if (!errors.startsOn && draft.endsOn < draft.startsOn) errors.endsOn = 'Pick a last day on or after the first.'
    else if (!errors.startsOn && daysBetween(draft.startsOn, draft.endsOn) > 365) errors.endsOn = 'A budget can cover up to a year.'
    if ([...name].length > BUDGET_NAME_MAX) errors.name = `Keep the name to ${BUDGET_NAME_MAX} characters.`
  }
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return {
    ok: true,
    values: {
      category: draft.category || null,
      period: draft.period,
      amountPaise: amount.paise,
      startsOn: custom ? draft.startsOn : null,
      endsOn: custom ? draft.endsOn : null,
      name: custom && name ? name : null,
    },
  }
}

/* ---------- Bills ---------- */

export type BillDraft = { name: string; amount: string; category: string; frequency: BillFrequency; nextDue: string }
export type BillValues = { name: string; amountPaise: number; category: string; frequency: BillFrequency; nextDue: string }
export type BillErrors = Partial<Record<'name' | 'amount' | 'category' | 'nextDue', string>>

export function billDraft(bill: Bill | null, today = localDateInput()): BillDraft {
  if (!bill) return { name: '', amount: '', category: 'bills', frequency: 'monthly', nextDue: today }
  return { name: bill.name, amount: rupeesText(bill.amountPaise), category: bill.category, frequency: bill.frequency, nextDue: bill.nextDue ?? today }
}

export function validateBill(draft: BillDraft): { ok: true; values: BillValues } | { ok: false; errors: BillErrors } {
  const errors: BillErrors = {}
  const name = normalizeLine(draft.name)
  if (!name) errors.name = 'Name the bill (Rent, Phone, Netflix).'
  else if ([...name].length > BILL_NAME_MAX) errors.name = `Keep it to ${BILL_NAME_MAX} characters.`
  const amount = readMoney(draft.amount, "the bill's amount")
  if (!amount.ok) errors.amount = amount.message
  if (!draft.category) errors.category = 'Pick a category.'
  if (!isDate(draft.nextDue) || draft.nextDue < EARLIEST_EXPENSE_DATE) errors.nextDue = 'Pick the day it’s next due.'
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return { ok: true, values: { name, amountPaise: amount.paise, category: draft.category, frequency: draft.frequency, nextDue: draft.nextDue } }
}

export type PayBillDraft = { amount: string; paidOn: string; record: boolean; paymentMethod: PaymentMethod | '' }
export type PayBillValues = { amountPaise: number; paidOn: string; record: boolean; paymentMethod: PaymentMethod | null }

export function validatePayBill(
  draft: PayBillDraft,
  today = localDateInput(),
): { ok: true; values: PayBillValues } | { ok: false; errors: Partial<Record<'amount' | 'paidOn' | 'paymentMethod', string>> } {
  const errors: Partial<Record<'amount' | 'paidOn' | 'paymentMethod', string>> = {}
  const amount = readMoney(draft.amount, 'what you paid')
  if (!amount.ok) errors.amount = amount.message
  const date = pastDateProblem(draft.paidOn, today)
  if (date) errors.paidOn = date
  if (draft.record && !isPaymentMethod(draft.paymentMethod)) errors.paymentMethod = 'Pick how you paid.'
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return {
    ok: true,
    values: { amountPaise: amount.paise, paidOn: draft.paidOn, record: draft.record, paymentMethod: draft.record && isPaymentMethod(draft.paymentMethod) ? draft.paymentMethod : null },
  }
}

/* ---------- Savings ---------- */

export type SavingsDraft = { kind: SavingsMoveKind; mode: 'amount' | 'percent'; amount: string; percent: string; movedOn: string; note: string }
export type SavingsValues = { kind: SavingsMoveKind; amountPaise: number; movedOn: string; note: string | null }

export function validateSavingsMove(
  draft: SavingsDraft,
  { incomePaise, reservedPaise, today = localDateInput() }: { incomePaise: number | null; reservedPaise: number; today?: string },
): { ok: true; values: SavingsValues } | { ok: false; errors: Partial<Record<'amount' | 'percent' | 'movedOn' | 'note', string>> } {
  const errors: Partial<Record<'amount' | 'percent' | 'movedOn' | 'note', string>> = {}
  let amountPaise = 0
  if (draft.kind === 'reserve' && draft.mode === 'percent') {
    const text = draft.percent.trim().replace(/\s*%$/, '')
    const pct = /^\d{1,3}$/.test(text) ? Number(text) : NaN
    if (incomePaise === null) errors.percent = 'Add your monthly income in your settings to set aside a percentage of it.'
    else if (!Number.isInteger(pct) || pct < 1 || pct > 100) errors.percent = 'Enter a whole percentage from 1 to 100.'
    else if (shareOf(incomePaise, pct) < 1) errors.percent = 'That comes to less than a paisa.'
    else amountPaise = shareOf(incomePaise, pct)
  } else {
    const amount = readMoney(draft.amount, 'an amount')
    if (!amount.ok) errors.amount = amount.message
    else if (draft.kind !== 'reserve' && amount.paise > reservedPaise) errors.amount = `You have ${formatPaise(reservedPaise)} set aside.`
    else amountPaise = amount.paise
  }
  const date = pastDateProblem(draft.movedOn, today)
  if (date) errors.movedOn = date
  const note = normalizeLine(draft.note)
  if ([...note].length > SAVINGS_NOTE_MAX) errors.note = `Keep the note to ${SAVINGS_NOTE_MAX} characters.`
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, values: { kind: draft.kind, amountPaise, movedOn: draft.movedOn, note: note || null } }
}

/* ---------- Saving ---------- */

const ERRORS: Record<string, string> = {
  '42501': 'You can only change your own budgets, bills and savings.',
  PKY31: 'Your settings were changed since you opened them (perhaps on another device). Open them again to see the latest, then make your change.',
  PKY34: 'That’s more than you have set aside.',
  PKY35: 'This bill’s next due date has changed. Look at it again, then mark it paid.',
  PKY36: 'You already have a budget like that.',
  '22023': "Some of these details weren't accepted. Check them and try again.",
  '23514': "Some of these details weren't accepted. Check them and try again.",
}

function describe(error: { code?: string; message?: string }, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) return describeGroupError(error, 'load')
  // The database words these for people ("You already have a Food budget for each month.").
  if ((code === '22023' || code === 'PKY34' || code === 'PKY36') && error.message && !/violates|invalid input/i.test(error.message)) {
    return new GroupActionError(error.message, code)
  }
  return new GroupActionError((code && ERRORS[code]) ?? fallback, code)
}

async function call<T>(promise: PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>, fallback: string, read: (data: unknown) => T): Promise<T> {
  const { data, error } = await promise
  if (error) throw describe(error, fallback)
  return read(data)
}

const asString = (fallback: string) => (data: unknown) => {
  if (typeof data !== 'string') throw new GroupActionError(fallback)
  return data
}

export async function saveMoneySettings(client: PockyClient, baseVersion: number | null, values: Omit<SettingsValues, 'balance'>): Promise<number> {
  const fallback = "We couldn't save your settings. Please try again."
  return call(
    client.rpc('save_money_settings', {
      p_base_version: baseVersion as number,
      p_monthly_income_paise: values.monthlyIncomePaise as number,
      p_savings_target_paise: values.savingsTargetPaise,
      p_reserve_kind: values.reserveKind,
      p_reserve_amount_paise: values.reserveAmountPaise as number,
      p_reserve_percent: values.reservePercent as number,
      p_alert_below_paise: values.alertBelowPaise as number,
      p_month_start_day: values.monthStartDay,
    }),
    fallback,
    (data) => {
      if (typeof data !== 'number') throw new GroupActionError(fallback)
      return data
    },
  )
}

export async function recordBalance(client: PockyClient, requestId: string, values: { paise: number; asOf: string }): Promise<void> {
  await call(client.rpc('record_balance', { p_request_id: requestId, p_balance_paise: values.paise, p_as_of: values.asOf }), "We couldn't save your balance. Please try again.", () => undefined)
}

export async function saveBudget(client: PockyClient, budgetId: string | null, values: BudgetValues): Promise<string> {
  const fallback = "We couldn't save the budget. Please try again."
  return call(
    client.rpc('save_budget', {
      p_budget_id: budgetId as string,
      p_category: values.category as string,
      p_period: values.period,
      p_amount_paise: values.amountPaise,
      p_starts_on: values.startsOn as string,
      p_ends_on: values.endsOn as string,
      p_name: values.name as string,
    }),
    fallback,
    asString(fallback),
  )
}

export async function deleteBudget(client: PockyClient, budgetId: string): Promise<void> {
  await call(client.rpc('delete_budget', { p_budget_id: budgetId }), "We couldn't delete the budget. Please try again.", () => undefined)
}

export async function saveBill(client: PockyClient, target: { id: null; requestId: string } | { id: string }, values: BillValues): Promise<string> {
  const fallback = "We couldn't save the bill. Please try again."
  return call(
    client.rpc('save_recurring_bill', {
      p_bill_id: target.id as string,
      p_request_id: (target.id === null ? target.requestId : null) as string,
      p_name: values.name,
      p_amount_paise: values.amountPaise,
      p_category: values.category,
      p_frequency: values.frequency,
      p_next_due: values.nextDue,
    }),
    fallback,
    asString(fallback),
  )
}

export async function deleteBill(client: PockyClient, billId: string): Promise<void> {
  await call(client.rpc('delete_recurring_bill', { p_bill_id: billId }), "We couldn't delete the bill. Please try again.", () => undefined)
}

const paidSchema = z.object({ payment_id: z.string(), expense_id: z.string().nullable(), next_due: ymd.nullable() })

export async function payBill(
  client: PockyClient,
  billId: string,
  requestId: string,
  dueOn: string,
  values: PayBillValues,
): Promise<{ expenseId: string | null; nextDue: string | null }> {
  const fallback = "We couldn't mark the bill paid. Please try again."
  return call(
    client.rpc('pay_recurring_bill', {
      p_bill_id: billId,
      p_request_id: requestId,
      p_due_on: dueOn,
      p_paid_on: values.paidOn,
      p_amount_paise: values.amountPaise,
      p_record: values.record,
      p_payment_method: values.paymentMethod as string,
    }),
    fallback,
    (data) => {
      const parsed = paidSchema.safeParse(data)
      if (!parsed.success) throw new GroupActionError(fallback)
      return { expenseId: parsed.data.expense_id, nextDue: parsed.data.next_due }
    },
  )
}

export async function saveSavingsMove(client: PockyClient, requestId: string, values: SavingsValues): Promise<string> {
  const fallback = "We couldn't save that. Please try again."
  return call(
    client.rpc('save_savings_move', {
      p_request_id: requestId,
      p_kind: values.kind,
      p_amount_paise: values.amountPaise,
      p_moved_on: values.movedOn,
      p_note: values.note as string,
    }),
    fallback,
    asString(fallback),
  )
}

export async function deleteSavingsMove(client: PockyClient, moveId: string): Promise<void> {
  await call(client.rpc('delete_savings_move', { p_move_id: moveId }), "We couldn't undo that. Please try again.", () => undefined)
}
