import { Link } from 'react-router'
import { moneyOverviewSource } from '../../data/money'
import { MONEY_KINDS, useRefreshOnNotification } from '../../data/notifications'
import { useSource, type Source } from '../../data/source'
import { formatPaise } from '../../lib/money'
import { formatDay, moneyAlerts, type MoneyOverview } from '../../lib/moneyPlan'
import { ArrowRightIcon } from '../icons'
import { AlertList, budgetsPath, moneySetupPath } from '../money/MoneyParts'
import { SectionError, Skeleton } from '../states'
import { cx } from '../ui'

/**
 * The dashboard's headline (Phase 9B): what's safe to spend, what it's after, money expected in
 * (never counted), and any budget or safe-to-spend alerts. Worked out by the database.
 */
export function SafeToSpendCard({ source = moneyOverviewSource }: { source?: Source<MoneyOverview> }) {
  const resource = useSource(source)
  useRefreshOnNotification(resource.refresh, [...MONEY_KINDS, 'budget_approaching', 'budget_exceeded'])
  return (
    <section aria-labelledby="safe-to-spend-heading" className="mb-[18px] rounded-2xl border border-line bg-panel p-4 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h2 id="safe-to-spend-heading" className="text-[15px] font-extrabold text-mute">
          Safe to spend
        </h2>
        <Link to={budgetsPath} className="inline-flex min-h-9 items-center gap-1 rounded-lg text-sm font-extrabold hover:underline">
          Budgets and savings <ArrowRightIcon className="size-4" />
        </Link>
      </div>
      {resource.status === 'loading' && (
        <>
          <Skeleton className="mt-2 h-9 w-40" />
          <span className="sr-only">Loading safe to spend</span>
        </>
      )}
      {resource.status === 'error' && <SectionError message={resource.message} onRetry={resource.retry} />}
      {resource.status === 'unavailable' && null}
      {resource.status === 'ready' && <Figures overview={resource.data} />}
    </section>
  )
}

function Figures({ overview: o }: { overview: MoneyOverview }) {
  const alerts = moneyAlerts(o).slice(0, 3)
  if (!o.safeToSpend || !o.balance) {
    return (
      <>
        <p className="mt-1 mb-0 text-sm">
          Tell Pocky your balance and what you'd like to save, and it works out what's safe to spend after savings, what you owe in groups and bills due.{' '}
          <Link to={moneySetupPath} className="font-extrabold underline underline-offset-2">
            Set up
          </Link>
        </p>
        <AlertList alerts={alerts} className="mt-3" />
      </>
    )
  }
  const safe = o.safeToSpend.amountPaise
  return (
    <>
      <p data-testid="dashboard-safe-to-spend" className={cx('m-0 mt-1 text-[clamp(28px,4vw,36px)] font-black', safe < 0 && 'text-badi')}>
        {formatPaise(safe)}
      </p>
      <p className="m-0 text-sm text-mute">
        {formatPaise(o.balance.availablePaise)} available, after {formatPaise(o.savings.reservedPaise)} in savings, {formatPaise(o.groups.owePaise)} you owe in
        groups and {formatPaise(o.billsDue.totalPaise)} in bills due by {formatDay(o.month.endsOn, o.today)}.
      </p>
      {o.groups.owedPaise > 0 && (
        <p className="mt-1 mb-0 text-sm">
          <b>Expected in: {formatPaise(o.groups.owedPaise)}</b> <span className="text-mute">(owed to you; not counted until it's paid)</span>
        </p>
      )}
      <AlertList alerts={alerts} className="mt-3" />
    </>
  )
}
