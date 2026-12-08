import { EXPENSE_NOTE_MAX, localDateInput } from './expenses'
import { describeGroupError, GroupActionError, normalizeMessage } from './groups'
import type { PaymentMethod } from './ledger'
import { dateProblem, readAmount } from './personalExpenses'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Payments to settle up. Either person can record one. Recorded by whoever received the money, it
 * counts at once; recorded by whoever paid, it waits for whoever received it to confirm it (or
 * decline it: "it never arrived"). Whoever recorded a pending payment can cancel it. A confirmed
 * payment is posted to the group's books: the payer credited, the receiver debited.
 *
 * Phase 6B: a payment says how it was made (UPI, cash, bank transfer, or "manual": any other way),
 * and one between two people who pay each other by an open settlement round's plan goes towards it.
 * ---------------------------------------------------------------------------------------------- */

export type PaymentDraft = {
  /** Whether you paid them, or they paid you. */
  direction: 'paid' | 'received'
  /** The other person (membership). */
  otherId: string | null
  amount: string
  date: string
  note: string
  /** How it was paid (Phase 6B); "manual" when not said. */
  method?: PaymentMethod
}

export type PaymentValues = { fromId: string; toId: string; amountPaise: number; date: string; note: string | null; method?: PaymentMethod }
export type PaymentErrors = Partial<Record<'otherId' | 'amount' | 'date' | 'note', string>>

export function validatePayment(
  draft: PaymentDraft,
  myMemberId: string,
  today = localDateInput(),
): { ok: true; values: PaymentValues } | { ok: false; errors: PaymentErrors } {
  const errors: PaymentErrors = {}
  if (!draft.otherId || draft.otherId === myMemberId) errors.otherId = draft.direction === 'paid' ? 'Choose who you paid.' : 'Choose who paid you.'
  const amount = readAmount(draft.amount)
  if (!amount.ok) errors.amount = amount.message
  const date = dateProblem(draft.date, today)
  if (date) errors.date = date
  const note = normalizeMessage(draft.note)
  if ([...note].length > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`
  if (Object.keys(errors).length || !amount.ok || !draft.otherId) return { ok: false, errors }
  return {
    ok: true,
    values: {
      fromId: draft.direction === 'paid' ? myMemberId : draft.otherId,
      toId: draft.direction === 'paid' ? draft.otherId : myMemberId,
      amountPaise: amount.paise,
      date: draft.date,
      note: note || null,
      method: draft.method ?? 'manual',
    },
  }
}

export type PaymentAction = 'record' | 'confirm' | 'decline' | 'cancel'

const NOT_ALLOWED: Record<PaymentAction, string> = {
  record: "You can only record a payment you made or received, in a group you're in.",
  confirm: 'Only whoever was paid can confirm this payment.',
  decline: 'Only whoever was paid can decline this payment.',
  cancel: 'Only whoever recorded this payment can cancel it.',
}

const FALLBACK: Record<PaymentAction, string> = {
  record: "We couldn't record the payment. Please try again.",
  confirm: "We couldn't confirm the payment. Please try again.",
  decline: "We couldn't decline the payment. Please try again.",
  cancel: "We couldn't cancel the payment. Please try again.",
}

export function describePaymentError(error: { code?: string; message?: string }, action: PaymentAction): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) return describeGroupError(error, 'load')
  const message = (() => {
    switch (code) {
      case '42501':
        return NOT_ALLOWED[action]
      case 'PKY03':
        return 'This group is archived. Restore it to record or change payments.'
      case 'PKY14':
        return "Someone in this payment isn't in the group any more."
      case 'PKY18':
        return 'This payment has already been confirmed, declined or cancelled.'
      case '22023':
      case '23514':
        return "Some details of this payment weren't accepted. Check them and try again."
      default:
        return FALLBACK[action]
    }
  })()
  return new GroupActionError(message, code)
}

/** Records a payment you made or received; returns its id. Safe to retry with the same request id. */
export async function recordPayment(client: PockyClient, groupId: string, requestId: string, values: PaymentValues): Promise<string> {
  const { data, error } = await client.rpc('record_settlement', {
    p_group_id: groupId,
    p_request_id: requestId,
    p_from_member: values.fromId,
    p_to_member: values.toId,
    p_amount_paise: values.amountPaise,
    p_settled_on: values.date,
    ...(values.note ? { p_note: values.note } : {}),
    p_method: values.method ?? 'manual',
  })
  if (error) throw describePaymentError(error, 'record')
  if (typeof data !== 'string') throw new GroupActionError(FALLBACK.record)
  return data
}

const RPC = { confirm: 'confirm_settlement', decline: 'decline_settlement', cancel: 'cancel_settlement' } as const

/** Confirms, declines or cancels a pending payment. */
export async function resolvePayment(client: PockyClient, action: 'confirm' | 'decline' | 'cancel', settlementId: string): Promise<void> {
  const { error } = await client.rpc(RPC[action], { p_settlement_id: settlementId })
  if (error) throw describePaymentError(error, action)
}
