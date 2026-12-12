/**
 * TEST-ONLY in-memory budgets, savings, bills and balances (Phase 9B), with get_money_overview
 * worked out as the database does it, for personal expenses and group balances. (Group spending
 * and the group journal's money in and out are left to the database tests: here a group counts
 * only through its balance, as a due or as money expected in.) fake-groups.ts wires it in.
 *
 * get_insights (Phase 10) is worked out the same way from your personal expenses, plus group
 * spending seeded with seedGroupSpending (your share, the group's total and what you paid on a
 * day), which counts in the insights only.
 */
import type { FakePersonalExpense } from './fake-groups'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

export type FakeSettingsRow = {
  version: number
  monthly_income_paise: number | null
  savings_target_paise: number
  reserve_kind: 'none' | 'amount' | 'percent'
  reserve_amount_paise: number | null
  reserve_percent: number | null
  alert_below_paise: number | null
  month_start_day: number
}
export type FakeCheckinRow = { id: string; balance_paise: number; as_of: string; created_at: string; request_id: string }
export type FakeBudgetRow = {
  id: string
  category: string | null
  period: 'month' | 'week' | 'custom'
  amount_paise: number
  starts_on: string | null
  ends_on: string | null
  name: string | null
  created_at: string
}
export type FakeBillRow = {
  id: string
  name: string
  amount_paise: number
  category: string
  frequency: 'once' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'
  first_due: string
  paid_through: string | null
  request_id: string
}
export type FakeBillPaymentRow = { id: string; bill_id: string; due_on: string; paid_on: string; amount_paise: number; personal_expense_id: string | null; request_id: string }
export type FakeMoveRow = { id: string; kind: 'reserve' | 'release' | 'moved_out'; amount_paise: number; moved_on: string; note: string | null; created_at: string; request_id: string }
export type FakeGroupSpend = {
  group: { id: string; name: string; emoji: string; theme: string; archived: boolean; active: boolean }
  on: string
  category: string
  merchant: string | null
  /** Your share of it. */
  share_paise: number
  /** The group's spending that day (everyone's). */
  total_paise: number
  /** What you paid. */
  paid_paise: number
}

/** As private.merchant_key: "Toit Brewpub Pvt. Ltd." → "toit brewpub". */
export function merchantKey(text: string | null): string | null {
  const key = (text ?? '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/( (pvt|private))? (ltd|limited)$| (llp|inc)$/, '')
  return key || null
}

type Category = { id: string; name: string; emoji: string; built_in: boolean; archived: boolean }

const MAX = 10_000_000_000
const fail = (code: string, message: string): Result => ({ data: null, error: { code, message } })
const amountOk = (v: unknown, min = 1) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= MAX
const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() || null : null)

/* ---------- Dates (YYYY-MM-DD, as calendar dates) ---------- */

const toDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const ymdOf = (d: Date) => d.toISOString().slice(0, 10)
export const addDays = (ymd: string, n: number) => ymdOf(new Date(toDate(ymd).getTime() + n * 86_400_000))
/** Postgres's date + n months: the same day, or the month's last day if it's shorter. */
export function addMonths(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const first = new Date(Date.UTC(y, m - 1 + n, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return ymdOf(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))))
}

/** private.budget_month */
export function budgetMonth(today: string, startDay: number): { startsOn: string; endsOn: string } {
  const [y, m, d] = today.split('-').map(Number) as [number, number, number]
  const thisMonth = ymdOf(new Date(Date.UTC(y, m - 1, startDay)))
  const startsOn = d >= startDay ? thisMonth : addMonths(thisMonth, -1)
  return { startsOn, endsOn: addDays(addMonths(startsOn, 1), -1) }
}

/** Monday to Sunday. */
export function weekOf(today: string): { startsOn: string; endsOn: string } {
  const day = (toDate(today).getUTCDay() + 6) % 7
  const startsOn = addDays(today, -day)
  return { startsOn, endsOn: addDays(startsOn, 6) }
}

/** private.bill_due_dates */
export function billDueDates(frequency: FakeBillRow['frequency'], firstDue: string, after: string | null, until: string): string[] {
  const dates: string[] = []
  for (let k = 0; k < 2000; k++) {
    const d =
      frequency === 'once' ? firstDue
      : frequency === 'weekly' ? addDays(firstDue, 7 * k)
      : frequency === 'monthly' ? addMonths(firstDue, k)
      : frequency === 'quarterly' ? addMonths(firstDue, 3 * k)
      : addMonths(firstDue, 12 * k)
    if (d > until) break
    if (!after || d > after) dates.push(d)
    if (frequency === 'once') break
  }
  return dates
}

const nextDue = (b: FakeBillRow) =>
  b.paid_through === null ? b.first_due : b.frequency === 'once' ? null : (billDueDates(b.frequency, b.first_due, b.paid_through, addDays(b.paid_through, 400))[0] ?? null)

export function createFakeMoney(deps: {
  now: () => string
  newId: () => string
  personalExpenses: () => FakePersonalExpense[]
  /** Your balance in each group you're an active member of. */
  groupBalances: () => number[]
  categories: () => Category[]
  usable: (category: string) => boolean
  savePersonalExpense: (args: Record<string, unknown>) => Result
  today: () => string
}) {
  let settings: FakeSettingsRow | null = null
  const checkins: FakeCheckinRow[] = []
  const budgets: FakeBudgetRow[] = []
  const bills: FakeBillRow[] = []
  const payments: FakeBillPaymentRow[] = []
  const moves: FakeMoveRow[] = []
  const groupSpends: FakeGroupSpend[] = []

  const reserved = () => moves.reduce((sum, m) => sum + (m.kind === 'reserve' ? m.amount_paise : -m.amount_paise), 0)
  const after = (date: string, recordedAt: string, c: FakeCheckinRow) => date > c.as_of || (date === c.as_of && recordedAt > c.created_at)
  const recorded = () => deps.personalExpenses().filter((e) => e.status === 'recorded')

  function overview(today: string) {
    const month = budgetMonth(today, settings?.month_start_day ?? 1)
    const week = weekOf(today)
    const latest = checkins.at(-1) ?? null
    const balances = deps.groupBalances()
    const owe = balances.reduce((s, b) => s + Math.max(0, -b), 0)
    const owed = balances.reduce((s, b) => s + Math.max(0, b), 0)
    let balance = null
    if (latest) {
      const personal = -recorded()
        .filter((e) => after(e.expense_date, e.created_at, latest))
        .reduce((s, e) => s + e.amount_paise, 0)
      const movedOut = -moves.filter((m) => m.kind === 'moved_out' && after(m.moved_on, m.created_at, latest)).reduce((s, m) => s + m.amount_paise, 0)
      balance = {
        checkin: { id: latest.id, balance_paise: latest.balance_paise, as_of: latest.as_of, created_at: latest.created_at },
        since: { personal_paise: personal, group_paid_paise: 0, payments_sent_paise: 0, payments_received_paise: 0, refunds_received_paise: 0, savings_moved_out_paise: movedOut },
        available_paise: latest.balance_paise + personal + movedOut,
      }
    }
    const spentIn = (from: string, to: string, category: string | null) =>
      recorded()
        .filter((e) => e.expense_date >= from && e.expense_date <= to && (category === null || e.category === category))
        .reduce((s, e) => s + e.amount_paise, 0)
    const due = bills.flatMap((b) => billDueDates(b.frequency, b.first_due, b.paid_through, month.endsOn).map((d) => ({ b, d })))
    const dueTotal = due.reduce((s, x) => s + x.b.amount_paise, 0)
    const savedMonth = Math.max(
      0,
      moves.filter((m) => m.moved_on >= month.startsOn && m.moved_on <= month.endsOn).reduce((s, m) => s + (m.kind === 'reserve' ? m.amount_paise : m.kind === 'release' ? -m.amount_paise : 0), 0),
    )
    const planned =
      settings?.reserve_kind === 'amount' ? settings.reserve_amount_paise
      : settings?.reserve_kind === 'percent' ? Math.floor(((settings.monthly_income_paise ?? 0) * (settings.reserve_percent ?? 0)) / 100)
      : null
    const categories = deps.categories()
    const order = (b: FakeBudgetRow) => [b.period === 'month' ? 0 : b.period === 'week' ? 1 : 2, b.category === null ? 0 : 1, categories.findIndex((c) => c.id === b.category)] as const
    const safe = balance ? balance.available_paise - reserved() - owe - dueTotal : null
    return {
      today,
      month: {
        starts_on: month.startsOn,
        ends_on: month.endsOn,
        spent_paise: spentIn(month.startsOn, month.endsOn, null),
        personal_paise: spentIn(month.startsOn, month.endsOn, null),
        group_paise: 0,
      },
      week: { starts_on: week.startsOn, ends_on: week.endsOn },
      settings,
      balance,
      checkins: [...checkins].reverse().slice(0, 10).map((c) => ({ id: c.id, balance_paise: c.balance_paise, as_of: c.as_of, created_at: c.created_at })),
      savings: {
        reserved_paise: reserved(),
        this_month_paise: savedMonth,
        planned_paise: planned,
        target_paise: settings?.savings_target_paise ?? 0,
        moves: [...moves]
          .sort((a, b) => b.moved_on.localeCompare(a.moved_on) || b.created_at.localeCompare(a.created_at))
          .map((m) => ({ id: m.id, kind: m.kind, amount_paise: m.amount_paise, moved_on: m.moved_on, note: m.note, created_at: m.created_at })),
      },
      groups: { owe_paise: owe, owed_paise: owed },
      bills: bills
        .map((b) => ({ id: b.id, name: b.name, amount_paise: b.amount_paise, category: b.category, frequency: b.frequency, next_due: nextDue(b), paid_through: b.paid_through }))
        .sort((a, b) => (a.next_due ?? '9999').localeCompare(b.next_due ?? '9999') || a.name.localeCompare(b.name)),
      bills_due: {
        total_paise: dueTotal,
        items: due
          .sort((x, y) => x.d.localeCompare(y.d) || x.b.name.localeCompare(y.b.name))
          .map(({ b, d }) => ({ bill_id: b.id, name: b.name, category: b.category, amount_paise: b.amount_paise, due_on: d, overdue: d < today })),
      },
      safe_to_spend:
        safe === null ? null : { amount_paise: safe, alert_below_paise: settings?.alert_below_paise ?? null, below_alert: settings?.alert_below_paise != null && safe < settings.alert_below_paise },
      budgets: [...budgets]
        .sort((a, b) => {
          const [x, y] = [order(a), order(b)]
          return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a.created_at.localeCompare(b.created_at)
        })
        .map((b) => {
          const window = b.period === 'month' ? month : b.period === 'week' ? week : { startsOn: b.starts_on!, endsOn: b.ends_on! }
          const spent = spentIn(window.startsOn, window.endsOn, b.category)
          return {
            id: b.id,
            category: b.category,
            period: b.period,
            amount_paise: b.amount_paise,
            name: b.name,
            starts_on: window.startsOn,
            ends_on: window.endsOn,
            state: today < window.startsOn ? 'upcoming' : today > window.endsOn ? 'ended' : 'current',
            spent_paise: spent,
            level: spent >= b.amount_paise ? 'reached' : spent * 100 >= b.amount_paise * 80 ? 'warning' : 'ok',
          }
        }),
      categories,
    }
  }

  /** As get_insights: everything from `from` to `to`, as of `today`. */
  function insights(from: string, to: string, today: string) {
    type Line = { on: string; source: 'personal' | 'group'; category: string; group_id: string | null; merchant: string | null; amount_paise: number; expenses: number }
    const all: (Line & { name: string | null; recorded: string })[] = [
      ...recorded().map((e) => ({
        on: e.expense_date,
        source: 'personal' as const,
        category: e.category,
        group_id: null,
        merchant: merchantKey(e.merchant),
        name: e.merchant?.trim() ?? null,
        recorded: e.created_at,
        amount_paise: e.amount_paise,
        expenses: 1,
      })),
      ...groupSpends
        .filter((g) => g.share_paise !== 0)
        .map((g) => ({
          on: g.on,
          source: 'group' as const,
          category: g.category,
          group_id: g.group.id,
          merchant: merchantKey(g.merchant),
          name: g.merchant?.trim() ?? null,
          recorded: g.on,
          amount_paise: g.share_paise,
          expenses: g.share_paise > 0 ? 1 : 0,
        })),
    ]
    const inRange = all.filter((l) => l.on >= from && l.on <= to)
    const lines = new Map<string, Line>()
    for (const l of inRange) {
      const key = [l.on, l.source, l.category, l.group_id, l.merchant].join('|')
      const line = lines.get(key)
      if (line) {
        line.amount_paise += l.amount_paise
        line.expenses += l.expenses
      } else lines.set(key, { on: l.on, source: l.source, category: l.category, group_id: l.group_id, merchant: l.merchant, amount_paise: l.amount_paise, expenses: l.expenses })
    }
    const names = new Map<string, { name: string; recorded: string }>()
    for (const l of all) {
      if (!l.merchant || !l.name || !inRange.some((x) => x.merchant === l.merchant)) continue
      const seen = names.get(l.merchant)
      if (!seen || l.recorded > seen.recorded) names.set(l.merchant, { name: l.name, recorded: l.recorded })
    }
    const firstOn = all.filter((l) => l.amount_paise > 0).reduce<string | null>((min, l) => (min === null || l.on < min ? l.on : min), null)
    const groups = new Map(groupSpends.map((g) => [g.group.id, g.group]))
    const days = new Map<string, { group_id: string; on: string; total_paise: number | null; paid_paise: number }>()
    for (const g of groupSpends) {
      if (g.on < from || g.on > to) continue
      const key = `${g.group.id}|${g.on}`
      const d = days.get(key) ?? { group_id: g.group.id, on: g.on, total_paise: g.group.active ? 0 : null, paid_paise: 0 }
      if (d.total_paise !== null) d.total_paise += g.total_paise
      d.paid_paise += g.paid_paise
      days.set(key, d)
    }
    // The available balance each day, from the newest balance given for a day on or before it.
    const balance: { on: string; available_paise: number }[] = []
    if (checkins.length > 0) {
      const first = checkins.reduce((min, c) => (c.as_of < min ? c.as_of : min), checkins[0]!.as_of)
      const cash = [
        ...recorded().map((e) => ({ on: e.expense_date, at: e.created_at, amount: -e.amount_paise })),
        ...moves.filter((m) => m.kind === 'moved_out').map((m) => ({ on: m.moved_on, at: m.created_at, amount: -m.amount_paise })),
      ]
      for (let day = first > from ? first : from; day <= to && day <= today; day = addDays(day, 1)) {
        const anchor = checkins.filter((c) => c.as_of <= day).sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
        if (!anchor) continue
        const since = cash.filter((c) => c.on <= day && after(c.on, c.at, anchor)).reduce((s, c) => s + c.amount, 0)
        balance.push({ on: day, available_paise: anchor.balance_paise + since })
      }
    }
    const reservedBefore = moves.filter((m) => m.moved_on < from).reduce((s, m) => s + (m.kind === 'reserve' ? m.amount_paise : -m.amount_paise), 0)
    return {
      today,
      from,
      to,
      month_start_day: settings?.month_start_day ?? 1,
      first_on: firstOn,
      lines: [...lines.values()].filter((l) => l.amount_paise !== 0 || l.expenses > 0).sort((a, b) => a.on.localeCompare(b.on)),
      merchants: [...names.entries()].map(([key, v]) => ({ key, name: v.name })).sort((a, b) => a.key.localeCompare(b.key)),
      groups: [...groups.values()].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
      group_days: [...days.values()].filter((d) => (d.total_paise ?? 0) !== 0 || d.paid_paise !== 0),
      categories: deps.categories(),
      budgets: budgets.map((b) => ({ id: b.id, category: b.category, period: b.period, amount_paise: b.amount_paise, name: b.name, starts_on: b.starts_on, ends_on: b.ends_on, created_at: b.created_at })),
      savings: {
        target_paise: settings?.savings_target_paise ?? 0,
        planned_paise:
          settings?.reserve_kind === 'amount' ? settings.reserve_amount_paise
          : settings?.reserve_kind === 'percent' ? Math.floor(((settings.monthly_income_paise ?? 0) * (settings.reserve_percent ?? 0)) / 100)
          : null,
        reserved_before_paise: reservedBefore,
        moves: moves
          .filter((m) => m.moved_on >= from && m.moved_on <= to)
          .sort((a, b) => a.moved_on.localeCompare(b.moved_on) || a.created_at.localeCompare(b.created_at))
          .map((m) => ({ on: m.moved_on, kind: m.kind, amount_paise: m.amount_paise })),
      },
      balance,
      checkins: checkins.filter((c) => c.as_of >= from && c.as_of <= to).map((c) => ({ as_of: c.as_of, balance_paise: c.balance_paise })),
    }
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    get_money_overview: (args) => ({ data: overview((args.p_today as string | undefined) ?? deps.today()), error: null }),
    get_insights: (args) => {
      const from = args.p_from as string
      const to = args.p_to as string
      if (to < from) return fail('22023', 'Pick a last day on or after the first.')
      return { data: insights(from, to, (args.p_today as string | undefined) ?? deps.today()), error: null }
    },
    save_money_settings: (args) => {
      const kind = args.p_reserve_kind as FakeSettingsRow['reserve_kind']
      const income = (args.p_monthly_income_paise as number | null) ?? null
      if (income !== null && !amountOk(income)) return fail('22023', 'Enter your monthly income (up to ₹10,00,00,000), or leave it out.')
      if (!amountOk(args.p_savings_target_paise, 0)) return fail('22023', 'Enter a savings target: ₹0 or more.')
      if (kind === 'percent' && income === null) return fail('22023', 'Add your monthly income to set aside a percentage of it.')
      const day = args.p_month_start_day as number
      if (!Number.isInteger(day) || day < 1 || day > 28) return fail('22023', 'Pick the day your month starts: 1 to 28.')
      const base = (args.p_base_version as number | null) ?? null
      if ((settings?.version ?? null) !== base) return fail('PKY31', 'Your settings were changed since you opened them.')
      settings = {
        version: (settings?.version ?? 0) + 1,
        monthly_income_paise: income,
        savings_target_paise: args.p_savings_target_paise as number,
        reserve_kind: kind,
        reserve_amount_paise: kind === 'amount' ? (args.p_reserve_amount_paise as number) : null,
        reserve_percent: kind === 'percent' ? (args.p_reserve_percent as number) : null,
        alert_below_paise: (args.p_alert_below_paise as number | null) ?? null,
        month_start_day: day,
      }
      return { data: settings.version, error: null }
    },
    record_balance: (args) => {
      const repeat = checkins.find((c) => c.request_id === args.p_request_id)
      const row =
        repeat ??
        (() => {
          const c: FakeCheckinRow = { id: deps.newId(), balance_paise: args.p_balance_paise as number, as_of: args.p_as_of as string, created_at: deps.now(), request_id: args.p_request_id as string }
          checkins.push(c)
          return c
        })()
      return { data: { id: row.id, balance_paise: row.balance_paise, as_of: row.as_of, created_at: row.created_at }, error: null }
    },
    save_budget: (args) => {
      const id = (args.p_budget_id as string | null) ?? null
      const category = (args.p_category as string | null) ?? null
      const period = args.p_period as FakeBudgetRow['period']
      if (!amountOk(args.p_amount_paise)) return fail('22023', 'Enter the budget: more than ₹0, up to ₹10,00,00,000.')
      const existing = id ? budgets.find((b) => b.id === id) : undefined
      if (id && !existing) return fail('42501', 'You can only change your own budgets.')
      if (category !== null && !deps.usable(category) && existing?.category !== category) return fail('22023', 'Pick one of your categories.')
      if (period !== 'custom' && budgets.some((b) => b.period === period && b.category === category && b.id !== id)) {
        const name = deps.categories().find((c) => c.id === category)?.name
        return fail('PKY36', name ? `You already have a ${name} budget for each ${period}.` : `You already have an overall budget for each ${period}.`)
      }
      const fields = {
        category,
        period,
        amount_paise: args.p_amount_paise as number,
        starts_on: period === 'custom' ? (args.p_starts_on as string) : null,
        ends_on: period === 'custom' ? (args.p_ends_on as string) : null,
        name: period === 'custom' ? clean(args.p_name) : null,
      }
      if (existing) {
        Object.assign(existing, fields)
        return { data: existing.id, error: null }
      }
      const row: FakeBudgetRow = { id: deps.newId(), ...fields, created_at: deps.now() }
      budgets.push(row)
      return { data: row.id, error: null }
    },
    delete_budget: (args) => {
      const i = budgets.findIndex((b) => b.id === args.p_budget_id)
      if (i >= 0) budgets.splice(i, 1)
      return { data: null, error: null }
    },
    save_recurring_bill: (args) => {
      const id = (args.p_bill_id as string | null) ?? null
      if (!id) {
        const repeat = bills.find((b) => b.request_id === args.p_request_id)
        if (repeat) return { data: repeat.id, error: null }
      }
      const name = clean(args.p_name)
      if (!name || [...name].length > 60) return fail('22023', 'Give the bill a name of up to 60 characters.')
      if (!amountOk(args.p_amount_paise)) return fail('22023', "Enter the bill's amount: more than ₹0, up to ₹10,00,00,000.")
      const existing = id ? bills.find((b) => b.id === id) : undefined
      if (id && !existing) return fail('42501', 'You can only change your own bills.')
      const category = args.p_category as string
      if (!deps.usable(category) && existing?.category !== category) return fail('22023', 'Pick one of your categories.')
      const fields = { name, amount_paise: args.p_amount_paise as number, category, frequency: args.p_frequency as FakeBillRow['frequency'], first_due: args.p_next_due as string, paid_through: null }
      if (existing) {
        Object.assign(existing, fields)
        return { data: existing.id, error: null }
      }
      const row: FakeBillRow = { id: deps.newId(), ...fields, request_id: args.p_request_id as string }
      bills.push(row)
      return { data: row.id, error: null }
    },
    delete_recurring_bill: (args) => {
      const i = bills.findIndex((b) => b.id === args.p_bill_id)
      if (i >= 0) bills.splice(i, 1)
      return { data: null, error: null }
    },
    pay_recurring_bill: (args) => {
      const b = bills.find((x) => x.id === args.p_bill_id)
      if (!b) return fail('42501', 'You can only mark your own bills paid.')
      const repeat = payments.find((p) => p.request_id === args.p_request_id)
      if (repeat) return { data: { payment_id: repeat.id, expense_id: repeat.personal_expense_id, next_due: nextDue(b) }, error: null }
      if (args.p_due_on !== nextDue(b)) return fail('PKY35', "This bill's next due date has changed. Look at it again.")
      if (!amountOk(args.p_amount_paise)) return fail('22023', 'Enter what you paid: more than ₹0, up to ₹10,00,00,000.')
      let expenseId: string | null = null
      if (args.p_record) {
        const saved = deps.savePersonalExpense({
          p_expense_id: null,
          p_request_id: args.p_request_id,
          p_base_version: null,
          p_title: b.name,
          p_description: null,
          p_category: b.category,
          p_merchant: null,
          p_payment_method: args.p_payment_method,
          p_amount_paise: args.p_amount_paise,
          p_expense_date: args.p_paid_on,
          p_receipt_id: null,
        })
        if (saved.error) return saved
        expenseId = (saved.data as { id: string }).id
      }
      const row: FakeBillPaymentRow = {
        id: deps.newId(),
        bill_id: b.id,
        due_on: args.p_due_on as string,
        paid_on: args.p_paid_on as string,
        amount_paise: args.p_amount_paise as number,
        personal_expense_id: expenseId,
        request_id: args.p_request_id as string,
      }
      payments.push(row)
      b.paid_through = row.due_on
      return { data: { payment_id: row.id, expense_id: expenseId, next_due: nextDue(b) }, error: null }
    },
    save_savings_move: (args) => {
      const repeat = moves.find((m) => m.request_id === args.p_request_id)
      if (repeat) return { data: repeat.id, error: null }
      const kind = args.p_kind as FakeMoveRow['kind']
      if (!amountOk(args.p_amount_paise)) return fail('22023', 'Enter an amount: more than ₹0, up to ₹10,00,00,000.')
      if (kind !== 'reserve' && (args.p_amount_paise as number) > reserved()) return fail('PKY34', "That's more than you have set aside.")
      const row: FakeMoveRow = {
        id: deps.newId(),
        kind,
        amount_paise: args.p_amount_paise as number,
        moved_on: args.p_moved_on as string,
        note: clean(args.p_note),
        created_at: deps.now(),
        request_id: args.p_request_id as string,
      }
      moves.push(row)
      return { data: row.id, error: null }
    },
    delete_savings_move: (args) => {
      const m = moves.find((x) => x.id === args.p_move_id)
      if (!m) return { data: null, error: null }
      if (m.kind === 'reserve' && reserved() - m.amount_paise < 0) return fail('PKY34', "You've used or moved out some of this since, so it can't be undone.")
      moves.splice(moves.indexOf(m), 1)
      return { data: null, error: null }
    },
  }

  return {
    handlers,
    overview,
    insights,
    /** Spending in a group on a day (for the insights only). */
    seedGroupSpending(seed: Omit<FakeGroupSpend, 'merchant' | 'paid_paise' | 'total_paise'> & Partial<Pick<FakeGroupSpend, 'merchant' | 'paid_paise' | 'total_paise'>>) {
      const row: FakeGroupSpend = { merchant: null, paid_paise: 0, total_paise: seed.share_paise, ...seed }
      groupSpends.push(row)
      return row
    },
    /** Starting figures, as save_money_settings would save them (version 1). */
    seedSettings(patch: Partial<Omit<FakeSettingsRow, 'version'>> = {}) {
      settings = {
        version: 1,
        monthly_income_paise: null,
        savings_target_paise: 0,
        reserve_kind: 'none',
        reserve_amount_paise: null,
        reserve_percent: null,
        alert_below_paise: null,
        month_start_day: 1,
        ...patch,
      }
      return settings
    },
    /** A balance you told Pocky (recorded at `createdAt`, by default a while ago). */
    seedBalance(balancePaise: number, asOf: string, createdAt = '2000-01-01T00:00:00.000Z') {
      const row: FakeCheckinRow = { id: deps.newId(), balance_paise: balancePaise, as_of: asOf, created_at: createdAt, request_id: deps.newId() }
      checkins.push(row)
      return row
    },
    seedBudget(seed: Partial<Omit<FakeBudgetRow, 'id' | 'created_at'>> & { amount_paise: number }) {
      const row: FakeBudgetRow = { id: deps.newId(), category: null, period: 'month', starts_on: null, ends_on: null, name: null, created_at: deps.now(), ...seed }
      budgets.push(row)
      return row
    },
    seedBill(seed: Partial<Omit<FakeBillRow, 'id' | 'request_id'>> & { name: string; amount_paise: number; first_due: string }) {
      const row: FakeBillRow = { id: deps.newId(), category: 'bills', frequency: 'monthly', paid_through: null, request_id: deps.newId(), ...seed }
      bills.push(row)
      return row
    },
    seedMove(kind: FakeMoveRow['kind'], amountPaise: number, movedOn: string, note: string | null = null) {
      const row: FakeMoveRow = { id: deps.newId(), kind, amount_paise: amountPaise, moved_on: movedOn, note, created_at: deps.now(), request_id: deps.newId() }
      moves.push(row)
      return row
    },
    get settings() {
      return settings
    },
    get checkins() {
      return checkins
    },
    get budgets() {
      return budgets
    },
    get bills() {
      return bills
    },
    get payments() {
      return payments
    },
    get moves() {
      return moves
    },
  }
}

export type FakeMoney = ReturnType<typeof createFakeMoney>
