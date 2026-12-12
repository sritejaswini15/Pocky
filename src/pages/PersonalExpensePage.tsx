import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FieldError, inputClass, labelClass, MoneyInput } from '../components/expenses/fields'
import { CategoryDialog, PaymentMethodPicker, PersonalCategoryPicker, personalCategoriesPath, VersionHistory } from '../components/expenses/PersonalExpenseParts'
import { ArrowLeftIcon, TrashIcon } from '../components/icons'
import { INBOX_PATH, TransactionSummary } from '../components/inbox/InboxParts'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice } from '../components/ui'
import { inboxChanged, inboxTransactionSource } from '../data/inbox'
import { personalLedgerSource } from '../data/ledger'
import { personalExpenseVersionsSource } from '../data/personal'
import { myReceiptsSource, receiptSource } from '../data/receipts'
import { remote, useSource, type Source } from '../data/source'
import { EARLIEST_EXPENSE_DATE, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, localDateInput } from '../lib/expenses'
import { cannotClassify, linkInboxTransaction, personalDraftFromTransaction, savePersonalExpenseFromInbox, type InboxTransaction } from '../lib/inbox'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { canSuggest, categoryOf, MERCHANT_MAX, pickableCategories, suggestCategory, suggestionReason, type PersonalCategory, type Suggestion } from '../lib/personalCategories'
import {
  cannotAttach,
  deletePersonalExpense,
  draftFromReceipt,
  draftOf,
  groupLookalikes,
  knownMerchants,
  lastPaymentMethod,
  learnedMessage,
  newPersonalExpenseDraft,
  readAmount,
  savePersonalExpense,
  validatePersonalExpense,
  type PersonalExpenseDraft,
  type PersonalExpenseErrors,
} from '../lib/personalExpenses'
import type { PersonalBooks, PersonalExpense } from '../lib/personalLedger'
import { formatMinor, type Receipt, type ReceiptSummary } from '../lib/receipts'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

function Back({ toInbox = false }: { toInbox?: boolean }) {
  return toInbox ? (
    <Link to={INBOX_PATH} className={backLink}>
      <ArrowLeftIcon className="size-4" /> Inbox
    </Link>
  ) : (
    <Link to={NAV.expenses.to} className={backLink}>
      <ArrowLeftIcon className="size-4" /> Expenses
    </Link>
  )
}

function FormSkeleton() {
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">
        Loading
      </span>
      <Skeleton className="h-96 max-w-2xl rounded-2xl" />
    </div>
  )
}

/** No receipt (or transaction) to start from: nothing to load. */
const NO_RECEIPT: Source<Receipt | null> = remote('receipts:none', async () => null)
const NO_TRANSACTION: Source<InboxTransaction | null> = remote('inbox:transaction:none', async () => null)

/**
 * Add a personal expense (/app/expenses/personal/new): something you paid for yourself. With
 * ?receipt=<id> it starts from one of your confirmed receipts, which is attached to it; with
 * ?transaction=<id>, from a payment in your inbox, which is marked Personal when it's saved.
 */
export function NewPersonalExpensePage() {
  usePageTitle('Add a personal expense')
  const [params] = useSearchParams()
  const receiptId = params.get('receipt')
  const transactionId = params.get('transaction')
  const books = useSource(personalLedgerSource)
  const receiptLoad = useMemo(() => (receiptId ? receiptSource(receiptId) : NO_RECEIPT), [receiptId])
  const receipt = useSource(receiptLoad)
  const fromReceipt = receiptId ? receipt : null
  const transactionLoad = useMemo(() => (transactionId ? inboxTransactionSource(transactionId) : NO_TRANSACTION), [transactionId])
  const transaction = useSource(transactionLoad)
  const fromInbox = transactionId ? transaction : null
  const t = fromInbox?.status === 'ready' ? fromInbox.data : null
  const problem = t ? cannotClassify(t) : null
  return (
    <>
      <Back toInbox={!!transactionId} />
      <PageHeader kicker={transactionId ? 'From your inbox' : 'Just for you'} title="Add a personal expense" />
      {(books.status === 'loading' || fromReceipt?.status === 'loading' || fromInbox?.status === 'loading') && <FormSkeleton />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {fromReceipt?.status === 'error' && <SectionError message={fromReceipt.message} onRetry={fromReceipt.retry} />}
      {fromInbox?.status === 'error' && <SectionError message={fromInbox.message} onRetry={fromInbox.retry} />}
      {fromReceipt?.status === 'ready' && !fromReceipt.data && <Notice tone="info">We couldn't find that receipt. You can still add the expense.</Notice>}
      {fromInbox?.status === 'ready' && !t && <Notice tone="info">We couldn't find that transaction in your inbox. You can still add the expense.</Notice>}
      {t && problem && (
        <Notice tone="info" action={<Link to={INBOX_PATH} className="font-extrabold underline underline-offset-2">Inbox</Link>}>
          {problem} You can still add an expense, but it won't be linked to the transaction.
        </Notice>
      )}
      {books.status === 'ready' && books.data && (!fromReceipt || fromReceipt.status === 'ready') && (!fromInbox || fromInbox.status === 'ready') && (
        <PersonalExpenseForm
          books={books.data}
          expense={null}
          receipt={fromReceipt?.status === 'ready' ? fromReceipt.data : null}
          transaction={t && !problem ? t : null}
        />
      )}
    </>
  )
}

/** Change or delete one of your personal expenses (/app/expenses/personal/:expenseId/edit), and see its versions. */
export function EditPersonalExpensePage() {
  usePageTitle('Edit expense')
  const { expenseId = '' } = useParams()
  const books = useSource(personalLedgerSource)
  const versionsLoad = useMemo(() => personalExpenseVersionsSource(expenseId), [expenseId])
  const versions = useSource(versionsLoad)
  const expense = books.status === 'ready' ? books.data?.personalExpenses.find((e) => e.id === expenseId && e.status === 'recorded') : undefined
  return (
    <>
      <Back />
      <PageHeader kicker="Just for you" title="Edit expense" />
      {books.status === 'loading' && <FormSkeleton />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && books.data && expense && (
        <div className="grid gap-[18px]">
          <PersonalExpenseForm key={`${expense.id}:${expense.version}`} books={books.data} expense={expense} receipt={null} />
          <SectionCard id="personal-expense-versions" title="History" subtitle="Every change is a new version; earlier versions are kept as they were." className="max-w-2xl">
            {versions.status === 'loading' && <Skeleton className="h-20" />}
            {versions.status === 'error' && <SectionError message={versions.message} onRetry={versions.retry} />}
            {versions.status === 'ready' && <VersionHistory versions={versions.data} categories={books.data.personalCategories} />}
          </SectionCard>
        </div>
      )}
      {books.status === 'ready' && !expense && (
        <SectionCard id="expense-missing" title="We couldn't find that expense">
          <EmptyState emoji="🧭" title="It may have been deleted">
            Go back to your expenses to pick another one.
          </EmptyState>
        </SectionCard>
      )}
    </>
  )
}

function PersonalExpenseForm({
  books,
  expense,
  receipt,
  transaction = null,
}: {
  books: PersonalBooks
  expense: PersonalExpense | null
  receipt: Receipt | null
  /** A payment from your inbox: the expense starts from it, and it's marked Personal when saved. */
  transaction?: InboxTransaction | null
}) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const ids = {
    title: useId(),
    titleError: useId(),
    amount: useId(),
    amountError: useId(),
    date: useId(),
    dateError: useId(),
    merchant: useId(),
    merchantError: useId(),
    merchants: useId(),
    category: useId(),
    categoryError: useId(),
    categoryHint: useId(),
    method: useId(),
    methodError: useId(),
    note: useId(),
    noteError: useId(),
    receipt: useId(),
  }
  const [categories, setCategories] = useState<PersonalCategory[]>(books.personalCategories)
  const receiptProblem = receipt ? cannotAttach(receipt) : null
  const [draft, setDraft] = useState<PersonalExpenseDraft>(() => {
    if (expense) return draftOf(expense)
    const last = lastPaymentMethod(books.personalExpenses)
    if (transaction) return personalDraftFromTransaction(transaction, localDateInput(), last)
    return receipt && !receiptProblem ? draftFromReceipt(receipt, localDateInput(), last) : newPersonalExpenseDraft(localDateInput(), last)
  })
  const [errors, setErrors] = useState<PersonalExpenseErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [addingCategory, setAddingCategory] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusInvalid, setFocusInvalid] = useState(0)
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]:not(fieldset), fieldset[aria-invalid="true"] input')?.focus()
  }, [focusInvalid])

  const update = (patch: Partial<PersonalExpenseDraft>) => setDraft((d) => ({ ...d, ...patch }))

  /* The suggested category: from your rules, the global ones, or words, as you type. It fills the
     category in until you pick one yourself (an expense being edited keeps its own). */
  const picked = useRef(expense !== null)
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null)
  useEffect(() => {
    if (!canSuggest(draft.merchant, draft.title)) {
      setSuggestion(null)
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(() => {
      suggestCategory(client, draft.merchant, draft.title, controller.signal)
        .then((s) => {
          if (controller.signal.aborted) return
          setSuggestion(s)
          if (s && s.source !== 'none' && !picked.current) setDraft((d) => ({ ...d, category: s.category }))
        })
        .catch(() => {
          // Only a help: without it, the category is simply picked by hand.
        })
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [client, draft.merchant, draft.title])

  const pickable = pickableCategories(categories, expense?.category)
  const chosen = draft.category ? categoryOf(categories, draft.category) : null
  const merchant = draft.merchant.replace(/\s+/g, ' ').trim()
  const suggested = suggestion && suggestion.source !== 'none' && suggestion.category === draft.category ? suggestionReason(suggestion, categoryOf(categories, suggestion.category)) : null
  // As the server decides it: a category other than the one suggested for the merchant is remembered.
  const changedHere = !expense || draft.category !== expense.category || merchant.toLowerCase() !== (expense.merchant ?? '').toLowerCase()
  const willLearn = !!(merchant && chosen && !chosen.archived && suggestion && suggestion.category !== draft.category && changedHere)

  // A group expense you paid, of the same amount, around the same day: maybe the same payment.
  const amount = readAmount(draft.amount)
  const lookalikes = amount.ok && /^\d{4}-\d{2}-\d{2}$/.test(draft.date) ? groupLookalikes(books, amount.paise, draft.date) : []

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = validatePersonalExpense(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      setFocusInvalid((n) => n + 1)
      return
    }
    setErrors({})
    // Adding: one request id per distinct expense, so a retry can never add it twice.
    const key = JSON.stringify(checked.values)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    setSaving(true)
    setFormError(null)
    try {
      const saved = transaction
        ? await savePersonalExpenseFromInbox(client, transaction.id, lastAttempt.current.requestId, checked.values)
        : await savePersonalExpense(
            client,
            expense ? { id: expense.id, baseVersion: expense.version } : { id: null, requestId: lastAttempt.current.requestId },
            checked.values,
          )
      const c = categoryOf(categories, checked.values.category)
      const done = expense
        ? `${c.emoji} ${checked.values.title} saved`
        : `${c.emoji} ${checked.values.title} added (${formatPaise(checked.values.amountPaise)})${transaction ? '. The payment is marked Personal' : ''}`
      // One toast at a time: what was learned goes with it.
      toast.show(saved.learned ? `${done}. ${learnedMessage(saved.learned, categories)}` : done)
      if (transaction) inboxChanged()
      navigate(transaction ? INBOX_PATH : NAV.expenses.to)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save the expense. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate aria-label={expense ? 'Edit expense' : 'New personal expense'} className="grid max-w-2xl gap-[18px]">
      {receipt && receiptProblem && <Notice>{receiptProblem}</Notice>}
      {transaction && <FromTransaction transaction={transaction} />}
      <SectionCard id="personal-expense-details" title="Details" subtitle="Only you can see your personal expenses. They're kept apart from your groups and never change anyone's balance.">
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <label htmlFor={ids.title} className={labelClass}>
              What was it for?
            </label>
            <input
              id={ids.title}
              value={draft.title}
              onChange={(e) => update({ title: e.target.value })}
              maxLength={EXPENSE_TITLE_MAX}
              placeholder="Books, a haircut, groceries…"
              autoComplete="off"
              disabled={saving}
              aria-invalid={!!errors.title || undefined}
              aria-describedby={errors.title ? ids.titleError : undefined}
              className={inputClass}
            />
            <FieldError id={ids.titleError}>{errors.title}</FieldError>
          </div>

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
            <label htmlFor={ids.merchant} className={labelClass}>
              Merchant <span className="font-bold text-mute">(where you paid; optional)</span>
            </label>
            <input
              id={ids.merchant}
              value={draft.merchant}
              onChange={(e) => update({ merchant: e.target.value })}
              maxLength={MERCHANT_MAX}
              placeholder="Swiggy, DMart, Apollo Pharmacy…"
              autoComplete="off"
              list={ids.merchants}
              disabled={saving}
              aria-invalid={!!errors.merchant || undefined}
              aria-describedby={errors.merchant ? ids.merchantError : undefined}
              className={inputClass}
            />
            <datalist id={ids.merchants}>
              {knownMerchants(books.personalExpenses).map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <FieldError id={ids.merchantError}>{errors.merchant}</FieldError>
          </div>

          <div className="grid gap-1.5">
            <PersonalCategoryPicker
              name={ids.category}
              categories={pickable}
              value={draft.category}
              onChange={(category) => {
                picked.current = true
                update({ category })
              }}
              onAdd={() => setAddingCategory(true)}
              disabled={saving}
              invalid={!!errors.category}
              describedBy={[errors.category ? ids.categoryError : null, suggested || willLearn ? ids.categoryHint : null].filter(Boolean).join(' ') || undefined}
            />
            <FieldError id={ids.categoryError}>{errors.category}</FieldError>
            {(suggested || willLearn) && (
              <p id={ids.categoryHint} className="m-0 text-sm text-mute" data-testid="category-hint">
                {willLearn && chosen ? `✨ We'll remember ${chosen.name} for ${merchant}.` : `✨ ${suggested}`}
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <PaymentMethodPicker
              name={ids.method}
              value={draft.paymentMethod}
              onChange={(paymentMethod) => update({ paymentMethod })}
              disabled={saving}
              invalid={!!errors.paymentMethod}
              describedBy={errors.paymentMethod ? ids.methodError : undefined}
            />
            <FieldError id={ids.methodError}>{errors.paymentMethod}</FieldError>
            {receipt && !receiptProblem && receipt.bill.payment_method && !draft.paymentMethod && (
              <p className="m-0 text-sm text-mute">The receipt says “{receipt.bill.payment_method}”: pick how you paid.</p>
            )}
          </div>

          <div className="grid gap-1.5">
            <label htmlFor={ids.note} className={labelClass}>
              Description <span className="font-bold text-mute">(optional)</span>
            </label>
            <textarea
              id={ids.note}
              value={draft.note}
              onChange={(e) => update({ note: e.target.value })}
              maxLength={EXPENSE_NOTE_MAX}
              rows={2}
              disabled={saving}
              aria-invalid={!!errors.note || undefined}
              aria-describedby={errors.note ? ids.noteError : undefined}
              className={`${inputClass} py-2`}
            />
            <FieldError id={ids.noteError}>{errors.note}</FieldError>
          </div>
        </div>
      </SectionCard>

      <ReceiptCard draft={draft} expense={expense} fromReceipt={receipt && !receiptProblem ? receipt : null} onChange={(receiptId) => update({ receiptId })} disabled={saving} id={ids.receipt} />

      {lookalikes.length > 0 && (
        <Notice tone="info">
          {lookalikes.length === 1
            ? `You paid ${formatPaise(amount.ok ? amount.paise : 0)} for “${lookalikes[0]!.title}” in ${lookalikes[0]!.groupName} on ${formatLedgerDate(lookalikes[0]!.date)}. `
            : `You paid ${formatPaise(amount.ok ? amount.paise : 0)} in ${lookalikes.length} group expenses around this day. `}
          It's already in your ledger as a group expense (your share counts in what you spent). Add this only if it's a different payment, or it will
          count twice.
        </Notice>
      )}
      {expense && (
        <p className="m-0 text-sm text-mute">
          Saving makes a new version of the expense; the earlier ones are kept. A new amount or date also posts a correction to your ledger: the old
          entry is undone and the expense posted again.
        </p>
      )}
      {formError && <Notice>{formError}</Notice>}
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" variant="pink" loading={saving}>
          {saving ? 'Saving…' : expense ? 'Save changes' : 'Save expense'}
        </Button>
        <Link to={transaction ? INBOX_PATH : NAV.expenses.to} className="inline-flex min-h-11 items-center rounded-xl px-4 font-bold">
          Cancel
        </Link>
        {expense && (
          <Button variant="danger" onClick={() => setDeleting(true)} disabled={saving} className="ml-auto">
            <TrashIcon className="size-4" /> Delete
          </Button>
        )}
      </div>
      <p className="m-0 text-sm">
        <Link to={personalCategoriesPath} className="font-extrabold underline underline-offset-2">
          Your categories and merchant rules
        </Link>
      </p>

      <CategoryDialog
        open={addingCategory}
        onClose={() => setAddingCategory(false)}
        categories={categories}
        onSaved={(c) => {
          setCategories((list) => [...list.filter((x) => x.id !== c.id), c])
          picked.current = true
          update({ category: c.id })
        }}
      />
      {expense && (
        <ConfirmDialog
          open={deleting}
          onClose={() => setDeleting(false)}
          title={`Delete ${expense.title}?`}
          description={`${formatPaise(expense.amountPaise)} comes off what you've spent. It stays in your ledger as a correction, and in its history, so nothing is lost.${expense.receiptId ? ' Its receipt is kept, free to use again.' : ''}`}
          confirmLabel="Delete expense"
          busyLabel="Deleting…"
          onConfirm={async () => {
            await deletePersonalExpense(client, expense.id)
            toast.show(`${expense.title} deleted`)
            navigate(NAV.expenses.to)
          }}
        />
      )}
    </form>
  )
}

/** The expense's receipt: the one it came from or has, or one of yours to attach. */
function ReceiptCard({
  draft,
  expense,
  fromReceipt,
  onChange,
  disabled,
  id,
}: {
  draft: PersonalExpenseDraft
  expense: PersonalExpense | null
  fromReceipt: Receipt | null
  onChange: (receiptId: string | null) => void
  disabled: boolean
  id: string
}) {
  const receipts = useSource(myReceiptsSource)
  const all: ReceiptSummary[] = receipts.status === 'ready' ? receipts.data : []
  // Confirmed, not split in a group, and not another expense's.
  const free = all.filter((r) => r.status === 'confirmed' && !r.split && (r.personalExpenseId === null || r.personalExpenseId === expense?.id))
  const attached = draft.receiptId ? (all.find((r) => r.id === draft.receiptId) ?? null) : null
  const label = (r: Pick<ReceiptSummary, 'merchant' | 'date' | 'totalMinor' | 'currency'>) =>
    [r.merchant ?? 'Receipt', r.date ? formatLedgerDate(r.date) : null, r.totalMinor !== null ? formatMinor(r.totalMinor, r.currency) : null].filter(Boolean).join(' · ')

  return (
    <SectionCard id="personal-expense-receipt" title="Receipt" subtitle="Optional: one of your scanned receipts, kept with the expense.">
      {draft.receiptId ? (
        <div className="flex flex-wrap items-center gap-3">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
            🧾
          </span>
          <span className="min-w-0 flex-1 text-sm" data-testid="attached-receipt">
            <b className="font-extrabold">
              {attached ? label(attached) : fromReceipt ? label({ merchant: fromReceipt.bill.merchant, date: fromReceipt.bill.date, totalMinor: fromReceipt.bill.total_minor, currency: fromReceipt.bill.currency }) : 'A receipt'}
            </b>
            <Link to={`/app/receipts/${draft.receiptId}`} className="ml-2 font-extrabold underline underline-offset-2">
              View
            </Link>
          </span>
          <Button variant="plain" onClick={() => onChange(null)} disabled={disabled} className="min-h-9 px-2 text-sm underline">
            Remove receipt
          </Button>
        </div>
      ) : receipts.status === 'loading' ? (
        <Skeleton className="h-11" />
      ) : receipts.status === 'error' ? (
        <SectionError message={receipts.message} onRetry={receipts.retry} />
      ) : (
        <div className="grid gap-2">
          {free.length > 0 && (
            <>
              <label htmlFor={id} className={labelClass}>
                Attach one of your receipts
              </label>
              <select id={id} value="" onChange={(e) => onChange(e.target.value || null)} disabled={disabled} className={inputClass}>
                <option value="">No receipt</option>
                {free.map((r) => (
                  <option key={r.id} value={r.id}>
                    {label(r)}
                  </option>
                ))}
              </select>
            </>
          )}
          <p className="m-0 text-sm text-mute">
            {free.length === 0 ? 'No receipts to attach. ' : ''}
            <Link to="/app/receipts/new" className="font-extrabold text-ink underline underline-offset-2">
              Scan a receipt
            </Link>
            , confirm it, then record it as a personal expense from there. A receipt split in a group can't be attached: it's already counted there.
          </p>
        </div>
      )}
    </SectionCard>
  )
}

/**
 * The payment this expense starts from, and any expense you may already have recorded for it:
 * linking to that one instead means it isn't counted twice.
 */
function FromTransaction({ transaction }: { transaction: InboxTransaction }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [linking, setLinking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const recorded = transaction.recorded.filter((r) => r.kind === 'personal')
  async function link(id: string, title: string) {
    if (linking) return
    setLinking(id)
    setError(null)
    try {
      await linkInboxTransaction(client, transaction.id, 'personal', id)
      inboxChanged()
      toast.show(`The payment is linked to “${title}”`)
      navigate(INBOX_PATH)
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't link the payment. Please try again.")
      setLinking(null)
    }
  }
  return (
    <SectionCard id="personal-expense-transaction" title="The payment" subtitle="From your inbox. Saving the expense marks it Personal.">
      <TransactionSummary t={transaction} />
      {recorded.length > 0 && (
        <div className="mt-3 grid gap-2 rounded-xl bg-chip p-3 text-sm" data-testid="already-recorded">
          <p className="m-0 font-extrabold">You may have recorded this already:</p>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {recorded.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  “{r.title}”, {formatPaise(r.amountPaise)} on {formatLedgerDate(r.date)}
                </span>
                <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" loading={linking === r.id} disabled={!!linking} onClick={() => void link(r.id, r.title)}>
                  Link to it instead
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <Notice className="mt-3 mb-0">{error}</Notice>}
    </SectionCard>
  )
}
