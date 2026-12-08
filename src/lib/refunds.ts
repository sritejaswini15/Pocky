import { planRefund, type RecordRefundRequest, type RefundApiError, type RefundPlan } from '../../supabase/functions/_shared/record-refund.ts'
import { EXPENSE_NOTE_MAX, localDateInput, readFunctionError } from './expenses'
import { describeGroupError, GroupActionError, normalizeMessage } from './groups'
import { refundable, type GroupLedger, type LedgerExpense } from './ledger'
import { dateProblem, readAmount } from './personalExpenses'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Refunds of group expenses in the app: the form (what's typed → planRefund, the same calculation
 * the server runs, for the live preview) and saving through the record-expense-refund Edge Function,
 * which works the parts out again before saving. The request never carries the parts.
 * ---------------------------------------------------------------------------------------------- */

export type { RecordRefundRequest, RefundPlan }

export type RefundDraft = {
  amount: string
  /** The membership that got the money back. */
  receivedBy: string | null
  /** Everyone in the expense, or the people chosen. */
  forEveryone: boolean
  forMembers: string[]
  date: string
  note: string
}

export type RefundErrors = Partial<Record<'amount' | 'receivedBy' | 'forMembers' | 'date' | 'note', string>>

export type RefundEvaluation = {
  ok: boolean
  errors: RefundErrors
  /** The parts as they will be saved, once the amount and people are right. */
  plan: RefundPlan | null
  amountPaise: number | null
}

export function newRefundDraft(expense: LedgerExpense, today = localDateInput()): RefundDraft {
  return { amount: '', receivedBy: expense.paidBy, forEveryone: true, forMembers: [], date: today < expense.expenseDate ? expense.expenseDate : today, note: '' }
}

export function evaluateRefund(draft: RefundDraft, ledger: Pick<GroupLedger, 'refunds'>, expense: LedgerExpense, today = localDateInput()): RefundEvaluation {
  const errors: RefundErrors = {}
  const amount = readAmount(draft.amount, 'how much came back')
  if (!amount.ok) errors.amount = amount.message
  if (!draft.receivedBy) errors.receivedBy = 'Choose who got the money back.'
  if (!draft.forEveryone && draft.forMembers.length === 0) errors.forMembers = 'Pick who the refund is for.'
  const date = dateProblem(draft.date, today, expense.expenseDate)
  if (date) errors.date = date
  if ([...normalizeMessage(draft.note)].length > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`

  let plan: RefundPlan | null = null
  if (amount.ok && !errors.forMembers) {
    plan = planRefund({
      amountPaise: amount.paise,
      participants: expense.participants.map((p) => ({ memberId: p.memberId, sharePaise: p.sharePaise })),
      refunded: refundable(ledger, expense).map((r) => ({ memberId: r.memberId, amountPaise: r.refundedPaise })),
      forMembers: draft.forEveryone ? null : draft.forMembers,
    })
    if (!plan.ok) errors[plan.code === 'people' ? 'forMembers' : 'amount'] = plan.message
  }
  return { ok: Object.keys(errors).length === 0, errors, plan, amountPaise: amount.ok ? amount.paise : null }
}

export function toRecordRefundRequest(groupId: string, expense: LedgerExpense, requestId: string, draft: RefundDraft, evaluation: RefundEvaluation): RecordRefundRequest {
  if (!evaluation.ok || evaluation.amountPaise === null || !draft.receivedBy) throw new Error('The refund is not ready to save.')
  const note = normalizeMessage(draft.note)
  return {
    groupId,
    expenseId: expense.id,
    requestId,
    amountPaise: evaluation.amountPaise,
    receivedBy: draft.receivedBy,
    forMembers: draft.forEveryone ? null : expense.participants.map((p) => p.memberId).filter((id) => draft.forMembers.includes(id)),
    date: draft.date,
    note: note || null,
  }
}

const ERRORS: Record<string, string> = {
  '42501': "You can't record refunds in this group. You may no longer be a member.",
  PKY03: 'This group is archived. Restore it before recording refunds.',
  PKY14: "Whoever got the refund isn't in the group any more.",
  PKY15: "The refund's parts don't add up. Please try again.",
  PKY17: "That's more than is left to refund on this expense.",
  PKY18: 'Only approved expenses can be refunded.',
  '22023': "Some details of this refund weren't accepted. Check them and try again.",
  network: "We couldn't reach Pocky. Check your connection and try again.",
}

export function describeRefundError(error: Partial<RefundApiError> | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'unauthenticated' || code === 'PGRST301' || code === 'PGRST303') return describeGroupError({ code: 'PGRST301', message: 'JWT expired' }, 'load')
  return new GroupActionError((code && ERRORS[code]) ?? "We couldn't record the refund. Please try again.", code)
}

/** Records a refund through the record-expense-refund Edge Function; returns its id. Safe to retry. */
export async function recordRefund(client: PockyClient, request: RecordRefundRequest): Promise<string> {
  const { data, error } = await client.functions.invoke<{ id?: unknown }>('record-expense-refund', { body: request })
  if (error) throw describeRefundError(await readFunctionError(error))
  if (!data || typeof data.id !== 'string') throw describeRefundError(null)
  return data.id
}
