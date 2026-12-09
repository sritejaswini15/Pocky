/**
 * TEST-ONLY in-memory stand-in for the groups API (the RPCs and the groups table update), so unit
 * tests can drive the Groups UI deterministically. It mimics the database's responses closely
 * enough for the UI; the real rules are tested against Postgres in supabase/tests and
 * tests/integration. It must never be imported by app code.
 */
import { handleCreateExpense, type SaveExpenseArgs } from '../../supabase/functions/_shared/create-expense.ts'
import { handleRecordRefund, type SaveRefundArgs } from '../../supabase/functions/_shared/record-refund.ts'
import { handleFinalizeRound, type SettlementSnapshot } from '../../supabase/functions/_shared/finalize-round.ts'
import { simplifyDebts } from '../../supabase/functions/_shared/debt-simplification.ts'
import { CHARGE_LINE_NAMES, type ChargeLineKind } from '../../supabase/functions/_shared/bill-split.ts'
import type { SaveReceiptSplitArgs } from '../../supabase/functions/_shared/split-receipt.ts'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

export type FakeGroupRow = {
  id: string
  name: string
  emoji: string
  theme: string
  description: string | null
  status: 'active' | 'archived'
  archived_at: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  members_can_add: boolean
  my_role: 'admin' | 'member'
  joined_at: string
  my_balance_paise: number
}

/** A row of get_group_members. */
export type FakeMemberRow = {
  member_id: string
  user_id: string | null
  full_name: string | null
  avatar_emoji: string | null
  avatar_url: string | null
  role: 'admin' | 'member'
  status: 'active' | 'pending' | 'left' | 'removed'
  joined_at: string | null
  added_at: string
  left_at: string | null
  added_by: string | null
  added_by_name: string | null
  phone: string | null
  phone_last4: string | null
  invite_expires_at: string | null
}

export type FakeActivityRow = {
  id: number
  kind: string
  actor_id: string | null
  actor_name: string | null
  actor_avatar_emoji: string | null
  actor_avatar_url: string | null
  subject_name: string | null
  details: Record<string, unknown>
  body: string | null
  created_at: string
}

/** An activity row to seed: the newer columns are optional. */
export type FakeActivityInput = Omit<FakeActivityRow, 'id' | 'actor_avatar_emoji' | 'actor_avatar_url' | 'body'> &
  Partial<Pick<FakeActivityRow, 'actor_avatar_emoji' | 'actor_avatar_url' | 'body'>>

type FakeGroupLink = { token: string; expires_at: string; created_at: string; created_by_name: string | null }

/** An expense saved by the create-group-expense function (save_group_expense's arguments, plus its id). */
export type FakeExpense = {
  id: string
  group_id: string
  total_paise: number
  paid_by: string
  status: 'approved' | 'pending'
  created_at: string
  args: Omit<SaveExpenseArgs, 'p_split_type'> & { p_split_type: SaveExpenseArgs['p_split_type'] | 'RECEIPT' }
  /** A receipt split item by item (split_type RECEIPT): its bill, as get_group_ledger returns it. */
  bill?: FakeBill
}

/** An expense's bill (private.expense_bill_json). */
export type FakeBill = {
  items: {
    position: number
    name: string
    quantity: number | null
    amount_paise: number
    split_method: 'equal' | 'units' | 'weights' | null
    shares: { member_id: string; weight: number | null; share_paise: number }[]
  }[]
  charges: {
    position: number
    kind: ChargeLineKind
    label: string
    amount_paise: number
    distribution: 'proportional' | 'equal'
    shares: { member_id: string; share_paise: number }[]
  }[]
}

/** The receipt save_receipt_split copies the bill from (as the database has it). */
export type FakeSplitReceipt = {
  status: 'review' | 'confirmed'
  expenseId: string | null
  currency: string | null
  totalMinor: number | null
  roundOffMinor: number | null
  items: { position: number; name: string; quantity: number | null; lineTotalMinor: number | null }[]
  charges: { kind: string; label: string; amountMinor: number | null; included: boolean }[]
}

/** An Edge Function's answer, as the handlers in supabase/functions/_shared return it. */
type FunctionResult = { status: number; body: unknown }

type PostingKind = 'paid' | 'share' | 'payment_sent' | 'payment_received' | 'refund_received' | 'refund_share'

/** A journal entry, as get_group_ledger returns it (plus its group). */
export type FakeEntry = {
  id: number
  group_id: string
  kind: 'expense' | 'settlement' | 'refund' | 'reversal'
  expense_id: string | null
  settlement_id: string | null
  refund_id: string | null
  reverses_entry_id: number | null
  description: string
  entry_date: string
  posted_at: string
  postings: { member_id: string; kind: PostingKind; amount_paise: number }[]
}

/** A payment to settle up, as get_group_ledger returns it (plus its group). */
export type FakeSettlement = {
  id: string
  group_id: string
  from_member_id: string
  to_member_id: string
  amount_paise: number
  settled_on: string
  note: string | null
  status: 'pending' | 'confirmed' | 'declined' | 'cancelled'
  recorded_by: string | null
  recorded_by_name: string | null
  created_at: string
  resolved_at: string | null
  resolved_by: string | null
  resolved_by_name: string | null
  /** How it was paid (Phase 6B); 'manual' when not said. */
  method?: 'upi' | 'cash' | 'bank_transfer' | 'manual'
  /** The payment of a settlement round's plan it goes towards, if any. */
  round_transfer_id?: string | null
}

/** A settlement round (Phase 6B): a snapshot of the group's balances and the plan to settle them. */
export type FakeRound = {
  id: string
  group_id: string
  number: number
  as_of_entry_id: number
  status: 'open' | 'settled' | 'carried_forward'
  finalized_by: string | null
  finalized_by_name: string | null
  finalized_at: string
  closed_at: string | null
  closed_by: string | null
  closed_by_name: string | null
  balances: { member_id: string; balance_paise: number }[]
  transfers: { id: string; position: number; from_member_id: string; to_member_id: string; amount_paise: number; carried_forward_paise: number | null }[]
}

/** A refund, as get_group_ledger returns it (plus its group). */
export type FakeRefund = {
  id: string
  group_id: string
  expense_id: string
  received_by: string
  amount_paise: number
  refund_date: string
  note: string | null
  recorded_by: string | null
  recorded_by_name: string | null
  created_at: string
  shares: { member_id: string; amount_paise: number }[]
}

export type FakePersonalExpense = {
  id: string
  title: string
  description: string | null
  category: string
  amount_paise: number
  expense_date: string
  status: 'recorded' | 'deleted'
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type FakePersonalEntry = {
  id: number
  kind: 'expense' | 'reversal'
  personal_expense_id: string
  reverses_entry_id: number | null
  description: string
  entry_date: string
  posted_at: string
  postings: { account: 'spending' | 'wallet'; amount_paise: number }[]
}

/** An expense to seed: who paid, and each share (member id → paise). */
export type FakeExpenseSeed = {
  title: string
  totalPaise: number
  paidBy: string
  shares: [memberId: string, paise: number][]
  status?: 'approved' | 'pending'
  date?: string
  category?: string
  splitType?: SaveExpenseArgs['p_split_type']
  note?: string | null
  /** Extra per-participant fields, e.g. percentage_basis_points or share_count. */
  extra?: Record<string, { percentage_basis_points?: number; share_count?: number }>
  items?: SaveExpenseArgs['p_items']
}

/** A registered Pocky user the fake knows about (found by phone; suggested if `known`). */
export type FakePerson = { id: string; name: string; emoji: string | null; phone: string; known?: boolean }

/** A row of get_group_invite. */
export type FakeInviteRow = {
  group_id: string
  group_name: string
  group_emoji: string
  group_theme: string
  invited_name: string | null
  inviter_name: string | null
  member_count: number
  invite_status: 'pending' | 'joined' | 'used' | 'expired' | 'cancelled'
  expires_at: string | null
}

let idSeq = 0
export const fakeGroupId = () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`
const fakeExpenseId = () => `00000000-0000-4000-a000-${String(++idSeq).padStart(12, '0')}`
const fakeMemberId = () => `00000000-0000-4000-9000-${String(++idSeq).padStart(12, '0')}`

/** A valid-looking 43-character invitation token, different each time. */
let tokenSeq = 0
export const fakeInviteToken = () => `tok${String(++tokenSeq).padStart(4, '0')}`.padEnd(43, 'x')

export function makeGroupRow(overrides: Partial<FakeGroupRow> = {}): FakeGroupRow {
  return {
    id: fakeGroupId(),
    name: 'Goa Trip',
    emoji: '🏖️',
    theme: 'peach',
    description: null,
    status: 'active',
    archived_at: null,
    created_by: null,
    created_at: '2026-12-01T10:00:00.000Z',
    updated_at: '2026-12-01T10:00:00.000Z',
    members_can_add: true,
    my_role: 'admin',
    joined_at: '2026-12-01T10:00:00.000Z',
    my_balance_paise: 0,
    ...overrides,
  }
}

export function makeMemberRow(overrides: Partial<FakeMemberRow> = {}): FakeMemberRow {
  return {
    member_id: fakeMemberId(),
    user_id: null,
    full_name: null,
    avatar_emoji: null,
    avatar_url: null,
    role: 'member',
    status: 'active',
    joined_at: '2026-12-01T10:00:00.000Z',
    added_at: '2026-12-01T10:00:00.000Z',
    left_at: null,
    added_by: null,
    added_by_name: null,
    phone: null,
    phone_last4: null,
    invite_expires_at: null,
    ...overrides,
  }
}

const WEEK_MS = 7 * 86_400_000

export function createFakeGroups(me: { id: string; name: string; emoji: string | null }) {
  const groups: FakeGroupRow[] = []
  const members = new Map<string, FakeMemberRow[]>()
  const activity = new Map<string, FakeActivityRow[]>()
  const requestIds = new Map<string, string>()
  const failures = new Map<string, DbError>()
  const people: FakePerson[] = []
  const invites = new Map<string, FakeInviteRow>()
  const links = new Map<string, FakeGroupLink>()
  const messageRequests = new Map<string, number>()
  const expenses: FakeExpense[] = []
  const entries: FakeEntry[] = []
  const settlements: FakeSettlement[] = []
  const refunds: FakeRefund[] = []
  const personalExpenses: FakePersonalExpense[] = []
  const personalEntries: FakePersonalEntry[] = []
  const settlementRequests = new Map<string, string>()
  const rounds: FakeRound[] = []
  const roundRequests = new Map<string, string>()
  /** People's UPI IDs, by user id (their profile's upi_id). */
  const upiIds = new Map<string, string>()
  const refundRequests = new Map<string, string>()
  const personalRequests = new Map<string, string>()
  let entrySeq = 0
  let personalSeq = 0
  const expenseRequests = new Map<string, string>()
  const holds = new Map<string, Promise<void>>()
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  /** Edge Functions added from outside (split-receipt needs the receipts too). */
  const functions = new Map<string, (body: unknown) => Promise<FunctionResult>>()
  let activitySeq = 0

  const now = () => new Date().toISOString()
  const find = (id: unknown) => groups.find((g) => g.id === id)
  const fail = (code: string): Result => ({ data: null, error: { code, message: code } })
  const notAllowed = fail('42501')
  const listOf = (groupId: string) => members.get(groupId) ?? []
  const memberById = (id: unknown) => {
    for (const [groupId, list] of members) {
      const row = list.find((m) => m.member_id === id)
      if (row) return { group: find(groupId), row, list }
    }
    return null
  }
  const myRow = (groupId: string) => listOf(groupId).find((m) => m.user_id === me.id && m.status === 'active')
  const canAdd = (g: FakeGroupRow) => g.status === 'active' && (g.my_role === 'admin' || g.members_can_add)

  function log(groupId: string, kind: string, details: Record<string, unknown> = {}, subjectName: string | null = null, body: string | null = null) {
    const list = activity.get(groupId) ?? []
    const row: FakeActivityRow = {
      id: ++activitySeq,
      kind,
      actor_id: me.id,
      actor_name: me.name,
      actor_avatar_emoji: me.emoji,
      actor_avatar_url: null,
      subject_name: subjectName,
      details,
      body,
      created_at: now(),
    }
    list.unshift(row)
    activity.set(groupId, list)
    return row
  }

  /** Newest first, like the database; activity is stored newest first. */
  function activityPage(groupId: string, limit: unknown, before: unknown) {
    const size = Math.min(Math.max(typeof limit === 'number' ? limit : 30, 1), 100)
    return (activity.get(groupId) ?? []).filter((a) => typeof before !== 'number' || a.id < before).slice(0, size)
  }

  /* The group's books, as the database keeps them: an approved expense, a confirmed payment and a
     refund of an approved expense each post one balanced entry; a change posts a reversal and, if
     it still counts, a new entry. */
  const postingsOf = (groupId: string) => entries.filter((j) => j.group_id === groupId).flatMap((j) => j.postings)
  const inForceOf = (kind: 'expense' | 'settlement' | 'refund', id: string) => {
    const reversed = new Set(entries.map((j) => j.reverses_entry_id))
    return (
      entries.find(
        (j) => j.kind === kind && (kind === 'expense' ? j.expense_id : kind === 'settlement' ? j.settlement_id : j.refund_id) === id && !reversed.has(j.id),
      ) ?? null
    )
  }
  const canonical = (ps: FakeEntry['postings']) => JSON.stringify([...ps].sort((a, b) => (a.member_id + a.kind).localeCompare(b.member_id + b.kind)))
  function sync(
    kind: 'expense' | 'settlement' | 'refund',
    id: string,
    wanted: { group_id: string; expense_id: string | null; description: string; date: string; postings: FakeEntry['postings'] } | null,
  ) {
    const current = inForceOf(kind, id)
    if (current && wanted && canonical(current.postings) === canonical(wanted.postings) && current.entry_date === wanted.date) return
    if (!current && !wanted) return
    if (current) {
      entries.push({
        ...structuredClone(current),
        id: ++entrySeq,
        kind: 'reversal',
        reverses_entry_id: current.id,
        posted_at: now(),
        postings: current.postings.map((p) => ({ ...p, amount_paise: -p.amount_paise })),
      })
    }
    if (wanted) {
      entries.push({
        id: ++entrySeq,
        group_id: wanted.group_id,
        kind,
        expense_id: wanted.expense_id,
        settlement_id: kind === 'settlement' ? id : null,
        refund_id: kind === 'refund' ? id : null,
        reverses_entry_id: null,
        description: wanted.description,
        entry_date: wanted.date,
        posted_at: now(),
        postings: wanted.postings,
      })
    }
  }
  function syncRefund(r: FakeRefund) {
    const e = expenses.find((x) => x.id === r.expense_id)
    sync(
      'refund',
      r.id,
      e && e.status === 'approved'
        ? {
            group_id: r.group_id,
            expense_id: r.expense_id,
            description: `Refund: ${e.args.p_title}`,
            date: r.refund_date,
            postings: [
              { member_id: r.received_by, kind: 'refund_received', amount_paise: -r.amount_paise },
              ...r.shares.map((x) => ({ member_id: x.member_id, kind: 'refund_share' as const, amount_paise: x.amount_paise })),
            ],
          }
        : null,
    )
  }
  function syncLedger(e: FakeExpense) {
    sync(
      'expense',
      e.id,
      e.status === 'approved'
        ? {
            group_id: e.group_id,
            expense_id: e.id,
            description: e.args.p_title,
            date: e.args.p_expense_date,
            postings: [
              { member_id: e.paid_by, kind: 'paid', amount_paise: e.total_paise },
              ...e.args.p_participants.map((p) => ({ member_id: p.member_id, kind: 'share' as const, amount_paise: -p.share_paise })),
            ],
          }
        : null,
    )
    for (const r of refunds.filter((x) => x.expense_id === e.id)) syncRefund(r)
  }
  function syncSettlement(x: FakeSettlement) {
    sync(
      'settlement',
      x.id,
      x.status === 'confirmed'
        ? {
            group_id: x.group_id,
            expense_id: null,
            description: 'Payment',
            date: x.settled_on,
            postings: [
              { member_id: x.from_member_id, kind: 'payment_sent', amount_paise: x.amount_paise },
              { member_id: x.to_member_id, kind: 'payment_received', amount_paise: -x.amount_paise },
            ],
          }
        : null,
    )
  }
  /** Your own books: a recorded expense posts spending +, wallet −; changes and deletions are reversals. */
  function syncPersonal(e: FakePersonalExpense) {
    const reversed = new Set(personalEntries.map((j) => j.reverses_entry_id))
    const current = personalEntries.find((j) => j.personal_expense_id === e.id && j.kind === 'expense' && !reversed.has(j.id))
    const want = e.status === 'recorded'
    if (current && want && current.postings[0]!.amount_paise === e.amount_paise && current.entry_date === e.expense_date) return
    if (!current && !want) return
    if (current) {
      personalEntries.push({
        ...structuredClone(current),
        id: ++personalSeq,
        kind: 'reversal',
        reverses_entry_id: current.id,
        posted_at: now(),
        postings: current.postings.map((p) => ({ ...p, amount_paise: -p.amount_paise })),
      })
    }
    if (want) {
      personalEntries.push({
        id: ++personalSeq,
        kind: 'expense',
        personal_expense_id: e.id,
        reverses_entry_id: null,
        description: e.title,
        entry_date: e.expense_date,
        posted_at: now(),
        postings: [
          { account: 'spending', amount_paise: e.amount_paise },
          { account: 'wallet', amount_paise: -e.amount_paise },
        ],
      })
    }
  }
  /** The seeded balance (for tests that only need a figure) plus what the books say. */
  const myBalance = (g: FakeGroupRow) => {
    const mine = myRow(g.id)?.member_id
    return g.my_balance_paise + postingsOf(g.id).filter((p) => p.member_id === mine).reduce((sum, p) => sum + p.amount_paise, 0)
  }

  const memberNameOf = (m: FakeMemberRow) => m.full_name ?? (m.phone_last4 ? `•••• ${m.phone_last4}` : null)
  const memberJson = (m: FakeMemberRow) => ({ member_id: m.member_id, user_id: m.user_id, name: memberNameOf(m), avatar_emoji: m.avatar_emoji, avatar_url: m.avatar_url, status: m.status })
  const newestExpensesFirst = (a: FakeExpense, b: FakeExpense) => b.args.p_expense_date.localeCompare(a.args.p_expense_date) || b.created_at.localeCompare(a.created_at)
  const settlementJson = ({ group_id: _g, ...x }: FakeSettlement) => ({
    ...structuredClone(x),
    method: x.method ?? 'manual',
    round_transfer_id: x.round_transfer_id ?? null,
    round_id: x.round_transfer_id ? (roundOfTransfer(x.round_transfer_id)?.id ?? null) : null,
  })

  /* ---------- Settlement rounds (Phase 6B), as the database keeps them ---------- */

  /** Every non-zero balance (the sum of each member's postings), by member id. */
  const balancesOf = (groupId: string) => {
    const sums = new Map<string, number>()
    for (const p of postingsOf(groupId)) sums.set(p.member_id, (sums.get(p.member_id) ?? 0) + p.amount_paise)
    return [...sums]
      .filter(([, b]) => b !== 0)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([member_id, balance_paise]) => ({ member_id, balance_paise }))
  }
  const headOf = (groupId: string) => entries.filter((j) => j.group_id === groupId).reduce<number | null>((max, j) => (max === null || j.id > max ? j.id : max), null)
  const roundOfTransfer = (transferId: string) => rounds.find((r) => r.transfers.some((t) => t.id === transferId)) ?? null
  const transferPaid = (transferId: string) => {
    const towards = settlements.filter((x) => x.round_transfer_id === transferId)
    const sum = (status: FakeSettlement['status']) => towards.filter((x) => x.status === status).reduce((s, x) => s + x.amount_paise, 0)
    return { confirmed: sum('confirmed'), pending: sum('pending') }
  }
  /** A round is settled once every payment in it is confirmed in full. */
  function closeIfSettled(round: FakeRound | null) {
    if (!round || round.status !== 'open') return
    if (!round.transfers.every((t) => transferPaid(t.id).confirmed >= t.amount_paise)) return
    Object.assign(round, { status: 'settled', closed_at: now(), closed_by: me.id, closed_by_name: me.name })
    log(round.group_id, 'settlement_round_settled', { round_id: round.id, number: round.number, amount_paise: round.transfers.reduce((s, t) => s + t.amount_paise, 0) })
  }
  const roundJson = (r: FakeRound) => {
    const byId = new Map(listOf(r.group_id).map((m) => [m.member_id, m]))
    return {
      id: r.id,
      number: r.number,
      status: r.status,
      as_of_entry_id: r.as_of_entry_id,
      finalized_by: r.finalized_by,
      finalized_by_name: r.finalized_by_name,
      finalized_at: r.finalized_at,
      closed_at: r.closed_at,
      closed_by: r.closed_by,
      closed_by_name: r.closed_by_name,
      balances: [...r.balances].sort((a, b) => b.balance_paise - a.balance_paise),
      transfers: [...r.transfers]
        .sort((a, b) => a.position - b.position)
        .map(({ position: _p, ...t }) => {
          const payer = byId.get(t.from_member_id)
          const receiver = byId.get(t.to_member_id)
          const shown = r.status === 'open' && payer?.user_id === me.id && payer.status === 'active' && receiver?.user_id ? (upiIds.get(receiver.user_id) ?? null) : null
          return { ...t, to_upi_id: shown }
        }),
    }
  }
  /** Saves a round as save_settlement_round does (the server's checks, then the round). */
  function saveRound(args: Record<string, unknown>): Result {
    const key = `${String(args.p_user_id)}:${String(args.p_request_id)}`
    const repeat = roundRequests.get(key)
    if (repeat) return { data: repeat, error: null }
    const g = find(args.p_group_id)
    const mineRow = g ? myRow(g.id) : undefined
    if (!g || !mineRow || args.p_user_id !== me.id) return notAllowed
    if (g.my_role !== 'admin') return { data: null, error: { code: '42501', message: "Only admins can finalize the group's expenses." } }
    if (g.status === 'archived') return fail('PKY03')
    const balances = balancesOf(g.id)
    const head = headOf(g.id)
    if (head === null || balances.length === 0) return fail('PKY21')
    if (head !== args.p_as_of_entry_id || JSON.stringify(balances) !== JSON.stringify(args.p_balances)) return fail('PKY20')
    if (settlements.some((x) => x.group_id === g.id && x.status === 'pending')) return fail('PKY22')
    const mine = rounds.filter((r) => r.group_id === g.id)
    const latest = mine.reduce<FakeRound | null>((top, r) => (top === null || r.number > top.number ? r : top), null)
    if (mine.some((r) => r.status === 'open')) return { data: null, error: { code: 'PKY19', message: `Round ${mine.find((r) => r.status === 'open')!.number} is still open.` } }
    if (latest && latest.as_of_entry_id === head && (latest.status !== 'carried_forward' || args.p_carry_forward === true)) {
      return { data: null, error: { code: 'PKY19', message: `These balances were already finalized in round ${latest.number}.` } }
    }
    const transfers = args.p_transfers as { from_member_id: string; to_member_id: string; amount_paise: number }[]
    const carry = args.p_carry_forward === true
    const round: FakeRound = {
      id: fakeExpenseId(),
      group_id: g.id,
      number: (latest?.number ?? 0) + 1,
      as_of_entry_id: head,
      status: carry ? 'carried_forward' : 'open',
      finalized_by: me.id,
      finalized_by_name: me.name,
      finalized_at: now(),
      closed_at: carry ? now() : null,
      closed_by: carry ? me.id : null,
      closed_by_name: carry ? me.name : null,
      balances,
      transfers: transfers.map((t, i) => ({ id: fakeExpenseId(), position: i + 1, ...t, carried_forward_paise: carry ? t.amount_paise : null })),
    }
    rounds.push(round)
    roundRequests.set(key, round.id)
    const total = transfers.reduce((sum, t) => sum + t.amount_paise, 0)
    log(g.id, carry ? 'settlement_round_carried_forward' : 'settlement_round_finalized', { round_id: round.id, number: round.number, amount_paise: total, payment_count: transfers.length })
    return { data: round.id, error: null }
  }
  const refundJson = ({ group_id: _g, ...r }: FakeRefund) => structuredClone(r)

  function ledgerOf(g: FakeGroupRow) {
    const list = listOf(g.id)
    const groupExpenses = expenses.filter((e) => e.group_id === g.id)
    const groupEntries = entries.filter((j) => j.group_id === g.id)
    const groupSettlements = settlements.filter((x) => x.group_id === g.id)
    const groupRefunds = refunds.filter((r) => r.group_id === g.id)
    const referenced = new Set([
      ...groupExpenses.flatMap((e) => [e.paid_by, ...e.args.p_participants.map((p) => p.member_id)]),
      ...groupEntries.flatMap((j) => j.postings.map((p) => p.member_id)),
      ...groupSettlements.flatMap((x) => [x.from_member_id, x.to_member_id]),
    ])
    const order = { active: 0, pending: 1, left: 2, removed: 2 } as const
    return {
      members: list
        .filter((m) => m.status === 'active' || m.status === 'pending' || referenced.has(m.member_id))
        .sort((a, b) => order[a.status] - order[b.status])
        .map(memberJson),
      expenses: [...groupExpenses].sort(newestExpensesFirst).map(expenseJson),
      settlements: [...groupSettlements].reverse().map(settlementJson),
      refunds: [...groupRefunds].reverse().map(refundJson),
      entries: groupEntries.map(({ group_id: _group, ...j }) => structuredClone(j)),
    }
  }

  function expenseJson(e: FakeExpense) {
          const creator = listOf(e.group_id).find((m) => m.user_id === e.args.p_user_id)
          return {
            id: e.id,
            title: e.args.p_title,
            description: e.args.p_description,
            category: e.args.p_category,
            expense_date: e.args.p_expense_date,
            total_amount_paise: e.total_paise,
            split_type: e.args.p_split_type,
            status: e.status,
            paid_by: e.paid_by,
            created_by: e.args.p_user_id,
            created_by_name: creator?.full_name ?? null,
            created_at: e.created_at,
            participants: e.args.p_participants.map((p) => ({
              member_id: p.member_id,
              share_paise: p.share_paise,
              percentage_basis_points: p.percentage_basis_points ?? null,
              share_count: p.share_count ?? null,
            })),
            items: (e.args.p_items ?? []).map((i) => ({
              name: i.name,
              unit_price_paise: i.unit_price_paise,
              quantity: i.quantity,
              amount_paise: i.unit_price_paise * i.quantity,
              split_method: i.split,
              consumers: i.consumers,
            })),
            ...(e.bill ? { bill: structuredClone(e.bill) } : {}),
          }
  }

  /** get_personal_ledger for the signed-in user. */
  function personalLedger() {
    const mine = groups.flatMap((g) => {
      const row = listOf(g.id).find((m) => m.user_id === me.id && m.status !== 'pending')
      return row ? [{ g, row }] : []
    })
    const myIds = new Set(mine.map((x) => x.row.member_id))
    const myEntries = entries.filter((j) => j.postings.some((p) => myIds.has(p.member_id)))
    const myExpenses = expenses.filter((e) => myIds.has(e.paid_by) || e.args.p_participants.some((p) => myIds.has(p.member_id)))
    const myRefunds = refunds.filter((r) => myExpenses.some((e) => e.id === r.expense_id) || myIds.has(r.received_by))
    const mySettlements = settlements.filter((x) => myIds.has(x.from_member_id) || myIds.has(x.to_member_id))
    return {
      groups: mine.map(({ g, row }) => ({
        group_id: g.id,
        member_id: row.member_id,
        membership_status: row.status,
        name: g.name,
        emoji: g.emoji,
        theme: g.theme,
        group_status: g.status,
      })),
      members: mine.flatMap(({ g }) => listOf(g.id).map((m) => ({ ...memberJson(m), group_id: g.id }))),
      entries: myEntries.map((j) => structuredClone(j)),
      expenses: [...myExpenses].sort(newestExpensesFirst).map((e) => ({ ...expenseJson(e), group_id: e.group_id })),
      refunds: [...myRefunds].reverse().map((r) => structuredClone(r)),
      settlements: [...mySettlements].reverse().map((x) => structuredClone(x)),
      personal_expenses: [...personalExpenses]
        .sort((a, b) => b.expense_date.localeCompare(a.expense_date) || b.created_at.localeCompare(a.created_at))
        .map((e) => structuredClone(e)),
      personal_entries: personalEntries.map((j) => structuredClone(j)),
    }
  }

  function listRow(g: FakeGroupRow) {
    const list = listOf(g.id)
    const mine = myRow(g.id)?.member_id
    const paid = postingsOf(g.id).filter((p) => p.kind === 'paid' || p.kind === 'refund_received')
    return {
      ...g,
      my_balance_paise: myBalance(g),
      member_count: list.filter((m) => m.status === 'active').length || 1,
      pending_count: list.filter((m) => m.status === 'pending').length,
      can_add_members: canAdd(g),
      total_spent_paise: paid.reduce((sum, p) => sum + p.amount_paise, 0),
      my_paid_paise: paid.filter((p) => p.member_id === mine).reduce((sum, p) => sum + p.amount_paise, 0),
      last_activity: activity.get(g.id)?.[0] ?? null,
    }
  }

  function newInvite() {
    return { token: fakeInviteToken(), expiresAt: new Date(Date.now() + WEEK_MS).toISOString() }
  }

  function addPerson(g: FakeGroupRow, person: FakePerson, name: string | null): Result {
    const list = listOf(g.id)
    const existing = list.find((m) => m.user_id === person.id)
    if (existing?.status === 'active') return fail('PKY06')
    const row = existing ?? makeMemberRow({ user_id: person.id })
    Object.assign(row, {
      full_name: person.name ?? name,
      avatar_emoji: person.emoji,
      status: 'active',
      role: 'member',
      joined_at: now(),
      added_at: now(),
      left_at: null,
      added_by: me.id,
      added_by_name: me.name,
      phone_last4: person.phone.slice(-4),
    })
    if (!existing) list.push(row)
    members.set(g.id, list)
    log(g.id, 'member_added', { user_id: person.id, member_id: row.member_id }, person.name)
    return { data: row.member_id, error: null }
  }

  /** Confirm or decline (whoever was paid), or cancel (whoever recorded it) a pending payment. */
  function resolveSettlement(id: unknown, status: 'confirmed' | 'declined' | 'cancelled'): Result {
    const x = settlements.find((s) => s.id === id)
    const g = x ? find(x.group_id) : undefined
    const mineRow = g ? myRow(g.id) : undefined
    if (!x || !g || !mineRow) return notAllowed
    if (status === 'cancelled' ? x.recorded_by !== me.id : x.to_member_id !== mineRow.member_id) return notAllowed
    if (g.status === 'archived') return fail('PKY03')
    if (x.status !== 'pending') return fail('PKY18')
    Object.assign(x, { status, resolved_at: now(), resolved_by: me.id, resolved_by_name: me.name })
    syncSettlement(x)
    if (status === 'confirmed') {
      const payer = listOf(g.id).find((m) => m.member_id === x.from_member_id)!
      log(g.id, 'settlement_completed', { settlement_id: x.id, amount_paise: x.amount_paise, ...(payer.user_id ? { user_id: payer.user_id } : { name: payer.full_name }) }, payer.full_name)
      if (x.round_transfer_id) closeIfSettled(roundOfTransfer(x.round_transfer_id))
    }
    return { data: null, error: null }
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    list_my_groups: () => ({ data: groups.map(listRow), error: null }),
    get_group_ledger: (args) => {
      const g = find(args.p_group_id)
      return { data: g && myRow(g.id) ? ledgerOf(g) : null, error: null }
    },
    get_personal_ledger: () => ({ data: personalLedger(), error: null }),
    // Every non-zero balance (the sum of postings) in each group you're an active member of.
    list_my_group_balances: () => ({
      data: groups
        .filter((g) => myRow(g.id))
        .flatMap((g) => {
          const totals = new Map<string, number>()
          for (const p of postingsOf(g.id)) totals.set(p.member_id, (totals.get(p.member_id) ?? 0) + p.amount_paise)
          return listOf(g.id)
            .filter((m) => (totals.get(m.member_id) ?? 0) !== 0)
            .map((m) => ({ ...memberJson(m), group_id: g.id, balance_paise: totals.get(m.member_id)! }))
        }),
      error: null,
    }),
    save_personal_expense: (args) => {
      const id = args.p_expense_id as string | null
      if (!id) {
        const repeat = personalRequests.get(args.p_request_id as string)
        if (repeat) return { data: repeat, error: null }
      }
      const title = String(args.p_title ?? '').replace(/\s+/g, ' ').trim()
      const amount = args.p_amount_paise as number
      if (!title || [...title].length > 60 || !Number.isSafeInteger(amount) || amount < 1) return fail('22023')
      const fields = {
        title,
        description: (args.p_description as string | null) || null,
        category: args.p_category as string,
        amount_paise: amount,
        expense_date: args.p_expense_date as string,
      }
      let e = id ? personalExpenses.find((x) => x.id === id) : undefined
      if (id && !e) return notAllowed
      if (e?.status === 'deleted') return fail('PKY18')
      if (e) Object.assign(e, fields, { updated_at: now() })
      else {
        e = { id: fakeExpenseId(), ...fields, status: 'recorded', created_at: now(), updated_at: now(), deleted_at: null }
        personalExpenses.push(e)
        personalRequests.set(args.p_request_id as string, e.id)
      }
      syncPersonal(e)
      return { data: e.id, error: null }
    },
    delete_personal_expense: (args) => {
      const e = personalExpenses.find((x) => x.id === args.p_expense_id)
      if (!e) return notAllowed
      if (e.status === 'recorded') {
        Object.assign(e, { status: 'deleted', deleted_at: now() })
        syncPersonal(e)
      }
      return { data: null, error: null }
    },
    record_settlement: (args) => {
      const repeat = settlementRequests.get(args.p_request_id as string)
      if (repeat) return { data: repeat, error: null }
      const g = find(args.p_group_id)
      const mineRow = g ? myRow(g.id) : undefined
      if (!g || !mineRow) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      const from = args.p_from_member as string
      const to = args.p_to_member as string
      const amount = args.p_amount_paise as number
      if (!from || !to || from === to || !Number.isSafeInteger(amount) || amount < 1) return fail('22023')
      if (mineRow.member_id !== from && mineRow.member_id !== to) return notAllowed
      const inGroup = (id: string) => listOf(g.id).find((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
      if (!inGroup(from) || !inGroup(to)) return fail('PKY14')
      const confirmed = mineRow.member_id === to
      const x: FakeSettlement = {
        id: fakeExpenseId(),
        group_id: g.id,
        from_member_id: from,
        to_member_id: to,
        amount_paise: amount,
        settled_on: args.p_settled_on as string,
        note: (args.p_note as string | undefined) ?? null,
        status: confirmed ? 'confirmed' : 'pending',
        recorded_by: me.id,
        recorded_by_name: me.name,
        created_at: now(),
        resolved_at: confirmed ? now() : null,
        resolved_by: confirmed ? me.id : null,
        resolved_by_name: confirmed ? me.name : null,
        method: (args.p_method as FakeSettlement['method']) ?? 'manual',
        round_transfer_id: null,
      }
      // Between two people who pay each other by the open round's plan, it goes towards that payment.
      const open = rounds.find((r) => r.group_id === g.id && r.status === 'open')
      const towards = open?.transfers.find((t) => t.from_member_id === from && t.to_member_id === to)
      if (towards) {
        const paid = transferPaid(towards.id)
        if (amount <= towards.amount_paise - paid.confirmed - paid.pending) x.round_transfer_id = towards.id
      }
      settlements.push(x)
      settlementRequests.set(args.p_request_id as string, x.id)
      syncSettlement(x)
      if (x.round_transfer_id) closeIfSettled(roundOfTransfer(x.round_transfer_id))
      const other = listOf(g.id).find((m) => m.member_id === (confirmed ? from : to))!
      log(
        g.id,
        'payment_recorded',
        { settlement_id: x.id, amount_paise: amount, direction: confirmed ? 'received' : 'paid', status: x.status, method: x.method, member_id: other.member_id, ...(other.user_id ? { user_id: other.user_id } : { name: other.full_name }) },
        other.full_name,
      )
      return { data: x.id, error: null }
    },
    get_settlement_rounds: (args) => {
      const g = find(args.p_group_id)
      if (!g || !myRow(g.id)) return { data: [], error: null }
      return { data: rounds.filter((r) => r.group_id === g.id).sort((a, b) => b.number - a.number).map(roundJson), error: null }
    },
    // Callable only by the finalize-settlement-round function (see invoke below), like the real one.
    save_settlement_round: (args) => saveRound(args),
    carry_forward_settlement_round: (args) => {
      const round = rounds.find((r) => r.id === args.p_round_id)
      const g = round ? find(round.group_id) : undefined
      if (!round || !g || !myRow(g.id) || g.my_role !== 'admin') return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      if (round.status !== 'open') return fail('PKY24')
      for (const t of round.transfers) t.carried_forward_paise = Math.max(0, t.amount_paise - transferPaid(t.id).confirmed)
      Object.assign(round, { status: 'carried_forward', closed_at: now(), closed_by: me.id, closed_by_name: me.name })
      const carried = round.transfers.reduce((sum, t) => sum + (t.carried_forward_paise ?? 0), 0)
      log(g.id, 'settlement_round_carried_forward', { round_id: round.id, number: round.number, ...(carried > 0 ? { amount_paise: carried } : {}) })
      return { data: null, error: null }
    },
    record_round_payment: (args) => {
      const repeat = settlementRequests.get(args.p_request_id as string)
      if (repeat) return { data: repeat, error: null }
      const round = roundOfTransfer(args.p_transfer_id as string)
      const t = round?.transfers.find((x) => x.id === args.p_transfer_id)
      const g = round ? find(round.group_id) : undefined
      const mineRow = g ? myRow(g.id) : undefined
      if (!round || !t || !g || !mineRow) return notAllowed
      if (mineRow.member_id !== t.from_member_id && mineRow.member_id !== t.to_member_id) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      if (round.status !== 'open') return fail('PKY24')
      const amount = args.p_amount_paise as number
      const method = args.p_method as FakeSettlement['method']
      if (!Number.isSafeInteger(amount) || amount < 1 || !['upi', 'cash', 'bank_transfer', 'manual'].includes(method as string)) return fail('22023')
      const paid = transferPaid(t.id)
      if (amount > t.amount_paise - paid.confirmed - paid.pending) return fail('PKY23')
      const confirmed = mineRow.member_id === t.to_member_id
      const x: FakeSettlement = {
        id: fakeExpenseId(),
        group_id: g.id,
        from_member_id: t.from_member_id,
        to_member_id: t.to_member_id,
        amount_paise: amount,
        settled_on: args.p_paid_on as string,
        note: (args.p_note as string | undefined) ?? null,
        status: confirmed ? 'confirmed' : 'pending',
        recorded_by: me.id,
        recorded_by_name: me.name,
        created_at: now(),
        resolved_at: confirmed ? now() : null,
        resolved_by: confirmed ? me.id : null,
        resolved_by_name: confirmed ? me.name : null,
        method,
        round_transfer_id: t.id,
      }
      settlements.push(x)
      settlementRequests.set(args.p_request_id as string, x.id)
      syncSettlement(x)
      const other = listOf(g.id).find((m) => m.member_id === (confirmed ? t.from_member_id : t.to_member_id))!
      log(
        g.id,
        'payment_recorded',
        { settlement_id: x.id, amount_paise: amount, direction: confirmed ? 'received' : 'paid', status: x.status, method, member_id: other.member_id, ...(other.user_id ? { user_id: other.user_id } : { name: other.full_name }) },
        other.full_name,
      )
      closeIfSettled(round)
      return { data: x.id, error: null }
    },
    list_my_round_transfers: () => {
      const rows = []
      for (const round of rounds.filter((r) => r.status === 'open')) {
        const mineRow = myRow(round.group_id)
        if (!mineRow) continue
        const json = roundJson(round)
        for (const t of json.transfers) {
          if (t.from_member_id !== mineRow.member_id && t.to_member_id !== mineRow.member_id) continue
          const other = listOf(round.group_id).find((m) => m.member_id === (t.from_member_id === mineRow.member_id ? t.to_member_id : t.from_member_id))!
          const paid = transferPaid(t.id)
          rows.push({
            group_id: round.group_id,
            round_id: round.id,
            round_number: round.number,
            transfer_id: t.id,
            from_member_id: t.from_member_id,
            to_member_id: t.to_member_id,
            amount_paise: t.amount_paise,
            paid_paise: paid.confirmed,
            pending_paise: paid.pending,
            to_upi_id: t.to_upi_id,
            other_member_id: other.member_id,
            other_user_id: other.user_id,
            other_name: memberNameOf(other),
            other_avatar_emoji: other.avatar_emoji,
            other_avatar_url: other.avatar_url,
            other_status: other.status,
          })
        }
      }
      return { data: rows, error: null }
    },
    confirm_settlement: (args) => resolveSettlement(args.p_settlement_id, 'confirmed'),
    decline_settlement: (args) => resolveSettlement(args.p_settlement_id, 'declined'),
    cancel_settlement: (args) => resolveSettlement(args.p_settlement_id, 'cancelled'),
    // Callable only by the record-expense-refund function (see invoke below), like the real one.
    save_expense_refund: (args) => {
      const a = args as unknown as SaveRefundArgs
      const repeat = refundRequests.get(a.p_request_id)
      if (repeat) return { data: repeat, error: null }
      const g = find(a.p_group_id)
      if (!g || !myRow(g.id)) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      const e = expenses.find((x) => x.id === a.p_expense_id && x.group_id === g.id)
      if (!e) return fail('22023')
      if (e.status !== 'approved') return fail('PKY18')
      if (a.p_shares.reduce((t, x) => t + x.amount_paise, 0) !== a.p_amount_paise) return fail('PKY15')
      const r: FakeRefund = {
        id: fakeExpenseId(),
        group_id: g.id,
        expense_id: e.id,
        received_by: a.p_received_by,
        amount_paise: a.p_amount_paise,
        refund_date: a.p_refund_date,
        note: a.p_note,
        recorded_by: me.id,
        recorded_by_name: me.name,
        created_at: now(),
        shares: a.p_shares.map((x) => ({ ...x })),
      }
      refunds.push(r)
      refundRequests.set(a.p_request_id, r.id)
      syncRefund(r)
      log(g.id, 'expense_refunded', { expense_id: e.id, refund_id: r.id, title: e.args.p_title, category: e.args.p_category, amount_paise: r.amount_paise, member_id: r.received_by })
      return { data: r.id, error: null }
    },
    get_group_members: (args) => ({
      data: find(args.p_group_id) ? structuredClone(listOf(args.p_group_id as string).filter((m) => !(m.status === 'removed' && m.user_id === null))) : [],
      error: null,
    }),
    get_group_activity: (args) => ({
      data: find(args.p_group_id) ? structuredClone(activityPage(args.p_group_id as string, args.p_limit, args.p_before)) : [],
      error: null,
    }),
    post_group_message: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      const requestId = args.p_request_id as string | undefined
      if (requestId && messageRequests.has(requestId)) return { data: messageRequests.get(requestId), error: null }
      if (g.status === 'archived') return fail('PKY03')
      const body = String(args.p_body ?? '').trim()
      if (!body || [...body].length > 1000) return fail('22023')
      const row = log(g.id, 'message', {}, null, body)
      if (requestId) messageRequests.set(requestId, row.id)
      return { data: row.id, error: null }
    },
    // Callable only by the create-group-expense function (see invoke below), like the real one.
    save_group_expense: (args) => {
      const a = args as unknown as SaveExpenseArgs
      const g = find(a.p_group_id)
      if (!g || !listOf(g.id).some((m) => m.user_id === a.p_user_id && m.status === 'active')) return notAllowed
      const repeat = expenseRequests.get(a.p_request_id)
      if (repeat) return { data: repeat, error: null }
      if (g.status === 'archived') return fail('PKY03')
      const inGroup = (id: unknown) => listOf(g.id).find((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
      if (!a.p_participants.length || !a.p_participants.every((p) => inGroup(p.member_id))) return fail('PKY14')
      const payer = inGroup(a.p_paid_by)
      if (!payer) return fail('PKY14')
      // What the database checks before it commits: everything adds up.
      const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
      if (sum(a.p_participants.map((p) => p.share_paise)) !== a.p_total_paise) return fail('PKY15')
      if (a.p_items && sum(a.p_items.map((i) => i.unit_price_paise * i.quantity)) !== a.p_total_paise) return fail('PKY15')
      if (a.p_split_type === 'PERCENTAGE' && sum(a.p_participants.map((p) => p.percentage_basis_points ?? 0)) !== 10_000) return fail('PKY15')
      const expense: FakeExpense = {
        id: fakeExpenseId(),
        group_id: g.id,
        total_paise: a.p_total_paise,
        paid_by: payer.member_id,
        status: 'approved',
        created_at: now(),
        args: structuredClone(a),
      }
      expenses.push(expense)
      syncLedger(expense)
      expenseRequests.set(a.p_request_id, expense.id)
      log(
        g.id,
        'expense_created',
        {
          expense_id: expense.id,
          title: a.p_title,
          amount_paise: a.p_total_paise,
          category: a.p_category,
          split_type: a.p_split_type,
          participant_count: a.p_participants.length,
          payer_member_id: payer.member_id,
          ...(payer.user_id ? { user_id: payer.user_id } : { name: payer.full_name }),
        },
        payer.full_name,
      )
      return { data: expense.id, error: null }
    },
    get_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      const link = g && canAdd(g) ? links.get(g.id) : undefined
      return { data: link && Date.parse(link.expires_at) > Date.now() ? [structuredClone(link)] : [], error: null }
    },
    create_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      if (!canAdd(g)) return notAllowed
      const current = links.get(g.id)
      const live = !!current && Date.parse(current.expires_at) > Date.now()
      if (live && !args.p_reset) return { data: [{ token: current.token, expires_at: current.expires_at }], error: null }
      if (live && g.my_role !== 'admin') return notAllowed
      const link: FakeGroupLink = { token: fakeInviteToken(), expires_at: new Date(Date.now() + WEEK_MS).toISOString(), created_at: now(), created_by_name: me.name }
      links.set(g.id, link)
      log(g.id, 'invite_link_created', { reset: live })
      return { data: [{ token: link.token, expires_at: link.expires_at }], error: null }
    },
    disable_group_invite_link: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      if (links.delete(g.id)) log(g.id, 'invite_link_disabled')
      return { data: null, error: null }
    },
    create_group: (args) => {
      const existing = requestIds.get(args.p_request_id as string)
      if (existing) return { data: existing, error: null }
      const row = makeGroupRow({
        name: args.p_name as string,
        emoji: args.p_emoji as string,
        theme: args.p_theme as string,
        description: (args.p_description as string | undefined) ?? null,
        created_by: me.id,
        created_at: now(),
        updated_at: now(),
        joined_at: now(),
      })
      groups.unshift(row)
      members.set(row.id, [
        makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, role: 'admin', joined_at: row.joined_at, added_by: me.id, added_by_name: me.name }),
      ])
      log(row.id, 'group_created')
      requestIds.set(args.p_request_id as string, row.id)
      return { data: row.id, error: null }
    },
    set_group_archived: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      const next = args.p_archived ? 'archived' : 'active'
      if (g.status !== next) {
        g.status = next
        g.archived_at = next === 'archived' ? now() : null
        log(g.id, next === 'archived' ? 'group_archived' : 'group_restored')
      }
      return { data: null, error: null }
    },
    leave_group: (args) => {
      const g = find(args.p_group_id)
      if (!g) return notAllowed
      if (listOf(g.id).filter((m) => m.status === 'active').length <= 1) return fail('PKY02')
      if (myBalance(g) !== 0) return fail('PKY01')
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
    delete_group: (args) => {
      const g = find(args.p_group_id)
      if (!g || g.my_role !== 'admin') return notAllowed
      groups.splice(groups.indexOf(g), 1)
      return { data: null, error: null }
    },
    add_group_member_by_phone: (args) => {
      const g = find(args.p_group_id)
      if (!g || !canAdd(g)) return g?.status === 'archived' ? fail('PKY03') : notAllowed
      const phone = args.p_phone as string
      if (!/^\+[1-9]\d{6,14}$/.test(phone)) return fail('22023')
      const name = (args.p_name as string | undefined) ?? null
      const person = people.find((p) => p.phone === phone)
      if (person) {
        const added = addPerson(g, person, name)
        if (added.error) return added
        return { data: [{ member_id: added.data, member_status: 'active', invite_token: null, invite_expires_at: null }], error: null }
      }
      const list = listOf(g.id)
      if (list.some((m) => m.status === 'pending' && m.phone === phone)) return fail('PKY06')
      const invite = newInvite()
      const row = makeMemberRow({
        full_name: name,
        status: 'pending',
        joined_at: null,
        added_at: now(),
        added_by: me.id,
        added_by_name: me.name,
        phone,
        phone_last4: phone.slice(-4),
        invite_expires_at: invite.expiresAt,
      })
      list.push(row)
      members.set(g.id, list)
      log(g.id, 'member_invited', { member_id: row.member_id, name: name ?? `•••• ${phone.slice(-4)}` })
      return { data: [{ member_id: row.member_id, member_status: 'pending', invite_token: invite.token, invite_expires_at: invite.expiresAt }], error: null }
    },
    add_group_member_by_user: (args) => {
      const g = find(args.p_group_id)
      const person = people.find((p) => p.id === args.p_user_id && p.known)
      if (!g || !canAdd(g) || !person) return notAllowed
      return addPerson(g, person, null)
    },
    suggest_group_members: (args) => {
      if (!find(args.p_group_id)) return { data: [], error: null }
      const inGroup = new Set(listOf(args.p_group_id as string).filter((m) => m.status === 'active').map((m) => m.user_id))
      return {
        data: people
          .filter((p) => p.known && !inGroup.has(p.id))
          .map((p) => ({ user_id: p.id, full_name: p.name, avatar_emoji: p.emoji, avatar_url: null, phone_last4: p.phone.slice(-4), shared_groups: 1 })),
        error: null,
      }
    },
    resend_group_invite: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group || myRow(found.group.id) === undefined) return notAllowed
      if (found.row.status !== 'pending') return fail('PKY09')
      const invite = newInvite()
      found.row.invite_expires_at = invite.expiresAt
      return { data: [{ invite_token: invite.token, invite_expires_at: invite.expiresAt }], error: null }
    },
    remove_group_member: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group) return notAllowed
      const { group: g, row } = found
      const isAdmin = g.my_role === 'admin'
      if (!(isAdmin || (row.status === 'pending' && row.added_by === me.id))) return notAllowed
      if (row.user_id === me.id) return fail('PKY07')
      if (g.status === 'archived') return fail('PKY03')
      const wasPending = row.status === 'pending'
      Object.assign(row, { status: 'removed', role: 'member', left_at: now() })
      if (wasPending) log(g.id, 'invitation_cancelled', { member_id: row.member_id, name: row.full_name ?? `•••• ${row.phone_last4}` })
      else log(g.id, 'member_removed', { user_id: row.user_id, member_id: row.member_id }, row.full_name)
      return { data: null, error: null }
    },
    set_group_member_role: (args) => {
      const found = memberById(args.p_member_id)
      if (!found?.group || found.group.my_role !== 'admin') return notAllowed
      const { group: g, row, list } = found
      const role = args.p_role as 'admin' | 'member'
      if (role === 'member' && !list.some((m) => m.status === 'active' && m.role === 'admin' && m !== row)) return fail('PKY08')
      row.role = role
      if (row.user_id === me.id) g.my_role = role
      log(g.id, 'role_changed', { user_id: row.user_id, role }, row.full_name)
      return { data: null, error: null }
    },
    get_group_invite: (args) => {
      const row = invites.get(args.p_token as string)
      return { data: row ? [structuredClone(row)] : [], error: null }
    },
    accept_group_invite: (args) => {
      const row = invites.get(args.p_token as string)
      if (!row) return fail('PKY09')
      if (row.invite_status === 'expired') return fail('PKY10')
      if (row.invite_status === 'used') return fail('PKY11')
      if (row.invite_status === 'cancelled') return fail('PKY09')
      if (!find(row.group_id)) {
        groups.push(makeGroupRow({ id: row.group_id, name: row.group_name, emoji: row.group_emoji, theme: row.group_theme, my_role: 'member' }))
        members.set(row.group_id, [makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji })])
      }
      row.invite_status = 'joined'
      return { data: row.group_id, error: null }
    },
  }

  /** client.rpc(fn, args): a thenable builder supporting eq(), abortSignal() and maybeSingle(). */
  function rpc(fn: string, args: Record<string, unknown> = {}) {
    calls.push({ fn, args })
    const filters: [string, unknown][] = []
    const hold = holds.get(fn)
    if (hold) holds.delete(fn)
    const later = <T,>(f: () => T) => (hold ?? Promise.resolve()).then(f)
    const run = (single: boolean): Result => {
      const failure = failures.get(fn)
      if (failure) {
        failures.delete(fn)
        return { data: null, error: failure }
      }
      // Only the server (the create-group-expense function) may save expenses.
      if (fn === 'save_group_expense' || fn === 'save_expense_refund') return { data: null, error: { code: '42501', message: `permission denied for function ${fn}` } }
      const handler = handlers[fn]
      if (!handler) return { data: null, error: { code: 'PGRST202', message: `unknown function ${fn}` } }
      const result = handler(args)
      if (result.error) return result
      let data = result.data
      if (Array.isArray(data)) data = structuredClone(data.filter((row) => filters.every(([k, v]) => (row as Record<string, unknown>)[k] === v)))
      if (single) return { data: Array.isArray(data) ? (data[0] ?? null) : data, error: null }
      return { data, error: null }
    }
    const builder = {
      eq(column: string, value: unknown) {
        filters.push([column, value])
        return builder
      },
      abortSignal() {
        return builder
      },
      maybeSingle: () => later(() => run(true)),
      then<A, B>(resolve: (r: Result) => A, reject?: (e: unknown) => B) {
        return later(() => run(false)).then(resolve, reject)
      },
    }
    return builder
  }

  /**
   * client.functions.invoke(name, { body }): the Edge Functions. create-group-expense runs the real
   * request handler (the same expense splitting engine and checks as the deployed function) against
   * this in-memory backend. Errors come back like supabase-js's FunctionsHttpError.
   */
  async function invoke(name: string, options: { body?: unknown } = {}) {
    const body = structuredClone(options.body)
    calls.push({ fn: name, args: (body ?? {}) as Record<string, unknown> })
    const hold = holds.get(name)
    if (hold) {
      holds.delete(name)
      await hold
    }
    const httpError = (status: number, error: unknown) => {
      const context = new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } })
      return { data: null, error: Object.assign(new Error('Edge Function returned a non-2xx status code'), { name: 'FunctionsHttpError', context }) }
    }
    const failure = failures.get(name)
    if (failure) {
      failures.delete(name)
      if (!failure.code) return { data: null, error: Object.assign(new Error(failure.message), { name: 'FunctionsFetchError' }) }
      return httpError(failure.code === '42501' ? 403 : 422, failure)
    }
    if (name === 'record-expense-refund') {
      const refund = await handleRecordRefund(body, {
        authenticate: async () => me.id,
        loadExpense: async (groupId, expenseId) => {
          const g = find(groupId)
          if (!g) return null
          const e = expenses.find((x) => x.id === expenseId && x.group_id === groupId)
          return {
            groupStatus: g.status === 'archived' ? 'archived' : 'active',
            members: listOf(g.id)
              .filter((m) => m.status === 'active' || m.status === 'pending')
              .map((m) => ({ id: m.member_id, userId: m.user_id, status: m.status as 'active' | 'pending' })),
            expense: e
              ? {
                  status: e.status,
                  participants: e.args.p_participants.map((p) => ({ memberId: p.member_id, sharePaise: p.share_paise })),
                  refunded: refunds.filter((r) => r.expense_id === e.id).flatMap((r) => r.shares.map((x) => ({ memberId: x.member_id, amountPaise: x.amount_paise }))),
                }
              : null,
          }
        },
        save: async (args) => {
          const saved = handlers.save_expense_refund!({ ...args })
          return saved.error ? { ok: false, code: saved.error.code ?? null, message: saved.error.message } : { ok: true, id: saved.data as string }
        },
      })
      return refund.status === 200 ? { data: refund.body, error: null } : httpError(refund.status, (refund.body as { error: unknown }).error)
    }
    if (name === 'finalize-settlement-round') {
      const round = await handleFinalizeRound(body, {
        authenticate: async () => me.id,
        loadSnapshot: async (groupId, userId, requestId): Promise<SettlementSnapshot | null> => {
          const g = find(groupId)
          if (!g) return null
          const open = rounds.find((r) => r.group_id === g.id && r.status === 'open')
          return {
            groupStatus: g.status === 'archived' ? 'archived' : 'active',
            members: listOf(g.id)
              .filter((m) => m.status === 'active' || m.status === 'pending')
              .map((m) => ({ id: m.member_id, userId: m.user_id, status: m.status as 'active' | 'pending', role: m.user_id === me.id ? g.my_role : m.role })),
            asOfEntryId: headOf(g.id),
            balances: balancesOf(g.id).map((b) => ({ memberId: b.member_id, balancePaise: b.balance_paise })),
            pendingPayments: settlements.filter((x) => x.group_id === g.id && x.status === 'pending').length,
            openRound: open?.number ?? null,
            savedRoundId: roundRequests.get(`${userId}:${requestId}`) ?? null,
          }
        },
        save: async (args) => {
          const saved = saveRound({ ...args })
          return saved.error ? { ok: false, code: saved.error.code ?? null, message: saved.error.message } : { ok: true, id: saved.data as string }
        },
      })
      return round.status === 200 ? { data: round.body, error: null } : httpError(round.status, (round.body as { error: unknown }).error)
    }
    const added = functions.get(name)
    if (added) {
      const result = await added(body)
      return result.status === 200 ? { data: result.body, error: null } : httpError(result.status, (result.body as { error: unknown }).error)
    }
    if (name !== 'create-group-expense') return httpError(404, { code: 'not_found', message: `unknown function ${name}` })
    const result = await handleCreateExpense(body, {
      authenticate: async () => me.id,
      loadGroup: async (groupId) => {
        const g = find(groupId)
        if (!g) return null
        return {
          status: g.status === 'archived' ? 'archived' : 'active',
          members: listOf(g.id)
            .filter((m) => m.status === 'active' || m.status === 'pending')
            .map((m) => ({ id: m.member_id, userId: m.user_id, status: m.status as 'active' | 'pending' })),
        }
      },
      save: async (args) => {
        const saved = handlers.save_group_expense!({ ...args })
        return saved.error ? { ok: false, code: saved.error.code ?? null, message: saved.error.message } : { ok: true, id: saved.data as string }
      },
    })
    return result.status === 200 ? { data: result.body, error: null } : httpError(result.status, (result.body as { error: unknown }).error)
  }

  /** client.from('groups').update(patch).eq('id', id).select('id') */
  function table() {
    let patch: Record<string, unknown> = {}
    let id: unknown
    const builder = {
      update(p: Record<string, unknown>) {
        patch = p
        return builder
      },
      eq(_column: string, value: unknown) {
        id = value
        return builder
      },
      select: () => {
        calls.push({ fn: 'groups.update', args: { id, ...patch } })
        const failure = failures.get('groups.update')
        if (failure) {
          failures.delete('groups.update')
          return Promise.resolve({ data: null, error: failure })
        }
        const g = find(id)
        if (!g || g.my_role !== 'admin') return Promise.resolve({ data: [], error: null })
        if (g.status === 'archived') return Promise.resolve({ data: null, error: { code: 'PKY03', message: 'archived' } })
        const before = { ...g }
        Object.assign(g, patch, { updated_at: now() })
        if (before.name !== g.name) log(g.id, 'group_renamed', { from: before.name, to: g.name })
        if (before.emoji !== g.emoji) log(g.id, 'emoji_changed', { from: before.emoji, to: g.emoji })
        if (before.theme !== g.theme) log(g.id, 'theme_changed', { from: before.theme, to: g.theme })
        if (before.description !== g.description) log(g.id, 'description_changed')
        if (before.members_can_add !== g.members_can_add) log(g.id, 'permissions_changed', { members_can_add: g.members_can_add })
        return Promise.resolve({ data: [{ id: g.id }], error: null })
      },
    }
    return builder
  }

  return {
    rpc,
    invoke,
    table,
    calls,
    /** Adds an existing group (as list_my_groups would return it) with its members and history. */
    seed(row: FakeGroupRow, extra: { members?: FakeMemberRow[]; activity?: FakeActivityInput[] } = {}) {
      groups.push(row)
      members.set(
        row.id,
        extra.members ? structuredClone(extra.members) : [makeMemberRow({ user_id: me.id, full_name: me.name, avatar_emoji: me.emoji, role: row.my_role, joined_at: row.joined_at })],
      )
      // Given newest first; ids increase from the oldest, like the database's.
      const history: FakeActivityInput[] = extra.activity ?? [
        { kind: 'group_created', actor_id: me.id, actor_name: me.name, subject_name: null, details: {}, created_at: row.created_at },
      ]
      activity.set(
        row.id,
        [...history]
          .reverse()
          .map((a): FakeActivityRow => ({ actor_avatar_emoji: null, actor_avatar_url: null, body: null, ...a, id: ++activitySeq }))
          .reverse(),
      )
      return row
    },
    /** Something someone else did (a message, a money event…): added as the newest activity. */
    addActivity(groupId: string, input: Partial<FakeActivityInput> & Pick<FakeActivityInput, 'kind'>) {
      const row: FakeActivityRow = {
        actor_id: null,
        actor_name: null,
        actor_avatar_emoji: null,
        actor_avatar_url: null,
        subject_name: null,
        details: {},
        body: null,
        created_at: now(),
        ...input,
        id: ++activitySeq,
      }
      activity.set(groupId, [row, ...(activity.get(groupId) ?? [])])
      return row
    },
    /** The group's activity, newest first. */
    activity(groupId: string) {
      return activity.get(groupId) ?? []
    },
    /** Sets the group's invite link (as get_group_invite_link returns it). */
    seedLink(groupId: string, link: FakeGroupLink) {
      links.set(groupId, link)
    },
    /** A registered Pocky user: added directly by phone, and suggested when `known`. */
    addPerson(person: FakePerson) {
      people.push(person)
      return person
    },
    /** What get_group_invite returns for this token. */
    seedInvite(token: string, row: FakeInviteRow) {
      invites.set(token, row)
    },
    /** The next call to `fn` ('create_group', 'groups.update', …) fails with this error. */
    failNext(fn: string, error: DbError) {
      failures.set(fn, error)
    },
    /** The next call to `fn` waits until the returned function is called, to see the states in between. */
    holdNext(fn: string) {
      let release!: () => void
      holds.set(fn, new Promise<void>((r) => (release = r)))
      return () => release()
    },
    members(groupId: string) {
      return listOf(groupId)
    },
    /** Adds an Edge Function to client.functions.invoke (calls, failNext and holdNext apply to it too). */
    defineFunction(name: string, handler: (body: unknown) => Promise<FunctionResult>) {
      functions.set(name, handler)
    },
    /** The group and its current and invited members, as the Edge Functions load them. */
    groupForExpense(groupId: string) {
      const g = find(groupId)
      if (!g) return null
      return {
        status: g.status === 'archived' ? ('archived' as const) : ('active' as const),
        members: listOf(g.id)
          .filter((m) => m.status === 'active' || m.status === 'pending')
          .map((m) => ({ id: m.member_id, userId: m.user_id, status: m.status as 'active' | 'pending' })),
      }
    },
    /**
     * public.save_receipt_split, for the split-receipt function: the checks the database makes
     * (the same order and messages for the ones the app shows), the bill copied from the receipt,
     * posted to the books with a card in the feed.
     */
    saveReceiptSplit(a: SaveReceiptSplitArgs, receipt: FakeSplitReceipt): Result {
      const repeat = expenseRequests.get(a.p_request_id)
      if (repeat) return { data: repeat, error: null }
      if (receipt.status !== 'confirmed') return { data: null, error: { code: 'PKY28', message: 'Confirm the receipt before splitting it.' } }
      if (receipt.expenseId) return { data: null, error: { code: 'PKY28', message: 'This receipt has already been split into a group expense.' } }
      if (receipt.currency !== 'INR') return { data: null, error: { code: 'PKY28', message: 'Only a bill in rupees can be split in a group.' } }
      const g = find(a.p_group_id)
      if (!g || !listOf(g.id).some((m) => m.user_id === a.p_user_id && m.status === 'active')) return notAllowed
      if (g.status === 'archived') return fail('PKY03')
      const inGroup = (id: unknown) => listOf(g.id).find((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
      if (!a.p_participants.length || !a.p_participants.every((p) => inGroup(p.member_id))) return fail('PKY14')
      const payer = inGroup(a.p_paid_by)
      if (!payer) return fail('PKY14')
      if (a.p_items.length !== receipt.items.length) return fail('22023')
      // The charges that change the bill, then the round-off, then what the lines don't explain.
      const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
      const lines: { kind: ChargeLineKind; label: string; amount: number }[] = receipt.charges
        .filter((c) => !c.included && (c.amountMinor ?? 0) !== 0)
        .map((c) => ({
          kind: c.kind as ChargeLineKind,
          label: c.label.trim() || CHARGE_LINE_NAMES[c.kind as ChargeLineKind],
          amount: c.kind === 'discount' ? -(c.amountMinor ?? 0) : (c.amountMinor ?? 0),
        }))
      if (receipt.roundOffMinor) lines.push({ kind: 'round_off', label: CHARGE_LINE_NAMES.round_off, amount: receipt.roundOffMinor })
      const total = receipt.totalMinor ?? 0
      const difference = total - sum(receipt.items.map((i) => i.lineTotalMinor ?? 0)) - sum(lines.map((l) => l.amount))
      if (difference) lines.push({ kind: 'difference', label: CHARGE_LINE_NAMES.difference, amount: difference })
      if (a.p_charges.length !== lines.length || a.p_charges.some((c, i) => c.kind !== lines[i]!.kind)) return fail('22023')
      // What the database checks before it commits: everything adds up.
      const items = receipt.items.map((item, i) => ({ item, given: a.p_items[i]! }))
      const shareOf = (id: string) => sum(items.flatMap((x) => x.given.shares.filter((s) => s.member_id === id).map((s) => s.share_paise))) +
        sum(a.p_charges.flatMap((c) => c.shares.filter((s) => s.member_id === id).map((s) => s.share_paise)))
      if (
        sum(a.p_participants.map((p) => p.share_paise)) !== total ||
        items.some(({ item, given }) => sum(given.shares.map((s) => s.share_paise)) !== (item.lineTotalMinor ?? 0)) ||
        a.p_charges.some((c, i) => sum(c.shares.map((s) => s.share_paise)) !== lines[i]!.amount) ||
        a.p_participants.some((p) => shareOf(p.member_id) !== p.share_paise)
      )
        return fail('PKY15')
      const expense: FakeExpense = {
        id: fakeExpenseId(),
        group_id: g.id,
        total_paise: total,
        paid_by: payer.member_id,
        status: 'approved',
        created_at: now(),
        args: {
          p_user_id: a.p_user_id,
          p_group_id: g.id,
          p_request_id: a.p_request_id,
          p_title: a.p_title,
          p_description: a.p_description,
          p_category: a.p_category,
          p_expense_date: a.p_expense_date,
          p_paid_by: payer.member_id,
          p_split_type: 'RECEIPT',
          p_total_paise: total,
          p_participants: a.p_participants.map((p) => ({ member_id: p.member_id, share_paise: p.share_paise })),
          p_items: null,
        },
        bill: {
          items: items.map(({ item, given }) => ({
            position: item.position,
            name: item.name,
            quantity: item.quantity,
            amount_paise: item.lineTotalMinor ?? 0,
            split_method: given.split,
            shares: given.shares.map((s) => ({ member_id: s.member_id, weight: s.weight, share_paise: s.share_paise })),
          })),
          charges: a.p_charges.map((c, i) => ({
            position: i + 1,
            kind: c.kind,
            label: lines[i]!.label,
            amount_paise: lines[i]!.amount,
            distribution: c.distribution,
            shares: c.shares.map((s) => ({ member_id: s.member_id, share_paise: s.share_paise })),
          })),
        },
      }
      expenses.push(expense)
      syncLedger(expense)
      expenseRequests.set(a.p_request_id, expense.id)
      log(
        g.id,
        'expense_created',
        {
          expense_id: expense.id,
          title: a.p_title,
          amount_paise: total,
          category: a.p_category,
          split_type: 'RECEIPT',
          participant_count: a.p_participants.length,
          payer_member_id: payer.member_id,
          ...(payer.user_id ? { user_id: payer.user_id } : { name: payer.full_name }),
        },
        payer.full_name,
      )
      return { data: expense.id, error: null }
    },
    /** A group's name (for the split link a receipt shows). */
    groupName(groupId: string) {
      return find(groupId)?.name ?? null
    },
    /** Expenses saved so far, oldest first. */
    get expenses() {
      return expenses
    },
    /** The journal so far, in the order it was posted. */
    get entries() {
      return entries
    },
    /** An expense someone added earlier (approved unless `status` says otherwise), posted to the books. */
    seedExpense(groupId: string, seed: FakeExpenseSeed) {
      const payerRow = listOf(groupId).find((m) => m.member_id === seed.paidBy)
      const expense: FakeExpense = {
        id: fakeExpenseId(),
        group_id: groupId,
        total_paise: seed.totalPaise,
        paid_by: seed.paidBy,
        status: seed.status ?? 'approved',
        created_at: now(),
        args: {
          p_user_id: payerRow?.user_id ?? me.id,
          p_group_id: groupId,
          p_request_id: `seed-${idSeq}`,
          p_title: seed.title,
          p_description: seed.note ?? null,
          p_category: seed.category ?? 'food',
          p_expense_date: seed.date ?? '2026-12-01',
          p_paid_by: seed.paidBy,
          p_split_type: seed.splitType ?? 'SPLIT',
          p_total_paise: seed.totalPaise,
          p_participants: seed.shares.map(([member_id, share_paise]) => ({ member_id, share_paise, ...seed.extra?.[member_id] })),
          p_items: seed.items ?? null,
        },
      }
      expenses.push(expense)
      syncLedger(expense)
      return expense
    },
    /** A payment someone recorded earlier (confirmed unless `status` says otherwise), posted once confirmed. */
    seedSettlement(
      groupId: string,
      seed: {
        from: string
        to: string
        amountPaise: number
        status?: FakeSettlement['status']
        date?: string
        note?: string | null
        recordedBy?: string
        recordedByName?: string
        method?: FakeSettlement['method']
        roundTransferId?: string
      },
    ) {
      const status = seed.status ?? 'confirmed'
      const x: FakeSettlement = {
        id: fakeExpenseId(),
        group_id: groupId,
        from_member_id: seed.from,
        to_member_id: seed.to,
        amount_paise: seed.amountPaise,
        settled_on: seed.date ?? '2026-12-06',
        note: seed.note ?? null,
        status,
        recorded_by: seed.recordedBy ?? listOf(groupId).find((m) => m.member_id === seed.from)?.user_id ?? null,
        recorded_by_name: seed.recordedByName ?? listOf(groupId).find((m) => m.member_id === seed.from)?.full_name ?? null,
        created_at: now(),
        resolved_at: status === 'pending' ? null : now(),
        resolved_by: status === 'pending' ? null : (listOf(groupId).find((m) => m.member_id === seed.to)?.user_id ?? null),
        resolved_by_name: status === 'pending' ? null : (listOf(groupId).find((m) => m.member_id === seed.to)?.full_name ?? null),
        method: seed.method ?? 'manual',
        round_transfer_id: seed.roundTransferId ?? null,
      }
      settlements.push(x)
      syncSettlement(x)
      return x
    },
    /** Money back on an expense, with each person's part (member id → paise). */
    seedRefund(groupId: string, seed: { expenseId: string; receivedBy: string; amountPaise: number; parts: [string, number][]; date?: string; note?: string | null }) {
      const r: FakeRefund = {
        id: fakeExpenseId(),
        group_id: groupId,
        expense_id: seed.expenseId,
        received_by: seed.receivedBy,
        amount_paise: seed.amountPaise,
        refund_date: seed.date ?? '2026-12-06',
        note: seed.note ?? null,
        recorded_by: me.id,
        recorded_by_name: me.name,
        created_at: now(),
        shares: seed.parts.map(([member_id, amount_paise]) => ({ member_id, amount_paise })),
      }
      refunds.push(r)
      syncRefund(r)
      return r
    },
    /** One of your personal expenses, posted to your own books. */
    seedPersonalExpense(seed: { title: string; amountPaise: number; date?: string; category?: string; note?: string | null }) {
      const e: FakePersonalExpense = {
        id: fakeExpenseId(),
        title: seed.title,
        description: seed.note ?? null,
        category: seed.category ?? 'food',
        amount_paise: seed.amountPaise,
        expense_date: seed.date ?? '2026-12-04',
        status: 'recorded',
        created_at: now(),
        updated_at: now(),
        deleted_at: null,
      }
      personalExpenses.push(e)
      syncPersonal(e)
      return e
    },
    /** Someone's UPI ID, as their profile has it. */
    seedUpiId(userId: string, upiId: string | null) {
      if (upiId) upiIds.set(userId, upiId)
      else upiIds.delete(userId)
    },
    /**
     * A round finalized earlier from the group's books as they stand: the snapshot and the plan the
     * server would save (`status` 'carried_forward' keeps it all outstanding).
     */
    seedRound(groupId: string, { status = 'open' as FakeRound['status'], finalizedBy = me.id, finalizedByName = me.name } = {}) {
      const balances = balancesOf(groupId)
      const head = headOf(groupId)
      if (head === null || balances.length === 0) throw new Error('Nothing to finalize')
      const plan = simplifyDebts(balances.map((b) => ({ id: b.member_id, balancePaise: b.balance_paise })))
      const number = rounds.filter((r) => r.group_id === groupId).reduce((n, r) => Math.max(n, r.number), 0) + 1
      const closed = status !== 'open'
      const round: FakeRound = {
        id: fakeExpenseId(),
        group_id: groupId,
        number,
        as_of_entry_id: head,
        status,
        finalized_by: finalizedBy,
        finalized_by_name: finalizedByName,
        finalized_at: now(),
        closed_at: closed ? now() : null,
        closed_by: closed ? finalizedBy : null,
        closed_by_name: closed ? finalizedByName : null,
        balances,
        transfers: plan.map((t, i) => ({
          id: fakeExpenseId(),
          position: i + 1,
          from_member_id: t.fromId,
          to_member_id: t.toId,
          amount_paise: t.amountPaise,
          carried_forward_paise: status === 'carried_forward' ? t.amountPaise : null,
        })),
      }
      rounds.push(round)
      return round
    },
    get rounds() {
      return rounds
    },
    get settlements() {
      return settlements
    },
    get refunds() {
      return refunds
    },
    get personalExpenses() {
      return personalExpenses
    },
    get personalEntries() {
      return personalEntries
    },
    /** Someone changed an expense (its shares, payer, date or status): the books are corrected by reversal. */
    changeExpense(expenseId: string, change: { status?: 'approved' | 'pending'; shares?: [string, number][]; paidBy?: string; totalPaise?: number; date?: string }) {
      const e = expenses.find((x) => x.id === expenseId)
      if (!e) throw new Error(`No expense ${expenseId}`)
      if (change.status) e.status = change.status
      if (change.paidBy) e.paid_by = e.args.p_paid_by = change.paidBy
      if (change.totalPaise !== undefined) e.total_paise = e.args.p_total_paise = change.totalPaise
      if (change.date) e.args.p_expense_date = change.date
      if (change.shares) e.args.p_participants = change.shares.map(([member_id, share_paise]) => ({ member_id, share_paise }))
      syncLedger(e)
      return e
    },
    get groups() {
      return groups
    },
  }
}

export type FakeGroups = ReturnType<typeof createFakeGroups>
