import { useMemo, useState } from 'react'
import { useParams } from 'react-router'
import { useAuth } from '../auth/context'
import { DebtRow, ExpenseDetails, ledgerPath, NetPill, PaymentRow, PlanRow, Signed, Stat } from '../components/ledger/LedgerParts'
import { PaymentActions, RecordPaymentDialog, type PaymentPerson } from '../components/ledger/PaymentDialog'
import { Avatar, Button } from '../components/ui'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import type { Group } from '../lib/groups'
import {
  entryLabel,
  explainExpense,
  formatLedgerDate,
  formatSigned,
  groupBalances,
  memberLedger,
  memberStatusNote,
  namer,
  pendingPayments,
  type GroupLedger,
  type LedgerMember,
  type Transfer,
} from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'
import { BackToGroup } from './GroupLedgerPage'
import { useGroupContext } from './groupContext'
import { useGroupLedger } from './useGroupLedger'

/**
 * One member's ledger: what they paid, their shares, what they owe or are owed and whom they pay or
 * are paid by in the group's settlement plan, what passed between them and each person, and every
 * journal posting on their account with the running balance, so the balance can be followed from
 * zero to where it is now.
 */
export function MemberLedgerPage() {
  const { memberId = '' } = useParams()
  const { group } = useGroupContext()
  const ledger = useGroupLedger()
  const { user } = useAuth()
  const me = user?.id ?? null
  const member = ledger.status === 'ready' ? ledger.data?.members.find((m) => m.memberId === memberId) : undefined
  const name = member ? (member.userId === me ? 'Your' : `${member.name ?? 'Someone'}'s`) : 'Member'
  usePageTitle(`${name} ledger · ${group.name}`)

  return (
    <>
      <BackToGroup group={group} to={ledgerPath(group.id)} label={`${group.name} ledger`} />
      {ledger.status === 'loading' && (
        <div aria-busy="true" className="grid gap-[18px]">
          <span role="status" className="sr-only">
            Loading the ledger
          </span>
          <Skeleton className="h-28 rounded-2xl" />
          <Skeleton className="h-72 rounded-2xl" />
        </div>
      )}
      {ledger.status === 'error' && <SectionError message={ledger.message} onRetry={ledger.retry} />}
      {ledger.status === 'ready' && ledger.data && member && <MemberLedger group={group} ledger={ledger.data} member={member} refresh={ledger.refresh} />}
      {ledger.status === 'ready' && !(ledger.data && member) && (
        <SectionCard id="member-ledger-missing" title="We couldn't find that member">
          <EmptyState emoji="🧭" title="This member isn't in the group's ledger">
            Go back to the group's ledger to pick someone.
          </EmptyState>
        </SectionCard>
      )}
    </>
  )
}

function MemberLedger({ group, ledger, member, refresh }: { group: Group; ledger: GroupLedger; member: LedgerMember; refresh: () => void }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const nameOf = useMemo(() => namer(ledger, me), [ledger, me])
  const plan = useMemo(() => groupBalances(ledger).plan, [ledger])
  const m = useMemo(() => memberLedger(ledger, member.memberId, undefined, plan), [ledger, member.memberId, plan])
  const you = member.userId !== null && member.userId === me
  const name = nameOf(member.memberId)
  const their = you ? 'your' : `${name}'s`
  const Their = you ? 'Your' : `${name}'s`
  const p = m.position
  const myMemberId = ledger.members.find((x) => x.userId === me && x.status === 'active')?.memberId ?? null
  const writable = group.status === 'active' && myMemberId !== null
  const pairs = [...m.owedToThem, ...m.theyOwe].sort((a, b) => b.amountPaise - a.amountPaise)
  const payees: PaymentPerson[] = ledger.members
    .filter((x) => (x.status === 'active' || x.status === 'pending') && x.memberId !== myMemberId)
    .map((x) => ({ memberId: x.memberId, name: nameOf(x.memberId), invited: x.status === 'pending' }))
  const [paying, setPaying] = useState<{ direction: 'paid' | 'received'; otherId: string; amountPaise: number } | null>(null)
  const settleUp = (t: Transfer) =>
    setPaying({ direction: t.fromId === myMemberId ? 'paid' : 'received', otherId: t.fromId === myMemberId ? t.toId : t.fromId, amountPaise: t.amountPaise })

  return (
    <div className="grid gap-[18px]">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <Avatar emoji={member.avatarEmoji} imageUrl={member.avatarUrl} name={member.name} size="lg" />
          <div className="min-w-0">
            <p className="m-0 text-[15px] font-bold text-mute">{group.name}</p>
            <h1 className="text-[clamp(26px,4vw,36px)] break-words">{Their} ledger</h1>
            {memberStatusNote(member) && <p className="m-0 text-sm font-bold text-mute">{capitalize(memberStatusNote(member)!)}</p>}
          </div>
        </div>
        <NetPill paise={p.balancePaise} you={you} className="text-[15px]" />
      </header>

      <SectionCard id="member-balance" title={`How ${their} balance adds up`}>
        <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-3 xl:grid-cols-5">
          <Stat label={you ? 'You paid' : 'Paid'} caption={countLabel(m.paid.length, 'expense')}>
            {formatPaise(p.paidPaise)}
          </Stat>
          <Stat label={you ? 'Your shares' : 'Their shares'} caption={countLabel(m.shares.length, 'expense')}>
            {formatPaise(p.sharePaise)}
          </Stat>
          <Stat label={you ? 'Owed to you' : `Owed to ${name}`} caption={m.toReceive.length ? `From ${countLabel(m.toReceive.length, 'person', 'people')}` : 'Nothing to get back'}>
            {formatPaise(m.toReceivePaise)}
          </Stat>
          <Stat label={you ? 'You owe' : `${name} owes`} caption={m.toPay.length ? `To ${countLabel(m.toPay.length, 'person', 'people')}` : 'Nothing to pay'}>
            {formatPaise(m.toPayPaise)}
          </Stat>
          {p.settledPaise !== 0 && (
            <Stat label="Settled" caption="Paid to others − paid by others">
              <Signed paise={p.settledPaise} />
            </Stat>
          )}
          <Stat label="Net balance" caption="Settled when it's ₹0">
            <Signed paise={p.balancePaise} className="font-black" />
          </Stat>
        </ul>
        <p className="mt-3 mb-0 text-sm" data-testid="balance-equation">
          <b>{formatPaise(p.paidPaise)}</b> paid − <b>{formatPaise(p.sharePaise)}</b> in shares
          {p.settledPaise !== 0 && (
            <>
              {' '}
              {p.settledPaise > 0 ? '+' : '−'} <b>{formatPaise(Math.abs(p.settledPaise))}</b> settled
            </>
          )}{' '}
          = <b>{formatSigned(p.balancePaise)}</b>
          {' · '}
          <span className="text-mute">
            owed {formatPaise(m.toReceivePaise)} − owing {formatPaise(m.toPayPaise)} = {formatSigned(m.toReceivePaise - m.toPayPaise)}
          </span>
        </p>
      </SectionCard>

      <SectionCard
        id="member-settle"
        title="Settling up"
        subtitle={`${Their} part in the group's settlement plan: the simplified list of who pays whom`}
      >
        {m.toPay.length + m.toReceive.length === 0 ? (
          <EmptyState emoji="🙌" title={you ? "You're settled up" : `${name} is settled up`} compact>
            Nothing to pay and nothing to get back.
          </EmptyState>
        ) : (
          <ul className="m-0 grid list-none gap-2 p-0">
            {[...m.toPay, ...m.toReceive].map((t) => (
              <PlanRow
                key={`${t.fromId}-${t.toId}`}
                transfer={t}
                plan={plan}
                nameOf={nameOf}
                groupId={group.id}
                pending={pendingPayments(ledger, t.fromId, t.toId)}
                action={
                  writable && (t.fromId === myMemberId || t.toId === myMemberId) ? (
                    <Button onClick={() => settleUp(t)} className="min-h-9 px-3 text-sm">
                      {t.fromId === myMemberId ? `Record paying ${nameOf(t.toId)}` : `Record ${nameOf(t.fromId)}'s payment`}
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </ul>
        )}
      </SectionCard>

      <SectionCard
        id="member-statement"
        title="Statement"
        subtitle={`Every posting on ${their} account, in the order it was made. Paid: money put in (bills, payments), less money got back; share: shares, less refunds on them.`}
      >
        {m.statement.length === 0 ? (
          <EmptyState emoji="📒" title="Nothing posted yet" compact>
            {you ? 'Your' : `${name}'s`} account starts at {formatPaise(0)}; entries appear here as expenses involving {you ? 'you' : 'them'} are approved.
          </EmptyState>
        ) : (
          <div className="-mx-1 overflow-x-auto px-1">
            <table className="w-full min-w-[520px] border-collapse text-left text-sm">
              <caption className="sr-only">{Their} statement</caption>
              <thead>
                <tr className="text-[12px] text-mute">
                  <th scope="col" className="py-1.5 pr-2 font-bold">
                    Date
                  </th>
                  <th scope="col" className="py-1.5 pr-2 font-bold">
                    Entry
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
                <tr className="border-t border-line text-mute">
                  <td className="py-2 pr-2" />
                  <th scope="row" className="py-2 pr-2 text-left font-bold">
                    Opening balance
                  </th>
                  <td className="py-2 pr-2" />
                  <td className="py-2 pr-2" />
                  <td className="py-2 text-right tabular-nums">{formatPaise(0)}</td>
                </tr>
                {m.statement.map((line) => {
                  const label = entryLabel(ledger, line.entry, nameOf)
                  const isShare = (kind: string) => kind === 'share' || kind === 'refund_share'
                  const paid = line.postings.filter((x) => !isShare(x.kind)).reduce((s, x) => s + x.amountPaise, 0)
                  const share = line.postings.filter((x) => isShare(x.kind)).reduce((s, x) => s + x.amountPaise, 0)
                  return (
                    <tr key={line.entry.id} className="border-t border-line align-top">
                      <td className="py-2 pr-2 whitespace-nowrap text-mute">{formatLedgerDate(line.entry.entryDate)}</td>
                      <th scope="row" className="py-2 pr-2 text-left font-normal">
                        <span className="block font-extrabold">{label.title}</span>
                        <span className="block text-[12px] text-mute">
                          Entry #{line.entry.id}
                          {label.note ? ` · ${label.note}` : ''}
                        </span>
                      </th>
                      <td className="py-2 pr-2 text-right">{paid !== 0 ? <Signed paise={paid} /> : null}</td>
                      <td className="py-2 pr-2 text-right">{share !== 0 ? <Signed paise={share} /> : null}</td>
                      <td className="py-2 text-right font-extrabold tabular-nums">{formatSigned(line.balancePaise)}</td>
                    </tr>
                  )
                })}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-line">
                  <td className="py-2 pr-2" />
                  <th scope="row" className="py-2 pr-2 text-left font-extrabold">
                    Current balance
                  </th>
                  <td className="py-2 pr-2" />
                  <td className="py-2 pr-2" />
                  <td className="py-2 text-right">
                    <Signed paise={p.balancePaise} className="font-black" />
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </SectionCard>

      <div className="grid items-start gap-[18px] lg:grid-cols-2">
        <SectionCard id="member-paid" title={you ? 'Expenses you paid for' : `Expenses ${name} paid for`}>
          {m.paid.length === 0 ? (
            <EmptyState emoji="💸" title="Nothing paid yet" compact />
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {m.paid.map(({ expense }) => (
                <li key={expense.id}>
                  <ExpenseDetails groupId={group.id} ledger={ledger} expense={expense} nameOf={nameOf} highlight={member.memberId} />
                </li>
              ))}
            </ul>
          )}
          {m.paid.length > 0 && <TotalLine label="Total paid" paise={p.paidPaise} />}
        </SectionCard>

        <SectionCard id="member-shares" title={you ? 'Your shares' : `${name}'s shares`}>
          {m.shares.length === 0 ? (
            <EmptyState emoji="🍽️" title="No shares yet" compact />
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {m.shares.map(({ expense, sharePaise }) => {
                const line = explainExpense(expense).people.find((x) => x.memberId === member.memberId)
                return (
                  <li key={expense.id} className="flex items-start justify-between gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 text-sm">
                    <span className="min-w-0">
                      <span className="block font-extrabold">{expense.title}</span>
                      <span className="block text-[13px] text-mute">
                        {formatLedgerDate(expense.expenseDate)} · {formatPaise(expense.totalPaise)} paid by {nameOf(expense.paidBy) === 'You' ? 'you' : nameOf(expense.paidBy)}
                      </span>
                      {line?.basis.map((b) => (
                        <span key={b} className="block text-[13px] text-mute">
                          {b}
                        </span>
                      ))}
                      {line && line.leftoverPaise > 0 && <span className="block text-[13px] text-mute">+ {line.leftoverPaise === 1 ? '1 paisa' : `${line.leftoverPaise} paise`} left over from rounding</span>}
                    </span>
                    <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(sharePaise)}</b>
                  </li>
                )
              })}
            </ul>
          )}
          {m.shares.length > 0 && <TotalLine label="Total shares" paise={p.sharePaise} />}
        </SectionCard>

        <SectionCard
          id="member-pairs"
          title="Person to person"
          subtitle={`Before simplifying: what the expenses, payments and refunds between ${you ? 'you' : name} and each person come to`}
        >
          {pairs.length === 0 ? (
            <EmptyState emoji="✅" title="Even with everyone, pair by pair" compact>
              Nothing is owed between {you ? 'you' : name} and anyone else.
            </EmptyState>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {pairs.map((d) => (
                <DebtRow key={`${d.fromId}-${d.toId}`} debt={d} nameOf={nameOf} perspective={member.memberId} groupId={group.id} />
              ))}
            </ul>
          )}
          <p className="mt-3 mb-0 text-[13px] text-mute">
            Owed {formatPaise(m.owedToThemPaise)} − owing {formatPaise(m.theyOwePaise)} = {formatSigned(m.owedToThemPaise - m.theyOwePaise)}, {their} balance.
            To settle up, follow the plan above: it settles balances, not pairs, so pairs can stay uneven once everyone is even.
          </p>
        </SectionCard>
      </div>

      <div className="grid items-start gap-[18px] lg:grid-cols-2">
        <SectionCard id="member-settlements" title="Settlements" subtitle={`Payments ${you ? 'you' : name} made or received, newest first`}>
          {m.payments.length === 0 ? (
            <EmptyState emoji="🤝" title="No payments yet" compact>
              Payments to settle up are listed here once they're recorded, and count once confirmed.
            </EmptyState>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {m.payments.map(({ settlement }) => (
                <li key={settlement.id}>
                  <PaymentRow
                    ledger={ledger}
                    settlement={settlement}
                    nameOf={nameOf}
                    highlight={member.memberId}
                    actions={
                      <PaymentActions
                        settlement={settlement}
                        myMemberId={myMemberId}
                        myUserId={me}
                        payerName={nameOf(settlement.fromId)}
                        onDone={refresh}
                        disabled={group.status !== 'active'}
                      />
                    }
                  />
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard id="member-refunds" title="Refunds" subtitle={`Money back on expenses ${you ? 'you were' : `${name} was`} in, or that ${you ? 'you' : 'they'} got back`}>
          {m.refunds.length === 0 ? (
            <EmptyState emoji="↩️" title="No refunds" compact />
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {m.refunds.map(({ refund, expense, entry, receivedPaise, partPaise }) => (
                <li key={refund.id} className="flex items-start justify-between gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 text-sm">
                  <span className="min-w-0">
                    <span className="block font-extrabold">Refund: {expense?.title ?? entry.description.replace(/^Refund: /, '')}</span>
                    <span className="block text-[13px] text-mute">
                      {formatLedgerDate(refund.date)} · {formatPaise(refund.amountPaise)} back, received by {nameOf(refund.receivedBy) === 'You' ? 'you' : nameOf(refund.receivedBy)} · Entry #{entry.id}
                    </span>
                    {receivedPaise > 0 && <span className="block text-[13px] text-mute">Got back {formatPaise(receivedPaise)}</span>}
                    {partPaise > 0 && <span className="block text-[13px] text-mute">{formatPaise(partPaise)} off {their} share</span>}
                  </span>
                  <Signed paise={partPaise - receivedPaise} />
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
      {paying && myMemberId && (
        <RecordPaymentDialog
          open
          onClose={() => setPaying(null)}
          groupId={group.id}
          myMemberId={myMemberId}
          people={payees}
          initial={paying}
          onRecorded={refresh}
        />
      )}
    </div>
  )
}

function TotalLine({ label, paise }: { label: string; paise: number }) {
  return (
    <p className="mt-3 mb-0 flex justify-between border-t border-line pt-2 text-sm font-extrabold">
      <span>{label}</span>
      <span className="tabular-nums">{formatPaise(paise)}</span>
    </p>
  )
}

const countLabel = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
