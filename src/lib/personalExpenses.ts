import { z } from 'zod'
import { EARLIEST_EXPENSE_DATE, EXPENSE_MAX_PAISE, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, localDateInput, normalizeLine } from './expenses'
import { describeGroupError, GroupActionError, normalizeMessage } from './groups'
import { formatPaise, parseRupees } from './money'
import { categoryOf, MERCHANT_MAX, type PersonalCategory } from './personalCategories'
import type { PersonalBooks, PersonalExpense } from './personalLedger'
import type { Receipt } from './receipts'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Personal expenses: something you paid for yourself. Saved with save_personal_expense, which posts
 * it to your own books (spending debited, the money you paid with credited) and nowhere else: no
 * group's books, nobody's balance. Every change is a new version (Phase 9A); an amount or date
 * change also reverses the entry and posts it again, and deleting reverses it. Nobody else can see
 * them.
 * ---------------------------------------------------------------------------------------------- */

export const PAYMENT_METHODS = {
  upi: { label: 'UPI', emoji: '📲' },
  cash: { label: 'Cash', emoji: '💵' },
  debit_card: { label: 'Debit card', emoji: '💳' },
  credit_card: { label: 'Credit card', emoji: '💳' },
  net_banking: { label: 'Net banking', emoji: '🏦' },
  wallet: { label: 'Wallet', emoji: '👛' },
  other: { label: 'Other', emoji: '🪙' },
} as const

export type PaymentMethod = keyof typeof PAYMENT_METHODS
export const PAYMENT_METHOD_KEYS = Object.keys(PAYMENT_METHODS) as PaymentMethod[]

export const isPaymentMethod = (value: unknown): value is PaymentMethod => typeof value === 'string' && Object.hasOwn(PAYMENT_METHODS, value)

/** How it was paid, for a list ("Not recorded" for an expense from before payment methods). */
export const paymentLabel = (method: PaymentMethod | null) => (method ? PAYMENT_METHODS[method].label : 'Not recorded')

/* ---------- The form ---------- */

export type PersonalExpenseDraft = {
  title: string
  /** As typed, in rupees. */
  amount: string
  /** YYYY-MM-DD */
  date: string
  /** A category id; '' until one is picked (or suggested). */
  category: string
  merchant: string
  paymentMethod: PaymentMethod | ''
  note: string
  /** One of your receipts, attached to it. */
  receiptId: string | null
}

export type PersonalExpenseValues = {
  title: string
  amountPaise: number
  date: string
  category: string
  merchant: string | null
  paymentMethod: PaymentMethod
  note: string | null
  receiptId: string | null
}

export type PersonalExpenseErrors = Partial<Record<'title' | 'amount' | 'date' | 'note' | 'merchant' | 'category' | 'paymentMethod', string>>

export function newPersonalExpenseDraft(today = localDateInput(), paymentMethod: PaymentMethod | '' = ''): PersonalExpenseDraft {
  return { title: '', amount: '', date: today, category: '', merchant: '', paymentMethod, note: '', receiptId: null }
}

/** An expense as it stands, in the form. */
export function draftOf(expense: PersonalExpense, receiptId: string | null = expense.receiptId): PersonalExpenseDraft {
  return {
    title: expense.title,
    amount: (expense.amountPaise / 100).toFixed(2).replace(/\.00$/, ''),
    date: expense.date,
    category: expense.category,
    merchant: expense.merchant ?? '',
    paymentMethod: expense.paymentMethod ?? '',
    note: expense.description ?? '',
    receiptId,
  }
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
  const merchant = normalizeLine(draft.merchant)
  if ([...merchant].length > MERCHANT_MAX) errors.merchant = `Keep the merchant's name to ${MERCHANT_MAX} characters.`
  if (!draft.category) errors.category = 'Pick a category.'
  if (!draft.paymentMethod) errors.paymentMethod = 'Pick how you paid.'
  const note = normalizeMessage(draft.note)
  if ([...note].length > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`
  if (Object.keys(errors).length || !amount.ok || !draft.paymentMethod) return { ok: false, errors }
  return {
    ok: true,
    values: {
      title,
      amountPaise: amount.paise,
      date: draft.date,
      category: draft.category,
      merchant: merchant || null,
      paymentMethod: draft.paymentMethod,
      note: note || null,
      receiptId: draft.receiptId,
    },
  }
}

/** The payment method you used last (the newest expense that has one), to start a new one with. */
export function lastPaymentMethod(expenses: readonly PersonalExpense[]): PaymentMethod | '' {
  const latest = [...expenses]
    .filter((e) => e.paymentMethod)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
  return latest?.paymentMethod ?? ''
}

/** The merchants you've written, most used first (for the merchant box's suggestions). */
export function knownMerchants(expenses: readonly PersonalExpense[]): string[] {
  const counts = new Map<string, { name: string; n: number }>()
  for (const e of expenses) {
    if (!e.merchant) continue
    const key = e.merchant.toLowerCase()
    const seen = counts.get(key)
    counts.set(key, { name: seen?.name ?? e.merchant, n: (seen?.n ?? 0) + 1 })
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).map((m) => m.name)
}

/* ---------- From a receipt ---------- */

/**
 * How a receipt says it was paid, when it says so clearly ("UPI", "Cash", "Credit card"). A card
 * network alone ("VISA") doesn't say whether it was a debit or a credit card: null.
 */
export function paymentMethodFromReceipt(text: string | null): PaymentMethod | null {
  if (!text) return null
  const t = text.toLowerCase()
  if (/\bupi\b|g ?pay|google ?pay|phone ?pe|\bbhim\b/.test(t)) return 'upi'
  if (/\bcash\b/.test(t)) return 'cash'
  if (/\bcredit\b/.test(t)) return 'credit_card'
  if (/\bdebit\b/.test(t)) return 'debit_card'
  if (/net ?banking|\bneft\b|\bimps\b|\brtgs\b/.test(t)) return 'net_banking'
  if (/wallet|paytm|amazon ?pay|mobikwik|freecharge/.test(t)) return 'wallet'
  return null
}

/** Whether a receipt can be attached to a personal expense, and if not, why. */
export function cannotAttach(receipt: Pick<Receipt, 'status' | 'expense' | 'personalExpenseId'>, expenseId: string | null = null): string | null {
  if (receipt.expense) return 'This receipt has been split into a group expense, so it can’t be a personal expense too.'
  if (receipt.personalExpenseId && receipt.personalExpenseId !== expenseId) return 'This receipt is already attached to another expense.'
  if (receipt.status !== 'confirmed') return 'Check and confirm the receipt first.'
  return null
}

/**
 * A new expense from a confirmed receipt: its merchant (also the title), date and total (only a
 * bill in rupees: a personal expense is in rupees), and how it was paid when the receipt says so.
 */
export function draftFromReceipt(receipt: Receipt, today = localDateInput(), fallbackMethod: PaymentMethod | '' = ''): PersonalExpenseDraft {
  const bill = receipt.bill
  const date = bill.date && !dateProblem(bill.date, today) ? bill.date : today
  const inRupees = bill.currency === 'INR' || bill.currency === null
  const total = inRupees && bill.total_minor !== null && bill.total_minor > 0 ? (bill.total_minor / 100).toFixed(2).replace(/\.00$/, '') : ''
  const merchant = (bill.merchant ?? '').slice(0, MERCHANT_MAX)
  return {
    ...newPersonalExpenseDraft(today, paymentMethodFromReceipt(bill.payment_method) ?? (bill.payment_method ? '' : fallbackMethod)),
    title: merchant.slice(0, EXPENSE_TITLE_MAX) || 'Receipt',
    merchant,
    amount: total,
    date,
    receiptId: receipt.id,
  }
}

/* ---------- Saving ---------- */

const ERRORS: Record<string, string> = {
  '42501': 'You can only change your own expenses.',
  PKY18: 'This expense was deleted, so it can’t be changed.',
  PKY31: 'This expense was changed since you opened it (perhaps on another device). Open it again to see the latest, then make your change.',
  '22023': "Some details of this expense weren't accepted. Check them and try again.",
  '23514': "Some details of this expense weren't accepted. Check them and try again.",
}

function describe(error: { code?: string; message?: string }, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) return describeGroupError(error, 'load')
  // The receipt's problems, as the database words them ("already attached to another expense").
  if ((code === 'PKY28' || (code === '42501' && /receipt/i.test(error.message ?? ''))) && error.message) return new GroupActionError(error.message, code)
  if (code === '22023' && error.message && /categor|how you paid|merchant/i.test(error.message)) return new GroupActionError(error.message, code)
  return new GroupActionError((code && ERRORS[code]) ?? fallback, code)
}

/** A rule saved because the category picked wasn't the one suggested for the merchant. */
export type LearnedRule = { merchant: string; category: string }

export type SavedPersonalExpense = { id: string; version: number; learned: LearnedRule | null }

const savedSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  learned: z.object({ merchant: z.string(), category: z.string() }).nullable(),
})

/**
 * Adds (id null; safe to retry with the same request id) or changes one of your personal expenses,
 * as the version after `baseVersion`, which must still be its latest.
 */
export async function savePersonalExpense(
  client: PockyClient,
  target: { id: null; requestId: string } | { id: string; baseVersion: number },
  values: PersonalExpenseValues,
): Promise<SavedPersonalExpense> {
  const { data, error } = await client.rpc('save_personal_expense', {
    p_expense_id: target.id as string,
    p_request_id: (target.id === null ? target.requestId : null) as string,
    p_base_version: (target.id === null ? null : target.baseVersion) as number,
    p_title: values.title,
    p_description: values.note as string,
    p_category: values.category,
    p_merchant: values.merchant as string,
    p_payment_method: values.paymentMethod,
    p_amount_paise: values.amountPaise,
    p_expense_date: values.date,
    p_receipt_id: values.receiptId as string,
  })
  if (error) throw describe(error, "We couldn't save the expense. Please try again.")
  const parsed = savedSchema.safeParse(data)
  if (!parsed.success) throw new GroupActionError("We couldn't save the expense. Please try again.")
  return parsed.data
}

/** Deletes one of your personal expenses (its entry is reversed; it stays in your history). */
export async function deletePersonalExpense(client: PockyClient, id: string): Promise<void> {
  const { error } = await client.rpc('delete_personal_expense', { p_expense_id: id })
  if (error) throw describe(error, "We couldn't delete the expense. Please try again.")
}

/** "We'll suggest Entertainment for Starbucks from now on." */
export function learnedMessage(learned: LearnedRule, categories: readonly PersonalCategory[]): string {
  const c = categoryOf(categories, learned.category)
  return `We'll suggest ${c.emoji} ${c.name} for ${learned.merchant} from now on.`
}

/* ---------- Versions ---------- */

export type PersonalExpenseVersion = {
  version: number
  /** created · edited · deleted · legacy (as it stood when versions began) */
  change: 'created' | 'edited' | 'deleted' | 'legacy'
  title: string
  description: string | null
  category: string
  merchant: string | null
  paymentMethod: PaymentMethod | null
  amountPaise: number
  date: string
  status: 'recorded' | 'deleted'
  createdAt: string
}

const versionSchema = z
  .object({
    version: z.number().int(),
    change: z.enum(['created', 'edited', 'deleted', 'legacy']),
    title: z.string(),
    description: z.string().nullable(),
    category: z.string(),
    merchant: z.string().nullable(),
    payment_method: z.string().nullable(),
    amount_paise: z.number().int(),
    expense_date: z.string(),
    status: z.enum(['recorded', 'deleted']),
    created_at: z.string(),
  })
  .transform(
    (v): PersonalExpenseVersion => ({
      version: v.version,
      change: v.change,
      title: v.title,
      description: v.description,
      category: v.category,
      merchant: v.merchant,
      paymentMethod: isPaymentMethod(v.payment_method) ? v.payment_method : null,
      amountPaise: v.amount_paise,
      date: v.expense_date,
      status: v.status,
      createdAt: v.created_at,
    }),
  )

/** Every version of one of your expenses, the newest first. */
export async function fetchPersonalExpenseVersions(client: PockyClient, expenseId: string, signal?: AbortSignal): Promise<PersonalExpenseVersion[]> {
  let query = client
    .from('personal_expense_versions')
    .select('version, change, title, description, category, merchant, payment_method, amount_paise, expense_date, status, created_at')
    .eq('expense_id', expenseId)
    .order('version', { ascending: false })
  if (signal) query = query.abortSignal(signal)
  const { data, error } = await query
  if (error) throw describeGroupError(error, 'load')
  return z.array(versionSchema).parse(data)
}

/** What changed from one version to the next, one line per field ("Amount: ₹320 → ₹360"). */
export function versionChanges(before: PersonalExpenseVersion, after: PersonalExpenseVersion, categories: readonly PersonalCategory[], formatDate: (d: string) => string): string[] {
  const out: string[] = []
  const line = (label: string, a: string, b: string) => {
    if (a !== b) out.push(`${label}: ${a} → ${b}`)
  }
  line('Title', before.title, after.title)
  line('Amount', formatPaise(before.amountPaise), formatPaise(after.amountPaise))
  line('Date', formatDate(before.date), formatDate(after.date))
  line('Category', categoryOf(categories, before.category).name, categoryOf(categories, after.category).name)
  line('Merchant', before.merchant ?? 'none', after.merchant ?? 'none')
  line('Paid by', paymentLabel(before.paymentMethod), paymentLabel(after.paymentMethod))
  if ((before.description ?? '') !== (after.description ?? '')) out.push(after.description ? 'Note changed' : 'Note removed')
  return out
}

/* ---------- History: filters ---------- */

export type ExpenseFilters = {
  /** YYYY-MM-DD, inclusive. */
  from: string
  to: string
  /** A category id, or 'all'. */
  category: string
  /** Part of the merchant's name, as typed. */
  merchant: string
  /** Rupees, as typed, inclusive. */
  min: string
  max: string
  method: PaymentMethod | 'all'
  sort: 'newest' | 'oldest'
}

export const NO_EXPENSE_FILTERS: ExpenseFilters = { from: '', to: '', category: 'all', merchant: '', min: '', max: '', method: 'all', sort: 'newest' }

const PARAMS: Record<keyof ExpenseFilters, string> = { from: 'from', to: 'to', category: 'category', merchant: 'merchant', min: 'min', max: 'max', method: 'method', sort: 'sort' }

/** Filters from the address (anything that doesn't make sense is left out). */
export function readExpenseFilters(params: URLSearchParams): ExpenseFilters {
  const date = (key: 'from' | 'to') => {
    const v = params.get(PARAMS[key]) ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
  }
  const text = (key: 'merchant' | 'min' | 'max', max: number) => (params.get(PARAMS[key]) ?? '').slice(0, max)
  const method = params.get(PARAMS.method)
  const category = params.get(PARAMS.category) ?? 'all'
  return {
    from: date('from'),
    to: date('to'),
    category: /^[a-z0-9-]{2,40}$/.test(category) ? category : 'all',
    merchant: text('merchant', MERCHANT_MAX),
    min: text('min', 16),
    max: text('max', 16),
    method: isPaymentMethod(method) ? method : 'all',
    sort: params.get(PARAMS.sort) === 'oldest' ? 'oldest' : 'newest',
  }
}

export function writeExpenseFilters(f: ExpenseFilters): URLSearchParams {
  const out = new URLSearchParams()
  for (const key of Object.keys(PARAMS) as (keyof ExpenseFilters)[]) {
    const v = f[key]
    if (v && v !== NO_EXPENSE_FILTERS[key]) out.set(PARAMS[key], v)
  }
  return out
}

/** How many filters are set (a date range counts once, an amount range once; the order isn't one). */
export function activeExpenseFilterCount(f: ExpenseFilters): number {
  return (f.from || f.to ? 1 : 0) + (f.category !== 'all' ? 1 : 0) + (f.merchant.trim() ? 1 : 0) + (f.min.trim() || f.max.trim() ? 1 : 0) + (f.method !== 'all' ? 1 : 0)
}

/** The amount range in paise, and what's wrong with what was typed (a range that's wrong isn't applied). */
export function amountRange(f: Pick<ExpenseFilters, 'min' | 'max'>): { min: number | null; max: number | null; problem: string | null } {
  const read = (text: string) => {
    if (!text.trim()) return { paise: null, bad: false }
    const parsed = parseRupees(text)
    return parsed.ok ? { paise: parsed.paise, bad: false } : { paise: null, bad: true }
  }
  const min = read(f.min)
  const max = read(f.max)
  if (min.bad || max.bad) return { min: null, max: null, problem: 'Enter amounts in rupees, like 250 or 99.50.' }
  if (min.paise !== null && max.paise !== null && min.paise > max.paise) return { min: null, max: null, problem: 'The lowest amount is more than the highest.' }
  return { min: min.paise, max: max.paise, problem: null }
}

/** Names compared loosely: case, accents' case and punctuation aside. */
const loose = (text: string) => text.toLowerCase().replace(/['’`]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** Your recorded personal expenses that match, in date order (then the order they were added). */
export function filterPersonalExpenses(expenses: readonly PersonalExpense[], f: ExpenseFilters): PersonalExpense[] {
  const { min, max } = amountRange(f)
  const merchant = loose(f.merchant)
  const shown = expenses.filter(
    (e) =>
      e.status === 'recorded' &&
      (!f.from || e.date >= f.from) &&
      (!f.to || e.date <= f.to) &&
      (f.category === 'all' || e.category === f.category) &&
      (!merchant || (e.merchant !== null && loose(e.merchant).includes(merchant))) &&
      (min === null || e.amountPaise >= min) &&
      (max === null || e.amountPaise <= max) &&
      (f.method === 'all' || e.paymentMethod === f.method),
  )
  const oldestFirst = [...shown].sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
  return f.sort === 'oldest' ? oldestFirst : oldestFirst.reverse()
}

/** The categories used by your recorded expenses, in your list's order (for the filter menu). */
export function usedCategories(expenses: readonly PersonalExpense[], categories: readonly PersonalCategory[]): PersonalCategory[] {
  const used = new Set(expenses.filter((e) => e.status === 'recorded').map((e) => e.category))
  return categories.filter((c) => used.has(c.id))
}

/* ---------- Keeping personal and group money apart ---------- */

/**
 * Group expenses you paid of the same amount within a day of this one. It may be the same payment,
 * already in your ledger as a group expense (your share counts in what you spent): adding it here
 * too would count it twice.
 */
export function groupLookalikes(books: Pick<PersonalBooks, 'groups' | 'expenses'>, amountPaise: number, date: string): { title: string; groupName: string; date: string }[] {
  const mine = new Set(books.groups.map((g) => g.memberId))
  const day = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / 86_400_000
  return books.expenses
    .filter((e) => mine.has(e.paidBy) && e.totalPaise === amountPaise && Math.abs(day(e.expenseDate) - day(date)) <= 1)
    .map((e) => ({ title: e.title, groupName: books.groups.find((g) => g.groupId === e.groupId)?.name ?? 'a group', date: e.expenseDate }))
}
