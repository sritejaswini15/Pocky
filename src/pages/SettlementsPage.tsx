import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ledgerPath, PaymentRow } from '../components/ledger/LedgerParts'
import { PaymentActions, RecordPaymentDialog, type PaymentPerson } from '../components/ledger/PaymentDialog'
import { groupView } from '../components/ledger/PersonalLedgerParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Button } from '../components/ui'
import { personalLedgerSource } from '../data/ledger'
import { useSource } from '../data/source'
import { formatPaise } from '../lib/money'
import { myDebts, personalNamer, type PersonalBooks, type PersonalGroup } from '../lib/personalLedger'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Settling up, across all your groups: payments waiting for you to confirm, who you owe and who owes
 * you (person to person, from the entries between you), and every payment you've made or received.
 */
export function SettlementsPage() {
  usePageTitle('Settlements')
  const books = useSource(personalLedgerSource)
  return (
    <>
      <PageHeader kicker="Getting even" title="Settlements">
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          Who you owe and who owes you in each group, and the payments between you. A payment counts once whoever received it confirms it.
        </p>
      </PageHeader>
      {books.status === 'loading' && <Skeleton className="h-72 rounded-2xl" />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && books.data && <Settlements books={books.data} refresh={books.refresh} />}
    </>
  )
}

function Settlements({ books, refresh }: { books: PersonalBooks; refresh: () => void }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const nameOf = useMemo(() => personalNamer(books, me), [books, me])
  const groups = new Map(books.groups.map((g) => [g.groupId, g]))
  const debts = useMemo(() => myDebts(books), [books])
  const mine = new Set(books.groups.map((g) => g.memberId))
  const waitingForYou = books.settlements.filter((s) => s.status === 'pending' && mine.has(s.toId))
  const waitingForOthers = books.settlements.filter((s) => s.status === 'pending' && !mine.has(s.toId))
  const history = books.settlements.filter((s) => s.status !== 'pending')
  const [paying, setPaying] = useState<{ group: PersonalGroup; initial: { direction: 'paid' | 'received'; otherId: string; amountPaise: number } } | null>(null)
  const peopleIn = (group: PersonalGroup): PaymentPerson[] =>
    books.members
      .filter((m) => m.groupId === group.groupId && (m.status === 'active' || m.status === 'pending') && m.memberId !== group.memberId)
      .map((m) => ({ memberId: m.memberId, name: nameOf(m.memberId), invited: m.status === 'pending' }))
  const row = (s: (typeof books.settlements)[number]) => {
    const group = groups.get(s.groupId)
    return (
      <li key={s.id}>
        <p className="mb-1 text-[12px] font-extrabold text-mute">{group?.name}</p>
        <PaymentRow
          ledger={groupView(books, s.groupId)}
          settlement={s}
          nameOf={nameOf}
          highlight={group?.memberId}
          actions={
            group ? (
              <PaymentActions settlement={s} myMemberId={group.memberId} myUserId={me} payerName={nameOf(s.fromId)} onDone={refresh} disabled={group.groupStatus !== 'active'} />
            ) : undefined
          }
        />
      </li>
    )
  }

  return (
    <div className="grid gap-[18px]">
      <SectionCard id="settlements-waiting" title="Waiting for you" subtitle="Payments people say they made you: confirm the ones you got">
        {waitingForYou.length === 0 ? <EmptyState emoji="📭" title="Nothing to confirm" compact /> : <ul className="m-0 grid list-none gap-3 p-0">{waitingForYou.map(row)}</ul>}
      </SectionCard>

      <SectionCard id="settlements-debts" title="Who you owe, and who owes you" subtitle="Person to person in each group, from the expenses, payments and refunds between you">
        {debts.length === 0 ? (
          <EmptyState emoji="🤝" title="You're settled up with everyone" compact />
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
            {debts.map(({ group, debt }) => {
              const youOwe = debt.fromId === group.memberId
              const other = youOwe ? debt.toId : debt.fromId
              return (
                <li key={`${group.groupId}-${debt.fromId}-${debt.toId}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-extrabold">{youOwe ? `You owe ${nameOf(other)}` : `${nameOf(other)} owes you`}</span>
                    <Link to={ledgerPath(group.groupId)} className="text-[13px] text-mute underline-offset-2 hover:underline">
                      {group.name}
                    </Link>
                  </span>
                  <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(debt.amountPaise)}</b>
                  {group.groupStatus === 'active' && group.membershipStatus === 'active' && (
                    <Button
                      onClick={() => setPaying({ group, initial: { direction: youOwe ? 'paid' : 'received', otherId: other, amountPaise: debt.amountPaise } })}
                      className="min-h-9 px-3 text-sm"
                    >
                      {youOwe ? 'Record paying' : 'Record their payment'}
                    </Button>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </SectionCard>

      {waitingForOthers.length > 0 && (
        <SectionCard id="settlements-sent" title="Waiting for others" subtitle="Payments you've made that haven't been confirmed yet">
          <ul className="m-0 grid list-none gap-3 p-0">{waitingForOthers.map(row)}</ul>
        </SectionCard>
      )}

      <SectionCard id="settlements-history" title="Payment history" subtitle="Payments you've made or received, newest first">
        {history.length === 0 ? <EmptyState emoji="💸" title="No payments yet" compact /> : <ul className="m-0 grid list-none gap-3 p-0">{history.map(row)}</ul>}
      </SectionCard>

      {paying && (
        <RecordPaymentDialog
          open
          onClose={() => setPaying(null)}
          groupId={paying.group.groupId}
          myMemberId={paying.group.memberId}
          people={peopleIn(paying.group)}
          initial={paying.initial}
          onRecorded={refresh}
        />
      )}
    </div>
  )
}
