import { EARLIEST_EXPENSE_DATE, EXPENSE_MAX_PAISE, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, localDateInput, normalizeLine, type ExpenseCategory } from './expenses'
import { describeGroupError, GroupActionError, normalizeMessage } from './groups'
import { formatPaise, parseRupees } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Personal expenses: something you paid for yourself. Saved with save_personal_expense, which posts
 * it to your own books (spending debited, the money you paid with credited); editing reverses that
 * entry and posts it again, and deleting reverses it. Nobody else can see them.
 * ---------------------------------------------------------------------------------------------- */

export type PersonalExpenseDraft = {
  title: string
  /** As typed, in rupees. */
  amount: string
  /** YYYY-MM-DD */
  date: string
  category: ExpenseCategory
  note: string
}

export type PersonalExpenseValues = { title: string; amountPaise: number; date: string; category: ExpenseCategory; note: string | null }

export type PersonalExpenseErrors = Partial<Record<'title' | 'amount' | 'date' | 'note', string>>

export function newPersonalExpenseDraft(today = localDateInput()): PersonalExpenseDraft {
  return { title: '', amount: '', date: today, category: 'food', note: '' }
}

/** Reads an amount typed in rupees, for a form: paise, or what's wrong with it. */
export function readAmount(text: string, what = 'the amount'): { ok: true; paise: number } | { ok: false; message: string } {
  const parsed = parseRupees(text)
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.reason === 'empty' ? `Enter ${what}.` : parsed.reason === 'precision' ? 'Use at most two decimal places (paise).' : `Enter ${what} in rupees, like 250 or 99.50.`,
    }
  }
  if (parsed.paise < 1) return { ok: false, message: `Enter ${what}: more than ₹0.` }
  if (parsed.paise > EXPENSE_MAX_PAISE) return { ok: false, message: `That's more than ${formatPaise(EXPENSE_MAX_PAISE)}.` }
  return { ok: true, paise: parsed.paise }
}

/** Checks a date for a form: a real date, not before 2000 and not in the future. */
export function dateProblem(date: string, today = localDateInput(), earliest = EARLIEST_EXPENSE_DATE): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Pick a date.'
  if (date < earliest) return earliest === EARLIEST_EXPENSE_DATE ? 'Pick a date from 2000 onwards.' : 'Pick a date on or after the expense.'
  if (date > today) return "Pick a date that isn't in the future."
  return null
}

export function validatePersonalExpense(
  draft: PersonalExpenseDraft,
  today = localDateInput(),
): { ok: true; values: PersonalExpenseValues } | { ok: false; errors: PersonalExpenseErrors } {
  const errors: PersonalExpenseErrors = {}
  const title = normalizeLine(draft.title)
  if (!title) errors.title = 'Say what it was for.'
  else if ([...title].length > EXPENSE_TITLE_MAX) errors.title = `Keep it to ${EXPENSE_TITLE_MAX} characters.`
  const amount = readAmount(draft.amount)
  if (!amount.ok) errors.amount = amount.message
  const date = dateProblem(draft.date, today)
  if (date) errors.date = date
  const note = normalizeMessage(draft.note)
  if ([...note].length > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return { ok: true, values: { title, amountPaise: amount.paise, date: draft.date, category: draft.category, note: note || null } }
}

const ERRORS: Record<string, string> = {
  '42501': 'You can only change your own expenses.',
  PKY18: 'This expense was deleted, so it can’t be changed.',
  '22023': "Some details of this expense weren't accepted. Check them and try again.",
  '23514': "Some details of this expense weren't accepted. Check them and try again.",
}

function describe(error: { code?: string; message?: string }, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) return describeGroupError(error, 'load')
  return new GroupActionError((code && ERRORS[code]) ?? fallback, code)
}

/**
 * Adds (id null) or changes one of your personal expenses; returns its id. Adding is safe to retry
 * with the same request id.
 */
export async function savePersonalExpense(client: PockyClient, id: string | null, requestId: string | null, values: PersonalExpenseValues): Promise<string> {
  const { data, error } = await client.rpc('save_personal_expense', {
    p_expense_id: id as string,
    p_request_id: requestId as string,
    p_title: values.title,
    p_description: values.note as string,
    p_category: values.category,
    p_amount_paise: values.amountPaise,
    p_expense_date: values.date,
  })
  if (error) throw describe(error, "We couldn't save the expense. Please try again.")
  if (typeof data !== 'string') throw new GroupActionError("We couldn't save the expense. Please try again.")
  return data
}

/** Deletes one of your personal expenses (its entry is reversed; it stays in your history). */
export async function deletePersonalExpense(client: PockyClient, id: string): Promise<void> {
  const { error } = await client.rpc('delete_personal_expense', { p_expense_id: id })
  if (error) throw describe(error, "We couldn't delete the expense. Please try again.")
}
