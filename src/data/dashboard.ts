import { pendingApprovalsSource } from './approvals'
import { dashboardGroupsSource } from './groups'
import { personalSpendingSource, recentActivitySource, youAreOwedSource, youOweSource } from './ledger'
import { availableBalanceSource, budgetProgressSource, savingsReservedSource } from './money'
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
 * `remote(...)` query. Groups (Phase 3A), group balances (Phase 5A, from the groups' ledgers), your
 * spending and recent activity (Phase 5B, from your personal ledger), pending approvals (Phase 8),
 * and your available balance, savings and budget (Phase 9B, worked out by get_money_overview) are
 * real; insights and notifications are still to come.
 * ---------------------------------------------------------------------------------------------- */

export const dashboardSources = {
  // null = you haven't told Pocky a balance yet.
  availableBalance: availableBalanceSource,
  savingsReserved: savingsReservedSource,
  personalSpending: personalSpendingSource,
  youOwe: youOweSource,
  youAreOwed: youAreOwedSource,
  pendingApprovals: pendingApprovalsSource,
  groups: dashboardGroupsSource,
  recentActivity: recentActivitySource,
  spendingByCategory: notYet<CategorySpend[]>('insights'),
  weeklySpending: notYet<PeriodSpend[]>('insights'),
  monthlySpending: notYet<PeriodSpend[]>('insights'),
  // null = the user hasn't set a budget.
  budgetProgress: budgetProgressSource,
  unreadNotifications: notYet<number>('notifications'),
} satisfies Record<string, Source<unknown>>

export type DashboardSources = typeof dashboardSources
