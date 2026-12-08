import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { CategoryPicker, FieldError, inputClass, labelClass, MoneyInput } from '../components/expenses/fields'
import { ArrowLeftIcon, TrashIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice } from '../components/ui'
import { personalLedgerSource } from '../data/ledger'
import { useSource } from '../data/source'
import { EARLIEST_EXPENSE_DATE, EXPENSE_CATEGORIES, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, localDateInput } from '../lib/expenses'
import { formatPaise } from '../lib/money'
import {
  deletePersonalExpense,
  newPersonalExpenseDraft,
  savePersonalExpense,
  validatePersonalExpense,
  type PersonalExpenseDraft,
  type PersonalExpenseErrors,
} from '../lib/personalExpenses'
import type { PersonalExpense } from '../lib/personalLedger'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

/** Add a personal expense (/app/expenses/personal/new): something you paid for yourself. */
export function NewPersonalExpensePage() {
  usePageTitle('Add a personal expense')
  return (
    <>
      <Link to={NAV.expenses.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Expenses
      </Link>
      <PageHeader kicker="Just for you" title="Add a personal expense" />
      <PersonalExpenseForm expense={null} />
    </>
  )
}

/** Change or delete one of your personal expenses (/app/expenses/personal/:expenseId/edit). */
export function EditPersonalExpensePage() {
  usePageTitle('Edit expense')
  const { expenseId = '' } = useParams()
  const books = useSource(personalLedgerSource)
  const expense = books.status === 'ready' ? books.data?.personalExpenses.find((e) => e.id === expenseId && e.status === 'recorded') : undefined
  return (
    <>
      <Link to={NAV.expenses.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Expenses
      </Link>
      <PageHeader kicker="Just for you" title="Edit expense" />
      {books.status === 'loading' && <Skeleton className="h-96 rounded-2xl" />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && expense && <PersonalExpenseForm expense={expense} />}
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

function PersonalExpenseForm({ expense }: { expense: PersonalExpense | null }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const ids = { title: useId(), titleError: useId(), amount: useId(), amountError: useId(), date: useId(), dateError: useId(), note: useId(), noteError: useId() }
  const [draft, setDraft] = useState<PersonalExpenseDraft>(() =>
    expense
      ? {
          title: expense.title,
          amount: (expense.amountPaise / 100).toFixed(2).replace(/\.00$/, ''),
          date: expense.date,
          category: expense.category,
          note: expense.description ?? '',
        }
      : newPersonalExpenseDraft(),
  )
  const [errors, setErrors] = useState<PersonalExpenseErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusInvalid, setFocusInvalid] = useState(0)
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusInvalid])

  const update = (patch: Partial<PersonalExpenseDraft>) => setDraft((d) => ({ ...d, ...patch }))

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
      await savePersonalExpense(client, expense?.id ?? null, expense ? null : lastAttempt.current.requestId, checked.values)
      const emoji = EXPENSE_CATEGORIES[checked.values.category].emoji
      toast.show(expense ? `${emoji} ${checked.values.title} saved` : `${emoji} ${checked.values.title} added (${formatPaise(checked.values.amountPaise)})`)
      navigate(NAV.expenses.to)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save the expense. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form ref={formRef} onSubmit={submit} noValidate aria-label={expense ? 'Edit expense' : 'New personal expense'} className="grid max-w-2xl gap-[18px]">
      <SectionCard id="personal-expense-details" title="Details" subtitle="Only you can see your personal expenses.">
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

          <CategoryPicker name="personal-expense-category" value={draft.category} onChange={(category) => update({ category })} disabled={saving} />

          <div className="grid gap-1.5">
            <label htmlFor={ids.note} className={labelClass}>
              Note <span className="font-bold text-mute">(optional)</span>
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

      {expense && (
        <p className="m-0 text-sm text-mute">
          Changing the amount or date posts a correction to your ledger: the old entry is undone and the expense posted again, so its history
          stays traceable.
        </p>
      )}
      {formError && <Notice>{formError}</Notice>}
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" variant="pink" loading={saving}>
          {saving ? 'Saving…' : expense ? 'Save changes' : 'Save expense'}
        </Button>
        <Link to={NAV.expenses.to} className="inline-flex min-h-11 items-center rounded-xl px-4 font-bold">
          Cancel
        </Link>
        {expense && (
          <Button variant="danger" onClick={() => setDeleting(true)} disabled={saving} className="ml-auto">
            <TrashIcon className="size-4" /> Delete
          </Button>
        )}
      </div>
      {expense && (
        <ConfirmDialog
          open={deleting}
          onClose={() => setDeleting(false)}
          title={`Delete ${expense.title}?`}
          description={`${formatPaise(expense.amountPaise)} comes off what you've spent. It stays in your ledger as a correction, so the history is kept.`}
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
