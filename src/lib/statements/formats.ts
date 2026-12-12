/**
 * Statement formats: how a bank lays out its CSV statement. A format recognises a statement from
 * its header row and says which column holds what. Banks differ mostly in their column names
 * ("Narration", "Particulars", "Transaction Remarks"…) and in how they show which way the money
 * went, which comes in three layouts:
 *
 *   split_columns     separate money-out and money-in columns (Withdrawal / Deposit, Debit / Credit)
 *   amount_with_type  one amount column, and a column saying Dr or Cr
 *   signed_amount     one amount column, negative for money out (or marked Dr / Cr)
 *
 * To support another statement, add a StatementFormat to STATEMENT_FORMATS: an id (saved with the
 * import), a label, and detect(), which returns the columns from a header row, or null when the
 * header isn't its own. Formats are tried in order, so a specific one goes before these general
 * ones. A statement nobody recognises can still be imported: its columns are matched by hand
 * (CUSTOM_FORMAT_ID).
 */

/** Which way the money went: out of your account, or into it. */
export type Direction = 'debit' | 'credit'

export type AmountColumns =
  | { kind: 'split'; debit: number; credit: number }
  | { kind: 'typed'; amount: number; type: number }
  | { kind: 'signed'; amount: number; negative: Direction }

/** The columns (by index) a format reads. */
export type ColumnMap = {
  date: number
  description: number | null
  /** A column naming the merchant or person, when the statement has one apart from the description. */
  counterparty: number | null
  reference: number | null
  amount: AmountColumns
}

export type StatementFormat = {
  id: string
  label: string
  detect: (header: readonly string[]) => ColumnMap | null
}

/** A header cell, compared: lower case, letters and digits, without currency marks like (INR). */
export function headerKey(cell: string): string {
  return cell
    .toLowerCase()
    .replace(/\((inr|rs\.?|₹)\)|\b(inr|rs)\b\.?|₹/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

export type ColumnRole = 'date' | 'valueDate' | 'description' | 'counterparty' | 'debit' | 'credit' | 'amount' | 'type' | 'reference' | 'balance'

/** Column names banks use, by what the column holds. */
const ROLE_NAMES: Record<ColumnRole, readonly string[]> = {
  date: ['date', 'txn date', 'transaction date', 'tran date', 'trans date', 'txn dt', 'tran dt', 'trn date', 'booking date', 'posting date', 'post date', 'entry date'],
  valueDate: ['value date', 'value dt', 'val date', 'value'],
  description: [
    'narration', 'description', 'particulars', 'transaction remarks', 'remarks', 'details', 'transaction details', 'transaction description',
    'transaction particulars', 'txn description', 'narrative', 'memo', 'info',
  ],
  counterparty: ['merchant', 'merchant name', 'payee', 'beneficiary', 'beneficiary name', 'counterparty', 'paid to', 'recipient', 'name'],
  debit: [
    'withdrawal', 'withdrawals', 'withdrawal amt', 'withdrawal amount', 'debit', 'debits', 'debit amount', 'debit amt', 'dr', 'dr amount',
    'money out', 'paid out', 'amount debited', 'debited', 'withdrawl', 'withdrawl amt',
  ],
  credit: [
    'deposit', 'deposits', 'deposit amt', 'deposit amount', 'credit', 'credits', 'credit amount', 'credit amt', 'cr', 'cr amount', 'money in',
    'paid in', 'amount credited', 'credited',
  ],
  amount: ['amount', 'transaction amount', 'txn amount', 'amt', 'txn amt', 'transaction amt'],
  type: ['dr cr', 'cr dr', 'debit credit', 'credit debit', 'type', 'transaction type', 'txn type', 'dr or cr', 'd c', 'c d', 'debit or credit'],
  reference: [
    'chq ref no', 'chq ref number', 'ref no', 'ref number', 'reference', 'reference no', 'reference number', 'cheque no', 'chq no', 'cheque number',
    'chq number', 'chqno', 'utr', 'utr no', 'utr number', 'transaction id', 'txn id', 'ref no cheque no', 'cheque ref no', 'chq', 'ref', 'ref id',
    'rrn', 'upi ref no', 'transaction reference', 'transaction ref no', 'instrument id', 'instrument no',
  ],
  balance: ['balance', 'closing balance', 'running balance', 'available balance', 'bal', 'balance amount', 'balance amt'],
}

const ROLE_BY_NAME = new Map<string, ColumnRole>()
for (const [role, names] of Object.entries(ROLE_NAMES) as [ColumnRole, readonly string[]][]) for (const n of names) ROLE_BY_NAME.set(n, role)

/** What a header cell's column holds, or null when Pocky doesn't know the name. */
export function roleOf(cell: string): ColumnRole | null {
  return ROLE_BY_NAME.get(headerKey(cell)) ?? null
}

/** Each role's first column in a header (a value date only stands in for a missing date). */
export function columnsOf(header: readonly string[]): Partial<Record<ColumnRole, number>> {
  const found: Partial<Record<ColumnRole, number>> = {}
  header.forEach((cell, i) => {
    const role = roleOf(cell)
    if (role && found[role] === undefined) found[role] = i
  })
  return found
}

function base(c: Partial<Record<ColumnRole, number>>): Omit<ColumnMap, 'amount'> | null {
  const date = c.date ?? c.valueDate
  if (date === undefined) return null
  return { date, description: c.description ?? null, counterparty: c.counterparty ?? null, reference: c.reference ?? null }
}

export const STATEMENT_FORMATS: readonly StatementFormat[] = [
  {
    id: 'split_columns',
    label: 'Separate money-out and money-in columns',
    detect(header) {
      const c = columnsOf(header)
      const b = base(c)
      return b && c.debit !== undefined && c.credit !== undefined ? { ...b, amount: { kind: 'split', debit: c.debit, credit: c.credit } } : null
    },
  },
  {
    id: 'amount_with_type',
    label: 'One amount column, and a column saying Dr or Cr',
    detect(header) {
      const c = columnsOf(header)
      const b = base(c)
      return b && c.amount !== undefined && c.type !== undefined ? { ...b, amount: { kind: 'typed', amount: c.amount, type: c.type } } : null
    },
  },
  {
    id: 'signed_amount',
    label: 'One amount column: money out is negative or marked Dr',
    detect(header) {
      const c = columnsOf(header)
      const b = base(c)
      return b && c.amount !== undefined && c.debit === undefined && c.credit === undefined
        ? { ...b, amount: { kind: 'signed', amount: c.amount, negative: 'debit' } }
        : null
    },
  },
]

/** The format id saved when the columns were matched by hand. */
export const CUSTOM_FORMAT_ID = 'custom_columns'

export function formatLabel(id: string): string {
  if (id === CUSTOM_FORMAT_ID) return 'Columns you matched'
  return STATEMENT_FORMATS.find((f) => f.id === id)?.label ?? 'A bank statement'
}

/** The columns a map reads (to check that none is used twice). */
export function mapColumns(map: ColumnMap): number[] {
  const a = map.amount
  const amount = a.kind === 'split' ? [a.debit, a.credit] : a.kind === 'typed' ? [a.amount, a.type] : [a.amount]
  return [map.date, ...amount, map.description, map.counterparty, map.reference].filter((c): c is number => c !== null)
}

/** What's wrong with columns matched by hand, or null. */
export function mapProblem(map: ColumnMap, width: number): string | null {
  const cols = mapColumns(map)
  if (cols.some((c) => c < 0 || c >= width)) return 'Pick a column for each of these.'
  if (new Set(cols).size !== cols.length) return 'Use each column for one thing only.'
  return null
}
