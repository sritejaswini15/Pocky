import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FieldError, inputClass, labelClass, MoneyInput } from '../components/expenses/fields'
import { ArrowLeftIcon, PlusIcon, TrashIcon, UploadIcon } from '../components/icons'
import {
  chipLink,
  duplicateLine,
  groupFromTransaction,
  IMPORT_PATH,
  INBOX_PATH,
  NEW_TRANSACTION_PATH,
  personalFromTransaction,
  pinkLink,
  StatusPill,
  TransactionSummary,
} from '../components/inbox/InboxParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice, cx } from '../components/ui'
import { inboxChanged, inboxSource } from '../data/inbox'
import { useSource } from '../data/source'
import { EARLIEST_EXPENSE_DATE, localDateInput } from '../lib/expenses'
import {
  addInboxTransaction,
  classifyInboxTransactions,
  deleteInboxTransaction,
  INBOX_VIEWS,
  linkInboxTransaction,
  newManualTransactionDraft,
  transactionName,
  unlinkInboxTransaction,
  validateManualTransaction,
  type Inbox,
  type InboxAction,
  type InboxCounts,
  type InboxTransaction,
  type InboxView,
  type ManualTransactionDraft,
  type ManualTransactionErrors,
  type RecordedMatch,
} from '../lib/inbox'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'

const PAGE = 200
const VIEW_KEYS = Object.keys(INBOX_VIEWS) as InboxView[]
const isView = (v: string | null): v is InboxView => !!v && (VIEW_KEYS as string[]).includes(v)

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

/**
 * The transaction inbox (/app/inbox): bank transactions you typed in or imported, waiting to be
 * classified. Each can become a personal expense, part of a group expense, or be ignored; a
 * possible duplicate is shown beside the one it may repeat, for you to decide. ?show= picks the
 * view: open (to classify), duplicates, done (classified) or ignored.
 */
export function InboxPage() {
  usePageTitle('Inbox')
  const [params, setParams] = useSearchParams()
  const shown = params.get('show')
  const view: InboxView = isView(shown) ? shown : 'open'
  const [limit, setLimit] = useState(PAGE)
  const source = useMemo(() => inboxSource(view, limit), [view, limit])
  const inbox = useSource(source)
  // The last counts seen, so the view buttons don't blank while another view loads.
  const [counts, setCounts] = useState<InboxCounts | null>(null)
  if (inbox.status === 'ready' && inbox.data.counts !== counts) setCounts(inbox.data.counts)

  const choose = (next: InboxView) => {
    setLimit(PAGE)
    setParams(next === 'open' ? {} : { show: next }, { replace: true })
  }
  const changed = () => {
    inbox.refresh()
    inboxChanged()
  }

  return (
    <>
      <PageHeader
        kicker="Transactions"
        title="Inbox"
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to={IMPORT_PATH} className={pinkLink}>
              <UploadIcon className="size-5" /> Upload a statement
            </Link>
            <Link to={NEW_TRANSACTION_PATH} className={chipLink}>
              <PlusIcon className="size-4" /> Add a transaction
            </Link>
          </div>
        }
      >
        <p className="mt-1.5 mb-0 max-w-xl text-mute">
          Payments you've typed in or imported from a bank statement. Nothing here counts as spending until you classify it.
        </p>
      </PageHeader>

      <div className="grid gap-[18px]">
        <ViewPicker view={view} counts={counts} onChoose={choose} />
        <SectionCard id="inbox-list" title={INBOX_VIEWS[view]} subtitle={SUBTITLES[view]}>
          {inbox.status === 'loading' && (
            <div aria-busy="true" className="grid gap-2">
              <span role="status" className="sr-only">
                Loading your inbox
              </span>
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          )}
          {inbox.status === 'error' && <SectionError message={inbox.message} onRetry={inbox.retry} />}
          {inbox.status === 'ready' && (
            <InboxList inbox={inbox.data} view={view} onChanged={changed} onMore={() => setLimit((n) => Math.min(n + PAGE, 2000))} />
          )}
        </SectionCard>
        <SafetyNote />
      </div>
    </>
  )
}

const SUBTITLES: Record<InboxView, string> = {
  open: 'Classify each payment: it becomes a personal expense or part of a group expense. Ignore anything that isn’t spending, like a transfer to yourself.',
  duplicates: 'These may repeat a transaction you already have. Uncertain matches are never dropped: you decide.',
  done: 'Payments that are now expenses. Each one counts once, as its expense.',
  ignored: 'Left out of your spending, budgets and insights.',
}

function ViewPicker({ view, counts, onChoose }: { view: InboxView; counts: InboxCounts | null; onChoose: (v: InboxView) => void }) {
  const views = VIEW_KEYS.filter((v) => v !== 'duplicates' || view === 'duplicates' || (counts?.duplicates ?? 0) > 0)
  return (
    <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
      {views.map((v) => {
        const n = counts ? (v === 'open' ? counts.open : v === 'duplicates' ? counts.duplicates : v === 'done' ? counts.done : counts.ignored) : null
        return (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => onChoose(v)}
            className={cx(
              'inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3.5 text-sm font-extrabold',
              view === v ? 'border-transparent bg-ink text-bg' : 'border-line bg-panel hover:bg-chip',
            )}
          >
            {INBOX_VIEWS[v]}
            {n !== null && <span className={cx('tabular-nums', view === v ? 'opacity-80' : 'text-mute')}>{n}</span>}
          </button>
        )
      })}
    </div>
  )
}

function SafetyNote() {
  return (
    <p className="m-0 max-w-2xl text-sm text-mute">
      Pocky never asks for your bank password, UPI PIN or OTPs, and doesn’t read your messages. Transactions arrive only when you type them in or choose
      to import a statement you downloaded. Only you can see your inbox.
    </p>
  )
}

/* ---------- The list ---------- */

function InboxList({ inbox, view, onChanged, onMore }: { inbox: Inbox; view: InboxView; onChanged: () => void; onMore: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const list = inbox.transactions
  const [bulk, setBulk] = useState<{ action: InboxAction; ids: string[] } | null>(null)

  if (list.length === 0) return <EmptyView view={view} counts={inbox.counts} />

  const flagged = list.filter((t) => t.status === 'unclassified' && t.duplicateOf)
  const moneyIn = list.filter((t) => t.status === 'unclassified' && t.direction === 'credit')

  return (
    <div className="grid gap-3">
      {view === 'duplicates' && flagged.length > 1 && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setBulk({ action: 'duplicate', ids: flagged.map((t) => t.id) })}>Mark all {flagged.length} as duplicates</Button>
        </div>
      )}
      {view === 'open' && moneyIn.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-mute">
          <span>Money you received isn’t spending.</span>
          <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" onClick={() => setBulk({ action: 'ignore', ids: moneyIn.map((t) => t.id) })}>
            Ignore the {moneyIn.length} money-in transactions shown
          </Button>
        </div>
      )}
      <ul className="m-0 grid list-none gap-3 p-0" aria-label={INBOX_VIEWS[view]}>
        {list.map((t) => (
          <li key={t.id}>
            <TransactionCard t={t} onChanged={onChanged} />
          </li>
        ))}
      </ul>
      {inbox.hasMore && (
        <div>
          <Button onClick={onMore}>Show more</Button>
        </div>
      )}
      <ConfirmDialog
        open={bulk !== null}
        onClose={() => setBulk(null)}
        tone="pink"
        title={bulk?.action === 'duplicate' ? `Mark ${bulk.ids.length} transactions as duplicates?` : `Ignore ${bulk?.ids.length ?? 0} money-in transactions?`}
        description={
          bulk?.action === 'duplicate'
            ? 'They’re ignored as duplicates, so they never count. You can bring any of them back from Ignored.'
            : 'They’re left out of everything. You can bring any of them back from Ignored.'
        }
        confirmLabel={bulk?.action === 'duplicate' ? 'Mark as duplicates' : 'Ignore them'}
        busyLabel="Saving…"
        onConfirm={async () => {
          if (!bulk) return
          const n = await classifyInboxTransactions(client, bulk.ids, bulk.action)
          toast.show(bulk.action === 'duplicate' ? `${n} marked as duplicates` : `${n} ignored`)
          setBulk(null)
          onChanged()
        }}
      />
    </div>
  )
}

function EmptyView({ view, counts }: { view: InboxView; counts: InboxCounts }) {
  const nothingAtAll = counts.open + counts.done + counts.ignored === 0
  if (view === 'open' && nothingAtAll) {
    return (
      <EmptyState
        emoji="📥"
        title="Your inbox is empty"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link to={IMPORT_PATH} className={pinkLink}>
              Upload a statement
            </Link>
            <Link to={NEW_TRANSACTION_PATH} className={chipLink}>
              Add a transaction
            </Link>
          </div>
        }
      >
        Download a CSV statement from your bank and upload it here, or type a payment in. Then sort each one into your personal or group expenses.
      </EmptyState>
    )
  }
  const copy: Record<InboxView, [string, string, string]> = {
    open: ['✅', 'All sorted', 'Nothing left to classify. Upload your next statement when you’re ready.'],
    duplicates: ['🔍', 'No possible duplicates', 'Nothing in your inbox looks like a transaction you already have.'],
    done: ['🗂️', 'Nothing classified yet', 'Payments you turn into expenses show here.'],
    ignored: ['🙈', 'Nothing ignored', 'Transactions you ignore, and duplicates, show here.'],
  }
  const [emoji, title, text] = copy[view]
  return (
    <EmptyState emoji={emoji} title={title}>
      {text}
    </EmptyState>
  )
}

/* ---------- One transaction ---------- */

function TransactionCard({ t, onChanged }: { t: InboxTransaction; onChanged: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'unlink' | 'delete' | null>(null)
  const name = transactionName(t)

  async function run(key: string, work: () => Promise<unknown>, done: string) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      await work()
      toast.show(done)
      onChanged()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That didn’t work. Please try again.')
    } finally {
      setBusy(null)
    }
  }
  const classify = (action: InboxAction, done: string) => run(action, () => classifyInboxTransactions(client, [t.id], action), done)
  const link = (r: RecordedMatch) =>
    run(`link:${r.id}`, () => linkInboxTransaction(client, t.id, r.kind, r.id), `${name} is linked to “${r.title}”`)

  const open = t.status === 'unclassified'
  const labelId = useId()

  return (
    <article aria-labelledby={labelId} className="rounded-xl border border-line bg-bg p-3">
      <div id={labelId} className="sr-only">
        {name}, {formatPaise(t.amountPaise)}, {formatLedgerDate(t.date)}
      </div>
      <TransactionSummary t={t}>
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusPill t={t} />
          {t.personalExpense && (
            <Link to={`/app/expenses/personal/${t.personalExpense.id}/edit`} className="text-[13px] font-extrabold underline underline-offset-2">
              {t.personalExpense.title}
              {t.personalExpense.status === 'deleted' ? ' (deleted)' : ''}
            </Link>
          )}
          {t.status === 'group' &&
            (t.groupExpense ? (
              <Link to={`/app/groups/${t.groupExpense.groupId}/expenses/${t.groupExpense.id}`} className="text-[13px] font-extrabold underline underline-offset-2">
                {t.groupExpense.title} in {t.groupExpense.groupName}
              </Link>
            ) : (
              <span className="text-[13px] text-mute">Its group expense no longer exists.</span>
            ))}
        </div>
      </TransactionSummary>

      {open && t.duplicateOf && (
        <div className="mt-3 grid gap-2 rounded-xl bg-warn/60 p-3 text-sm text-warni" data-testid="possible-duplicate">
          <p className="m-0">
            <span className="font-extrabold">Possible duplicate of:</span> {duplicateLine(t.duplicateOf)}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className="min-h-10" loading={busy === 'duplicate'} disabled={!!busy} onClick={() => classify('duplicate', `${name} marked as a duplicate`)}>
              It’s a duplicate
            </Button>
            <Button className="min-h-10" loading={busy === 'keep'} disabled={!!busy} onClick={() => classify('keep', `${name} kept: not a duplicate`)}>
              Not a duplicate
            </Button>
          </div>
        </div>
      )}

      {open && t.recorded.length > 0 && (
        <div className="mt-3 grid gap-2 rounded-xl bg-chip p-3 text-sm" data-testid="already-recorded">
          <p className="m-0 font-extrabold">Already recorded? This may be:</p>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {t.recorded.map((r) => (
              <li key={`${r.kind}:${r.id}`} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {r.kind === 'group' ? `${r.groupEmoji ?? '👥'} ` : ''}“{r.title}”, {formatPaise(r.amountPaise)} on {formatLedgerDate(r.date)}
                  {r.kind === 'group' ? `, in ${r.groupName}` : ', a personal expense'}
                </span>
                <Button
                  variant="plain"
                  className="min-h-9 px-2 underline underline-offset-2"
                  loading={busy === `link:${r.id}`}
                  disabled={!!busy}
                  onClick={() => link(r)}
                  aria-label={`Link to “${r.title}”`}
                >
                  It’s this one
                </Button>
              </li>
            ))}
          </ul>
          <p className="m-0 text-mute">Linking it means it’s not counted again.</p>
        </div>
      )}

      {error && (
        <Notice className="mt-3">
          {error}
        </Notice>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {open && t.direction === 'debit' && (
          <>
            <Link to={personalFromTransaction(t.id)} className={cx(chipLink, 'min-h-10')} aria-label={`Personal: ${name}`}>
              Personal
            </Link>
            <Link to={groupFromTransaction(t.id)} className={cx(chipLink, 'min-h-10')} aria-label={`Group: ${name}`}>
              Group
            </Link>
          </>
        )}
        {open && t.direction === 'credit' && <span className="text-sm text-mute">Money in isn’t spending, so it can’t be an expense.</span>}
        {open && (
          <Button className="min-h-10" loading={busy === 'ignore'} disabled={!!busy} onClick={() => classify('ignore', `${name} ignored`)} aria-label={`Ignore: ${name}`}>
            Ignore
          </Button>
        )}
        {t.status === 'ignored' && (
          <Button className="min-h-10" loading={busy === 'restore'} disabled={!!busy} onClick={() => classify('restore', `${name} is back in your inbox`)}>
            Bring back
          </Button>
        )}
        {(t.status === 'personal' || t.status === 'group') && (
          <Button variant="plain" className="min-h-10 px-2 underline underline-offset-2" disabled={!!busy} onClick={() => setConfirm('unlink')}>
            Move back to inbox
          </Button>
        )}
        {t.source === 'manual' && (open || t.status === 'ignored') && (
          <Button variant="plain" className="ml-auto min-h-10 px-2 text-badi" disabled={!!busy} onClick={() => setConfirm('delete')} aria-label={`Delete: ${name}`}>
            <TrashIcon className="size-4" /> Delete
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirm === 'unlink'}
        onClose={() => setConfirm(null)}
        tone="pink"
        title="Move it back to your inbox?"
        description={`Its expense, “${t.personalExpense?.title ?? t.groupExpense?.title ?? 'the expense'}”, stays as it is. Delete that yourself if you don’t want it, or it will count twice if you classify this payment again.`}
        confirmLabel="Move back"
        busyLabel="Moving…"
        onConfirm={async () => {
          await unlinkInboxTransaction(client, t.id)
          toast.show(`${name} is back in your inbox`)
          setConfirm(null)
          onChanged()
        }}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        title={`Delete ${name}?`}
        description="It’s removed from your inbox. It never counted as spending."
        confirmLabel="Delete"
        busyLabel="Deleting…"
        onConfirm={async () => {
          await deleteInboxTransaction(client, t.id)
          toast.show(`${name} deleted`)
          setConfirm(null)
          onChanged()
        }}
      />
    </article>
  )
}

/* ---------- Typing a transaction in ---------- */

/** Add a transaction by hand (/app/inbox/new): a payment from your payment app or a bank message. */
export function NewInboxTransactionPage() {
  usePageTitle('Add a transaction')
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [draft, setDraft] = useState<ManualTransactionDraft>(() => newManualTransactionDraft())
  const [errors, setErrors] = useState<ManualTransactionErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusInvalid, setFocusInvalid] = useState(0)
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusInvalid])
  const ids = {
    amount: useId(),
    amountError: useId(),
    date: useId(),
    dateError: useId(),
    who: useId(),
    whoError: useId(),
    reference: useId(),
    referenceHint: useId(),
    referenceError: useId(),
    note: useId(),
    noteError: useId(),
  }
  const update = (patch: Partial<ManualTransactionDraft>) => setDraft((d) => ({ ...d, ...patch }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = validateManualTransaction(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      setFocusInvalid((n) => n + 1)
      return
    }
    setErrors({})
    const key = JSON.stringify(checked.values)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    setSaving(true)
    setFormError(null)
    try {
      const added = await addInboxTransaction(client, lastAttempt.current.requestId, checked.values)
      inboxChanged()
      toast.show(
        added.possibleDuplicateOf
          ? `${checked.values.counterparty} added. It may be a duplicate: check it in your inbox`
          : `${checked.values.counterparty} added to your inbox`,
      )
      navigate(INBOX_PATH)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't add the transaction. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  const out = draft.direction === 'debit'
  return (
    <>
      <Link to={INBOX_PATH} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Inbox
      </Link>
      <PageHeader kicker="Transactions" title="Add a transaction" />
      <form ref={formRef} onSubmit={submit} noValidate aria-label="New transaction" className="grid max-w-2xl gap-[18px]">
        <SectionCard id="transaction-details" title="The payment" subtitle="As your payment app or bank shows it. It waits in your inbox until you classify it.">
          <div className="grid gap-4">
            <fieldset className="m-0 grid gap-1.5 border-0 p-0">
              <legend className={cx(labelClass, 'mb-1.5 p-0')}>Which way did the money go?</legend>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ['debit', 'Money out', 'You paid'],
                    ['credit', 'Money in', 'You were paid'],
                  ] as const
                ).map(([value, label, hint]) => (
                  <label
                    key={value}
                    className={cx(
                      'flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3.5',
                      draft.direction === value ? 'border-ink bg-chip' : 'border-line bg-panel',
                    )}
                  >
                    <input type="radio" name="direction" value={value} checked={draft.direction === value} onChange={() => update({ direction: value })} disabled={saving} />
                    <span className="font-extrabold">{label}</span>
                    <span className="text-sm text-mute">{hint}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid content-start gap-1.5">
                <label htmlFor={ids.amount} className={labelClass}>
                  Amount
                </label>
                <MoneyInput
                  id={ids.amount}
                  value={draft.amount}
                  onChange={(e) => update({ amount: e.target.value })}
                  placeholder="0.00"
                  disabled={saving}
                  aria-invalid={!!errors.amount || undefined}
                  aria-describedby={errors.amount ? ids.amountError : undefined}
                />
                <FieldError id={ids.amountError}>{errors.amount}</FieldError>
              </div>
              <div className="grid content-start gap-1.5">
                <label htmlFor={ids.date} className={labelClass}>
                  Date
                </label>
                <input
                  id={ids.date}
                  type="date"
                  value={draft.date}
                  min={EARLIEST_EXPENSE_DATE}
                  max={localDateInput()}
                  onChange={(e) => update({ date: e.target.value })}
                  disabled={saving}
                  aria-invalid={!!errors.date || undefined}
                  aria-describedby={errors.date ? ids.dateError : undefined}
                  className={inputClass}
                />
                <FieldError id={ids.dateError}>{errors.date}</FieldError>
              </div>
            </div>

            <div className="grid gap-1.5">
              <label htmlFor={ids.who} className={labelClass}>
                {out ? 'Paid to' : 'Received from'}
              </label>
              <input
                id={ids.who}
                value={draft.counterparty}
                onChange={(e) => update({ counterparty: e.target.value })}
                maxLength={80}
                placeholder={out ? 'Swiggy, a shop, a friend…' : 'Who sent it'}
                autoComplete="off"
                disabled={saving}
                aria-invalid={!!errors.counterparty || undefined}
                aria-describedby={errors.counterparty ? ids.whoError : undefined}
                className={inputClass}
              />
              <FieldError id={ids.whoError}>{errors.counterparty}</FieldError>
            </div>

            <div className="grid gap-1.5">
              <label htmlFor={ids.reference} className={labelClass}>
                Reference <span className="font-bold text-mute">(optional)</span>
              </label>
              <input
                id={ids.reference}
                value={draft.reference}
                onChange={(e) => update({ reference: e.target.value })}
                maxLength={40}
                placeholder="412345678901"
                autoComplete="off"
                inputMode="text"
                disabled={saving}
                aria-invalid={!!errors.reference || undefined}
                aria-describedby={[ids.referenceHint, errors.reference ? ids.referenceError : ''].filter(Boolean).join(' ')}
                className={inputClass}
              />
              <p id={ids.referenceHint} className="m-0 text-sm text-mute">
                The UPI reference (UTR) or transaction ID from your payment app. It lets Pocky recognise the same payment in a statement later.
              </p>
              <FieldError id={ids.referenceError}>{errors.reference}</FieldError>
            </div>

            <div className="grid gap-1.5">
              <label htmlFor={ids.note} className={labelClass}>
                Note <span className="font-bold text-mute">(optional)</span>
              </label>
              <input
                id={ids.note}
                value={draft.description}
                onChange={(e) => update({ description: e.target.value })}
                maxLength={300}
                autoComplete="off"
                disabled={saving}
                aria-invalid={!!errors.description || undefined}
                aria-describedby={errors.description ? ids.noteError : undefined}
                className={inputClass}
              />
              <FieldError id={ids.noteError}>{errors.description}</FieldError>
            </div>
          </div>
        </SectionCard>
        {formError && <Notice>{formError}</Notice>}
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" variant="pink" loading={saving}>
            {saving ? 'Adding…' : 'Add to inbox'}
          </Button>
          <Link to={INBOX_PATH} className="inline-flex min-h-11 items-center rounded-xl px-4 font-bold">
            Cancel
          </Link>
        </div>
      </form>
    </>
  )
}
