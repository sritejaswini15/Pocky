import { Link } from 'react-router'
import { ChevronRightIcon, PlusIcon, ScanIcon } from '../components/icons'
import { personalExpenseEditPath } from '../components/ledger/PersonalLedgerParts'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { myReviewsSource } from '../data/approvals'
import { personalLedgerSource } from '../data/ledger'
import { useSource } from '../data/source'
import type { ReviewItem } from '../lib/approvals'
import { EXPENSE_CATEGORIES, type ExpenseCategory } from '../lib/expenses'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'
import { newPersonalExpensePath } from './LedgersPage'

/**
 * Expenses: add a personal expense or a group one; the group expenses waiting for you (to answer,
 * or yours to correct: Phase 8); and your personal expenses, each one to change or delete. (Group
 * expenses live in their groups; everything is together in your ledger.)
 */
export function ExpensesPage() {
  usePageTitle('Expenses')
  const books = useSource(personalLedgerSource)
  const mine = books.status === 'ready' && books.data ? books.data.personalExpenses.filter((e) => e.status === 'recorded') : []
  const total = mine.reduce((s, e) => s + e.amountPaise, 0)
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
      <SectionCard
        id="personal-expenses"
        title="Your personal expenses"
        subtitle={mine.length ? `${mine.length} ${mine.length === 1 ? 'expense' : 'expenses'}, ${formatPaise(total)} in all. Only you can see them.` : 'Only you can see them.'}
        action={
          <Link to={NAV.ledgers.to} className="inline-flex min-h-9 shrink-0 items-center gap-1 text-sm font-extrabold underline-offset-2 hover:underline">
            Your ledger <ChevronRightIcon aria-hidden="true" className="size-4" />
          </Link>
        }
      >
        {books.status === 'loading' && (
          <div aria-busy="true" className="grid gap-2">
            <span role="status" className="sr-only">
              Loading your expenses
            </span>
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        )}
        {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
        {books.status === 'ready' && mine.length === 0 && (
          <EmptyState
            emoji="🧾"
            title="No personal expenses yet"
            action={
              <Link to={newPersonalExpensePath} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
                Add your first
              </Link>
            }
          >
            Log what you pay for yourself, and it shows up in your ledger next to your group expenses.
          </EmptyState>
        )}
        {mine.length > 0 && (
          <ul className="m-0 grid list-none gap-2 p-0">
            {mine.map((e) => (
              <li key={e.id}>
                <Link
                  to={personalExpenseEditPath(e.id)}
                  aria-label={`Edit ${e.title}`}
                  className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
                >
                  <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
                    {EXPENSE_CATEGORIES[e.category].emoji}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-extrabold">{e.title}</span>
                    <span className="block text-[13px] text-mute">
                      {formatLedgerDate(e.date)} · {EXPENSE_CATEGORIES[e.category].label}
                    </span>
                  </span>
                  <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(e.amountPaise)}</b>
                  <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <Link
        to="/app/receipts"
        className="mt-[18px] flex min-h-14 items-center gap-3 rounded-2xl border border-line bg-panel p-4 shadow-soft hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
      >
        <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-chip text-xl">
          🧾
        </span>
        <span className="grid flex-1 gap-0.5">
          <span className="font-extrabold">Your receipts</span>
          <span className="text-[13px] text-mute">Bills you've scanned, to check and confirm.</span>
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
      </Link>
    </>
  )
}

const categoryOf = (key: string) => EXPENSE_CATEGORIES[(key in EXPENSE_CATEGORIES ? key : 'other') as ExpenseCategory]

/** Group expenses waiting for you: shown only when there are some. */
function ReviewsCard() {
  const reviews = useSource(myReviewsSource)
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
