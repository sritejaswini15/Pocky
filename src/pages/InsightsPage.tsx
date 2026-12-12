import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { BarChart, type BarDatum } from '../components/charts/BarChart'
import { Legend, type ChartSeries } from '../components/charts/ChartParts'
import { LineChart } from '../components/charts/LineChart'
import { RankedBars } from '../components/charts/RankedBars'
import { FieldError, inputClass, labelClass } from '../components/expenses/fields'
import { Meter, moneySetupPath } from '../components/money/MoneyParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Button, cx } from '../components/ui'
import { insightsSource } from '../data/insights'
import { moneyOverviewSource } from '../data/money'
import { useSource, type Resource } from '../data/source'
import { localDateInput } from '../lib/expenses'
import {
  averagePaise,
  budgetPerformance,
  canGoLater,
  categoryBreakdown,
  categoryChanges,
  changeText,
  compareSpending,
  dayRange,
  daysRecorded,
  groupBreakdown,
  hasHistory,
  monthComparison,
  percentText,
  previousRange,
  readReportParams,
  REPORT_VIEWS,
  reportFetchWindow,
  reportRange,
  reportSearch,
  savingsByMonth,
  shareText,
  shiftedParams,
  shortDay,
  spendingBuckets,
  spendTotals,
  startedOn,
  topMerchants,
  trendFetchWindow,
  balanceSeries,
  validateCustomRange,
  weekdayPattern,
  weeklyTrend,
  type BudgetPerformance,
  type CustomRangeErrors,
  type Insights,
  type ReportParams,
  type ReportRange,
  type SpendBucket,
} from '../lib/insights'
import { formatPaise } from '../lib/money'
import { budgetPeriodLabel, budgetTitle, percentOf, type MoneyOverview } from '../lib/moneyPlan'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Insights (/app/insights, Phase 10): what you spend, where and when, worked out by the database
 * (get_insights, get_money_overview) from what you've recorded. Trends, budgets and savings are as
 * of today; the reports below cover the period you pick (daily, weekly, monthly or your own
 * dates), kept in the address so it can be shared and survives a reload.
 */

const OWN: ChartSeries = { key: 'own', name: 'Your own', color: 'var(--viz-1)' }
const GROUP: ChartSeries = { key: 'group', name: 'Your share in groups', color: 'var(--viz-2)' }

export function InsightsPage() {
  usePageTitle('Insights')
  const [today] = useState(() => localDateInput())
  const [search, setSearch] = useSearchParams()
  const params = readReportParams(search)

  const trendsSource = useMemo(() => insightsSource(trendFetchWindow(today), today), [today])
  const trends = useSource(trendsSource)
  const overview = useSource(moneyOverviewSource)
  const report = useSource(insightsSource(reportFetchWindow(params, today), today))
  const held = useHeld(report, params)

  const go = (next: ReportParams) => setSearch(reportSearch(next))

  return (
    <>
      <PageHeader kicker="Know your money" title="Insights" />
      {trends.status === 'loading' && <PageSkeleton />}
      {trends.status === 'error' && (
        <SectionCard id="insights-problem" title="Your insights">
          <SectionError message={trends.message} onRetry={trends.retry} />
        </SectionCard>
      )}
      {trends.status === 'ready' &&
        (nothingRecorded(trends.data) ? (
          <SectionCard id="insights-empty" title="Your insights">
            <EmptyState
              emoji="📊"
              title="Nothing to show yet"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link to="/app/expenses/personal/new" className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
                    Add an expense
                  </Link>
                  <Link to="/app/budgets" className="inline-flex min-h-11 items-center rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
                    Set up budgets
                  </Link>
                </div>
              }
            >
              Insights are worked out from what you record: your expenses, your share in groups, your balance and your savings. Record some and they'll appear here.
            </EmptyState>
          </SectionCard>
        ) : (
          <div className="grid gap-[18px]">
            <h2 className="sr-only">Trends</h2>
            <div className="grid gap-[18px] lg:grid-cols-2">
              <MonthCard data={trends.data} />
              <WeeklyCard data={trends.data} />
            </div>
            <ChangesCard data={trends.data} />
            <div className="grid gap-[18px] lg:grid-cols-2">
              <BudgetsCard data={trends.data} overview={overview} />
              <SavingsCard data={trends.data} overview={overview} />
            </div>
            <Reports params={params} today={today} report={report} held={held} trends={trends.data} onChange={go} />
          </div>
        ))}
    </>
  )
}

/** Nothing recorded at all: no spending, balance, savings or budgets. */
function nothingRecorded(d: Insights): boolean {
  return d.firstOn === null && d.balance.length === 0 && d.checkins.length === 0 && d.budgets.length === 0 && d.savings.moves.length === 0 && d.savings.reservedBeforePaise === 0
}

/**
 * The last report shown, with the period it's for, kept (dimmed) while the next period loads, so
 * the page doesn't jump, and never drawn with another period's dates.
 */
function useHeld<T, P>(resource: Resource<T>, params: P): { data: T; params: P } | null {
  const [held, setHeld] = useState<{ data: T; params: P } | null>(null)
  if (resource.status === 'ready') {
    if (resource.data === held?.data) return held
    const next = { data: resource.data, params }
    setHeld(next)
    return next
  }
  return resource.status === 'loading' ? held : null
}

function PageSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-[18px]">
      <span role="status" className="sr-only">
        Loading your insights
      </span>
      <div className="grid gap-[18px] lg:grid-cols-2">
        <Skeleton className="h-64 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
      <Skeleton className="h-40 rounded-2xl" />
    </div>
  )
}

/* ---------- Small pieces ---------- */

function Stat({ label, value, detail, testId }: { label: string; value: string; detail?: ReactNode; testId?: string }) {
  return (
    <div className="min-w-0">
      <p className="m-0 text-[13px] text-mute">{label}</p>
      <p className="m-0 text-xl font-extrabold tabular-nums" data-testid={testId}>
        {value}
      </p>
      {detail && <p className="m-0 text-[13px] text-mute">{detail}</p>}
    </div>
  )
}

/** A short line that says why a chart isn't shown, rather than drawing one that would mislead. */
function NotEnough({ children }: { children: ReactNode }) {
  return <p className="m-0 rounded-xl bg-chip px-3 py-2.5 text-sm text-mute">{children}</p>
}

/** The buckets as bars: your own and your share in groups (only your own when there's no group spending). */
function spendBars(buckets: SpendBucket[], firstOn: string | null): { data: BarDatum[]; series: ChartSeries[] } {
  const withGroups = buckets.some((b) => b.groupPaise !== 0)
  return {
    series: withGroups ? [OWN, GROUP] : [OWN],
    data: buckets.map((b) => {
      const before = firstOn === null || b.to < firstOn
      return {
        key: b.from,
        label: b.label,
        title: b.title,
        values: before ? null : withGroups ? [b.personalPaise, b.groupPaise] : [b.personalPaise],
        partial: b.partial,
        note: before ? 'Before your first record' : b.soFar ? 'So far' : b.partial ? 'Only the days in this report' : null,
      }
    }),
  }
}

function SeriesLegend({ series }: { series: ChartSeries[] }) {
  if (series.length < 2) return null
  return <Legend className="mb-2" items={series.map((s) => ({ ...s, kind: 'bar' as const }))} />
}

/* ---------- This month against last month ---------- */

function MonthCard({ data }: { data: Insights }) {
  const m = monthComparison(data.lines, data.today, data.monthStartDay, data.firstOn)
  const empty = m.thisMonth.paise === 0 && m.lastMonth.paise === 0
  return (
    <SectionCard id="month-trend" title="This month" subtitle={`${dayRange(m.thisMonth.from, m.thisMonth.to, data.today)}, against last month`}>
      <div className="mb-3 grid grid-cols-2 gap-3">
        <Stat label="Spent so far" value={formatPaise(m.thisMonth.paise)} testId="month-so-far" />
        {m.change ? (
          <Stat
            label="Same days last month"
            value={formatPaise(m.sameDaysLastMonth.paise)}
            detail={`All of last month: ${formatPaise(m.lastMonth.paise)}`}
          />
        ) : null}
      </div>
      {m.change ? (
        <p className="mt-0 mb-3 text-sm" data-testid="month-change">
          {m.change.deltaPaise === 0 ? (
            <>The same as the same days last month.</>
          ) : (
            <>
              <b>{changeText(m.change.deltaPaise)}</b> the same days last month
              {m.change.percent !== null && <span className="text-mute"> ({percentText(m.change.percent)})</span>}.
            </>
          )}
        </p>
      ) : (
        <NotEnough>
          {data.firstOn
            ? `Your records start on ${shortDay(data.firstOn, data.today)}, so there's no full last month to compare with yet.`
            : 'Nothing recorded yet to compare.'}
        </NotEnough>
      )}
      {!empty && (
        <div className="mt-3">
          <Legend
            className="mb-2"
            items={[
              { key: 'now', name: 'This month', color: 'var(--viz-1)', kind: 'line' },
              ...(m.change ? [{ key: 'last', name: 'Last month', color: 'var(--viz-muted)', kind: 'line' as const }] : []),
            ]}
          />
          <LineChart
            label="Spending added up day by day, this month and last month"
            labels={m.cumulative.labels.map((_, i) => String(i + 1))}
            titles={m.cumulative.titles}
            firstColumn="Day of the month"
            series={[
              ...(m.change ? [{ key: 'last', name: 'Last month', color: 'var(--viz-muted)', values: m.cumulative.previous, muted: true }] : []),
              { key: 'now', name: 'This month', color: 'var(--viz-1)', values: m.cumulative.current },
            ]}
            height={180}
          />
          <p className="m-0 mt-1 text-[12px] text-mute">Running totals, by day of the month.</p>
        </div>
      )}
    </SectionCard>
  )
}

/* ---------- Weekly trend ---------- */

function WeeklyCard({ data }: { data: Insights }) {
  const weeks = weeklyTrend(data.lines, data.today)
  const { data: bars, series } = spendBars(weeks, data.firstOn)
  const full = weeks.filter((w) => !w.soFar && data.firstOn !== null && w.from >= data.firstOn)
  const average = full.length ? averagePaise(full.reduce((s, w) => s + w.totalPaise, 0), full.length) : null
  const thisWeek = weeks.at(-1)!
  return (
    <SectionCard id="weekly-trend" title="Week by week" subtitle="The last 12 weeks, Monday to Sunday">
      {data.firstOn === null ? (
        <EmptyState compact emoji="📅" title="No spending recorded yet" />
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Stat label="This week so far" value={formatPaise(thisWeek.totalPaise)} testId="week-so-far" />
            {average !== null ? (
              <Stat label="A full week, on average" value={formatPaise(average)} detail={`Over ${full.length} ${full.length === 1 ? 'week' : 'weeks'}`} />
            ) : (
              <Stat label="A full week, on average" value="—" detail="Once you've a full week recorded" />
            )}
          </div>
          <SeriesLegend series={series} />
          <BarChart label="Spending each week, the last 12 weeks" data={bars} series={series} height={180} />
        </>
      )}
    </SectionCard>
  )
}

/* ---------- Changes in your habits ---------- */

function ChangesCard({ data }: { data: Insights }) {
  const c = categoryChanges(data.lines, data.today, data.monthStartDay, data.categories, data.firstOn)
  const empty = c.up.length === 0 && c.down.length === 0
  return (
    <SectionCard id="habits" title="What's changed" subtitle="This month so far, by category, against the same days last month">
      {!c.enough ? (
        <NotEnough>Once you've recorded a full month, this shows where you're spending more, or less, than before.</NotEnough>
      ) : empty ? (
        <NotEnough>No big changes: your spending in each category is much like the same days last month.</NotEnough>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {[
            { title: 'Spending more on', rows: c.up },
            { title: 'Spending less on', rows: c.down },
          ].map((group) => (
            <div key={group.title}>
              <h3 className="mb-1.5 text-[15px]">{group.title}</h3>
              {group.rows.length === 0 ? (
                <p className="m-0 text-sm text-mute">Nothing.</p>
              ) : (
                <ul className="m-0 grid list-none gap-1.5 p-0 text-sm" aria-label={group.title}>
                  {group.rows.map((r) => (
                    <li key={r.id} className="flex items-baseline justify-between gap-3 rounded-xl border border-line bg-bg px-3 py-2">
                      <span className="min-w-0">
                        <b>
                          <span aria-hidden="true">{r.emoji} </span>
                          {r.name}
                        </b>
                        <span className="block text-[13px] text-mute">
                          {formatPaise(r.previousPaise)} → {formatPaise(r.currentPaise)}
                        </span>
                      </span>
                      <b className="shrink-0 tabular-nums">
                        {r.deltaPaise > 0 ? '+' : '−'}
                        {formatPaise(Math.abs(r.deltaPaise))}
                      </b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </SectionCard>
  )
}

/* ---------- Budgets ---------- */

function OverviewBody({ overview, children }: { overview: Resource<MoneyOverview> & { retry: () => void }; children: (o: MoneyOverview) => ReactNode }) {
  if (overview.status === 'loading') {
    return (
      <div aria-busy="true" className="grid gap-2">
        <Skeleton className="h-12" />
        <Skeleton className="h-12" />
      </div>
    )
  }
  if (overview.status === 'error') return <SectionError message={overview.message} onRetry={overview.retry} />
  if (overview.status !== 'ready') return null
  return <>{children(overview.data)}</>
}

function BudgetsCard({ data, overview }: { data: Insights; overview: Resource<MoneyOverview> & { retry: () => void } }) {
  const performance = new Map(budgetPerformance(data, data.today, data.monthStartDay).map((p) => [p.id, p]))
  return (
    <SectionCard
      id="budget-use"
      title="Budgets"
      subtitle="How much of each you've used, and how you've done before"
      action={
        <Link to="/app/budgets" className="inline-flex min-h-9 items-center text-sm font-bold underline underline-offset-2">
          Manage
        </Link>
      }
    >
      <OverviewBody overview={overview}>
        {(o) => {
          const current = o.budgets.filter((b) => b.state === 'current')
          if (o.budgets.length === 0) {
            return (
              <EmptyState compact emoji="🎯" title="No budgets yet">
                Set a budget for everything you spend, or for a category, and see how you keep to it here.
              </EmptyState>
            )
          }
          return (
            <ul className="m-0 grid list-none gap-2 p-0" aria-label="Budget use">
              {(current.length ? current : o.budgets).map((b) => {
                const title = budgetTitle(b, o.categories)
                const p = performance.get(b.id)
                const left = b.amountPaise - b.spentPaise
                return (
                  <li key={b.id} className="grid gap-1.5 rounded-xl border border-line bg-bg px-3 py-2.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0">
                        <b className="block truncate">{title}</b>
                        <span className="block text-[13px] text-mute">{budgetPeriodLabel(b, o.today)}</span>
                      </span>
                      <b className="shrink-0 tabular-nums">{percentOf(b.spentPaise, b.amountPaise)}%</b>
                    </div>
                    <Meter label={`${title}: budget used`} value={b.spentPaise} max={b.amountPaise} tone={b.level} />
                    <p className="m-0 flex flex-wrap justify-between gap-x-3 text-[13px]">
                      <span>
                        <b className="tabular-nums">{formatPaise(b.spentPaise)}</b> <span className="text-mute">of {formatPaise(b.amountPaise)}</span>
                      </span>
                      <span className={cx('font-bold', left < 0 ? 'text-badi' : 'text-mute')}>
                        {left < 0 ? `${formatPaise(-left)} over` : left === 0 ? 'Used up' : `${formatPaise(left)} left`}
                      </span>
                    </p>
                    {p && <PastPeriods performance={p} />}
                  </li>
                )
              })}
            </ul>
          )
        }}
      </OverviewBody>
    </SectionCard>
  )
}

/** How a budget went in the months (or weeks) before this one, since it was made. */
function PastPeriods({ performance: p }: { performance: BudgetPerformance }) {
  const past = p.periods.filter((x) => !x.current)
  const unit = p.period === 'week' ? 'week' : 'month'
  if (past.length === 0) return <p className="m-0 text-[12px] text-mute">New this {unit}: nothing to look back on yet.</p>
  return (
    <div className="grid gap-1">
      <p className="m-0 text-[12px] text-mute" data-testid="budget-kept">
        Kept to it {p.kept} of the last {p.finished} {p.finished === 1 ? unit : `${unit}s`}, at today's amount.
      </p>
      <ul className="m-0 flex list-none flex-wrap gap-1 p-0" aria-label={`${p.title}: past ${unit}s`}>
        {past.map((x) => (
          <li key={x.from} className={cx('rounded-full px-2 py-0.5 text-[12px] font-bold tabular-nums', x.within ? 'bg-good text-goodi' : 'bg-bad text-badi')}>
            <span aria-hidden="true">{x.within ? '✓' : '✕'} </span>
            {x.label} {formatPaise(x.spentPaise)}
            <span className="sr-only">{x.within ? ', within the budget' : ', over the budget'}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/* ---------- Savings ---------- */

function SavingsCard({ data, overview }: { data: Insights; overview: Resource<MoneyOverview> & { retry: () => void } }) {
  const months = savingsByMonth(data.savings, data.today, data.monthStartDay)
  const started = startedOn(data)
  const anySaved = data.savings.moves.length > 0 || data.savings.reservedBeforePaise !== 0
  return (
    <SectionCard id="savings-insights" title="Savings" subtitle="Your target, what you've set aside, and month by month">
      <OverviewBody overview={overview}>
        {(o) => {
          const s = o.savings
          return (
            <div className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <Stat
                  label="Set aside this month"
                  value={formatPaise(s.thisMonthPaise)}
                  detail={s.targetPaise > 0 ? `of your ${formatPaise(s.targetPaise)} target` : 'No monthly target set'}
                  testId="savings-month"
                />
                <Stat label="Set aside now" value={formatPaise(s.reservedPaise)} detail="In your balance, not to spend" testId="savings-now" />
              </div>
              {s.targetPaise > 0 ? (
                <div className="grid gap-1">
                  <Meter label="Progress to your savings target" value={s.thisMonthPaise} max={s.targetPaise} />
                  <span className="text-[13px] text-mute">
                    {s.thisMonthPaise >= s.targetPaise ? '🎉 Target reached this month.' : `${formatPaise(s.targetPaise - s.thisMonthPaise)} to go this month.`}
                  </span>
                </div>
              ) : (
                <Link to={moneySetupPath} className="text-[13px] font-bold underline underline-offset-2">
                  Set a monthly savings target
                </Link>
              )}
              {anySaved ? (
                <div>
                  <h3 className="mb-1 text-[15px]">Set aside each month</h3>
                  <BarChart
                    label="Savings set aside each month, the last 6 months"
                    series={[{ key: 'saved', name: 'Set aside', color: 'var(--viz-1)' }]}
                    data={months.map((m) => {
                      const before = started === null || m.to < started
                      return {
                        key: m.from,
                        label: m.label,
                        title: `${m.title}${m.current ? ' (so far)' : ''}`,
                        values: before ? null : [m.setAsidePaise],
                        partial: m.current,
                        note: before ? 'Before your first record' : m.current ? 'So far' : null,
                      }
                    })}
                    reference={s.targetPaise > 0 ? { value: s.targetPaise, label: `Target ${formatPaise(s.targetPaise)}` } : null}
                    height={160}
                  />
                </div>
              ) : (
                <NotEnough>Nothing set aside yet. When you set money aside on the Budgets page, each month's shows here.</NotEnough>
              )}
            </div>
          )
        }}
      </OverviewBody>
    </SectionCard>
  )
}

/* ---------- Reports: the period you pick ---------- */

function Reports({
  params,
  today,
  report,
  held,
  trends,
  onChange,
}: {
  params: ReportParams
  today: string
  report: Resource<Insights> & { retry: () => void }
  held: { data: Insights; params: ReportParams } | null
  trends: Insights
  onChange: (p: ReportParams) => void
}) {
  const data = held?.data ?? null
  // The period picked (what the filters show), and the one the report on screen is for.
  const range = reportRange(params, today, (data ?? trends).monthStartDay)
  const shown = held ? reportRange(held.params, today, held.data.monthStartDay) : range
  const stale = report.status === 'loading' && data !== null
  return (
    <section aria-labelledby="reports-title" className="grid gap-[18px]">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="reports-title" className="text-[22px]">
            Reports
          </h2>
          <p className="m-0 text-sm text-mute" data-testid="report-range">
            {dayRange(range.from, range.to, today)}
          </p>
        </div>
      </div>
      <ReportFilters params={params} range={range} today={today} onChange={onChange} />
      {report.status === 'error' ? (
        <SectionCard id="report-problem" title="Spending report">
          <SectionError message={report.message} onRetry={report.retry} />
        </SectionCard>
      ) : !data ? (
        <div aria-busy="true" className="grid gap-[18px]">
          <span role="status" className="sr-only">
            Loading the report
          </span>
          <Skeleton className="h-72 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      ) : (
        <div aria-busy={stale || undefined} className={cx('grid gap-[18px] transition-opacity', stale && 'opacity-60')}>
          {stale && (
            <span role="status" className="sr-only">
              Loading the report
            </span>
          )}
          <SpendingReport data={data} range={shown} />
          <div className="grid gap-[18px] lg:grid-cols-2">
            <CategoriesCard data={data} range={shown} />
            <WeekdayCard data={data} range={shown} />
          </div>
          <GroupsCard data={data} range={shown} />
          <div className="grid gap-[18px] lg:grid-cols-2">
            <MerchantsCard data={data} range={shown} />
            <BalanceCard data={data} range={shown} />
          </div>
        </div>
      )}
    </section>
  )
}

function ReportFilters({ params, range, today, onChange }: { params: ReportParams; range: ReportRange; today: string; onChange: (p: ReportParams) => void }) {
  return (
    <div className="grid gap-2 rounded-2xl border border-line bg-panel p-3 shadow-soft">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Report period" className="inline-flex rounded-xl border border-line bg-chip p-0.5">
          {REPORT_VIEWS.map((v) => {
            const on = params.view === v.value
            return (
              <button
                key={v.value}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  onChange(
                    v.value === 'custom'
                      ? { view: 'custom', end: null, from: range.from, to: range.to }
                      : { view: v.value, end: null, from: null, to: null },
                  )
                }
                className={cx('min-h-10 rounded-[10px] px-3 text-sm font-extrabold', on ? 'bg-panel shadow-soft' : 'text-mute hover:text-ink')}
              >
                {v.label}
              </button>
            )
          })}
        </div>
        <div className="flex items-center gap-1">
          <Button variant="plain" className="min-h-10 px-3 text-sm" onClick={() => onChange(shiftedParams(range, -1, today))} disabled={range.from <= '2000-01-01'}>
            ← Earlier
          </Button>
          <Button variant="plain" className="min-h-10 px-3 text-sm" onClick={() => onChange(shiftedParams(range, 1, today))} disabled={!canGoLater(range, today)}>
            Later →
          </Button>
        </div>
      </div>
      {params.view === 'custom' && <CustomRangeForm key={`${range.from}:${range.to}`} range={range} today={today} onChange={onChange} />}
    </div>
  )
}

function CustomRangeForm({ range, today, onChange }: { range: ReportRange; today: string; onChange: (p: ReportParams) => void }) {
  const [from, setFrom] = useState(range.from)
  const [to, setTo] = useState(range.to)
  const [errors, setErrors] = useState<CustomRangeErrors>({})
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const r = validateCustomRange(from, to, today)
    if (!r.ok) {
      setErrors(r.errors)
      return
    }
    setErrors({})
    onChange({ view: 'custom', end: null, from: r.from, to: r.to })
  }
  return (
    <form onSubmit={submit} noValidate aria-label="Your own dates" className="flex flex-wrap items-start gap-2">
      <div className="grid min-w-36 flex-1 gap-1">
        <label htmlFor="report-from" className={labelClass}>
          From
        </label>
        <input
          id="report-from"
          type="date"
          value={from}
          max={today}
          onChange={(e) => setFrom(e.target.value)}
          aria-invalid={!!errors.from || undefined}
          aria-describedby={errors.from ? 'report-from-error' : undefined}
          className={inputClass}
        />
        <FieldError id="report-from-error">{errors.from}</FieldError>
      </div>
      <div className="grid min-w-36 flex-1 gap-1">
        <label htmlFor="report-to" className={labelClass}>
          To
        </label>
        <input
          id="report-to"
          type="date"
          value={to}
          max={today}
          onChange={(e) => setTo(e.target.value)}
          aria-invalid={!!errors.to || undefined}
          aria-describedby={errors.to ? 'report-to-error' : undefined}
          className={inputClass}
        />
        <FieldError id="report-to-error">{errors.to}</FieldError>
      </div>
      <Button type="submit" variant="pink" className="mt-[30px] min-h-11">
        Show
      </Button>
    </form>
  )
}

const BUCKET_WORDS = { day: 'day', week: 'week', month: 'month' } as const

function SpendingReport({ data, range }: { data: Insights; range: ReportRange }) {
  const today = data.today
  const totals = spendTotals(data.lines, range.from, range.to)
  const prev = previousRange(range)
  const before = spendTotals(data.lines, prev.from, prev.to)
  const change = hasHistory(data.firstOn, prev.from) ? compareSpending(totals.totalPaise, before.totalPaise) : null
  const buckets = spendingBuckets(data.lines, range, data.monthStartDay, today)
  const { data: bars, series } = spendBars(buckets, data.firstOn)
  const days = daysRecorded(range.from, range.to, data.firstOn)
  const nothing = totals.totalPaise === 0 && totals.expenses === 0
  return (
    <SectionCard id="spending-report" title="Spending" subtitle={`By ${BUCKET_WORDS[range.bucket]}, ${dayRange(range.from, range.to, today)}`}>
      <div className="mb-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Spent" value={formatPaise(totals.totalPaise)} detail={`${totals.expenses} ${totals.expenses === 1 ? 'expense' : 'expenses'}`} testId="report-total" />
        <Stat label="Your own" value={formatPaise(totals.personalPaise)} testId="report-own" />
        <Stat label="Your share in groups" value={formatPaise(totals.groupPaise)} testId="report-group" />
        <Stat
          label="A day, on average"
          value={days > 0 ? formatPaise(averagePaise(totals.totalPaise, days)) : '—'}
          detail={days > 0 ? `Over ${days} ${days === 1 ? 'day' : 'days'}` : 'No days recorded'}
          testId="report-average"
        />
      </div>
      {change ? (
        <p className="mt-0 mb-3 text-sm" data-testid="report-change">
          {change.deltaPaise === 0 ? (
            <>The same as the {prev.from === prev.to ? 'day' : 'period'} before ({dayRange(prev.from, prev.to, today)}).</>
          ) : (
            <>
              <b>{changeText(change.deltaPaise)}</b> the period before ({dayRange(prev.from, prev.to, today)}: {formatPaise(change.previousPaise)})
              {change.percent !== null && <span className="text-mute">, {percentText(change.percent)}</span>}.
            </>
          )}
        </p>
      ) : (
        <p className="mt-0 mb-3 text-sm text-mute" data-testid="report-change">
          {data.firstOn && data.firstOn <= range.to
            ? `No comparison with the period before: your records start on ${shortDay(data.firstOn, today)}.`
            : 'No comparison: nothing recorded before this period.'}
        </p>
      )}
      {nothing ? (
        <EmptyState compact emoji="🧾" title="Nothing spent in this period">
          Pick another period, or record an expense.
        </EmptyState>
      ) : (
        <>
          <SeriesLegend series={series} />
          <BarChart label={`Spending by ${BUCKET_WORDS[range.bucket]}, ${dayRange(range.from, range.to, today)}`} data={bars} series={series} />
        </>
      )}
    </SectionCard>
  )
}

function CategoriesCard({ data, range }: { data: Insights; range: ReportRange }) {
  const { rows, totalPaise, highest } = categoryBreakdown(data.lines, range.from, range.to, data.categories)
  const withGroups = rows.some((r) => r.groupPaise !== 0)
  return (
    <SectionCard id="categories" title="By category" subtitle="What you spent on, and its share of the total">
      {rows.length === 0 ? (
        <EmptyState compact emoji="🗂️" title="Nothing spent in this period" />
      ) : (
        <>
          {highest && (
            <p className="mt-0 mb-3 text-sm" data-testid="top-category">
              Most went on <b>{`${highest.emoji} ${highest.name}`}</b>: {formatPaise(highest.paise)}, {shareText(highest)} of {formatPaise(totalPaise)}.
            </p>
          )}
          {withGroups && <Legend className="mb-2" items={[OWN, GROUP].map((s) => ({ ...s, kind: 'bar' as const }))} />}
          <RankedBars
            label="Spending by category"
            highlight={highest?.id}
            colors={[OWN.color, GROUP.color]}
            rows={rows.map((r) => ({
              key: r.id,
              label: r.name,
              emoji: r.emoji,
              value: formatPaise(r.paise),
              detail: [
                shareText(r),
                `${r.expenses} ${r.expenses === 1 ? 'expense' : 'expenses'}`,
                withGroups && r.groupPaise !== 0 ? `${formatPaise(r.groupPaise)} in groups` : null,
                r.paise < 0 ? 'more refunded than spent' : null,
              ]
                .filter(Boolean)
                .join(' · '),
              parts: [r.personalPaise, r.groupPaise],
            }))}
          />
        </>
      )}
    </SectionCard>
  )
}

function WeekdayCard({ data, range }: { data: Insights; range: ReportRange }) {
  const p = weekdayPattern(data.lines, range.from, range.to, data.firstOn)
  const withGroups = p.days.some((d) => d.groupPaise !== 0)
  const series = withGroups ? [OWN, GROUP] : [OWN]
  return (
    <SectionCard id="weekdays" title="Day of the week" subtitle="What you spend on each day, on average">
      {!p.enough ? (
        <NotEnough>
          This needs at least two of every day of the week recorded in the period
          {data.firstOn ? ` (your records start on ${shortDay(data.firstOn, data.today)})` : ''}. Pick a longer period to see it.
        </NotEnough>
      ) : (
        <>
          {p.busiest && (
            <p className="mt-0 mb-3 text-sm" data-testid="busiest-day">
              You spend most on <b>{p.busiest.name}</b>: {formatPaise(p.busiest.averagePaise)} on average.
            </p>
          )}
          <SeriesLegend series={series} />
          <BarChart
            label="Average spending on each day of the week"
            series={series}
            height={170}
            data={p.days.map((d) => ({
              key: d.weekday,
              label: d.weekday,
              title: `${d.name} (${d.count} in the period)`,
              values: withGroups ? [d.personalPaise, d.groupPaise] : [d.personalPaise],
            }))}
          />
          <p className="m-0 mt-1 text-[12px] text-mute">Averages over {dayRange(p.from, p.to, data.today)}, days with no spending included.</p>
        </>
      )}
    </SectionCard>
  )
}

function GroupsCard({ data, range }: { data: Insights; range: ReportRange }) {
  const g = groupBreakdown(data, range, data.monthStartDay, data.today)
  const top = g.rows.filter((r) => r.buckets && (r.totalPaise ?? 0) > 0).slice(0, 4)
  return (
    <SectionCard id="group-spending" title="Groups" subtitle="What your groups spent, your share of it, and what you paid">
      {g.rows.length === 0 ? (
        <EmptyState compact emoji="👥" title="No group spending in this period">
          {data.groups.length === 0 ? 'Join or start a group to split expenses, and they show here.' : 'Pick another period to see your groups’ spending.'}
        </EmptyState>
      ) : (
        <div className="grid gap-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Stat label="Spent across your groups" value={formatPaise(g.totalPaise)} detail="Everyone's, in groups you're in" testId="groups-total" />
            <Stat
              label="Your share"
              value={formatPaise(g.sharePaise)}
              detail={g.totalPaise > 0 ? `${Math.round((Math.max(0, g.sharePaise) * 100) / g.totalPaise)}% of it` : undefined}
              testId="groups-share"
            />
            <Stat label="You paid" value={formatPaise(g.paidPaise)} detail="For everyone, before splitting" testId="groups-paid" />
          </div>
          <ul className="m-0 grid list-none gap-2 p-0" aria-label="Spending in each group">
            {g.rows.map((r) => (
              <li key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-xl border border-line bg-bg px-3 py-2.5 text-sm">
                <span className="min-w-0">
                  <b>
                    <span aria-hidden="true">{r.emoji} </span>
                    <Link to={`/app/groups/${r.id}`} className="underline-offset-2 hover:underline">
                      {r.name}
                    </Link>
                  </b>
                  {(r.archived || !r.active) && <span className="ml-1.5 text-[12px] text-mute">{!r.active ? 'You left' : 'Archived'}</span>}
                  <span className="block text-[13px] text-mute">
                    Your share {formatPaise(r.sharePaise)}
                    {r.sharePercent !== null && ` (${r.sharePercent}%)`} · You paid {formatPaise(r.paidPaise)}
                  </span>
                </span>
                <b className="tabular-nums">{r.totalPaise === null ? '—' : formatPaise(r.totalPaise)}</b>
              </li>
            ))}
          </ul>
          {top.length > 0 && (
            <div>
              <h3 className="mb-1 text-[15px]">
                Each group by {BUCKET_WORDS[range.bucket]}
                {g.rows.filter((r) => r.buckets && (r.totalPaise ?? 0) > 0).length > top.length && <span className="text-sm font-normal text-mute"> (the top {top.length})</span>}
              </h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {top.map((r) => (
                  <div key={r.id}>
                    <p className="m-0 mb-1 text-sm font-bold">
                      <span aria-hidden="true">{r.emoji} </span>
                      {r.name}
                    </p>
                    <BarChart
                      label={`${r.name}: the group's spending by ${BUCKET_WORDS[range.bucket]}`}
                      series={[{ key: 'group', name: 'Group spending', color: 'var(--viz-2)' }]}
                      height={130}
                      data={r.buckets!.map((b) => ({
                        key: b.from,
                        label: b.label,
                        title: b.title,
                        values: [b.paise],
                        partial: b.partial,
                        note: b.partial ? 'Only the days in this report, or so far' : null,
                      }))}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
          {g.rows.some((r) => !r.active) && <p className="m-0 text-[12px] text-mute">For a group you've left, only your share and what you paid count.</p>}
        </div>
      )}
    </SectionCard>
  )
}

function MerchantsCard({ data, range }: { data: Insights; range: ReportRange }) {
  const m = topMerchants(data, range.from, range.to)
  const withGroups = m.rows.some((r) => r.groupPaise !== 0)
  return (
    <SectionCard id="merchants" title="Where you spend most" subtitle="By merchant, from your expenses and receipts">
      {m.rows.length === 0 ? (
        <EmptyState compact emoji="🏪" title="No merchants in this period">
          Add a merchant when you record an expense (or scan its receipt) to see where your money goes.
        </EmptyState>
      ) : (
        <>
          {withGroups && <Legend className="mb-2" items={[OWN, GROUP].map((s) => ({ ...s, kind: 'bar' as const }))} />}
          <RankedBars
            label="Spending by merchant"
            colors={[OWN.color, GROUP.color]}
            rows={m.rows.map((r) => ({
              key: r.key,
              label: r.name,
              value: formatPaise(r.paise),
              detail: `${r.percent > 0 ? `${r.percent}%` : '<1%'} of your spending · ${r.expenses} ${r.expenses === 1 ? 'expense' : 'expenses'}`,
              parts: [r.personalPaise, r.groupPaise],
            }))}
          />
          {(m.merchantCount > m.rows.length || m.withoutMerchantPaise > 0) && (
            <p className="m-0 mt-3 text-[12px] text-mute">
              {[
                m.merchantCount > m.rows.length ? `The top ${m.rows.length} of ${m.merchantCount} merchants.` : null,
                m.withoutMerchantPaise > 0 ? `${formatPaise(m.withoutMerchantPaise)} was spent without a merchant.` : null,
              ]
                .filter(Boolean)
                .join(' ')}
            </p>
          )}
        </>
      )}
    </SectionCard>
  )
}

function BalanceCard({ data, range }: { data: Insights; range: ReportRange }) {
  const points = balanceSeries(data, range.from, range.to)
  const anyReserved = points.some((p) => p.notSetAsidePaise !== p.availablePaise)
  const latest = points.at(-1)
  return (
    <SectionCard id="balance-trend" title="Money available" subtitle="Your available balance at the end of each day">
      {data.balance.length === 0 && data.checkins.length === 0 && points.length === 0 ? (
        <EmptyState
          compact
          emoji="👛"
          title="Pocky doesn't know your balance"
          action={
            <Link to={moneySetupPath} className="inline-flex min-h-11 items-center rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
              Tell Pocky your balance
            </Link>
          }
        >
          Tell Pocky what's in your account, and it follows it from there as you record.
        </EmptyState>
      ) : points.length < 2 ? (
        <NotEnough>
          {points.length === 1
            ? `You told Pocky your balance on ${shortDay(points[0]!.on, data.today)}: there's one day to show so far, ${formatPaise(points[0]!.availablePaise)}.`
            : 'You told Pocky your balance after this period ended: pick a later period.'}
        </NotEnough>
      ) : (
        <>
          <div className="mb-3 grid grid-cols-2 gap-3">
            <Stat label={`Available, ${shortDay(latest!.on, data.today)}`} value={formatPaise(latest!.availablePaise)} testId="balance-latest" />
            {anyReserved && <Stat label="Not set aside" value={formatPaise(latest!.notSetAsidePaise)} detail="Less your savings" testId="balance-free" />}
          </div>
          {anyReserved && (
            <Legend
              className="mb-2"
              items={[
                { key: 'available', name: 'Available', color: 'var(--viz-1)', kind: 'line' },
                { key: 'free', name: 'Not set aside', color: 'var(--viz-2)', kind: 'line' },
              ]}
            />
          )}
          <LineChart
            label="Your available balance each day"
            labels={points.map((p) => shortDay(p.on, data.today))}
            titles={points.map((p) => shortDay(p.on, data.today))}
            firstColumn="Day"
            series={[
              { key: 'available', name: 'Available', color: 'var(--viz-1)', values: points.map((p) => p.availablePaise) },
              ...(anyReserved ? [{ key: 'free', name: 'Not set aside', color: 'var(--viz-2)', values: points.map((p) => p.notSetAsidePaise) }] : []),
            ]}
            height={180}
          />
          {points[0]!.on > range.from && (
            <p className="m-0 mt-1 text-[12px] text-mute">From {shortDay(points[0]!.on, data.today)}, when you first told Pocky your balance.</p>
          )}
        </>
      )}
    </SectionCard>
  )
}
