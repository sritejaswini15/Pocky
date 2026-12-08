/**
 * Debt simplification: a short list of payments that settles everyone up, worked out from each
 * person's net balance alone.
 *
 * Input: everyone's net balance in integer paise. Positive: they are owed that much in all;
 * negative: they owe that much in all. The balances must add up to exactly zero, as they always do
 * in balanced books: what some owe is exactly what the others are owed.
 *
 * Greedy, largest debtor to largest creditor:
 *   1. take whoever owes the most and whoever is owed the most;
 *   2. the first pays the second the smaller of the two amounts, which settles at least one of them;
 *   3. repeat with what is left, until nobody owes anything.
 * Ties go to the lower id (compared code unit by code unit, not by locale), so the plan depends
 * only on the balances, never on the order they were given in.
 *
 * Guarantees (property-tested in src/lib/debtSimplification.test.ts):
 *   - Every balance is preserved: applying the payments leaves everyone at exactly zero, so no
 *     money is created or lost.
 *   - Payments go only from people who owe to people who are owed, each a whole number of paise
 *     above zero. Nobody both pays and receives, and no two payments are between the same people.
 *   - The payments add up to what is owed in all (the sum of the positive balances).
 *   - At most (people who owe + people who are owed − 1) payments, since each one settles someone.
 *
 * It doesn't promise the fewest payments possible (finding those is NP-hard), but it is close,
 * fast (n log n: two heaps), and each step is easy to explain.
 *
 * No imports and no I/O: it takes any list of balances (one group's members, or anything else). The
 * app (src/lib/debtSimplification.ts re-exports it) and the finalize-settlement-round Edge Function
 * both use it, so the plan people preview is the plan the server saves.
 */

/** One person's net balance in integer paise: positive, they are owed it; negative, they owe it. */
export type NetBalance = { id: string; balancePaise: number }

/** `fromId` pays `toId` `amountPaise` (a whole number of paise above zero). */
export type Transfer = { fromId: string; toId: string; amountPaise: number }

/** The balances can't be settled as given: not whole paise, the same person twice, or not adding up to zero. */
export class DebtSimplificationError extends RangeError {
  constructor(message: string) {
    super(message)
    this.name = 'DebtSimplificationError'
  }
}

type Party = { id: string; leftPaise: number }

/** Whether `a` comes before `b`: more left to settle first, then the lower id. */
const before = (a: Party, b: Party) => a.leftPaise > b.leftPaise || (a.leftPaise === b.leftPaise && a.id < b.id)

/** A binary heap that always gives back the party that comes first. */
class PartyHeap {
  private readonly items: Party[] = []

  get size(): number {
    return this.items.length
  }

  push(party: Party): void {
    const items = this.items
    items.push(party)
    let i = items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (!before(items[i]!, items[parent]!)) break
      ;[items[i], items[parent]] = [items[parent]!, items[i]!]
      i = parent
    }
  }

  pop(): Party | undefined {
    const items = this.items
    const top = items[0]
    const last = items.pop()
    if (top === undefined || last === undefined || items.length === 0) return top
    items[0] = last
    let i = 0
    for (;;) {
      const left = 2 * i + 1
      const right = left + 1
      let first = i
      if (left < items.length && before(items[left]!, items[first]!)) first = left
      if (right < items.length && before(items[right]!, items[first]!)) first = right
      if (first === i) break
      ;[items[i], items[first]] = [items[first]!, items[i]!]
      i = first
    }
    return top
  }
}

/**
 * The payments that settle every balance, largest first: the person who owes the most pays the
 * person who is owed the most as much as one of them needs, and so on until everyone is at zero.
 * People at zero take no part. Throws a DebtSimplificationError if a balance isn't a whole number
 * of paise, someone appears twice, or the balances don't add up to zero (settling them would create
 * or lose money).
 */
export function simplifyDebts(balances: Iterable<NetBalance>): Transfer[] {
  const debtors = new PartyHeap()
  const creditors = new PartyHeap()
  const seen = new Set<string>()
  let owedPaise = 0
  let owingPaise = 0
  for (const { id, balancePaise } of balances) {
    if (seen.has(id)) throw new DebtSimplificationError(`${id} has more than one balance.`)
    seen.add(id)
    if (!Number.isSafeInteger(balancePaise)) throw new DebtSimplificationError(`${id}'s balance must be a whole number of paise, not ${balancePaise}.`)
    if (balancePaise > 0) {
      owedPaise += balancePaise
      creditors.push({ id, leftPaise: balancePaise })
    } else if (balancePaise < 0) {
      owingPaise -= balancePaise
      debtors.push({ id, leftPaise: -balancePaise })
    }
    if (!Number.isSafeInteger(owedPaise) || !Number.isSafeInteger(owingPaise)) {
      throw new DebtSimplificationError('The balances are too large to add up exactly.')
    }
  }
  if (owedPaise !== owingPaise) {
    throw new DebtSimplificationError(`The balances must add up to zero: ${owedPaise} paise is owed but ${owingPaise} paise is owing.`)
  }

  const transfers: Transfer[] = []
  for (;;) {
    const debtor = debtors.pop()
    const creditor = creditors.pop()
    // The balances add up to zero, so both run out together.
    if (!debtor || !creditor) break
    const amountPaise = Math.min(debtor.leftPaise, creditor.leftPaise)
    transfers.push({ fromId: debtor.id, toId: creditor.id, amountPaise })
    debtor.leftPaise -= amountPaise
    creditor.leftPaise -= amountPaise
    if (debtor.leftPaise > 0) debtors.push(debtor)
    if (creditor.leftPaise > 0) creditors.push(creditor)
  }
  return transfers
}
