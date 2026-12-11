import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { GroupBadge, GroupStatusBadge } from '../components/groups/GroupVisuals'
import { ChevronRightIcon, PlusIcon } from '../components/icons'
import { ledgerPath, NetPill, Signed, Stat } from '../components/ledger/LedgerParts'
import { PaymentActions } from '../components/ledger/PaymentDialog'
import { TransactionRow } from '../components/ledger/PersonalLedgerParts'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { BalancePill, EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Button, cx } from '../components/ui'
import { ledgerGroupsSource, personalLedgerSource } from '../data/ledger'
import { useSource } from '../data/source'
import { memberCountLabel, type Group } from '../lib/groups'
import { formatLedgerDate, formatSigned } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import {
  activeFilterCount,
  filterOptions,
  matches,
  NO_FILTERS,
  openingBalance,
  personalNamer,
  personalTransactions,
  showsRunningBalance,
  standing,
  totals,
  TRANSACTION_TYPE_KEYS,
  TRANSACTION_TYPES,
  type LedgerFilters,
  type PersonalBooks,
  type TransactionType,
} from '../lib/personalLedger'
import { usePageTitle } from '../lib/usePageTitle'


export const newPersonalExpensePath = '/app/expenses/personal/new'

/* Filters live in the address, so they survive going back and can be linked to. */
const PARAMS: Record<keyof LedgerFilters, string> = { from: 'from', to: 'to', scope: 'scope', category: 'category', groupId: 'group', type: 'type', status: 'status' }

function readFilters(params: URLSearchParams): LedgerFilters {
  const pick = <T extends string>(key: keyof LedgerFilters, allowed: readonly T[], fallback: T): T => {
    const v = params.get(PARAMS[key])
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback
  }
  const date = (key: 'from' | 'to') => {
    const v = params.get(PARAMS[key]) ?? ''
    return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : ''
  }
  return {
    from: date('from'),
    to: date('to'),
    scope: pick('scope', ['all', 'personal', 'group'] as const, 'all'),
    // A group category, a built-in personal one, or one of yours (an id).
    category: /^[a-z0-9-]{2,40}$/.test(params.get(PARAMS.category) ?? '') ? params.get(PARAMS.category)! : 'all',
    groupId: params.get(PARAMS.groupId) ?? 'all',
    type: pick('type', ['all', ...TRANSACTION_TYPE_KEYS], 'all'),
    status: pick('status', ['all', 'confirmed', 'pending'] as const, 'all'),
  }
}

function writeFilters(f: LedgerFilters): URLSearchParams {
  const out = new URLSearchParams()
  for (const key of Object.keys(PARAMS) as (keyof LedgerFilters)[]) {
    const v = f[key]
    if (v && v !== NO_FILTERS[key]) out.set(PARAMS[key], v)
  }
  return out
}

/**
 * Your ledger: every money event that affects you, personal and shared, in one place. Built from
 * your journal postings (get_personal_ledger); no balance is stored anywhere. Below it, every
 * group's own ledger.
 */
export function LedgersPage() {
  usePageTitle('Your ledger')
  const books = useSource(personalLedgerSource)
  const groups = useSource(ledgerGroupsSource)
  // Confirming or declining a payment changes both your ledger and your groups' balances.
  const refresh = () => {
    books.refresh()
    groups.refresh()
  }
  return (
    <>
      <PageHeader
        kicker="Everything that touches your money"
        title="Your ledger"
        actions={
          <Link to={newPersonalExpensePath} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
            <PlusIcon className="size-4" /> Personal expense
          </Link>
        }
      >
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          Your own expenses, your shares of group expenses, what you paid for others, payments to settle up and refunds, from the same journal
          entries as every group's books. Open any transaction to see exactly how it was worked out.
        </p>
      </PageHeader>
      {books.status === 'loading' && <LedgerSkeleton />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && books.data && <PersonalLedger books={books.data} refresh={refresh} />}
      <GroupLedgers groups={groups} />
    </>
  )
}

function PersonalLedger({ books, refresh }: { books: PersonalBooks; refresh: () => void }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const [params, setParams] = useSearchParams()
  // The filters are state (so quick changes build on each other), mirrored in the address.
  const [filters, setFilterState] = useState<LedgerFilters>(() => readFilters(params))
  const setFilters = (patch: Partial<LedgerFilters>) => setFilterState((f) => ({ ...f, ...patch }))
  const clearFilters = () => setFilterState(NO_FILTERS)
  useEffect(() => {
    setParams(writeFilters(filters), { replace: true })
  }, [filters, setParams])
  const nameOf = useMemo(() => personalNamer(books, me), [books, me])
  const all = useMemo(() => personalTransactions(books, me), [books, me])
  const where = useMemo(() => standing(books), [books])
  const options = useMemo(() => filterOptions(books), [books])
  const confirmed = all.confirmed.filter((t) => matches(t, { ...filters, status: filters.status === 'pending' ? 'pending' : 'confirmed' }))
  const pending = all.pending.filter((t) => matches(t, { ...filters, status: filters.status === 'confirmed' ? 'confirmed' : 'pending' }))
  const showBalance = showsRunningBalance(filters)
  const shown = totals(confirmed)
  const filterCount = activeFilterCount(filters)
  const empty = all.confirmed.length === 0 && all.pending.length === 0
  const opening = openingBalance(all.confirmed, filters.from)
  const waiting = all.pending.reduce((s, t) => s + t.amountPaise, 0)

  return (
    <div className="grid gap-[18px]">
      <SectionCard id="ledger-standing" title="Where you stand" subtitle="From every posting on your accounts, across all your groups">
        <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-4">
          <Stat label="Balance with others" caption={`Across ${books.groups.length} ${books.groups.length === 1 ? 'group' : 'groups'}`}>
            <NetPill paise={where.balancePaise} you className="text-[15px]" />
          </Stat>
          <Stat label="You owe" caption="In groups where you're behind">
            {formatPaise(where.youOwePaise)}
          </Stat>
          <Stat label="Owed to you" caption="In groups where you're ahead">
            {formatPaise(where.owedToYouPaise)}
          </Stat>
          <Stat label="Pending" caption={all.pending.length ? `${all.pending.length} not counted yet` : 'Nothing waiting'}>
            {formatPaise(waiting)}
          </Stat>
        </ul>
      </SectionCard>

      {!empty && (
        <SectionCard
          id="ledger-filters"
          title="Filters"
          subtitle={filterCount ? `${filterCount} ${filterCount === 1 ? 'filter' : 'filters'} on` : 'Showing everything'}
          action={
            filterCount ? (
              <Button variant="plain" onClick={clearFilters} className="min-h-9 px-2 text-sm underline">
                Clear filters
              </Button>
            ) : undefined
          }
        >
          <Filters filters={filters} setFilters={setFilters} options={options} />
        </SectionCard>
      )}

      {!empty && filters.status !== 'pending' && (
        <SectionCard
          id="ledger-totals"
          title="In this view"
          subtitle={`${shown.count} confirmed ${shown.count === 1 ? 'transaction' : 'transactions'}. What you spent is your personal expenses and your shares, less refunds on them. Personal expenses are only in your own books: they never change a group's balances.`}
        >
          <dl className="m-0 grid gap-x-8 text-sm sm:grid-cols-2">
            <Total label="You spent" strong>
              {formatPaise(shown.spentPaise)}
            </Total>
            <Total label="Effect on your balance with others" strong>
              <Signed paise={shown.balancePaise} />
            </Total>
            <Total label="Personal spending (just you)">{formatPaise(shown.personalSpentPaise)}</Total>
            <Total label="Group spending (your part)">{formatPaise(shown.groupSpentPaise)}</Total>
            {(['personal_expense', 'group_share', 'paid_for_others', 'refund', 'settlement_paid', 'settlement_received'] as TransactionType[]).map((t) => (
              <Total key={t} label={TRANSACTION_TYPES[t].plural}>
                {formatPaise(shown.byType[t])}
              </Total>
            ))}
          </dl>
        </SectionCard>
      )}

      {empty ? (
        <SectionCard id="ledger-transactions" title="Transactions">
          <EmptyState
            emoji="📒"
            title="Nothing in your ledger yet"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Link to={newPersonalExpensePath} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
                  Add a personal expense
                </Link>
                <Link to={NAV.groups.to} className="inline-flex min-h-11 items-center rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
                  Go to groups
                </Link>
              </div>
            }
          >
            Your expenses, your shares of group expenses, payments and refunds will all show up here.
          </EmptyState>
        </SectionCard>
      ) : (
        <>
          {filters.status !== 'confirmed' && (all.pending.length > 0 || filters.status === 'pending') && (
            <SectionCard id="ledger-pending" title="Pending" subtitle="Not counted in any balance until they're approved or confirmed">
              {pending.length === 0 ? (
                <EmptyState emoji="⏳" title={all.pending.length ? 'Nothing pending matches these filters' : 'Nothing waiting'} compact />
              ) : (
                <ul className="m-0 grid list-none gap-2 p-0">
                  {pending.map((t) => {
                    const s = t.settlementId ? books.settlements.find((x) => x.id === t.settlementId) : undefined
                    return (
                      <li key={t.key}>
                        <TransactionRow
                          tx={t}
                          books={books}
                          nameOf={nameOf}
                          showBalance={false}
                          actions={
                            s && t.group ? (
                              <PaymentActions
                                settlement={s}
                                myMemberId={t.group.memberId}
                                myUserId={me}
                                payerName={nameOf(s.fromId)}
                                onDone={refresh}
                                disabled={t.group.groupStatus !== 'active'}
                              />
                            ) : undefined
                          }
                        />
                      </li>
                    )
                  })}
                </ul>
              )}
            </SectionCard>
          )}

          {filters.status !== 'pending' && (
            <SectionCard id="ledger-transactions" title="Transactions" subtitle="Confirmed, newest first. Open one for its full breakdown.">
              {confirmed.length === 0 ? (
                <EmptyState
                  emoji="🔎"
                  title="Nothing matches these filters"
                  compact
                  action={
                    <Button onClick={clearFilters} className="min-h-10 px-3 text-sm">
                      Clear filters
                    </Button>
                  }
                />
              ) : (
                <>
                  <ul className="m-0 grid list-none gap-2 p-0">
                    {confirmed.map((t) => (
                      <li key={t.key}>
                        <TransactionRow tx={t} books={books} nameOf={nameOf} showBalance={showBalance} />
                      </li>
                    ))}
                  </ul>
                  <p className="mt-3 mb-0 text-[13px] text-mute" data-testid="balance-note">
                    {showBalance
                      ? filters.from
                        ? `Balance with others before ${formatLedgerDate(filters.from)}: ${formatSigned(opening)}. Each balance is after that transaction.`
                        : `Balance with others starts at ${formatPaise(0)}; each balance is after that transaction, and the newest is where you stand.`
                      : 'The running balance is shown when every transaction is listed (or only dates are filtered).'}
                  </p>
                </>
              )}
            </SectionCard>
          )}
        </>
      )}
    </div>
  )
}

/** A line of the totals: label, then the amount. */
function Total({ label, strong, children }: { label: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line py-2">
      <dt className={strong ? 'font-extrabold' : 'text-mute'}>{label}</dt>
      <dd className={cx('m-0 tabular-nums', strong ? 'text-base font-black' : 'font-extrabold')}>{children}</dd>
    </div>
  )
}

function Filter({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1 text-[13px] font-extrabold">
      {label}
      {children}
    </label>
  )
}

const control = cx(
  'min-h-11 w-full min-w-0 rounded-[10px] border border-line bg-bg px-2.5 text-sm font-semibold outline-none',
  'focus:border-bar focus:ring-2 focus:ring-bar/40',
)

function Filters({
  filters,
  setFilters,
  options,
}: {
  filters: LedgerFilters
  setFilters: (patch: Partial<LedgerFilters>) => void
  options: ReturnType<typeof filterOptions>
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="grid gap-3">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Filter label="From">
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setFilters({ from: e.target.value })} className={control} />
        </Filter>
        <Filter label="To">
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setFilters({ to: e.target.value })} className={control} />
        </Filter>
        <Filter label="Personal or group">
          <select value={filters.scope} onChange={(e) => setFilters({ scope: e.target.value as LedgerFilters['scope'], groupId: e.target.value === 'personal' ? 'all' : filters.groupId })} className={control}>
            <option value="all">Both</option>
            <option value="personal">Personal</option>
            <option value="group">Group</option>
          </select>
        </Filter>
        <Filter label="Transaction type">
          <select value={filters.type} onChange={(e) => setFilters({ type: e.target.value as LedgerFilters['type'] })} className={control}>
            <option value="all">All types</option>
            {TRANSACTION_TYPE_KEYS.map((t) => (
              <option key={t} value={t}>
                {TRANSACTION_TYPES[t].plural}
              </option>
            ))}
          </select>
        </Filter>
        {(open || filters.category !== 'all' || filters.groupId !== 'all' || filters.status !== 'all') && (
          <>
            <Filter label="Category">
              <select value={filters.category} onChange={(e) => setFilters({ category: e.target.value as LedgerFilters['category'] })} className={control}>
                <option value="all">All categories</option>
                {options.categories.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.emoji} {c.label}
                  </option>
                ))}
              </select>
            </Filter>
            <Filter label="Group">
              <select value={filters.groupId} onChange={(e) => setFilters({ groupId: e.target.value, scope: e.target.value === 'all' ? filters.scope : 'group' })} className={control}>
                <option value="all">All groups</option>
                {options.groups.map((g) => (
                  <option key={g.groupId} value={g.groupId}>
                    {g.emoji ? `${g.emoji} ` : ''}
                    {g.name}
                  </option>
                ))}
              </select>
            </Filter>
            <Filter label="Payment status">
              <select value={filters.status} onChange={(e) => setFilters({ status: e.target.value as LedgerFilters['status'] })} className={control}>
                <option value="all">Confirmed and pending</option>
                <option value="confirmed">Confirmed</option>
                <option value="pending">Pending</option>
              </select>
            </Filter>
          </>
        )}
      </div>
      {!(open || filters.category !== 'all' || filters.groupId !== 'all' || filters.status !== 'all') && (
        <Button variant="plain" onClick={() => setOpen(true)} className="min-h-9 justify-self-start px-0 text-sm underline" aria-expanded={false}>
          More filters: category, group, payment status
        </Button>
      )}
    </div>
  )
}

/** Every group's own ledger, with your balance in each. */
function GroupLedgers({ groups }: { groups: ReturnType<typeof useSource<Group[]>> }) {
  return (
    <SectionCard id="ledgers-list" title="Group ledgers" subtitle="Each group's books: who paid what, who owes whom, and how every balance was worked out" className="mt-[18px]">
      {groups.status === 'loading' && (
        <div aria-busy="true" className="grid gap-2">
          <span role="status" className="sr-only">
            Loading your ledgers
          </span>
          <Skeleton className="h-16" />
          <Skeleton className="h-16" />
        </div>
      )}
      {groups.status === 'error' && <SectionError message={groups.message} onRetry={groups.retry} />}
      {groups.status === 'ready' && groups.data.length === 0 && (
        <EmptyState
          emoji="📒"
          title="No group ledgers yet"
          action={
            <Link to={NAV.groups.to} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
              Go to groups
            </Link>
          }
        >
          Every group has a ledger. Create or join a group to start one.
        </EmptyState>
      )}
      {groups.status === 'ready' && groups.data.length > 0 && (
        <ul className="m-0 grid list-none gap-2 p-0">
          {groups.data.map((g) => (
            <li key={g.id}>
              <Link
                to={ledgerPath(g.id)}
                className="flex min-h-16 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
              >
                <GroupBadge emoji={g.emoji} theme={g.theme} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-extrabold">{g.name}</span>
                    {g.status === 'archived' && <GroupStatusBadge status={g.status} />}
                  </span>
                  <span className="block text-[13px] text-mute">
                    {formatPaise(g.totalSpentPaise)} spent · {memberCountLabel(g.memberCount)}
                  </span>
                </span>
                <BalancePill paise={g.myBalancePaise} />
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  )
}

function LedgerSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-[18px]">
      <span role="status" className="sr-only">
        Loading your ledger
      </span>
      <Skeleton className="h-36 rounded-2xl" />
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  )
}
