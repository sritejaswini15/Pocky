/**
 * Reading a statement's dates and amounts, as Indian banks write them: 01/12/2026, 01-Dec-26,
 * 1 December 2026, 2026-12-01 (with or without a time); 1,23,456.78, ₹450, 450.00 Dr, (450.00).
 */

/** The order of a date's day, month and year when they're all numbers. */
export type DateOrder = 'dmy' | 'mdy' | 'ymd'

export const DATE_ORDERS: Record<DateOrder, string> = {
  dmy: 'Day first (31/12/2026)',
  mdy: 'Month first (12/31/2026)',
  ymd: 'Year first (2026-12-31)',
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

function monthOf(name: string): number | null {
  const n = name.toLowerCase()
  if (n.length < 3) return null
  const i = MONTHS.indexOf(n.slice(0, 3))
  if (i < 0) return null
  // The whole name, or its first three letters (Sept is September too).
  const full = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'][i]!
  return full.startsWith(n) || (i === 8 && n === 'sept') ? i + 1 : null
}

function fullYear(y: string): number {
  const n = Number(y)
  return y.length === 2 ? 2000 + n : n
}

function ymd(y: number, m: number, d: number): string | null {
  if (!(y >= 1900 && y <= 2999 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** A date's text without a time after it ("01/12/2026 10:22:31 AM", "2026-12-01T10:22:00Z"). */
function withoutTime(text: string): string {
  return text
    .trim()
    .replace(/[T\s]+\d{1,2}:\d{2}(:\d{2}(\.\d+)?)?\s*([AaPp]\.?[Mm]\.?)?\s*(Z|[+-]\d{2}:?\d{2}|IST)?$/, '')
    .trim()
}

const NUMERIC = /^(\d{1,4})[-/. ](\d{1,2})[-/. ](\d{1,4})$/
const DAY_MONTH = /^(\d{1,2})(?:st|nd|rd|th)?[-/ .,]*([A-Za-z]{3,9})\.?[-/ .,]*(\d{4}|\d{2})$/
const MONTH_DAY = /^([A-Za-z]{3,9})\.?[-/ .]*(\d{1,2})(?:st|nd|rd|th)?[-/ .,]+(\d{4}|\d{2})$/

/** A statement's date as YYYY-MM-DD, or null when it isn't a real date. */
export function readDate(text: string, order: DateOrder = 'dmy'): string | null {
  const t = withoutTime(text)
  if (!t) return null
  let m = NUMERIC.exec(t)
  if (m) {
    const [a, b, c] = [m[1]!, m[2]!, m[3]!]
    if (a.length === 4) return ymd(Number(a), Number(b), Number(c))
    if (c.length !== 2 && c.length !== 4) return null
    if (a.length > 2) return null
    return order === 'mdy' ? ymd(fullYear(c), Number(a), Number(b)) : ymd(fullYear(c), Number(b), Number(a))
  }
  m = DAY_MONTH.exec(t)
  if (m) {
    const month = monthOf(m[2]!)
    return month ? ymd(fullYear(m[3]!), month, Number(m[1])) : null
  }
  m = MONTH_DAY.exec(t)
  if (m) {
    const month = monthOf(m[1]!)
    return month ? ymd(fullYear(m[3]!), month, Number(m[2])) : null
  }
  return null
}

/**
 * The order a column's numeric dates are in: day first when a first number is over 12, month first
 * when a second one is, year first when they start with the year; otherwise day first, as Indian
 * banks write them.
 */
export function guessDateOrder(samples: readonly string[]): DateOrder {
  let dayFirst = false
  let monthFirst = false
  let yearFirst = 0
  let numeric = 0
  for (const s of samples) {
    const m = NUMERIC.exec(withoutTime(s))
    if (!m) continue
    numeric++
    if (m[1]!.length === 4) {
      yearFirst++
      continue
    }
    if (Number(m[1]) > 12) dayFirst = true
    if (Number(m[2]) > 12) monthFirst = true
  }
  if (numeric > 0 && yearFirst === numeric) return 'ymd'
  if (monthFirst && !dayFirst) return 'mdy'
  return 'dmy'
}

/** An amount as written: paise, its sign, and a Dr or Cr written with it. */
export type ReadAmount = { paise: number; negative: boolean; marker: 'dr' | 'cr' | null }

/**
 * Reads an amount: null when the cell is empty (or zero, or a dash: "nothing in this column"),
 * 'invalid' when it isn't an amount. Commas, ₹, Rs and INR are allowed; so are a minus sign,
 * brackets, and Dr or Cr before or after it. More than two decimal places only as zeros.
 */
export function readStatementAmount(text: string): ReadAmount | null | 'invalid' {
  let t = text.trim().replace(/ /g, ' ')
  if (t === '' || /^[-–—]+$/.test(t) || /^(nil|n\/?a)$/i.test(t)) return null
  let marker: ReadAmount['marker'] = null
  const mark = /^(dr|cr)\.?\s*|\s*\(?(dr|cr)\.?\)?$/i.exec(t)
  if (mark) {
    marker = (mark[1] ?? mark[2])!.toLowerCase() as 'dr' | 'cr'
    t = (t.slice(0, mark.index) + t.slice(mark.index + mark[0].length)).trim()
  }
  t = t.replace(/^(₹|rs\.?|inr)\s*/i, '').replace(/\s*(₹|rs\.?|inr)$/i, '').trim()
  let negative = false
  if (/^\(.*\)$/.test(t)) {
    negative = true
    t = t.slice(1, -1).trim()
  }
  if (/^[-−]/.test(t)) {
    negative = !negative
    t = t.slice(1).trim()
  } else if (t.startsWith('+')) {
    t = t.slice(1).trim()
  } else if (/[-−]$/.test(t)) {
    negative = !negative
    t = t.slice(0, -1).trim()
  }
  t = t.replace(/^(₹|rs\.?|inr)\s*/i, '')
  // Thousands separators: 1,23,456.78 (Indian) or 123,456.78.
  if (!/^\d{1,3}(,\d{2,3})*(\.\d+)?$|^\d+(\.\d+)?$|^\.\d+$/.test(t)) return 'invalid'
  t = t.replace(/,/g, '')
  const [whole = '0', fraction = ''] = t.split('.')
  if (fraction.length > 2 && !/^0+$/.test(fraction.slice(2))) return 'invalid'
  const paise = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2))
  if (!Number.isSafeInteger(paise)) return 'invalid'
  if (paise === 0) return null
  return { paise, negative, marker }
}

/** A cell's text on one line, without extra spaces; null when there's nothing in it. */
export function cleanCell(text: string | undefined, max: number): string | null {
  const t = (text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t) return null
  return [...t].length > max ? `${[...t].slice(0, max - 1).join('').trimEnd()}…` : t
}
