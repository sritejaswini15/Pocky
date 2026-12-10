import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ArrowLeftIcon, ChevronRightIcon, PlusIcon } from '../components/icons'
import { ExpenseDetails, memberLedgerPath, MemberChip, NetPill, PaymentRow, paymentWaitingText, PlanRow, Signed, Stat } from '../components/ledger/LedgerParts'
import { PaymentActions, RecordPaymentDialog, type PaymentPerson } from '../components/ledger/PaymentDialog'
import { RefundDialog } from '../components/ledger/RefundDialog'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { Avatar, Button } from '../components/ui'
import type { Group } from '../lib/groups'
import {
  groupBalances,
  ledgerTotals,
  memberStatusNote,
  namer,
  pendingPayments,
  positions,
  refundable,
  underReview,
  type GroupLedger,
  type LedgerExpense,
  type LedgerMember,
  type Outstanding,
  type Transfer,
} from '../lib/ledger'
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
          Every balance here adds up the group's journal: each approved expense credits whoever paid and debits everyone's share, and each
          confirmed payment and refund is an entry of its own. Changes are posted as new entries that undo the old ones, so nothing is ever
          rewritten. Who owes whom is worked out from the balances each time, never stored.
        </p>
      </PageHeader>
      {ledger.status === 'loading' && <LedgerSkeleton />}
      {ledger.status === 'error' && <SectionError message={ledger.message} onRetry={ledger.retry} />}
      {ledger.status === 'ready' && ledger.data && <Ledger group={group} ledger={ledger.data} refresh={ledger.refresh} />}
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

function Ledger({ group, ledger, refresh }: { group: Group; ledger: GroupLedger; refresh: () => void }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const nameOf = useMemo(() => namer(ledger, me), [ledger, me])
  const totals = useMemo(() => ledgerTotals(ledger), [ledger])
  const byMember = useMemo(() => positions(ledger), [ledger])
  const balances = useMemo(() => groupBalances(ledger, byMember), [ledger, byMember])
  const { plan } = balances
  const approved = ledger.expenses.filter((e) => e.status === 'approved')
  // Waiting for answers or disputed (Phase 8): in nobody's balance until everyone in it agrees.
  const pending = ledger.expenses.filter((e) => e.status !== 'approved')
  const myMember = ledger.members.find((m) => m.userId === me && m.status === 'active') ?? null
  const myBalance = myMember ? (byMember.get(myMember.memberId)?.balancePaise ?? 0) : 0
  const writable = group.status === 'active' && myMember !== null
  const anySettled = [...byMember.values()].some((p) => p.settledPaise !== 0)
  // Who you can record a payment with: the group's current and invited members.
  const payees: PaymentPerson[] = ledger.members
    .filter((m) => (m.status === 'active' || m.status === 'pending') && m.memberId !== myMember?.memberId)
    .map((m) => ({ memberId: m.memberId, name: nameOf(m.memberId), invited: m.status === 'pending' }))
  const [paying, setPaying] = useState<{ open: boolean; initial?: { direction: 'paid' | 'received'; otherId: string; amountPaise: number } }>({ open: false })
  const [refunding, setRefunding] = useState<LedgerExpense | null>(null)
  const settleUp = (t: Transfer) =>
    setPaying({ open: true, initial: { direction: t.fromId === myMember?.memberId ? 'paid' : 'received', otherId: t.fromId === myMember?.memberId ? t.toId : t.fromId, amountPaise: t.amountPaise } })
  // Not while a correction waits: the refund would be against a version that may be replaced.
  const canRefund = (e: LedgerExpense) => writable && e.status === 'approved' && !underReview(e) && refundable(ledger, e).some((r) => r.leftPaise > 0)
  // Current and invited members always; past members only while they have something in the books.
  const rows = ledger.members.filter((m) => {
    const p = byMember.get(m.memberId)
    return m.status === 'active' || m.status === 'pending' || (p && (p.paidPaise !== 0 || p.sharePaise !== 0 || p.balancePaise !== 0))
  })
  const membersById = new Map(ledger.members.map((m) => [m.memberId, m]))
  const waiting = ledger.settlements.filter((s) => s.status === 'pending')
  // What the people who are owed are owed in all: always the same as what the others owe.
  const owedInAll = balances.owed.reduce((sum, o) => sum + o.amountPaise, 0)
  const settled = new Set(balances.settled)
  const settledNames = rows.filter((m) => settled.has(m.memberId)).map((m) => nameOf(m.memberId))

  return (
    <div className="grid gap-[18px]">
      <SectionCard id="ledger-overview" title="Group overview" subtitle="Approved expenses only; pending ones are listed separately">
        <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-4">
          <Stat
            label="Approved spending"
            caption={`${countLabel(totals.approvedCount, 'approved expense')}${totals.refundedPaise ? ` · ${formatPaise(totals.refundedPaise)} refunded` : ''}`}
          >
            {formatPaise(totals.approvedPaise)}
          </Stat>
          <Stat label="Pending expenses" caption={pending.length ? `${countLabel(totals.pendingCount, 'expense')} awaiting approval` : 'None awaiting approval'}>
            {formatPaise(totals.pendingPaise)}
          </Stat>
          <Stat
            label="Outstanding settlements"
            caption={`${plan.length ? countLabel(plan.length, 'payment') + ' to settle' : 'Everyone is settled up'}${
              totals.pendingPaymentsCount ? ` · ${countLabel(totals.pendingPaymentsCount, 'payment')} awaiting confirmation` : ''
            }`}
          >
            {formatPaise(balances.outstandingPaise)}
          </Stat>
          <Stat label="Your balance" caption={myMember ? (anySettled ? 'Paid − your shares + settled' : 'Paid minus your shares') : undefined}>
            {myMember ? <NetPill paise={myBalance} you className="text-[15px]" /> : '—'}
          </Stat>
        </ul>
      </SectionCard>

      {/* Where everyone stands, beside who should pay whom. */}
      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="ledger-balances" title="Balances" subtitle="Who owes money and who is owed, from every approved expense, confirmed payment and refund">
            <div className="grid gap-4 sm:grid-cols-2">
              <BalanceList
                title="Owe money"
                empty="Nobody owes anything."
                items={balances.owing}
                text={(name) => (name === 'You' ? 'You owe' : `${name} owes`)}
                members={membersById}
                nameOf={nameOf}
                groupId={group.id}
              />
              <BalanceList
                title="Are owed money"
                empty="Nobody is owed anything."
                items={balances.owed}
                text={(name) => (name === 'You' ? 'You are owed' : `${name} is owed`)}
                members={membersById}
                nameOf={nameOf}
                groupId={group.id}
              />
            </div>
            <p className="mt-3 mb-0 border-t border-line pt-2.5 text-sm" data-testid="group-balance">
              Owing in all <b className="tabular-nums">{formatPaise(balances.outstandingPaise)}</b> · owed in all{' '}
              <b className="tabular-nums">{formatPaise(owedInAll)}</b> · group balance{' '}
              <b className="tabular-nums">{formatPaise(totals.balancesPaise)}</b>
            </p>
            <p className="mt-1 mb-0 text-[13px] text-mute">
              What some owe is exactly what the others are owed, so the group always balances to {formatPaise(0)}.
              {settledNames.length > 0 && ` Settled up: ${settledNames.join(', ')}.`}
            </p>
            <div className="mt-3">
              <h3 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">Pending settlements</h3>
              {waiting.length === 0 ? (
                <p className="mt-1 mb-0 text-sm text-mute">No payments waiting to be confirmed.</p>
              ) : (
                <ul className="mt-1 mb-0 grid list-none gap-1 p-0 text-sm" aria-label="Pending settlements">
                  {waiting.map((s) => (
                    <li key={s.id} className="flex justify-between gap-3">
                      <span className="min-w-0">
                        {paymentWaitingText(s, nameOf)}
                        <span className="block text-[12px] text-mute">Not in these balances until it's confirmed</span>
                      </span>
                      <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(s.amountPaise)}</b>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </SectionCard>
        </div>
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard
            id="ledger-settlements"
            title="Who owes whom"
            subtitle="The settlement plan: simplified into as few payments as it takes to settle everyone up"
            action={
              writable && payees.length > 0 ? (
                <Button onClick={() => setPaying({ open: true })} className="min-h-9 shrink-0 px-3 text-sm">
                  Record a payment
                </Button>
              ) : undefined
            }
          >
            {plan.length === 0 ? (
              <EmptyState emoji="🤝" title="Nobody owes anybody" compact>
                {approved.length ? 'Everyone is settled up.' : 'Debts appear here as expenses are added.'}
              </EmptyState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {plan.map((t) => (
                  <PlanRow
                    key={`${t.fromId}-${t.toId}`}
                    transfer={t}
                    plan={plan}
                    nameOf={nameOf}
                    groupId={group.id}
                    pending={pendingPayments(ledger, t.fromId, t.toId)}
                    action={
                      writable && myMember && (t.fromId === myMember.memberId || t.toId === myMember.memberId) ? (
                        <Button onClick={() => settleUp(t)} className="min-h-9 px-3 text-sm">
                          {t.fromId === myMember.memberId ? `Record paying ${nameOf(t.toId)}` : `Record ${nameOf(t.fromId)}'s payment`}
                        </Button>
                      ) : undefined
                    }
                  />
                ))}
              </ul>
            )}
            {plan.length > 0 && (
              <Link
                to={`/app/groups/${group.id}/settle`}
                className="mt-3 flex min-h-11 items-center justify-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
              >
                Settle up by the plan
              </Link>
            )}
            <p className="mt-3 mb-0 text-[13px] text-mute">
              Worked out from the balances: whoever owes the most pays whoever is owed the most, as much as one of them needs, then the next,
              until every balance is {formatPaise(0)}. It moves exactly what is owed, so no money is created or lost. You may be asked to pay
              someone you didn't share an expense with: only each person's balance matters. A payment counts once whoever received it confirms it.
            </p>
          </SectionCard>
        </div>
      </div>

      <SectionCard id="ledger-members" title="Members" subtitle="What each person paid, their share, what they owe or are owed, and their balance">
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full min-w-[560px] border-collapse text-left text-sm">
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
                {anySettled && (
                  <th scope="col" className="py-1.5 pr-2 text-right font-bold">
                    Settled
                  </th>
                )}
                <th scope="col" className="py-1.5 pr-2 text-right font-bold">
                  Owes
                </th>
                <th scope="col" className="py-1.5 pr-2 text-right font-bold">
                  Is owed
                </th>
                <th scope="col" className="py-1.5 text-right font-bold">
                  Balance
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => {
                const p = byMember.get(m.memberId) ?? { paidPaise: 0, sharePaise: 0, settledPaise: 0, balancePaise: 0 }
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
                    {anySettled && (
                      <td className="py-2 pr-2 text-right">
                        <Signed paise={p.settledPaise} />
                      </td>
                    )}
                    <td className="py-2 pr-2 text-right tabular-nums">{formatPaise(Math.max(0, -p.balancePaise))}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{formatPaise(Math.max(0, p.balancePaise))}</td>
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
                {anySettled && <td className="py-2 pr-2 text-right font-extrabold tabular-nums">{formatPaise(0)}</td>}
                <td className="py-2 pr-2 text-right font-extrabold tabular-nums">{formatPaise(balances.outstandingPaise)}</td>
                <td className="py-2 pr-2 text-right font-extrabold tabular-nums">{formatPaise(owedInAll)}</td>
                <td className="py-2 text-right font-extrabold tabular-nums">{formatPaise(totals.balancesPaise)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="mt-2 mb-0 text-[13px] text-mute">
          Balance = paid − share{anySettled ? ' + settled' : ''}. Everything paid is someone's share{anySettled ? ' and every payment is someone else’s receipt' : ''}, so
          the balances always add up to {formatPaise(0)}. A balance below zero is what that person owes others in all; above zero, what
          others owe them. Paid and share are net of refunds. Open a member to see every entry behind their balance.
        </p>
      </SectionCard>

      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="grid min-w-0 gap-[18px]">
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
                    <ExpenseDetails
                      groupId={group.id}
                      ledger={ledger}
                      expense={e}
                      nameOf={nameOf}
                      actions={
                        canRefund(e) ? (
                          <Button onClick={() => setRefunding(e)} className="min-h-9 px-3 text-sm">
                            Record a refund
                          </Button>
                        ) : undefined
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>

        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="ledger-payments" title="Payments" subtitle="Money paid to settle up, newest first">
            {ledger.settlements.length === 0 ? (
              <EmptyState emoji="💸" title="No payments yet" compact>
                When someone pays someone back, record it here.
              </EmptyState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {ledger.settlements.map((s) => (
                  <li key={s.id}>
                    <PaymentRow
                      ledger={ledger}
                      settlement={s}
                      nameOf={nameOf}
                      actions={
                        <PaymentActions
                          settlement={s}
                          myMemberId={myMember?.memberId ?? null}
                          myUserId={me}
                          payerName={nameOf(s.fromId)}
                          onDone={refresh}
                          disabled={!writable}
                        />
                      }
                    />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          <SectionCard id="ledger-pending" title="Pending expenses" subtitle="Not in anyone's balance until everyone in them agrees">
            {pending.length === 0 ? (
              <EmptyState emoji="⏳" title="Nothing awaiting approval" compact>
                A new expense waits here until everyone in it, and whoever paid, has accepted it.
              </EmptyState>
            ) : (
              <ul className="m-0 grid list-none gap-2 p-0">
                {pending.map((e) => (
                  <li key={e.id}>
                    <ExpenseDetails groupId={group.id} ledger={ledger} expense={e} nameOf={nameOf} />
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>
        </div>
      </div>
      {myMember && (
        <RecordPaymentDialog
          open={paying.open}
          onClose={() => setPaying({ open: false })}
          groupId={group.id}
          myMemberId={myMember.memberId}
          people={payees}
          initial={paying.initial}
          onRecorded={refresh}
        />
      )}
      {refunding && (
        <RefundDialog open onClose={() => setRefunding(null)} groupId={group.id} ledger={ledger} expense={refunding} nameOf={nameOf} onRecorded={refresh} />
      )}
    </div>
  )
}

const countLabel = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Members who owe (or are owed), each as a statement: "Rahul owes ₹500", "Hari is owed ₹800". */
function BalanceList({
  title,
  empty,
  items,
  text,
  members,
  nameOf,
  groupId,
}: {
  title: string
  empty: string
  items: Outstanding[]
  text: (name: string) => string
  members: Map<string, LedgerMember>
  nameOf: (memberId: string) => string
  groupId: string
}) {
  return (
    <div className="min-w-0">
      <h3 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-1 mb-0 text-sm text-mute">{empty}</p>
      ) : (
        <ul className="mt-1 mb-0 grid list-none gap-1 p-0" aria-label={title}>
          {items.map((o) => {
            const name = nameOf(o.memberId)
            const member = members.get(o.memberId)
            const note = memberStatusNote(member)
            return (
              <li key={o.memberId}>
                <Link
                  to={memberLedgerPath(groupId, o.memberId)}
                  className="flex min-h-11 items-center gap-2.5 rounded-lg hover:underline focus-visible:outline-2 focus-visible:outline-bar"
                >
                  <Avatar emoji={member?.avatarEmoji} imageUrl={member?.avatarUrl} name={member?.name ?? name} size="sm" />
                  <span className="min-w-0">
                    <span className="block">
                      {text(name)} <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(o.amountPaise)}</b>
                    </span>
                    {note && <span className="block text-[12px] font-bold text-mute">{note}</span>}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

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
