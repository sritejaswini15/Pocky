/**
 * The transaction inbox's database functions (Phase 11), in memory, for the unit tests: the same
 * duplicate rules, statuses and links as supabase/migrations/20261229120000_transaction_inbox.sql.
 */
import { merchantKey } from './fake-money'
import type { FakePersonalExpense } from './fake-groups'

type DbError = { code?: string; message?: string }
type Result = { data: unknown; error: DbError | null }

export type FakeInboxRow = {
  id: string
  source: 'manual' | 'csv'
  import_id: string | null
  line: number | null
  occurred_on: string
  direction: 'debit' | 'credit'
  amount_paise: number
  counterparty: string | null
  description: string | null
  reference: string | null
  status: 'unclassified' | 'personal' | 'group' | 'ignored'
  ignored_reason: 'ignored' | 'duplicate' | null
  personal_expense_id: string | null
  expense_id: string | null
  possible_duplicate_of: string | null
  classified_at: string | null
  creation_request_id: string | null
  created_at: string
}

export type FakeImportRow = {
  id: string
  file_name: string
  format: string
  account_label: string | null
  row_count: number
  added_count: number
  skipped_count: number
  flagged_count: number
  skipped_lines: number[]
  consented_at: string
  creation_request_id: string
  created_at: string
}

/** A group expense as the inbox sees it. */
export type InboxGroupExpense = {
  id: string
  groupId: string
  groupName: string
  groupEmoji: string
  title: string
  category: string
  totalPaise: number
  date: string
  status: string
  createdBy: string
  /** Whether you paid it, and whether you're still in its group. */
  paidByMe: boolean
  inGroup: boolean
}

/** As private.inbox_reference_key: letters and digits, upper case, no leading zeros; null when it can't tell payments apart. */
export function referenceKey(reference: string | null): string | null {
  const k = (reference ?? '').replace(/[^a-z0-9]/gi, '').toUpperCase().replace(/^0+/, '')
  return /\d/.test(k) && k.length >= 6 && !/^(.)\1*$/.test(k) ? k : null
}

const dayNumber = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / 86_400_000
const gap = (a: string, b: string) => Math.abs(dayNumber(a) - dayNumber(b))
const clean = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() || null : null)
const fail = (code: string, message: string): Result => ({ data: null, error: { code, message } })

export function createFakeInbox(deps: {
  now: () => string
  newId: () => string
  today: () => string
  personalExpenses: () => FakePersonalExpense[]
  groupExpenses: () => InboxGroupExpense[]
  me: () => string
  savePersonalExpense: (args: Record<string, unknown>) => Result
  /** The personal expense saved for a request id, if any. */
  personalForRequest: (requestId: string) => string | undefined
}) {
  const rows: FakeInboxRow[] = []
  const imports: FakeImportRow[] = []
  let clock = 0
  // Strictly increasing times, so the newest is always told apart.
  const stamp = () => new Date(Date.parse(deps.now()) + clock++).toISOString()

  function problem(date: string | null, direction: unknown, amount: unknown, counterparty: string | null, description: string | null, reference: string | null): string | null {
    if (direction !== 'debit' && direction !== 'credit') return 'Say whether the money went out or came in.'
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 10_000_000_000) return 'The amount must be between ₹0.01 and ₹10,00,00,000.'
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '2000-01-01' || date > deps.today()) return 'Pick the date of the transaction (from 2000, and not in the future).'
    if (counterparty && [...counterparty].length > 80) return 'Keep who it was with to 80 characters.'
    if (description && [...description].length > 300) return 'Keep the description to 300 characters.'
    if (reference && [...reference].length > 40) return 'Keep the reference to 40 characters.'
    return null
  }

  /** As private.inbox_match. */
  function match(n: Pick<FakeInboxRow, 'source' | 'occurred_on' | 'direction' | 'amount_paise' | 'counterparty' | 'description' | 'reference'>) {
    const ref = referenceKey(n.reference)
    const key = merchantKey(n.counterparty ?? n.description)
    const near = rows.filter((t) => t.direction === n.direction && t.amount_paise === n.amount_paise && gap(t.occurred_on, n.occurred_on) <= 3)
    const same = ref ? near.filter((t) => referenceKey(t.reference) === ref).sort((a, b) => gap(a.occurred_on, n.occurred_on) - gap(b.occurred_on, n.occurred_on))[0] : undefined
    if (same) return { kind: 'same' as const, id: same.id }
    const possible = near
      .filter((t) => !(referenceKey(t.reference) && ref))
      .filter((t) => (t.occurred_on === n.occurred_on && key !== null && merchantKey(t.counterparty ?? t.description) === key) || (gap(t.occurred_on, n.occurred_on) <= 1 && t.source !== n.source))
      .sort(
        (a, b) =>
          Number(a.ignored_reason === 'duplicate') - Number(b.ignored_reason === 'duplicate') ||
          gap(a.occurred_on, n.occurred_on) - gap(b.occurred_on, n.occurred_on) ||
          Number(merchantKey(b.counterparty ?? b.description) === key) - Number(merchantKey(a.counterparty ?? a.description) === key) ||
          a.created_at.localeCompare(b.created_at),
      )[0]
    return possible ? { kind: 'possible' as const, id: possible.id } : null
  }

  function recordedFor(t: FakeInboxRow) {
    if (t.status !== 'unclassified' || t.direction !== 'debit') return []
    const linked = (field: 'personal_expense_id' | 'expense_id', id: string) => rows.some((x) => x[field] === id)
    const personal = deps
      .personalExpenses()
      .filter((e) => e.status === 'recorded' && e.amount_paise === t.amount_paise && gap(e.expense_date, t.occurred_on) <= 3 && !linked('personal_expense_id', e.id))
      .map((e) => ({ j: { kind: 'personal', id: e.id, title: e.title, category: e.category, amount_paise: e.amount_paise, date: e.expense_date }, gap: gap(e.expense_date, t.occurred_on), at: e.created_at }))
    const group = deps
      .groupExpenses()
      .filter((e) => e.paidByMe && e.inGroup && e.totalPaise === t.amount_paise && gap(e.date, t.occurred_on) <= 3 && !linked('expense_id', e.id))
      .map((e) => ({
        j: { kind: 'group', id: e.id, title: e.title, category: e.category, amount_paise: e.totalPaise, date: e.date, group_id: e.groupId, group_name: e.groupName, group_emoji: e.groupEmoji },
        gap: gap(e.date, t.occurred_on),
        at: '',
      }))
    return [...personal, ...group].sort((a, b) => a.gap - b.gap).slice(0, 3).map((c) => c.j)
  }

  function json(t: FakeInboxRow, candidates: boolean) {
    const imp = imports.find((i) => i.id === t.import_id)
    const d = rows.find((x) => x.id === t.possible_duplicate_of)
    const dImp = d ? imports.find((i) => i.id === d.import_id) : undefined
    const pe = deps.personalExpenses().find((e) => e.id === t.personal_expense_id)
    const ge = deps.groupExpenses().find((e) => e.id === t.expense_id)
    return {
      id: t.id,
      source: t.source,
      import: imp ? { id: imp.id, file_name: imp.file_name, account_label: imp.account_label } : null,
      line: t.line,
      date: t.occurred_on,
      direction: t.direction,
      amount_paise: t.amount_paise,
      counterparty: t.counterparty,
      description: t.description,
      reference: t.reference,
      status: t.status,
      ignored_reason: t.ignored_reason,
      classified_at: t.classified_at,
      created_at: t.created_at,
      duplicate_of: d
        ? {
            id: d.id,
            source: d.source,
            file_name: dImp?.file_name ?? null,
            account_label: dImp?.account_label ?? null,
            date: d.occurred_on,
            direction: d.direction,
            amount_paise: d.amount_paise,
            counterparty: d.counterparty,
            description: d.description,
            reference: d.reference,
            status: d.status,
            ignored_reason: d.ignored_reason,
          }
        : null,
      personal_expense: pe ? { id: pe.id, title: pe.title, category: pe.category, amount_paise: pe.amount_paise, date: pe.expense_date, status: pe.status } : null,
      group_expense: ge
        ? { id: ge.id, title: ge.title, category: ge.category, amount_paise: ge.totalPaise, date: ge.date, status: ge.status, group_id: ge.groupId, group_name: ge.groupName, group_emoji: ge.groupEmoji }
        : null,
      recorded: candidates ? recordedFor(t) : [],
    }
  }

  const newest = (a: FakeInboxRow, b: FakeInboxRow) =>
    b.occurred_on.localeCompare(a.occurred_on) || b.created_at.localeCompare(a.created_at) || (b.line ?? 0) - (a.line ?? 0) || a.id.localeCompare(b.id)

  function insert(row: Omit<FakeInboxRow, 'id' | 'status' | 'ignored_reason' | 'personal_expense_id' | 'expense_id' | 'classified_at' | 'created_at'>) {
    const full: FakeInboxRow = { id: deps.newId(), status: 'unclassified', ignored_reason: null, personal_expense_id: null, expense_id: null, classified_at: null, created_at: stamp(), ...row }
    rows.push(full)
    return full
  }

  const mine = (id: unknown) => rows.find((t) => t.id === id)

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    add_inbox_transaction: (a) => {
      const repeat = rows.find((t) => t.creation_request_id === a.p_request_id)
      if (repeat) return { data: { id: repeat.id, possible_duplicate_of: repeat.possible_duplicate_of }, error: null }
      const counterparty = clean(a.p_counterparty)
      if (!counterparty) return fail('22023', 'Say who it was paid to or received from.')
      const reference = clean(a.p_reference)
      const description = clean(a.p_description)
      const wrong = problem(a.p_occurred_on as string, a.p_direction, a.p_amount_paise, counterparty, description, reference)
      if (wrong) return fail('22023', wrong)
      const base = {
        source: 'manual' as const,
        occurred_on: a.p_occurred_on as string,
        direction: a.p_direction as FakeInboxRow['direction'],
        amount_paise: a.p_amount_paise as number,
        counterparty,
        description,
        reference,
      }
      const m = match(base)
      if (m?.kind === 'same') return fail('PKY37', 'This transaction is already in your inbox: one with the same reference, amount and date.')
      const row = insert({ ...base, import_id: null, line: null, possible_duplicate_of: m?.id ?? null, creation_request_id: a.p_request_id as string })
      return { data: { id: row.id, possible_duplicate_of: row.possible_duplicate_of }, error: null }
    },
    import_statement: (a) => {
      const repeat = imports.find((i) => i.creation_request_id === a.p_request_id)
      if (repeat) {
        return { data: { import_id: repeat.id, added: repeat.added_count, skipped: repeat.skipped_count, flagged: repeat.flagged_count, skipped_lines: repeat.skipped_lines }, error: null }
      }
      if (a.p_consent !== true) return fail('22023', 'Confirm that Pocky may save these transactions to your inbox.')
      const file = clean(a.p_file_name)
      if (!file || [...file].length > 120) return fail('22023', 'The file’s name must be up to 120 characters.')
      if (typeof a.p_format !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(a.p_format)) return fail('22023', 'That isn’t a statement format Pocky knows.')
      const list = a.p_rows as Record<string, unknown>[]
      if (!Array.isArray(list) || list.length === 0) return fail('22023', 'Choose at least one transaction to import.')
      if (list.length > 2000) return fail('22023', 'Import up to 2,000 transactions at a time.')
      for (const r of list) {
        const wrong = problem(r.date as string, r.direction, r.amount_paise, clean(r.counterparty), clean(r.description), clean(r.reference))
        if (wrong) return fail('22023', `Line ${String(r.line)}: ${wrong}`)
      }
      const imp: FakeImportRow = {
        id: deps.newId(),
        file_name: file,
        format: a.p_format,
        account_label: clean(a.p_account_label),
        row_count: list.length,
        added_count: 0,
        skipped_count: 0,
        flagged_count: 0,
        skipped_lines: [],
        consented_at: deps.now(),
        creation_request_id: a.p_request_id as string,
        created_at: stamp(),
      }
      imports.push(imp)
      for (const r of list) {
        const base = {
          source: 'csv' as const,
          occurred_on: r.date as string,
          direction: r.direction as FakeInboxRow['direction'],
          amount_paise: r.amount_paise as number,
          counterparty: clean(r.counterparty),
          description: clean(r.description),
          reference: clean(r.reference),
        }
        const m = match(base)
        if (m?.kind === 'same') {
          imp.skipped_lines.push(r.line as number)
          continue
        }
        insert({ ...base, import_id: imp.id, line: r.line as number, possible_duplicate_of: m?.id ?? null, creation_request_id: null })
        imp.added_count++
        if (m) imp.flagged_count++
      }
      imp.skipped_count = imp.skipped_lines.length
      return { data: { import_id: imp.id, added: imp.added_count, skipped: imp.skipped_count, flagged: imp.flagged_count, skipped_lines: imp.skipped_lines }, error: null }
    },
    classify_inbox_transactions: (a) => {
      const action = a.p_action as string
      if (!['ignore', 'duplicate', 'keep', 'restore'].includes(action)) return fail('22023', 'That isn’t something Pocky can do with a transaction.')
      const ids = [...new Set((a.p_ids as string[]) ?? [])]
      if (ids.length === 0) return fail('22023', 'Choose at least one transaction.')
      const list = ids.map(mine)
      if (list.some((t) => !t)) return fail('42501', 'You can only sort your own transactions.')
      const ts = list as FakeInboxRow[]
      const blocked = ts.some((t) =>
        action === 'restore'
          ? t.status !== 'ignored' && t.status !== 'unclassified'
          : t.status !== 'unclassified' && !(action === 'ignore' && t.ignored_reason === 'ignored') && !(action === 'duplicate' && t.ignored_reason === 'duplicate'),
      )
      if (blocked) return fail('PKY38', 'Some of these transactions were classified meanwhile. Look at your inbox again.')
      let changed = 0
      for (const t of ts) {
        if ((action === 'ignore' || action === 'duplicate') && t.status === 'unclassified') {
          Object.assign(t, { status: 'ignored', ignored_reason: action === 'ignore' ? 'ignored' : 'duplicate', classified_at: deps.now() })
          changed++
        } else if (action === 'keep' && t.status === 'unclassified' && t.possible_duplicate_of) {
          t.possible_duplicate_of = null
          changed++
        } else if (action === 'restore' && t.status === 'ignored') {
          Object.assign(t, { status: 'unclassified', ignored_reason: null, possible_duplicate_of: null, classified_at: null })
          changed++
        }
      }
      return { data: changed, error: null }
    },
    link_inbox_transaction: (a) => {
      const t = mine(a.p_transaction_id)
      if (!t) return fail('42501', 'You can only sort your own transactions.')
      const kind = a.p_kind
      const expenseId = a.p_expense_id as string
      if (kind !== 'personal' && kind !== 'group') return fail('22023', 'A transaction can be a personal or a group expense.')
      if ((kind === 'personal' && t.personal_expense_id === expenseId) || (kind === 'group' && t.status === 'group' && t.expense_id === expenseId)) return { data: null, error: null }
      if (t.status !== 'unclassified') return fail('PKY38', 'This transaction has already been classified. Look at your inbox again.')
      if (t.direction !== 'debit') return fail('22023', 'Money you received can’t be an expense.')
      if (kind === 'personal') {
        if (!deps.personalExpenses().some((e) => e.id === expenseId && e.status === 'recorded')) return fail('42501', 'You can only link one of your own expenses.')
        if (rows.some((x) => x.personal_expense_id === expenseId)) return fail('PKY39', 'That expense is already linked to another transaction.')
        Object.assign(t, { status: 'personal', personal_expense_id: expenseId, possible_duplicate_of: null, classified_at: deps.now() })
      } else {
        const e = deps.groupExpenses().find((x) => x.id === expenseId)
        if (!e || !e.inGroup || !(e.createdBy === deps.me() || e.paidByMe)) return fail('42501', 'You can only link a group expense you added or paid, in a group you’re in.')
        if (rows.some((x) => x.expense_id === expenseId)) return fail('PKY39', 'That expense is already linked to another transaction.')
        Object.assign(t, { status: 'group', expense_id: expenseId, possible_duplicate_of: null, classified_at: deps.now() })
      }
      return { data: null, error: null }
    },
    unlink_inbox_transaction: (a) => {
      const t = mine(a.p_transaction_id)
      if (!t) return fail('42501', 'You can only sort your own transactions.')
      if (t.status === 'unclassified') return { data: null, error: null }
      if (t.status === 'ignored') return fail('PKY38', 'This transaction is ignored, not classified. Bring it back instead.')
      Object.assign(t, { status: 'unclassified', personal_expense_id: null, expense_id: null, classified_at: null })
      return { data: null, error: null }
    },
    save_personal_expense_from_inbox: (a) => {
      const t = mine(a.p_transaction_id)
      if (!t) return fail('42501', 'You can only sort your own transactions.')
      const { p_transaction_id: _t, ...args } = a
      const replay = deps.personalForRequest(a.p_request_id as string)
      if (replay && t.personal_expense_id === replay) return deps.savePersonalExpense({ ...args, p_expense_id: null, p_base_version: null })
      if (t.status !== 'unclassified') return fail('PKY38', 'This transaction has already been classified. Look at your inbox again.')
      if (t.direction !== 'debit') return fail('22023', 'Money you received can’t be an expense.')
      const saved = deps.savePersonalExpense({ ...args, p_expense_id: null, p_base_version: null })
      if (saved.error) return saved
      const id = (saved.data as { id: string }).id
      Object.assign(t, { status: 'personal', personal_expense_id: id, possible_duplicate_of: null, classified_at: deps.now() })
      return saved
    },
    delete_inbox_transaction: (a) => {
      const t = mine(a.p_transaction_id)
      if (!t) return { data: null, error: null }
      if (t.source !== 'manual') return fail('PKY38', 'Only a transaction you added yourself can be deleted. Ignore this one instead.')
      if (t.status !== 'unclassified' && t.status !== 'ignored') return fail('PKY38', 'This transaction has been classified. Move it back to your inbox first.')
      rows.splice(rows.indexOf(t), 1)
      for (const x of rows) if (x.possible_duplicate_of === t.id) x.possible_duplicate_of = null
      return { data: null, error: null }
    },
    delete_statement_import: (a) => {
      const imp = imports.find((i) => i.id === a.p_import_id)
      if (!imp) return fail('42501', 'You can only remove your own imports.')
      const gone = rows.filter((t) => t.import_id === imp.id && (t.status === 'unclassified' || t.status === 'ignored'))
      for (const t of gone) rows.splice(rows.indexOf(t), 1)
      for (const x of rows) if (gone.some((g) => g.id === x.possible_duplicate_of)) x.possible_duplicate_of = null
      const kept = rows.filter((t) => t.import_id === imp.id)
      for (const t of kept) t.import_id = null
      imports.splice(imports.indexOf(imp), 1)
      return { data: { removed: gone.length, kept: kept.length }, error: null }
    },
    get_inbox: (a) => {
      const view = (a.p_view as string) ?? 'open'
      const limit = (a.p_limit as number) ?? 200
      if (!['open', 'duplicates', 'done', 'ignored'].includes(view)) return fail('22023', 'That isn’t a part of your inbox.')
      const picked = rows
        .filter((t) =>
          view === 'open'
            ? t.status === 'unclassified'
            : view === 'duplicates'
              ? t.status === 'unclassified' && t.possible_duplicate_of !== null
              : view === 'done'
                ? t.status === 'personal' || t.status === 'group'
                : t.status === 'ignored',
        )
        .sort(newest)
      return {
        data: {
          counts: {
            open: rows.filter((t) => t.status === 'unclassified').length,
            duplicates: rows.filter((t) => t.status === 'unclassified' && t.possible_duplicate_of !== null).length,
            done: rows.filter((t) => t.status === 'personal' || t.status === 'group').length,
            ignored: rows.filter((t) => t.status === 'ignored').length,
          },
          transactions: picked.slice(0, limit).map((t) => json(t, view === 'open' || view === 'duplicates')),
          has_more: picked.length > limit,
        },
        error: null,
      }
    },
    get_inbox_transaction: (a) => {
      const t = mine(a.p_transaction_id)
      return { data: t ? json(t, true) : null, error: null }
    },
    get_statement_imports: () => ({
      data: [...imports]
        .sort((x, y) => y.created_at.localeCompare(x.created_at))
        .map((i) => ({
          id: i.id,
          file_name: i.file_name,
          format: i.format,
          account_label: i.account_label,
          created_at: i.created_at,
          consented_at: i.consented_at,
          row_count: i.row_count,
          added: i.added_count,
          skipped: i.skipped_count,
          flagged: i.flagged_count,
          skipped_lines: i.skipped_lines,
          open: rows.filter((t) => t.import_id === i.id && t.status === 'unclassified').length,
          classified: rows.filter((t) => t.import_id === i.id && (t.status === 'personal' || t.status === 'group')).length,
          ignored: rows.filter((t) => t.import_id === i.id && t.status === 'ignored').length,
        })),
      error: null,
    }),
  }

  return {
    handlers,
    get rows() {
      return rows
    },
    get imports() {
      return imports
    },
    /** A transaction already in the inbox (typed in, unless an import is given). */
    seed(seed: Partial<FakeInboxRow> & Pick<FakeInboxRow, 'occurred_on' | 'amount_paise'>): FakeInboxRow {
      return insert({
        source: 'manual',
        import_id: null,
        line: null,
        direction: 'debit',
        counterparty: null,
        description: null,
        reference: null,
        possible_duplicate_of: null,
        creation_request_id: deps.newId(),
        ...seed,
      })
    },
  }
}

export type FakeInbox = ReturnType<typeof createFakeInbox>
