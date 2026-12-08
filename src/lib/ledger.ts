import { z } from 'zod'
import { SPLIT_METHODS, type SplitMethod } from '../../supabase/functions/_shared/expense-engine.ts'
import { EXPENSE_CATEGORIES, formatBasisPoints, SPLIT_TYPES, type ExpenseCategory } from './expenses'
import { describeGroupError, type MemberStatus } from './groups'
import { formatPaise } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * A group's ledger in the app: its double-entry books (get_group_ledger) and everything worked out
 * from them for display. Balances are never stored anywhere: every figure here is a sum of journal
 * postings, so it can be traced back to the entries and expenses it came from.
 *
 *   Posting   an amount on one member's account: positive is a credit (the group owes them more),
 *             negative a debit (they owe more). 'paid': what they paid; 'share': their share.
 *   Entry     one transaction: an approved expense ('expense'), or the undoing of an earlier entry
 *             ('reversal'). Its postings add up to zero.
 *   In force  an expense entry that hasn't been reversed: an approved expense as it now stands.
 *
 * Money is integer paise; nothing here uses floating point.
 * ---------------------------------------------------------------------------------------------- */

export type ExpenseStatus = 'approved' | 'pending'
export type PostingKind = 'paid' | 'share'
export type EntryKind = 'expense' | 'reversal'

export type LedgerMember = {
  memberId: string
  /** Null for someone invited by phone who hasn't joined. */
  userId: string | null
  name: string | null
  avatarEmoji: string | null
  avatarUrl: string | null
  status: MemberStatus
}

export type LedgerParticipant = { memberId: string; sharePaise: number; percentageBasisPoints: number | null; shareCount: number | null }

export type LedgerItem = {
  name: string
  unitPricePaise: number
  quantity: number
  amountPaise: number
  split: 'equal' | 'units'
  consumers: { memberId: string; units: number | null; sharePaise: number }[]
}

export type LedgerExpense = {
  id: string
  title: string
  description: string | null
  category: ExpenseCategory
  /** YYYY-MM-DD */
  expenseDate: string
  totalPaise: number
  splitType: SplitMethod
  status: ExpenseStatus
  paidBy: string
  createdBy: string | null
  createdByName: string | null
  createdAt: string
  /** In the expense's own order. */
  participants: LedgerParticipant[]
  items: LedgerItem[]
}

export type Posting = { memberId: string; kind: PostingKind; amountPaise: number }

export type JournalEntry = {
  id: number
  kind: EntryKind
  expenseId: string
  /** A reversal: the entry it undoes. */
  reversesEntryId: number | null
  /** The expense's title when this was posted. */
  description: string
  /** YYYY-MM-DD: the expense's date (a reversal: that of the entry it undoes). */
  entryDate: string
  postedAt: string
  postings: Posting[]
}

export type GroupLedger = {
  members: LedgerMember[]
  /** Approved and pending, newest first. */
  expenses: LedgerExpense[]
  /** The journal, in the order it was posted. */
  entries: JournalEntry[]
}

/* ---------- Reading ---------- */

const int = z.number().int()

const ledgerSchema = z.object({
  members: z.array(
    z.object({
      member_id: z.string(),
      user_id: z.string().nullable(),
      name: z.string().nullable(),
      avatar_emoji: z.string().nullable(),
      avatar_url: z.string().nullable(),
      status: z.enum(['active', 'pending', 'left', 'removed']),
    }),
  ),
  expenses: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      category: z.string(),
      expense_date: z.string(),
      total_amount_paise: int,
      split_type: z.enum(SPLIT_METHODS as [SplitMethod, ...SplitMethod[]]),
      status: z.enum(['approved', 'pending']),
      paid_by: z.string(),
      created_by: z.string().nullable(),
      created_by_name: z.string().nullable(),
      created_at: z.string(),
      participants: z.array(
        z.object({ member_id: z.string(), share_paise: int, percentage_basis_points: int.nullable(), share_count: int.nullable() }),
      ),
      items: z.array(
        z.object({
          name: z.string(),
          unit_price_paise: int,
          quantity: int,
          amount_paise: int,
          split_method: z.enum(['equal', 'units']),
          consumers: z.array(z.object({ member_id: z.string(), units: int.nullable(), share_paise: int })),
        }),
      ),
    }),
  ),
  entries: z.array(
    z.object({
      id: int,
      kind: z.enum(['expense', 'reversal']),
      expense_id: z.string(),
      reverses_entry_id: int.nullable(),
      description: z.string(),
      entry_date: z.string(),
      posted_at: z.string(),
      postings: z.array(z.object({ member_id: z.string(), kind: z.enum(['paid', 'share']), amount_paise: int })),
    }),
  ),
})

const asCategory = (value: string): ExpenseCategory => (Object.hasOwn(EXPENSE_CATEGORIES, value) ? (value as ExpenseCategory) : 'other')

/** get_group_ledger's JSON → a GroupLedger. Throws if it isn't the expected shape. */
export function parseGroupLedger(json: unknown): GroupLedger {
  const raw = ledgerSchema.parse(json)
  return {
    members: raw.members.map((m) => ({
      memberId: m.member_id,
      userId: m.user_id,
      name: m.name,
      avatarEmoji: m.avatar_emoji,
      avatarUrl: m.avatar_url,
      status: m.status,
    })),
    expenses: raw.expenses.map((e) => ({
      id: e.id,
      title: e.title,
      description: e.description,
      category: asCategory(e.category),
      expenseDate: e.expense_date,
      totalPaise: e.total_amount_paise,
      splitType: e.split_type,
      status: e.status,
      paidBy: e.paid_by,
      createdBy: e.created_by,
      createdByName: e.created_by_name,
      createdAt: e.created_at,
      participants: e.participants.map((p) => ({
        memberId: p.member_id,
        sharePaise: p.share_paise,
        percentageBasisPoints: p.percentage_basis_points,
        shareCount: p.share_count,
      })),
      items: e.items.map((i) => ({
        name: i.name,
        unitPricePaise: i.unit_price_paise,
        quantity: i.quantity,
        amountPaise: i.amount_paise,
        split: i.split_method,
        consumers: i.consumers.map((c) => ({ memberId: c.member_id, units: c.units, sharePaise: c.share_paise })),
      })),
    })),
    entries: raw.entries.map((j) => ({
      id: j.id,
      kind: j.kind,
      expenseId: j.expense_id,
      reversesEntryId: j.reverses_entry_id,
      description: j.description,
      entryDate: j.entry_date,
      postedAt: j.posted_at,
      postings: j.postings.map((p) => ({ memberId: p.member_id, kind: p.kind, amountPaise: p.amount_paise })),
    })),
  }
}

/** The group's ledger, or null if it isn't one of the user's groups. */
export async function fetchGroupLedger(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<GroupLedger | null> {
  let query = client.rpc('get_group_ledger', { p_group_id: groupId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  if (data === null || data === undefined) return null
  return parseGroupLedger(data)
}

/* ---------- The journal ---------- */

const sum = (values: Iterable<number>) => {
  let total = 0
  for (const v of values) total += v
  return total
}

/** Ids of the entries that have been reversed. */
export function reversedEntryIds(ledger: Pick<GroupLedger, 'entries'>): Set<number> {
  return new Set(ledger.entries.flatMap((e) => (e.reversesEntryId === null ? [] : [e.reversesEntryId])))
}

/** Expense entries that haven't been reversed: every approved expense, once, as it stands. */
export function entriesInForce(ledger: Pick<GroupLedger, 'entries'>): JournalEntry[] {
  const reversed = reversedEntryIds(ledger)
  return ledger.entries.filter((e) => e.kind === 'expense' && !reversed.has(e.id))
}

/** An expense's entry in force, or null (pending, or never posted). */
export function entryInForce(ledger: Pick<GroupLedger, 'entries'>, expenseId: string): JournalEntry | null {
  return entriesInForce(ledger).find((e) => e.expenseId === expenseId) ?? null
}

/** Every entry posted for an expense, oldest first: posted, reversed, posted again… */
export function expenseHistory(ledger: Pick<GroupLedger, 'entries'>, expenseId: string): JournalEntry[] {
  return ledger.entries.filter((e) => e.expenseId === expenseId)
}

/** The member credited as payer in an entry (the 'paid' posting; there is exactly one). */
export function entryPayer(entry: JournalEntry): string | null {
  return entry.postings.find((p) => p.kind === 'paid')?.memberId ?? null
}

export function entryTotal(entry: JournalEntry): number {
  return sum(entry.postings.map((p) => p.amountPaise))
}

/* ---------- Positions: what each member paid, their shares and their balance ---------- */

export type Position = {
  memberId: string
  /** What they paid for approved expenses (their 'paid' postings). */
  paidPaise: number
  /** Their shares of approved expenses (their 'share' postings, as a positive amount). */
  sharePaise: number
  /** The sum of all their postings: paid − shares. Positive: they get money back. */
  balancePaise: number
}

/** Every member's position, from the postings. Members with nothing posted are at zero. */
export function positions(ledger: GroupLedger): Map<string, Position> {
  const out = new Map<string, Position>()
  const at = (memberId: string) => {
    let p = out.get(memberId)
    if (!p) {
      p = { memberId, paidPaise: 0, sharePaise: 0, balancePaise: 0 }
      out.set(memberId, p)
    }
    return p
  }
  for (const m of ledger.members) at(m.memberId)
  for (const entry of ledger.entries) {
    for (const posting of entry.postings) {
      const p = at(posting.memberId)
      if (posting.kind === 'paid') p.paidPaise += posting.amountPaise
      else p.sharePaise -= posting.amountPaise
      p.balancePaise += posting.amountPaise
    }
  }
  return out
}

export type LedgerTotals = {
  /** Approved group spending: what the 'paid' postings add up to. */
  approvedPaise: number
  approvedCount: number
  pendingPaise: number
  pendingCount: number
  /** What all the balances add up to: always zero in balanced books. */
  balancesPaise: number
}

export function ledgerTotals(ledger: GroupLedger): LedgerTotals {
  const pending = ledger.expenses.filter((e) => e.status === 'pending')
  return {
    approvedPaise: sum(ledger.entries.flatMap((e) => e.postings.filter((p) => p.kind === 'paid').map((p) => p.amountPaise))),
    approvedCount: entriesInForce(ledger).length,
    pendingPaise: sum(pending.map((e) => e.totalPaise)),
    pendingCount: pending.length,
    balancesPaise: sum(ledger.entries.flatMap((e) => e.postings.map((p) => p.amountPaise))),
  }
}

/* ---------- Who owes whom ---------- */

/** One expense's part in a debt between two people. */
export type DebtSource = {
  expenseId: string
  entryId: number
  title: string
  date: string
  /** Positive: adds to this debt (the debtor's share of what the creditor paid); negative: the other way round. */
  amountPaise: number
}

/** `fromId` owes `toId` `amountPaise` (above zero): what is still to be settled between them. */
export type Debt = { fromId: string; toId: string; amountPaise: number; sources: DebtSource[] }

/**
 * Who owes whom, person to person, from the approved expenses: everyone in an expense owes its payer
 * their share, and what two people owe each other is netted. No debts are simplified or passed on,
 * so each one is explained by the expenses between those two people.
 */
export function debts(ledger: GroupLedger): Debt[] {
  const titles = new Map(ledger.expenses.map((e) => [e.id, e.title]))
  // Keyed by the pair in a fixed order (a < b); amounts are what a owes b.
  const pairs = new Map<string, { a: string; b: string; sources: DebtSource[] }>()
  for (const entry of entriesInForce(ledger)) {
    const payer = entryPayer(entry)
    if (!payer) continue
    for (const posting of entry.postings) {
      if (posting.kind !== 'share' || posting.memberId === payer) continue
      const owed = -posting.amountPaise // the participant owes the payer this much
      const [a, b] = posting.memberId < payer ? [posting.memberId, payer] : [payer, posting.memberId]
      const key = `${a}|${b}`
      let pair = pairs.get(key)
      if (!pair) {
        pair = { a, b, sources: [] }
        pairs.set(key, pair)
      }
      pair.sources.push({
        expenseId: entry.expenseId,
        entryId: entry.id,
        title: titles.get(entry.expenseId) ?? entry.description,
        date: entry.entryDate,
        amountPaise: posting.memberId === a ? owed : -owed,
      })
    }
  }
  const out: Debt[] = []
  for (const { a, b, sources } of pairs.values()) {
    const net = sum(sources.map((s) => s.amountPaise))
    if (net === 0) continue
    out.push(
      net > 0
        ? { fromId: a, toId: b, amountPaise: net, sources }
        : { fromId: b, toId: a, amountPaise: -net, sources: sources.map((s) => ({ ...s, amountPaise: -s.amountPaise })) },
    )
  }
  return out.sort((x, y) => y.amountPaise - x.amountPaise || (x.fromId < y.fromId ? -1 : x.fromId > y.fromId ? 1 : x.toId < y.toId ? -1 : 1))
}

/* ---------- One member's ledger ---------- */

export type StatementLine = {
  entry: JournalEntry
  expense: LedgerExpense | null
  /** This member's postings in the entry. */
  postings: Posting[]
  /** What the entry did to their balance. */
  amountPaise: number
  /** Their balance after it. */
  balancePaise: number
  /** An expense entry posted after an earlier one for the same expense was reversed. */
  repost: boolean
}

export type MemberLedger = {
  memberId: string
  position: Position
  /** Approved expenses they paid for: the expense and what they were credited. */
  paid: { expense: LedgerExpense; entry: JournalEntry; amountPaise: number }[]
  /** Their shares of approved expenses. */
  shares: { expense: LedgerExpense; entry: JournalEntry; sharePaise: number }[]
  /** Debts owed to them, and what they owe. */
  owedToThem: Debt[]
  theyOwe: Debt[]
  owedToThemPaise: number
  theyOwePaise: number
  /** Every entry that touched their account, in the order posted, with their running balance. */
  statement: StatementLine[]
}

export function memberLedger(ledger: GroupLedger, memberId: string, allDebts: Debt[] = debts(ledger)): MemberLedger {
  const expenses = new Map(ledger.expenses.map((e) => [e.id, e]))
  const position = positions(ledger).get(memberId) ?? { memberId, paidPaise: 0, sharePaise: 0, balancePaise: 0 }
  const paid: MemberLedger['paid'] = []
  const shares: MemberLedger['shares'] = []
  for (const entry of entriesInForce(ledger)) {
    const expense = expenses.get(entry.expenseId)
    if (!expense) continue
    for (const p of entry.postings) {
      if (p.memberId !== memberId) continue
      if (p.kind === 'paid') paid.push({ expense, entry, amountPaise: p.amountPaise })
      else shares.push({ expense, entry, sharePaise: -p.amountPaise })
    }
  }
  const newestFirst = <T extends { expense: LedgerExpense; entry: JournalEntry }>(a: T, b: T) =>
    b.expense.expenseDate.localeCompare(a.expense.expenseDate) || b.entry.id - a.entry.id
  paid.sort(newestFirst)
  shares.sort(newestFirst)

  const statement: StatementLine[] = []
  const seenExpense = new Set<string>()
  let balance = 0
  for (const entry of ledger.entries) {
    const mine = entry.postings.filter((p) => p.memberId === memberId)
    const repost = entry.kind === 'expense' && seenExpense.has(entry.expenseId)
    if (entry.kind === 'expense') seenExpense.add(entry.expenseId)
    if (mine.length === 0) continue
    const amount = sum(mine.map((p) => p.amountPaise))
    balance += amount
    statement.push({ entry, expense: expenses.get(entry.expenseId) ?? null, postings: mine, amountPaise: amount, balancePaise: balance, repost })
  }

  const owedToThem = allDebts.filter((d) => d.toId === memberId)
  const theyOwe = allDebts.filter((d) => d.fromId === memberId)
  return {
    memberId,
    position,
    paid,
    shares,
    owedToThem,
    theyOwe,
    owedToThemPaise: sum(owedToThem.map((d) => d.amountPaise)),
    theyOwePaise: sum(theyOwe.map((d) => d.amountPaise)),
    statement,
  }
}

/* ---------- How each share was worked out ---------- */

/** "1 paisa", "3 paise" */
export function paiseLabel(paise: number): string {
  return `${paise} ${paise === 1 ? 'paisa' : 'paise'}`
}

/** floor(a × b / c) for whole numbers whose product stays exact. */
function floorShare(amount: number, weight: number, totalWeight: number): number {
  const exact = amount * weight
  return (exact - (exact % totalWeight)) / totalWeight
}

export type ShareLine = {
  memberId: string
  sharePaise: number
  /** What the share was worked out from: "Equal share of ₹900 between 3", "25% of ₹1,000", "Pasta ₹400 ÷ 2"… */
  basis: string[]
  /** Leftover paise from rounding down that went to this person (largest remainder). */
  leftoverPaise: number
}

export type Explanation = {
  /** "Split equally", "Split by percentage"… */
  method: string
  /** One line about the whole calculation. */
  summary: string
  /** Paise left over after rounding everyone down, given one each to the largest remainders. */
  leftoverPaise: number
  people: ShareLine[]
}

/**
 * How every share of an expense was worked out, from what was stored with it (percentages, numbers
 * of shares, items and units). The shares themselves are the stored ones, exactly as posted; this
 * only says where each came from, including the paise that rounding gave to the largest remainders.
 */
export function explainExpense(expense: LedgerExpense): Explanation {
  const total = formatPaise(expense.totalPaise)
  const method = SPLIT_TYPES[expense.splitType].summary
  const n = expense.participants.length
  const byWeight = (weightOf: (p: LedgerParticipant) => number | null, describe: (p: LedgerParticipant, weight: number, totalWeight: number) => string) => {
    const weights = expense.participants.map((p) => weightOf(p))
    if (weights.some((w) => w === null || w < 1)) return null
    const totalWeight = sum(weights as number[])
    return expense.participants.map((p, i): ShareLine => {
      const weight = weights[i] as number
      const base = floorShare(expense.totalPaise, weight, totalWeight)
      const leftover = p.sharePaise - base
      // A share that isn't base (+ a paisa or so) wasn't worked out this way: say only what it is.
      const plausible = leftover >= 0 && leftover < expense.participants.length
      return { memberId: p.memberId, sharePaise: p.sharePaise, basis: plausible ? [describe(p, weight, totalWeight)] : [], leftoverPaise: plausible ? leftover : 0 }
    })
  }

  let people: ShareLine[] | null = null
  let summary: string
  switch (expense.splitType) {
    case 'SPLIT':
      people = byWeight(
        () => 1,
        () => `Equal share: ${total} ÷ ${n}`,
      )
      summary = `${total} divided equally between ${n} ${n === 1 ? 'person' : 'people'}.`
      break
    case 'PERCENTAGE':
      people = byWeight(
        (p) => p.percentageBasisPoints,
        (p) => `${formatBasisPoints(p.percentageBasisPoints ?? 0)} of ${total}`,
      )
      summary = `Percentages of ${total}, adding up to 100%.`
      break
    case 'SHARES': {
      const totalShares = sum(expense.participants.map((p) => p.shareCount ?? 0))
      people = byWeight(
        (p) => p.shareCount,
        (p) => `${p.shareCount} of ${totalShares} ${totalShares === 1 ? 'share' : 'shares'} of ${total}`,
      )
      summary = `${total} divided in proportion to ${totalShares} shares.`
      break
    }
    case 'UNEQUAL':
      people = expense.participants.map((p) => ({ memberId: p.memberId, sharePaise: p.sharePaise, basis: [`Exact amount entered: ${formatPaise(p.sharePaise)}`], leftoverPaise: 0 }))
      summary = `Exact amounts entered for each person, adding up to ${total}.`
      break
    case 'DUTCH': {
      const lines = new Map(expense.participants.map((p) => [p.memberId, { basis: [] as string[], leftover: 0 }]))
      for (const item of expense.items) {
        const sharers = item.consumers.length
        const base = item.split === 'equal' ? floorShare(item.amountPaise, 1, sharers) : 0
        for (const c of item.consumers) {
          const line = lines.get(c.memberId)
          if (!line) continue
          if (item.split === 'units') {
            line.basis.push(`${item.name}: ${c.units ?? 0} × ${formatPaise(item.unitPricePaise)} = ${formatPaise(c.sharePaise)}`)
          } else {
            const leftover = c.sharePaise - base
            if (leftover > 0) line.leftover += leftover
            line.basis.push(
              sharers === 1
                ? `${item.name}: ${formatPaise(c.sharePaise)}`
                : `${item.name}: ${formatPaise(item.amountPaise)} ÷ ${sharers} = ${formatPaise(c.sharePaise)}${leftover > 0 ? ` (incl. ${paiseLabel(leftover)} left over)` : ''}`,
            )
          }
        }
      }
      people = expense.participants.map((p) => {
        const line = lines.get(p.memberId)
        return { memberId: p.memberId, sharePaise: p.sharePaise, basis: line?.basis ?? [], leftoverPaise: line?.leftover ?? 0 }
      })
      summary = `${expense.items.length} ${expense.items.length === 1 ? 'item' : 'items'} adding up to ${total}, each shared by the people who had it.`
      break
    }
  }
  people ??= expense.participants.map((p) => ({ memberId: p.memberId, sharePaise: p.sharePaise, basis: [], leftoverPaise: 0 }))
  return { method, summary, leftoverPaise: sum(people.map((p) => p.leftoverPaise)), people }
}

/* ---------- Names ---------- */

/** How to name a member in the ledger: "You", their name, or "Someone". */
export function ledgerName(member: Pick<LedgerMember, 'userId' | 'name'> | undefined, myUserId: string | null): string {
  if (!member) return 'Someone'
  if (myUserId && member.userId === myUserId) return 'You'
  return member.name ?? 'Someone'
}

/** "(invited)", "(left)" or "(removed)" for people who aren't current members. */
export function memberStatusNote(member: Pick<LedgerMember, 'status' | 'userId'> | undefined): string | null {
  if (!member) return null
  switch (member.status) {
    case 'pending':
      return 'invited'
    case 'left':
      return 'left'
    case 'removed':
      return member.userId ? 'removed' : 'invitation closed'
    default:
      return null
  }
}

/** "+₹600" / "−₹300" / "₹0": a signed amount for the ledger's columns. */
export function formatSigned(paise: number): string {
  if (paise === 0) return formatPaise(0)
  return paise > 0 ? `+${formatPaise(paise)}` : `−${formatPaise(-paise)}`
}

/** "1 Dec 2026", for a YYYY-MM-DD date (a calendar date: no time zone shifts it). */
export function formatLedgerDate(ymd: string): string {
  const date = new Date(`${ymd}T00:00:00Z`)
  if (Number.isNaN(date.getTime())) return ymd
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

/** Names every member of the ledger for this viewer: "You", their name, or "Someone". */
export function namer(ledger: Pick<GroupLedger, 'members'>, myUserId: string | null): (memberId: string) => string {
  const byId = new Map(ledger.members.map((m) => [m.memberId, m]))
  return (memberId) => ledgerName(byId.get(memberId), myUserId)
}

/**
 * Why a reversal was posted: the expense was changed (it was posted again straight after), or it
 * stopped being approved (nothing was posted in its place).
 */
export function reversalReason(ledger: Pick<GroupLedger, 'entries'>, reversal: JournalEntry): 'changed' | 'unapproved' {
  const next = ledger.entries.find((e) => e.expenseId === reversal.expenseId && e.id > reversal.id)
  return next?.kind === 'expense' ? 'changed' : 'unapproved'
}

/** What a journal entry is, in a statement: its title, and a note for a correction. */
export function entryLabel(ledger: GroupLedger, entry: JournalEntry): { title: string; note: string | null } {
  const title = ledger.expenses.find((e) => e.id === entry.expenseId)?.title ?? entry.description
  if (entry.kind === 'reversal') {
    return {
      title,
      note:
        reversalReason(ledger, entry) === 'changed'
          ? `Entry #${entry.reversesEntryId} undone: the expense was changed`
          : `Entry #${entry.reversesEntryId} undone: the expense is no longer approved`,
    }
  }
  const earlier = ledger.entries.some((e) => e.expenseId === entry.expenseId && e.kind === 'expense' && e.id < entry.id)
  return { title, note: earlier ? 'Posted again, as changed' : null }
}
