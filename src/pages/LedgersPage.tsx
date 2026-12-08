import { Link } from 'react-router'
import { GroupBadge, GroupStatusBadge } from '../components/groups/GroupVisuals'
import { ChevronRightIcon } from '../components/icons'
import { ledgerPath } from '../components/ledger/LedgerParts'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { BalancePill, EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { ledgerGroupsSource } from '../data/ledger'
import { useSource } from '../data/source'
import { memberCountLabel } from '../lib/groups'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'

/** Every group's ledger, with your balance in each. */
export function LedgersPage() {
  usePageTitle('Ledgers')
  const groups = useSource(ledgerGroupsSource)
  return (
    <>
      <PageHeader kicker="The full history" title="Ledgers">
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          Each group keeps a journal of every approved expense. Open one to see who paid what, who owes whom, and exactly how each balance was
          worked out.
        </p>
      </PageHeader>
      <SectionCard id="ledgers-list" title="Your groups' ledgers">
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
            title="No ledgers yet"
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
    </>
  )
}
