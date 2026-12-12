import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  addDays,
  addMonths,
  averagePaise,
  axisAmount,
  balanceSeries,
  budgetMonthOf,
  budgetPerformance,
  canGoLater,
  categoryBreakdown,
  categoryChanges,
  changeText,
  compactTicks,
  compareSpending,
  customBucket,
  dashboardFetchWindow,
  dashboardSpending,
  dayRange,
  daysBetween,
  daysRecorded,
  groupBreakdown,
  hasHistory,
  labelStep,
  largestRemainder,
  monthComparison,
  niceTicks,
  parseInsights,
  percentText,
  previousRange,
  readReportParams,
  reportFetchWindow,
  reportRange,
  reportSearch,
  reservedOn,
  savingsByMonth,
  shareText,
  shiftedParams,
  shortDay,
  spendingBuckets,
  spendTotals,
  startedOn,
  topMerchants,
  trendFetchWindow,
  validateCustomRange,
  weekdayOf,
  weekdayPattern,
  weeklyTrend,
  weekStart,
  type InsightLine,
  type Insights,
  type ReportParams,
} from './insights'
import type { MoneyCategory } from './moneyPlan'

const TODAY = '2026-12-11' // a Friday
const CATEGORIES: MoneyCategory[] = [
  { id: 'food', name: 'Food', emoji: '🍜', builtIn: true, archived: false },
  { id: 'travel', name: 'Travel', emoji: '🛺', builtIn: true, archived: false },
  { id: 'bills', name: 'Bills', emoji: '💡', builtIn: true, archived: false },
  { id: 'shopping', name: 'Shopping', emoji: '🛍️', builtIn: true, archived: false },
  { id: 'other', name: 'Other', emoji: '🪙', builtIn: true, archived: false },
]

const line = (on: string, amountPaise: number, extra: Partial<InsightLine> = {}): InsightLine => ({
  on,
  source: 'personal',
  category: 'food',
  groupId: null,
  merchant: null,
  amountPaise,
  expenses: amountPaise > 0 ? 1 : 0,
  ...extra,
})

const insights = (patch: Partial<Insights> = {}): Insights => ({
  today: TODAY,
  from: '2026-06-01',
  to: TODAY,
  monthStartDay: 1,
  firstOn: null,
  lines: [],
  merchantNames: {},
  groups: [],
  groupDays: [],
  categories: CATEGORIES,
  budgets: [],
  savings: { targetPaise: 0, plannedPaise: null, reservedBeforePaise: 0, moves: [] },
  balance: [],
  checkins: [],
  ...patch,
})

const ymd = fc.integer({ min: 0, max: 3650 }).map((n) => addDays('2022-01-01', n))

describe('dates', () => {
  it('adds months as Postgres does, keeping the day where the month has it', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15')
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
  })

  it('weeks run Monday to Sunday', () => {
    expect(weekdayOf(TODAY)).toBe(4)
    expect(weekStart(TODAY)).toBe('2026-12-07')
    expect(weekStart('2026-12-07')).toBe('2026-12-07')
    expect(weekStart('2026-12-13')).toBe('2026-12-07')
  })

  it('budget months start on your day', () => {
    expect(budgetMonthOf(TODAY, 1)).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(budgetMonthOf(TODAY, 25)).toEqual({ from: '2026-11-25', to: '2026-12-24' })
    expect(budgetMonthOf('2026-12-25', 25)).toEqual({ from: '2026-12-25', to: '2027-01-24' })
    expect(budgetMonthOf('2026-03-01', 28)).toEqual({ from: '2026-02-28', to: '2026-03-27' })
  })

  it('every day is in exactly one budget month, of 28 to 31 days', () => {
    fc.assert(
      fc.property(ymd, fc.integer({ min: 1, max: 28 }), (day, start) => {
        const m = budgetMonthOf(day, start)
        expect(m.from <= day && day <= m.to).toBe(true)
        expect(budgetMonthOf(addDays(m.to, 1), start).from).toBe(addDays(m.to, 1))
        expect(daysBetween(m.from, m.to) + 1).toBeGreaterThanOrEqual(28)
        expect(daysBetween(m.from, m.to) + 1).toBeLessThanOrEqual(31)
      }),
    )
  })

  it('writes days and ranges briefly, with the year only when it isn’t this one', () => {
    expect(shortDay('2026-12-07', TODAY)).toBe('7 Dec')
    expect(shortDay('2025-12-07', TODAY)).toBe('7 Dec 2025')
    expect(dayRange('2026-12-01', '2026-12-11', TODAY)).toBe('1 – 11 Dec')
    expect(dayRange('2026-11-28', '2026-12-04', TODAY)).toBe('28 Nov – 4 Dec')
    expect(dayRange('2025-12-28', '2026-01-03', TODAY)).toBe('28 Dec 2025 – 3 Jan')
    expect(dayRange(TODAY, TODAY, TODAY)).toBe('11 Dec')
  })
})

describe('reading get_insights', () => {
  const raw = {
    today: TODAY,
    from: '2026-11-01',
    to: TODAY,
    month_start_day: 1,
    first_on: '2026-11-03',
    lines: [{ on: '2026-11-03', source: 'group', category: null, group_id: 'g1', merchant: 'toit', amount_paise: 45_000, expenses: 1 }],
    merchants: [{ key: 'toit', name: 'Toit' }],
    groups: [{ id: 'g1', name: 'Goa Trip', emoji: '🏖️', theme: 'peach', archived: false, active: true }],
    group_days: [{ group_id: 'g1', on: '2026-11-03', total_paise: 90_000, paid_paise: 90_000 }],
    categories: [{ id: 'food', name: 'Food', emoji: '🍜', built_in: true, archived: false }],
    budgets: [{ id: 'b1', category: null, period: 'month', amount_paise: 500_000, name: null, starts_on: null, ends_on: null, created_at: '2026-11-02T10:00:00+00:00' }],
    savings: { target_paise: 0, planned_paise: null, reserved_before_paise: 0, moves: [{ on: '2026-11-05', kind: 'reserve', amount_paise: 1000 }] },
    balance: [{ on: '2026-11-04', available_paise: 100 }],
    checkins: [{ as_of: '2026-11-04', balance_paise: 100 }],
  }

  it('reads every part, a line without a category as Other', () => {
    const d = parseInsights(raw)
    expect(d.lines).toEqual([{ on: '2026-11-03', source: 'group', category: 'other', groupId: 'g1', merchant: 'toit', amountPaise: 45_000, expenses: 1 }])
    expect(d.merchantNames).toEqual({ toit: 'Toit' })
    expect(d.groupDays).toEqual([{ groupId: 'g1', on: '2026-11-03', totalPaise: 90_000, paidPaise: 90_000 }])
    expect(d.budgets[0]).toMatchObject({ id: 'b1', period: 'month', amountPaise: 500_000, createdOn: expect.stringMatching(/^2026-11-0[23]$/) })
    expect(d.savings.moves).toEqual([{ on: '2026-11-05', kind: 'reserve', amountPaise: 1000 }])
    expect(d.checkins).toEqual([{ asOf: '2026-11-04', balancePaise: 100 }])
  })

  it('refuses anything else', () => {
    expect(() => parseInsights({ ...raw, lines: [{ ...raw.lines[0], amount_paise: 1.5 }] })).toThrow()
    expect(() => parseInsights({ ...raw, month_start_day: 29 })).toThrow()
    expect(() => parseInsights(null)).toThrow()
  })
})

describe('report periods', () => {
  const p = (view: ReportParams['view'], extra: Partial<ReportParams> = {}): ReportParams => ({ view, end: null, from: null, to: null, ...extra })

  it('daily: the last 30 days; weekly: 12 weeks; monthly: 12 budget months', () => {
    expect(reportRange(p('daily'), TODAY, 1)).toMatchObject({ from: '2026-11-12', to: TODAY, bucket: 'day' })
    expect(reportRange(p('weekly'), TODAY, 1)).toMatchObject({ from: '2026-09-21', to: TODAY, bucket: 'week' })
    expect(reportRange(p('monthly'), TODAY, 1)).toMatchObject({ from: '2026-01-01', to: TODAY, bucket: 'month' })
    expect(reportRange(p('monthly'), TODAY, 25)).toMatchObject({ from: '2025-12-25', to: TODAY })
    expect(reportRange(p('daily', { end: '2026-10-31' }), TODAY, 1)).toMatchObject({ from: '2026-10-02', to: '2026-10-31' })
    // A window never ends after today.
    expect(reportRange(p('daily', { end: '2027-01-01' }), TODAY, 1).to).toBe(TODAY)
  })

  it('custom: your dates, in days, weeks or months by length', () => {
    expect(reportRange(p('custom', { from: '2026-12-01', to: '2026-12-10' }), TODAY, 1)).toMatchObject({ from: '2026-12-01', to: '2026-12-10', bucket: 'day' })
    expect(reportRange(p('custom', { from: '2026-06-01', to: '2026-12-10' }), TODAY, 1).bucket).toBe('week')
    expect(reportRange(p('custom', { from: '2025-06-01', to: '2026-12-10' }), TODAY, 1).bucket).toBe('month')
    expect([customBucket(45), customBucket(46), customBucket(196), customBucket(197)]).toEqual(['day', 'week', 'week', 'month'])
    // Missing dates: the last 30 days.
    expect(reportRange(p('custom'), TODAY, 1)).toMatchObject({ from: '2026-11-12', to: TODAY })
  })

  it('compares with the same number of days just before', () => {
    expect(previousRange({ from: '2026-11-12', to: TODAY })).toEqual({ from: '2026-10-13', to: '2026-11-11' })
    expect(previousRange({ from: TODAY, to: TODAY })).toEqual({ from: '2026-12-10', to: '2026-12-10' })
  })

  it('moves a window earlier and later, never past today', () => {
    const daily = reportRange(p('daily'), TODAY, 1)
    expect(canGoLater(daily, TODAY)).toBe(false)
    const earlier = shiftedParams(daily, -1, TODAY)
    expect(earlier).toEqual({ view: 'daily', end: '2026-11-11', from: null, to: null })
    const back = reportRange(earlier, TODAY, 1)
    expect(back).toMatchObject({ from: '2026-10-13', to: '2026-11-11' })
    expect(canGoLater(back, TODAY)).toBe(true)
    expect(shiftedParams(back, 1, TODAY).end).toBe(TODAY)
    const custom = reportRange(p('custom', { from: '2026-12-01', to: '2026-12-10' }), TODAY, 1)
    expect(shiftedParams(custom, -1, TODAY)).toEqual({ view: 'custom', end: null, from: '2026-11-21', to: '2026-11-30' })
    expect(shiftedParams(custom, 1, TODAY)).toEqual({ view: 'custom', end: null, from: '2026-12-02', to: TODAY })
  })

  it('keeps the period in the address, leaving out anything unusable', () => {
    expect(readReportParams(new URLSearchParams(''))).toEqual({ view: 'daily', end: null, from: null, to: null })
    expect(readReportParams(new URLSearchParams('view=yearly&end=2026-02-30'))).toEqual({ view: 'daily', end: null, from: null, to: null })
    const custom: ReportParams = { view: 'custom', end: null, from: '2026-12-01', to: '2026-12-10' }
    expect(reportSearch(custom).toString()).toBe('view=custom&from=2026-12-01&to=2026-12-10')
    expect(readReportParams(reportSearch(custom))).toEqual(custom)
    expect(reportSearch({ view: 'daily', end: null, from: null, to: null }).toString()).toBe('')
    expect(reportSearch({ view: 'weekly', end: '2026-11-01', from: null, to: null }).toString()).toBe('view=weekly&end=2026-11-01')
  })

  it('checks your own dates', () => {
    expect(validateCustomRange('2026-12-01', '2026-12-10', TODAY)).toEqual({ ok: true, from: '2026-12-01', to: '2026-12-10' })
    expect(validateCustomRange('', '', TODAY)).toEqual({ ok: false, errors: { from: 'Pick the first day.', to: 'Pick the last day.' } })
    expect(validateCustomRange('2026-12-10', '2026-12-01', TODAY)).toEqual({ ok: false, errors: { to: 'Pick a last day on or after the first.' } })
    expect(validateCustomRange('2026-12-10', '2026-12-12', TODAY)).toEqual({ ok: false, errors: { to: "Pick a day that isn't in the future." } })
    // Two years, both ends counted, is the most.
    expect(validateCustomRange('2024-12-10', '2026-12-10', TODAY)).toMatchObject({ ok: true })
    expect(validateCustomRange('2024-12-09', '2026-12-10', TODAY)).toEqual({ ok: false, errors: { to: 'Pick a range of up to two years.' } })
    expect(validateCustomRange('1999-12-31', '2000-01-02', TODAY)).toEqual({ ok: false, errors: { from: 'Pick a later first day.' } })
  })

  it('fetches enough for the report and the period before, whatever day months start on', () => {
    const view = fc.constantFrom<ReportParams['view']>('daily', 'weekly', 'monthly', 'custom')
    fc.assert(
      fc.property(view, ymd, fc.integer({ min: 0, max: 700 }), fc.integer({ min: 1, max: 28 }), (v, end, length, start) => {
        const params: ReportParams = { view: v, end, from: addDays(end, -length), to: end }
        const today = maxOf(end, '2032-01-01')
        const range = reportRange(params, today, start)
        const window = reportFetchWindow(params, today)
        expect(window.from <= previousRange(range).from).toBe(true)
        expect(window.to >= range.to).toBe(true)
        expect(daysBetween(window.from, window.to)).toBeLessThanOrEqual(1500)
      }),
    )
  })

  it('fetches six budget months and twelve weeks for the trends, and from last month for the dashboard', () => {
    fc.assert(
      fc.property(ymd, fc.integer({ min: 1, max: 28 }), (today, start) => {
        const trends = trendFetchWindow(today)
        expect(trends.from <= addMonths(budgetMonthOf(today, start).from, -5)).toBe(true)
        expect(trends.from <= addDays(weekStart(today), -77)).toBe(true)
        const dashboard = dashboardFetchWindow(today)
        expect(dashboard.from <= budgetMonthOf(addDays(budgetMonthOf(today, start).from, -1), start).from).toBe(true)
        expect(dashboard.from <= addDays(weekStart(today), -7)).toBe(true)
      }),
    )
  })
})

const maxOf = (a: string, b: string) => (a > b ? a : b)

describe('adding up', () => {
  const lines = [
    line('2026-12-01', 30_000),
    line('2026-12-01', 45_000, { source: 'group', groupId: 'g1', category: 'travel' }),
    line('2026-12-07', 12_000, { category: 'bills' }),
    line('2026-12-11', -2_000, { category: 'bills' }),
    line('2026-11-30', 99_000),
  ]

  it('totals a period, your own and your share in groups', () => {
    expect(spendTotals(lines, '2026-12-01', TODAY)).toEqual({ totalPaise: 85_000, personalPaise: 40_000, groupPaise: 45_000, expenses: 3 })
  })

  it('buckets by day, week or month, the partial ones marked', () => {
    const weeks = spendingBuckets(lines, { from: '2026-11-25', to: TODAY, bucket: 'week' }, 1, TODAY)
    expect(weeks.map((w) => [w.from, w.to, w.totalPaise, w.partial, w.soFar])).toEqual([
      ['2026-11-25', '2026-11-29', 0, true, false],
      ['2026-11-30', '2026-12-06', 174_000, false, false],
      ['2026-12-07', TODAY, 10_000, true, true],
    ])
    expect(weeks[2]!.title).toBe('7 – 11 Dec (so far)')
    const months = spendingBuckets(lines, { from: '2026-11-01', to: TODAY, bucket: 'month' }, 1, TODAY)
    expect(months.map((m) => [m.label, m.title, m.totalPaise])).toEqual([
      ['Nov', 'November 2026', 99_000],
      ['Dec', 'December 2026 (so far)', 85_000],
    ])
    const days = spendingBuckets(lines, { from: '2026-12-01', to: '2026-12-02', bucket: 'day' }, 1, TODAY)
    expect(days.map((d) => [d.label, d.title, d.personalPaise, d.groupPaise])).toEqual([
      ['1 Dec', 'Tue 1 Dec', 30_000, 45_000],
      ['2 Dec', 'Wed 2 Dec', 0, 0],
    ])
  })

  it('buckets cover the period exactly, and add up to its total', () => {
    const arbLine = fc.record({ day: fc.integer({ min: 0, max: 400 }), amount: fc.integer({ min: -50_000, max: 500_000 }), group: fc.boolean() })
    fc.assert(
      fc.property(
        fc.array(arbLine, { maxLength: 40 }),
        fc.integer({ min: 0, max: 380 }),
        fc.integer({ min: 0, max: 380 }),
        fc.constantFrom('day', 'week', 'month' as const),
        fc.integer({ min: 1, max: 28 }),
        (raw, a, b, bucket, start) => {
          const base = '2026-01-01'
          const ls = raw.map((r) => line(addDays(base, r.day), r.amount, r.group ? { source: 'group', groupId: 'g' } : {}))
          const from = addDays(base, Math.min(a, b))
          const to = addDays(base, Math.max(a, b))
          const buckets = spendingBuckets(ls, { from, to, bucket }, start, TODAY)
          expect(buckets[0]!.from).toBe(from)
          expect(buckets.at(-1)!.to).toBe(to)
          buckets.slice(1).forEach((x, i) => expect(x.from).toBe(addDays(buckets[i]!.to, 1)))
          const total = spendTotals(ls, from, to)
          expect(buckets.reduce((s, x) => s + x.totalPaise, 0)).toBe(total.totalPaise)
          expect(buckets.reduce((s, x) => s + x.groupPaise, 0)).toBe(total.groupPaise)
        },
      ),
    )
  })

  it('averages over the days since you started recording, in whole rupees', () => {
    expect(daysRecorded('2026-11-12', TODAY, '2026-12-01')).toBe(11)
    expect(daysRecorded('2026-11-12', TODAY, '2026-01-01')).toBe(30)
    expect(daysRecorded('2026-11-12', TODAY, null)).toBe(0)
    expect(averagePaise(341_000, 3)).toBe(113_700)
    expect(averagePaise(100, 0)).toBe(0)
  })

  it('compares only with enough history', () => {
    expect(hasHistory('2026-11-01', '2026-11-01')).toBe(true)
    expect(hasHistory('2026-11-02', '2026-11-01')).toBe(false)
    expect(hasHistory(null, '2026-11-01')).toBe(false)
    expect(compareSpending(12_000, 10_000)).toEqual({ currentPaise: 12_000, previousPaise: 10_000, deltaPaise: 2_000, percent: 20 })
    expect(compareSpending(5_000, 0).percent).toBeNull()
    expect([percentText(20), percentText(-8), percentText(0)]).toEqual(['+20%', '−8%', 'the same'])
    expect([changeText(120_000), changeText(-30_000), changeText(0)]).toEqual(['₹1,200 more than', '₹300 less than', 'the same as'])
  })
})

describe('categories', () => {
  it('ranks them with shares that add up to 100, and names the highest', () => {
    const r = categoryBreakdown(
      [line('2026-12-01', 30_000), line('2026-12-02', 45_000, { category: 'travel', source: 'group', groupId: 'g' }), line('2026-12-03', 25_000, { category: 'bills' }), line('2026-12-03', 100, { category: 'shopping' })],
      '2026-12-01',
      TODAY,
      CATEGORIES,
    )
    expect(r.rows.map((x) => [x.id, x.paise, x.percent])).toEqual([
      ['travel', 45_000, 45],
      ['food', 30_000, 30],
      ['bills', 25_000, 25],
      ['shopping', 100, 0],
    ])
    expect(r.highest?.id).toBe('travel')
    expect(r.totalPaise).toBe(100_100)
    expect(shareText(r.rows[3]!)).toBe('<1%')
    expect(r.rows[0]).toMatchObject({ personalPaise: 0, groupPaise: 45_000, expenses: 1 })
  })

  it('a category with more refunded than spent has no share', () => {
    const r = categoryBreakdown([line('2026-12-01', 30_000), line('2026-12-02', -5_000, { category: 'bills', expenses: 0 })], '2026-12-01', TODAY, CATEGORIES)
    expect(r.rows.map((x) => [x.id, x.percent])).toEqual([
      ['food', 100],
      ['bills', null],
    ])
    expect(shareText(r.rows[1]!)).toBe('—')
    expect(r.totalPaise).toBe(25_000)
  })

  it('largest remainders: whole percentages that add up to 100', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 10_000_000 }), { minLength: 1, maxLength: 12 }), (parts) => {
        const whole = parts.reduce((s, x) => s + x, 0)
        const pcts = largestRemainder(parts, whole)
        expect(pcts.reduce((s, x) => s + x, 0)).toBe(100)
        pcts.forEach((pct, i) => expect(Math.abs(pct - (parts[i]! * 100) / whole)).toBeLessThan(1))
      }),
    )
  })
})

describe('trends', () => {
  it('this month against the same days of last month, once there is a last month to compare', () => {
    const lines = [line('2026-11-02', 10_000), line('2026-11-20', 50_000), line('2026-12-03', 30_000), line('2026-12-11', 5_000)]
    const m = monthComparison(lines, TODAY, 1, '2026-11-01')
    expect(m.thisMonth).toEqual({ from: '2026-12-01', to: TODAY, paise: 35_000 })
    expect(m.sameDaysLastMonth).toEqual({ from: '2026-11-01', to: '2026-11-11', paise: 10_000 })
    expect(m.lastMonth).toEqual({ from: '2026-11-01', to: '2026-11-30', paise: 60_000 })
    expect(m.change).toEqual({ currentPaise: 35_000, previousPaise: 10_000, deltaPaise: 25_000, percent: 250 })
    expect(m.cumulative.current.slice(0, 3)).toEqual([0, 0, 30_000])
    expect(m.cumulative.current[10]).toBe(35_000)
    expect(m.cumulative.current[11]).toBeNull()
    expect(m.cumulative.previous[29]).toBe(60_000)
    expect(m.cumulative.previous[30]).toBeNull()
    expect(m.cumulative.titles[0]).toBe('Day 1 (1 Dec · 1 Nov)')
    // Records starting after 1 Nov: no comparison.
    expect(monthComparison(lines, TODAY, 1, '2026-11-02').change).toBeNull()
  })

  it('the same days of a shorter month stop at its end', () => {
    const m = monthComparison([], '2026-03-31', 1, '2026-01-01')
    expect(m.sameDaysLastMonth).toMatchObject({ from: '2026-02-01', to: '2026-02-28' })
  })

  it('twelve weeks, this one so far', () => {
    const weeks = weeklyTrend([line('2026-12-08', 4_000), line('2026-09-21', 1_000)], TODAY)
    expect(weeks).toHaveLength(12)
    expect(weeks[0]).toMatchObject({ from: '2026-09-21', totalPaise: 1_000, soFar: false })
    expect(weeks[11]).toMatchObject({ from: '2026-12-07', to: TODAY, totalPaise: 4_000, soFar: true })
  })

  it('the days of the week, only with two of each recorded', () => {
    const lines = [line('2026-11-30', 7_000), line('2026-12-07', 3_000), line('2026-12-05', 1_000, { source: 'group', groupId: 'g' })]
    const p = weekdayPattern(lines, '2026-11-12', TODAY, '2026-11-01')
    expect(p.enough).toBe(true)
    expect(p.days[0]).toMatchObject({ weekday: 'Mon', count: 4, personalPaise: 2_500, averagePaise: 2_500 })
    expect(p.days[5]).toMatchObject({ weekday: 'Sat', count: 4, groupPaise: 300 })
    expect(p.busiest).toEqual({ name: 'Mondays', averagePaise: 2_500 })
    // Only a week recorded: not enough.
    expect(weekdayPattern(lines, '2026-11-12', TODAY, '2026-12-05').enough).toBe(false)
    expect(weekdayPattern([], '2026-11-12', TODAY, null)).toMatchObject({ enough: false, busiest: null })
  })

  it('what changed: real moves only, the biggest first', () => {
    const lines = [
      line('2026-11-03', 20_000),
      line('2026-12-03', 50_000),
      line('2026-11-04', 40_000, { category: 'travel' }),
      line('2026-11-05', 10_000, { category: 'bills' }),
      line('2026-12-05', 10_500, { category: 'bills' }),
      line('2026-12-06', 15_000, { category: 'shopping' }),
      line('2026-11-25', 99_000, { category: 'shopping' }),
    ]
    const c = categoryChanges(lines, TODAY, 1, CATEGORIES, '2026-11-01')
    expect(c.enough).toBe(true)
    expect(c.up.map((x) => [x.id, x.deltaPaise])).toEqual([
      ['food', 30_000],
      ['shopping', 15_000],
    ])
    expect(c.down.map((x) => [x.id, x.previousPaise, x.currentPaise])).toEqual([['travel', 40_000, 0]])
    expect(categoryChanges(lines, TODAY, 1, CATEGORIES, '2026-11-02')).toEqual({ enough: false, up: [], down: [] })
  })
})

describe('groups', () => {
  const data = insights({
    groups: [
      { id: 'goa', name: 'Goa Trip', emoji: '🏖️', theme: 'peach', archived: false, active: true },
      { id: 'flat', name: 'Old flat', emoji: '🏠', theme: 'mint', archived: false, active: false },
      { id: 'quiet', name: 'Quiet', emoji: '🌙', theme: 'sky', archived: true, active: true },
    ],
    groupDays: [
      { groupId: 'goa', on: '2026-12-01', totalPaise: 90_000, paidPaise: 90_000 },
      { groupId: 'goa', on: '2026-12-08', totalPaise: 60_000, paidPaise: 0 },
      { groupId: 'flat', on: '2026-12-02', totalPaise: null, paidPaise: 20_000 },
      { groupId: 'goa', on: '2026-10-01', totalPaise: 10_000, paidPaise: 0 },
    ],
    lines: [
      line('2026-12-01', 45_000, { source: 'group', groupId: 'goa' }),
      line('2026-12-08', 30_000, { source: 'group', groupId: 'goa', category: 'travel' }),
      line('2026-12-02', 10_000, { source: 'group', groupId: 'flat' }),
    ],
  })

  it('totals each group, your share of it and what you paid', () => {
    const g = groupBreakdown(data, { from: '2026-11-30', to: TODAY, bucket: 'week' }, 1, TODAY)
    expect(g.rows.map((r) => [r.id, r.totalPaise, r.sharePaise, r.paidPaise, r.sharePercent])).toEqual([
      ['goa', 150_000, 75_000, 90_000, 50],
      ['flat', null, 10_000, 20_000, null],
    ])
    expect(g).toMatchObject({ totalPaise: 150_000, sharePaise: 85_000, paidPaise: 110_000 })
    expect(g.rows[0]!.buckets!.map((b) => b.paise)).toEqual([90_000, 60_000])
    expect(g.rows[1]!.buckets).toBeNull()
  })
})

describe('merchants', () => {
  it('ranks where you spend most, named as you last wrote them', () => {
    const data = insights({
      merchantNames: { toit: 'Toit', 'third wave': 'Third Wave', uber: 'Uber' },
      lines: [
        line('2026-12-01', 30_000, { merchant: 'toit' }),
        line('2026-12-02', 20_000, { merchant: 'toit', source: 'group', groupId: 'g' }),
        line('2026-12-03', 2_000, { merchant: 'third wave', expenses: 2 }),
        line('2026-12-04', 48_000),
        line('2026-12-05', -1_000, { merchant: 'uber', expenses: 0 }),
      ],
    })
    const m = topMerchants(data, '2026-12-01', TODAY)
    expect(m.rows.map((r) => [r.name, r.paise, r.personalPaise, r.groupPaise, r.expenses, r.percent])).toEqual([
      ['Toit', 50_000, 30_000, 20_000, 2, 50],
      ['Third Wave', 2_000, 2_000, 0, 2, 2],
    ])
    expect(m).toMatchObject({ totalPaise: 99_000, withoutMerchantPaise: 48_000, merchantCount: 2 })
    expect(topMerchants(data, '2026-12-01', TODAY, 1).rows).toHaveLength(1)
  })
})

describe('budgets and savings', () => {
  it('each monthly and weekly budget, period by period since it was made, at today’s amount', () => {
    const data = insights({
      lines: [line('2026-10-10', 300_000), line('2026-11-10', 600_000), line('2026-12-10', 100_000), line('2026-12-09', 50_000, { category: 'travel' })],
      budgets: [
        { id: 'all', category: null, period: 'month', amountPaise: 500_000, name: null, startsOn: null, endsOn: null, createdOn: '2026-10-20' },
        { id: 'food', category: 'food', period: 'week', amountPaise: 100_000, name: null, startsOn: null, endsOn: null, createdOn: '2026-12-01' },
        { id: 'trip', category: null, period: 'custom', amountPaise: 1, name: 'Trip', startsOn: '2026-12-01', endsOn: '2026-12-31', createdOn: '2026-12-01' },
      ],
    })
    const [all, food, ...rest] = budgetPerformance(data, TODAY, 1)
    expect(rest).toEqual([])
    expect(all!.title).toBe('Everything')
    expect(all!.periods.map((x) => [x.from, x.spentPaise, x.within, x.current])).toEqual([
      ['2026-10-01', 300_000, true, false],
      ['2026-11-01', 600_000, false, false],
      ['2026-12-01', 150_000, true, true],
    ])
    expect(all).toMatchObject({ kept: 1, finished: 2 })
    expect(food!.periods.map((x) => [x.from, x.spentPaise, x.current])).toEqual([
      ['2026-11-30', 0, false],
      ['2026-12-07', 100_000, true],
    ])
  })

  it('savings set aside each month, less what you used, never below nothing', () => {
    const savings = {
      targetPaise: 500_000,
      plannedPaise: null,
      reservedBeforePaise: 100_000,
      moves: [
        { on: '2026-11-05', kind: 'reserve' as const, amountPaise: 300_000 },
        { on: '2026-11-20', kind: 'release' as const, amountPaise: 50_000 },
        { on: '2026-12-02', kind: 'release' as const, amountPaise: 80_000 },
        { on: '2026-12-03', kind: 'moved_out' as const, amountPaise: 10_000 },
      ],
    }
    const months = savingsByMonth(savings, TODAY, 1)
    expect(months).toHaveLength(6)
    expect(months.slice(-2).map((m) => [m.label, m.setAsidePaise, m.current])).toEqual([
      ['Nov', 250_000, false],
      ['Dec', 0, true],
    ])
    expect(reservedOn(savings, '2026-11-04')).toBe(100_000)
    expect(reservedOn(savings, '2026-11-30')).toBe(350_000)
    expect(reservedOn(savings, TODAY)).toBe(260_000)
  })

  it('available balance each day, and what of it isn’t set aside', () => {
    const data = insights({
      balance: [
        { on: '2026-12-01', availablePaise: 1_000_000 },
        { on: '2026-12-02', availablePaise: 900_000 },
      ],
      savings: { targetPaise: 0, plannedPaise: null, reservedBeforePaise: 0, moves: [{ on: '2026-12-02', kind: 'reserve', amountPaise: 200_000 }] },
    })
    expect(balanceSeries(data, '2026-12-01', TODAY)).toEqual([
      { on: '2026-12-01', availablePaise: 1_000_000, notSetAsidePaise: 1_000_000 },
      { on: '2026-12-02', availablePaise: 900_000, notSetAsidePaise: 700_000 },
    ])
  })

  it('knows when you started recording anything', () => {
    expect(startedOn(insights())).toBeNull()
    expect(startedOn(insights({ firstOn: '2026-11-03', checkins: [{ asOf: '2026-10-01', balancePaise: 1 }] }))).toBe('2026-10-01')
    expect(startedOn(insights({ savings: { targetPaise: 0, plannedPaise: null, reservedBeforePaise: 5, moves: [] } }))).toBe('2026-06-01')
  })
})

describe('chart axes', () => {
  it('amounts in full under ₹10,000, then in thousands, lakhs and crores', () => {
    expect(niceTicks(0, 950_000)).toEqual([0, 250_000, 500_000, 750_000, 1_000_000])
    expect(compactTicks([0, 500_000])).toBe(false)
    expect(compactTicks([0, 1_000_000])).toBe(true)
    expect(axisAmount(250_000, false)).toBe('₹2,500')
    expect([axisAmount(1_500_000, true), axisAmount(15_000_000, true), axisAmount(2_000_000_000, true), axisAmount(-250_000, true)]).toEqual(['₹15K', '₹1.5L', '₹2Cr', '−₹2.5K'])
  })

  it('ticks start at zero and cover every value', () => {
    fc.assert(
      fc.property(fc.integer({ min: -10_000_000, max: 0 }), fc.integer({ min: 0, max: 1_000_000_000 }), (lo, hi) => {
        const t = niceTicks(lo, hi)
        expect(t).toContain(0)
        expect(t[0]!).toBeLessThanOrEqual(lo)
        expect(t.at(-1)!).toBeGreaterThanOrEqual(hi)
        expect(t.length).toBeLessThanOrEqual(12)
      }),
    )
    expect(niceTicks(0, 0)).toEqual([0, 10_000])
  })

  it('thins labels to fit', () => {
    expect(labelStep(30, 600, 40)).toBe(3)
    expect(labelStep(7, 600, 30)).toBe(1)
    expect(labelStep(1, 10, 40)).toBe(1)
  })
})

describe('the dashboard’s spending', () => {
  it('this month by category, and this week and month against the same days before', () => {
    const d = dashboardSpending({
      today: TODAY,
      monthStartDay: 1,
      firstOn: '2026-10-01',
      categories: CATEGORIES,
      lines: [line('2026-12-08', 20_000), line('2026-12-01', 5_000, { category: 'travel' }), line('2026-11-30', 7_000), line('2026-11-05', 4_000), line('2026-11-25', 9_000)],
    })
    expect(d.categories).toEqual([
      { category: 'Food', emoji: '🍜', paise: 20_000 },
      { category: 'Travel', emoji: '🛺', paise: 5_000 },
    ])
    expect(d.weekly).toEqual([
      { label: 'So far', paise: 20_000 },
      { label: 'Same days last week', paise: 12_000 },
    ])
    expect(d.monthly).toEqual([
      { label: 'So far', paise: 25_000 },
      { label: 'Same days last month', paise: 4_000 },
      { label: 'All of last month', paise: 20_000 },
    ])
  })

  it('nothing spent: empty, and no comparison without history', () => {
    expect(dashboardSpending({ today: TODAY, monthStartDay: 1, firstOn: null, categories: CATEGORIES, lines: [] })).toEqual({ categories: [], weekly: [], monthly: [] })
    const d = dashboardSpending({ today: TODAY, monthStartDay: 1, firstOn: '2026-12-08', categories: CATEGORIES, lines: [line('2026-12-08', 20_000)] })
    expect(d.weekly).toEqual([{ label: 'So far', paise: 20_000 }])
    expect(d.monthly).toEqual([{ label: 'So far', paise: 20_000 }])
  })
})
