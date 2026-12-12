import { z } from 'zod'
import { localDateInput } from './expenses'
import { GroupActionError } from './groups'
import { formatPaise } from './money'
import { budgetTitle, categoryById, type MoneyCategory } from './moneyPlan'
import type { PockyClient } from './supabase'

/* Financial insights and analytics (Phase 10).

   The database (get_insights) gives your spending line by line, added up by day, source
   (personal or group), category, group and merchant; each group's spending and what you paid in
   it; your budgets, savings and available balance. Everything here adds those up into reports,
   trends and comparisons. Amounts are integer paise throughout; nothing is estimated, and a
   comparison that the data can't support (too little history) is null, never a guess. */

/* ---------- Dates (YYYY-MM-DD, calendar days) ---------- */

const toDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`)
const ymdOf = (d: Date) => d.toISOString().slice(0, 10)

export function addDays(ymd: string, n: number): string {
  const d = toDate(ymd)
  d.setUTCDate(d.getUTCDate() + n)
  return ymdOf(d)
}

/** A month on from 31 Jan is 28 Feb (the day kept where the month has it). */
export function addMonths(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const first = new Date(Date.UTC(y, m - 1 + n, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return ymdOf(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))))
}

/** Days from one date to another (negative if `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000)
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayOf(ymd: string): number {
  return (toDate(ymd).getUTCDay() + 6) % 7
}

/** The Monday of the week a day is in (weeks run Monday to Sunday, as budgets' do). */
export function weekStart(ymd: string): string {
  return addDays(ymd, -weekdayOf(ymd))
}

/** The budget month a day is in, for a month starting on `startDay` (1–28), as private.budget_month. */
export function budgetMonthOf(ymd: string, startDay: number): { from: string; to: string } {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number]
  const thisMonth = ymdOf(new Date(Date.UTC(y, m - 1, startDay)))
  const from = d >= startDay ? thisMonth : addMonths(thisMonth, -1)
  return { from, to: addDays(addMonths(from, 1), -1) }
}

const minDate = (a: string, b: string) => (a < b ? a : b)
/** An average, in whole rupees (as paise): ₹1,136.67 a week reads as ₹1,137. */
export const averagePaise = (total: number, count: number) => (count > 0 ? Math.round(total / count / 100) * 100 : 0)
const maxDate = (a: string, b: string) => (a > b ? a : b)

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const
const WEEKDAY_NAMES = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'] as const

const fmt = (ymd: string, options: Intl.DateTimeFormatOptions) => toDate(ymd).toLocaleDateString('en-IN', { ...options, timeZone: 'UTC' })

/** "7 Dec", with the year when it isn't this year's ("7 Dec 2025"). */
export function shortDay(ymd: string, today: string): string {
  return fmt(ymd, { day: 'numeric', month: 'short', ...(ymd.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) })
}

/** "7 – 13 Dec", "28 Nov – 4 Dec", with the year when it isn't this year's. */
export function dayRange(from: string, to: string, today: string): string {
  if (from === to) return shortDay(from, today)
  const sameMonth = from.slice(0, 7) === to.slice(0, 7)
  const sameYear = from.slice(0, 4) === to.slice(0, 4)
  const start = sameMonth ? fmt(from, { day: 'numeric' }) : sameYear ? fmt(from, { day: 'numeric', month: 'short' }) : shortDay(from, today)
  return `${start} – ${shortDay(to, today)}`
}

/* ---------- What get_insights returns ---------- */

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const paise = z.number().int()

const insightsSchema = z.object({
  today: date,
  from: date,
  to: date,
  month_start_day: z.number().int().min(1).max(28),
  first_on: date.nullable(),
  lines: z.array(
    z.object({
      on: date,
      source: z.enum(['personal', 'group']),
      category: z.string().nullable(),
      group_id: z.string().nullable(),
      merchant: z.string().nullable(),
      amount_paise: paise,
      expenses: z.number().int().min(0),
    }),
  ),
  merchants: z.array(z.object({ key: z.string(), name: z.string() })),
  groups: z.array(z.object({ id: z.string(), name: z.string(), emoji: z.string(), theme: z.string(), archived: z.boolean(), active: z.boolean() })),
  group_days: z.array(z.object({ group_id: z.string(), on: date, total_paise: paise.nullable(), paid_paise: paise })),
  categories: z.array(z.object({ id: z.string(), name: z.string(), emoji: z.string(), built_in: z.boolean(), archived: z.boolean() })),
  budgets: z.array(
    z.object({
      id: z.string(),
      category: z.string().nullable(),
      period: z.enum(['month', 'week', 'custom']),
      amount_paise: paise,
      name: z.string().nullable(),
      starts_on: date.nullable(),
      ends_on: date.nullable(),
      created_at: z.string(),
    }),
  ),
  savings: z.object({
    target_paise: paise,
    planned_paise: paise.nullable(),
    reserved_before_paise: paise,
    moves: z.array(z.object({ on: date, kind: z.enum(['reserve', 'release', 'moved_out']), amount_paise: paise })),
  }),
  balance: z.array(z.object({ on: date, available_paise: paise })),
  checkins: z.array(z.object({ as_of: date, balance_paise: paise })),
})

export type InsightLine = {
  on: string
  source: 'personal' | 'group'
  category: string
  groupId: string | null
  merchant: string | null
  amountPaise: number
  expenses: number
}
export type InsightGroup = { id: string; name: string; emoji: string; theme: string; archived: boolean; active: boolean }
export type GroupDay = { groupId: string; on: string; totalPaise: number | null; paidPaise: number }
export type InsightBudget = {
  id: string
  category: string | null
  period: 'month' | 'week' | 'custom'
  amountPaise: number
  name: string | null
  startsOn: string | null
  endsOn: string | null
  createdOn: string
}
export type SavingsMoveKind = 'reserve' | 'release' | 'moved_out'

export type Insights = {
  today: string
  from: string
  to: string
  monthStartDay: number
  firstOn: string | null
  lines: InsightLine[]
  merchantNames: Record<string, string>
  groups: InsightGroup[]
  groupDays: GroupDay[]
  categories: MoneyCategory[]
  budgets: InsightBudget[]
  savings: { targetPaise: number; plannedPaise: number | null; reservedBeforePaise: number; moves: { on: string; kind: SavingsMoveKind; amountPaise: number }[] }
  balance: { on: string; availablePaise: number }[]
  checkins: { asOf: string; balancePaise: number }[]
}

export function parseInsights(data: unknown): Insights {
  const r = insightsSchema.parse(data)
  return {
    today: r.today,
    from: r.from,
    to: r.to,
    monthStartDay: r.month_start_day,
    firstOn: r.first_on,
    lines: r.lines.map((l) => ({
      on: l.on,
      source: l.source,
      category: l.category ?? 'other',
      groupId: l.group_id,
      merchant: l.merchant,
      amountPaise: l.amount_paise,
      expenses: l.expenses,
    })),
    merchantNames: Object.fromEntries(r.merchants.map((m) => [m.key, m.name])),
    groups: r.groups,
    groupDays: r.group_days.map((d) => ({ groupId: d.group_id, on: d.on, totalPaise: d.total_paise, paidPaise: d.paid_paise })),
    categories: r.categories.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji, builtIn: c.built_in, archived: c.archived })),
    budgets: r.budgets.map((b) => ({
      id: b.id,
      category: b.category,
      period: b.period,
      amountPaise: b.amount_paise,
      name: b.name,
      startsOn: b.starts_on,
      endsOn: b.ends_on,
      createdOn: localDateInput(new Date(b.created_at)),
    })),
    savings: {
      targetPaise: r.savings.target_paise,
      plannedPaise: r.savings.planned_paise,
      reservedBeforePaise: r.savings.reserved_before_paise,
      moves: r.savings.moves.map((m) => ({ on: m.on, kind: m.kind, amountPaise: m.amount_paise })),
    },
    balance: r.balance.map((b) => ({ on: b.on, availablePaise: b.available_paise })),
    checkins: r.checkins.map((c) => ({ asOf: c.as_of, balancePaise: c.balance_paise })),
  }
}

/** The longest period get_insights works out at once. */
export const INSIGHTS_MAX_DAYS = 1500

export async function fetchInsights(
  client: PockyClient,
  period: { from: string; to: string },
  today: string = localDateInput(),
  signal?: AbortSignal,
): Promise<Insights> {
  let request = client.rpc('get_insights', { p_from: period.from, p_to: period.to, p_today: today })
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) {
    if (error.code === '22023' && error.message) throw new GroupActionError(error.message, error.code)
    throw new GroupActionError("We couldn't work out your insights. Please try again.", error.code)
  }
  try {
    return parseInsights(data)
  } catch {
    throw new GroupActionError("We couldn't read your insights. Please try again.")
  }
}

/* ---------- Report periods ---------- */

export type ReportView = 'daily' | 'weekly' | 'monthly' | 'custom'
export type BucketSize = 'day' | 'week' | 'month'

export const REPORT_VIEWS: { value: ReportView; label: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
  { value: 'custom', label: 'Custom' },
]

/** Daily: the last 30 days; weekly: the last 12 weeks; monthly: the last 12 months. */
export const DAILY_DAYS = 30
export const WEEKLY_WEEKS = 12
export const MONTHLY_MONTHS = 12
/** A custom range covers up to two years (and its comparison the two before). */
export const CUSTOM_MAX_DAYS = 731

export type ReportRange = {
  view: ReportView
  /** The first and last day reported (never after today). */
  from: string
  to: string
  bucket: BucketSize
  /** The day the window ends on (daily, weekly and monthly views move by it). */
  end: string
}

export type ReportParams = { view: ReportView; end: string | null; from: string | null; to: string | null }

/** Custom ranges: days, up to 45; then weeks, up to 28; then months. */
export function customBucket(days: number): BucketSize {
  if (days <= 45) return 'day'
  if (days <= 196) return 'week'
  return 'month'
}

export function reportRange(params: ReportParams, today: string, monthStartDay: number): ReportRange {
  const end = params.end && params.end <= today ? params.end : today
  switch (params.view) {
    case 'daily':
      return { view: 'daily', from: addDays(end, -(DAILY_DAYS - 1)), to: end, bucket: 'day', end }
    case 'weekly': {
      const monday = weekStart(end)
      return { view: 'weekly', from: addDays(monday, -7 * (WEEKLY_WEEKS - 1)), to: minDate(addDays(monday, 6), today), bucket: 'week', end }
    }
    case 'monthly': {
      const month = budgetMonthOf(end, monthStartDay)
      return { view: 'monthly', from: addMonths(month.from, -(MONTHLY_MONTHS - 1)), to: minDate(month.to, today), bucket: 'month', end }
    }
    case 'custom': {
      const to = params.to && params.to <= today ? params.to : today
      const from = params.from && params.from <= to ? params.from : addDays(to, -(DAILY_DAYS - 1))
      return { view: 'custom', from, to, bucket: customBucket(daysBetween(from, to) + 1), end: to }
    }
  }
}

/** The same number of days just before, to compare with. */
export function previousRange(range: { from: string; to: string }): { from: string; to: string } {
  const days = daysBetween(range.from, range.to) + 1
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) }
}

/** Where the window ends after moving it one step earlier (-1) or later (+1). */
export function shiftedParams(range: ReportRange, step: -1 | 1, today: string): ReportParams {
  switch (range.view) {
    case 'daily':
      return { view: 'daily', end: minDate(addDays(range.end, step * DAILY_DAYS), today), from: null, to: null }
    case 'weekly':
      return { view: 'weekly', end: minDate(addDays(range.end, step * 7 * WEEKLY_WEEKS), today), from: null, to: null }
    case 'monthly':
      return { view: 'monthly', end: minDate(addMonths(range.end, step * MONTHLY_MONTHS), today), from: null, to: null }
    case 'custom': {
      const days = daysBetween(range.from, range.to) + 1
      const to = minDate(addDays(range.to, step * days), today)
      return { view: 'custom', end: null, from: addDays(to, -(days - 1)), to }
    }
  }
}

export function canGoLater(range: ReportRange, today: string): boolean {
  return range.to < today
}

const isDate = (v: string | null): v is string => v !== null && /^\d{4}-\d{2}-\d{2}$/.test(v) && ymdOf(toDate(v)) === v

/** The report from the address (?view=&end=, or ?view=custom&from=&to=); anything unusable is left out. */
export function readReportParams(search: URLSearchParams): ReportParams {
  const view = search.get('view')
  const v: ReportView = view === 'weekly' || view === 'monthly' || view === 'custom' ? view : 'daily'
  const get = (k: string) => {
    const value = search.get(k)
    return isDate(value) ? value : null
  }
  return { view: v, end: get('end'), from: get('from'), to: get('to') }
}

export function reportSearch(params: ReportParams): URLSearchParams {
  const s = new URLSearchParams()
  if (params.view !== 'daily') s.set('view', params.view)
  if (params.view === 'custom') {
    if (params.from) s.set('from', params.from)
    if (params.to) s.set('to', params.to)
  } else if (params.end) s.set('end', params.end)
  return s
}

export type CustomRangeErrors = Partial<Record<'from' | 'to', string>>

export function validateCustomRange(from: string, to: string, today: string): { ok: true; from: string; to: string } | { ok: false; errors: CustomRangeErrors } {
  const errors: CustomRangeErrors = {}
  if (!isDate(from)) errors.from = 'Pick the first day.'
  if (!isDate(to)) errors.to = 'Pick the last day.'
  else if (to > today) errors.to = "Pick a day that isn't in the future."
  if (!errors.from && !errors.to) {
    if (to < from) errors.to = 'Pick a last day on or after the first.'
    else if (daysBetween(from, to) + 1 > CUSTOM_MAX_DAYS) errors.to = 'Pick a range of up to two years.'
    else if (from < '2000-01-01') errors.from = 'Pick a later first day.'
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, from, to }
}

/** The report's dates: "12 Nov – 11 Dec". */
export function rangeLabel(range: ReportRange, today: string): string {
  return dayRange(range.from, range.to, today)
}

/** The days of a period that count for averages: from your first spending (none before it). */
export function daysRecorded(from: string, to: string, firstOn: string | null): number {
  if (firstOn === null || firstOn > to) return 0
  return daysBetween(maxDate(from, firstOn), to) + 1
}

/** The first day you recorded anything Pocky knows about: spending, a balance or savings (null: nothing yet). */
export function startedOn(data: Pick<Insights, 'firstOn' | 'checkins' | 'balance' | 'savings' | 'from'>): string | null {
  if (data.savings.reservedBeforePaise !== 0) return data.from
  const days = [data.firstOn, data.balance[0]?.on, data.checkins[0]?.asOf, data.savings.moves[0]?.on].filter((d): d is string => !!d)
  return days.length ? days.reduce(minDate) : null
}

/* ---------- Adding up ---------- */

const within = (on: string, from: string, to: string) => on >= from && on <= to

export type SpendTotals = { totalPaise: number; personalPaise: number; groupPaise: number; expenses: number }

export function spendTotals(lines: readonly InsightLine[], from: string, to: string): SpendTotals {
  const t: SpendTotals = { totalPaise: 0, personalPaise: 0, groupPaise: 0, expenses: 0 }
  for (const l of lines) {
    if (!within(l.on, from, to)) continue
    t.totalPaise += l.amountPaise
    if (l.source === 'personal') t.personalPaise += l.amountPaise
    else t.groupPaise += l.amountPaise
    t.expenses += l.expenses
  }
  return t
}

export type SpendBucket = {
  from: string
  to: string
  /** The axis label: "7 Dec", "Dec". */
  label: string
  /** The tooltip's heading: "Mon 7 Dec", "7 – 13 Dec", "December 2026". */
  title: string
  personalPaise: number
  groupPaise: number
  totalPaise: number
  /** It covers only part of its day, week or month (the range starts or ends inside it, or it's still going). */
  partial: boolean
  /** It's still going (this week, this month): what's spent so far. */
  soFar: boolean
}

/** The days, weeks or months from `from` to `to` (clipped to them), each with what was spent. */
export function spendingBuckets(
  lines: readonly InsightLine[],
  range: { from: string; to: string; bucket: BucketSize },
  monthStartDay: number,
  today: string,
): SpendBucket[] {
  const buckets: SpendBucket[] = []
  let start = range.bucket === 'day' ? range.from : range.bucket === 'week' ? weekStart(range.from) : budgetMonthOf(range.from, monthStartDay).from
  let guard = 0
  while (start <= range.to && guard++ < 2000) {
    const fullTo = range.bucket === 'day' ? start : range.bucket === 'week' ? addDays(start, 6) : addDays(addMonths(start, 1), -1)
    const from = maxDate(start, range.from)
    const to = minDate(fullTo, range.to)
    const partial = from !== start || to !== fullTo || fullTo > today
    const soFar = fullTo > today && to === today
    buckets.push({ from, to, ...bucketNames(range.bucket, start, fullTo, from, to, monthStartDay, today, partial), personalPaise: 0, groupPaise: 0, totalPaise: 0, partial, soFar })
    start = addDays(fullTo, 1)
  }
  for (const l of lines) {
    if (!within(l.on, range.from, range.to)) continue
    const b = findBucket(buckets, l.on)
    if (!b) continue
    b.totalPaise += l.amountPaise
    if (l.source === 'personal') b.personalPaise += l.amountPaise
    else b.groupPaise += l.amountPaise
  }
  return buckets
}

function findBucket<T extends { from: string; to: string }>(buckets: T[], on: string): T | undefined {
  let lo = 0
  let hi = buckets.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const b = buckets[mid]!
    if (on < b.from) hi = mid - 1
    else if (on > b.to) lo = mid + 1
    else return b
  }
  return undefined
}

function bucketNames(
  size: BucketSize,
  start: string,
  fullTo: string,
  from: string,
  to: string,
  monthStartDay: number,
  today: string,
  partial: boolean,
): { label: string; title: string } {
  const soFar = fullTo > today && to === today ? ' (so far)' : ''
  if (size === 'day') {
    return { label: fmt(start, { day: 'numeric', month: 'short' }), title: `${fmt(start, { weekday: 'short' })} ${shortDay(start, today)}` }
  }
  if (size === 'week') {
    return { label: fmt(start, { day: 'numeric', month: 'short' }), title: `${dayRange(from, to, today)}${soFar}` }
  }
  const yearMark = start.slice(5, 7) === '01' || start.slice(0, 4) !== today.slice(0, 4)
  if (monthStartDay === 1) {
    const label = yearMark ? fmt(start, { month: 'short', year: '2-digit' }) : fmt(start, { month: 'short' })
    const title = partial && !soFar ? dayRange(from, to, today) : `${fmt(start, { month: 'long', year: 'numeric' })}${soFar}`
    return { label, title }
  }
  return { label: fmt(start, { day: 'numeric', month: 'short' }), title: `${dayRange(from, to, today)}${soFar}` }
}

/** Your spending against the same number of days before. null: too little history to compare. */
export type Change = { currentPaise: number; previousPaise: number; deltaPaise: number; percent: number | null }

/** History reaches back far enough when your first spending in Pocky is on or before `since`. */
export function hasHistory(firstOn: string | null, since: string): boolean {
  return firstOn !== null && firstOn <= since
}

export function compareSpending(currentPaise: number, previousPaise: number): Change {
  const deltaPaise = currentPaise - previousPaise
  const percent = previousPaise > 0 ? Math.round((deltaPaise * 100) / previousPaise) : null
  return { currentPaise, previousPaise, deltaPaise, percent }
}

/** "+12%", "−8%", "the same". */
export function percentText(percent: number): string {
  if (percent === 0) return 'the same'
  return percent > 0 ? `+${percent}%` : `−${Math.abs(percent)}%`
}

/** "₹1,200 more than", "₹300 less than", "the same as". */
export function changeText(deltaPaise: number): string {
  if (deltaPaise === 0) return 'the same as'
  return `${formatPaise(Math.abs(deltaPaise))} ${deltaPaise > 0 ? 'more' : 'less'} than`
}

/* ---------- Categories ---------- */

export type CategoryRow = {
  id: string
  name: string
  emoji: string
  paise: number
  personalPaise: number
  groupPaise: number
  expenses: number
  /** Whole-percent share of what was spent (adding up to 100); null when it isn't a share (nothing, or a net refund). */
  percent: number | null
}

/** Each category's spending, largest first, with its share of the total. */
export function categoryBreakdown(
  lines: readonly InsightLine[],
  from: string,
  to: string,
  categories: readonly MoneyCategory[],
): { rows: CategoryRow[]; totalPaise: number; highest: CategoryRow | null } {
  const byId = new Map<string, CategoryRow>()
  for (const l of lines) {
    if (!within(l.on, from, to)) continue
    let row = byId.get(l.category)
    if (!row) {
      const c = categoryById(categories, l.category)!
      row = { id: l.category, name: c.name, emoji: c.emoji, paise: 0, personalPaise: 0, groupPaise: 0, expenses: 0, percent: null }
      byId.set(l.category, row)
    }
    row.paise += l.amountPaise
    if (l.source === 'personal') row.personalPaise += l.amountPaise
    else row.groupPaise += l.amountPaise
    row.expenses += l.expenses
  }
  const rows = [...byId.values()].filter((r) => r.paise !== 0 || r.expenses > 0)
  rows.sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name))
  const positive = rows.filter((r) => r.paise > 0)
  const shareBase = positive.reduce((s, r) => s + r.paise, 0)
  const percents = largestRemainder(positive.map((r) => r.paise), shareBase)
  positive.forEach((r, i) => (r.percent = percents[i]!))
  const totalPaise = rows.reduce((s, r) => s + r.paise, 0)
  return { rows, totalPaise, highest: positive[0] ?? null }
}

/** Whole percentages of `whole` that add up to exactly 100 (largest remainders first). */
export function largestRemainder(parts: readonly number[], whole: number): number[] {
  if (whole <= 0 || parts.length === 0) return parts.map(() => 0)
  const exact = parts.map((p) => (p * 100) / whole)
  const floors = exact.map(Math.floor)
  let left = 100 - floors.reduce((s, f) => s + f, 0)
  const order = exact.map((e, i) => ({ i, r: e - Math.floor(e) })).sort((a, b) => b.r - a.r || a.i - b.i)
  for (const { i } of order) {
    if (left <= 0) break
    floors[i]! += 1
    left -= 1
  }
  return floors
}

/** "34%", or "<1%" for a small but real share. */
export function shareText(row: Pick<CategoryRow, 'percent' | 'paise'>): string {
  if (row.percent === null) return '—'
  if (row.percent === 0 && row.paise > 0) return '<1%'
  return `${row.percent}%`
}

/* ---------- Trends ---------- */

export type MonthComparison = {
  thisMonth: { from: string; to: string; paise: number }
  /** Last month up to the same day of it. */
  sameDaysLastMonth: { from: string; to: string; paise: number }
  lastMonth: { from: string; to: string; paise: number }
  /** null: too little history to compare. */
  change: Change | null
  /** Spending added up day by day: this month's up to today (then null), and all of last month's. */
  cumulative: { labels: string[]; titles: string[]; current: (number | null)[]; previous: (number | null)[] }
}

export function monthComparison(lines: readonly InsightLine[], today: string, monthStartDay: number, firstOn: string | null): MonthComparison {
  const month = budgetMonthOf(today, monthStartDay)
  const last = budgetMonthOf(addDays(month.from, -1), monthStartDay)
  const elapsed = daysBetween(month.from, today)
  const sameTo = minDate(addDays(last.from, elapsed), last.to)
  const thisPaise = spendTotals(lines, month.from, today).totalPaise
  const samePaise = spendTotals(lines, last.from, sameTo).totalPaise
  const lastPaise = spendTotals(lines, last.from, last.to).totalPaise

  const length = Math.max(daysBetween(month.from, month.to), daysBetween(last.from, last.to)) + 1
  const daily = (from: string, to: string, upTo: string) => {
    const days = daysBetween(from, to) + 1
    const totals = new Array<number>(days).fill(0)
    for (const l of lines) if (within(l.on, from, minDate(to, upTo))) totals[daysBetween(from, l.on)]! += l.amountPaise
    let running = 0
    return Array.from({ length }, (_, i) => {
      if (i >= days || addDays(from, i) > upTo) return null
      running += totals[i]!
      return running
    })
  }
  const labels = Array.from({ length }, (_, i) => `Day ${i + 1}`)
  const titles = labels.map((_, i) => {
    const a = addDays(month.from, i)
    const b = addDays(last.from, i)
    const parts = [a <= month.to ? shortDay(a, today) : null, b <= last.to ? shortDay(b, today) : null].filter(Boolean)
    return `Day ${i + 1} (${parts.join(' · ')})`
  })
  return {
    thisMonth: { from: month.from, to: today, paise: thisPaise },
    sameDaysLastMonth: { from: last.from, to: sameTo, paise: samePaise },
    lastMonth: { from: last.from, to: last.to, paise: lastPaise },
    change: hasHistory(firstOn, last.from) ? compareSpending(thisPaise, samePaise) : null,
    cumulative: { labels, titles, current: daily(month.from, month.to, today), previous: daily(last.from, last.to, today) },
  }
}

/** The last `weeks` weeks (Monday to Sunday), this one so far. */
export function weeklyTrend(lines: readonly InsightLine[], today: string, weeks = WEEKLY_WEEKS): SpendBucket[] {
  const monday = weekStart(today)
  return spendingBuckets(lines, { from: addDays(monday, -7 * (weeks - 1)), to: today, bucket: 'week' }, 1, today)
}

export type WeekdayPattern = {
  /** Average spent on each weekday, Monday first, over the days counted (your own, and your share in groups). */
  days: {
    weekday: (typeof WEEKDAYS)[number]
    name: (typeof WEEKDAY_NAMES)[number]
    averagePaise: number
    personalPaise: number
    groupPaise: number
    count: number
  }[]
  /** At least two of every weekday since you started recording (else null: it would mislead). */
  enough: boolean
  from: string
  to: string
  busiest: { name: string; averagePaise: number } | null
}

/** Which days of the week you spend on, averaged over the period (from your first spending on). */
export function weekdayPattern(lines: readonly InsightLine[], from: string, to: string, firstOn: string | null): WeekdayPattern {
  const start = firstOn ? maxDate(from, firstOn) : to
  const own = new Array<number>(7).fill(0)
  const group = new Array<number>(7).fill(0)
  const counts = new Array<number>(7).fill(0)
  const span = start <= to ? daysBetween(start, to) + 1 : 0
  for (let i = 0; i < span; i++) counts[weekdayOf(addDays(start, i))]! += 1
  for (const l of lines) if (within(l.on, start, to)) (l.source === 'personal' ? own : group)[weekdayOf(l.on)]! += l.amountPaise
  const average = averagePaise
  const days = WEEKDAYS.map((weekday, i) => {
    const personalPaise = average(own[i]!, counts[i]!)
    const groupPaise = average(group[i]!, counts[i]!)
    return { weekday, name: WEEKDAY_NAMES[i]!, averagePaise: personalPaise + groupPaise, personalPaise, groupPaise, count: counts[i]! }
  })
  const enough = firstOn !== null && counts.every((c) => c >= 2)
  const top = [...days].sort((a, b) => b.averagePaise - a.averagePaise)[0]
  return { days, enough, from: start, to, busiest: enough && top && top.averagePaise > 0 ? { name: top.name, averagePaise: top.averagePaise } : null }
}

export type CategoryChange = { id: string; name: string; emoji: string; currentPaise: number; previousPaise: number; deltaPaise: number }

/** How each category moved: this month so far against the same days of last month. Biggest moves first. */
export function categoryChanges(
  lines: readonly InsightLine[],
  today: string,
  monthStartDay: number,
  categories: readonly MoneyCategory[],
  firstOn: string | null,
): { enough: boolean; up: CategoryChange[]; down: CategoryChange[] } {
  const c = monthComparison([], today, monthStartDay, firstOn)
  if (!hasHistory(firstOn, c.lastMonth.from)) return { enough: false, up: [], down: [] }
  const now = categoryBreakdown(lines, c.thisMonth.from, c.thisMonth.to, categories).rows
  const before = categoryBreakdown(lines, c.sameDaysLastMonth.from, c.sameDaysLastMonth.to, categories).rows
  const ids = new Set([...now.map((r) => r.id), ...before.map((r) => r.id)])
  const changes: CategoryChange[] = []
  for (const id of ids) {
    const a = now.find((r) => r.id === id)
    const b = before.find((r) => r.id === id)
    const meta = a ?? b!
    const currentPaise = a?.paise ?? 0
    const previousPaise = b?.paise ?? 0
    const deltaPaise = currentPaise - previousPaise
    // Small wobbles aren't a change in habits: at least ₹100, and a fifth of what it was.
    if (Math.abs(deltaPaise) < 10_000 || Math.abs(deltaPaise) * 5 < Math.abs(previousPaise)) continue
    changes.push({ id, name: meta.name, emoji: meta.emoji, currentPaise, previousPaise, deltaPaise })
  }
  changes.sort((x, y) => Math.abs(y.deltaPaise) - Math.abs(x.deltaPaise) || x.name.localeCompare(y.name))
  return { enough: true, up: changes.filter((x) => x.deltaPaise > 0).slice(0, 3), down: changes.filter((x) => x.deltaPaise < 0).slice(0, 3) }
}

/* ---------- Groups ---------- */

export type GroupRow = InsightGroup & {
  /** The group's spending (everyone's); null for a group you've left. */
  totalPaise: number | null
  /** Your share of it (your spending). */
  sharePaise: number
  /** What you paid for it. */
  paidPaise: number
  /** Your share as a whole percentage of the group's spending. */
  sharePercent: number | null
  /** The group's spending in each bucket of the report (null for a group you've left). */
  buckets: { from: string; to: string; label: string; title: string; paise: number; partial: boolean }[] | null
}

export function groupBreakdown(
  data: Pick<Insights, 'lines' | 'groups' | 'groupDays'>,
  range: { from: string; to: string; bucket: BucketSize },
  monthStartDay: number,
  today: string,
): { rows: GroupRow[]; totalPaise: number; sharePaise: number; paidPaise: number } {
  const template = spendingBuckets([], range, monthStartDay, today)
  const rows: GroupRow[] = data.groups.map((g) => ({
    ...g,
    totalPaise: g.active ? 0 : null,
    sharePaise: 0,
    paidPaise: 0,
    sharePercent: null,
    buckets: g.active ? template.map((b) => ({ from: b.from, to: b.to, label: b.label, title: b.title, paise: 0, partial: b.partial })) : null,
  }))
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const d of data.groupDays) {
    if (!within(d.on, range.from, range.to)) continue
    const row = byId.get(d.groupId)
    if (!row) continue
    row.paidPaise += d.paidPaise
    if (row.totalPaise !== null && d.totalPaise !== null) {
      row.totalPaise += d.totalPaise
      const b = row.buckets && findBucket(row.buckets, d.on)
      if (b) b.paise += d.totalPaise
    }
  }
  for (const l of data.lines) {
    if (l.source !== 'group' || !l.groupId || !within(l.on, range.from, range.to)) continue
    const row = byId.get(l.groupId)
    if (row) row.sharePaise += l.amountPaise
  }
  for (const r of rows) {
    if (r.totalPaise !== null && r.totalPaise > 0) r.sharePercent = Math.round((Math.max(0, r.sharePaise) * 100) / r.totalPaise)
  }
  const shown = rows.filter((r) => (r.totalPaise ?? 0) !== 0 || r.sharePaise !== 0 || r.paidPaise !== 0)
  shown.sort((a, b) => (b.totalPaise ?? b.sharePaise) - (a.totalPaise ?? a.sharePaise) || a.name.localeCompare(b.name))
  return {
    rows: shown,
    totalPaise: shown.reduce((s, r) => s + (r.totalPaise ?? 0), 0),
    sharePaise: shown.reduce((s, r) => s + r.sharePaise, 0),
    paidPaise: shown.reduce((s, r) => s + r.paidPaise, 0),
  }
}

/* ---------- Merchants ---------- */

export type MerchantRow = { key: string; name: string; paise: number; personalPaise: number; groupPaise: number; expenses: number; percent: number }

/** Where you spend most: each merchant's spending in the period, largest first. */
export function topMerchants(
  data: Pick<Insights, 'lines' | 'merchantNames'>,
  from: string,
  to: string,
  limit = 10,
): { rows: MerchantRow[]; totalPaise: number; withoutMerchantPaise: number; merchantCount: number } {
  const byKey = new Map<string, MerchantRow>()
  let totalPaise = 0
  let withoutMerchantPaise = 0
  for (const l of data.lines) {
    if (!within(l.on, from, to)) continue
    totalPaise += l.amountPaise
    if (!l.merchant) {
      withoutMerchantPaise += l.amountPaise
      continue
    }
    let row = byKey.get(l.merchant)
    if (!row) {
      row = { key: l.merchant, name: data.merchantNames[l.merchant] ?? l.merchant, paise: 0, personalPaise: 0, groupPaise: 0, expenses: 0, percent: 0 }
      byKey.set(l.merchant, row)
    }
    row.paise += l.amountPaise
    if (l.source === 'personal') row.personalPaise += l.amountPaise
    else row.groupPaise += l.amountPaise
    row.expenses += l.expenses
  }
  const all = [...byKey.values()].filter((r) => r.paise > 0)
  all.sort((a, b) => b.paise - a.paise || a.name.localeCompare(b.name))
  for (const r of all) r.percent = totalPaise > 0 ? Math.floor((r.paise * 100) / totalPaise) : 0
  return { rows: all.slice(0, limit), totalPaise, withoutMerchantPaise, merchantCount: all.length }
}

/* ---------- Budgets ---------- */

export type BudgetPeriod = { from: string; to: string; label: string; spentPaise: number; amountPaise: number; current: boolean; within: boolean }
export type BudgetPerformance = {
  id: string
  title: string
  period: InsightBudget['period']
  amountPaise: number
  /** The periods since the budget was made, oldest first; the last may be the current one. */
  periods: BudgetPeriod[]
  /** The current period, if there is one. */
  current: BudgetPeriod | null
  /** Finished periods kept within the budget, of how many. */
  kept: number
  finished: number
}

/** The last six months, or eight weeks, of each monthly and weekly budget (since it was made), at its current amount. */
export function budgetPerformance(
  data: Pick<Insights, 'lines' | 'budgets' | 'categories'>,
  today: string,
  monthStartDay: number,
): BudgetPerformance[] {
  return data.budgets.filter((b) => b.period !== 'custom').map((b) => {
    const spans: { from: string; to: string; label: string }[] = []
    if (b.period === 'month') {
      const now = budgetMonthOf(today, monthStartDay)
      for (let i = 5; i >= 0; i--) {
        const from = addMonths(now.from, -i)
        const to = addDays(addMonths(from, 1), -1)
        spans.push({ from, to, label: monthStartDay === 1 ? fmt(from, { month: 'short' }) : shortDay(from, today) })
      }
    } else if (b.period === 'week') {
      const monday = weekStart(today)
      for (let i = 7; i >= 0; i--) {
        const from = addDays(monday, -7 * i)
        spans.push({ from, to: addDays(from, 6), label: shortDay(from, today) })
      }
    }
    const periods = spans
      .filter((s) => s.to >= b.createdOn && s.from <= today)
      .map((s) => {
        const spent = data.lines
          .filter((l) => within(l.on, s.from, minDate(s.to, today)) && (b.category === null || l.category === b.category))
          .reduce((sum, l) => sum + l.amountPaise, 0)
        return { ...s, spentPaise: spent, amountPaise: b.amountPaise, current: s.to >= today, within: spent <= b.amountPaise }
      })
    const finished = periods.filter((p) => !p.current)
    return {
      id: b.id,
      title: budgetTitle(b, data.categories),
      period: b.period,
      amountPaise: b.amountPaise,
      periods,
      current: periods.find((p) => p.current) ?? null,
      kept: finished.filter((p) => p.within).length,
      finished: finished.length,
    }
  })
}

/* ---------- Savings ---------- */

export type SavingsMonth = { from: string; to: string; label: string; title: string; setAsidePaise: number; current: boolean }

/** What you set aside in each of the last `months` budget months (less what you used), as the Budgets page counts it. */
export function savingsByMonth(savings: Insights['savings'], today: string, monthStartDay: number, months = 6): SavingsMonth[] {
  const now = budgetMonthOf(today, monthStartDay)
  return Array.from({ length: months }, (_, k) => {
    const from = addMonths(now.from, -(months - 1 - k))
    const to = addDays(addMonths(from, 1), -1)
    let net = 0
    for (const m of savings.moves) {
      if (!within(m.on, from, to)) continue
      if (m.kind === 'reserve') net += m.amountPaise
      else if (m.kind === 'release') net -= m.amountPaise
    }
    return {
      from,
      to,
      label: monthStartDay === 1 ? fmt(from, { month: 'short' }) : shortDay(from, today),
      title: monthStartDay === 1 ? fmt(from, { month: 'long', year: 'numeric' }) : dayRange(from, to, today),
      setAsidePaise: Math.max(0, net),
      current: to >= today,
    }
  })
}

/** What's set aside at the end of `on` (as the Budgets page works it out). */
export function reservedOn(savings: Insights['savings'], on: string): number {
  let total = savings.reservedBeforePaise
  for (const m of savings.moves) if (m.on <= on) total += m.kind === 'reserve' ? m.amountPaise : -m.amountPaise
  return total
}

export type BalancePoint = { on: string; availablePaise: number; notSetAsidePaise: number }

/** Your available balance each day of the period you've given Pocky a balance for, and what of it isn't set aside. */
export function balanceSeries(data: Pick<Insights, 'balance' | 'savings'>, from: string, to: string): BalancePoint[] {
  return data.balance
    .filter((b) => within(b.on, from, to))
    .map((b) => ({ on: b.on, availablePaise: b.availablePaise, notSetAsidePaise: b.availablePaise - reservedOn(data.savings, b.on) }))
}

/* ---------- Charts: amounts on axes ---------- */

const compactNumber = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''))

/** Axis amounts: in full under ₹10,000 ("₹2,500"); else "₹12K", "₹1.5L", "₹2Cr". */
export function axisAmount(paise: number, compact: boolean): string {
  const negative = paise < 0
  const rupees = Math.abs(paise) / 100
  let text: string
  if (!compact) text = formatPaise(Math.round(Math.abs(paise) / 100) * 100)
  else if (rupees >= 1e7) text = `₹${compactNumber(rupees / 1e7)}Cr`
  else if (rupees >= 1e5) text = `₹${compactNumber(rupees / 1e5)}L`
  else if (rupees >= 1e3) text = `₹${compactNumber(rupees / 1e3)}K`
  else text = `₹${compactNumber(rupees)}`
  return negative ? `−${text}` : text
}

/** Clean tick values (paise) covering min..max, about `count` steps: 0, ₹500, ₹1,000… */
export function niceTicks(minPaise: number, maxPaise: number, count = 4): number[] {
  const lo = Math.min(0, minPaise)
  const hi = Math.max(0, maxPaise)
  if (hi === lo) return [0, 10_000]
  const raw = (hi - lo) / count / 100
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * power >= raw) ?? 10) * power * 100
  const first = Math.floor(lo / step) * step
  const ticks: number[] = []
  for (let v = first; v < hi + step - 1e-6; v += step) ticks.push(Math.round(v))
  return ticks
}

/** Whether a set of ticks is labelled compactly (any reaching ₹10,000). */
export function compactTicks(ticks: readonly number[]): boolean {
  return ticks.some((t) => Math.abs(t) >= 1_000_000)
}

/** Every `step`-th axis label, so labels about `labelWidth` wide don't collide in `width`. */
export function labelStep(count: number, width: number, labelWidth: number): number {
  if (count <= 1) return 1
  const fit = Math.max(1, Math.floor(width / (labelWidth + 8)))
  return Math.max(1, Math.ceil(count / fit))
}

/* ---------- What to fetch ---------- */

/* A monthly report's dates depend on the day your month starts, which comes with the data. So
   each fetch covers the period whichever day (1 to 28) it is, and the exact range is worked out
   once the data is in: one request, not two. */

const START_DAYS = Array.from({ length: 28 }, (_, i) => i + 1)

/** The days a report and the period before it need. */
export function reportFetchWindow(params: ReportParams, today: string): { from: string; to: string } {
  let from = today
  let to = '0000-01-01'
  for (const day of START_DAYS) {
    const r = reportRange(params, today, day)
    from = minDate(from, previousRange(r).from)
    to = maxDate(to, r.to)
  }
  return { from, to }
}

/** The days the trends need: this month and the five before it, and the last twelve weeks. */
export function trendFetchWindow(today: string): { from: string; to: string } {
  let from = addDays(weekStart(today), -7 * (WEEKLY_WEEKS - 1))
  for (const day of START_DAYS) from = minDate(from, addMonths(budgetMonthOf(today, day).from, -5))
  return { from, to: today }
}

/* ---------- The dashboard's spending overview ---------- */

/** The days the dashboard's spending needs: from the start of last month (whichever day months start on). */
export function dashboardFetchWindow(today: string): { from: string; to: string } {
  let from = addDays(weekStart(today), -7)
  for (const day of START_DAYS) from = minDate(from, budgetMonthOf(addDays(budgetMonthOf(today, day).from, -1), day).from)
  return { from, to: today }
}

export type DashboardSpending = {
  /** This month's spending by category, largest first (at most five). */
  categories: { category: string; emoji: string; paise: number }[]
  /** This week so far, and the same days of last week (when there's history to compare). Empty: nothing spent this week. */
  weekly: { label: string; paise: number }[]
  /** This month so far, the same days of last month and all of it (when there's history). Empty: nothing spent this month. */
  monthly: { label: string; paise: number }[]
}

export function dashboardSpending(data: Pick<Insights, 'lines' | 'categories' | 'today' | 'monthStartDay' | 'firstOn'>): DashboardSpending {
  const { lines, today, monthStartDay, firstOn } = data
  const month = monthComparison(lines, today, monthStartDay, firstOn)
  const categories = categoryBreakdown(lines, month.thisMonth.from, today, data.categories)
    .rows.filter((r) => r.paise > 0)
    .slice(0, 5)
    .map((r) => ({ category: r.name, emoji: r.emoji, paise: r.paise }))

  const monday = weekStart(today)
  const lastMonday = addDays(monday, -7)
  const thisWeek = spendTotals(lines, monday, today).totalPaise
  const sameDaysLastWeek = spendTotals(lines, lastMonday, addDays(lastMonday, daysBetween(monday, today))).totalPaise
  const weekly = thisWeek === 0 ? [] : [{ label: 'So far', paise: thisWeek }, ...(hasHistory(firstOn, lastMonday) ? [{ label: 'Same days last week', paise: sameDaysLastWeek }] : [])]

  const monthly =
    month.thisMonth.paise === 0
      ? []
      : [
          { label: 'So far', paise: month.thisMonth.paise },
          ...(month.change
            ? [
                { label: 'Same days last month', paise: month.sameDaysLastMonth.paise },
                { label: 'All of last month', paise: month.lastMonth.paise },
              ]
            : []),
        ]
  return { categories, weekly, monthly }
}
