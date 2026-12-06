import { dashboardGroupsSource } from './groups'
import { notYet, type Source } from './source'

/* ------------------------------------------------------------------------------------------------
 * Shapes the dashboard renders. Amounts are integer paise. These are the contracts future
 * modules fill in; nothing here produces data on its own.
 * ---------------------------------------------------------------------------------------------- */

export type GroupSummary = {
  id: string
  name: string
  emoji: string
  /** Pastel background for the group's emoji (from the design system's group tints). */
  tint: string
  memberCount: number
  lastActivity: { text: string; at: string } | null
  /** Positive: the user gets money back. Negative: the user owes. Zero: settled. */
  myBalancePaise: number
}

export type ActivityKind = 'personal-expense' | 'group-expense' | 'payment' | 'settlement' | 'pending'

export type ActivityItem = {
  id: string
  kind: ActivityKind
  title: string
  /** e.g. "Goa Trip · Rahul paid" */
  detail: string
  amountPaise: number | null
  at: string
  emoji?: string
}

export type CategorySpend = { category: string; emoji: string; paise: number }
export type PeriodSpend = { label: string; paise: number }
export type BudgetProgress = { spentPaise: number; limitPaise: number }

/* ------------------------------------------------------------------------------------------------
 * Sources. `notYet(...)` until the backing tables exist; when a module lands, its `notYet` becomes a
 * `remote(...)` query. Groups are real (Phase 3A); everything financial is still to come.
 * ---------------------------------------------------------------------------------------------- */

export const dashboardSources = {
  availableBalance: notYet<number>('personal-finance'),
  savingsReserved: notYet<number>('savings'),
  personalSpending: notYet<number>('expenses'),
  youOwe: notYet<number>('group-balances'),
  youAreOwed: notYet<number>('group-balances'),
  pendingApprovals: notYet<number>('approvals'),
  groups: dashboardGroupsSource,
  recentActivity: notYet<ActivityItem[]>('expenses'),
  spendingByCategory: notYet<CategorySpend[]>('insights'),
  weeklySpending: notYet<PeriodSpend[]>('insights'),
  monthlySpending: notYet<PeriodSpend[]>('insights'),
  // null = the user hasn't set a budget.
  budgetProgress: notYet<BudgetProgress | null>('budgets'),
  unreadNotifications: notYet<number>('notifications'),
} satisfies Record<string, Source<unknown>>

export type DashboardSources = typeof dashboardSources
