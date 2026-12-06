/**
 * Features that later phases will add. Anything that depends on one of these shows an honest
 * "not available yet" state until that feature's backend exists. Nothing is ever faked.
 */
export const FEATURES = {
  'personal-finance': { name: 'Personal finance tracking' },
  savings: { name: 'Savings goals' },
  expenses: { name: 'Expense tracking' },
  groups: { name: 'Groups' },
  'group-invites': { name: 'Group invites' },
  'group-balances': { name: 'Group balances' },
  ledgers: { name: 'Ledgers' },
  settlements: { name: 'Settlements' },
  approvals: { name: 'Expense approvals' },
  insights: { name: 'Insights' },
  budgets: { name: 'Budgets' },
  notifications: { name: 'Notifications' },
  'bill-scan': { name: 'Bill scanning' },
} as const

export type FeatureKey = keyof typeof FEATURES

export function featureName(key: FeatureKey): string {
  return FEATURES[key].name
}

/** "Arrives with expense tracking" */
export function arrivesWith(key: FeatureKey): string {
  return `Arrives with ${FEATURES[key].name.toLowerCase()}`
}
