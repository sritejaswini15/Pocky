import { z } from 'zod'
import { EXPENSE_CATEGORIES, type ExpenseCategory } from './expenses'
import { describeGroupError } from './groups'
import { categoryOf, personalCategorySchema, type PersonalCategory } from './personalCategories'
import { isPaymentMethod, type PaymentMethod } from './personalExpenses'
import {
  entryLabel,
  entrySource,
  entrySchema,
  expenseSchema,
  memberSchema,
  refundSchema,
  settlementSchema,
  toEntry,
  toExpense,
  toMember,
  toRefund,
  toSettlement,
  type GroupPlan,
  type JournalEntry,
  type LedgerExpense,
  type LedgerMember,
  type LedgerRefund,
  type LedgerSettlement,
  type Transfer,
} from './ledger'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Your personal ledger: every money event that affects you, in one place. It is read from postings,
 * never from a stored balance (get_personal_ledger):
 *
 *   - your postings in every group you are or were in (expenses you paid for or are in, payments
 *     you made or received, refunds, and the reversals that corrected any of them), and
 *   - your own books: your personal expenses, each posted as spending debited and the money it was
 *     paid with credited, and corrected by reversal when you edit or delete one. They are only
 *     ever in your own books, never a group's: personal spending and group contributions are
 *     told apart by every transaction's scope, and added up separately.
 *
 * Each journal entry becomes one transaction, described from your side:
 *
 *   spending  what it did to what you've spent: your share of an expense, a personal expense
 *             (positive); your part of a refund (negative)
 *   balance   what it did to your balance with others, the sum of your postings: positive when you
 *             are owed more or owe less (you paid for others, paid someone back, got a refund on your
 *             share that someone else received), negative the other way
 *   cash      money that left your pocket (negative) or came into it (positive)
 *
 * Pending items (expenses waiting for approval, payments waiting to be confirmed) are worked out the
 * same way but kept apart: they aren't in any balance until they're posted.
 *
 * Money is integer paise throughout.
 * ---------------------------------------------------------------------------------------------- */

export type PersonalGroup = {
  groupId: string
  /** Your membership in it. */
  memberId: string
  membershipStatus: 'active' | 'left' | 'removed'
  name: string
  emoji: string | null
  theme: string
  groupStatus: 'active' | 'archived'
}

export type PersonalExpense = {
  id: string
  title: string
  description: string | null
  /** A personal category's id (built in, or one of yours): see `categories`. */
  category: string
  /** Where it was paid (Phase 9A). */
  merchant: string | null
  /** How it was paid; null on an expense from before Phase 9A that hasn't been edited. */
  paymentMethod: PaymentMethod | null
  amountPaise: number
  /** YYYY-MM-DD */
  date: string
  status: 'recorded' | 'deleted'
  /** Its latest version: an edit is made from it. */
  version: number
  /** The receipt attached to it. */
  receiptId: string | null
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/** A category as a transaction shows it: group expenses' and personal expenses' alike. */
export type CategoryTag = { key: string; label: string; emoji: string }

export type PersonalPosting = { account: 'spending' | 'wallet'; amountPaise: number }

export type PersonalEntry = {
  id: number
  kind: 'expense' | 'reversal'
  personalExpenseId: string
  reversesEntryId: number | null
  description: string
  entryDate: string
  postedAt: string
  postings: PersonalPosting[]
}

type InGroup<T> = T & { groupId: string }

export type PersonalBooks = {
  groups: PersonalGroup[]
  /** Everyone named in your entries, expenses, payments and refunds (you included). */
  members: InGroup<LedgerMember>[]
  /** Group journal entries with a posting on one of your accounts, in the order posted. */
  entries: InGroup<JournalEntry>[]
  expenses: InGroup<LedgerExpense>[]
  refunds: InGroup<LedgerRefund>[]
  settlements: InGroup<LedgerSettlement>[]
  personalExpenses: PersonalExpense[]
  /** Your personal journal, in the order posted. */
  personalEntries: PersonalEntry[]
  /** The built-in personal categories, then yours (deleted ones too, marked). */
  personalCategories: PersonalCategory[]
}

/* ---------- Reading ---------- */

const int = z.number().int()
const withGroup = { group_id: z.string() }

const booksSchema = z.object({
  groups: z.array(
    z.object({
      group_id: z.string(),
      member_id: z.string(),
      membership_status: z.enum(['active', 'left', 'removed']),
      name: z.string(),
      emoji: z.string().nullable(),
      theme: z.string(),
      group_status: z.enum(['active', 'archived']),
    }),
  ),
  members: z.array(memberSchema.extend(withGroup)),
  entries: z.array(entrySchema.extend(withGroup)),
  expenses: z.array(expenseSchema.extend(withGroup)),
  refunds: z.array(refundSchema.extend(withGroup)),
  settlements: z.array(settlementSchema.extend(withGroup)),
  personal_expenses: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      description: z.string().nullable(),
      category: z.string(),
      merchant: z.string().nullable(),
      payment_method: z.string().nullable(),
      amount_paise: int,
      expense_date: z.string(),
      status: z.enum(['recorded', 'deleted']),
      version: int,
      receipt_id: z.string().nullable(),
      created_at: z.string(),
      updated_at: z.string(),
      deleted_at: z.string().nullable(),
    }),
  ),
  personal_entries: z.array(
    z.object({
      id: int,
      kind: z.enum(['expense', 'reversal']),
      personal_expense_id: z.string(),
      reverses_entry_id: int.nullable(),
      description: z.string(),
      entry_date: z.string(),
      posted_at: z.string(),
      postings: z.array(z.object({ account: z.enum(['spending', 'wallet']), amount_paise: int })),
    }),
  ),
  personal_categories: z.array(personalCategorySchema),
})

/** get_personal_ledger's JSON → your books. Throws if it isn't the expected shape. */
export function parsePersonalLedger(json: unknown): PersonalBooks {
  const raw = booksSchema.parse(json)
  return {
    groups: raw.groups.map((g) => ({
      groupId: g.group_id,
      memberId: g.member_id,
      membershipStatus: g.membership_status,
      name: g.name,
      emoji: g.emoji,
      theme: g.theme,
      groupStatus: g.group_status,
    })),
    members: raw.members.map((m) => ({ ...toMember(m), groupId: m.group_id })),
    entries: raw.entries.map((j) => ({ ...toEntry(j), groupId: j.group_id })),
    expenses: raw.expenses.map((e) => ({ ...toExpense(e), groupId: e.group_id })),
    refunds: raw.refunds.map((r) => ({ ...toRefund(r), groupId: r.group_id })),
    settlements: raw.settlements.map((s) => ({ ...toSettlement(s), groupId: s.group_id })),
    personalExpenses: raw.personal_expenses.map((e) => ({
      id: e.id,
      title: e.title,
      description: e.description,
      category: e.category,
      merchant: e.merchant,
      paymentMethod: isPaymentMethod(e.payment_method) ? e.payment_method : null,
      amountPaise: e.amount_paise,
      date: e.expense_date,
      status: e.status,
      version: e.version,
      receiptId: e.receipt_id,
      createdAt: e.created_at,
      updatedAt: e.updated_at,
      deletedAt: e.deleted_at,
    })),
    personalEntries: raw.personal_entries.map((j) => ({
      id: j.id,
      kind: j.kind,
      personalExpenseId: j.personal_expense_id,
      reversesEntryId: j.reverses_entry_id,
      description: j.description,
      entryDate: j.entry_date,
      postedAt: j.posted_at,
      postings: j.postings.map((p) => ({ account: p.account, amountPaise: p.amount_paise })),
    })),
    personalCategories: raw.personal_categories,
  }
}

/** A group expense's category, as a transaction shows it. */
export function groupCategoryTag(category: ExpenseCategory): CategoryTag {
  const c = EXPENSE_CATEGORIES[Object.hasOwn(EXPENSE_CATEGORIES, category) ? category : 'other']
  return { key: category, label: c.label, emoji: c.emoji }
}

/** A personal expense's category, as a transaction shows it. */
export function personalCategoryTag(books: Pick<PersonalBooks, 'personalCategories'>, id: string): CategoryTag {
  const c = categoryOf(books.personalCategories, id)
  return { key: c.id, label: c.name, emoji: c.emoji }
}

/** Your books (null when signed out). */
export async function fetchPersonalLedger(client: PockyClient, signal?: AbortSignal): Promise<PersonalBooks | null> {
  let query = client.rpc('get_personal_ledger')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  if (data === null || data === undefined) return null
  return parsePersonalLedger(data)
}

/* ---------- Transactions ---------- */

export type TransactionType = 'personal_expense' | 'group_share' | 'paid_for_others' | 'settlement_paid' | 'settlement_received' | 'refund' | 'adjustment'

export const TRANSACTION_TYPES: Record<TransactionType, { label: string; plural: string; emoji: string }> = {
  personal_expense: { label: 'Personal expense', plural: 'Personal expenses', emoji: '🧾' },
  group_share: { label: 'Your share', plural: 'Your shares of group expenses', emoji: '👯' },
  paid_for_others: { label: 'Paid for others', plural: 'Paid on behalf of others', emoji: '💸' },
  settlement_paid: { label: 'Settlement paid', plural: 'Settlements paid', emoji: '🤝' },
  settlement_received: { label: 'Settlement received', plural: 'Settlements received', emoji: '🤝' },
  refund: { label: 'Refund', plural: 'Refunds', emoji: '↩️' },
  adjustment: { label: 'Adjustment', plural: 'Adjustments', emoji: '✏️' },
}

export const TRANSACTION_TYPE_KEYS = Object.keys(TRANSACTION_TYPES) as TransactionType[]

/**
 * Which way money went, from your side:
 *   paid      money left your pocket (a personal expense, a bill you paid, a payment you made)
 *   received  money came to you (a payment you received, a refund you got back)
 *   owe       no money moved for you, and you owe more (your share of something someone else paid)
 *   owed      no money moved for you, and you're owed more (a refund someone else got, on your share)
 *   none      a correction
 */
export type Direction = 'paid' | 'received' | 'owe' | 'owed' | 'none'

export const DIRECTIONS: Record<Direction, string> = {
  paid: 'You paid',
  received: 'You received',
  owe: 'You owe',
  owed: 'Owed to you',
  none: 'Correction',
}

/** One part of a transaction, e.g. a bill you paid is your share and what you paid for the others. */
export type Component = { type: TransactionType; amountPaise: number }

export type Transaction = {
  /** g:<entry> (a group entry), p:<entry> (a personal entry), pe:<expense> / ps:<payment> (pending). */
  key: string
  status: 'confirmed' | 'pending'
  scope: 'personal' | 'group'
  /** What it is: an expense of a group, a payment, a refund, a personal expense, or a correction. */
  source: 'group_expense' | 'settlement' | 'refund' | 'personal_expense'
  correction: 'reversal' | 'repost' | null
  /** The main type (for its label) and every type it counts as (for filtering). */
  type: TransactionType
  types: TransactionType[]
  components: Component[]
  title: string
  /** e.g. "Entry #12 undone: the expense was changed", "Waiting for Rahul to confirm". */
  note: string | null
  /** YYYY-MM-DD */
  date: string
  postedAt: string
  category: CategoryTag | null
  group: PersonalGroup | null
  direction: Direction
  /** The headline amount (never negative): what you paid, received, owe or are owed. */
  amountPaise: number
  spendingPaise: number
  balancePaise: number
  cashPaise: number
  /** Your balance with others after it (confirmed transactions, in date order). */
  runningBalancePaise: number | null
  /** Where it came from. */
  entryId: number | null
  personalEntryId: number | null
  reversesEntryId: number | null
  expenseId: string | null
  settlementId: string | null
  refundId: string | null
  personalExpenseId: string | null
}

const sum = (values: Iterable<number>) => {
  let total = 0
  for (const v of values) total += v
  return total
}

/** Names people for this viewer: "You", their name, or "Someone". */
export function personalNamer(books: Pick<PersonalBooks, 'members'>, myUserId: string | null): (memberId: string) => string {
  const byId = new Map(books.members.map((m) => [m.memberId, m]))
  return (memberId) => {
    const m = byId.get(memberId)
    if (!m) return 'Someone'
    if (myUserId && m.userId === myUserId) return 'You'
    return m.name ?? 'Someone'
  }
}

/** How a group entry's postings on your account split into what you spent, your balance and your cash. */
export function effects(postings: { kind: string; amountPaise: number }[]) {
  // (Debits are negated posting by posting, so an empty sum is 0, never −0.)
  const total = (kind: string, sign = 1) => sum(postings.filter((p) => p.kind === kind).map((p) => sign * p.amountPaise))
  const paid = total('paid')
  const share = total('share', -1)
  const sent = total('payment_sent')
  const received = total('payment_received', -1)
  const refundReceived = total('refund_received', -1)
  const refundShare = total('refund_share')
  return {
    paid,
    share,
    sent,
    received,
    refundReceived,
    refundShare,
    spending: share - refundShare,
    balance: sum(postings.map((p) => p.amountPaise)),
    cash: received + refundReceived - paid - sent,
  }
}

type Draft = Omit<Transaction, 'runningBalancePaise'>

/** An expense's components and headline, from what you paid and your share of it. */
function expenseParts(paid: number, share: number): Pick<Draft, 'type' | 'types' | 'components' | 'direction' | 'amountPaise'> {
  const components: Component[] = []
  if (share > 0) components.push({ type: 'group_share', amountPaise: share })
  if (paid > share) components.push({ type: 'paid_for_others', amountPaise: paid - share })
  const type: TransactionType = paid > share ? 'paid_for_others' : 'group_share'
  return { type, types: components.map((c) => c.type), components, direction: paid > 0 ? 'paid' : 'owe', amountPaise: paid > 0 ? paid : share }
}

/** A refund's headline: what you got back, or your part of what someone else got back. */
function refundParts(refundReceived: number, refundShare: number): Pick<Draft, 'type' | 'types' | 'components' | 'direction' | 'amountPaise'> {
  return {
    type: 'refund',
    types: ['refund'],
    components: [{ type: 'refund', amountPaise: refundReceived > 0 ? refundReceived : refundShare }],
    direction: refundReceived > 0 ? 'received' : 'owed',
    amountPaise: refundReceived > 0 ? refundReceived : refundShare,
  }
}

/** A payment's headline: what you paid, or what you received. */
function paymentParts(sent: number, received: number): Pick<Draft, 'type' | 'types' | 'components' | 'direction' | 'amountPaise'> {
  const type: TransactionType = sent > 0 ? 'settlement_paid' : 'settlement_received'
  const amount = sent > 0 ? sent : received
  return { type, types: [type], components: [{ type, amountPaise: amount }], direction: sent > 0 ? 'paid' : 'received', amountPaise: amount }
}

function partsFor(source: 'expense' | 'settlement' | 'refund', fx: ReturnType<typeof effects>) {
  return source === 'settlement' ? paymentParts(fx.sent, fx.received) : source === 'refund' ? refundParts(fx.refundReceived, fx.refundShare) : expenseParts(fx.paid, fx.share)
}

const NO_REFS = { entryId: null, personalEntryId: null, reversesEntryId: null, expenseId: null, settlementId: null, refundId: null, personalExpenseId: null }

/**
 * Every transaction in your ledger, newest first: one per journal entry that touched your accounts
 * (group and personal), with the running balance, then the pending ones (also newest first).
 */
export function personalTransactions(books: PersonalBooks, myUserId: string | null): { confirmed: Transaction[]; pending: Transaction[] } {
  const groups = new Map(books.groups.map((g) => [g.groupId, g]))
  const myMembers = new Set(books.groups.map((g) => g.memberId))
  const expenses = new Map(books.expenses.map((e) => [e.id, e]))
  const settlements = new Map(books.settlements.map((s) => [s.id, s]))
  const personal = new Map(books.personalExpenses.map((e) => [e.id, e]))
  const nameOf = personalNamer(books, myUserId)
  const drafts: Draft[] = []

  // Each group's entries, for labelling corrections.
  const byGroup = new Map<string, InGroup<JournalEntry>[]>()
  for (const e of books.entries) byGroup.set(e.groupId, [...(byGroup.get(e.groupId) ?? []), e])
  const groupBooks = (groupId: string) => ({
    entries: byGroup.get(groupId) ?? [],
    expenses: books.expenses.filter((e) => e.groupId === groupId),
    settlements: books.settlements.filter((s) => s.groupId === groupId),
  })
  const entriesById = new Map(books.entries.map((e) => [e.id, e]))

  for (const entry of books.entries) {
    const mine = entry.postings.filter((p) => myMembers.has(p.memberId))
    if (mine.length === 0) continue
    const fx = effects(mine)
    const source = entrySource(entry)
    const group = groups.get(entry.groupId) ?? null
    const expense = entry.expenseId ? expenses.get(entry.expenseId) : undefined
    const label = entryLabel(groupBooks(entry.groupId), entry, nameOf)
    const base = {
      key: `g:${entry.id}`,
      ...NO_REFS,
      status: 'confirmed' as const,
      scope: 'group' as const,
      source: source === 'expense' ? ('group_expense' as const) : source,
      correction: entry.kind === 'reversal' ? ('reversal' as const) : label.note ? ('repost' as const) : null,
      title: label.title,
      note: label.note,
      date: entry.entryDate,
      postedAt: entry.postedAt,
      category: expense ? groupCategoryTag(expense.category) : null,
      group,
      spendingPaise: fx.spending,
      balancePaise: fx.balance,
      cashPaise: fx.cash,
      entryId: entry.id,
      reversesEntryId: entry.reversesEntryId,
      expenseId: entry.expenseId,
      settlementId: entry.settlementId,
      refundId: entry.refundId,
    }
    if (entry.kind === 'reversal') {
      // Its amount is the headline of what it undid, from your side.
      const undone = entry.reversesEntryId ? entriesById.get(entry.reversesEntryId) : undefined
      const amount = undone ? partsFor(source, effects(undone.postings.filter((p) => myMembers.has(p.memberId)))).amountPaise : Math.abs(fx.balance)
      drafts.push({ ...base, type: 'adjustment', types: ['adjustment'], components: [{ type: 'adjustment', amountPaise: amount }], direction: 'none', amountPaise: amount })
    } else {
      const settlement = entry.settlementId ? settlements.get(entry.settlementId) : undefined
      drafts.push({ ...base, ...partsFor(source, fx), note: label.note ?? settlement?.note ?? null })
    }
  }

  const personalEntries = new Map(books.personalEntries.map((e) => [e.id, e]))
  for (const entry of books.personalEntries) {
    const expense = personal.get(entry.personalExpenseId)
    const spending = sum(entry.postings.filter((p) => p.account === 'spending').map((p) => p.amountPaise))
    const wallet = sum(entry.postings.filter((p) => p.account === 'wallet').map((p) => p.amountPaise))
    const repost = entry.kind === 'expense' && books.personalEntries.some((e) => e.personalExpenseId === entry.personalExpenseId && e.kind === 'expense' && e.id < entry.id)
    const undone = entry.reversesEntryId ? personalEntries.get(entry.reversesEntryId) : undefined
    const later = books.personalEntries.find((e) => e.personalExpenseId === entry.personalExpenseId && e.id > entry.id && e.kind === 'expense')
    const reversalNote = `Entry #${entry.reversesEntryId} undone: ${later ? 'the expense was changed' : 'the expense was deleted'}`
    drafts.push({
      ...NO_REFS,
      key: `p:${entry.id}`,
      status: 'confirmed',
      scope: 'personal',
      source: 'personal_expense',
      correction: entry.kind === 'reversal' ? 'reversal' : repost ? 'repost' : null,
      type: entry.kind === 'reversal' ? 'adjustment' : 'personal_expense',
      types: [entry.kind === 'reversal' ? 'adjustment' : 'personal_expense'],
      components: [{ type: entry.kind === 'reversal' ? 'adjustment' : 'personal_expense', amountPaise: Math.abs(spending) }],
      title: expense?.title ?? entry.description,
      note: entry.kind === 'reversal' ? reversalNote : repost ? 'Posted again, as changed' : null,
      date: entry.entryDate,
      postedAt: entry.postedAt,
      category: expense ? personalCategoryTag(books, expense.category) : null,
      group: null,
      direction: entry.kind === 'reversal' ? 'none' : 'paid',
      amountPaise: entry.kind === 'reversal' ? Math.abs(sum((undone?.postings ?? entry.postings).filter((p) => p.account === 'spending').map((p) => p.amountPaise))) : spending,
      spendingPaise: spending,
      balancePaise: 0,
      cashPaise: wallet,
      personalEntryId: entry.id,
      reversesEntryId: entry.reversesEntryId,
      personalExpenseId: entry.personalExpenseId,
    })
  }

  // Running balance: in date order (then the order posted).
  const chronological = [...drafts].sort(chronologically)
  let running = 0
  const runningByKey = new Map<string, number>()
  for (const d of chronological) {
    running += d.balancePaise
    runningByKey.set(d.key, running)
  }
  const confirmed = chronological.reverse().map((d): Transaction => ({ ...d, runningBalancePaise: runningByKey.get(d.key)! }))

  return { confirmed, pending: pendingTransactions(books, myUserId) }
}

type Ordered = Pick<Transaction, 'date' | 'postedAt' | 'key' | 'scope' | 'entryId' | 'personalEntryId'>

/**
 * Oldest first: by date, then when it was posted, then in the order the journal posted it (a
 * reversal and the entry posted again in its place share a posting time, so the entry number
 * decides).
 */
export function chronologically(a: Ordered, b: Ordered): number {
  const seq = (t: Ordered) => t.entryId ?? t.personalEntryId ?? 0
  return (
    a.date.localeCompare(b.date) ||
    a.postedAt.localeCompare(b.postedAt) ||
    (a.scope === b.scope ? seq(a) - seq(b) : a.scope.localeCompare(b.scope)) ||
    a.key.localeCompare(b.key)
  )
}

/** Expenses waiting for approval and payments waiting to be confirmed, as they would count: not in any balance. */
function pendingTransactions(books: PersonalBooks, myUserId: string | null): Transaction[] {
  const groups = new Map(books.groups.map((g) => [g.groupId, g]))
  const myMembers = new Set(books.groups.map((g) => g.memberId))
  const nameOf = personalNamer(books, myUserId)
  const out: Transaction[] = []
  for (const e of books.expenses) {
    // Waiting for answers, or disputed (Phase 8): in no balance until everyone in it agrees.
    if (e.status === 'approved') continue
    const paid = myMembers.has(e.paidBy) ? e.totalPaise : 0
    const share = sum(e.participants.filter((p) => myMembers.has(p.memberId)).map((p) => p.sharePaise))
    out.push({
      ...NO_REFS,
      key: `pe:${e.id}`,
      status: 'pending',
      scope: 'group',
      source: 'group_expense',
      correction: null,
      ...expenseParts(paid, share),
      title: e.title,
      note: e.status === 'disputed' ? 'Disputed: not in any balance until it is corrected and approved' : 'Waiting for approval: not in any balance yet',
      date: e.expenseDate,
      postedAt: e.createdAt,
      category: groupCategoryTag(e.category),
      group: groups.get(e.groupId) ?? null,
      spendingPaise: share,
      balancePaise: paid - share,
      cashPaise: -paid,
      runningBalancePaise: null,
      expenseId: e.id,
    })
  }
  for (const s of books.settlements) {
    if (s.status !== 'pending') continue
    const paid = myMembers.has(s.fromId)
    const waitingFor = paid ? nameOf(s.toId) : 'you'
    out.push({
      ...NO_REFS,
      key: `ps:${s.id}`,
      status: 'pending',
      scope: 'group',
      source: 'settlement',
      correction: null,
      type: paid ? 'settlement_paid' : 'settlement_received',
      types: [paid ? 'settlement_paid' : 'settlement_received'],
      components: [{ type: paid ? 'settlement_paid' : 'settlement_received', amountPaise: s.amountPaise }],
      title: `${nameOf(s.fromId)} paid ${nameOf(s.toId) === 'You' ? 'you' : nameOf(s.toId)}`,
      note: `Waiting for ${waitingFor} to confirm: not in any balance yet`,
      date: s.date,
      postedAt: s.createdAt,
      category: null,
      group: groups.get(s.groupId) ?? null,
      direction: paid ? 'paid' : 'received',
      amountPaise: s.amountPaise,
      spendingPaise: 0,
      balancePaise: paid ? s.amountPaise : -s.amountPaise,
      cashPaise: paid ? -s.amountPaise : s.amountPaise,
      runningBalancePaise: null,
      settlementId: s.id,
    })
  }
  return out.sort((a, b) => chronologically(b, a))
}

/* ---------- Where you stand ---------- */

export type Standing = {
  /** Your balance with others across all your groups: the sum of your postings. */
  balancePaise: number
  /** The groups where you owe, and where you're owed. */
  youOwePaise: number
  owedToYouPaise: number
  /** Your balance in each group. */
  byGroup: { group: PersonalGroup; balancePaise: number }[]
}

export function standing(books: PersonalBooks): Standing {
  const myMembers = new Set(books.groups.map((g) => g.memberId))
  const byGroup = books.groups.map((group) => ({
    group,
    balancePaise: sum(
      books.entries.filter((e) => e.groupId === group.groupId).flatMap((e) => e.postings.filter((p) => myMembers.has(p.memberId)).map((p) => p.amountPaise)),
    ),
  }))
  return {
    balancePaise: sum(byGroup.map((g) => g.balancePaise)),
    youOwePaise: sum(byGroup.map((g) => Math.max(0, -g.balancePaise))),
    owedToYouPaise: sum(byGroup.map((g) => Math.max(0, g.balancePaise))),
    byGroup,
  }
}

/**
 * Your part in each group's settlement plan: whom you should pay and who should pay you, in the
 * order of your groups, each group's largest payments first.
 */
export function mySettlementPlan(books: Pick<PersonalBooks, 'groups'>, plans: GroupPlan[]): { group: PersonalGroup; transfer: Transfer }[] {
  const byGroup = new Map(plans.map((p) => [p.groupId, p.plan]))
  return books.groups.flatMap((group) =>
    (byGroup.get(group.groupId) ?? []).filter((t) => t.fromId === group.memberId || t.toId === group.memberId).map((transfer) => ({ group, transfer })),
  )
}

/* ---------- Filters ---------- */

export type LedgerFilters = {
  /** YYYY-MM-DD, inclusive. */
  from: string
  to: string
  scope: 'all' | 'personal' | 'group'
  /** A category's key (a group category, a built-in personal one, or one of yours), or 'all'. */
  category: string
  groupId: string
  type: TransactionType | 'all'
  status: 'all' | 'confirmed' | 'pending'
}

export const NO_FILTERS: LedgerFilters = { from: '', to: '', scope: 'all', category: 'all', groupId: 'all', type: 'all', status: 'all' }

export function matches(t: Transaction, f: LedgerFilters): boolean {
  if (f.from && t.date < f.from) return false
  if (f.to && t.date > f.to) return false
  if (f.scope !== 'all' && t.scope !== f.scope) return false
  if (f.category !== 'all' && t.category?.key !== f.category) return false
  if (f.groupId !== 'all' && t.group?.groupId !== f.groupId) return false
  if (f.type !== 'all' && !t.types.includes(f.type)) return false
  if (f.status !== 'all' && t.status !== f.status) return false
  return true
}

/** How many filters are set (a date range counts once). */
export function activeFilterCount(f: LedgerFilters): number {
  return (
    (f.from || f.to ? 1 : 0) +
    (f.scope !== 'all' ? 1 : 0) +
    (f.category !== 'all' ? 1 : 0) +
    (f.groupId !== 'all' ? 1 : 0) +
    (f.type !== 'all' ? 1 : 0) +
    (f.status !== 'all' ? 1 : 0)
  )
}

/**
 * The running balance only means something over an unbroken run of transactions: everything, or
 * everything between two dates. Any other filter leaves gaps, so it isn't shown then.
 */
export function showsRunningBalance(f: LedgerFilters): boolean {
  return f.scope === 'all' && f.category === 'all' && f.groupId === 'all' && f.type === 'all' && f.status !== 'pending'
}

/** Your balance with others before the first day shown (₹0 with no start date). */
export function openingBalance(confirmed: Transaction[], from: string): number {
  if (!from) return 0
  return sum(confirmed.filter((t) => t.date < from).map((t) => t.balancePaise))
}

/* ---------- Totals ---------- */

export type Totals = {
  count: number
  /** What you spent: personal expenses and your shares, less refunds on them (corrections included). */
  spentPaise: number
  /** Of that, what you spent on your own (personal expenses), and your part of group spending. */
  personalSpentPaise: number
  groupSpentPaise: number
  /** What it all did to your balance with others. */
  balancePaise: number
  /** Each type's components added up (corrections are under 'adjustment'). */
  byType: Record<TransactionType, number>
}

export function totals(transactions: Transaction[]): Totals {
  const byType = Object.fromEntries(TRANSACTION_TYPE_KEYS.map((k) => [k, 0])) as Record<TransactionType, number>
  for (const t of transactions) {
    if (t.correction === 'reversal') {
      byType.adjustment += t.amountPaise
      continue
    }
    for (const c of t.components) byType[c.type] += c.amountPaise
  }
  return {
    count: transactions.length,
    spentPaise: sum(transactions.map((t) => t.spendingPaise)),
    personalSpentPaise: sum(transactions.filter((t) => t.scope === 'personal').map((t) => t.spendingPaise)),
    groupSpentPaise: sum(transactions.filter((t) => t.scope === 'group').map((t) => t.spendingPaise)),
    balancePaise: sum(transactions.map((t) => t.balancePaise)),
    byType,
  }
}

/**
 * The categories and groups that appear, for the filter menus. A group category and a personal one
 * with the same key (Food, Groceries…) are one choice.
 */
export function filterOptions(books: PersonalBooks): { groups: PersonalGroup[]; categories: CategoryTag[] } {
  const tags = new Map<string, CategoryTag>()
  for (const e of books.personalExpenses) if (!tags.has(e.category)) tags.set(e.category, personalCategoryTag(books, e.category))
  for (const e of books.expenses) if (!tags.has(e.category)) tags.set(e.category, groupCategoryTag(e.category))
  return {
    groups: [...books.groups].sort((a, b) => a.name.localeCompare(b.name)),
    categories: [...tags.values()].sort((a, b) => a.label.localeCompare(b.label)),
  }
}
