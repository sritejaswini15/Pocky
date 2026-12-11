import { z } from 'zod'
import { CHARGE_LINE_KINDS, type ChargeLineKind } from '../../supabase/functions/_shared/bill-split.ts'
import type { CreateExpenseRequest } from '../../supabase/functions/_shared/create-expense.ts'
import type { ReviseReceiptSplitRequest } from '../../supabase/functions/_shared/split-receipt.ts'
import {
  SPLIT_SUMMARIES,
  describeExpenseError,
  formatBasisPoints,
  newExpenseDraft,
  readFunctionError,
  type ExpenseDraft,
  type ExpenseSplitType,
} from './expenses'
import type { ChargeKind, Receipt } from './receipts'
import { describeSplitError, type SplitDraft, type SplitReceiptRequest } from './receiptSplit'
import { describeGroupError, GroupActionError } from './groups'
import {
  memberSchema,
  responseSchema,
  toMember,
  toResponse,
  versionOriginSchema,
  versionStatusSchema,
  type LedgerExpense,
  type LedgerMember,
  type ResponseVia,
  type ReviewDecision,
  type ReviewResponse,
  type VersionOrigin,
  type VersionStatus,
  expenseSchema,
  toExpense,
} from './ledger'
import { formatPaise } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Expense approvals and disputes (Phase 8).
 *
 *   Draft     the expense as it's being entered in the app: nothing saved or shared yet.
 *   Pending   saved and waiting for answers. Whoever added it agreed by adding it; everyone else in
 *             it, and whoever paid, is asked.
 *   Disputed  someone in it disputed it, or asked for a correction (with a note).
 *   Approved  everyone in it accepted this version: it is posted to the group's books.
 *
 * A correction is a new version (2, 3…), answered afresh; earlier versions and every answer are
 * kept. An approved expense can be corrected too: the approved version stays in force until the
 * correction is approved (or withdrawn). Someone invited by phone without an account can be
 * confirmed for by whoever added the expense, or answer through an expiring share link.
 * ---------------------------------------------------------------------------------------------- */

const int = z.number().int()

/** A version's snapshot (private.expense_snapshot), leniently: older versions may lack newer fields. */
const snapshotSchema = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  total_amount_paise: int,
  category: z.string(),
  expense_date: z.string(),
  split_type: z.enum(Object.keys(SPLIT_SUMMARIES) as [ExpenseSplitType, ...ExpenseSplitType[]]),
  paid_by: z.string(),
  participants: z.array(
    z.object({
      member_id: z.string(),
      share_paise: int,
      percentage_basis_points: int.nullable().optional(),
      share_count: int.nullable().optional(),
    }),
  ),
  items: z
    .array(
      z.object({
        name: z.string(),
        unit_price_paise: int,
        quantity: int,
        amount_paise: int.optional(),
        split_method: z.enum(['equal', 'units']).optional(),
        consumers: z.array(z.object({ member_id: z.string(), units: int.nullable().optional(), share_paise: int })).optional(),
      }),
    )
    .optional(),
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
    .nullable()
    .optional(),
})

/** A version's snapshot as an expense, for the same breakdowns the ledger shows. */
export function snapshotExpense(
  raw: z.output<typeof snapshotSchema>,
  meta: { id: string; status: LedgerExpense['status']; createdBy: string | null; createdByName: string | null; createdAt: string },
): LedgerExpense {
  return toExpense({
    id: meta.id,
    title: raw.title,
    description: raw.description ?? null,
    category: raw.category,
    expense_date: raw.expense_date,
    total_amount_paise: raw.total_amount_paise,
    split_type: raw.split_type,
    status: meta.status,
    paid_by: raw.paid_by,
    created_by: meta.createdBy,
    created_by_name: meta.createdByName,
    created_at: meta.createdAt,
    participants: raw.participants.map((p) => ({
      member_id: p.member_id,
      share_paise: p.share_paise,
      percentage_basis_points: p.percentage_basis_points ?? null,
      share_count: p.share_count ?? null,
    })),
    items: (raw.items ?? []).map((i) => ({
      name: i.name,
      unit_price_paise: i.unit_price_paise,
      quantity: i.quantity,
      amount_paise: i.amount_paise ?? i.unit_price_paise * i.quantity,
      split_method: i.split_method ?? 'equal',
      consumers: (i.consumers ?? []).map((c) => ({ member_id: c.member_id, units: c.units ?? null, share_paise: c.share_paise })),
    })),
    ...(raw.bill ? { bill: raw.bill } : {}),
  })
}

/* ---------- One expense, with its whole history (get_expense_details) ---------- */

/** One answer, as recorded (append-only: someone who changes their mind answers again). */
export type RecordedResponse = ReviewResponse & { id: number }

export type ExpenseVersion = {
  version: number
  status: VersionStatus
  origin: VersionOrigin
  changeNote: string | null
  createdBy: string | null
  createdByName: string | null
  createdAt: string
  decidedAt: string | null
  decidedBy: string | null
  decidedByName: string | null
  /** The version as it was proposed. */
  expense: LedgerExpense
  /** Who must agree to it: everyone in it, then whoever paid. */
  approvers: string[]
  /** Every answer to it, oldest first. */
  responses: RecordedResponse[]
}

export type ShareLinkStatus = { memberId: string; createdAt: string; expiresAt: string; expired: boolean }

export type ExpenseDetails = {
  /** The expense as it stands: the version in force, or (before any is approved) the latest. */
  expense: LedgerExpense
  group: { id: string; name: string; emoji: string | null; status: 'active' | 'archived' }
  myMemberId: string | null
  members: LedgerMember[]
  /** Newest first. */
  versions: ExpenseVersion[]
  /** Share links in use (whoever added it only). */
  shareLinks: ShareLinkStatus[]
}

const detailsSchema = z.object({
  expense: expenseSchema,
  group: z.object({ id: z.string(), name: z.string(), emoji: z.string().nullable(), status: z.enum(['active', 'archived']) }),
  my_member_id: z.string().nullable(),
  members: z.array(memberSchema),
  versions: z.array(
    z.object({
      version: int,
      status: versionStatusSchema,
      origin: versionOriginSchema,
      change_note: z.string().nullable(),
      created_by: z.string().nullable(),
      created_by_name: z.string().nullable(),
      created_at: z.string(),
      decided_at: z.string().nullable(),
      decided_by: z.string().nullable(),
      decided_by_name: z.string().nullable(),
      snapshot: snapshotSchema,
      approvers: z.array(z.string()),
      responses: z.array(responseSchema.extend({ id: int })),
    }),
  ),
  share_links: z.array(z.object({ member_id: z.string(), created_at: z.string(), expires_at: z.string(), expired: z.boolean() })),
})

const versionExpenseStatus = (status: VersionStatus): LedgerExpense['status'] =>
  status === 'approved' ? 'approved' : status === 'disputed' ? 'disputed' : 'pending'

export function parseExpenseDetails(json: unknown): ExpenseDetails {
  const raw = detailsSchema.parse(json)
  return {
    expense: toExpense(raw.expense),
    group: raw.group,
    myMemberId: raw.my_member_id,
    members: raw.members.map(toMember),
    versions: raw.versions.map((v) => ({
      version: v.version,
      status: v.status,
      origin: v.origin,
      changeNote: v.change_note,
      createdBy: v.created_by,
      createdByName: v.created_by_name,
      createdAt: v.created_at,
      decidedAt: v.decided_at,
      decidedBy: v.decided_by,
      decidedByName: v.decided_by_name,
      expense: snapshotExpense(v.snapshot, {
        id: raw.expense.id,
        status: versionExpenseStatus(v.status),
        createdBy: v.created_by,
        createdByName: v.created_by_name,
        createdAt: v.created_at,
      }),
      approvers: v.approvers,
      responses: v.responses.map((r) => ({ ...toResponse(r), id: r.id })),
    })),
    shareLinks: raw.share_links.map((l) => ({ memberId: l.member_id, createdAt: l.created_at, expiresAt: l.expires_at, expired: l.expired })),
  }
}

/** The expense with its history, or null when it doesn't exist or isn't in one of your groups. */
export async function fetchExpenseDetails(client: PockyClient, expenseId: string, signal?: AbortSignal): Promise<ExpenseDetails | null> {
  let query = client.rpc('get_expense_details', { p_expense_id: expenseId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeApprovalError(error)
  return data ? parseExpenseDetails(data) : null
}

/* ---------- Where a version stands ---------- */

export type ApproverState = ReviewDecision | 'waiting'

export type ApproverLine = {
  memberId: string
  state: ApproverState
  /** Their latest answer to this version, if any. */
  response: ReviewResponse | null
  /** In it (with a share), or only asked because they paid. */
  inExpense: boolean
}

/** Each person's latest answer to a version, by member. */
export function latestResponses(responses: readonly ReviewResponse[]): Map<string, ReviewResponse> {
  const latest = new Map<string, ReviewResponse>()
  for (const r of responses) latest.set(r.memberId, r)
  return latest
}

/** Everyone who must agree to a version, and where each one stands. */
export function approverLines(version: Pick<ExpenseVersion, 'approvers' | 'responses' | 'expense'>): ApproverLine[] {
  const latest = latestResponses(version.responses)
  const inIt = new Set(version.expense.participants.map((p) => p.memberId))
  return version.approvers.map((memberId) => {
    const response = latest.get(memberId) ?? null
    return { memberId, state: response?.decision ?? 'waiting', response, inExpense: inIt.has(memberId) }
  })
}

export const DECISION_LABELS: Record<ApproverState, string> = {
  accepted: 'Accepted',
  disputed: 'Disputed',
  correction_requested: 'Asked for a correction',
  waiting: 'Waiting',
}

export const VERSION_STATUS_LABELS: Record<VersionStatus, string> = {
  pending: 'Waiting for answers',
  disputed: 'Disputed',
  approved: 'Approved',
  superseded: 'Replaced by a correction',
  withdrawn: 'Withdrawn',
}

/** How an answer was given, for the history: "by Asha, for Isha", "through a share link"… */
export function viaText(response: Pick<ReviewResponse, 'via' | 'respondedByName'>, whose: string): string {
  const via: ResponseVia = response.via
  switch (via) {
    case 'proposer':
      return `${whose}, by proposing this version`
    case 'on_behalf':
      return `confirmed for ${whose} by ${response.respondedByName ?? 'whoever added it'}`
    case 'link':
      return `${whose}, through a share link`
    default:
      return whose
  }
}

/* ---------- Your part of an expense ---------- */

export type MyPart = {
  /** What the expense says is yours. */
  sharePaise: number
  /** What you paid for it (all of it, if you paid). */
  paidPaise: number
  /** What you owe whoever paid (0 if you paid). */
  owesPaise: number
  /** Items you had: from a receipt's bill or a Dutch split. */
  items: { name: string; amountPaise: number; detail: string | null }[]
  /** Your part of taxes, service, fees, discounts (negative), round-off and anything not itemised. */
  charges: { label: string; kind: ChargeLineKind; amountPaise: number }[]
}

/** Someone's part of an expense: their items, their part of each tax and fee, what they owe and to whom. */
export function partOf(expense: LedgerExpense, memberId: string): MyPart {
  const share = expense.participants.find((p) => p.memberId === memberId)?.sharePaise ?? 0
  const paid = expense.paidBy === memberId ? expense.totalPaise : 0
  const items: MyPart['items'] = []
  const charges: MyPart['charges'] = []
  if (expense.bill) {
    for (const item of expense.bill.items) {
      const mine = item.shares.find((s) => s.memberId === memberId)
      if (!mine) continue
      const sharers = item.shares.length
      const detail =
        sharers === 1
          ? null
          : item.split === 'units'
            ? `${mine.weight ?? 0} of ${item.quantity ?? 1}`
            : item.split === 'weights'
              ? `${mine.weight ?? 0} of ${item.shares.reduce((t, s) => t + (s.weight ?? 0), 0)} parts`
              : `shared by ${sharers}`
      items.push({ name: item.name, amountPaise: mine.sharePaise, detail })
    }
    for (const charge of expense.bill.charges) {
      const mine = charge.shares.find((s) => s.memberId === memberId)
      if (mine && mine.sharePaise !== 0) charges.push({ label: charge.label, kind: charge.kind, amountPaise: mine.sharePaise })
    }
  } else {
    for (const item of expense.items) {
      const mine = item.consumers.find((c) => c.memberId === memberId)
      if (!mine) continue
      const detail = item.split === 'units' ? `${mine.units ?? 0} × ${formatPaise(item.unitPricePaise)}` : item.consumers.length > 1 ? `shared by ${item.consumers.length}` : null
      items.push({ name: item.name, amountPaise: mine.sharePaise, detail })
    }
  }
  return { sharePaise: share, paidPaise: paid, owesPaise: paid ? 0 : share, items, charges }
}

/* ---------- Answering ---------- */

export const REVIEW_NOTE_MAX = 500

const APPROVAL_ERRORS: Record<string, string> = {
  '42501': "You can't do that for this expense. You may not be in it, or no longer in the group.",
  PKY03: "This group is archived, so its expenses can't be answered or corrected.",
  PKY14: "Someone in this expense isn't in the group any more. Correct it without them.",
  PKY30: 'This expense has changed: there is a newer version, or it has been approved or withdrawn. Look at it again.',
  PKY31: 'Someone has corrected this expense since you opened it. Look at the latest version, then correct it again.',
  PKY32: "This link doesn't work any more. Ask whoever sent it for a new one.",
  '22023': 'Some details weren’t accepted. Check them and try again.',
}

/** A database error from one of the approval functions, as a message. */
export function describeApprovalError(error: { code?: string; message?: string } | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error?.message ?? '')) return describeGroupError(error, 'create')
  // The database's own wording for checks on what was entered (a note, a share) is meant for people.
  if (code === '22023' && error?.message && !/invalid input/i.test(error.message)) return new GroupActionError(error.message, code)
  return new GroupActionError((code && APPROVAL_ERRORS[code]) ?? "We couldn't do that. Please try again.", code)
}

export type ReviewAnswer = { decision: ReviewDecision; note: string | null; suggestedSharePaise: number | null }

/** Your answer to the version you saw. Returns where the expense stands after it. */
export async function respondToExpense(client: PockyClient, expenseId: string, version: number, answer: ReviewAnswer): Promise<VersionStatus> {
  const { data, error } = await client.rpc('respond_to_expense', {
    p_expense_id: expenseId,
    p_version: version,
    p_decision: answer.decision,
    p_note: answer.note ?? undefined,
    p_suggested_share_paise: answer.suggestedSharePaise ?? undefined,
  })
  if (error) throw describeApprovalError(error)
  return data as VersionStatus
}

/** Whoever added the expense confirms it for someone invited by phone who has no account yet. */
export async function confirmForMember(client: PockyClient, expenseId: string, version: number, memberId: string): Promise<VersionStatus> {
  const { data, error } = await client.rpc('confirm_expense_for_member', { p_expense_id: expenseId, p_version: version, p_member_id: memberId })
  if (error) throw describeApprovalError(error)
  return data as VersionStatus
}

/** Whoever added an approved expense withdraws a correction that is still waiting. */
export async function withdrawCorrection(client: PockyClient, expenseId: string, version: number): Promise<void> {
  const { error } = await client.rpc('withdraw_expense_correction', { p_expense_id: expenseId, p_version: version })
  if (error) throw describeApprovalError(error)
}

/** The page a share link opens. The token goes after #, so it never reaches a server log. */
export function shareLinkUrl(token: string, origin: string = typeof window === 'undefined' ? '' : window.location.origin): string {
  return `${origin}/review#${token}`
}

/** A new share link for someone invited (any earlier one stops working). The token is shown this once. */
export async function createShareLink(client: PockyClient, expenseId: string, memberId: string): Promise<{ url: string; expiresAt: string }> {
  const { data, error } = await client.rpc('create_expense_share_link', { p_expense_id: expenseId, p_member_id: memberId })
  if (error) throw describeApprovalError(error)
  const link = z.object({ token: z.string(), expires_at: z.string() }).parse(data)
  return { url: shareLinkUrl(link.token), expiresAt: link.expires_at }
}

/* ---------- Correcting (whoever added it) ---------- */

export type Correction = { expenseId: string; baseVersion: number; changeNote: string | null }

/** A new version of an expense entered in the app, through the create-group-expense function. */
export async function correctGroupExpense(
  client: PockyClient,
  request: CreateExpenseRequest,
  correction: Correction,
): Promise<{ id: string; version: number; status: VersionStatus }> {
  const { data, error } = await client.functions.invoke<{ id?: unknown; version?: unknown; status?: unknown }>('create-group-expense', {
    body: { ...request, ...correction },
  })
  if (error) {
    const body = await readFunctionError(error)
    if (body?.code === 'PKY31' || body?.code === 'PKY17') throw describeApprovalError({ code: body.code, message: body.message })
    if (body?.code === '22023' && body.message) throw new GroupActionError(body.message, body.code)
    throw describeExpenseError(body)
  }
  if (!data || typeof data.id !== 'string' || typeof data.version !== 'number') throw describeExpenseError(null)
  return { id: data.id, version: data.version, status: data.status as VersionStatus }
}

/* ---------- What waits for you (list_my_expense_reviews) ---------- */

export type ReviewItem = {
  expenseId: string
  groupId: string
  groupName: string
  groupEmoji: string | null
  title: string
  category: string
  totalPaise: number
  version: number
  status: 'pending' | 'disputed'
  /** A correction of an approved expense. */
  correction: boolean
  mySharePaise: number | null
  paidByName: string | null
  proposedByName: string | null
  proposedAt: string
  /** You haven't answered this version yet. */
  waitingForMe: boolean
  /** You added it, and someone disputed it: yours to correct. */
  mineToFix: boolean
}

const reviewItemSchema = z.object({
  expense_id: z.string(),
  group_id: z.string(),
  group_name: z.string(),
  group_emoji: z.string().nullable(),
  title: z.string(),
  category: z.string(),
  total_amount_paise: int,
  version: int,
  status: z.enum(['pending', 'disputed']),
  correction: z.boolean(),
  my_share_paise: int.nullable(),
  paid_by_name: z.string().nullable(),
  proposed_by_name: z.string().nullable(),
  proposed_at: z.string(),
  waiting_for_me: z.boolean(),
  mine_to_fix: z.boolean(),
})

export async function fetchMyReviews(client: PockyClient, signal?: AbortSignal): Promise<ReviewItem[]> {
  let query = client.rpc('list_my_expense_reviews')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeApprovalError(error)
  return z
    .array(reviewItemSchema)
    .parse(data ?? [])
    .map((r) => ({
      expenseId: r.expense_id,
      groupId: r.group_id,
      groupName: r.group_name,
      groupEmoji: r.group_emoji,
      title: r.title,
      category: r.category,
      totalPaise: r.total_amount_paise,
      version: r.version,
      status: r.status,
      correction: r.correction,
      mySharePaise: r.my_share_paise,
      paidByName: r.paid_by_name,
      proposedByName: r.proposed_by_name,
      proposedAt: r.proposed_at,
      waitingForMe: r.waiting_for_me,
      mineToFix: r.mine_to_fix,
    }))
}

/* ---------- A share link, signed out (get_shared_expense) ---------- */

export type SharedExpense =
  | { state: 'invalid' }
  | { state: 'replaced' | 'expired' | 'joined'; sharedBy: string | null }
  | {
      state: 'ok'
      sharedBy: string | null
      expiresAt: string
      group: { name: string; emoji: string | null; archived: boolean }
      you: { memberId: string; name: string }
      approvedVersion: number | null
      createdByName: string | null
      version: {
        number: number
        status: VersionStatus
        changeNote: string | null
        proposedAt: string
        proposedByName: string | null
        expense: LedgerExpense
        approvers: string[]
      }
      /** Names of everyone in it, by member. */
      people: Map<string, string>
      response: { decision: ReviewDecision; note: string | null; suggestedSharePaise: number | null; at: string } | null
    }

const sharedSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('invalid') }),
  z.object({ state: z.enum(['replaced', 'expired', 'joined']), shared_by: z.string().nullable().optional() }),
  z.object({
    state: z.literal('ok'),
    shared_by: z.string().nullable(),
    expires_at: z.string(),
    group: z.object({ name: z.string(), emoji: z.string().nullable(), archived: z.boolean() }),
    you: z.object({ member_id: z.string(), name: z.string() }),
    expense: z.object({ status: z.string(), approved_version: int.nullable(), created_by_name: z.string().nullable() }),
    version: z.object({
      number: int,
      status: versionStatusSchema,
      change_note: z.string().nullable(),
      proposed_at: z.string(),
      proposed_by_name: z.string().nullable(),
      snapshot: snapshotSchema,
      approvers: z.array(z.string()),
    }),
    people: z.array(z.object({ member_id: z.string(), name: z.string().nullable() })),
    response: z
      .object({
        decision: z.enum(['accepted', 'disputed', 'correction_requested']),
        note: z.string().nullable(),
        suggested_share_paise: int.nullable(),
        at: z.string(),
      })
      .nullable(),
  }),
])

export function parseSharedExpense(json: unknown): SharedExpense {
  const raw = sharedSchema.parse(json)
  if (raw.state === 'invalid') return { state: 'invalid' }
  if (raw.state !== 'ok') return { state: raw.state, sharedBy: raw.shared_by ?? null }
  return {
    state: 'ok',
    sharedBy: raw.shared_by,
    expiresAt: raw.expires_at,
    group: raw.group,
    you: { memberId: raw.you.member_id, name: raw.you.name },
    approvedVersion: raw.expense.approved_version,
    createdByName: raw.expense.created_by_name,
    version: {
      number: raw.version.number,
      status: raw.version.status,
      changeNote: raw.version.change_note,
      proposedAt: raw.version.proposed_at,
      proposedByName: raw.version.proposed_by_name,
      expense: snapshotExpense(raw.version.snapshot, {
        id: 'shared',
        status: versionExpenseStatus(raw.version.status),
        createdBy: null,
        createdByName: raw.version.proposed_by_name,
        createdAt: raw.version.proposed_at,
      }),
      approvers: raw.version.approvers,
    },
    people: new Map(raw.people.map((p) => [p.member_id, p.name ?? 'Someone'])),
    response: raw.response
      ? { decision: raw.response.decision, note: raw.response.note, suggestedSharePaise: raw.response.suggested_share_paise, at: raw.response.at }
      : null,
  }
}

export async function fetchSharedExpense(client: PockyClient, token: string): Promise<SharedExpense> {
  const { data, error } = await client.rpc('get_shared_expense', { p_token: token })
  if (error) throw describeApprovalError(error)
  return parseSharedExpense(data)
}

export async function respondToSharedExpense(client: PockyClient, token: string, version: number, answer: ReviewAnswer): Promise<VersionStatus> {
  const { data, error } = await client.rpc('respond_to_shared_expense', {
    p_token: token,
    p_version: version,
    p_decision: answer.decision,
    p_note: answer.note ?? undefined,
    p_suggested_share_paise: answer.suggestedSharePaise ?? undefined,
  })
  if (error) throw describeApprovalError(error)
  return data as VersionStatus
}

/* ---------- Correcting: the expense back in the form it was entered with ---------- */

/** Paise as typed in a money field: 3334 → "33.34", 10000 → "100". */
export function rupeesText(paise: number): string {
  const whole = Math.trunc(paise / 100)
  const part = Math.abs(paise % 100)
  return `${whole}${part ? `.${String(part).padStart(2, '0')}` : ''}`
}

/** The form for correcting an expense entered in the app (not from a receipt), filled with the version given. */
export function draftFromExpense(expense: LedgerExpense): ExpenseDraft {
  if (expense.splitType === 'RECEIPT') throw new Error('An expense split from a receipt is corrected from its bill.')
  const base = newExpenseDraft()
  const by = <T,>(f: (p: LedgerExpense['participants'][number]) => T | null) =>
    Object.fromEntries(expense.participants.flatMap((p) => {
      const v = f(p)
      return v === null ? [] : [[p.memberId, String(v)]]
    })) as Record<string, string>
  return {
    ...base,
    title: expense.title,
    amount: rupeesText(expense.totalPaise),
    date: expense.expenseDate,
    category: expense.category,
    paidBy: expense.paidBy,
    note: expense.description ?? '',
    splitType: expense.splitType,
    participants: expense.participants.map((p) => p.memberId),
    amounts: expense.splitType === 'UNEQUAL' ? by((p) => rupeesText(p.sharePaise)) : {},
    percentages: by((p) => (p.percentageBasisPoints === null ? null : formatBasisPoints(p.percentageBasisPoints).replace('%', ''))),
    shares: by((p) => p.shareCount),
    items: expense.items.map((item, i) => ({
      key: `item-${i + 1}`,
      name: item.name,
      price: rupeesText(item.unitPricePaise),
      quantity: String(item.quantity),
      split: item.split,
      consumers: item.consumers.map((c) => c.memberId),
      units: Object.fromEntries(item.consumers.filter((c) => c.units !== null).map((c) => [c.memberId, c.units!])),
    })),
  }
}

const itemIdOf = (position: number) => `item-${position}`
const chargeIdOf = (position: number) => `charge-${position}`

/**
 * An expense split from a receipt, as a receipt to split again: the same bill (its lines never
 * change), with its lines named by their positions, as the split-receipt function names them.
 */
export function receiptFromExpense(expense: LedgerExpense): Receipt {
  const bill = expense.bill
  if (!bill) throw new Error('Only an expense split from a receipt has a bill.')
  const charges = bill.charges.map((c, i) => ({ ...c, position: c.position ?? i + 1 }))
  const printed = charges.filter((c) => c.kind !== 'round_off' && c.kind !== 'difference')
  const roundOff = charges.filter((c) => c.kind === 'round_off')
  return {
    id: `expense:${expense.id}`,
    status: 'confirmed',
    photo: null,
    extraction: null,
    personalExpenseId: null,
    confirmedAt: expense.createdAt,
    createdAt: expense.createdAt,
    bill: {
      merchant: expense.title,
      date: expense.expenseDate,
      receipt_number: null,
      payment_method: null,
      currency: 'INR',
      items: bill.items.map((i) => ({ name: i.name, quantity: i.quantity, unit_price_minor: null, line_total_minor: i.amountPaise, uncertain: false })),
      // As printed: a discount is the amount it takes off.
      charges: printed.map((c) => ({
        kind: c.kind as ChargeKind,
        label: c.label,
        amount_minor: c.kind === 'discount' ? -c.amountPaise : c.amountPaise,
        included: false,
        uncertain: false,
      })),
      subtotal_minor: null,
      round_off_minor: roundOff.length ? roundOff.reduce((t, c) => t + c.amountPaise, 0) : null,
      total_minor: expense.totalPaise,
      uncertain_fields: [],
    },
    itemIds: bill.items.map((i, n) => itemIdOf(i.position ?? n + 1)),
    chargeIds: printed.map((c) => chargeIdOf(c.position)),
    expense: null,
  }
}

/** The split form filled with how the version given divided its bill. */
export function splitDraftFromExpense(expense: LedgerExpense, receipt: Receipt): SplitDraft {
  const bill = expense.bill
  if (!bill) throw new Error('Only an expense split from a receipt has a bill.')
  const charges = bill.charges.map((c, i) => ({ ...c, position: c.position ?? i + 1 }))
  return {
    title: expense.title,
    note: expense.description ?? '',
    category: expense.category,
    date: expense.expenseDate,
    paidBy: expense.paidBy,
    participants: expense.participants.map((p) => p.memberId),
    items: Object.fromEntries(
      bill.items.flatMap((item, n) =>
        item.shares.length === 0
          ? []
          : [
              [
                receipt.itemIds[n]!,
                {
                  sharing: item.split ?? 'equal',
                  people: item.shares.map((x) => x.memberId),
                  weights: item.split === 'units' || item.split === 'weights' ? Object.fromEntries(item.shares.map((x) => [x.memberId, String(x.weight ?? '')])) : {},
                },
              ],
            ],
      ),
    ),
    equalFees: charges.filter((c) => c.distribution === 'equal').map((c) => chargeIdOf(c.position)),
  }
}

/** A split of the bill, as a correction for the split-receipt function: lines by position. */
export function toReviseSplitRequest(request: SplitReceiptRequest, correction: Correction): ReviseReceiptSplitRequest {
  const position = (id: string, prefix: string) => Number(id.slice(prefix.length))
  return {
    ...correction,
    requestId: request.requestId,
    title: request.title,
    note: request.note,
    category: request.category,
    date: request.date,
    paidBy: request.paidBy,
    participants: request.participants,
    items: request.items.map((i) => ({ position: position(i.itemId, 'item-'), sharing: i.sharing, people: i.people })),
    fees: request.fees.map((f) => ({ position: position(f.chargeId, 'charge-'), distribution: f.distribution })),
  }
}

/** A new version of an expense split from a receipt, through the split-receipt function. */
export async function correctReceiptSplit(client: PockyClient, request: ReviseReceiptSplitRequest): Promise<{ id: string; version: number; status: VersionStatus }> {
  const { data, error } = await client.functions.invoke<{ id?: unknown; version?: unknown; status?: unknown }>('split-receipt', { body: request })
  if (error) {
    const body = await readFunctionError(error)
    if (body?.code === 'PKY31' || body?.code === 'PKY17') throw describeApprovalError({ code: body.code, message: body.message })
    if (body?.code === '22023' && body.message) throw new GroupActionError(body.message, body.code)
    throw describeSplitError(body)
  }
  if (!data || typeof data.id !== 'string' || typeof data.version !== 'number') throw describeSplitError(null)
  return { id: data.id, version: data.version, status: data.status as VersionStatus }
}
