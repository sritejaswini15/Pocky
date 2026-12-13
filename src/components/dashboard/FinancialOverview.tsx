import type { ComponentType } from 'react'
import { Link } from 'react-router'
import { dashboardSources } from '../../data/dashboard'
import { arrivesWith } from '../../data/features'
import { MONEY_KINDS, useRefreshOnNotification } from '../../data/notifications'
import { useSource, type Source } from '../../data/source'
import { formatPaise } from '../../lib/money'
import { ArrowDownLeftIcon, ArrowUpRightIcon, ClockIcon, PiggyIcon, ReceiptIcon, RetryIcon, WalletIcon } from '../icons'
import { Skeleton, TINTS } from '../states'

type Metric = {
  id: keyof typeof dashboardSources
  label: string
  icon: ComponentType<{ className?: string }>
  tint: string
  format: 'money' | 'count'
  /** What a figure that isn't known yet (null) needs: a link to provide it. */
  unknown?: { text: string; to: string }
}

const METRICS: Metric[] = [
  {
    id: 'availableBalance',
    label: 'Available balance',
    icon: WalletIcon,
    tint: TINTS.lavender,
    format: 'money',
    unknown: { text: 'Tell Pocky your balance', to: '/app/budgets/setup' },
  },
  { id: 'savingsReserved', label: 'Savings reserved', icon: PiggyIcon, tint: TINTS.mint, format: 'money' },
  { id: 'personalSpending', label: 'Total personal spending', icon: ReceiptIcon, tint: TINTS.peach, format: 'money' },
  { id: 'youOwe', label: 'You owe', icon: ArrowUpRightIcon, tint: TINTS.blush, format: 'money' },
  { id: 'youAreOwed', label: 'You are owed', icon: ArrowDownLeftIcon, tint: TINTS.sky, format: 'money' },
  { id: 'pendingApprovals', label: 'Pending approvals', icon: ClockIcon, tint: TINTS.butter, format: 'count' },
]

export type FinancialSources = Partial<Record<Metric['id'], Source<number | null>>>

/** The six headline figures (prototype .stats / .st cards). */
export function FinancialOverview({ sources = {} }: { sources?: FinancialSources }) {
  return (
    <section aria-labelledby="money-at-a-glance" className="mb-[18px]">
      <h2 id="money-at-a-glance" className="mb-2.5 text-[15px] font-extrabold text-mute">
        Your money at a glance
      </h2>
      <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-3">
        {METRICS.map((m) => (
          <li key={m.id}>
            <MetricCard metric={m} source={sources[m.id] ?? (dashboardSources[m.id] as Source<number | null>)} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function MetricCard({ metric, source }: { metric: Metric; source: Source<number | null> }) {
  const resource = useSource(source)
  useRefreshOnNotification(resource.refresh, MONEY_KINDS)
  const Icon = metric.icon
  return (
    <div className="flex h-full flex-col rounded-2xl border border-line bg-panel px-3.5 py-3 shadow-soft sm:px-4 sm:py-3.5">
      <div className="flex justify-between gap-2 text-sm font-bold text-mute sm:text-[15px]">
        <span>{metric.label}</span>
        <span className="grid size-[30px] shrink-0 place-items-center rounded-full text-[#2B2623]" style={{ background: metric.tint }}>
          <Icon className="size-4" />
        </span>
      </div>
      <div className="mt-2.5">
        {resource.status === 'ready' && resource.data !== null && (
          <b className="block text-[clamp(22px,2.4vw,28px)] font-black [overflow-wrap:anywhere]">
            {metric.format === 'money' ? formatPaise(resource.data) : resource.data.toLocaleString('en-IN')}
          </b>
        )}
        {resource.status === 'ready' && resource.data === null && (
          <>
            <b className="block text-[clamp(22px,2.4vw,28px)] font-black text-mute" aria-hidden="true">
              —
            </b>
            <span className="sr-only">Not known yet.</span>
            {metric.unknown && (
              <Link to={metric.unknown.to} className="mt-0.5 block text-[12px] font-bold underline underline-offset-2 sm:text-[13px]">
                {metric.unknown.text}
              </Link>
            )}
          </>
        )}
        {resource.status === 'loading' && (
          <>
            <Skeleton className="h-8 w-28" />
            <span className="sr-only">Loading {metric.label}</span>
          </>
        )}
        {resource.status === 'unavailable' && (
          <>
            <b className="block text-[clamp(22px,2.4vw,28px)] font-black text-mute" aria-hidden="true">
              —
            </b>
            <span className="sr-only">No figure yet.</span>
            <small className="mt-0.5 block text-[12px] text-mute sm:text-[13px]">{arrivesWith(resource.feature)}</small>
          </>
        )}
        {resource.status === 'error' && (
          <div role="alert" className="text-sm font-bold text-badi">
            Couldn't load.{' '}
            <button type="button" onClick={resource.retry} className="inline-flex items-center gap-1 underline underline-offset-2">
              <RetryIcon className="size-3.5" /> Retry
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
