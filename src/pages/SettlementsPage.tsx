import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ledgerPath, PaymentRow } from '../components/ledger/LedgerParts'
import { PaymentActions, RecordPaymentDialog, type PaymentPerson } from '../components/ledger/PaymentDialog'
import { groupView } from '../components/ledger/PersonalLedgerParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Button } from '../components/ui'
import { groupPlansSource, myRoundTransfersSource, personalLedgerSource } from '../data/ledger'
import { MONEY_KINDS, useRefreshOnNotification } from '../data/notifications'
import { useSource } from '../data/source'
import type { GroupPlan } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { mySettlementPlan, personalNamer, type PersonalBooks, type PersonalGroup } from '../lib/personalLedger'
import type { MyRoundTransfer } from '../lib/settlementRounds'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Settling up, across all your groups: payments waiting for you to confirm, who you owe and who owes
 * you (your part in each group's settlement plan, worked out from everyone's balances), and every
 * payment you've made or received.
 */
export function SettlementsPage() {
  usePageTitle('Settlements')
  const books = useSource(personalLedgerSource)
  const plans = useSource(groupPlansSource)
  const rounds = useSource(myRoundTransfersSource)
  const refresh = () => {
    books.refresh()
    plans.refresh()
    rounds.refresh()
  }
  // A payment recorded or confirmed, an expense approved, a plan made: live.
  useRefreshOnNotification(refresh, MONEY_KINDS)
  return (
    <>
      <PageHeader kicker="Getting even" title="Settlements">
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          Who you owe and who owes you in each group, and the payments between you. A payment counts once whoever received it confirms it.
        </p>
      </PageHeader>
      {(books.status === 'loading' || (books.status === 'ready' && plans.status === 'loading')) && <Skeleton className="h-72 rounded-2xl" />}
      {books.status === 'error' && <SectionError message={books.message} onRetry={books.retry} />}
      {books.status === 'ready' && plans.status === 'error' && <SectionError message={plans.message} onRetry={plans.retry} />}
      {books.status === 'ready' && books.data && plans.status === 'ready' && (
        <Settlements books={books.data} plans={plans.data} rounds={rounds.status === 'ready' ? rounds.data : null} refresh={refresh} />
      )}
    </>
  )
}

function Settlements({ books, plans, rounds, refresh }: { books: PersonalBooks; plans: GroupPlan[]; rounds: MyRoundTransfer[] | null; refresh: () => void }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  // Everyone in your books, and everyone with a balance in your groups (whom the plan may ask you to pay).
  const people = useMemo(() => {
    const byId = new Map(books.members.map((m) => [m.memberId, m]))
    for (const p of plans) for (const m of p.members) if (!byId.has(m.memberId)) byId.set(m.memberId, m)
    return [...byId.values()]
  }, [books, plans])
  const nameOf = useMemo(() => personalNamer({ members: people }, me), [people, me])
  const groups = new Map(books.groups.map((g) => [g.groupId, g]))
  const owing = useMemo(() => mySettlementPlan(books, plans), [books, plans])
  const mine = new Set(books.groups.map((g) => g.memberId))
  const waitingForYou = books.settlements.filter((s) => s.status === 'pending' && mine.has(s.toId))
  const waitingForOthers = books.settlements.filter((s) => s.status === 'pending' && !mine.has(s.toId))
  const history = books.settlements.filter((s) => s.status !== 'pending')
  const [paying, setPaying] = useState<{ group: PersonalGroup; initial: { direction: 'paid' | 'received'; otherId: string; amountPaise: number } } | null>(null)
  const peopleIn = (group: PersonalGroup): PaymentPerson[] =>
    people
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

      {rounds && rounds.length > 0 && (
        <SectionCard id="settlements-rounds" title="Settle-up rounds" subtitle="Your payments in groups that have finalized their expenses: pay by the plan">
          <ul className="m-0 grid list-none gap-2 p-0">
            {rounds.map((t) => {
              const group = groups.get(t.groupId)
              const youPay = group ? t.fromId === group.memberId : false
              const other = t.other.name ?? (youPay ? 'them' : 'Someone')
              const left = Math.max(0, t.amountPaise - t.paidPaise - t.pendingPaise)
              return (
                <li key={t.transferId} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5" data-round-transfer={t.transferId}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-extrabold">{youPay ? `You pay ${other}` : `${other} pays you`}</span>
                    <span className="block text-[13px] text-mute">
                      {group?.name ?? 'A group'} · round {t.roundNumber} · {formatPaise(t.paidPaise)} of {formatPaise(t.amountPaise)} paid
                      {t.pendingPaise > 0 ? ` · ${formatPaise(t.pendingPaise)} waiting to be confirmed` : ''}
                    </span>
                  </span>
                  <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(left)}</b>
                  <Link
                    to={`/app/groups/${t.groupId}/settle`}
                    aria-label={`${youPay && left > 0 ? `Pay ${other}` : 'Open settle up'} in ${group?.name ?? 'the group'}`}
                    className="inline-flex min-h-9 items-center rounded-xl border border-line bg-chip px-3 text-sm font-extrabold shadow-soft"
                  >
                    {youPay && left > 0 ? 'Pay' : 'Open'}
                  </Link>
                </li>
              )
            })}
          </ul>
        </SectionCard>
      )}

      <SectionCard
        id="settlements-debts"
        title="Who you owe, and who owes you"
        subtitle="Your part in each group's settlement plan: worked out from everyone's balances and simplified into as few payments as it takes"
      >
        {owing.length === 0 ? (
          <EmptyState emoji="🤝" title="You're settled up with everyone" compact />
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
            {owing.map(({ group, transfer }) => {
              const youOwe = transfer.fromId === group.memberId
              const other = youOwe ? transfer.toId : transfer.fromId
              const waiting = books.settlements
                .filter((x) => x.status === 'pending' && x.fromId === transfer.fromId && x.toId === transfer.toId)
                .reduce((sum, x) => sum + x.amountPaise, 0)
              return (
                <li key={`${group.groupId}-${transfer.fromId}-${transfer.toId}`} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block font-extrabold">{youOwe ? `You owe ${nameOf(other)}` : `${nameOf(other)} owes you`}</span>
                    <Link to={ledgerPath(group.groupId)} className="text-[13px] text-mute underline-offset-2 hover:underline">
                      {group.name}
                    </Link>
                    {waiting > 0 && <span className="block text-[12px] font-bold text-mute">{formatPaise(waiting)} waiting to be confirmed</span>}
                  </span>
                  <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(transfer.amountPaise)}</b>
                  {group.groupStatus === 'active' && group.membershipStatus === 'active' && (
                    <Button
                      onClick={() => setPaying({ group, initial: { direction: youOwe ? 'paid' : 'received', otherId: other, amountPaise: transfer.amountPaise } })}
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
        <p className="mt-3 mb-0 text-[13px] text-mute">
          In each group, whoever owes the most pays whoever is owed the most, then the next, until everyone is even. You may be asked to pay
          someone you didn't share an expense with: only each person's balance matters. Open a group's ledger to see the whole plan.
        </p>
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
