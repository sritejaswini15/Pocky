/**
 * TEST-ONLY in-memory stand-in for the groups API (the RPCs and the groups table update), so unit
 * tests can drive the Groups UI deterministically. It mimics the database's responses closely
 * enough for the UI; the real rules are tested against Postgres in supabase/tests and
 * tests/integration. It must never be imported by app code.
 */
import { handleCreateExpense, type ReviseExpenseArgs, type ReviseResult, type SaveExpenseArgs } from '../../supabase/functions/_shared/create-expense.ts'
import { handleRecordRefund, type SaveRefundArgs } from '../../supabase/functions/_shared/record-refund.ts'
import { handleFinalizeRound, type SettlementSnapshot } from '../../supabase/functions/_shared/finalize-round.ts'
import { simplifyDebts } from '../../supabase/functions/_shared/debt-simplification.ts'
import { CHARGE_LINE_NAMES, type ChargeLineKind } from '../../supabase/functions/_shared/bill-split.ts'
import type { ReviseReceiptSplitArgs, SaveReceiptSplitArgs, StoredSplitVersion } from '../../supabase/functions/_shared/split-receipt.ts'
import { createFakeInbox } from './fake-inbox'
import { createFakeNotifications } from './fake-notifications'
import { createFakeMoney } from './fake-money'
import { createFakePersonal } from './fake-personal'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

/** How fake-groups reaches the receipts: what stops one being attached, and attaching it. */
export type ReceiptLink = {
  check(receiptId: string, expenseId: string | null): DbError | null
  set(receiptId: string, expenseId: string | null): void
}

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
  /** Phase 8: pending and disputed expenses aren't in the books. */
  status: 'approved' | 'pending' | 'disputed'
  created_at: string
  args: Omit<SaveExpenseArgs, 'p_split_type'> & { p_split_type: SaveExpenseArgs['p_split_type'] | 'RECEIPT' }
  /** A receipt split item by item (split_type RECEIPT): its bill, as get_group_ledger returns it. */
  bill?: FakeBill
  latest_version: number
  approved_version: number | null
  /** Every version, oldest first. The expense itself is the one in force (or, before any is approved, the latest). */
  versions: FakeVersion[]
  /** Every answer, oldest first. */
  approvals: FakeApproval[]
  /** Share links for invited people. */
  links: { id: string; member_id: string; token: string; created_at: string; expires_at: string; revoked: boolean; created_by_name: string }[]
}

/** What a version of an expense is (the live expense's fields, as they were). */
export type FakeContent = Pick<FakeExpense, 'total_paise' | 'paid_by' | 'args' | 'bill'>

export type FakeVersion = {
  version: number
  status: 'pending' | 'disputed' | 'approved' | 'superseded' | 'withdrawn'
  origin: 'created' | 'corrected' | 'legacy' | 'membership_merged'
  change_note: string | null
  request_id: string | null
  created_by: string | null
  created_by_name: string | null
  created_at: string
  decided_at: string | null
  decided_by: string | null
  decided_by_name: string | null
  content: FakeContent
}

export type FakeApproval = {
  id: number
  version: number
  member_id: string
  decision: 'accepted' | 'disputed' | 'correction_requested'
  note: string | null
  suggested_share_paise: number | null
  via: 'member' | 'proposer' | 'on_behalf' | 'link'
  responded_by: string | null
  responded_by_name: string | null
  at: string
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
  merchant: string | null
  payment_method: string | null
  amount_paise: number
  expense_date: string
  status: 'recorded' | 'deleted'
  version: number
  /** The receipt attached to it (the receipts' personal_expense_id, kept in step: see linkReceipts). */
  receipt_id: string | null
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
  /** 'pending' waits for everyone but whoever added it (the payer's account, or you). */
  status?: 'approved' | 'pending'
  /** Whose account added it (default: the payer's, or yours for someone invited). */
  createdBy?: string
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
  /** Personal categories, merchant rules, suggestions and versions (Phase 9A). */
  const personal = createFakePersonal(me, { now: () => new Date().toISOString(), newId: () => fakeExpenseId() })
  /** Budgets, savings, bills and balances, and the overview worked out from them (Phase 9B). */
  const money = createFakeMoney({
    now: () => new Date().toISOString(),
    newId: () => fakeExpenseId(),
    personalExpenses: () => personalExpenses,
    groupBalances: () => groups.filter((g) => myRow(g.id)).map((g) => myBalance(g)),
    categories: () => personal.ledgerCategories(),
    usable: (category) => personal.usable(category),
    savePersonalExpense: (args) => handlers.save_personal_expense!(args),
    today: () => {
      const d = new Date()
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    },
  })
  /** The transaction inbox (Phase 11): typed-in and imported payments, classified into expenses. */
  const inbox = createFakeInbox({
    now: () => new Date().toISOString(),
    newId: () => fakeExpenseId(),
    today: () => {
      const d = new Date()
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    },
    me: () => me.id,
    personalExpenses: () => personalExpenses,
    groupExpenses: () =>
      expenses.map((e) => {
        const g = find(e.group_id)
        const payer = listOf(e.group_id).find((m) => m.member_id === e.paid_by)
        return {
          id: e.id,
          groupId: e.group_id,
          groupName: g?.name ?? '',
          groupEmoji: g?.emoji ?? '👥',
          title: e.args.p_title,
          category: e.args.p_category,
          totalPaise: e.total_paise,
          date: e.args.p_expense_date,
          status: e.status,
          createdBy: e.args.p_user_id,
          paidByMe: payer?.user_id === me.id,
          inGroup: !!myRow(e.group_id),
        }
      }),
    savePersonalExpense: (args) => handlers.save_personal_expense!(args),
    personalForRequest: (requestId) => personalRequests.get(requestId),
  })
  /** Notifications, preferences, push devices, export and account deletion (Phase 12). */
  const notifications = createFakeNotifications({
    now: () => new Date().toISOString(),
    newId: () => fakeExpenseId(),
    activeGroups: () =>
      groups
        .filter((g) => myRow(g.id))
        .map((g) => ({ id: g.id, name: g.name, emoji: g.emoji, role: myRow(g.id)!.role, balance_paise: myBalance(g) })),
    exportRest: () => ({
      profile: { id: me.id, full_name: me.name },
      groups: groups.filter((g) => myRow(g.id)).map((g) => ({ id: g.id, name: g.name, emoji: g.emoji })),
      personal_expenses: structuredClone(personalExpenses),
    }),
  })
  /** The receipts backend, for attaching one to a personal expense (set by fake-supabase). */
  let receiptLink: ReceiptLink | null = null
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
  /* ---------- Phase 8: versions and answers, as the database keeps them ---------- */
  let approvalSeq = 0
  let shareSeq = 0
  const contentOf = (x: FakeContent): FakeContent =>
    structuredClone({ total_paise: x.total_paise, paid_by: x.paid_by, args: x.args, ...(x.bill ? { bill: x.bill } : {}) })
  /** Everyone who must agree to a version: the people in it, in order, then whoever paid. */
  const approversOf = (c: FakeContent) => {
    const ids = c.args.p_participants.map((x) => x.member_id)
    return ids.includes(c.paid_by) ? ids : [...ids, c.paid_by]
  }
  const latestOf = (e: FakeExpense) => e.versions[e.versions.length - 1]!
  /** Each person's latest answer to a version. */
  const answersTo = (e: FakeExpense, version: number) => {
    const latest = new Map<string, FakeApproval>()
    for (const a of e.approvals) if (a.version === version) latest.set(a.member_id, a)
    return latest
  }
  const nameOfUser = (groupId: string, userId: string | null) =>
    userId === null ? null : userId === me.id ? me.name : (listOf(groupId).find((m) => m.user_id === userId)?.full_name ?? null)
  const comparable = (c: FakeContent) =>
    JSON.stringify([
      c.total_paise,
      c.paid_by,
      c.args.p_title,
      c.args.p_description,
      c.args.p_category,
      c.args.p_expense_date,
      c.args.p_split_type,
      c.args.p_participants,
      c.args.p_items ?? null,
      c.bill ?? null,
    ])
  function applyContent(e: FakeExpense, c: FakeContent) {
    const copy = contentOf(c)
    e.total_paise = copy.total_paise
    e.paid_by = copy.paid_by
    e.args = copy.args
    if (copy.bill) e.bill = copy.bill
    else delete e.bill
  }
  const isUnderReview = (v: FakeVersion) => v.status === 'pending' || v.status === 'disputed'
  function makeVersion(groupId: string, version: number, content: FakeContent, origin: FakeVersion['origin'], createdBy: string | null, note: string | null, requestId: string | null): FakeVersion {
    return {
      version,
      status: 'pending',
      origin,
      change_note: note,
      request_id: requestId,
      created_by: createdBy,
      created_by_name: nameOfUser(groupId, createdBy),
      created_at: now(),
      decided_at: null,
      decided_by: null,
      decided_by_name: null,
      content: contentOf(content),
    }
  }
  /** Something someone (not necessarily you) did, in the feed. */
  function logBy(groupId: string, actor: string | null, kind: string, details: Record<string, unknown>, subjectName: string | null = null) {
    const row = log(groupId, kind, Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined && v !== null)), subjectName)
    if (actor !== me.id) {
      const m = actor ? listOf(groupId).find((x) => x.user_id === actor) : undefined
      Object.assign(row, { actor_id: actor, actor_name: m?.full_name ?? null, actor_avatar_emoji: m?.avatar_emoji ?? null })
    }
    return row
  }
  function recordAnswer(e: FakeExpense, memberId: string, decision: FakeApproval['decision'], note: string | null, share: number | null, via: FakeApproval['via'], by: string | null) {
    e.approvals.push({
      id: ++approvalSeq,
      version: e.latest_version,
      member_id: memberId,
      decision,
      note,
      suggested_share_paise: share,
      via,
      responded_by: by,
      responded_by_name: nameOfUser(e.group_id, by),
      at: now(),
    })
  }
  /** private.review_expense: approved once everyone in the latest version accepted it (and is still in the group). */
  function review(e: FakeExpense, actor: string | null, announce = true): FakeVersion['status'] {
    const v = latestOf(e)
    if (!isUnderReview(v)) return v.status
    const approvers = approversOf(v.content)
    const answers = answersTo(e, v.version)
    const inGroup = (id: string) => listOf(e.group_id).some((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
    const status = approvers.some((id) => answers.has(id) && answers.get(id)!.decision !== 'accepted')
      ? 'disputed'
      : approvers.every((id) => answers.get(id)?.decision === 'accepted' && inGroup(id))
        ? 'approved'
        : 'pending'
    if (status !== 'approved') {
      v.status = status
      if (e.approved_version === null) e.status = status
      return status
    }
    const corrected = e.approved_version !== null
    if (corrected) applyContent(e, v.content)
    Object.assign(v, { status: 'approved', decided_at: now(), decided_by: actor, decided_by_name: nameOfUser(e.group_id, actor) })
    e.status = 'approved'
    e.approved_version = v.version
    syncLedger(e)
    if (announce) {
      logBy(e.group_id, actor, 'expense_approved', {
        expense_id: e.id,
        title: v.content.args.p_title,
        amount_paise: v.content.total_paise,
        category: v.content.args.p_category,
        version: v.version,
        corrected: corrected || undefined,
      })
    }
    return 'approved'
  }
  /** private.start_review: whoever proposed a version agrees to it, if they're in it. */
  function startReview(e: FakeExpense, userId: string) {
    const mine = listOf(e.group_id).find((m) => m.user_id === userId && m.status === 'active')
    if (mine && approversOf(latestOf(e).content).includes(mine.member_id)) recordAnswer(e, mine.member_id, 'accepted', null, null, 'proposer', userId)
    return review(e, userId, false)
  }
  /** Everyone in the latest version who hasn't accepted it does (test helper). */
  function approveAll(e: FakeExpense) {
    const v = latestOf(e)
    const answers = answersTo(e, v.version)
    for (const id of approversOf(v.content)) {
      if (answers.get(id)?.decision === 'accepted') continue
      const m = listOf(e.group_id).find((x) => x.member_id === id)
      if (m?.user_id) recordAnswer(e, id, 'accepted', null, null, 'member', m.user_id)
      else recordAnswer(e, id, 'accepted', null, null, 'on_behalf', e.args.p_user_id)
    }
    return review(e, e.args.p_user_id, false)
  }
  /** A new expense: version 1, waiting for everyone in it but whoever added it. */
  function newExpense(groupId: string, content: FakeContent, createdBy: string, requestId: string | null): FakeExpense {
    const copy = contentOf(content)
    const e: FakeExpense = {
      id: fakeExpenseId(),
      group_id: groupId,
      total_paise: copy.total_paise,
      paid_by: copy.paid_by,
      status: 'pending',
      created_at: now(),
      args: { ...copy.args, p_user_id: createdBy },
      ...(copy.bill ? { bill: copy.bill } : {}),
      latest_version: 1,
      approved_version: null,
      versions: [],
      approvals: [],
      links: [],
    }
    e.versions.push(makeVersion(groupId, 1, e, 'created', createdBy, null, requestId))
    expenses.push(e)
    return e
  }
  const fault = (code: string, message: string): Result => ({ data: null, error: { code, message } })
  /** private.record_response */
  function respond(e: FakeExpense, version: unknown, memberId: string, decision: unknown, rawNote: unknown, suggested: unknown, via: FakeApproval['via'], by: string | null): Result {
    const g = find(e.group_id)
    if (!g) return notAllowed
    if (g.status === 'archived') return fault('PKY03', "This group is archived, so its expenses can't be answered now.")
    const title = e.args.p_title
    if (version !== e.latest_version) return fault('PKY30', `There's a newer version of “${title}”. Look at it again before you answer.`)
    const v = latestOf(e)
    if (v.status === 'approved') return fault('PKY30', `“${v.content.args.p_title}” is already approved: everyone has agreed to it.`)
    if (v.status === 'withdrawn') return fault('PKY30', `This correction of “${title}” was withdrawn.`)
    if (!isUnderReview(v)) return fault('PKY30', `This version of “${title}” isn't waiting for answers.`)
    if (!approversOf(v.content).includes(memberId)) return fault('42501', `Only the people in “${v.content.args.p_title}”, and whoever paid, can answer it.`)
    if (decision !== 'accepted' && decision !== 'disputed' && decision !== 'correction_requested') return fault('22023', 'Say whether you accept it, dispute it or ask for a correction.')
    const share = typeof suggested === 'number' ? suggested : null
    let note = typeof rawNote === 'string' ? rawNote.trim() || null : null
    if (decision === 'accepted') {
      note = null
      if (share !== null) return fault('22023', 'Only a correction request suggests a share.')
    } else {
      if (!note) return fault('22023', "Say what's wrong, so it can be put right.")
      if ([...note].length > 500) return fault('22023', 'Keep the note under 500 characters.')
      if (share !== null && (decision !== 'correction_requested' || share < 0 || share > v.content.total_paise)) {
        return fault('22023', "The share you suggest must be between ₹0 and the expense's total.")
      }
    }
    const prior = answersTo(e, v.version).get(memberId)
    if (prior && prior.decision === decision && prior.note === note && prior.suggested_share_paise === share) return { data: v.status, error: null }
    recordAnswer(e, memberId, decision, note, share, via, by)
    if (decision !== 'accepted') {
      const m = listOf(e.group_id).find((x) => x.member_id === memberId)
      logBy(e.group_id, m?.user_id ?? null, 'expense_disputed', {
        expense_id: e.id,
        title: v.content.args.p_title,
        amount_paise: v.content.total_paise,
        category: v.content.args.p_category,
        version: v.version,
        reason: note,
        correction: decision === 'correction_requested' || undefined,
        suggested_share_paise: share,
        member_id: memberId,
        via: via === 'link' ? 'link' : undefined,
        name: m && !m.user_id ? m.full_name : undefined,
      })
    }
    return { data: review(e, by), error: null }
  }
  /** private.lock_expense_for_correction: only whoever added it, while they're in the group and it isn't archived. */
  function lockForCorrection(e: FakeExpense | undefined, userId: string): Result | null {
    const g = e ? find(e.group_id) : undefined
    if (!e || !g || !listOf(g.id).some((m) => m.user_id === userId && m.status === 'active')) return fault('42501', 'Only members of the group can correct its expenses.')
    if (e.args.p_user_id !== userId) return fault('42501', `Only whoever added “${e.args.p_title}” can correct it.`)
    if (g.status === 'archived') return fault('PKY03', "This group is archived, so its expenses can't be corrected.")
    return null
  }
  /** private.propose_expense_version: a correction, version N+1, answered afresh. */
  function propose(e: FakeExpense, content: FakeContent, userId: string, requestId: string, rawNote: string | null): Result {
    const note = rawNote?.trim() || null
    const latest = latestOf(e)
    if (comparable(content) === comparable(latest.content)) return fault('22023', 'Nothing has changed. Change something before sending a correction.')
    if (isUnderReview(latest)) Object.assign(latest, { status: 'superseded', decided_at: now(), decided_by: userId, decided_by_name: nameOfUser(e.group_id, userId) })
    const number = e.latest_version + 1
    const fixed = contentOf(content)
    fixed.args = { ...fixed.args, p_user_id: e.args.p_user_id, p_group_id: e.group_id, p_request_id: e.args.p_request_id }
    e.versions.push(makeVersion(e.group_id, number, fixed, 'corrected', userId, note, requestId))
    e.latest_version = number
    if (e.approved_version === null) {
      applyContent(e, fixed)
      e.status = 'pending'
    }
    const status = startReview(e, userId)
    logBy(e.group_id, userId, 'expense_revised', {
      expense_id: e.id,
      title: fixed.args.p_title,
      amount_paise: fixed.total_paise,
      previous_amount_paise: latest.content.total_paise,
      category: fixed.args.p_category,
      version: number,
      reason: note,
      status,
    })
    return { data: { id: e.id, version: number, status }, error: null }
  }
  /** The checks the database makes on what a version says: everyone in it is in the group, and it adds up. */
  function checkContent(groupId: string, c: FakeContent): Result | null {
    const inGroup = (id: unknown) => listOf(groupId).some((m) => m.member_id === id && (m.status === 'active' || m.status === 'pending'))
    if (!c.args.p_participants.length || !c.args.p_participants.every((x) => inGroup(x.member_id)) || !inGroup(c.paid_by)) return fail('PKY14')
    const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
    if (sum(c.args.p_participants.map((x) => x.share_paise)) !== c.total_paise) return fail('PKY15')
    if (c.args.p_items && sum(c.args.p_items.map((i) => i.unit_price_paise * i.quantity)) !== c.total_paise) return fail('PKY15')
    if (c.args.p_split_type === 'PERCENTAGE' && sum(c.args.p_participants.map((x) => x.percentage_basis_points ?? 0)) !== 10_000) return fail('PKY15')
    return null
  }
  /** A share link, if it works (private.usable_share_link): its expense and link. */
  function linkFor(token: unknown) {
    for (const e of expenses) {
      const link = e.links.find((l) => l.token === token)
      if (link) return { e, link }
    }
    return null
  }
  const memberName = (m: FakeMemberRow | undefined) => m?.full_name ?? (m?.phone_last4 ? `••••${m.phone_last4}` : null)

  /** A version as private.expense_snapshot stores it. */
  function contentJson(c: FakeContent) {
    return {
      title: c.args.p_title,
      description: c.args.p_description,
      category: c.args.p_category,
      expense_date: c.args.p_expense_date,
      total_amount_paise: c.total_paise,
      split_type: c.args.p_split_type,
      paid_by: c.paid_by,
      participants: c.args.p_participants.map((x) => ({
        member_id: x.member_id,
        share_paise: x.share_paise,
        percentage_basis_points: x.percentage_basis_points ?? null,
        share_count: x.share_count ?? null,
      })),
      items: (c.args.p_items ?? []).map((i) => ({
        name: i.name,
        unit_price_paise: i.unit_price_paise,
        quantity: i.quantity,
        amount_paise: i.unit_price_paise * i.quantity,
        split_method: i.split,
        consumers: i.consumers,
      })),
      ...(c.bill ? { bill: structuredClone(c.bill) } : {}),
    }
  }
  const answerJson = (a: FakeApproval) => ({
    member_id: a.member_id,
    decision: a.decision,
    note: a.note,
    suggested_share_paise: a.suggested_share_paise,
    via: a.via,
    responded_by: a.responded_by,
    responded_by_name: a.responded_by_name,
    at: a.at,
  })
  /** private.expense_review_json: where the latest version stands. */
  function reviewJson(e: FakeExpense) {
    const v = latestOf(e)
    const approvers = approversOf(v.content)
    const answers = answersTo(e, v.version)
    return {
      version: v.version,
      status: v.status,
      origin: v.origin,
      change_note: v.change_note,
      proposed_by: v.created_by,
      proposed_by_name: v.created_by_name,
      proposed_at: v.created_at,
      approvers,
      responses: approvers.flatMap((id) => (answers.has(id) ? [answerJson(answers.get(id)!)] : [])),
      proposal:
        e.approved_version !== null && isUnderReview(v)
          ? {
              title: v.content.args.p_title,
              total_amount_paise: v.content.total_paise,
              paid_by: v.content.paid_by,
              participants: v.content.args.p_participants.map((x) => ({ member_id: x.member_id, share_paise: x.share_paise })),
            }
          : null,
    }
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
    return {
      id: e.id,
      ...contentJson(e),
      status: e.status,
      created_by: e.args.p_user_id,
      created_by_name: nameOfUser(e.group_id, e.args.p_user_id),
      created_at: e.created_at,
      latest_version: e.latest_version,
      approved_version: e.approved_version,
      review: reviewJson(e),
    }
  }

  /** get_expense_details */
  function expenseDetails(e: FakeExpense) {
    const g = find(e.group_id)!
    const named = new Set([...e.versions.flatMap((v) => approversOf(v.content)), ...e.approvals.map((a) => a.member_id)])
    const order = { active: 0, pending: 1, left: 2, removed: 2 } as const
    return {
      expense: expenseJson(e),
      group: { id: g.id, name: g.name, emoji: g.emoji, status: g.status },
      my_member_id: myRow(g.id)?.member_id ?? null,
      members: listOf(g.id)
        .filter((m) => m.status === 'active' || m.status === 'pending' || named.has(m.member_id))
        .sort((a, b) => order[a.status] - order[b.status])
        .map(memberJson),
      versions: [...e.versions].reverse().map((v) => ({
        version: v.version,
        status: v.status,
        origin: v.origin,
        change_note: v.change_note,
        created_by: v.created_by,
        created_by_name: v.created_by_name,
        created_at: v.created_at,
        decided_at: v.decided_at,
        decided_by: v.decided_by,
        decided_by_name: v.decided_by_name,
        snapshot: { id: e.id, ...contentJson(v.content) },
        approvers: approversOf(v.content),
        responses: e.approvals.filter((a) => a.version === v.version).map((a) => ({ id: a.id, ...answerJson(a) })),
      })),
      share_links:
        e.args.p_user_id === me.id
          ? e.links
              .filter((l) => !l.revoked)
              .map((l) => ({ member_id: l.member_id, created_at: l.created_at, expires_at: l.expires_at, expired: Date.parse(l.expires_at) <= Date.now() }))
          : [],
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
      personal_categories: personal.ledgerCategories(),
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
    // As the database's save_personal_expense (Phase 9A): versions, learning, the receipt.
    save_personal_expense: (args) => {
      const id = args.p_expense_id as string | null
      if (!id) {
        const repeat = personalExpenses.find((x) => x.id === personalRequests.get(args.p_request_id as string))
        if (repeat) return { data: { id: repeat.id, version: repeat.version, learned: null }, error: null }
      }
      const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim() || null
      const title = clean(args.p_title)
      const merchant = clean(args.p_merchant)
      const amount = args.p_amount_paise as number
      const method = args.p_payment_method as string | null
      if (!title || [...title].length > 60 || !Number.isSafeInteger(amount) || amount < 1) return fail('22023')
      if (merchant && [...merchant].length > 80) return { data: null, error: { code: '22023', message: "Keep the merchant's name to 80 characters." } }
      if (!method || !['upi', 'cash', 'debit_card', 'credit_card', 'net_banking', 'wallet', 'other'].includes(method)) return { data: null, error: { code: '22023', message: 'Pick how you paid.' } }
      const e = id ? personalExpenses.find((x) => x.id === id) : undefined
      if (id && !e) return notAllowed
      if (e?.status === 'deleted') return fail('PKY18')
      if (e && args.p_base_version !== e.version) return { data: null, error: { code: 'PKY31', message: 'This expense was changed since you opened it.' } }
      const category = args.p_category as string
      if (!personal.usable(category) && (!e || e.category !== category)) return { data: null, error: { code: '22023', message: 'Pick one of your categories.' } }
      const receiptId = (args.p_receipt_id as string | null | undefined) ?? null
      if (receiptId) {
        const problem = receiptLink ? receiptLink.check(receiptId, id) : { code: '42501', message: 'You can only attach your own receipts.' }
        if (problem) return { data: null, error: problem }
      }
      const fields = {
        title,
        description: clean(args.p_description),
        category,
        merchant,
        payment_method: method,
        amount_paise: amount,
        expense_date: args.p_expense_date as string,
      }
      const before = e ? { ...e } : null
      let saved: FakePersonalExpense
      if (e) {
        saved = e
        const changed = (Object.keys(fields) as (keyof typeof fields)[]).some((k) => e[k] !== fields[k])
        if (changed) {
          Object.assign(e, fields, { version: e.version + 1, updated_at: now() })
          personal.addVersion({ expense_id: e.id, version: e.version, change: 'edited', ...fields, status: 'recorded' })
        }
      } else {
        saved = { id: fakeExpenseId(), ...fields, status: 'recorded', version: 1, receipt_id: null, created_at: now(), updated_at: now(), deleted_at: null }
        personalExpenses.push(saved)
        personalRequests.set(args.p_request_id as string, saved.id)
        personal.addVersion({ expense_id: saved.id, version: 1, change: 'created', ...fields, status: 'recorded' })
      }
      if (saved.receipt_id !== receiptId) {
        if (saved.receipt_id) receiptLink?.set(saved.receipt_id, null)
        if (receiptId) receiptLink?.set(receiptId, saved.id)
        saved.receipt_id = receiptId
      }
      const learned =
        merchant && (!before || before.category !== category || (before.merchant ?? '').toLowerCase() !== merchant.toLowerCase())
          ? personal.learn(merchant, title, category)
          : null
      syncPersonal(saved)
      return { data: { id: saved.id, version: saved.version, learned }, error: null }
    },
    delete_personal_expense: (args) => {
      const e = personalExpenses.find((x) => x.id === args.p_expense_id)
      if (!e) return notAllowed
      if (e.status === 'recorded') {
        Object.assign(e, { status: 'deleted', deleted_at: now(), version: e.version + 1 })
        const { title, description, category, merchant, payment_method, amount_paise, expense_date } = e
        personal.addVersion({ expense_id: e.id, version: e.version, change: 'deleted', title, description, category, merchant, payment_method, amount_paise, expense_date, status: 'deleted' })
        if (e.receipt_id) receiptLink?.set(e.receipt_id, null)
        e.receipt_id = null
        syncPersonal(e)
      }
      return { data: null, error: null }
    },
    ...personal.handlers,
    ...money.handlers,
    ...inbox.handlers,
    ...notifications.handlers,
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
      if (isUnderReview(latestOf(e))) {
        return fault('PKY18', "A correction of this expense is waiting for answers. Record the refund once it's approved or withdrawn.")
      }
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
      // What the database checks before it commits: everyone is in the group, everything adds up.
      const content: FakeContent = { total_paise: a.p_total_paise, paid_by: a.p_paid_by, args: structuredClone(a) }
      const wrong = checkContent(g.id, content)
      if (wrong) return wrong
      const payer = listOf(g.id).find((m) => m.member_id === a.p_paid_by)!
      // Phase 8: it waits for everyone in it (whoever added it agreed by adding it).
      const expense = newExpense(g.id, content, a.p_user_id, a.p_request_id)
      const status = startReview(expense, a.p_user_id)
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
          status,
        },
        payer.full_name,
      )
      return { data: expense.id, error: null }
    },
    // Callable only by the create-group-expense function (see invoke below), like the real one.
    revise_group_expense: (args) => {
      const a = args as unknown as ReviseExpenseArgs
      const e = expenses.find((x) => x.id === a.p_expense_id)
      const locked = lockForCorrection(e, a.p_user_id)
      if (locked || !e) return locked ?? notAllowed
      const done = e.versions.find((v) => v.request_id === a.p_request_id && v.created_by === a.p_user_id)
      if (done) return { data: { id: e.id, version: done.version, status: done.status }, error: null }
      if (a.p_base_version !== e.latest_version) return fault('PKY31', `“${e.args.p_title}” has changed since you opened it. Look at it again, then correct it.`)
      if (e.args.p_split_type === 'RECEIPT') return fault('22023', 'An expense split from a receipt is corrected item by item, from its bill.')
      const { p_expense_id: _id, p_base_version: _base, p_change_note: note, ...rest } = structuredClone(a)
      const content: FakeContent = { total_paise: a.p_total_paise, paid_by: a.p_paid_by, args: { ...rest, p_group_id: e.group_id } }
      const wrong = checkContent(e.group_id, content)
      if (wrong) return wrong
      return propose(e, content, a.p_user_id, a.p_request_id, note)
    },
    // Callable only by the split-receipt function: the same bill, divided again.
    revise_receipt_split: (args) => {
      const a = args as unknown as ReviseReceiptSplitArgs
      const e = expenses.find((x) => x.id === a.p_expense_id)
      const locked = lockForCorrection(e, a.p_user_id)
      if (locked || !e) return locked ?? notAllowed
      const done = e.versions.find((v) => v.request_id === a.p_request_id && v.created_by === a.p_user_id)
      if (done) return { data: { id: e.id, version: done.version, status: done.status }, error: null }
      if (a.p_base_version !== e.latest_version) return fault('PKY31', `“${e.args.p_title}” has changed since you opened it. Look at it again, then correct it.`)
      const bill = latestOf(e).content.bill
      if (e.args.p_split_type !== 'RECEIPT' || !bill) return fault('22023', 'Only an expense split from a receipt is corrected from its bill.')
      const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
      if (a.p_items.length !== bill.items.length || a.p_charges.length !== bill.charges.length || a.p_charges.some((c, i) => c.kind !== bill.charges[i]!.kind)) return fail('22023')
      const content: FakeContent = {
        total_paise: e.total_paise,
        paid_by: a.p_paid_by,
        args: {
          ...structuredClone(e.args),
          p_title: a.p_title,
          p_description: a.p_description,
          p_category: a.p_category,
          p_expense_date: a.p_expense_date,
          p_paid_by: a.p_paid_by,
          p_participants: a.p_participants.map((x) => ({ member_id: x.member_id, share_paise: x.share_paise })),
        },
        bill: {
          items: bill.items.map((item) => {
            const given = a.p_items.find((x) => x.position === item.position)!
            return { ...item, split_method: given.split, shares: given.shares.map((x) => ({ member_id: x.member_id, weight: x.weight, share_paise: x.share_paise })) }
          }),
          charges: bill.charges.map((c, i) => ({ ...c, distribution: a.p_charges[i]!.distribution, shares: a.p_charges[i]!.shares.map((x) => ({ ...x })) })),
        },
      }
      const wrong = checkContent(e.group_id, content)
      if (wrong) return wrong
      if (
        bill.items.some((item) => sum(a.p_items.find((x) => x.position === item.position)?.shares.map((x) => x.share_paise) ?? []) !== item.amount_paise) ||
        bill.charges.some((c, i) => sum(a.p_charges[i]!.shares.map((x) => x.share_paise)) !== c.amount_paise)
      )
        return fail('PKY15')
      return propose(e, content, a.p_user_id, a.p_request_id, a.p_change_note)
    },
    respond_to_expense: (args) => {
      const e = expenses.find((x) => x.id === args.p_expense_id)
      const mine = e ? myRow(e.group_id) : undefined
      if (!e || !mine) return fault('42501', 'Only members of the group can answer its expenses.')
      return respond(e, args.p_version, mine.member_id, args.p_decision, args.p_note, args.p_suggested_share_paise ?? null, 'member', me.id)
    },
    confirm_expense_for_member: (args) => {
      const e = expenses.find((x) => x.id === args.p_expense_id)
      if (!e || !myRow(e.group_id)) return fault('42501', 'Only members of the group can answer its expenses.')
      if (e.args.p_user_id !== me.id) return fault('42501', `Only whoever added “${e.args.p_title}” can confirm it for someone.`)
      const m = listOf(e.group_id).find((x) => x.member_id === args.p_member_id)
      if (!m || m.user_id || m.status !== 'pending') {
        return fault('22023', "Only someone invited who hasn't joined Pocky yet can be confirmed for. Everyone else answers for themselves.")
      }
      return respond(e, args.p_version, m.member_id, 'accepted', null, null, 'on_behalf', me.id)
    },
    withdraw_expense_correction: (args) => {
      const e = expenses.find((x) => x.id === args.p_expense_id)
      const locked = lockForCorrection(e, me.id)
      if (locked || !e) return locked ?? notAllowed
      if (e.approved_version === null) return fault('22023', `Only a correction of an approved expense can be withdrawn. Correct “${e.args.p_title}” again instead.`)
      const v = latestOf(e)
      if (args.p_version !== e.latest_version || !isUnderReview(v)) return fault('PKY30', `That correction of “${e.args.p_title}” isn't waiting for answers any more.`)
      Object.assign(v, { status: 'withdrawn', decided_at: now(), decided_by: me.id, decided_by_name: me.name })
      return { data: 'withdrawn', error: null }
    },
    create_expense_share_link: (args) => {
      const e = expenses.find((x) => x.id === args.p_expense_id)
      const locked = lockForCorrection(e, me.id)
      if (locked || !e) return locked ?? notAllowed
      const m = listOf(e.group_id).find((x) => x.member_id === args.p_member_id)
      if (!m || m.user_id || m.status !== 'pending') {
        return fault('22023', "Only someone invited who hasn't joined Pocky yet needs a link. Everyone else answers in the app.")
      }
      const v = latestOf(e)
      if (!isUnderReview(v)) return fault('PKY30', `“${e.args.p_title}” isn't waiting for answers.`)
      if (!approversOf(v.content).includes(m.member_id)) return fault('22023', `Only someone in “${e.args.p_title}” can be asked to answer it.`)
      for (const l of e.links) if (l.member_id === m.member_id) l.revoked = true
      const link = {
        id: `link-${++shareSeq}`,
        member_id: m.member_id,
        token: fakeInviteToken(),
        created_at: now(),
        expires_at: new Date(Date.now() + WEEK_MS).toISOString(),
        revoked: false,
        created_by_name: me.name,
      }
      e.links.push(link)
      return { data: { token: link.token, expires_at: link.expires_at }, error: null }
    },
    get_expense_details: (args) => {
      const e = expenses.find((x) => x.id === args.p_expense_id)
      const mine = e ? listOf(e.group_id).some((m) => m.user_id === me.id && m.status !== 'pending') : false
      return { data: e && mine ? expenseDetails(e) : null, error: null }
    },
    list_my_expense_reviews: () => {
      const items = expenses.flatMap((e) => {
        const g = find(e.group_id)
        const mine = myRow(e.group_id)
        const v = latestOf(e)
        if (!g || g.status !== 'active' || !mine || !isUnderReview(v)) return []
        const waiting = approversOf(v.content).includes(mine.member_id) && !e.approvals.some((a) => a.version === v.version && a.member_id === mine.member_id)
        const mineToFix = e.args.p_user_id === me.id && v.status === 'disputed'
        if (!waiting && !mineToFix) return []
        return [
          {
            expense_id: e.id,
            group_id: g.id,
            group_name: g.name,
            group_emoji: g.emoji,
            title: v.content.args.p_title,
            category: v.content.args.p_category,
            total_amount_paise: v.content.total_paise,
            version: v.version,
            status: v.status,
            correction: e.approved_version !== null,
            my_share_paise: v.content.args.p_participants.find((x) => x.member_id === mine.member_id)?.share_paise ?? null,
            paid_by_name: memberName(listOf(g.id).find((m) => m.member_id === v.content.paid_by)),
            proposed_by_name: v.created_by_name,
            proposed_at: v.created_at,
            waiting_for_me: waiting,
            mine_to_fix: mineToFix,
          },
        ]
      })
      return { data: items.sort((a, b) => b.proposed_at.localeCompare(a.proposed_at)), error: null }
    },
    get_shared_expense: (args) => {
      const found = linkFor(args.p_token)
      if (!found) return { data: { state: 'invalid' }, error: null }
      const { e, link } = found
      if (link.revoked) return { data: { state: 'replaced', shared_by: link.created_by_name }, error: null }
      if (Date.parse(link.expires_at) <= Date.now()) return { data: { state: 'expired', shared_by: link.created_by_name }, error: null }
      const m = listOf(e.group_id).find((x) => x.member_id === link.member_id)
      if (m?.user_id) return { data: { state: 'joined', shared_by: link.created_by_name }, error: null }
      if (!m || m.status !== 'pending') return { data: { state: 'invalid' }, error: null }
      const g = find(e.group_id)!
      const v = latestOf(e)
      const approvers = approversOf(v.content)
      const mine = answersTo(e, v.version).get(m.member_id)
      return {
        data: {
          state: 'ok',
          shared_by: link.created_by_name,
          expires_at: link.expires_at,
          group: { name: g.name, emoji: g.emoji, archived: g.status === 'archived' },
          you: { member_id: m.member_id, name: memberName(m) },
          expense: { status: e.status, approved_version: e.approved_version, created_by_name: nameOfUser(e.group_id, e.args.p_user_id) },
          version: {
            number: v.version,
            status: v.status,
            change_note: v.change_note,
            proposed_at: v.created_at,
            proposed_by_name: v.created_by_name,
            snapshot: contentJson(v.content),
            approvers,
          },
          people: approvers.map((id) => {
            const row = listOf(e.group_id).find((x) => x.member_id === id)
            return { member_id: id, name: memberName(row) }
          }),
          response: mine ? { decision: mine.decision, note: mine.note, suggested_share_paise: mine.suggested_share_paise, via: mine.via, at: mine.at } : null,
        },
        error: null,
      }
    },
    respond_to_shared_expense: (args) => {
      const found = linkFor(args.p_token)
      const m = found ? listOf(found.e.group_id).find((x) => x.member_id === found.link.member_id) : undefined
      if (!found || found.link.revoked || Date.parse(found.link.expires_at) <= Date.now() || !m || m.user_id || m.status !== 'pending') {
        return fault('PKY32', "This link doesn't work any more. Ask whoever sent it for a new one.")
      }
      return respond(found.e, args.p_version, m.member_id, args.p_decision, args.p_note, args.p_suggested_share_paise ?? null, 'link', null)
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
      if (fn === 'save_group_expense' || fn === 'save_expense_refund' || fn === 'revise_group_expense' || fn === 'revise_receipt_split') return { data: null, error: { code: '42501', message: `permission denied for function ${fn}` } }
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
                  status: e.status === 'approved' ? 'approved' : 'pending',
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
    if (name === 'delete-account') {
      const result = notifications.deleteAccount(body)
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
      revise: async (args) => revised(handlers.revise_group_expense!({ ...args })),
    })
    return result.status === 200 ? { data: result.body, error: null } : httpError(result.status, (result.body as { error: unknown }).error)
  }

  /** A correction's result, as the Edge Functions get it from the database. */
  function revised(result: Result): ReviseResult {
    if (result.error) return { ok: false, code: result.error.code ?? null, message: result.error.message }
    const done = result.data as { id: string; version: number; status: string }
    return { ok: true, id: done.id, version: done.version, status: done.status }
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
      const expense = newExpense(g.id, {
        total_paise: total,
        paid_by: payer.member_id,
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
      }, a.p_user_id, a.p_request_id)
      const status = startReview(expense, a.p_user_id)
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
          status,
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
      const createdBy = seed.createdBy ?? payerRow?.user_id ?? me.id
      const expense = newExpense(groupId, {
        total_paise: seed.totalPaise,
        paid_by: seed.paidBy,
        args: {
          p_user_id: createdBy,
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
      }, createdBy, null)
      startReview(expense, createdBy)
      // Approved: everyone else accepted it too (themselves, or confirmed for someone invited).
      if ((seed.status ?? 'approved') === 'approved') approveAll(expense)
      return expense
    },
    /** Someone in an expense answers its latest version (an invited person, through a link). */
    answerAs(expenseId: string, memberId: string, decision: FakeApproval['decision'], note: string | null = null, suggestedSharePaise: number | null = null) {
      const e = expenses.find((x) => x.id === expenseId)
      if (!e) throw new Error(`No expense ${expenseId}`)
      const m = listOf(e.group_id).find((x) => x.member_id === memberId)
      const result = respond(e, e.latest_version, memberId, decision, note, suggestedSharePaise, m?.user_id ? 'member' : 'link', m?.user_id ?? null)
      if (result.error) throw new Error(result.error.message)
      return result.data as FakeVersion['status']
    },
    /** The expense's latest version as the split-receipt function loads it. */
    splitVersion(expenseId: string): StoredSplitVersion | null {
      const e = expenses.find((x) => x.id === expenseId)
      if (!e) return null
      const v = latestOf(e)
      return {
        groupId: e.group_id,
        createdBy: e.args.p_user_id,
        splitType: v.content.args.p_split_type,
        version: v.version,
        totalPaise: v.content.total_paise,
        items: (v.content.bill?.items ?? []).map((i) => ({ position: i.position, name: i.name, quantity: i.quantity, amountPaise: i.amount_paise })),
        charges: (v.content.bill?.charges ?? []).map((c) => ({ position: c.position, kind: c.kind, label: c.label, amountPaise: c.amount_paise })),
      }
    },
    /** public.revise_receipt_split, for the split-receipt function. */
    reviseReceiptSplit(args: ReviseReceiptSplitArgs): ReviseResult {
      return revised(handlers.revise_receipt_split!({ ...args }))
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
    seedPersonalExpense(seed: {
      title: string
      amountPaise: number
      date?: string
      category?: string
      note?: string | null
      merchant?: string | null
      paymentMethod?: string | null
      receiptId?: string | null
    }) {
      const e: FakePersonalExpense = {
        id: fakeExpenseId(),
        title: seed.title,
        description: seed.note ?? null,
        category: seed.category ?? 'food',
        merchant: seed.merchant ?? null,
        payment_method: seed.paymentMethod === undefined ? 'upi' : seed.paymentMethod,
        amount_paise: seed.amountPaise,
        expense_date: seed.date ?? '2026-12-04',
        status: 'recorded',
        version: 1,
        receipt_id: seed.receiptId ?? null,
        created_at: now(),
        updated_at: now(),
        deleted_at: null,
      }
      personalExpenses.push(e)
      personal.addVersion({
        expense_id: e.id,
        version: 1,
        change: 'created',
        title: e.title,
        description: e.description,
        category: e.category,
        merchant: e.merchant,
        payment_method: e.payment_method,
        amount_paise: e.amount_paise,
        expense_date: e.expense_date,
        status: 'recorded',
      })
      if (e.receipt_id) receiptLink?.set(e.receipt_id, e.id)
      syncPersonal(e)
      return e
    },
    /** Personal categories, merchant rules and versions (see fake-personal.ts). */
    personal,
    /** Budgets, savings, bills and balances (see fake-money.ts). */
    money,
    /** The transaction inbox (see fake-inbox.ts). */
    inbox,
    /** Notifications, push devices, export and account deletion (see fake-notifications.ts). */
    notifications,
    /** A query on personal_merchant_rules or personal_expense_versions (failNext(name) applies). */
    personalTable(name: 'personal_merchant_rules' | 'personal_expense_versions') {
      return personal.table(name, () => {
        const failure = failures.get(name)
        if (failure) failures.delete(name)
        return failure
      })
    },
    /** Wires in the receipts, for attaching one to a personal expense. */
    linkReceipts(link: ReceiptLink) {
      receiptLink = link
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
    changeExpense(expenseId: string, change: { status?: 'approved'; shares?: [string, number][]; paidBy?: string; totalPaise?: number; date?: string }) {
      const e = expenses.find((x) => x.id === expenseId)
      if (!e) throw new Error(`No expense ${expenseId}`)
      if (change.paidBy || change.totalPaise !== undefined || change.date || change.shares) {
        // A correction everyone agreed to: a new version, in force at once if the expense was approved.
        const c = contentOf(latestOf(e).content)
        if (change.paidBy) c.paid_by = c.args.p_paid_by = change.paidBy
        if (change.totalPaise !== undefined) c.total_paise = c.args.p_total_paise = change.totalPaise
        if (change.date) c.args.p_expense_date = change.date
        if (change.shares) c.args.p_participants = change.shares.map(([member_id, share_paise]) => ({ member_id, share_paise }))
        const latest = latestOf(e)
        if (isUnderReview(latest)) latest.status = 'superseded'
        const v = makeVersion(e.group_id, e.latest_version + 1, c, 'corrected', e.args.p_user_id, null, null)
        e.versions.push(v)
        e.latest_version = v.version
        applyContent(e, c)
        if (e.approved_version !== null) {
          Object.assign(v, { status: 'approved', decided_at: now() })
          e.approved_version = v.version
          syncLedger(e)
        } else e.status = 'pending'
      }
      if (change.status === 'approved') approveAll(e)
      return e
    },
    get groups() {
      return groups
    },
  }
}

export type FakeGroups = ReturnType<typeof createFakeGroups>
