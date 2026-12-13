import { useId, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { inputClass } from '../components/expenses/fields'
import { personalCategoriesPath, PersonalExpenseRow } from '../components/expenses/PersonalExpenseParts'
import { ChevronRightIcon, PlusIcon, ScanIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Button, Notice } from '../components/ui'
import { myReviewsSource } from '../data/approvals'
import { personalLedgerSource } from '../data/ledger'
import { MONEY_KINDS, useRefreshOnNotification } from '../data/notifications'
import { useSource } from '../data/source'
import type { ReviewItem } from '../lib/approvals'
import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../lib/expenses'
import { formatPaise } from '../lib/money'
import {
  activeExpenseFilterCount,
  amountRange,
  filterPersonalExpenses,
  NO_EXPENSE_FILTERS,
  PAYMENT_METHOD_KEYS,
  PAYMENT_METHODS,
  readExpenseFilters,
  usedCategories,
  writeExpenseFilters,
  type ExpenseFilters,
} from '../lib/personalExpenses'
import type { PersonalBooks } from '../lib/personalLedger'
import { usePageTitle } from '../lib/usePageTitle'
import { newPersonalExpensePath } from './LedgersPage'

/**
 * Expenses: add a personal expense or a group one; the group expenses waiting for you (to answer,
 * or yours to correct: Phase 8); and the history of your personal expenses (Phase 9A), in date
 * order, filtered by date, category, merchant, amount and how you paid; each one opens to change or
 * delete. (Group expenses live in their groups; everything is together in your ledger.)
 */
export function ExpensesPage() {
  usePageTitle('Expenses')
  const books = useSource(personalLedgerSource)
  useRefreshOnNotification(books.refresh, MONEY_KINDS)
  return (
    <>
      <PageHeader
        kicker="Every rupee, accounted for"
        title="Expenses"
        actions={
          <div className="flex flex-wrap gap-2">
            <Link to={newPersonalExpensePath} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
              <PlusIcon className="size-4" /> Personal expense
            </Link>
            <Link to="/app/expenses/new" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
              <PlusIcon className="size-4" /> Group expense
            </Link>
            <Link to="/app/receipts/new" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
              <ScanIcon className="size-4" /> Scan bill
            </Link>
          </div>
        }
      />
      <ReviewsCard />
      <PersonalHistory books={books} />
      <div className="mt-[18px] grid gap-[18px] sm:grid-cols-2">
        <ShortcutCard to={personalCategoriesPath} emoji="🏷️" title="Categories and rules">
          Your own categories, and the merchants you've taught us.
        </ShortcutCard>
        <ShortcutCard to="/app/receipts" emoji="🧾" title="Your receipts">
          Bills you've scanned, to check and confirm.
        </ShortcutCard>
      </div>
    </>
  )
}

function ShortcutCard({ to, emoji, title, children }: { to: string; emoji: string; title: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      className="flex min-h-14 items-center gap-3 rounded-2xl border border-line bg-panel p-4 shadow-soft hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
    >
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-chip text-xl">
        {emoji}
      </span>
      <span className="grid flex-1 gap-0.5">
        <span className="font-extrabold">{title}</span>
        <span className="text-[13px] text-mute">{children}</span>
      </span>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
    </Link>
  )
}

const EMPTY_BOOKS: PersonalBooks = { groups: [], members: [], entries: [], expenses: [], refunds: [], settlements: [], personalExpenses: [], personalEntries: [], personalCategories: [] }

const filterLabel = 'grid gap-1 text-[13px] font-extrabold'
const filterInput = `${inputClass} min-h-10 text-sm`

/** Your personal expenses, with filters kept in the address (so they survive going back). */
function PersonalHistory({ books: resource }: { books: ReturnType<typeof useSource<PersonalBooks | null>> }) {
  const [params, setParams] = useSearchParams()
  const books: PersonalBooks = resource.status === 'ready' && resource.data ? resource.data : EMPTY_BOOKS
  const filters = readExpenseFilters(params)
  // From the address as it is now, not as it was rendered: changes in quick succession all count.
  const set = (patch: Partial<ExpenseFilters>) => setParams((now) => writeExpenseFilters({ ...readExpenseFilters(now), ...patch }), { replace: true })
  const ids = { from: useId(), to: useId(), category: useId(), merchant: useId(), min: useId(), max: useId(), method: useId(), sort: useId(), amountError: useId() }

  const recorded = books.personalExpenses.filter((e) => e.status === 'recorded')
  const shown = filterPersonalExpenses(books.personalExpenses, filters)
  const total = shown.reduce((s, e) => s + e.amountPaise, 0)
  const active = activeExpenseFilterCount(filters)
  const range = amountRange(filters)
  const categories = usedCategories(recorded, books.personalCategories)
  // A category in the address that no expense uses any more still shows, so it can be cleared.
  const categoryChoices =
    filters.category !== 'all' && !categories.some((c) => c.id === filters.category)
      ? [...categories, ...books.personalCategories.filter((c) => c.id === filters.category)]
      : categories

  const subtitle =
    recorded.length === 0
      ? 'Only you can see them.'
      : active
        ? `${shown.length} of ${recorded.length} ${recorded.length === 1 ? 'expense' : 'expenses'} match, ${formatPaise(total)} in all.`
        : `${recorded.length} ${recorded.length === 1 ? 'expense' : 'expenses'}, ${formatPaise(total)} in all. Only you can see them.`

  return (
    <SectionCard
      id="personal-expenses"
      title="Your personal expenses"
      subtitle={subtitle}
      action={
        <Link to={NAV.ledgers.to} className="inline-flex min-h-9 shrink-0 items-center gap-1 text-sm font-extrabold underline-offset-2 hover:underline">
          Your ledger <ChevronRightIcon aria-hidden="true" className="size-4" />
        </Link>
      }
    >
      {resource.status === 'loading' ? (
        <div aria-busy="true" className="grid gap-2">
          <span role="status" className="sr-only">
            Loading your expenses
          </span>
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
        </div>
      ) : resource.status === 'error' ? (
        <SectionError message={resource.message} onRetry={resource.retry} />
      ) : recorded.length === 0 ? (
        <EmptyState
          emoji="🧾"
          title="No personal expenses yet"
          action={
            <Link to={newPersonalExpensePath} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
              Add your first
            </Link>
          }
        >
          Log what you pay for yourself, and it shows up in your ledger next to your group expenses, kept apart from them.
        </EmptyState>
      ) : (
        <>
          <form role="search" aria-label="Filter your expenses" onSubmit={(e) => e.preventDefault()} className="mb-3 grid gap-3 rounded-xl border border-line bg-bg p-3">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <label htmlFor={ids.from} className={filterLabel}>
                From
                <input id={ids.from} type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set({ from: e.target.value })} className={filterInput} />
              </label>
              <label htmlFor={ids.to} className={filterLabel}>
                To
                <input id={ids.to} type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set({ to: e.target.value })} className={filterInput} />
              </label>
              <label htmlFor={ids.category} className={filterLabel}>
                Category
                <select id={ids.category} value={filters.category} onChange={(e) => set({ category: e.target.value })} className={filterInput}>
                  <option value="all">All categories</option>
                  {categoryChoices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.emoji} {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor={ids.method} className={filterLabel}>
                Paid by
                <select id={ids.method} value={filters.method} onChange={(e) => set({ method: e.target.value as ExpenseFilters['method'] })} className={filterInput}>
                  <option value="all">Any way</option>
                  {PAYMENT_METHOD_KEYS.map((m) => (
                    <option key={m} value={m}>
                      {PAYMENT_METHODS[m].emoji} {PAYMENT_METHODS[m].label}
                    </option>
                  ))}
                </select>
              </label>
              <label htmlFor={ids.merchant} className={`${filterLabel} col-span-2`}>
                Merchant
                <input id={ids.merchant} type="search" value={filters.merchant} onChange={(e) => set({ merchant: e.target.value })} placeholder="Any merchant" autoComplete="off" className={filterInput} />
              </label>
              <label htmlFor={ids.min} className={filterLabel}>
                Lowest amount (₹)
                <input
                  id={ids.min}
                  inputMode="decimal"
                  value={filters.min}
                  onChange={(e) => set({ min: e.target.value })}
                  placeholder="0"
                  autoComplete="off"
                  aria-invalid={!!range.problem || undefined}
                  aria-describedby={range.problem ? ids.amountError : undefined}
                  className={filterInput}
                />
              </label>
              <label htmlFor={ids.max} className={filterLabel}>
                Highest amount (₹)
                <input
                  id={ids.max}
                  inputMode="decimal"
                  value={filters.max}
                  onChange={(e) => set({ max: e.target.value })}
                  placeholder="Any"
                  autoComplete="off"
                  aria-invalid={!!range.problem || undefined}
                  aria-describedby={range.problem ? ids.amountError : undefined}
                  className={filterInput}
                />
              </label>
            </div>
            {range.problem && (
              <p id={ids.amountError} className="m-0 text-sm font-bold text-badi">
                {range.problem} The amount range isn't applied.
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={ids.sort} className="inline-flex items-center gap-2 text-[13px] font-extrabold">
                Order
                <select id={ids.sort} value={filters.sort} onChange={(e) => set({ sort: e.target.value === 'oldest' ? 'oldest' : 'newest' })} className={`${filterInput} w-auto`}>
                  <option value="newest">Newest first</option>
                  <option value="oldest">Oldest first</option>
                </select>
              </label>
              {active > 0 && (
                <Button variant="plain" onClick={() => setParams((now) => writeExpenseFilters({ ...NO_EXPENSE_FILTERS, sort: readExpenseFilters(now).sort }), { replace: true })} className="min-h-9 px-2 text-sm underline">
                  Clear filters ({active})
                </Button>
              )}
            </div>
          </form>
          {shown.length === 0 ? (
            <Notice tone="info">No expenses match these filters.</Notice>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0" aria-label="Personal expenses">
              {shown.map((e) => (
                <li key={e.id}>
                  <PersonalExpenseRow expense={e} categories={books.personalCategories} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </SectionCard>
  )
}

const categoryOf = (key: string) => EXPENSE_CATEGORIES[(key in EXPENSE_CATEGORIES ? key : 'other') as ExpenseCategory]

/** Group expenses waiting for you: shown only when there are some. */
function ReviewsCard() {
  const reviews = useSource(myReviewsSource)
  useRefreshOnNotification(reviews.refresh, ['expense_awaiting_approval', 'expense_approved', 'expense_disputed'])
  if (reviews.status === 'error') {
    return (
      <SectionCard id="expense-reviews" title="Waiting for you" className="mb-[18px]">
        <SectionError message={reviews.message} onRetry={reviews.retry} />
      </SectionCard>
    )
  }
  if (reviews.status !== 'ready' || reviews.data.length === 0) return null
  const items = reviews.data
  return (
    <SectionCard
      id="expense-reviews"
      title="Waiting for you"
      subtitle="Group expenses to check before they count in anyone's balance"
      className="mb-[18px]"
    >
      <ul className="m-0 grid list-none gap-2 p-0">
        {items.map((r) => (
          <li key={r.expenseId}>
            <ReviewLink item={r} />
          </li>
        ))}
      </ul>
    </SectionCard>
  )
}

function ReviewLink({ item }: { item: ReviewItem }) {
  const category = categoryOf(item.category)
  const why = item.mineToFix
    ? 'Disputed: yours to correct'
    : item.correction
      ? `A correction (version ${item.version}) to answer`
      : item.status === 'disputed'
        ? 'Disputed by someone: your answer is still needed'
        : 'Waiting for your answer'
  return (
    <Link
      to={`/app/groups/${item.groupId}/expenses/${item.expenseId}`}
      aria-label={`Review ${item.title} in ${item.groupName}`}
      className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
    >
      <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
        {category.emoji}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-extrabold">{item.title}</span>
        <span className="block text-[13px] text-mute">
          {item.groupEmoji ?? '👯'} {item.groupName} · {why}
          {item.mySharePaise !== null && !item.mineToFix ? ` · your share ${formatPaise(item.mySharePaise)}` : ''}
        </span>
      </span>
      <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(item.totalPaise)}</b>
      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
    </Link>
  )
}
