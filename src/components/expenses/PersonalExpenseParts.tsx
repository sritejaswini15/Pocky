import { useEffect, useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../../auth/context'
import { formatLedgerDate } from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { CATEGORY_EMOJIS, CATEGORY_NAME_MAX, categoryOf, categoryProblem, savePersonalCategory, type PersonalCategory } from '../../lib/personalCategories'
import { PAYMENT_METHOD_KEYS, PAYMENT_METHODS, paymentLabel, versionChanges, type PaymentMethod, type PersonalExpenseVersion } from '../../lib/personalExpenses'
import type { PersonalExpense } from '../../lib/personalLedger'
import { EmojiPicker } from '../EmojiPicker'
import { ChevronRightIcon, PlusIcon } from '../icons'
import { personalExpenseEditPath } from '../ledger/PersonalLedgerParts'
import { Modal } from '../Modal'
import { Button, cx, Notice } from '../ui'
import { FieldError, inputClass, labelClass } from './fields'

/* ------------------------------------------------------------------------------------------------
 * Pieces of the personal expense pages (Phase 9A): the category and payment method pickers, the
 * dialog for a category of your own, an expense in a list, and an expense's versions.
 * ---------------------------------------------------------------------------------------------- */

export const personalCategoriesPath = '/app/expenses/categories'

const pill = cx(
  'inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-bg px-3 text-sm font-bold transition-colors hover:bg-chip',
  'peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink',
  'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel',
)

/** The categories as pills: built in, then yours; "New category" adds one of yours. */
export function PersonalCategoryPicker({
  categories,
  value,
  onChange,
  onAdd,
  disabled,
  name,
  invalid,
  describedBy,
}: {
  categories: readonly PersonalCategory[]
  value: string
  onChange: (id: string) => void
  onAdd?: () => void
  disabled?: boolean
  name: string
  invalid?: boolean
  describedBy?: string
}) {
  return (
    <fieldset className="m-0 grid gap-1.5 border-0 p-0" aria-invalid={invalid || undefined} aria-describedby={describedBy}>
      <legend className={cx(labelClass, 'mb-1.5 p-0')}>Category</legend>
      <div className="flex flex-wrap gap-1.5">
        {categories.map((c) => (
          <label key={c.id} className="cursor-pointer">
            <input type="radio" name={name} value={c.id} checked={value === c.id} onChange={() => onChange(c.id)} disabled={disabled} className="peer sr-only" />
            <span className={pill}>
              <span aria-hidden="true">{c.emoji}</span>
              {c.name}
              {c.archived && <span className="text-[12px] font-semibold opacity-80">(deleted)</span>}
            </span>
          </label>
        ))}
        {onAdd && (
          <button type="button" onClick={onAdd} disabled={disabled} className="inline-flex min-h-10 items-center gap-1.5 rounded-full border border-dashed border-mute/60 px-3 text-sm font-bold hover:bg-chip disabled:opacity-60">
            <PlusIcon className="size-3.5" /> New category
          </button>
        )}
      </div>
    </fieldset>
  )
}

/** How it was paid, as pills. */
export function PaymentMethodPicker({
  value,
  onChange,
  disabled,
  name,
  invalid,
  describedBy,
}: {
  value: PaymentMethod | ''
  onChange: (m: PaymentMethod) => void
  disabled?: boolean
  name: string
  invalid?: boolean
  describedBy?: string
}) {
  return (
    <fieldset className="m-0 grid gap-1.5 border-0 p-0" aria-invalid={invalid || undefined} aria-describedby={describedBy}>
      <legend className={cx(labelClass, 'mb-1.5 p-0')}>How did you pay?</legend>
      <div className="flex flex-wrap gap-1.5">
        {PAYMENT_METHOD_KEYS.map((m) => (
          <label key={m} className="cursor-pointer">
            <input type="radio" name={name} value={m} checked={value === m} onChange={() => onChange(m)} disabled={disabled} className="peer sr-only" />
            <span className={pill}>
              <span aria-hidden="true">{PAYMENT_METHODS[m].emoji}</span>
              {PAYMENT_METHODS[m].label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * Add a category of your own, or rename one (`editing`). `onSaved` gets the category as saved.
 */
export function CategoryDialog({
  open,
  onClose,
  categories,
  editing,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  categories: readonly PersonalCategory[]
  editing?: PersonalCategory | null
  onSaved: (category: PersonalCategory) => void
}) {
  const { client } = useAuth()
  const ids = { name: useId(), nameError: useId(), emoji: useId() }
  const [name, setName] = useState('')
  const [emoji, setEmoji] = useState<string>(CATEGORY_EMOJIS[0])
  const [problem, setProblem] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName(editing?.name ?? '')
    setEmoji(editing?.emoji ?? CATEGORY_EMOJIS[0])
    setProblem(null)
  }, [open, editing])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const wrong = categoryProblem(name, emoji, categories, editing?.id ?? null)
    if (wrong) {
      setProblem(wrong)
      return
    }
    setSaving(true)
    setProblem(null)
    try {
      const clean = name.replace(/\s+/g, ' ').trim()
      const id = await savePersonalCategory(client, editing?.id ?? null, clean, emoji)
      onSaved({ id, name: clean, emoji: emoji.trim(), builtIn: false, archived: false })
      onClose()
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "We couldn't save the category. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  const options = CATEGORY_EMOJIS.includes(emoji as (typeof CATEGORY_EMOJIS)[number]) ? CATEGORY_EMOJIS : [emoji, ...CATEGORY_EMOJIS]
  return (
    <Modal open={open} onClose={onClose} title={editing ? `Change ${editing.name}` : 'New category'} description="Only you can see your own categories.">
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label={editing ? 'Change category' : 'New category'}>
        <div className="grid gap-1.5">
          <label htmlFor={ids.name} className={labelClass}>
            Name
          </label>
          <input
            id={ids.name}
            data-autofocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={CATEGORY_NAME_MAX}
            placeholder="Pet care, Gym, Gifts…"
            autoComplete="off"
            disabled={saving}
            aria-invalid={!!problem || undefined}
            aria-describedby={problem ? ids.nameError : undefined}
            className={inputClass}
          />
          <FieldError id={ids.nameError}>{problem}</FieldError>
        </div>
        <div className="grid gap-1.5">
          <span id={ids.emoji} className={labelClass}>
            Emoji
          </span>
          <EmojiPicker value={emoji} onChange={setEmoji} options={options} itemLabel="Emoji" labelledBy={ids.emoji} disabled={saving} />
        </div>
        <div className="flex flex-wrap gap-2.5">
          <Button type="submit" variant="pink" loading={saving}>
            {saving ? 'Saving…' : editing ? 'Save category' : 'Add category'}
          </Button>
          <Button variant="plain" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** One of your personal expenses in a list: opens it to edit. */
export function PersonalExpenseRow({ expense, categories }: { expense: PersonalExpense; categories: readonly PersonalCategory[] }) {
  const category = categoryOf(categories, expense.category)
  const meta = [formatLedgerDate(expense.date), category.name, expense.merchant, paymentLabel(expense.paymentMethod)].filter(Boolean).join(' · ')
  return (
    <Link
      to={personalExpenseEditPath(expense.id)}
      aria-label={`Edit ${expense.title}`}
      className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
    >
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
        {category.emoji}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-extrabold">
          {expense.title}
          {expense.receiptId && (
            <span className="ml-1.5 text-[12px] font-bold text-mute" title="Has a receipt">
              🧾<span className="sr-only"> (has a receipt)</span>
            </span>
          )}
        </span>
        <span className="block text-[13px] text-mute">{meta}</span>
      </span>
      <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(expense.amountPaise)}</b>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
    </Link>
  )
}

const CHANGES: Record<PersonalExpenseVersion['change'], string> = {
  created: 'Added',
  edited: 'Changed',
  deleted: 'Deleted',
  legacy: 'As it was before versions were kept',
}

/** Every version of an expense, the newest first, each with what changed from the one before. */
export function VersionHistory({ versions, categories }: { versions: readonly PersonalExpenseVersion[]; categories: readonly PersonalCategory[] }) {
  if (versions.length === 0) return <Notice tone="info">No versions yet.</Notice>
  return (
    <ol className="m-0 grid list-none gap-2 p-0" aria-label="Versions">
      {versions.map((v, i) => {
        const before = versions[i + 1]
        const changes = before && v.change === 'edited' ? versionChanges(before, v, categories, formatLedgerDate) : []
        const category = categoryOf(categories, v.category)
        return (
          <li key={v.version} className="rounded-xl border border-line bg-bg px-3 py-2.5 text-sm" data-version={v.version}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <b className="font-extrabold">
                Version {v.version}
                {i === 0 && v.status === 'recorded' ? ' (current)' : ''}
              </b>
              <span className="text-[13px] text-mute">
                {CHANGES[v.change]} · {formatLedgerDate(v.createdAt.slice(0, 10))}
              </span>
            </div>
            {changes.length > 0 ? (
              <ul className="mt-1 mb-0 grid list-disc gap-0.5 pl-5">
                {changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 mb-0 text-mute">
                {v.title} · {formatPaise(v.amountPaise)} · {formatLedgerDate(v.date)} · {category.emoji} {category.name}
                {v.merchant ? ` · ${v.merchant}` : ''} · {paymentLabel(v.paymentMethod)}
              </p>
            )}
          </li>
        )
      })}
    </ol>
  )
}
