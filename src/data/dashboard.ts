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
 * Sources. Every one is `notYet(...)` because the backing tables arrive in later phases.
 * When a module lands, replace its `notYet` with a `remote(...)` query.
 * ---------------------------------------------------------------------------------------------- */

export const dashboardSources = {
  availableBalance: notYet<number>('personal-finance'),
  savingsReserved: notYet<number>('savings'),
  personalSpending: notYet<number>('expenses'),
  youOwe: notYet<number>('group-balances'),
  youAreOwed: notYet<number>('group-balances'),
  pendingApprovals: notYet<number>('approvals'),
  groups: notYet<GroupSummary[]>('groups'),
  recentActivity: notYet<ActivityItem[]>('expenses'),
  spendingByCategory: notYet<CategorySpend[]>('insights'),
  weeklySpending: notYet<PeriodSpend[]>('insights'),
  monthlySpending: notYet<PeriodSpend[]>('insights'),
  // null = the user hasn't set a budget.
  budgetProgress: notYet<BudgetProgress | null>('budgets'),
  unreadNotifications: notYet<number>('notifications'),
} satisfies Record<string, Source<unknown>>

export type DashboardSources = typeof dashboardSources
