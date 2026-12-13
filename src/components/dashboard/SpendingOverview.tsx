import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { dashboardSources, type BudgetProgress, type CategorySpend, type PeriodSpend } from '../../data/dashboard'
import { MONEY_KINDS, useRefreshOnNotification } from '../../data/notifications'
import { useSource, type Resource, type Source } from '../../data/source'
import { formatPaise } from '../../lib/money'
import { arrivesWith } from '../../data/features'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../states'

export type SpendingSources = {
  categories?: Source<CategorySpend[]>
  weekly?: Source<PeriodSpend[]>
  monthly?: Source<PeriodSpend[]>
  budget?: Source<BudgetProgress | null>
}

/**
 * This month's spending by category, this week and this month against the same days before, and
 * budget progress: a glance, in plain figures. The charts, and everything else, are on Insights.
 */
export function SpendingOverview({ sources = {}, className }: { sources?: SpendingSources; className?: string }) {
  const categories = useSource(sources.categories ?? dashboardSources.spendingByCategory)
  const weekly = useSource(sources.weekly ?? dashboardSources.weeklySpending)
  const monthly = useSource(sources.monthly ?? dashboardSources.monthlySpending)
  useRefreshOnNotification(() => {
    categories.refresh()
    weekly.refresh()
    monthly.refresh()
  }, MONEY_KINDS)
  const budget = useSource<BudgetProgress | null>(sources.budget ?? dashboardSources.budgetProgress)

  return (
    <SectionCard
      id="spending-overview"
      title="Spending overview"
      subtitle="Where your money goes this month"
      className={className}
      action={
        <Link to="/app/insights" className="inline-flex min-h-9 items-center text-sm font-bold underline underline-offset-2">
          See insights
        </Link>
      }
    >
      {/* Two columns even on phones: four tall empty panels would be mostly whitespace. */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3">
        <Panel title="By category">
          <PanelBody resource={categories} emoji="🍜" empty="Nothing spent this month.">
            {(rows) => <AmountList rows={rows.map((r) => ({ key: r.category, label: `${r.emoji} ${r.category}`, paise: r.paise }))} />}
          </PanelBody>
        </Panel>
        <Panel title="This week">
          <PanelBody resource={weekly} emoji="📅" empty="Nothing spent this week.">
            {(rows) => <AmountList rows={rows.map((r) => ({ key: r.label, label: r.label, paise: r.paise }))} />}
          </PanelBody>
        </Panel>
        <Panel title="This month">
          <PanelBody resource={monthly} emoji="🗓️" empty="Nothing spent this month.">
            {(rows) => <AmountList rows={rows.map((r) => ({ key: r.label, label: r.label, paise: r.paise }))} />}
          </PanelBody>
        </Panel>
        <Panel title="Budget progress">
          <PanelBody resource={budget} emoji="🎯" empty="No overall monthly budget yet.">
            {(b) => <BudgetBar budget={b} />}
          </PanelBody>
        </Panel>
      </div>
    </SectionCard>
  )
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-bg/60 p-2.5 sm:p-3">
      <h3 className="mb-1 text-sm sm:text-[15px]">{title}</h3>
      {children}
    </div>
  )
}

function PanelBody<T>({
  resource,
  emoji,
  empty,
  children,
}: {
  resource: Resource<T> & { retry: () => void }
  emoji: string
  empty: string
  children: (data: NonNullable<T>) => ReactNode
}) {
  switch (resource.status) {
    case 'unavailable':
      return (
        <div className="flex flex-col items-center gap-0.5 py-2.5 text-center">
          <span aria-hidden="true" className="text-2xl">
            {emoji}
          </span>
          <p className="m-0 text-sm font-extrabold">Not tracking yet</p>
          <p className="m-0 text-[12px] text-mute">{arrivesWith(resource.feature)}</p>
        </div>
      )
    case 'loading':
      return (
        <div aria-busy="true" className="grid gap-2 py-2">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )
    case 'error':
      return <SectionError message={resource.message} onRetry={resource.retry} />
    case 'ready': {
      const data = resource.data
      const isEmpty = data === null || data === undefined || (Array.isArray(data) && data.length === 0)
      return isEmpty ? <EmptyState emoji={emoji} title={empty} compact /> : <>{children(data as NonNullable<T>)}</>
    }
  }
}

function AmountList({ rows }: { rows: { key: string; label: string; paise: number }[] }) {
  return (
    <ul className="m-0 grid list-none gap-1 p-0 text-sm">
      {rows.map((r) => (
        <li key={r.key} className="flex justify-between gap-2">
          <span className="truncate text-mute">{r.label}</span>
          <b className="whitespace-nowrap">{formatPaise(r.paise)}</b>
        </li>
      ))}
    </ul>
  )
}

/** Integer maths only: the bar width is a whole percentage capped at 100. */
export function budgetPercent(b: BudgetProgress): number {
  if (b.limitPaise <= 0) return 0
  return Math.min(100, Math.floor((b.spentPaise * 100) / b.limitPaise))
}

function BudgetBar({ budget }: { budget: BudgetProgress }) {
  const pct = budgetPercent(budget)
  const over = budget.spentPaise > budget.limitPaise
  return (
    <div className="grid gap-1.5 text-sm">
      <div className="flex justify-between gap-2">
        <span className="text-mute">
          {formatPaise(budget.spentPaise)} of {formatPaise(budget.limitPaise)}
        </span>
        <b className={over ? 'text-badi' : undefined}>{over ? 'Over budget' : `${pct}%`}</b>
      </div>
      <div
        role="progressbar"
        aria-label="Budget used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        className="h-2.5 overflow-hidden rounded-full bg-chip"
      >
        <div className={over ? 'h-full bg-badi' : 'h-full bg-bar'} style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}
