import { GroupActionError, listMyGroups, type Group } from '../lib/groups'
import { fetchGroupLedger, type GroupLedger } from '../lib/ledger'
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
