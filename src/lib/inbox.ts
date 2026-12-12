import { z } from 'zod'
import { EXPENSE_TITLE_MAX, localDateInput, type ExpenseDraft } from './expenses'
import { GroupActionError } from './groups'
import { formatPaise } from './money'
import {
  dateProblem,
  newPersonalExpenseDraft,
  readAmount,
  type PaymentMethod,
  type PersonalExpenseDraft,
  type PersonalExpenseValues,
  type SavedPersonalExpense,
} from './personalExpenses'
import { formatLabel, type Direction } from './statements/formats'
import { paymentMethodFrom } from './statements/narration'
import type { StatementRow } from './statements/read'
import type { PockyClient } from './supabase'

/**
 * The transaction inbox (Phase 11): bank transactions you typed in or imported from a statement,
 * waiting to be classified as a personal expense, a group expense, or ignored. A transaction is
 * never spending by itself: only the expense it becomes counts (see the migration's header).
 */

export type InboxSource = 'manual' | 'csv'
export type InboxStatus = 'unclassified' | 'personal' | 'group' | 'ignored'
export type InboxView = 'open' | 'duplicates' | 'done' | 'ignored'

export const INBOX_VIEWS: Record<InboxView, string> = {
  open: 'To classify',
  duplicates: 'Possible duplicates',
  done: 'Classified',
  ignored: 'Ignored',
}

/** The sources a transaction can come from: two now, the rest in later phases. */
export const INBOX_SOURCES = [
  { key: 'manual', label: 'Typed in', ready: true, about: 'A payment you add by hand: from your payment app, a receipt or memory.' },
  { key: 'csv', label: 'Bank statement (CSV)', ready: true, about: 'Download a CSV statement from your bank’s website or app, then upload it here.' },
  { key: 'pdf', label: 'Bank statement (PDF)', ready: false, about: 'Reading PDF statements is coming in a later update.' },
  {
    key: 'android',
    label: 'Payment notifications (Android)',
    ready: false,
    about: 'Reading the payment notifications of supported apps, with your permission, is coming in a later update.',
  },
  {
    key: 'aa',
    label: 'Account Aggregator',
    ready: false,
    about: 'Fetching transactions through a licensed Account Aggregator, with your consent, is a future extension.',
  },
] as const

const linkedPersonal = z.object({
  id: z.string(),
  title: z.string(),
  category: z.string(),
  amount_paise: z.number().int(),
  date: z.string(),
  status: z.string(),
})
const linkedGroup = z.object({
  id: z.string(),
  title: z.string(),
  category: z.string(),
  amount_paise: z.number().int(),
  date: z.string(),
  status: z.string(),
  group_id: z.string(),
  group_name: z.string(),
  group_emoji: z.string().nullable().optional(),
})
const recordedSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('personal'), id: z.string(), title: z.string(), category: z.string(), amount_paise: z.number().int(), date: z.string() }),
  z.object({
    kind: z.literal('group'),
    id: z.string(),
    title: z.string(),
    category: z.string(),
    amount_paise: z.number().int(),
    date: z.string(),
    group_id: z.string(),
    group_name: z.string(),
    group_emoji: z.string().nullable().optional(),
  }),
])
const direction = z.enum(['debit', 'credit'])
const source = z.enum(['manual', 'csv'])
const status = z.enum(['unclassified', 'personal', 'group', 'ignored'])
const reason = z.enum(['ignored', 'duplicate']).nullable()

const transactionSchema = z.object({
  id: z.string(),
  source,
  import: z.object({ id: z.string(), file_name: z.string(), account_label: z.string().nullable() }).nullable(),
  line: z.number().int().nullable(),
  date: z.string(),
  direction,
  amount_paise: z.number().int(),
  counterparty: z.string().nullable(),
  description: z.string().nullable(),
  reference: z.string().nullable(),
  status,
  ignored_reason: reason,
  classified_at: z.string().nullable(),
  created_at: z.string(),
  duplicate_of: z
    .object({
      id: z.string(),
      source,
      file_name: z.string().nullable(),
      account_label: z.string().nullable(),
      date: z.string(),
      direction,
      amount_paise: z.number().int(),
      counterparty: z.string().nullable(),
      description: z.string().nullable(),
      reference: z.string().nullable(),
      status,
      ignored_reason: reason,
    })
    .nullable(),
  personal_expense: linkedPersonal.nullable(),
  group_expense: linkedGroup.nullable(),
  recorded: z.array(recordedSchema),
})

export type InboxTransaction = {
  id: string
  source: InboxSource
  import: { id: string; fileName: string; accountLabel: string | null } | null
  line: number | null
  date: string
  direction: Direction
  amountPaise: number
  counterparty: string | null
  description: string | null
  reference: string | null
  status: InboxStatus
  ignoredReason: 'ignored' | 'duplicate' | null
  classifiedAt: string | null
  createdAt: string
  duplicateOf: {
    id: string
    source: InboxSource
    fileName: string | null
    accountLabel: string | null
    date: string
    direction: Direction
    amountPaise: number
    counterparty: string | null
    description: string | null
    reference: string | null
    status: InboxStatus
    ignoredReason: 'ignored' | 'duplicate' | null
  } | null
  personalExpense: { id: string; title: string; category: string; amountPaise: number; date: string; status: string } | null
  groupExpense: { id: string; title: string; category: string; amountPaise: number; date: string; status: string; groupId: string; groupName: string; groupEmoji: string | null } | null
  /** Expenses you may already have recorded for this payment (same amount, within three days). */
  recorded: RecordedMatch[]
}

export type RecordedMatch =
  | { kind: 'personal'; id: string; title: string; category: string; amountPaise: number; date: string }
  | { kind: 'group'; id: string; title: string; category: string; amountPaise: number; date: string; groupId: string; groupName: string; groupEmoji: string | null }

function toTransaction(t: z.infer<typeof transactionSchema>): InboxTransaction {
  return {
    id: t.id,
    source: t.source,
    import: t.import ? { id: t.import.id, fileName: t.import.file_name, accountLabel: t.import.account_label } : null,
    line: t.line,
    date: t.date,
    direction: t.direction,
    amountPaise: t.amount_paise,
    counterparty: t.counterparty,
    description: t.description,
    reference: t.reference,
    status: t.status,
    ignoredReason: t.ignored_reason,
    classifiedAt: t.classified_at,
    createdAt: t.created_at,
    duplicateOf: t.duplicate_of && {
      id: t.duplicate_of.id,
      source: t.duplicate_of.source,
      fileName: t.duplicate_of.file_name,
      accountLabel: t.duplicate_of.account_label,
      date: t.duplicate_of.date,
      direction: t.duplicate_of.direction,
      amountPaise: t.duplicate_of.amount_paise,
      counterparty: t.duplicate_of.counterparty,
      description: t.duplicate_of.description,
      reference: t.duplicate_of.reference,
      status: t.duplicate_of.status,
      ignoredReason: t.duplicate_of.ignored_reason,
    },
    personalExpense: t.personal_expense && {
      id: t.personal_expense.id,
      title: t.personal_expense.title,
      category: t.personal_expense.category,
      amountPaise: t.personal_expense.amount_paise,
      date: t.personal_expense.date,
      status: t.personal_expense.status,
    },
    groupExpense: t.group_expense && {
      id: t.group_expense.id,
      title: t.group_expense.title,
      category: t.group_expense.category,
      amountPaise: t.group_expense.amount_paise,
      date: t.group_expense.date,
      status: t.group_expense.status,
      groupId: t.group_expense.group_id,
      groupName: t.group_expense.group_name,
      groupEmoji: t.group_expense.group_emoji ?? null,
    },
    recorded: t.recorded.map((r) =>
      r.kind === 'personal'
        ? { kind: 'personal', id: r.id, title: r.title, category: r.category, amountPaise: r.amount_paise, date: r.date }
        : {
            kind: 'group',
            id: r.id,
            title: r.title,
            category: r.category,
            amountPaise: r.amount_paise,
            date: r.date,
            groupId: r.group_id,
            groupName: r.group_name,
            groupEmoji: r.group_emoji ?? null,
          },
    ),
  }
}

const countsSchema = z.object({ open: z.number().int(), duplicates: z.number().int(), done: z.number().int(), ignored: z.number().int() })
const inboxSchema = z.object({ counts: countsSchema, transactions: z.array(transactionSchema), has_more: z.boolean() })

export type InboxCounts = z.infer<typeof countsSchema>
export type Inbox = { counts: InboxCounts; transactions: InboxTransaction[]; hasMore: boolean }

export function parseInbox(data: unknown): Inbox {
  const d = inboxSchema.parse(data)
  return { counts: d.counts, transactions: d.transactions.map(toTransaction), hasMore: d.has_more }
}

export function parseInboxTransaction(data: unknown): InboxTransaction | null {
  if (data === null) return null
  return toTransaction(transactionSchema.parse(data))
}

const importSchema = z.object({
  id: z.string(),
  file_name: z.string(),
  format: z.string(),
  account_label: z.string().nullable(),
  created_at: z.string(),
  consented_at: z.string(),
  row_count: z.number().int(),
  added: z.number().int(),
  skipped: z.number().int(),
  flagged: z.number().int(),
  skipped_lines: z.array(z.number().int()),
  open: z.number().int(),
  classified: z.number().int(),
  ignored: z.number().int(),
})

export type StatementImport = {
  id: string
  fileName: string
  format: string
  accountLabel: string | null
  createdAt: string
  rowCount: number
  added: number
  skipped: number
  flagged: number
  skippedLines: number[]
  open: number
  classified: number
  ignored: number
}

export function parseStatementImports(data: unknown): StatementImport[] {
  return z
    .array(importSchema)
    .parse(data)
    .map((i) => ({
      id: i.id,
      fileName: i.file_name,
      format: i.format,
      accountLabel: i.account_label,
      createdAt: i.created_at,
      rowCount: i.row_count,
      added: i.added,
      skipped: i.skipped,
      flagged: i.flagged,
      skippedLines: i.skipped_lines,
      open: i.open,
      classified: i.classified,
      ignored: i.ignored,
    }))
}

/* ---------- Talking to the database ---------- */

type DbError = { code?: string; message?: string }

/** The database's own words for an inbox problem (they're written for people), or the fallback. */
function describe(error: DbError, fallback: string): GroupActionError {
  const code = error.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error.message ?? '')) {
    return new GroupActionError('Your session has ended. Please sign in again.', code)
  }
  if ((code === 'PKY37' || code === 'PKY38' || code === 'PKY39' || code === 'PKY28' || code === '22023' || code === '42501') && error.message) {
    return new GroupActionError(error.message, code)
  }
  if (code === 'PKY18' || code === 'PKY31') return new GroupActionError("That expense can't be changed now. Look at it again.", code)
  return new GroupActionError(fallback, code)
}

const READ_FAILED = "We couldn't load your inbox. Please try again."

/** One view of your inbox, the newest first; limit 0 for the counts alone. */
export async function fetchInbox(client: PockyClient, view: InboxView, limit: number, signal?: AbortSignal): Promise<Inbox> {
  let request = client.rpc('get_inbox', { p_view: view, p_limit: limit })
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describe(error, READ_FAILED)
  try {
    return parseInbox(data)
  } catch {
    throw new GroupActionError(READ_FAILED)
  }
}

export async function fetchInboxTransaction(client: PockyClient, id: string, signal?: AbortSignal): Promise<InboxTransaction | null> {
  let request = client.rpc('get_inbox_transaction', { p_transaction_id: id })
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) {
    // Not a transaction id at all: there's no such transaction.
    if (error.code === '22P02') return null
    throw describe(error, "We couldn't load that transaction. Please try again.")
  }
  try {
    return parseInboxTransaction(data)
  } catch {
    throw new GroupActionError("We couldn't load that transaction. Please try again.")
  }
}

export async function fetchStatementImports(client: PockyClient, signal?: AbortSignal): Promise<StatementImport[]> {
  let request = client.rpc('get_statement_imports')
  if (signal) request = request.abortSignal(signal)
  const { data, error } = await request
  if (error) throw describe(error, "We couldn't load your imports. Please try again.")
  try {
    return parseStatementImports(data)
  } catch {
    throw new GroupActionError("We couldn't load your imports. Please try again.")
  }
}

export type ManualTransactionValues = {
  direction: Direction
  amountPaise: number
  date: string
  counterparty: string
  reference: string | null
  description: string | null
}

/** Adds a transaction you typed in (safe to retry with the same request id). */
export async function addInboxTransaction(
  client: PockyClient,
  requestId: string,
  v: ManualTransactionValues,
): Promise<{ id: string; possibleDuplicateOf: string | null }> {
  const { data, error } = await client.rpc('add_inbox_transaction', {
    p_request_id: requestId,
    p_direction: v.direction,
    p_amount_paise: v.amountPaise,
    p_occurred_on: v.date,
    p_counterparty: v.counterparty,
    p_reference: v.reference as string,
    p_description: v.description as string,
  })
  if (error) throw describe(error, "We couldn't add the transaction. Please try again.")
  const parsed = z.object({ id: z.string(), possible_duplicate_of: z.string().nullable() }).safeParse(data)
  if (!parsed.success) throw new GroupActionError("We couldn't add the transaction. Please try again.")
  return { id: parsed.data.id, possibleDuplicateOf: parsed.data.possible_duplicate_of }
}

export type ImportResult = { importId: string; added: number; skipped: number; flagged: number; skippedLines: number[] }

/**
 * Imports the statement rows you chose, once you've confirmed they may be saved (safe to retry
 * with the same request id).
 */
export async function importStatement(
  client: PockyClient,
  requestId: string,
  statement: { fileName: string; formatId: string; accountLabel: string | null; rows: readonly StatementRow[] },
): Promise<ImportResult> {
  const { data, error } = await client.rpc('import_statement', {
    p_request_id: requestId,
    p_consent: true,
    p_file_name: statement.fileName,
    p_format: statement.formatId,
    p_account_label: statement.accountLabel as string,
    p_rows: statement.rows.map((r) => ({
      line: r.line,
      date: r.date,
      direction: r.direction,
      amount_paise: r.amountPaise,
      counterparty: r.counterparty,
      description: r.description,
      reference: r.reference,
    })),
  })
  if (error) throw describe(error, "We couldn't import the statement. Please try again.")
  const parsed = z
    .object({ import_id: z.string(), added: z.number().int(), skipped: z.number().int(), flagged: z.number().int(), skipped_lines: z.array(z.number().int()) })
    .safeParse(data)
  if (!parsed.success) throw new GroupActionError("We couldn't import the statement. Please try again.")
  const d = parsed.data
  return { importId: d.import_id, added: d.added, skipped: d.skipped, flagged: d.flagged, skippedLines: d.skipped_lines }
}

export type InboxAction = 'ignore' | 'duplicate' | 'keep' | 'restore'

/** Ignores, marks as duplicates, keeps (not duplicates) or brings back transactions: all or none. */
export async function classifyInboxTransactions(client: PockyClient, ids: readonly string[], action: InboxAction): Promise<number> {
  const { data, error } = await client.rpc('classify_inbox_transactions', { p_ids: [...ids], p_action: action })
  if (error) throw describe(error, "We couldn't change that. Please try again.")
  return typeof data === 'number' ? data : 0
}

/** Links a payment to an expense you'd recorded (or just added to a group). */
export async function linkInboxTransaction(client: PockyClient, transactionId: string, kind: 'personal' | 'group', expenseId: string): Promise<void> {
  const { error } = await client.rpc('link_inbox_transaction', { p_transaction_id: transactionId, p_kind: kind, p_expense_id: expenseId })
  if (error) throw describe(error, "We couldn't link the transaction. Please try again.")
}

/** Puts a classified transaction back in the inbox (its expense isn't changed). */
export async function unlinkInboxTransaction(client: PockyClient, transactionId: string): Promise<void> {
  const { error } = await client.rpc('unlink_inbox_transaction', { p_transaction_id: transactionId })
  if (error) throw describe(error, "We couldn't move it back. Please try again.")
}

export async function deleteInboxTransaction(client: PockyClient, transactionId: string): Promise<void> {
  const { error } = await client.rpc('delete_inbox_transaction', { p_transaction_id: transactionId })
  if (error) throw describe(error, "We couldn't delete the transaction. Please try again.")
}

/** Undoes an import: its unclassified and ignored transactions go; classified ones stay. */
export async function deleteStatementImport(client: PockyClient, importId: string): Promise<{ removed: number; kept: number }> {
  const { data, error } = await client.rpc('delete_statement_import', { p_import_id: importId })
  if (error) throw describe(error, "We couldn't remove the import. Please try again.")
  const parsed = z.object({ removed: z.number().int(), kept: z.number().int() }).safeParse(data)
  return parsed.success ? parsed.data : { removed: 0, kept: 0 }
}

const savedSchema = z.object({
  id: z.string(),
  version: z.number().int(),
  learned: z.object({ merchant: z.string(), category: z.string() }).nullable(),
})

/** Records a payment as a new personal expense and marks it Personal, in one step. */
export async function savePersonalExpenseFromInbox(
  client: PockyClient,
  transactionId: string,
  requestId: string,
  values: PersonalExpenseValues,
): Promise<SavedPersonalExpense> {
  const { data, error } = await client.rpc('save_personal_expense_from_inbox', {
    p_transaction_id: transactionId,
    p_request_id: requestId,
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

/* ---------- How a transaction reads ---------- */

export const directionLabel = (d: Direction) => (d === 'debit' ? 'Money out' : 'Money in')

/** Who it was with: the merchant or person, else the statement's description. */
export function transactionName(t: Pick<InboxTransaction, 'counterparty' | 'description'>): string {
  return t.counterparty ?? t.description ?? 'No description'
}

/** Where it came from: "Added by you", or "Statement · dec.csv · HDFC savings". */
export function sourceLabel(t: { source: InboxSource; fileName?: string | null; accountLabel?: string | null; import?: InboxTransaction['import'] }): string {
  if (t.source === 'manual') return 'Added by you'
  const file = t.import?.fileName ?? t.fileName ?? null
  const account = t.import?.accountLabel ?? t.accountLabel ?? null
  return ['Bank statement', file, account].filter(Boolean).join(' · ')
}

export function statusLabel(t: Pick<InboxTransaction, 'status' | 'ignoredReason'>): string {
  switch (t.status) {
    case 'unclassified':
      return 'To classify'
    case 'personal':
      return 'Personal'
    case 'group':
      return 'Group'
    default:
      return t.ignoredReason === 'duplicate' ? 'Duplicate' : 'Ignored'
  }
}

/** "−₹450" for money out, "+₹5,000" for money in. */
export function signedAmount(t: Pick<InboxTransaction, 'direction' | 'amountPaise'>): string {
  return `${t.direction === 'debit' ? '−' : '+'}${formatPaise(t.amountPaise)}`
}

/* ---------- Turning a transaction into an expense ---------- */

const shortened = (text: string, max: number) => ([...text].length > max ? [...text].slice(0, max).join('').trim() : text)

/** The personal expense form, started from a payment: what, where, how much, when and how. */
export function personalDraftFromTransaction(
  t: Pick<InboxTransaction, 'counterparty' | 'description' | 'amountPaise' | 'date'>,
  today = localDateInput(),
  fallbackMethod: PaymentMethod | '' = '',
): PersonalExpenseDraft {
  const merchant = t.counterparty ? shortened(t.counterparty, 80) : ''
  const title = shortened(t.counterparty ?? t.description ?? '', EXPENSE_TITLE_MAX)
  return {
    ...newPersonalExpenseDraft(today, paymentMethodFrom(t.description) ?? fallbackMethod),
    title,
    merchant,
    amount: (t.amountPaise / 100).toFixed(2).replace(/\.00$/, ''),
    date: dateProblem(t.date, today) ? today : t.date,
  }
}

/** The group expense form, started from a payment: its title, amount and date. */
export function groupDraftFromTransaction(
  t: Pick<InboxTransaction, 'counterparty' | 'description' | 'amountPaise' | 'date'>,
  draft: ExpenseDraft,
  today = localDateInput(),
): ExpenseDraft {
  return {
    ...draft,
    title: shortened(t.counterparty ?? t.description ?? '', EXPENSE_TITLE_MAX),
    amount: (t.amountPaise / 100).toFixed(2).replace(/\.00$/, ''),
    date: dateProblem(t.date, today) ? today : t.date,
  }
}

/** Why a transaction can't become an expense now, or null when it can. */
export function cannotClassify(t: Pick<InboxTransaction, 'status' | 'direction'>): string | null {
  if (t.status !== 'unclassified') return 'This transaction has already been classified.'
  if (t.direction !== 'debit') return 'This is money you received, so it can’t be an expense.'
  return null
}

/* ---------- Typing one in ---------- */

export type ManualTransactionDraft = {
  direction: Direction
  amount: string
  date: string
  counterparty: string
  reference: string
  description: string
}

export type ManualTransactionErrors = Partial<Record<'amount' | 'date' | 'counterparty' | 'reference' | 'description', string>>

export const newManualTransactionDraft = (today = localDateInput()): ManualTransactionDraft => ({
  direction: 'debit',
  amount: '',
  date: today,
  counterparty: '',
  reference: '',
  description: '',
})

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()

export function validateManualTransaction(
  d: ManualTransactionDraft,
  today = localDateInput(),
): { ok: true; values: ManualTransactionValues } | { ok: false; errors: ManualTransactionErrors } {
  const errors: ManualTransactionErrors = {}
  const amount = readAmount(d.amount)
  if (!amount.ok) errors.amount = amount.message
  const date = dateProblem(d.date, today)
  if (date) errors.date = date
  const counterparty = oneLine(d.counterparty)
  if (!counterparty) errors.counterparty = d.direction === 'debit' ? 'Say who you paid.' : 'Say who paid you.'
  else if ([...counterparty].length > 80) errors.counterparty = 'Keep it to 80 characters.'
  const reference = oneLine(d.reference)
  if ([...reference].length > 40) errors.reference = 'Keep the reference to 40 characters.'
  const description = oneLine(d.description)
  if ([...description].length > 300) errors.description = 'Keep the note to 300 characters.'
  if (Object.keys(errors).length || !amount.ok) return { ok: false, errors }
  return {
    ok: true,
    values: { direction: d.direction, amountPaise: amount.paise, date: d.date, counterparty, reference: reference || null, description: description || null },
  }
}

/* ---------- Importing ---------- */

/** "Read as: Money out and money in in separate columns" */
export const importFormatLabel = formatLabel

/** "lines 4, 9 and 12" */
export function linesText(lines: readonly number[]): string {
  if (lines.length === 0) return ''
  const shown = lines.slice(0, 12)
  const words = shown.length === 1 ? `line ${shown[0]}` : `lines ${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
  return lines.length > shown.length ? `${words.replace(/ and (\d+)$/, ', $1')} and ${lines.length - shown.length} more` : words
}

/** What an import did, in a sentence. */
export function importSummary(r: Pick<ImportResult, 'added' | 'skipped' | 'flagged'>): string {
  const parts = [`${r.added} ${r.added === 1 ? 'transaction' : 'transactions'} added to your inbox`]
  if (r.flagged) parts.push(`${r.flagged} of them may be ${r.flagged === 1 ? 'a duplicate' : 'duplicates'}, for you to check`)
  if (r.skipped) parts.push(`${r.skipped} ${r.skipped === 1 ? 'was' : 'were'} already there, so ${r.skipped === 1 ? 'it wasn’t' : 'they weren’t'} added again`)
  return `${parts.join('. ')}.`
}
