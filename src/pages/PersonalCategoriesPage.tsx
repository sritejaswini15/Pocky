import { useId, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { FieldError, inputClass, labelClass } from '../components/expenses/fields'
import { CategoryDialog } from '../components/expenses/PersonalExpenseParts'
import { ArrowLeftIcon, PencilIcon, PlusIcon, TrashIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice } from '../components/ui'
import { personalLedgerSource } from '../data/ledger'
import { merchantRulesSource } from '../data/personal'
import { useSource } from '../data/source'
import {
  categoryOf,
  deleteMerchantRule,
  deletePersonalCategory,
  MERCHANT_MAX,
  pickableCategories,
  saveMerchantRule,
  type MerchantRule,
  type PersonalCategory,
} from '../lib/personalCategories'
import type { PersonalBooks } from '../lib/personalLedger'
import { usePageTitle } from '../lib/usePageTitle'

const ORIGINS: Record<MerchantRule['origin'], string> = {
  learned: 'Learned when you changed a suggestion',
  manual: 'Set by you',
}

/**
 * Your personal categories and merchant rules (/app/expenses/categories, Phase 9A): add, rename and
 * delete categories of your own; see, add, change and delete the rules that pick a category from
 * the merchant.
 */
export function PersonalCategoriesPage() {
  usePageTitle('Categories and rules')
  const books = useSource(personalLedgerSource)
  const rules = useSource(merchantRulesSource)
  return (
    <>
      <Link to={NAV.expenses.to} className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
        <ArrowLeftIcon className="size-4" /> Expenses
      </Link>
      <PageHeader kicker="Just for you" title="Categories and rules" />
      {books.status === 'loading' && (
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Loading
          </span>
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      )}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && books.data && (
        <div className="grid max-w-3xl gap-[18px]">
          <YourCategories books={books.data} onChange={() => {
            books.refresh()
            rules.refresh()
          }} />
          <SectionCard id="merchant-rules" title="Your merchant rules" subtitle="A merchant's category is picked from your rules first, then from common merchants, then from words in the title. Pick a different category from the one suggested and it's remembered here.">
            {rules.status === 'loading' && <Skeleton className="h-24" />}
            {rules.status === 'error' && <SectionError message={rules.message} onRetry={rules.retry} />}
            {rules.status === 'ready' && <Rules rules={rules.data} categories={books.data.personalCategories} onChange={rules.refresh} />}
          </SectionCard>
          <SectionCard id="built-in-categories" title="Built-in categories" subtitle="Everyone has these.">
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {books.data.personalCategories
                .filter((c) => c.builtIn)
                .map((c) => (
                  <li key={c.id} className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-bg px-3 text-sm font-bold">
                    <span aria-hidden="true">{c.emoji}</span>
                    {c.name}
                  </li>
                ))}
            </ul>
          </SectionCard>
        </div>
      )}
    </>
  )
}

function YourCategories({ books, onChange }: { books: PersonalBooks; onChange: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [editing, setEditing] = useState<PersonalCategory | null>(null)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<PersonalCategory | null>(null)
  const yours = books.personalCategories.filter((c) => !c.builtIn && !c.archived)
  const uses = (id: string) => books.personalExpenses.filter((e) => e.status === 'recorded' && e.category === id).length

  return (
    <SectionCard
      id="your-categories"
      title="Your categories"
      subtitle="Alongside the built-in ones. Only you can see them."
      action={
        <Button onClick={() => setAdding(true)} className="min-h-9 shrink-0 px-3 text-sm">
          <PlusIcon className="size-3.5" /> New category
        </Button>
      }
    >
      {yours.length === 0 ? (
        <EmptyState compact emoji="🏷️" title="None of your own yet">
          Add one for anything the built-in categories don't cover: pet care, the gym, gifts.
        </EmptyState>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0" aria-label="Your categories">
          {yours.map((c) => {
            const n = uses(c.id)
            return (
              <li key={c.id} className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2">
                <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
                  {c.emoji}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-extrabold">{c.name}</span>
                  <span className="block text-[13px] text-mute">{n === 0 ? 'No expenses' : `${n} ${n === 1 ? 'expense' : 'expenses'}`}</span>
                </span>
                <Button variant="plain" onClick={() => setEditing(c)} aria-label={`Rename ${c.name}`} className="min-h-9 px-2">
                  <PencilIcon className="size-4" />
                </Button>
                <Button variant="plain" onClick={() => setDeleting(c)} aria-label={`Delete ${c.name}`} className="min-h-9 px-2 text-badi">
                  <TrashIcon className="size-4" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <CategoryDialog
        open={adding || editing !== null}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
        categories={books.personalCategories}
        editing={editing}
        onSaved={(c) => {
          toast.show(editing ? `${c.emoji} ${c.name} saved` : `${c.emoji} ${c.name} added`)
          onChange()
        }}
      />
      {deleting && (
        <ConfirmDialog
          open
          onClose={() => setDeleting(null)}
          title={`Delete ${deleting.name}?`}
          description={`Expenses already in it keep it${uses(deleting.id) ? ` (${uses(deleting.id)} now)` : ''}, but you won't be able to pick it for new ones. Your merchant rules for it are deleted too.`}
          confirmLabel="Delete category"
          busyLabel="Deleting…"
          onConfirm={async () => {
            await deletePersonalCategory(client, deleting.id)
            toast.show(`${deleting.name} deleted`)
            setDeleting(null)
            onChange()
          }}
        />
      )}
    </SectionCard>
  )
}

function Rules({ rules, categories, onChange }: { rules: readonly MerchantRule[]; categories: readonly PersonalCategory[]; onChange: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const ids = { merchant: useId(), merchantError: useId(), category: useId() }
  const pickable = pickableCategories(categories)
  const [merchant, setMerchant] = useState('')
  const [category, setCategory] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function run(key: string, work: () => Promise<string>) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      toast.show(await work())
      onChange()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      setBusy(null)
    }
  }

  function add(e: FormEvent) {
    e.preventDefault()
    const name = merchant.replace(/\s+/g, ' ').trim()
    if (!name) return setProblem("Enter the merchant's name.")
    if (!category) return setProblem('Pick a category for it.')
    setProblem(null)
    void run('new', async () => {
      await saveMerchantRule(client, name, category)
      setMerchant('')
      setCategory('')
      const c = categoryOf(categories, category)
      return `${name} will be ${c.emoji} ${c.name} from now on`
    })
  }

  return (
    <div className="grid gap-3">
      {error && <Notice>{error}</Notice>}
      {rules.length === 0 ? (
        <EmptyState compact emoji="✨" title="No rules yet">
          They're added as you correct suggested categories, or you can add one here.
        </EmptyState>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0" aria-label="Your merchant rules">
          {rules.map((r) => {
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-bg px-3 py-2">
                {/* On a phone: the merchant, then its category and delete below; wider: one line. */}
                <span className="min-w-0 flex-1 basis-full sm:basis-0">
                  <span className="block truncate font-extrabold">{r.merchant}</span>
                  <span className="block text-[13px] text-mute">{ORIGINS[r.origin]}</span>
                </span>
                <div className="min-w-0 flex-1 sm:w-52 sm:flex-none">
                  <label className="sr-only" htmlFor={`rule-${r.id}`}>
                    Category for {r.merchant}
                  </label>
                  <select
                    id={`rule-${r.id}`}
                    value={r.category}
                    disabled={busy !== null}
                    onChange={(e) => {
                      const next = categoryOf(categories, e.target.value)
                      void run(r.id, async () => {
                        await saveMerchantRule(client, r.merchant, next.id)
                        return `${r.merchant} will be ${next.emoji} ${next.name} from now on`
                      })
                    }}
                    className={`${inputClass} min-h-10 text-sm`}
                  >
                    {pickableCategories(categories, r.category).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.emoji} {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  variant="plain"
                  disabled={busy !== null}
                  onClick={() =>
                    void run(r.id, async () => {
                      await deleteMerchantRule(client, r.id)
                      return `Rule for ${r.merchant} deleted`
                    })
                  }
                  aria-label={`Delete the rule for ${r.merchant}`}
                  className="min-h-9 px-2 text-badi"
                >
                  <TrashIcon className="size-4" />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      <form onSubmit={add} noValidate aria-label="Add a merchant rule" className="grid gap-2 rounded-xl border border-dashed border-line p-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <div className="grid gap-1">
          <label htmlFor={ids.merchant} className={labelClass}>
            Merchant
          </label>
          <input
            id={ids.merchant}
            value={merchant}
            onChange={(e) => setMerchant(e.target.value)}
            maxLength={MERCHANT_MAX}
            placeholder="Starbucks"
            autoComplete="off"
            disabled={busy !== null}
            aria-invalid={!!problem || undefined}
            aria-describedby={problem ? ids.merchantError : undefined}
            className={inputClass}
          />
        </div>
        <div className="grid gap-1">
          <label htmlFor={ids.category} className={labelClass}>
            Category
          </label>
          <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value)} disabled={busy !== null} className={inputClass}>
            <option value="">Pick one</option>
            {pickable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.emoji} {p.name}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" loading={busy === 'new'}>
          Save rule
        </Button>
        <div className="sm:col-span-3">
          <FieldError id={ids.merchantError}>{problem}</FieldError>
        </div>
      </form>
    </div>
  )
}
