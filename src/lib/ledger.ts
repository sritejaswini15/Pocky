import { z } from 'zod'
import { CHARGE_LINE_KINDS, type ChargeLineKind } from '../../supabase/functions/_shared/bill-split.ts'
import { EXPENSE_CATEGORIES, formatBasisPoints, SPLIT_SUMMARIES, type ExpenseCategory, type ExpenseSplitType } from './expenses'
import { simplifyDebts, type Transfer } from './debtSimplification'
import { describeGroupError, type MemberStatus } from './groups'
import { formatPaise } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * A group's ledger in the app: its double-entry books (get_group_ledger) and everything worked out
 * from them for display. Balances are never stored anywhere: every figure here is a sum of journal
 * postings, so it can be traced back to the entries and expenses it came from.
 *
 *   Posting   an amount on one member's account: positive is a credit (the group owes them more),
 *             negative a debit (they owe more). 'paid': what they paid for an expense; 'share': their
 *             share of it; 'payment_sent' / 'payment_received': a payment to settle up, made or
 *             received; 'refund_received': money back on an expense that they got; 'refund_share':
 *             their part of it.
 *   Entry     one transaction: an approved expense ('expense'), a confirmed payment ('settlement'),
 *             a refund of an approved expense ('refund'), or the undoing of an earlier entry
 *             ('reversal', naming the same source). Its postings add up to zero.
 *   In force  an entry that hasn't been reversed: what counts now (an approved expense as it now
 *             stands, a confirmed payment, a refund).
 *
 * Money is integer paise; nothing here uses floating point.
 * ---------------------------------------------------------------------------------------------- */

/**
 * pending: waiting for answers · disputed: someone in it disputed it or asked for a correction ·
 * approved: everyone in it agreed (Phase 8), so it is posted. Pending and disputed expenses are in
 * nobody's balance.
 */
export type ExpenseStatus = 'approved' | 'pending' | 'disputed'
export type ReviewDecision = 'accepted' | 'disputed' | 'correction_requested'
/** member: themselves · proposer: by adding or correcting it · on_behalf: confirmed for someone invited · link: through a share link */
export type ResponseVia = 'member' | 'proposer' | 'on_behalf' | 'link'
export type VersionStatus = 'pending' | 'disputed' | 'approved' | 'superseded' | 'withdrawn'
export type VersionOrigin = 'created' | 'corrected' | 'legacy' | 'membership_merged'

/** One person's answer to a version of an expense. */
export type ReviewResponse = {
  memberId: string
  decision: ReviewDecision
  note: string | null
  suggestedSharePaise: number | null
  via: ResponseVia
  /** The account that gave it: themselves, or whoever confirmed for them; null through a link. */
  respondedBy: string | null
  respondedByName: string | null
  at: string
}

/** Where an expense's latest version stands (get_group_ledger's `review`). */
export type ExpenseReview = {
  version: number
  status: VersionStatus
  origin: VersionOrigin
  changeNote: string | null
  proposedBy: string | null
  proposedByName: string | null
  proposedAt: string
  /** Everyone who must agree: the people in it, in order, then whoever paid. */
  approvers: string[]
  /** Each person's latest answer to this version. */
  responses: ReviewResponse[]
  /** A correction of an approved expense, while it waits: what it would change. In no balance until approved. */
  proposal: { title: string; totalPaise: number; paidBy: string; participants: { memberId: string; sharePaise: number }[] } | null
}
export type PostingKind = 'paid' | 'share' | 'payment_sent' | 'payment_received' | 'refund_received' | 'refund_share'
export type EntryKind = 'expense' | 'settlement' | 'refund' | 'reversal'
/** What an entry is for (for a reversal: what the entry it undoes was for). */
export type EntrySource = 'expense' | 'settlement' | 'refund'
export type SettlementStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled'
/** How a payment was made: by UPI, in cash, by bank transfer, or recorded manually (any other way). */
export const PAYMENT_METHODS = ['upi', 'cash', 'bank_transfer', 'manual'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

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

/** The bill of an expense split from a receipt (split type RECEIPT), as saved with it. */
export type LedgerBill = {
  items: {
    /** Its line on the bill (1, 2…): a correction names lines by it. */
    position?: number
    name: string
    /** As printed: null when the bill didn't say, possibly a decimal (0.5 kg). */
    quantity: number | null
    amountPaise: number
    /** Null for a ₹0 line nobody had. */
    split: 'equal' | 'units' | 'weights' | null
    shares: { memberId: string; weight: number | null; sharePaise: number }[]
  }[]
  /** Taxes, charges and discounts (negative), then the round-off and anything the lines didn't explain. */
  charges: {
    position?: number
    kind: ChargeLineKind
    label: string
    amountPaise: number
    distribution: 'proportional' | 'equal'
    shares: { memberId: string; sharePaise: number }[]
  }[]
}

export type LedgerExpense = {
  id: string
  title: string
  description: string | null
  category: ExpenseCategory
  /** YYYY-MM-DD */
  expenseDate: string
  totalPaise: number
  splitType: ExpenseSplitType
  status: ExpenseStatus
  paidBy: string
  createdBy: string | null
  createdByName: string | null
  createdAt: string
  /** In the expense's own order. */
  participants: LedgerParticipant[]
  items: LedgerItem[]
  /** Only for an expense split from a receipt. */
  bill?: LedgerBill | null
  /** The number of its latest version, and of the version in force (null until one is approved). */
  latestVersion?: number
  approvedVersion?: number | null
  /** Where its latest version stands. */
  review?: ExpenseReview | null
}

/** Waiting for answers: never approved yet, or an approved expense whose correction is waiting. */
export function underReview(expense: Pick<LedgerExpense, 'status' | 'review'>): boolean {
  return expense.status !== 'approved' || expense.review?.status === 'pending' || expense.review?.status === 'disputed'
}

/** A payment between two members to settle up. Posted to the books once confirmed. */
export type LedgerSettlement = {
  id: string
  /** Who paid, and who received it (memberships). */
  fromId: string
  toId: string
  amountPaise: number
  /** YYYY-MM-DD: when the money changed hands. */
  date: string
  note: string | null
  status: SettlementStatus
  method: PaymentMethod
  /** The payment of a settlement round's plan it goes towards (and that round), if any. */
  roundTransferId: string | null
  roundId: string | null
  recordedBy: string | null
  recordedByName: string | null
  createdAt: string
  /** When it was confirmed, declined or cancelled, and by whom. */
  resolvedAt: string | null
  resolvedBy: string | null
  resolvedByName: string | null
}

/** Money back on an approved expense: who got it, and how much comes off each person's share. */
export type LedgerRefund = {
  id: string
  expenseId: string
  receivedBy: string
  amountPaise: number
  /** YYYY-MM-DD */
  date: string
  note: string | null
  recordedBy: string | null
  recordedByName: string | null
  createdAt: string
  /** In the expense's order. */
  shares: { memberId: string; amountPaise: number }[]
}

export type Posting = { memberId: string; kind: PostingKind; amountPaise: number }

export type JournalEntry = {
  id: number
  kind: EntryKind
  /** An expense entry, a refund (the expense refunded), or their reversals. */
  expenseId: string | null
  settlementId: string | null
  refundId: string | null
  /** A reversal: the entry it undoes. */
  reversesEntryId: number | null
  /** The expense's title when this was posted ("Payment" for a payment, "Refund: …" for a refund). */
  description: string
  /** YYYY-MM-DD: the expense's, payment's or refund's date (a reversal: that of the entry it undoes). */
  entryDate: string
  postedAt: string
  postings: Posting[]
}

export type GroupLedger = {
  members: LedgerMember[]
  /** Approved and pending, newest first. */
  expenses: LedgerExpense[]
  /** Every payment, whatever its status, newest first. */
  settlements: LedgerSettlement[]
  /** Every refund, newest first. */
  refunds: LedgerRefund[]
  /** The journal, in the order it was posted. */
  entries: JournalEntry[]
}

/* ---------- Reading ---------- */

const int = z.number().int()

/* The JSON shapes get_group_ledger and get_personal_ledger share. */

export const memberSchema = z.object({
  member_id: z.string(),
  user_id: z.string().nullable(),
  name: z.string().nullable(),
  avatar_emoji: z.string().nullable(),
  avatar_url: z.string().nullable(),
  status: z.enum(['active', 'pending', 'left', 'removed']),
})

export const responseSchema = z.object({
  member_id: z.string(),
  decision: z.enum(['accepted', 'disputed', 'correction_requested']),
  note: z.string().nullable(),
  suggested_share_paise: int.nullable(),
  via: z.enum(['member', 'proposer', 'on_behalf', 'link']),
  responded_by: z.string().nullable(),
  responded_by_name: z.string().nullable(),
  at: z.string(),
})

export const toResponse = (r: z.output<typeof responseSchema>): ReviewResponse => ({
  memberId: r.member_id,
  decision: r.decision,
  note: r.note,
  suggestedSharePaise: r.suggested_share_paise,
  via: r.via,
  respondedBy: r.responded_by,
  respondedByName: r.responded_by_name,
  at: r.at,
})

export const versionStatusSchema = z.enum(['pending', 'disputed', 'approved', 'superseded', 'withdrawn'])
export const versionOriginSchema = z.enum(['created', 'corrected', 'legacy', 'membership_merged'])

const reviewSchema = z.object({
  version: int,
  status: versionStatusSchema,
  origin: versionOriginSchema,
  change_note: z.string().nullable(),
  proposed_by: z.string().nullable(),
  proposed_by_name: z.string().nullable(),
  proposed_at: z.string(),
  approvers: z.array(z.string()),
  responses: z.array(responseSchema),
  proposal: z
    .object({
      title: z.string(),
      total_amount_paise: int,
      paid_by: z.string(),
      participants: z.array(z.object({ member_id: z.string(), share_paise: int })),
    })
    .nullable(),
})

const toReview = (r: z.output<typeof reviewSchema>): ExpenseReview => ({
  version: r.version,
  status: r.status,
  origin: r.origin,
  changeNote: r.change_note,
  proposedBy: r.proposed_by,
  proposedByName: r.proposed_by_name,
  proposedAt: r.proposed_at,
  approvers: r.approvers,
  responses: r.responses.map(toResponse),
  proposal: r.proposal
    ? {
        title: r.proposal.title,
        totalPaise: r.proposal.total_amount_paise,
        paidBy: r.proposal.paid_by,
        participants: r.proposal.participants.map((p) => ({ memberId: p.member_id, sharePaise: p.share_paise })),
      }
    : null,
})

export const expenseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  category: z.string(),
  expense_date: z.string(),
  total_amount_paise: int,
  split_type: z.enum(Object.keys(SPLIT_SUMMARIES) as [ExpenseSplitType, ...ExpenseSplitType[]]),
  status: z.enum(['approved', 'pending', 'disputed']),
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
  bill: z
    .object({
      items: z.array(
        z.object({
          position: int.optional(),
          name: z.string(),
          quantity: z.coerce.number().nullable(),
          amount_paise: int,
          split_method: z.enum(['equal', 'units', 'weights']).nullable(),
          shares: z.array(z.object({ member_id: z.string(), weight: int.nullable(), share_paise: int })),
        }),
      ),
      charges: z.array(
        z.object({
          position: int.optional(),
          kind: z.enum(CHARGE_LINE_KINDS as [ChargeLineKind, ...ChargeLineKind[]]),
          label: z.string(),
          amount_paise: int,
          distribution: z.enum(['proportional', 'equal']),
          shares: z.array(z.object({ member_id: z.string(), share_paise: int })),
        }),
      ),
    })
    .optional(),
  latest_version: int.optional(),
  approved_version: int.nullable().optional(),
  review: reviewSchema.nullable().optional(),
})

export const settlementSchema = z.object({
  id: z.string(),
  from_member_id: z.string(),
  to_member_id: z.string(),
  amount_paise: int,
  settled_on: z.string(),
  note: z.string().nullable(),
  status: z.enum(['pending', 'confirmed', 'declined', 'cancelled']),
  method: z.enum(PAYMENT_METHODS).default('manual'),
  round_transfer_id: z.string().nullable().default(null),
  round_id: z.string().nullable().default(null),
  recorded_by: z.string().nullable(),
  recorded_by_name: z.string().nullable(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
  resolved_by: z.string().nullable().optional(),
  resolved_by_name: z.string().nullable(),
})

export const refundSchema = z.object({
  id: z.string(),
  expense_id: z.string(),
  received_by: z.string(),
  amount_paise: int,
  refund_date: z.string(),
  note: z.string().nullable(),
  recorded_by: z.string().nullable(),
  recorded_by_name: z.string().nullable(),
  created_at: z.string(),
  shares: z.array(z.object({ member_id: z.string(), amount_paise: int })),
})

const POSTING_KINDS = ['paid', 'share', 'payment_sent', 'payment_received', 'refund_received', 'refund_share'] as const

export const entrySchema = z.object({
  id: int,
  kind: z.enum(['expense', 'settlement', 'refund', 'reversal']),
  expense_id: z.string().nullable(),
  settlement_id: z.string().nullable().optional(),
  refund_id: z.string().nullable().optional(),
  reverses_entry_id: int.nullable(),
  description: z.string(),
  entry_date: z.string(),
  posted_at: z.string(),
  postings: z.array(z.object({ member_id: z.string(), kind: z.enum(POSTING_KINDS), amount_paise: int })),
})

const ledgerSchema = z.object({
  members: z.array(memberSchema),
  expenses: z.array(expenseSchema),
  settlements: z.array(settlementSchema).default([]),
  refunds: z.array(refundSchema).default([]),
  entries: z.array(entrySchema),
})

const asCategory = (value: string): ExpenseCategory => (Object.hasOwn(EXPENSE_CATEGORIES, value) ? (value as ExpenseCategory) : 'other')

export const toMember = (m: z.output<typeof memberSchema>): LedgerMember => ({
  memberId: m.member_id,
  userId: m.user_id,
  name: m.name,
  avatarEmoji: m.avatar_emoji,
  avatarUrl: m.avatar_url,
  status: m.status,
})

export const toExpense = (e: z.output<typeof expenseSchema>): LedgerExpense => ({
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
  bill: e.bill
    ? {
        items: e.bill.items.map((i, n) => ({
          position: i.position ?? n + 1,
          name: i.name,
          quantity: i.quantity,
          amountPaise: i.amount_paise,
          split: i.split_method,
          shares: i.shares.map((x) => ({ memberId: x.member_id, weight: x.weight, sharePaise: x.share_paise })),
        })),
        charges: e.bill.charges.map((c, n) => ({
          position: c.position ?? n + 1,
          kind: c.kind,
          label: c.label,
          amountPaise: c.amount_paise,
          distribution: c.distribution,
          shares: c.shares.map((x) => ({ memberId: x.member_id, sharePaise: x.share_paise })),
        })),
      }
    : null,
  latestVersion: e.latest_version ?? 1,
  approvedVersion: e.approved_version === undefined ? (e.status === 'approved' ? 1 : null) : e.approved_version,
  review: e.review ? toReview(e.review) : null,
})

export const toSettlement = (s: z.output<typeof settlementSchema>): LedgerSettlement => ({
  id: s.id,
  fromId: s.from_member_id,
  toId: s.to_member_id,
  amountPaise: s.amount_paise,
  date: s.settled_on,
  note: s.note,
  status: s.status,
  method: s.method,
  roundTransferId: s.round_transfer_id,
  roundId: s.round_id,
  recordedBy: s.recorded_by,
  recordedByName: s.recorded_by_name,
  createdAt: s.created_at,
  resolvedAt: s.resolved_at,
  resolvedBy: s.resolved_by ?? null,
  resolvedByName: s.resolved_by_name,
})

export const toRefund = (r: z.output<typeof refundSchema>): LedgerRefund => ({
  id: r.id,
  expenseId: r.expense_id,
  receivedBy: r.received_by,
  amountPaise: r.amount_paise,
  date: r.refund_date,
  note: r.note,
  recordedBy: r.recorded_by,
  recordedByName: r.recorded_by_name,
  createdAt: r.created_at,
  shares: r.shares.map((s) => ({ memberId: s.member_id, amountPaise: s.amount_paise })),
})

export const toEntry = (j: z.output<typeof entrySchema>): JournalEntry => ({
  id: j.id,
  kind: j.kind,
  expenseId: j.expense_id,
  settlementId: j.settlement_id ?? null,
  refundId: j.refund_id ?? null,
  reversesEntryId: j.reverses_entry_id,
  description: j.description,
  entryDate: j.entry_date,
  postedAt: j.posted_at,
  postings: j.postings.map((p) => ({ memberId: p.member_id, kind: p.kind, amountPaise: p.amount_paise })),
})

/** get_group_ledger's JSON → a GroupLedger. Throws if it isn't the expected shape. */
export function parseGroupLedger(json: unknown): GroupLedger {
  const raw = ledgerSchema.parse(json)
  return {
    members: raw.members.map(toMember),
    expenses: raw.expenses.map(toExpense),
    settlements: raw.settlements.map(toSettlement),
    refunds: raw.refunds.map(toRefund),
    entries: raw.entries.map(toEntry),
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

/* ---------- Balances across your groups (list_my_group_balances) ---------- */

/** A member's balance in one of your groups: the sum of their postings, never zero. */
export type MemberBalance = LedgerMember & { groupId: string; balancePaise: number }

/** One of your groups' balances and the settlement plan worked out from them. */
export type GroupPlan = { groupId: string; members: MemberBalance[]; plan: Transfer[] }

const memberBalanceSchema = memberSchema.extend({ group_id: z.string(), balance_paise: int })

/** Every non-zero balance in each group you're an active member of (archived groups included). */
export async function fetchGroupBalances(client: PockyClient, signal?: AbortSignal): Promise<MemberBalance[]> {
  let query = client.rpc('list_my_group_balances')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z
    .array(memberBalanceSchema)
    .parse(data ?? [])
    .map((row) => ({ ...toMember(row), groupId: row.group_id, balancePaise: row.balance_paise }))
}

/**
 * Each group's settlement plan, from its members' balances. Throws a DebtSimplificationError if a
 * group's balances don't add up to zero (books that don't balance can't be settled).
 */
export function groupPlans(balances: MemberBalance[]): GroupPlan[] {
  const byGroup = new Map<string, MemberBalance[]>()
  for (const b of balances) {
    const members = byGroup.get(b.groupId)
    if (members) members.push(b)
    else byGroup.set(b.groupId, [b])
  }
  return [...byGroup].map(([groupId, members]) => ({
    groupId,
    members,
    plan: simplifyDebts(members.map((m) => ({ id: m.memberId, balancePaise: m.balancePaise }))),
  }))
}

/* ---------- The journal ---------- */

const sum = (values: Iterable<number>) => {
  let total = 0
  for (const v of values) total += v
  return total
}

/** What an entry is for: an expense, a payment or a refund (a reversal: the same as the entry it undoes). */
export function entrySource(entry: Pick<JournalEntry, 'refundId' | 'settlementId'>): EntrySource {
  return entry.refundId ? 'refund' : entry.settlementId ? 'settlement' : 'expense'
}

/** Ids of the entries that have been reversed. */
export function reversedEntryIds(ledger: Pick<GroupLedger, 'entries'>): Set<number> {
  return new Set(ledger.entries.flatMap((e) => (e.reversesEntryId === null ? [] : [e.reversesEntryId])))
}

/** Entries that haven't been reversed and aren't reversals: everything that counts now, once. */
export function allEntriesInForce(ledger: Pick<GroupLedger, 'entries'>): JournalEntry[] {
  const reversed = reversedEntryIds(ledger)
  return ledger.entries.filter((e) => e.kind !== 'reversal' && !reversed.has(e.id))
}

/** Expense entries that haven't been reversed: every approved expense, once, as it stands. */
export function entriesInForce(ledger: Pick<GroupLedger, 'entries'>): JournalEntry[] {
  return allEntriesInForce(ledger).filter((e) => e.kind === 'expense')
}

/** An expense's entry in force, or null (pending, or never posted). */
export function entryInForce(ledger: Pick<GroupLedger, 'entries'>, expenseId: string): JournalEntry | null {
  return entriesInForce(ledger).find((e) => e.expenseId === expenseId) ?? null
}

/** A payment's or refund's entry in force, or null. */
export function sourceEntryInForce(ledger: Pick<GroupLedger, 'entries'>, source: 'settlement' | 'refund', id: string): JournalEntry | null {
  return allEntriesInForce(ledger).find((e) => (source === 'settlement' ? e.settlementId : e.refundId) === id) ?? null
}

/** Every entry posted for an expense itself (not its refunds), oldest first: posted, reversed, posted again… */
export function expenseHistory(ledger: Pick<GroupLedger, 'entries'>, expenseId: string): JournalEntry[] {
  return ledger.entries.filter((e) => e.expenseId === expenseId && entrySource(e) === 'expense')
}

/** Every entry posted for a payment or a refund, oldest first. */
export function sourceHistory(ledger: Pick<GroupLedger, 'entries'>, source: 'settlement' | 'refund', id: string): JournalEntry[] {
  return ledger.entries.filter((e) => (source === 'settlement' ? e.settlementId : e.refundId) === id)
}

/** The member credited as payer in an expense entry (the 'paid' posting; there is exactly one). */
export function entryPayer(entry: JournalEntry): string | null {
  return entry.postings.find((p) => p.kind === 'paid')?.memberId ?? null
}

export function entryTotal(entry: JournalEntry): number {
  return sum(entry.postings.map((p) => p.amountPaise))
}

/* ---------- Positions: what each member paid, their shares and their balance ---------- */

export type Position = {
  memberId: string
  /** What they paid for approved expenses, less refunds they got back ('paid' and 'refund_received' postings). */
  paidPaise: number
  /** Their shares of approved expenses, less their parts of refunds ('share' and 'refund_share', as a positive amount). */
  sharePaise: number
  /** Payments to settle up: what they paid others less what others paid them ('payment_sent' and 'payment_received'). */
  settledPaise: number
  /** The sum of all their postings: paid − shares + settled. Positive: they get money back. */
  balancePaise: number
}

/** Every member's position, from the postings. Members with nothing posted are at zero. */
export function positions(ledger: Pick<GroupLedger, 'members' | 'entries'>): Map<string, Position> {
  const out = new Map<string, Position>()
  const at = (memberId: string) => {
    let p = out.get(memberId)
    if (!p) {
      p = { memberId, paidPaise: 0, sharePaise: 0, settledPaise: 0, balancePaise: 0 }
      out.set(memberId, p)
    }
    return p
  }
  for (const m of ledger.members) at(m.memberId)
  for (const entry of ledger.entries) {
    for (const posting of entry.postings) {
      const p = at(posting.memberId)
      if (posting.kind === 'paid' || posting.kind === 'refund_received') p.paidPaise += posting.amountPaise
      else if (posting.kind === 'share' || posting.kind === 'refund_share') p.sharePaise -= posting.amountPaise
      else p.settledPaise += posting.amountPaise
      p.balancePaise += posting.amountPaise
    }
  }
  return out
}

export type LedgerTotals = {
  /** Approved group spending, net of refunds: what the 'paid' and 'refund_received' postings add up to. */
  approvedPaise: number
  approvedCount: number
  /** Money back on approved expenses (refunds in force). */
  refundedPaise: number
  pendingPaise: number
  pendingCount: number
  /** Confirmed payments to settle up, and payments waiting to be confirmed. */
  settledPaise: number
  pendingPaymentsPaise: number
  pendingPaymentsCount: number
  /** What all the balances add up to: always zero in balanced books. */
  balancesPaise: number
}

export function ledgerTotals(ledger: GroupLedger): LedgerTotals {
  // Waiting for answers or disputed: in nobody's balance yet.
  const pending = ledger.expenses.filter((e) => e.status !== 'approved')
  const postings = ledger.entries.flatMap((e) => e.postings)
  const waiting = ledger.settlements.filter((s) => s.status === 'pending')
  return {
    approvedPaise: sum(postings.filter((p) => p.kind === 'paid' || p.kind === 'refund_received').map((p) => p.amountPaise)),
    approvedCount: entriesInForce(ledger).length,
    refundedPaise: sum(postings.filter((p) => p.kind === 'refund_received').map((p) => -p.amountPaise)),
    pendingPaise: sum(pending.map((e) => e.totalPaise)),
    pendingCount: pending.length,
    settledPaise: sum(postings.filter((p) => p.kind === 'payment_sent').map((p) => p.amountPaise)),
    pendingPaymentsPaise: sum(waiting.map((s) => s.amountPaise)),
    pendingPaymentsCount: waiting.length,
    balancesPaise: sum(postings.map((p) => p.amountPaise)),
  }
}

/* ---------- Who owes whom: balances, simplified into a settlement plan ---------- */

/** Someone with something to settle: what they owe in all, or what they are owed in all (above zero). */
export type Outstanding = { memberId: string; amountPaise: number }
export type { Transfer }

export type GroupBalances = {
  /** Members whose balance is below zero: what each owes in all, the most first. */
  owing: Outstanding[]
  /** Members whose balance is above zero: what each is owed in all, the most first. */
  owed: Outstanding[]
  /** Members whose balance is zero. */
  settled: string[]
  /** What the people who owe owe in all: always exactly what the people who are owed are owed. */
  outstandingPaise: number
  /**
   * The settlement plan: who pays whom, simplified from the balances (largest debtor to largest
   * creditor, see debtSimplification.ts), largest first. Following it brings every balance to zero.
   */
  plan: Transfer[]
}

/**
 * Where everyone stands and who should pay whom, from the balances alone (each the sum of a
 * member's postings). Nothing is stored: the plan is worked out again whenever the books change.
 */
export function groupBalances(ledger: Pick<GroupLedger, 'members' | 'entries'>, byMember: Map<string, Position> = positions(ledger)): GroupBalances {
  const order = new Map(ledger.members.map((m, i) => [m.memberId, i]))
  const rank = (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER
  const mostFirst = (a: Outstanding, b: Outstanding) => b.amountPaise - a.amountPaise || rank(a.memberId) - rank(b.memberId) || (a.memberId < b.memberId ? -1 : 1)
  const all = [...byMember.values()]
  const owing = all.filter((p) => p.balancePaise < 0).map((p) => ({ memberId: p.memberId, amountPaise: -p.balancePaise }))
  const owed = all.filter((p) => p.balancePaise > 0).map((p) => ({ memberId: p.memberId, amountPaise: p.balancePaise }))
  return {
    owing: owing.sort(mostFirst),
    owed: owed.sort(mostFirst),
    settled: all.filter((p) => p.balancePaise === 0).map((p) => p.memberId),
    outstandingPaise: sum(owing.map((o) => o.amountPaise)),
    plan: simplifyDebts(all.map((p) => ({ id: p.memberId, balancePaise: p.balancePaise }))),
  }
}

/** Payments waiting to be confirmed from one member to another: recorded, but in no balance yet. */
export function pendingPayments(ledger: Pick<GroupLedger, 'settlements'>, fromId: string, toId: string): LedgerSettlement[] {
  return ledger.settlements.filter((s) => s.status === 'pending' && s.fromId === fromId && s.toId === toId)
}

/* ---------- Person to person (before simplifying) ---------- */

/** One entry's part in a debt between two people: an expense, a payment or a refund. */
export type DebtSource = {
  kind: EntrySource
  /** The expense (an expense, or a refund of it). */
  expenseId: string | null
  settlementId: string | null
  refundId: string | null
  entryId: number
  title: string
  date: string
  /**
   * Positive: adds to this debt; negative: takes from it. An expense: the debtor's share of what the
   * creditor paid. A payment the debtor made the creditor takes it off. A refund the creditor got
   * back takes the debtor's part of it off.
   */
  amountPaise: number
}

/** `fromId` owes `toId` `amountPaise` (above zero): what is still to be settled between them. */
export type Debt = { fromId: string; toId: string; amountPaise: number; sources: DebtSource[] }

/**
 * What each pair of people owe each other before simplifying, from everything in force: everyone in
 * an expense owes its payer their share; a payment comes off what the payer owed the receiver (or
 * leaves the receiver owing the payer); whoever got a refund owes each person their part of it.
 * What two people owe each other is netted. Nothing is passed on, so each one is explained by the
 * entries between those two people; together they net to each member's balance.
 *
 * This explains where balances come from. Who should pay whom is the settlement plan
 * (groupBalances), which settles the balances themselves: once people pay by the plan (say Priya
 * pays Hari what she owed Rahul and Rahul owed Hari), pairs can stay uneven while every balance is
 * zero.
 */
export function debts(ledger: Pick<GroupLedger, 'entries' | 'expenses'>): Debt[] {
  const titles = new Map(ledger.expenses.map((e) => [e.id, e.title]))
  // Keyed by the pair in a fixed order (a < b); amounts are what a owes b.
  const pairs = new Map<string, { a: string; b: string; sources: DebtSource[] }>()
  /** `debtor` owes `creditor` `amount` because of `entry`. */
  const owes = (entry: JournalEntry, debtor: string, creditor: string, amount: number) => {
    if (debtor === creditor || amount === 0) return
    const [a, b] = debtor < creditor ? [debtor, creditor] : [creditor, debtor]
    const key = `${a}|${b}`
    let pair = pairs.get(key)
    if (!pair) {
      pair = { a, b, sources: [] }
      pairs.set(key, pair)
    }
    const source = entrySource(entry)
    const expenseTitle = (entry.expenseId ? titles.get(entry.expenseId) : undefined) ?? entry.description.replace(/^Refund: /, '')
    pair.sources.push({
      kind: source,
      expenseId: entry.expenseId,
      settlementId: entry.settlementId,
      refundId: entry.refundId,
      entryId: entry.id,
      title: source === 'settlement' ? 'Payment' : source === 'refund' ? `Refund: ${expenseTitle}` : expenseTitle,
      date: entry.entryDate,
      amountPaise: debtor === a ? amount : -amount,
    })
  }
  for (const entry of allEntriesInForce(ledger)) {
    if (entry.kind === 'expense') {
      const payer = entryPayer(entry)
      if (!payer) continue
      for (const p of entry.postings) if (p.kind === 'share') owes(entry, p.memberId, payer, -p.amountPaise)
    } else if (entry.kind === 'settlement') {
      const from = entry.postings.find((p) => p.kind === 'payment_sent')
      const to = entry.postings.find((p) => p.kind === 'payment_received')
      // What was paid is owed back by the receiver: netted against what the payer owed them.
      if (from && to) owes(entry, to.memberId, from.memberId, from.amountPaise)
    } else if (entry.kind === 'refund') {
      const receiver = entry.postings.find((p) => p.kind === 'refund_received')?.memberId
      if (!receiver) continue
      for (const p of entry.postings) if (p.kind === 'refund_share') owes(entry, receiver, p.memberId, p.amountPaise)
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
  /** Refunds in force that they got back, or that took something off their share. */
  refunds: { refund: LedgerRefund; expense: LedgerExpense | null; entry: JournalEntry; receivedPaise: number; partPaise: number }[]
  /** Payments they made or received, whatever their status (newest first), with a confirmed one's entry. */
  payments: { settlement: LedgerSettlement; entry: JournalEntry | null; direction: 'sent' | 'received' }[]
  /** Their part in the group's settlement plan: what they should pay, and be paid (one of the two is empty). */
  toPay: Transfer[]
  toReceive: Transfer[]
  /** What they owe in all, and are owed in all: max(0, −balance) and max(0, balance). */
  toPayPaise: number
  toReceivePaise: number
  /** Person to person, before simplifying: what others owe them, and what they owe others. */
  owedToThem: Debt[]
  theyOwe: Debt[]
  owedToThemPaise: number
  theyOwePaise: number
  /** Every entry that touched their account, in the order posted, with their running balance. */
  statement: StatementLine[]
}

export function memberLedger(
  ledger: GroupLedger,
  memberId: string,
  allDebts: Debt[] = debts(ledger),
  plan: Transfer[] = groupBalances(ledger).plan,
): MemberLedger {
  const expenses = new Map(ledger.expenses.map((e) => [e.id, e]))
  const position = positions(ledger).get(memberId) ?? { memberId, paidPaise: 0, sharePaise: 0, settledPaise: 0, balancePaise: 0 }
  const paid: MemberLedger['paid'] = []
  const shares: MemberLedger['shares'] = []
  for (const entry of entriesInForce(ledger)) {
    const expense = entry.expenseId ? expenses.get(entry.expenseId) : undefined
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

  const refundsById = new Map(ledger.refunds.map((r) => [r.id, r]))
  const refunds: MemberLedger['refunds'] = []
  for (const entry of allEntriesInForce(ledger)) {
    const refund = entry.kind === 'refund' && entry.refundId ? refundsById.get(entry.refundId) : undefined
    const mine = entry.postings.filter((p) => p.memberId === memberId)
    if (!refund || mine.length === 0) continue
    refunds.push({
      refund,
      expense: expenses.get(refund.expenseId) ?? null,
      entry,
      receivedPaise: sum(mine.filter((p) => p.kind === 'refund_received').map((p) => -p.amountPaise)),
      partPaise: sum(mine.filter((p) => p.kind === 'refund_share').map((p) => p.amountPaise)),
    })
  }
  refunds.sort((a, b) => b.refund.date.localeCompare(a.refund.date) || b.entry.id - a.entry.id)

  const payments: MemberLedger['payments'] = ledger.settlements
    .filter((s) => s.fromId === memberId || s.toId === memberId)
    .map((settlement) => ({
      settlement,
      entry: settlement.status === 'confirmed' ? sourceEntryInForce(ledger, 'settlement', settlement.id) : null,
      direction: settlement.fromId === memberId ? ('sent' as const) : ('received' as const),
    }))

  const statement: StatementLine[] = []
  const seen = new Set<string>()
  let balance = 0
  for (const entry of ledger.entries) {
    const mine = entry.postings.filter((p) => p.memberId === memberId)
    const key = `${entrySource(entry)}:${entry.refundId ?? entry.settlementId ?? entry.expenseId}`
    const repost = entry.kind !== 'reversal' && seen.has(key)
    if (entry.kind !== 'reversal') seen.add(key)
    if (mine.length === 0) continue
    const amount = sum(mine.map((p) => p.amountPaise))
    balance += amount
    statement.push({
      entry,
      expense: entry.expenseId ? (expenses.get(entry.expenseId) ?? null) : null,
      postings: mine,
      amountPaise: amount,
      balancePaise: balance,
      repost,
    })
  }

  const owedToThem = allDebts.filter((d) => d.toId === memberId)
  const theyOwe = allDebts.filter((d) => d.fromId === memberId)
  const toPay = plan.filter((t) => t.fromId === memberId)
  const toReceive = plan.filter((t) => t.toId === memberId)
  return {
    memberId,
    position,
    paid,
    shares,
    refunds,
    payments,
    toPay,
    toReceive,
    toPayPaise: sum(toPay.map((t) => t.amountPaise)),
    toReceivePaise: sum(toReceive.map((t) => t.amountPaise)),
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

/** 2 → "2", 0.535 → "0.535". */
const formatQuantity = (quantity: number) => String(Math.round(quantity * 1000) / 1000)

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
  const method = SPLIT_SUMMARIES[expense.splitType]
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
    case 'RECEIPT': {
      if (!expense.bill) {
        summary = `A receipt of ${total}, split item by item.`
        break
      }
      const { items, charges } = expense.bill
      const lines = new Map(expense.participants.map((p) => [p.memberId, [] as string[]]))
      for (const item of items) {
        const sharers = item.shares.length
        const totalWeight = sum(item.shares.map((x) => x.weight ?? 0))
        for (const x of item.shares) {
          let portion = ''
          if (sharers > 1 && item.split === 'units') portion = ` (${x.weight ?? 0} of ${formatQuantity(item.quantity ?? 1)})`
          else if (sharers > 1 && item.split === 'weights') portion = ` (${x.weight ?? 0} of ${totalWeight} parts)`
          else if (sharers > 1) portion = ` (${formatPaise(item.amountPaise)} ÷ ${sharers})`
          lines.get(x.memberId)?.push(`${item.name}${portion}: ${formatPaise(x.sharePaise)}`)
        }
      }
      for (const charge of charges) {
        const how = charge.distribution === 'equal' ? 'split equally' : 'in proportion'
        for (const x of charge.shares) {
          if (x.sharePaise === 0) continue
          const amount = x.sharePaise < 0 ? `−${formatPaise(-x.sharePaise)}` : formatPaise(x.sharePaise)
          lines.get(x.memberId)?.push(`${charge.label} (${how}): ${amount}`)
        }
      }
      people = expense.participants.map((p) => ({ memberId: p.memberId, sharePaise: p.sharePaise, basis: lines.get(p.memberId) ?? [], leftoverPaise: 0 }))
      const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
      summary =
        `${n(items.length, 'item', 'items')}` +
        (charges.length ? ` and ${n(charges.length, 'charge', 'charges')}` : '') +
        ` from a receipt, adding up to ${total}. Each item is shared by the people who had it` +
        (charges.length ? '; taxes, charges and discounts in proportion to what each had, unless split equally.' : '.')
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

/** The entries of the same source as this one: its expense itself, its payment or its refund. */
function sameSource(ledger: Pick<GroupLedger, 'entries'>, entry: JournalEntry): JournalEntry[] {
  const source = entrySource(entry)
  return ledger.entries.filter((e) =>
    source === 'settlement'
      ? e.settlementId === entry.settlementId
      : source === 'refund'
        ? e.refundId === entry.refundId
        : e.expenseId === entry.expenseId && entrySource(e) === 'expense',
  )
}

/**
 * Why a reversal was posted: what it undid was changed (posted again straight after), or stopped
 * counting: an expense no longer approved (its refunds go with it), or a payment cancelled.
 */
export function reversalReason(ledger: Pick<GroupLedger, 'entries'>, reversal: JournalEntry): 'changed' | 'unapproved' | 'cancelled' {
  const next = sameSource(ledger, reversal).find((e) => e.id > reversal.id)
  if (next && next.kind !== 'reversal') return 'changed'
  return entrySource(reversal) === 'settlement' ? 'cancelled' : 'unapproved'
}

/** "Rahul paid you", "You paid Hari". */
export function paymentTitle(settlement: Pick<LedgerSettlement, 'fromId' | 'toId'>, nameOf: (memberId: string) => string): string {
  const to = nameOf(settlement.toId)
  return `${nameOf(settlement.fromId)} paid ${to === 'You' ? 'you' : to}`
}

/** What a journal entry is, in a statement: its title, and a note for a correction. */
export function entryLabel(
  ledger: Pick<GroupLedger, 'entries' | 'expenses' | 'settlements'>,
  entry: JournalEntry,
  nameOf?: (memberId: string) => string,
): { title: string; note: string | null } {
  const source = entrySource(entry)
  const expenseTitle = (entry.expenseId ? ledger.expenses.find((e) => e.id === entry.expenseId)?.title : undefined) ?? entry.description.replace(/^Refund: /, '')
  let title = expenseTitle
  if (source === 'settlement') {
    const settlement = ledger.settlements.find((s) => s.id === entry.settlementId)
    title = settlement && nameOf ? paymentTitle(settlement, nameOf) : 'Payment'
  } else if (source === 'refund') {
    title = `Refund: ${expenseTitle}`
  }
  if (entry.kind === 'reversal') {
    const reason = reversalReason(ledger, entry)
    const what = source === 'settlement' ? 'the payment' : source === 'refund' ? 'the refund' : 'the expense'
    return {
      title,
      note:
        reason === 'changed'
          ? `Entry #${entry.reversesEntryId} undone: ${what} was changed`
          : reason === 'cancelled'
            ? `Entry #${entry.reversesEntryId} undone: the payment was cancelled`
            : `Entry #${entry.reversesEntryId} undone: the expense is no longer approved`,
    }
  }
  const earlier = sameSource(ledger, entry).some((e) => e.kind !== 'reversal' && e.id < entry.id)
  return { title, note: earlier ? 'Posted again, as changed' : null }
}

/**
 * How each part of a refund was worked out: in proportion to what was still refundable to each
 * person when it was recorded (their share, less the refunds recorded before it).
 */
export function explainRefund(
  ledger: Pick<GroupLedger, 'refunds'>,
  refund: LedgerRefund,
  expense: LedgerExpense | null,
): { memberId: string; amountPaise: number; refundablePaise: number | null }[] {
  const earlier = ledger.refunds.filter(
    (r) => r.expenseId === refund.expenseId && r.id !== refund.id && (r.createdAt < refund.createdAt || (r.createdAt === refund.createdAt && r.id < refund.id)),
  )
  return refund.shares.map((s) => {
    const share = expense?.participants.find((p) => p.memberId === s.memberId)?.sharePaise
    const before = sum(earlier.flatMap((r) => r.shares.filter((x) => x.memberId === s.memberId).map((x) => x.amountPaise)))
    return { memberId: s.memberId, amountPaise: s.amountPaise, refundablePaise: share === undefined ? null : share - before }
  })
}

/** What's still refundable to each person in an expense: their share less their parts of its refunds. */
export function refundable(ledger: Pick<GroupLedger, 'refunds'>, expense: LedgerExpense): { memberId: string; sharePaise: number; refundedPaise: number; leftPaise: number }[] {
  return expense.participants.map((p) => {
    const refunded = sum(ledger.refunds.filter((r) => r.expenseId === expense.id).flatMap((r) => r.shares.filter((s) => s.memberId === p.memberId).map((s) => s.amountPaise)))
    return { memberId: p.memberId, sharePaise: p.sharePaise, refundedPaise: refunded, leftPaise: Math.max(0, p.sharePaise - refunded) }
  })
}
