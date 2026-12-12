import { useId, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FieldError, inputClass, labelClass } from '../components/expenses/fields'
import { ArrowLeftIcon, UploadIcon } from '../components/icons'
import { chipLink, Facts, INBOX_PATH, pinkLink } from '../components/inbox/InboxParts'
import { PageHeader } from '../components/PageHeader'
import { ComingSoonBadge, EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice, cx } from '../components/ui'
import { inboxChanged, statementImportsSource } from '../data/inbox'
import { useSource } from '../data/source'
import { localDateInput } from '../lib/expenses'
import {
  deleteStatementImport,
  directionLabel,
  importFormatLabel,
  importStatement,
  importSummary,
  INBOX_SOURCES,
  linesText,
  type ImportResult,
  type StatementImport,
} from '../lib/inbox'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import type { CsvRow } from '../lib/statements/csv'
import { columnsOf, mapProblem, type AmountColumns, type ColumnMap, type Direction } from '../lib/statements/formats'
import {
  customLayout,
  detectLayout,
  fileText,
  headerSignature,
  IMPORT_MAX_ROWS,
  readRows,
  STATEMENT_MAX_BYTES,
  statementTable,
  type StatementLayout,
  type StatementRead,
  type StatementRow,
} from '../lib/statements/read'
import { DATE_ORDERS, type DateOrder } from '../lib/statements/values'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

/* Columns you matched by hand, remembered on this device by the header they were for, so the
   next statement from the same bank is read the same way. */
const LAYOUTS_KEY = 'pocky.statementLayouts'
type Remembered = { map: ColumnMap; dateOrder: DateOrder }

function rememberedLayouts(): Record<string, Remembered> {
  try {
    const raw = localStorage.getItem(LAYOUTS_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Remembered>) : {}
  } catch {
    return {}
  }
}

function remember(header: readonly string[], layout: StatementLayout) {
  try {
    const all = rememberedLayouts()
    all[headerSignature(header)] = { map: layout.map, dateOrder: layout.dateOrder }
    localStorage.setItem(LAYOUTS_KEY, JSON.stringify(all))
  } catch {
    // Only a convenience: without it the columns are matched again next time.
  }
}

function rememberedFor(table: readonly CsvRow[]): StatementLayout | null {
  const all = rememberedLayouts()
  for (let i = 0; i < Math.min(table.length, 40); i++) {
    const r = all[headerSignature(table[i]!.cells)]
    if (r && mapProblem(r.map, table[i]!.cells.length) === null) return customLayout(table, i, r.map, r.dateOrder)
  }
  return null
}

type Picked = { name: string; table: CsvRow[] }

/**
 * Import a bank statement (/app/inbox/import). The CSV file is read on this device, and nothing is
 * saved until you've checked the transactions, chosen which to import and confirmed it. Only those
 * rows are sent (never the file), into your inbox, where they wait to be classified.
 */
export function StatementImportPage() {
  usePageTitle('Import a bank statement')
  const { client } = useAuth()
  const toast = useToast()
  const imports = useSource(statementImportsSource)
  const today = localDateInput()
  const ids = { file: useId(), fileHint: useId(), fileError: useId(), account: useId(), accountError: useId(), consent: useId(), consentError: useId() }

  const [picked, setPicked] = useState<Picked | null>(null)
  const [fileError, setFileError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [layout, setLayout] = useState<StatementLayout | null>(null)
  const [matching, setMatching] = useState(false)
  const [read, setRead] = useState<StatementRead | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [account, setAccount] = useState('')
  const [consent, setConsent] = useState(false)
  const [errors, setErrors] = useState<{ consent?: string; account?: string; form?: string }>({})
  const [importing, setImporting] = useState(false)
  const [result, setResult] = useState<(ImportResult & { fileName: string }) | null>(null)
  const [removing, setRemoving] = useState<StatementImport | null>(null)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  function reset() {
    setPicked(null)
    setLayout(null)
    setMatching(false)
    setRead(null)
    setSelected(new Set())
    setConsent(false)
    setErrors({})
    setFileError(null)
    if (fileInput.current) fileInput.current.value = ''
  }

  function use(table: CsvRow[], next: StatementLayout) {
    const rows = readRows(table, next, today)
    setLayout(next)
    setRead(rows)
    setSelected(new Set(rows.rows.map((r) => r.line)))
    setMatching(false)
  }

  async function choose(file: File | undefined) {
    reset()
    setResult(null)
    if (!file) return
    const problem = fileProblem(file)
    if (problem) {
      setFileError(problem)
      return
    }
    setReading(true)
    try {
      const text = await fileText(file)
      if (text.includes('\u0000')) {
        setFileError('That isn’t a CSV file. Download the statement as CSV from your bank, then choose that file.')
        return
      }
      const table = statementTable(text)
      if (table.length < 2) {
        setFileError('There’s no table of transactions in that file. Check that it’s your bank’s CSV statement.')
        return
      }
      setPicked({ name: file.name, table })
      const found = rememberedFor(table) ?? detectLayout(table)
      if (found) use(table, found)
      else setMatching(true)
    } catch {
      setFileError('We couldn’t read that file. Try downloading the statement again.')
    } finally {
      setReading(false)
    }
  }

  const chosen = read ? read.rows.filter((r) => selected.has(r.line)) : []

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (importing || !picked || !layout || !read) return
    const next: typeof errors = {}
    const label = account.replace(/\s+/g, ' ').trim()
    if ([...label].length > 40) next.account = 'Keep it to 40 characters.'
    if (chosen.length === 0) next.form = 'Choose at least one transaction to import.'
    else if (chosen.length > IMPORT_MAX_ROWS) next.form = `Import up to ${IMPORT_MAX_ROWS.toLocaleString('en-IN')} transactions at a time: unselect some, and import them next.`
    if (!consent) next.consent = 'Tick this to confirm Pocky may save them.'
    setErrors(next)
    if (Object.keys(next).length) return
    const fileName = cleanFileName(picked.name)
    const key = JSON.stringify([fileName, layout, label, chosen.map((r) => r.line)])
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    setImporting(true)
    try {
      const done = await importStatement(client, lastAttempt.current.requestId, { fileName, formatId: layout.formatId, accountLabel: label || null, rows: chosen })
      inboxChanged()
      imports.refresh()
      reset()
      setAccount('')
      setResult({ ...done, fileName })
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : "We couldn't import the statement. Please try again." })
    } finally {
      setImporting(false)
    }
  }

  return (
    <>
      <Link to={INBOX_PATH} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Inbox
      </Link>
      <PageHeader kicker="Transactions" title="Import a bank statement" />
      <div className="grid max-w-3xl gap-[18px]">
        {result && <ImportDone result={result} onAnother={() => setResult(null)} />}

        {!result && (
          <SectionCard id="statement-file" title="Your statement" subtitle="A CSV file you downloaded from your bank’s website or app.">
            <div className="grid gap-3">
              <ul className="m-0 grid gap-1.5 pl-5 text-sm text-mute">
                <li>Pocky reads the file here, on your device. The file itself is never uploaded.</li>
                <li>Nothing is saved until you’ve checked the transactions and chosen to import them.</li>
                <li>Pocky never asks for your bank password, UPI PIN or OTPs.</li>
              </ul>
              <div className="grid gap-1.5">
                <label htmlFor={ids.file} className={labelClass}>
                  Choose a CSV file
                </label>
                <input
                  ref={fileInput}
                  id={ids.file}
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  onChange={(e) => void choose(e.target.files?.[0])}
                  disabled={reading || importing}
                  aria-describedby={[ids.fileHint, fileError ? ids.fileError : ''].filter(Boolean).join(' ')}
                  aria-invalid={!!fileError || undefined}
                  className="block w-full max-w-md text-sm file:mr-3 file:min-h-11 file:cursor-pointer file:rounded-xl file:border file:border-line file:bg-chip file:px-4 file:font-extrabold"
                />
                <p id={ids.fileHint} className="m-0 text-sm text-mute">
                  In your bank’s app or net banking, look for “Download statement” and pick CSV (some banks call it “Excel (CSV)”). Up to 2 MB.
                </p>
                <FieldError id={ids.fileError}>{fileError}</FieldError>
              </div>
              {reading && (
                <p role="status" className="m-0 text-sm font-bold">
                  Reading the statement…
                </p>
              )}
            </div>
          </SectionCard>
        )}

        {picked && matching && (
          <ColumnMatcher
            table={picked.table}
            initial={layout}
            recognised={layout !== null}
            onApply={(next) => {
              remember(picked.table[next.headerIndex]!.cells, next)
              use(picked.table, next)
            }}
            onCancel={layout ? () => setMatching(false) : undefined}
          />
        )}

        {picked && layout && read && !matching && (
          <form onSubmit={submit} noValidate aria-label="Import transactions" className="grid gap-[18px]">
            <SectionCard
              id="statement-read"
              title="What Pocky found"
              subtitle={`${picked.name}: read as “${importFormatLabel(layout.formatId)}”, header on line ${picked.table[layout.headerIndex]!.line}, dates ${DATE_ORDERS[layout.dateOrder].split(' (')[0]!.toLowerCase()}.`}
              action={
                <Button variant="plain" className="min-h-9 shrink-0 px-2 underline underline-offset-2" onClick={() => setMatching(true)}>
                  Change columns
                </Button>
              }
            >
              <ReadPreview read={read} selected={selected} onSelect={setSelected} />
            </SectionCard>

            {read.rows.length > 0 && (
              <SectionCard id="statement-save" title="Import">
                <div className="grid gap-4">
                  <div className="grid gap-1.5">
                    <label htmlFor={ids.account} className={labelClass}>
                      Which account is it? <span className="font-bold text-mute">(optional)</span>
                    </label>
                    <input
                      id={ids.account}
                      value={account}
                      onChange={(e) => setAccount(e.target.value)}
                      maxLength={40}
                      placeholder="HDFC savings"
                      autoComplete="off"
                      disabled={importing}
                      aria-invalid={!!errors.account || undefined}
                      aria-describedby={errors.account ? ids.accountError : undefined}
                      className={cx(inputClass, 'max-w-sm')}
                    />
                    <FieldError id={ids.accountError}>{errors.account}</FieldError>
                  </div>
                  <div className="grid gap-1.5">
                    <label htmlFor={ids.consent} className="flex items-start gap-2.5">
                      <input
                        id={ids.consent}
                        type="checkbox"
                        checked={consent}
                        onChange={(e) => setConsent(e.target.checked)}
                        disabled={importing}
                        aria-invalid={!!errors.consent || undefined}
                        aria-describedby={errors.consent ? ids.consentError : undefined}
                        className="mt-1 size-4 shrink-0"
                      />
                      <span>
                        Save the {chosen.length === 1 ? 'transaction' : `${chosen.length.toLocaleString('en-IN')} transactions`} I’ve chosen to my Pocky inbox.
                        Only I can see them, and I can remove them at any time.
                      </span>
                    </label>
                    <FieldError id={ids.consentError}>{errors.consent}</FieldError>
                  </div>
                  {errors.form && <Notice className="mb-0">{errors.form}</Notice>}
                  <div className="flex flex-wrap gap-2.5">
                    <Button type="submit" variant="pink" loading={importing}>
                      {importing ? 'Importing…' : `Import ${chosen.length === 1 ? '1 transaction' : `${chosen.length.toLocaleString('en-IN')} transactions`}`}
                    </Button>
                    <Button variant="plain" onClick={reset} disabled={importing}>
                      Choose another file
                    </Button>
                  </div>
                </div>
              </SectionCard>
            )}
          </form>
        )}

        <SectionCard id="statement-imports" title="Your imports" subtitle="Remove an import to take its transactions out of your inbox. Those you’ve classified stay.">
          {imports.status === 'loading' && <Skeleton className="h-16" />}
          {imports.status === 'error' && <SectionError message={imports.message} onRetry={imports.retry} />}
          {imports.status === 'ready' && imports.data.length === 0 && (
            <EmptyState emoji="📄" title="No statements imported yet" compact>
              Statements you import are listed here.
            </EmptyState>
          )}
          {imports.status === 'ready' && imports.data.length > 0 && (
            <ul className="m-0 grid list-none gap-2 p-0">
              {imports.data.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5">
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="font-extrabold break-all">{i.fileName}</span>
                    <Facts>
                      {[
                        <span key="d">Imported {formatLedgerDate(i.createdAt.slice(0, 10))}</span>,
                        i.accountLabel ? <span key="a">{i.accountLabel}</span> : null,
                        <span key="n">{i.added} added</span>,
                        i.skipped ? <span key="s">{i.skipped} already there</span> : null,
                        <span key="o">{i.open} to classify</span>,
                        i.classified ? <span key="c">{i.classified} classified</span> : null,
                        i.ignored ? <span key="i">{i.ignored} ignored</span> : null,
                      ]}
                    </Facts>
                  </span>
                  <Button variant="plain" className="min-h-9 px-2 text-badi" onClick={() => setRemoving(i)} aria-label={`Remove ${i.fileName}`}>
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <Sources />
      </div>

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.fileName ?? 'this import'}?`}
        description={
          removing
            ? `${removing.open + removing.ignored} of its transactions (to classify or ignored) are deleted from your inbox.${removing.classified ? ` The ${removing.classified} you’ve classified stay, with their expenses.` : ''}`
            : undefined
        }
        confirmLabel="Remove"
        busyLabel="Removing…"
        onConfirm={async () => {
          if (!removing) return
          const done = await deleteStatementImport(client, removing.id)
          toast.show(`${removing.fileName} removed: ${done.removed} ${done.removed === 1 ? 'transaction' : 'transactions'} taken out of your inbox`)
          setRemoving(null)
          imports.refresh()
          inboxChanged()
        }}
      />
    </>
  )
}

function fileProblem(file: File): string | null {
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    return 'PDF statements can’t be read yet. Download the statement as CSV instead (most banks offer it next to PDF).'
  }
  if (/\.(xlsx?|xlsm|ods|numbers)$/i.test(file.name)) {
    return 'Excel files can’t be read yet. Download the statement as CSV, or open this file and save it as CSV.'
  }
  if (file.size === 0) return 'That file is empty.'
  if (file.size > STATEMENT_MAX_BYTES) return 'That file is over 2 MB. Download a shorter period, like a month or a quarter.'
  return null
}

function cleanFileName(name: string): string {
  const t = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'statement.csv'
  return [...t].length > 120 ? [...t].slice(-120).join('').trim() : t
}

/* ---------- What was read ---------- */

const total = (rows: readonly StatementRow[], d: Direction) => rows.filter((r) => r.direction === d).reduce((s, r) => s + r.amountPaise, 0)

function ReadPreview({ read, selected, onSelect }: { read: StatementRead; selected: Set<number>; onSelect: (s: Set<number>) => void }) {
  const rows = read.rows
  const out = rows.filter((r) => r.direction === 'debit')
  const inn = rows.filter((r) => r.direction === 'credit')
  const toggle = (line: number) => {
    const next = new Set(selected)
    if (next.has(line)) next.delete(line)
    else next.add(line)
    onSelect(next)
  }
  return (
    <div className="grid gap-3">
      <p className="m-0" data-testid="read-summary">
        {rows.length === 0 ? (
          'No transactions in it that Pocky could read.'
        ) : (
          <>
            <span className="font-extrabold">
              {rows.length.toLocaleString('en-IN')} {rows.length === 1 ? 'transaction' : 'transactions'}
            </span>
            : {out.length} money out ({formatPaise(total(rows, 'debit'))}), {inn.length} money in ({formatPaise(total(rows, 'credit'))}).
          </>
        )}
      </p>
      {read.passedOver > 0 && (
        <p className="m-0 text-sm text-mute">
          {read.passedOver} {read.passedOver === 1 ? 'line isn’t a transaction' : 'lines aren’t transactions'} (headings, balances or totals), so{' '}
          {read.passedOver === 1 ? 'it was' : 'they were'} passed over.
        </p>
      )}
      {read.problems.length > 0 && (
        <details open className="rounded-xl bg-warn/60 p-3 text-sm text-warni" data-testid="read-problems">
          <summary className="cursor-pointer font-extrabold">
            {read.problems.length} {read.problems.length === 1 ? 'row couldn’t be read' : 'rows couldn’t be read'}, so {read.problems.length === 1 ? 'it isn’t' : 'they aren’t'}{' '}
            included
          </summary>
          <ul className="mt-2 mb-0 grid gap-1 pl-5">
            {read.problems.slice(0, 50).map((p) => (
              <li key={p.line}>
                Line {p.line}: {p.message}
              </li>
            ))}
            {read.problems.length > 50 && <li>and {read.problems.length - 50} more</li>}
          </ul>
          <p className="mt-2 mb-0">If many rows are wrong, try Change columns: the dates may be the other way round.</p>
        </details>
      )}
      {rows.length > 0 && (
        <>
          <div role="group" aria-label="Choose" className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-bold text-mute">
              {selected.size.toLocaleString('en-IN')} of {rows.length.toLocaleString('en-IN')} chosen:
            </span>
            <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" onClick={() => onSelect(new Set(rows.map((r) => r.line)))}>
              All
            </Button>
            {inn.length > 0 && out.length > 0 && (
              <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" onClick={() => onSelect(new Set(out.map((r) => r.line)))}>
                Money out only
              </Button>
            )}
            <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" onClick={() => onSelect(new Set())}>
              None
            </Button>
          </div>
          <ul className="m-0 grid max-h-[32rem] list-none gap-1.5 overflow-y-auto p-0 pr-1" aria-label="Transactions found">
            {rows.map((r) => (
              <li key={r.line}>
                <label className={cx('flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2', selected.has(r.line) ? 'border-line bg-bg' : 'border-dashed border-line opacity-70')}>
                  <input type="checkbox" checked={selected.has(r.line)} onChange={() => toggle(r.line)} className="mt-1 size-4 shrink-0" />
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex items-start justify-between gap-3">
                      <span className="min-w-0 font-extrabold break-words">{r.counterparty ?? r.description ?? 'No description'}</span>
                      <span className="shrink-0 font-extrabold tabular-nums">
                        <span className="sr-only">{directionLabel(r.direction)}: </span>
                        {r.direction === 'debit' ? '−' : '+'}
                        {formatPaise(r.amountPaise)}
                      </span>
                    </span>
                    <Facts>
                      {[
                        <time key="d" dateTime={r.date}>
                          {formatLedgerDate(r.date)}
                        </time>,
                        <span key="l">Line {r.line}</span>,
                        r.reference ? <span key="r">Ref {r.reference}</span> : null,
                      ]}
                    </Facts>
                    {r.description && r.description !== r.counterparty && <span className="text-[13px] break-all text-mute">{r.description}</span>}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

/* ---------- Matching columns by hand ---------- */

type AmountKind = AmountColumns['kind']
const AMOUNT_KINDS: [AmountKind, string][] = [
  ['split', 'Separate columns for money out and money in'],
  ['typed', 'One amount column, and a column saying Dr or Cr'],
  ['signed', 'One amount column, with a minus sign (or Dr/Cr) for one direction'],
]

const colName = (i: number) => {
  let n = i
  let s = ''
  do {
    s = String.fromCharCode(65 + (n % 26)) + s
    n = Math.floor(n / 26) - 1
  } while (n >= 0)
  return s
}

function ColumnMatcher({
  table,
  initial,
  recognised,
  onApply,
  onCancel,
}: {
  table: CsvRow[]
  initial: StatementLayout | null
  recognised: boolean
  onApply: (layout: StatementLayout) => void
  onCancel?: () => void
}) {
  const id = useId()
  const candidates = table.slice(0, 40)
  const guessHeader = initial?.headerIndex ?? Math.max(0, candidates.findIndex((r) => r.cells.filter((c) => c.trim()).length >= 3))
  const [headerIndex, setHeaderIndex] = useState(guessHeader)
  const header = table[headerIndex]?.cells ?? []
  const guess = initial && initial.headerIndex === headerIndex ? initial.map : guessMap(header)
  const [date, setDate] = useState<number>(guess.date)
  const [description, setDescription] = useState<number | null>(guess.description)
  const [counterparty, setCounterparty] = useState<number | null>(guess.counterparty)
  const [reference, setReference] = useState<number | null>(guess.reference)
  const [kind, setKind] = useState<AmountKind>(guess.amount.kind)
  const [first, setFirst] = useState<number>(guess.amount.kind === 'split' ? guess.amount.debit : guess.amount.amount)
  const [second, setSecond] = useState<number>(guess.amount.kind === 'split' ? guess.amount.credit : guess.amount.kind === 'typed' ? guess.amount.type : -1)
  const [negative, setNegative] = useState<Direction>(guess.amount.kind === 'signed' ? guess.amount.negative : 'debit')
  const [dateOrder, setDateOrder] = useState<DateOrder | null>(initial?.dateOrder ?? null)
  const [problem, setProblem] = useState<string | null>(null)

  function pickHeader(i: number) {
    setHeaderIndex(i)
    const g = guessMap(table[i]?.cells ?? [])
    setDate(g.date)
    setDescription(g.description)
    setCounterparty(g.counterparty)
    setReference(g.reference)
    setKind(g.amount.kind)
    setFirst(g.amount.kind === 'split' ? g.amount.debit : g.amount.amount)
    setSecond(g.amount.kind === 'split' ? g.amount.credit : g.amount.kind === 'typed' ? g.amount.type : -1)
    setProblem(null)
  }

  const sample = table[headerIndex + 1]?.cells ?? []
  const options = header.map((cell, i) => ({ value: i, label: `${colName(i)}: ${cell.trim() || '(no name)'}${sample[i]?.trim() ? `, e.g. ${sample[i]!.trim().slice(0, 24)}` : ''}` }))

  function apply(e: FormEvent) {
    e.preventDefault()
    const amount: AmountColumns =
      kind === 'split' ? { kind, debit: first, credit: second } : kind === 'typed' ? { kind, amount: first, type: second } : { kind, amount: first, negative }
    const map: ColumnMap = { date, description, counterparty, reference, amount }
    const wrong = mapProblem(map, header.length)
    if (wrong) {
      setProblem(wrong)
      return
    }
    onApply(customLayout(table, headerIndex, map, dateOrder ?? undefined))
  }

  const select = (label: string, value: number | null, onChange: (v: number | null) => void, optional: boolean) => {
    const selectId = `${id}-${label}`
    return (
      <div className="grid gap-1.5">
        <label htmlFor={selectId} className={labelClass}>
          {label} {optional && <span className="font-bold text-mute">(optional)</span>}
        </label>
        <select
          id={selectId}
          value={value ?? -1}
          onChange={(e) => onChange(Number(e.target.value) < 0 ? null : Number(e.target.value))}
          className={inputClass}
        >
          <option value={-1}>{optional ? 'None' : 'Pick a column'}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
    )
  }

  return (
    <SectionCard
      id="statement-columns"
      title="Match the columns"
      subtitle={
        recognised
          ? 'Say which column holds what. Pocky remembers it on this device for statements with the same columns.'
          : 'Pocky didn’t recognise this statement’s columns. Say which column holds what, once: Pocky remembers it on this device for statements with the same columns.'
      }
    >
      <form onSubmit={apply} noValidate aria-label="Match the columns" className="grid gap-4">
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-header`} className={labelClass}>
            The row with the column names
          </label>
          <select id={`${id}-header`} value={headerIndex} onChange={(e) => pickHeader(Number(e.target.value))} className={inputClass}>
            {candidates.map((r, i) => (
              <option key={r.line} value={i}>
                Line {r.line}: {r.cells.map((c) => c.trim()).filter(Boolean).slice(0, 5).join(' · ').slice(0, 80)}
              </option>
            ))}
          </select>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {select('Date', date < 0 ? null : date, (v) => setDate(v ?? -1), false)}
          {select('Description', description, setDescription, true)}
          {select('Merchant or recipient', counterparty, setCounterparty, true)}
          {select('Reference', reference, setReference, true)}
        </div>
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className={cx(labelClass, 'mb-1.5 p-0')}>How are the amounts shown?</legend>
          {AMOUNT_KINDS.map(([k, label]) => (
            <label key={k} className="flex items-start gap-2.5">
              <input type="radio" name={`${id}-kind`} checked={kind === k} onChange={() => setKind(k)} className="mt-1" />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {select(kind === 'split' ? 'Money out' : 'Amount', first < 0 ? null : first, (v) => setFirst(v ?? -1), false)}
          {kind !== 'signed' && select(kind === 'split' ? 'Money in' : 'Dr or Cr', second < 0 ? null : second, (v) => setSecond(v ?? -1), false)}
          {kind === 'signed' && (
            <fieldset className="m-0 grid gap-1.5 border-0 p-0">
              <legend className={cx(labelClass, 'mb-1.5 p-0')}>A minus sign means</legend>
              {(['debit', 'credit'] as const).map((d) => (
                <label key={d} className="flex items-center gap-2.5">
                  <input type="radio" name={`${id}-negative`} checked={negative === d} onChange={() => setNegative(d)} />
                  <span>{directionLabel(d)}</span>
                </label>
              ))}
            </fieldset>
          )}
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={`${id}-order`} className={labelClass}>
            Dates are written
          </label>
          <select
            id={`${id}-order`}
            value={dateOrder ?? 'auto'}
            onChange={(e) => setDateOrder(e.target.value === 'auto' ? null : (e.target.value as DateOrder))}
            className={cx(inputClass, 'max-w-sm')}
          >
            <option value="auto">Work it out from the dates</option>
            {(Object.keys(DATE_ORDERS) as DateOrder[]).map((o) => (
              <option key={o} value={o}>
                {DATE_ORDERS[o]}
              </option>
            ))}
          </select>
        </div>
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" variant="pink">
            Read it this way
          </Button>
          {onCancel && (
            <Button variant="plain" onClick={onCancel}>
              Cancel
            </Button>
          )}
        </div>
      </form>
    </SectionCard>
  )
}

/** Columns guessed from their names, for matching by hand. */
function guessMap(header: readonly string[]): ColumnMap {
  const c = columnsOf(header)
  const amount: AmountColumns =
    c.debit !== undefined && c.credit !== undefined
      ? { kind: 'split', debit: c.debit, credit: c.credit }
      : c.amount !== undefined && c.type !== undefined
        ? { kind: 'typed', amount: c.amount, type: c.type }
        : { kind: 'signed', amount: c.amount ?? c.debit ?? c.credit ?? -1, negative: 'debit' }
  return { date: c.date ?? c.valueDate ?? -1, description: c.description ?? null, counterparty: c.counterparty ?? null, reference: c.reference ?? null, amount }
}

/* ---------- Done ---------- */

function ImportDone({ result, onAnother }: { result: ImportResult & { fileName: string }; onAnother: () => void }) {
  return (
    <SectionCard id="statement-done" title="Imported" subtitle={result.fileName}>
      <div className="grid gap-3">
        <p className="m-0 font-bold" data-testid="import-summary" role="status">
          {importSummary(result)}
        </p>
        {result.skipped > 0 && (
          <p className="m-0 text-sm text-mute">
            Already in your inbox: {linesText(result.skippedLines)} of the statement (the same reference, amount and date as one you have).
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Link to={result.flagged ? `${INBOX_PATH}?show=duplicates` : INBOX_PATH} className={pinkLink}>
            {result.flagged ? 'Check the possible duplicates' : 'Classify them in your inbox'}
          </Link>
          <Button onClick={onAnother}>
            <UploadIcon className="size-4" /> Import another
          </Button>
        </div>
      </div>
    </SectionCard>
  )
}

/* ---------- Where transactions can come from ---------- */

function Sources() {
  return (
    <SectionCard id="inbox-sources" title="Ways to bring in transactions" subtitle="Always your choice: Pocky reads only what you give it.">
      <ul className="m-0 grid list-none gap-2 p-0">
        {INBOX_SOURCES.map((s) => (
          <li key={s.key} className="flex items-start gap-3 rounded-xl border border-line bg-bg px-3 py-2.5">
            <span className="grid flex-1 gap-0.5">
              <span className="flex flex-wrap items-center gap-2 font-extrabold">
                {s.label}
                {s.ready ? <span className="rounded-lg bg-good px-2 py-px text-[12px] font-extrabold text-goodi">Available</span> : <ComingSoonBadge />}
              </span>
              <span className="text-sm text-mute">{s.about}</span>
            </span>
            {s.key === 'manual' && (
              <Link to="/app/inbox/new" className={cx(chipLink, 'min-h-10 shrink-0')}>
                Add one
              </Link>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-3 mb-0 text-sm text-mute">
        Google Pay and other UPI apps don’t offer a public way for other apps to read your balance or payment history, so Pocky doesn’t try to connect
        to them. The same payments are in your bank statement.
      </p>
    </SectionCard>
  )
}
