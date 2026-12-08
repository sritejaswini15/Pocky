import { useMemo } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon } from '../components/icons'
import { DebtRow, ExpenseDetails, memberLedgerPath, MemberChip, NetPill, Signed, Stat } from '../components/ledger/LedgerParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton, UnavailableState } from '../components/states'
import { arrivesWith } from '../data/features'
import type { Group } from '../lib/groups'
import { debts, ledgerTotals, memberStatusNote, namer, positions, type GroupLedger } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'
import { useGroupContext } from './groupContext'
import { useGroupLedger } from './useGroupLedger'

/**
 * A group's ledger: where everyone stands, who owes whom, what's waiting for approval, and every
 * approved expense with how it was split and what it posted. Every figure is added up from the
 * group's journal (get_group_ledger); nothing here is stored as a balance.
 */
export function GroupLedgerPage() {
  const { group } = useGroupContext()
  const ledger = useGroupLedger()
  usePageTitle(`${group.name} ledger`)

  return (
    <>
      <BackToGroup group={group} />
      <PageHeader kicker="Group ledger" title={group.name}>
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          Every balance here adds up the group's journal: each approved expense credits whoever paid and debits everyone's share. Changes are
          posted as new entries that undo the old ones, so nothing is ever rewritten.
        </p>
      </PageHeader>
      {ledger.status === 'loading' && <LedgerSkeleton />}
      {ledger.status === 'error' && <SectionError message={ledger.message} onRetry={ledger.retry} />}
      {ledger.status === 'ready' && ledger.data && <Ledger group={group} ledger={ledger.data} />}
      {ledger.status === 'ready' && !ledger.data && (
        <SectionCard id="ledger-missing" title="We couldn't open this ledger">
          <EmptyState emoji="🧭" title="This group's ledger isn't available">
            You may no longer be a member of this group.
          </EmptyState>
        </SectionCard>
      )}
    </>
  )
}

export function BackToGroup({ group, to, label }: { group: Group; to?: string; label?: string }) {
  return (
    <Link to={to ?? `/app/groups/${group.id}`} className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
      <ArrowLeftIcon className="size-4" /> {label ?? group.name}
    </Link>
  )
}

function Ledger({ group, ledger }: { group: Group; ledger: GroupLedger }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const nameOf = useMemo(() => namer(ledger, me), [ledger, me])
  const totals = useMemo(() => ledgerTotals(ledger), [ledger])
  const byMember = useMemo(() => positions(ledger), [ledger])
  const owed = useMemo(() => debts(ledger), [ledger])
  const approved = ledger.expenses.filter((e) => e.status === 'approved')
  const pending = ledger.expenses.filter((e) => e.status === 'pending')
  const myMember = ledger.members.find((m) => m.userId === me) ?? null
  const myBalance = myMember ? (byMember.get(myMember.memberId)?.balancePaise ?? 0) : 0
  const outstanding = owed.reduce((sum, d) => sum + d.amountPaise, 0)
  // Current and invited members always; past members only while they have something in the books.
  const rows = ledger.members.filter((m) => {
    const p = byMember.get(m.memberId)
    return m.status === 'active' || m.status === 'pending' || (p && (p.paidPaise !== 0 || p.sharePaise !== 0 || p.balancePaise !== 0))
  })

  return (
    <div className="grid gap-[18px]">
      <SectionCard id="ledger-overview" title="Group overview" subtitle="Approved expenses only; pending ones are listed separately">
        <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-4">
          <Stat label="Approved spending" caption={countLabel(totals.approvedCount, 'approved expense')}>
            {formatPaise(totals.approvedPaise)}
          </Stat>
          <Stat label="Pending expenses" caption={pending.length ? `${countLabel(totals.pendingCount, 'expense')} awaiting approval` : 'None awaiting approval'}>
            {formatPaise(totals.pendingPaise)}
          </Stat>
          <Stat label="Outstanding settlements" caption={owed.length ? countLabel(owed.length, 'payment') + ' to settle' : 'Everyone is settled up'}>
            {formatPaise(outstanding)}
          </Stat>
          <Stat label="Your balance" caption={myMember ? 'Paid minus your shares' : undefined}>
            {myMember ? <NetPill paise={myBalance} you className="text-[15px]" /> : '—'}
          </Stat>
        </ul>
      </SectionCard>

      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="ledger-members" title="Members" subtitle="What each person paid, their shares, and where that leaves them">
            <div className="-mx-1 overflow-x-auto px-1">
              <table className="w-full min-w-[420px] border-collapse text-left text-sm">
                <caption className="sr-only">Each member's position</caption>
                <thead>
                  <tr className="text-[12px] text-mute">
                    <th scope="col" className="py-1.5 pr-2 font-bold">
                      Member
                    </th>
                    <th scope="col" className="py-1.5 pr-2 text-right font-bold">
                      Paid
                    </th>
                    <th scope="col" className="py-1.5 pr-2 text-right font-bold">
                      Share
                    </th>
                    <th scope="col" className="py-1.5 text-right font-bold">
                      Balance
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((m) => {
                    const p = byMember.get(m.memberId) ?? { paidPaise: 0, sharePaise: 0, balancePaise: 0 }
                    return (
                      <tr key={m.memberId} className="border-t border-line">
                        <th scope="row" className="py-2 pr-2 text-left font-normal">
                          <Link
                            to={memberLedgerPath(group.id, m.memberId)}
                            className="flex min-h-11 items-center gap-1 rounded-lg hover:underline focus-visible:outline-2 focus-visible:outline-bar"
                            aria-label={`${nameOf(m.memberId) === 'You' ? 'Your' : `${nameOf(m.memberId)}'s`} ledger`}
                          >
                            <MemberChip member={m} name={nameOf(m.memberId)} note={memberStatusNote(m)} />
                            <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
                          </Link>
                        </th>
                        <td className="py-2 pr-2 text-right tabular-nums">{formatPaise(p.paidPaise)}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{formatPaise(p.sharePaise)}</td>
                        <td className="py-2 text-right">
                          <Signed paise={p.balancePaise} />
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-line">
                    <th scope="row" className="py-2 pr-2 text-left font-extrabold">
                      Total
                    </th>
                    <td className="py-2 pr-2 text-right font-extrabold tabular-nums">{formatPaise(sumOf(byMember, 'paidPaise'))}</td>
                    <td className="py-2 pr-2 text-right font-extrabold tabular-nums">{formatPaise(sumOf(byMember, 'sharePaise'))}</td>
                    <td className="py-2 text-right font-extrabold tabular-nums">{formatPaise(totals.balancesPaise)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p className="mt-2 mb-0 text-[13px] text-mute">
              Balance = paid − share. Everything paid is someone's share, so the balances always add up to {formatPaise(0)}. Open a member to see
              every entry behind their balance.
            </p>
          </SectionCard>

          <SectionCard id="ledger-history" title="Transaction history" subtitle="Approved expenses, newest first. Open one for its full breakdown.">
            {approved.length === 0 ? (
              <EmptyState
                emoji="🧾"
                title="No approved expenses yet"
                compact
                action={
                  group.status === 'active' ? (
                    <Link
                      to={`/app/expenses/new?group=${encodeURIComponent(group.id)}`}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft"
                    >
                      <PlusIcon className="size-4" /> Add expense
                    </Link>
                  ) : undefined
                }
              >
                Expenses show up here, with every share and how it was worked out, once they're added.
              </EmptyState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {approved.map((e) => (
                  <li key={e.id}>
                    <ExpenseDetails ledger={ledger} expense={e} nameOf={nameOf} />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>

        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="ledger-settlements" title="Outstanding settlements" subtitle="Who owes whom, from the expenses between them">
            {owed.length === 0 ? (
              <EmptyState emoji="🤝" title="Nobody owes anybody" compact>
                {approved.length ? 'Every approved expense is evened out.' : 'Debts appear here as expenses are added.'}
              </EmptyState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {owed.map((d) => (
                  <DebtRow key={`${d.fromId}-${d.toId}`} debt={d} nameOf={nameOf} groupId={group.id} />
                ))}
              </ul>
            )}
            <p className="mt-3 mb-0 text-[13px] text-mute">
              Each person owes whoever paid their share; what two people owe each other is netted. Recording a payment {arrivesWith('settlements').toLowerCase()}.
            </p>
          </SectionCard>

          <SectionCard id="ledger-pending" title="Pending expenses" subtitle="Not in anyone's balance until approved">
            {pending.length === 0 ? (
              <UnavailableState feature="approvals" emoji="⏳" title="Nothing awaiting approval">
                Expenses are approved as they're added.
              </UnavailableState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {pending.map((e) => (
                  <li key={e.id}>
                    <ExpenseDetails ledger={ledger} expense={e} nameOf={nameOf} />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>
    </div>
  )
}

const countLabel = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

function sumOf(byMember: Map<string, { paidPaise: number; sharePaise: number }>, key: 'paidPaise' | 'sharePaise'): number {
  let total = 0
  for (const p of byMember.values()) total += p[key]
  return total
}

function LedgerSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-[18px]">
      <span role="status" className="sr-only">
        Loading the ledger
      </span>
      <Skeleton className="h-36 rounded-2xl" />
      <div className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]">
        <Skeleton className="h-72 rounded-2xl" />
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    </div>
  )
}
