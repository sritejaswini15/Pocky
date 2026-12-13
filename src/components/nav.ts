import type { ComponentType } from 'react'
import { BellIcon, ChartIcon, GroupsIcon, HomeIcon, InboxIcon, LedgerIcon, PiggyIcon, ReceiptIcon, SettingsIcon, SettleIcon, UserIcon } from './icons'

export type NavItem = {
  to: string
  label: string
  icon: ComponentType<{ className?: string }>
  /** Match the path exactly (only for the dashboard index route). */
  end?: boolean
}

export const NAV = {
  dashboard: { to: '/app', label: 'Dashboard', icon: HomeIcon, end: true },
  groups: { to: '/app/groups', label: 'Groups', icon: GroupsIcon },
  expenses: { to: '/app/expenses', label: 'Expenses', icon: ReceiptIcon },
  budgets: { to: '/app/budgets', label: 'Budgets', icon: PiggyIcon },
  ledgers: { to: '/app/ledgers', label: 'Ledgers', icon: LedgerIcon },
  settlements: { to: '/app/settlements', label: 'Settlements', icon: SettleIcon },
  insights: { to: '/app/insights', label: 'Insights', icon: ChartIcon },
  inbox: { to: '/app/inbox', label: 'Inbox', icon: InboxIcon },
  notifications: { to: '/app/notifications', label: 'Notifications', icon: BellIcon },
  profile: { to: '/app/profile', label: 'Profile', icon: UserIcon },
  settings: { to: '/app/settings', label: 'Settings', icon: SettingsIcon },
} satisfies Record<string, NavItem>

/** Sidebar (desktop) and drawer (phones). */
export const SIDEBAR_NAV: NavItem[] = [NAV.dashboard, NAV.groups, NAV.expenses, NAV.budgets, NAV.ledgers, NAV.settlements, NAV.insights, NAV.inbox]

/** Phone bottom bar; the central Add button sits between the second and third item. */
export const BOTTOM_NAV_LEFT: NavItem[] = [NAV.dashboard, NAV.groups]
export const BOTTOM_NAV_RIGHT: NavItem[] = [NAV.insights, NAV.profile]
