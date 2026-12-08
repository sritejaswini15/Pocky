import { GroupActionError, listMyGroups, type Group } from '../lib/groups'
import { DebtSimplificationError } from '../lib/debtSimplification'
import { fetchGroupBalances, fetchGroupLedger, groupPlans, type GroupLedger, type GroupPlan } from '../lib/ledger'
import { EXPENSE_CATEGORIES } from '../lib/expenses'
import { fetchMyRoundTransfers, fetchSettlementRounds, type MyRoundTransfer, type SettlementRound } from '../lib/settlementRounds'
import { chronologically, DIRECTIONS, fetchPersonalLedger, personalTransactions, totals, TRANSACTION_TYPES, type PersonalBooks, type Transaction } from '../lib/personalLedger'
import type { ActivityItem } from './dashboard'
import { remote, SourceError, type Source } from './source'

async function withFriendlyErrors<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw err
  }
}

/** A group's books (null if it isn't one of the user's groups). */
export function groupLedgerSource(groupId: string): Source<GroupLedger | null> {
  return remote(`ledger:${groupId}`, ({ client, signal }) =>
    withFriendlyErrors(async () => {
      try {
        return await fetchGroupLedger(client, groupId, signal)
      } catch (err) {
        if (err instanceof GroupActionError) throw err
        // A response we couldn't read: say so plainly rather than show half the books.
        throw new SourceError("We couldn't read this group's ledger. Please try again.")
      }
    }),
  )
}

/** A group's settlement rounds, the latest first (none if it isn't one of the user's groups). */
export function settlementRoundsSource(groupId: string): Source<SettlementRound[]> {
  return remote(`rounds:${groupId}`, ({ client, signal }) =>
    withFriendlyErrors(async () => {
      try {
        return await fetchSettlementRounds(client, groupId, signal)
      } catch (err) {
        if (err instanceof GroupActionError) throw err
        throw new SourceError("We couldn't read this group's settlement rounds. Please try again.")
      }
    }),
  )
}

/** Your payments in open settlement rounds, across your groups: what you pay, and what you're paid. */
export const myRoundTransfersSource: Source<MyRoundTransfer[]> = remote('rounds:mine', ({ client, signal }) =>
  withFriendlyErrors(async () => {
    try {
      return await fetchMyRoundTransfers(client, signal)
    } catch (err) {
      if (err instanceof GroupActionError) throw err
      throw new SourceError("We couldn't read your settlement rounds. Please try again.")
    }
  }),
)

/**
 * Your balance across every group you're in, archived ones included (what you owe is still owed
 * after a group is archived). Each group's balance is the sum of your postings in its books.
 */
function balanceTotal(key: string, pick: (balancePaise: number) => number): Source<number> {
  return remote(`ledger:totals:${key}`, ({ client, signal }) =>
    withFriendlyErrors(async () => (await listMyGroups(client, signal)).reduce((sum, g: Group) => sum + pick(g.myBalancePaise), 0)),
  )
}

/** What you owe across your groups: the groups where your balance is below zero. */
export const youOweSource: Source<number> = balanceTotal('owe', (b) => Math.max(0, -b))
/** What you're owed across your groups: the groups where your balance is above zero. */
export const youAreOwedSource: Source<number> = balanceTotal('owed', (b) => Math.max(0, b))

/** Your groups for the Ledgers page: active first, then archived. */
export const ledgerGroupsSource: Source<Group[]> = remote('ledger:groups', ({ client, signal }) =>
  withFriendlyErrors(async () => {
    const groups = await listMyGroups(client, signal)
    return [...groups.filter((g) => g.status === 'active'), ...groups.filter((g) => g.status !== 'active')]
  }),
)

/**
 * Every group's settlement plan: each member's balance in each of your groups (the sums of their
 * postings), simplified into who pays whom.
 */
export const groupPlansSource: Source<GroupPlan[]> = remote('ledger:plans', ({ client, signal }) =>
  withFriendlyErrors(async () => {
    const balances = await fetchGroupBalances(client, signal).catch((err: unknown) => {
      if (err instanceof GroupActionError) throw err
      throw new SourceError("We couldn't read your groups' balances. Please try again.")
    })
    try {
      return groupPlans(balances)
    } catch (err) {
      // Balances that don't add up can't be settled: say so rather than show a wrong plan.
      if (err instanceof DebtSimplificationError) throw new SourceError("Your groups' balances don't add up right now. Please try again.")
      throw err
    }
  }),
)

/** Your personal ledger: your postings in every group you're in or were in, and your own books. */
export const personalLedgerSource: Source<PersonalBooks | null> = remote('ledger:personal', ({ client, signal }) =>
  withFriendlyErrors(async () => {
    try {
      return await fetchPersonalLedger(client, signal)
    } catch (err) {
      if (err instanceof GroupActionError) throw err
      throw new SourceError("We couldn't read your ledger. Please try again.")
    }
  }),
)

/** What you've spent: your personal expenses and your shares of group expenses, less refunds on them. */
export const personalSpendingSource: Source<number> = remote('ledger:spent', ({ client, userId, signal }) =>
  withFriendlyErrors(async () => {
    const books = await fetchPersonalLedger(client, signal)
    return books ? totals(personalTransactions(books, userId).confirmed).spentPaise : 0
  }),
)

function activityItem(t: Transaction, books: PersonalBooks): ActivityItem {
  const mine = new Set(books.groups.map((g) => g.memberId))
  // Only a payment waiting for you to confirm it needs your action.
  const forYou = t.status === 'pending' && !!t.settlementId && books.settlements.some((s) => s.id === t.settlementId && mine.has(s.toId))
  return {
    id: t.key,
    kind: forYou ? 'pending' : t.source === 'settlement' ? 'settlement' : t.scope === 'personal' ? 'personal-expense' : 'group-expense',
    title: t.title,
    detail: [t.group?.name ?? 'Personal', t.type === 'adjustment' ? 'Correction' : DIRECTIONS[t.direction], t.status === 'pending' ? 'not counted yet' : null]
      .filter(Boolean)
      .join(' · '),
    amountPaise: t.amountPaise,
    at: t.postedAt,
    emoji:
      t.type === 'adjustment'
        ? TRANSACTION_TYPES.adjustment.emoji
        : t.source === 'settlement'
          ? TRANSACTION_TYPES.settlement_paid.emoji
          : t.source === 'refund'
            ? TRANSACTION_TYPES.refund.emoji
            : t.category
              ? EXPENSE_CATEGORIES[t.category].emoji
              : TRANSACTION_TYPES[t.type].emoji,
  }
}

/** The latest things in your ledger, pending ones included, most recently recorded first. */
export const recentActivitySource: Source<ActivityItem[]> = remote('ledger:recent', ({ client, userId, signal }) =>
  withFriendlyErrors(async () => {
    const books = await fetchPersonalLedger(client, signal)
    if (!books) return []
    const { confirmed, pending } = personalTransactions(books, userId)
    return [...pending, ...confirmed]
      .sort((a, b) => b.postedAt.localeCompare(a.postedAt) || chronologically(b, a))
      .slice(0, 20)
      .map((t) => activityItem(t, books))
  }),
)
