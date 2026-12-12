import { pendingApprovalsSource } from './approvals'
import { dashboardGroupsSource } from './groups'
import { monthlySpendingSource, spendingByCategorySource, weeklySpendingSource } from './insights'
import { personalSpendingSource, recentActivitySource, youAreOwedSource, youOweSource } from './ledger'
import { availableBalanceSource, budgetProgressSource, savingsReservedSource } from './money'
import type { Source } from './source'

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
 * your available balance, savings and budget (Phase 9B, worked out by get_money_overview) and your
 * spending by category, week and month (Phase 10, from get_insights) are real. Every dashboard
 * source is real now; the inbox button's count (Phase 11) is in src/data/inbox.ts.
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
  // This month's, largest first.
  spendingByCategory: spendingByCategorySource,
  // Empty: nothing spent this week (or month) yet.
  weeklySpending: weeklySpendingSource,
  monthlySpending: monthlySpendingSource,
  // null = the user hasn't set a budget.
  budgetProgress: budgetProgressSource,
} satisfies Record<string, Source<unknown>>

export type DashboardSources = typeof dashboardSources
