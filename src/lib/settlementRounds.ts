import { z } from 'zod'
import { planRound, type FinalizeRoundRequest, type RoundApiError } from '../../supabase/functions/_shared/finalize-round.ts'
import type { Transfer } from './debtSimplification'
import { EXPENSE_NOTE_MAX, localDateInput, readFunctionError } from './expenses'
import { describeGroupError, GroupActionError, normalizeMessage, type MemberStatus } from './groups'
import { positions, type GroupLedger, type LedgerSettlement, type PaymentMethod } from './ledger'
import { formatPaise } from './money'
import { dateProblem, readAmount } from './personalExpenses'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Settlement rounds in the app. Finalizing a group's expenses saves a round: a snapshot of every
 * member's balance (as of the group's latest journal entry) and the simplified plan to settle them,
 * worked out on the server (finalize-settlement-round) by the same debt simplification the app uses
 * for the preview. People then pay by the plan, all at once or in parts; each part is a payment of
 * its own, which counts once whoever was paid confirms it. A round is settled when every payment in
 * it is confirmed, or carried forward when the group keeps what is left for later.
 *
 * Balances are never stored: they stay the sum of the postings. A round is a decision about them
 * at a point in time, kept as history.
 * ---------------------------------------------------------------------------------------------- */

export type { FinalizeRoundRequest, Transfer }
export type RoundStatus = 'open' | 'settled' | 'carried_forward'

/** One payment of a round's plan. */
export type RoundTransfer = {
  id: string
  fromId: string
  toId: string
  amountPaise: number
  /** A carried-forward round: what was still due on it then. */
  carriedForwardPaise: number | null
  /** The receiver's UPI ID: only for whoever pays it, while the round is open, if they added one. */
  toUpiId: string | null
}

export type SettlementRound = {
  id: string
  number: number
  status: RoundStatus
  /** The snapshot: the group's books as of this journal entry. */
  asOfEntryId: number
  finalizedBy: string | null
  finalizedByName: string | null
  finalizedAt: string
  closedAt: string | null
  closedBy: string | null
  closedByName: string | null
  /** Each member's balance in the snapshot (never zero), the most owed first. */
  balances: { memberId: string; balancePaise: number }[]
  /** The plan, largest first. */
  transfers: RoundTransfer[]
}

const int = z.number().int()

const roundSchema = z.object({
  id: z.string(),
  number: int,
  status: z.enum(['open', 'settled', 'carried_forward']),
  as_of_entry_id: int,
  finalized_by: z.string().nullable(),
  finalized_by_name: z.string().nullable(),
  finalized_at: z.string(),
  closed_at: z.string().nullable(),
  closed_by: z.string().nullable(),
  closed_by_name: z.string().nullable(),
  balances: z.array(z.object({ member_id: z.string(), balance_paise: int })),
  transfers: z.array(
    z.object({
      id: z.string(),
      from_member_id: z.string(),
      to_member_id: z.string(),
      amount_paise: int,
      carried_forward_paise: int.nullable(),
      to_upi_id: z.string().nullable(),
    }),
  ),
})

export function parseRounds(json: unknown): SettlementRound[] {
  return z
    .array(roundSchema)
    .parse(json ?? [])
    .map((r) => ({
      id: r.id,
      number: r.number,
      status: r.status,
      asOfEntryId: r.as_of_entry_id,
      finalizedBy: r.finalized_by,
      finalizedByName: r.finalized_by_name,
      finalizedAt: r.finalized_at,
      closedAt: r.closed_at,
      closedBy: r.closed_by,
      closedByName: r.closed_by_name,
      balances: r.balances.map((b) => ({ memberId: b.member_id, balancePaise: b.balance_paise })),
      transfers: r.transfers.map((t) => ({
        id: t.id,
        fromId: t.from_member_id,
        toId: t.to_member_id,
        amountPaise: t.amount_paise,
        carriedForwardPaise: t.carried_forward_paise,
        toUpiId: t.to_upi_id,
      })),
    }))
}

/** A group's rounds, the latest first. */
export async function fetchSettlementRounds(client: PockyClient, groupId: string, signal?: AbortSignal): Promise<SettlementRound[]> {
  let query = client.rpc('get_settlement_rounds', { p_group_id: groupId })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return parseRounds(data)
}

export const openRound = (rounds: readonly SettlementRound[]): SettlementRound | null => rounds.find((r) => r.status === 'open') ?? null

/* ---------- Payments by the plan ---------- */

export type TransferStatus = 'unpaid' | 'partly_paid' | 'awaiting_confirmation' | 'paid' | 'carried_forward'

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  unpaid: 'Not paid',
  partly_paid: 'Partly paid',
  awaiting_confirmation: 'Waiting for confirmation',
  paid: 'Paid',
  carried_forward: 'Carried forward',
}

export type TransferProgress = {
  /** Confirmed: in the books. */
  paidPaise: number
  /** Marked paid, waiting for whoever is paid to confirm it. */
  pendingPaise: number
  /** Still to be paid: neither confirmed nor waiting. */
  leftPaise: number
  /** Every payment towards it, whatever its status, the newest first. Each part is its own payment. */
  payments: LedgerSettlement[]
  status: TransferStatus
}

/** How far one payment of a round's plan has got, from the payments towards it. */
export function transferProgress(transfer: Pick<RoundTransfer, 'id' | 'amountPaise'>, round: Pick<SettlementRound, 'status'>, settlements: readonly LedgerSettlement[]): TransferProgress {
  const payments = settlements.filter((s) => s.roundTransferId === transfer.id)
  const total = (status: LedgerSettlement['status']) => payments.filter((s) => s.status === status).reduce((sum, s) => sum + s.amountPaise, 0)
  const paidPaise = total('confirmed')
  const pendingPaise = total('pending')
  const status: TransferStatus =
    paidPaise >= transfer.amountPaise
      ? 'paid'
      : pendingPaise > 0
        ? 'awaiting_confirmation'
        : round.status === 'carried_forward'
          ? 'carried_forward'
          : paidPaise > 0
            ? 'partly_paid'
            : 'unpaid'
  return { paidPaise, pendingPaise, leftPaise: Math.max(0, transfer.amountPaise - paidPaise - pendingPaise), payments, status }
}

export type RoundProgress = { totalPaise: number; paidPaise: number; pendingPaise: number; leftPaise: number; paidCount: number; count: number }

export function roundProgress(round: SettlementRound, settlements: readonly LedgerSettlement[]): RoundProgress {
  const each = round.transfers.map((t) => ({ t, p: transferProgress(t, round, settlements) }))
  return {
    totalPaise: each.reduce((s, x) => s + x.t.amountPaise, 0),
    paidPaise: each.reduce((s, x) => s + Math.min(x.p.paidPaise, x.t.amountPaise), 0),
    pendingPaise: each.reduce((s, x) => s + x.p.pendingPaise, 0),
    leftPaise: each.reduce((s, x) => s + x.p.leftPaise, 0),
    paidCount: each.filter((x) => x.p.status === 'paid').length,
    count: each.length,
  }
}

/**
 * Whether the books have moved on since an open round was finalized in ways its plan doesn't cover:
 * new expenses, refunds or payments outside it. Each member's balance should be their balance in
 * the snapshot plus what they've paid by the plan (confirmed), less what they've been paid.
 */
export function roundOutOfDate(round: SettlementRound, ledger: Pick<GroupLedger, 'members' | 'entries' | 'settlements'>): boolean {
  if (round.status !== 'open') return false
  const expected = new Map(round.balances.map((b) => [b.memberId, b.balancePaise]))
  const ids = new Set(round.transfers.map((t) => t.id))
  for (const s of ledger.settlements) {
    if (s.status !== 'confirmed' || !s.roundTransferId || !ids.has(s.roundTransferId)) continue
    expected.set(s.fromId, (expected.get(s.fromId) ?? 0) + s.amountPaise)
    expected.set(s.toId, (expected.get(s.toId) ?? 0) - s.amountPaise)
  }
  const now = positions(ledger)
  const everyone = new Set([...expected.keys(), ...now.keys()])
  return [...everyone].some((id) => (expected.get(id) ?? 0) !== (now.get(id)?.balancePaise ?? 0))
}

/* ---------- Finalizing ---------- */

/** Why the group's expenses can't be finalized right now. */
export type FinalizeBlocker = 'nothing' | 'open_round' | 'pending_payments' | 'finalized'

export type FinalizePreview = {
  /** The group's latest journal entry: what the snapshot would be "as of". */
  asOfEntryId: number | null
  /** Every non-zero balance, by member id. */
  balances: { memberId: string; balancePaise: number }[]
  /** The proposed settlements, as the server will work them out. */
  plan: Transfer[]
  totalPaise: number
  /** Payments waiting to be confirmed: they would change the balances under the plan. */
  waiting: LedgerSettlement[]
  blocker: FinalizeBlocker | null
  /** Whether "carry forward instead" is offered: not when these balances were carried forward already. */
  canCarryForward: boolean
  /** The latest round, when it was carried forward: what this one picks up. */
  carriedFrom: SettlementRound | null
}

/**
 * What finalizing would save now: the snapshot and the proposed settlements, worked out by the same
 * simplification the server runs (so the plan people confirm is the plan that is saved), and
 * whatever stands in the way.
 */
export function finalizePreview(ledger: Pick<GroupLedger, 'members' | 'entries' | 'settlements'>, rounds: readonly SettlementRound[]): FinalizePreview {
  const asOfEntryId = ledger.entries.reduce<number | null>((max, e) => (max === null || e.id > max ? e.id : max), null)
  const balances = [...positions(ledger).values()]
    .filter((p) => p.balancePaise !== 0)
    .map((p) => ({ memberId: p.memberId, balancePaise: p.balancePaise }))
    .sort((a, b) => (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0))
  const plan = balances.length ? planRound(balances) : []
  const waiting = ledger.settlements.filter((s) => s.status === 'pending')
  const latest = rounds.reduce<SettlementRound | null>((top, r) => (top === null || r.number > top.number ? r : top), null)
  const same = latest !== null && latest.asOfEntryId === asOfEntryId
  const blocker: FinalizeBlocker | null = openRound(rounds)
    ? 'open_round'
    : asOfEntryId === null || balances.length === 0
      ? 'nothing'
      : waiting.length > 0
        ? 'pending_payments'
        : same && latest.status !== 'carried_forward'
          ? 'finalized'
          : null
  return {
    asOfEntryId,
    balances,
    plan,
    totalPaise: plan.reduce((s, t) => s + t.amountPaise, 0),
    waiting,
    blocker,
    canCarryForward: !(same && latest.status === 'carried_forward'),
    carriedFrom: latest?.status === 'carried_forward' ? latest : null,
  }
}

const ROUND_ERRORS: Record<string, string> = {
  '42501': "Only the group's admins can finalize its expenses.",
  PKY03: 'This group is archived. Restore it before finalizing.',
  PKY19: "These balances have already been finalized, or a round is still open. Refresh to see it.",
  PKY20: 'The balances changed while you were looking at them. Check the new plan and try again.',
  PKY21: 'Everyone is settled up: there is nothing to finalize.',
  PKY22: 'Some payments are waiting to be confirmed. Confirm, decline or cancel them first.',
  PKY25: "The plan didn't add up. Please try again.",
  '22023': "Some details weren't accepted. Please try again.",
  network: "We couldn't reach Pocky. Check your connection and try again.",
}

export function describeRoundError(error: Partial<RoundApiError> | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'unauthenticated' || code === 'PGRST301' || code === 'PGRST303') return describeGroupError({ code: 'PGRST301', message: 'JWT expired' }, 'load')
  // The server's own message names the round that is open, or already has these balances.
  if (code === 'PKY19' && error?.message) return new GroupActionError(error.message, code)
  return new GroupActionError((code && ROUND_ERRORS[code]) ?? "We couldn't finalize the group's expenses. Please try again.", code)
}

/** Finalizes a group's expenses through the finalize-settlement-round Edge Function; returns the round's id. Safe to retry. */
export async function finalizeRound(client: PockyClient, request: FinalizeRoundRequest): Promise<string> {
  const { data, error } = await client.functions.invoke<{ id?: unknown }>('finalize-settlement-round', { body: request })
  if (error) throw describeRoundError(await readFunctionError(error))
  if (!data || typeof data.id !== 'string') throw describeRoundError(null)
  return data.id
}

/** An admin keeps what is left of an open round outstanding instead of settling it now. */
export async function carryForwardRound(client: PockyClient, roundId: string): Promise<void> {
  const { error } = await client.rpc('carry_forward_settlement_round', { p_round_id: roundId })
  if (!error) return
  if (error.code === 'PGRST301' || error.code === 'PGRST303' || /jwt/i.test(error.message ?? '')) throw describeGroupError(error, 'load')
  const message =
    error.code === '42501'
      ? "Only the group's admins can carry a round forward."
      : error.code === 'PKY03'
        ? 'This group is archived. Restore it first.'
        : error.code === 'PKY24'
          ? 'This round has already been settled or carried forward.'
          : "We couldn't carry the round forward. Please try again."
  throw new GroupActionError(message, error.code ?? null)
}

/* ---------- Paying by the plan ---------- */

export const METHOD_LABELS: Record<PaymentMethod, string> = {
  upi: 'UPI',
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  manual: 'Other',
}

/** "by UPI", "in cash", "by bank transfer", "" (recorded manually: how isn't said). */
export function methodPhrase(method: PaymentMethod): string {
  return method === 'upi' ? 'by UPI' : method === 'cash' ? 'in cash' : method === 'bank_transfer' ? 'by bank transfer' : ''
}

export type RoundPaymentDraft = { amount: string; method: PaymentMethod; date: string; note: string }
export type RoundPaymentValues = { amountPaise: number; method: PaymentMethod; date: string; note: string | null }
export type RoundPaymentErrors = Partial<Record<'amount' | 'date' | 'note', string>>

/** A payment towards one payment of the plan: all of what is left, or a part of it. */
export function validateRoundPayment(
  draft: RoundPaymentDraft,
  leftPaise: number,
  today = localDateInput(),
): { ok: true; values: RoundPaymentValues } | { ok: false; errors: RoundPaymentErrors } {
  const errors: RoundPaymentErrors = {}
  const amount = readAmount(draft.amount)
  if (!amount.ok) errors.amount = amount.message
  else if (amount.paise > leftPaise) errors.amount = leftPaise > 0 ? `That's more than is left to pay: at most ${formatPaise(leftPaise)}.` : 'Nothing is left to pay.'
  const date = dateProblem(draft.date, today)
  if (date) errors.date = date
  const note = normalizeMessage(draft.note)
  if ([...note].length > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return { ok: true, values: { amountPaise: amount.paise, method: draft.method, date: draft.date, note: note || null } }
}

const PAY_ERRORS: Record<string, string> = {
  '42501': 'Only whoever pays or is paid can record this payment.',
  PKY03: 'This group is archived. Restore it to record payments.',
  PKY14: "Someone in this payment isn't in the group any more.",
  PKY23: "That's more than is left to pay. Someone may have just recorded a payment: check and try again.",
  PKY24: 'This round has been settled or carried forward. Pay by the open round instead.',
  '22023': "Some details of this payment weren't accepted. Check them and try again.",
}

/** Records a payment towards one payment of an open round's plan; returns its id. Safe to retry with the same request id. */
export async function recordRoundPayment(client: PockyClient, transferId: string, requestId: string, values: RoundPaymentValues): Promise<string> {
  const { data, error } = await client.rpc('record_round_payment', {
    p_transfer_id: transferId,
    p_request_id: requestId,
    p_amount_paise: values.amountPaise,
    p_method: values.method,
    p_paid_on: values.date,
    ...(values.note ? { p_note: values.note } : {}),
  })
  if (error) {
    if (error.code === 'PGRST301' || error.code === 'PGRST303' || /jwt/i.test(error.message ?? '')) throw describeGroupError(error, 'load')
    throw new GroupActionError((error.code && PAY_ERRORS[error.code]) ?? "We couldn't record the payment. Please try again.", error.code ?? null)
  }
  if (typeof data !== 'string') throw new GroupActionError("We couldn't record the payment. Please try again.")
  return data
}

/* ---------- Your payments in open rounds, across groups (list_my_round_transfers) ---------- */

export type MyRoundTransfer = {
  groupId: string
  roundId: string
  roundNumber: number
  transferId: string
  fromId: string
  toId: string
  amountPaise: number
  paidPaise: number
  pendingPaise: number
  /** When you pay: the receiver's UPI ID, if they added one. */
  toUpiId: string | null
  other: { memberId: string; userId: string | null; name: string | null; avatarEmoji: string | null; avatarUrl: string | null; status: MemberStatus }
}

const myTransferSchema = z.object({
  group_id: z.string(),
  round_id: z.string(),
  round_number: int,
  transfer_id: z.string(),
  from_member_id: z.string(),
  to_member_id: z.string(),
  amount_paise: int,
  paid_paise: int,
  pending_paise: int,
  to_upi_id: z.string().nullable(),
  other_member_id: z.string(),
  other_user_id: z.string().nullable(),
  other_name: z.string().nullable(),
  other_avatar_emoji: z.string().nullable(),
  other_avatar_url: z.string().nullable(),
  other_status: z.enum(['active', 'pending', 'left', 'removed']),
})

export async function fetchMyRoundTransfers(client: PockyClient, signal?: AbortSignal): Promise<MyRoundTransfer[]> {
  let query = client.rpc('list_my_round_transfers')
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z
    .array(myTransferSchema)
    .parse(data ?? [])
    .map((r) => ({
      groupId: r.group_id,
      roundId: r.round_id,
      roundNumber: r.round_number,
      transferId: r.transfer_id,
      fromId: r.from_member_id,
      toId: r.to_member_id,
      amountPaise: r.amount_paise,
      paidPaise: r.paid_paise,
      pendingPaise: r.pending_paise,
      toUpiId: r.to_upi_id,
      other: {
        memberId: r.other_member_id,
        userId: r.other_user_id,
        name: r.other_name,
        avatarEmoji: r.other_avatar_emoji,
        avatarUrl: r.other_avatar_url,
        status: r.other_status,
      },
    }))
}

/* ---------- UPI ---------- */

/** name@handle, lower case, as the database accepts it (profiles_upi_id_valid). */
const UPI_ID = /^[a-z0-9][a-z0-9._-]{0,99}@[a-z][a-z0-9]{1,63}$/

/** A UPI ID as typed, tidied: no spaces, lower case. */
export const normalizeUpiId = (raw: string) => raw.replace(/\s+/g, '').toLowerCase()

/** What's wrong with a UPI ID as typed, or null when it looks right (empty: none). */
export function upiIdProblem(raw: string): string | null {
  const id = normalizeUpiId(raw)
  if (id === '') return null
  if (!id.includes('@')) return 'A UPI ID has an @ in it, like name@okaxis.'
  return UPI_ID.test(id) ? null : "That doesn't look like a UPI ID. It should look like name@okaxis or 9876543210@ybl."
}

/** ₹600.50 as UPI wants an amount: rupees, always two decimals ("600.50"). */
export function upiAmount(paise: number): string {
  return `${Math.trunc(paise / 100)}.${String(paise % 100).padStart(2, '0')}`
}

/**
 * A UPI payment link (upi://pay, the NPCI deep link) that opens the payer's UPI app with the
 * receiver, amount and a note filled in. Opening it proves nothing: the payer marks the payment paid
 * once the money has gone, and the receiver confirms it. The PIN is only ever entered in the UPI app.
 */
export function upiPaymentLink({ upiId, payeeName, amountPaise, note }: { upiId: string; payeeName: string; amountPaise: number; note: string }): string {
  const encode = (v: string) => encodeURIComponent(v)
  const params = [
    `pa=${encode(normalizeUpiId(upiId)).replace(/%40/g, '@')}`,
    `pn=${encode(payeeName.slice(0, 50))}`,
    `am=${upiAmount(amountPaise)}`,
    'cu=INR',
    `tn=${encode([...note].slice(0, 50).join(''))}`,
  ]
  return `upi://pay?${params.join('&')}`
}
