/**
 * Reading a bank statement (CSV) into transactions, on the device: the file is never uploaded.
 *
 *   1. The text becomes rows of cells (csv.ts).
 *   2. The header row is found among the first rows (statements start with the bank's name, the
 *      account and the period), and a format recognises it (formats.ts). If none does, the columns
 *      are matched by hand and read the same way.
 *   3. Each row after it is read: its date (day first unless the column shows otherwise), amount
 *      and direction, description, reference, and who it was with (narration.ts). Rows that aren't
 *      transactions (opening balance, totals, the end of the statement) are passed over; rows that
 *      look like transactions but can't be read are listed with what's wrong, never guessed at.
 */
import { parseCsv, type CsvRow } from './csv'
import { CUSTOM_FORMAT_ID, STATEMENT_FORMATS, type ColumnMap, type Direction } from './formats'
import { counterpartyFrom, referenceFrom } from './narration'
import { cleanCell, guessDateOrder, readDate, readStatementAmount, type DateOrder } from './values'

export const STATEMENT_MAX_BYTES = 2 * 1024 * 1024
/** At most this many transactions per import (the server's limit too). */
export const IMPORT_MAX_ROWS = 2000
/** How far down a statement its header row may be. */
const HEADER_SEARCH_ROWS = 40
const AMOUNT_MAX_PAISE = 10_000_000_000

export type StatementRow = {
  /** The line of the file the row starts on. */
  line: number
  date: string
  direction: Direction
  amountPaise: number
  description: string | null
  counterparty: string | null
  reference: string | null
}

export type RowProblem = { line: number; message: string }

/** How a statement is read: where its header is, which columns hold what, and its dates' order. */
export type StatementLayout = { headerIndex: number; formatId: string; map: ColumnMap; dateOrder: DateOrder }

export type StatementRead = {
  rows: StatementRow[]
  problems: RowProblem[]
  /** Rows passed over: balances, totals and other lines that aren't transactions. */
  passedOver: number
}

/** The file's rows, for finding the header and matching columns by hand. */
export function statementTable(text: string): CsvRow[] {
  return parseCsv(text)
}

/** The header row and the format that recognises it, or null when no format does. */
export function detectLayout(table: readonly CsvRow[]): StatementLayout | null {
  const limit = Math.min(table.length, HEADER_SEARCH_ROWS)
  for (let i = 0; i < limit; i++) {
    const header = table[i]!.cells
    for (const format of STATEMENT_FORMATS) {
      const map = format.detect(header)
      if (map) return { headerIndex: i, formatId: format.id, map, dateOrder: guessDateOrder(dateSamples(table, i, map.date)) }
    }
  }
  return null
}

/** A column's dates, below the header: for working out their order. */
export function dateSamples(table: readonly CsvRow[], headerIndex: number, column: number): string[] {
  return table.slice(headerIndex + 1).map((r) => r.cells[column] ?? '').filter((s) => s.trim() !== '')
}

/** A layout for columns matched by hand. */
export function customLayout(table: readonly CsvRow[], headerIndex: number, map: ColumnMap, dateOrder?: DateOrder): StatementLayout {
  return { headerIndex, formatId: CUSTOM_FORMAT_ID, map, dateOrder: dateOrder ?? guessDateOrder(dateSamples(table, headerIndex, map.date)) }
}

const NOT_A_TRANSACTION = /\b(opening|closing|brought forward|carried forward|b\/f|c\/f|total|totals|grand total|balance as on|statement|end of|generated|page \d|summary|count)\b|\*{3}/i
const TYPE_DEBIT = /^(dr|debit|d|withdrawal|wdl|w|db|debited|out)\.?$/i
const TYPE_CREDIT = /^(cr|credit|c|deposit|dep|credited|in)\.?$/i

/** Reads the transactions under a layout's header, as of `today` (no date after it). */
export function readRows(table: readonly CsvRow[], layout: StatementLayout, today: string): StatementRead {
  const { map, dateOrder } = layout
  const rows: StatementRow[] = []
  const problems: RowProblem[] = []
  let passedOver = 0
  const cell = (r: CsvRow, i: number | null) => (i === null ? '' : (r.cells[i] ?? ''))

  for (const r of table.slice(layout.headerIndex + 1)) {
    const dateText = cell(r, map.date).trim()
    const whole = r.cells.join(' ')
    const amounts = amountCells(r, map).map((c) => c.trim())
    // A repeated header, a blank line, or a line of the bank's: not a transaction.
    if (amounts.every((a) => a === '') && !dateText) {
      passedOver++
      continue
    }
    if (STATEMENT_FORMATS.some((f) => f.detect(r.cells))) {
      passedOver++
      continue
    }
    const date = dateText ? readDate(dateText, dateOrder) : null
    if (!date) {
      if (!dateText || NOT_A_TRANSACTION.test(whole)) passedOver++
      else problems.push({ line: r.line, message: `The date “${clip(dateText)}” isn’t one Pocky can read.` })
      continue
    }
    const description = cleanCell(cell(r, map.description), 300)
    const amount = readAmountOf(r, map)
    if (amount === 'none') {
      // A balance line with a date ("Opening balance"), or a row with nothing paid.
      if (NOT_A_TRANSACTION.test(whole) || amounts.every((a) => a === '' || readStatementAmount(a) === null)) passedOver++
      else problems.push({ line: r.line, message: 'There’s no amount in it.' })
      continue
    }
    if (typeof amount === 'string') {
      problems.push({ line: r.line, message: amount })
      continue
    }
    if (amount.paise > AMOUNT_MAX_PAISE) {
      problems.push({ line: r.line, message: 'The amount is more than ₹10,00,00,000.' })
      continue
    }
    if (date < '2000-01-01') {
      problems.push({ line: r.line, message: 'The date is before 2000.' })
      continue
    }
    if (date > today) {
      problems.push({ line: r.line, message: 'The date is in the future. Check the order of day and month.' })
      continue
    }
    const named = cleanCell(cell(r, map.counterparty), 80)
    const referenceCell = cleanCell(cell(r, map.reference), 60)
    const reference = usableReference(referenceCell) ?? referenceFrom(description)
    rows.push({
      line: r.line,
      date,
      direction: amount.direction,
      amountPaise: amount.paise,
      description,
      counterparty: named ?? counterpartyFrom(description),
      reference,
    })
  }
  return { rows, problems, passedOver }
}

function amountCells(r: CsvRow, map: ColumnMap): string[] {
  const a = map.amount
  const at = (i: number) => r.cells[i] ?? ''
  return a.kind === 'split' ? [at(a.debit), at(a.credit)] : [at(a.amount)]
}

/** A row's amount and direction; 'none' when it has no amount; or what's wrong with it. */
function readAmountOf(r: CsvRow, map: ColumnMap): { paise: number; direction: Direction } | 'none' | string {
  const a = map.amount
  const at = (i: number) => r.cells[i] ?? ''
  if (a.kind === 'split') {
    const out = readStatementAmount(at(a.debit))
    const inn = readStatementAmount(at(a.credit))
    if (out === 'invalid') return `The money-out amount “${clip(at(a.debit))}” isn’t one Pocky can read.`
    if (inn === 'invalid') return `The money-in amount “${clip(at(a.credit))}” isn’t one Pocky can read.`
    if (out && inn) return 'It has an amount both out and in.'
    if (out) return { paise: out.paise, direction: out.marker === 'cr' ? 'credit' : 'debit' }
    if (inn) return { paise: inn.paise, direction: inn.marker === 'dr' ? 'debit' : 'credit' }
    return 'none'
  }
  const value = readStatementAmount(at(a.amount))
  if (value === 'invalid') return `The amount “${clip(at(a.amount))}” isn’t one Pocky can read.`
  if (!value) return 'none'
  if (a.kind === 'typed') {
    const type = at(a.type).trim()
    if (TYPE_DEBIT.test(type)) return { paise: value.paise, direction: 'debit' }
    if (TYPE_CREDIT.test(type)) return { paise: value.paise, direction: 'credit' }
    if (value.marker) return { paise: value.paise, direction: value.marker === 'dr' ? 'debit' : 'credit' }
    return type ? `“${clip(type)}” doesn’t say whether the money went out or came in.` : 'It doesn’t say whether the money went out or came in.'
  }
  if (value.marker) return { paise: value.paise, direction: value.marker === 'dr' ? 'debit' : 'credit' }
  const positive: Direction = a.negative === 'debit' ? 'credit' : 'debit'
  return { paise: value.paise, direction: value.negative ? a.negative : positive }
}

/** A reference column's value, when it can tell one payment from another (not "0" or "-"). */
function usableReference(text: string | null): string | null {
  if (!text) return null
  if (text.length > 40) return null
  if (!/[0-9a-z]/i.test(text) || /^0+$/.test(text.replace(/\W/g, ''))) return null
  return text
}

const clip = (s: string) => {
  const t = s.trim()
  return t.length > 24 ? `${t.slice(0, 23)}…` : t
}

/** Reads a statement's text: its layout (as given, or as recognised) and transactions. */
export function readStatement(
  text: string,
  today: string,
  layout?: StatementLayout,
): { table: CsvRow[]; layout: StatementLayout | null; read: StatementRead | null } {
  const table = statementTable(text)
  const found = layout ?? detectLayout(table)
  return { table, layout: found, read: found ? readRows(table, found, today) : null }
}

/**
 * The text of a file: UTF-8, or (when it isn't valid UTF-8, as some banks' downloads aren't)
 * Windows-1252.
 */
export async function fileText(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1252').decode(bytes)
  }
}

/** A short, stable signature of a header row: to remember how you matched its columns. */
export function headerSignature(header: readonly string[]): string {
  return header.map((c) => c.trim().toLowerCase().replace(/\s+/g, ' ')).join('|')
}
