/**
 * Reading CSV text (RFC 4180, as banks and spreadsheets write it): fields separated by commas
 * (or semicolons, tabs or pipes, whichever the file uses), quoted fields with doubled quotes and
 * line breaks inside them, CRLF or LF line ends, and a byte-order mark at the start.
 */

export type Delimiter = ',' | ';' | '\t' | '|'
export const DELIMITERS: readonly Delimiter[] = [',', ';', '\t', '|']

/** A row of cells, and the line of the file it starts on (from 1). */
export type CsvRow = { line: number; cells: string[] }

/**
 * The delimiter the file uses: the one that splits its first lines into the same number of cells
 * most consistently (outside quotes). Commas when nothing else does better.
 */
export function detectDelimiter(text: string): Delimiter {
  const lines = logicalLines(text).slice(0, 30)
  let best: Delimiter = ','
  let bestScore = 0
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => countOutsideQuotes(l, d)).filter((n) => n > 0)
    if (counts.length === 0) continue
    // The most common count, and how many lines have it: a table has the same on every row.
    const freq = new Map<number, number>()
    for (const n of counts) freq.set(n, (freq.get(n) ?? 0) + 1)
    const [mode, lines_] = [...freq].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!
    const score = lines_ * Math.min(mode, 12)
    if (score > bestScore) {
      best = d
      bestScore = score
    }
  }
  return best
}

/** The file's lines, with a line break inside quotes kept in its line. */
function logicalLines(text: string): string[] {
  const out: string[] = []
  let current = ''
  let quoted = false
  for (const ch of stripBom(text)) {
    if (ch === '"') quoted = !quoted
    if (!quoted && (ch === '\n' || ch === '\r')) {
      if (current.trim()) out.push(current)
      current = ''
      continue
    }
    current += ch
  }
  if (current.trim()) out.push(current)
  return out
}

function countOutsideQuotes(line: string, d: string): number {
  let n = 0
  let quoted = false
  for (const ch of line) {
    if (ch === '"') quoted = !quoted
    else if (!quoted && ch === d) n++
  }
  return n
}

const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/**
 * Splits CSV text into rows of cells, each with the line it starts on. Blank lines are left out;
 * cells are as written (not trimmed), without their quotes.
 */
export function parseCsv(text: string, delimiter: Delimiter = detectDelimiter(text)): CsvRow[] {
  const src = stripBom(text)
  const rows: CsvRow[] = []
  let cells: string[] = []
  let cell = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  // Whether the cell started with a quote (so a quote in the middle of a cell is just a character).
  let cellQuoted = false

  const endCell = () => {
    cells.push(cell)
    cell = ''
    cellQuoted = false
  }
  const endRow = () => {
    endCell()
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: rowLine, cells })
    cells = []
  }

  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        if (ch === '\n') line++
        else if (ch === '\r' && src[i + 1] !== '\n') line++
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.trim() === '' && !cellQuoted) {
      cell = ''
      quoted = true
      cellQuoted = true
    } else if (ch === delimiter) {
      endCell()
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      endRow()
      line++
      rowLine = line
    } else {
      cell += ch
    }
  }
  if (cell !== '' || cells.length > 0) endRow()
  return rows
}

/** Writes rows as CSV (quoting where needed): for tests, and for a file to download. */
export function toCsv(rows: readonly (readonly string[])[], delimiter: Delimiter = ','): string {
  const quote = (c: string) => (c.includes(delimiter) || /["\r\n]/.test(c) || /^\s|\s$/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)
  return rows.map((r) => r.map(quote).join(delimiter)).join('\r\n')
}
