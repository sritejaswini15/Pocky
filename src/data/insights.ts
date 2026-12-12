import { localDateInput } from '../lib/expenses'
import { GroupActionError } from '../lib/groups'
import { dashboardFetchWindow, dashboardSpending, fetchInsights, type DashboardSpending, type Insights } from '../lib/insights'
import type { CategorySpend, PeriodSpend } from './dashboard'
import { remote, SourceError, type Source } from './source'

/* Financial insights (Phase 10): your spending, groups, budgets, savings and balance over a
   period, as get_insights works them out from what you've recorded. */

async function load(run: () => Promise<Insights>): Promise<Insights> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw new SourceError("We couldn't work out your insights. Please try again.")
  }
}

/** Everything recorded from `from` to `to` (as of `today`, your local date). */
export function insightsSource(period: { from: string; to: string }, today: string = localDateInput()): Source<Insights> {
  return remote(`insights:${period.from}:${period.to}:${today}`, ({ client, signal }) => load(() => fetchInsights(client, period, today, signal)))
}

/* The dashboard's spending overview: this month by category, this week and this month against the
   same days before. */
function dashboardSource<T>(key: string, pick: (s: DashboardSpending) => T): Source<T> {
  return remote(`insights:dashboard:${key}`, async ({ client, signal }) => {
    const today = localDateInput()
    return pick(dashboardSpending(await load(() => fetchInsights(client, dashboardFetchWindow(today), today, signal))))
  })
}

export const spendingByCategorySource: Source<CategorySpend[]> = dashboardSource('categories', (s) => s.categories)
export const weeklySpendingSource: Source<PeriodSpend[]> = dashboardSource('weekly', (s) => s.weekly)
export const monthlySpendingSource: Source<PeriodSpend[]> = dashboardSource('monthly', (s) => s.monthly)
