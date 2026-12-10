import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { EXPENSE_CATEGORIES } from '../../lib/expenses'
import {
  entryInForce,
  entryPayer,
  explainExpense,
  explainRefund,
  expenseHistory,
  formatLedgerDate,
  formatSigned,
  paiseLabel,
  paymentTitle,
  reversalReason,
  sourceEntryInForce,
  type Debt,
  type GroupLedger,
  type JournalEntry,
  type LedgerExpense,
  type LedgerMember,
  type LedgerSettlement,
  type PostingKind,
  type Transfer,
} from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { METHOD_LABELS } from '../../lib/settlementRounds'
import { ChevronRightIcon } from '../icons'
import { Avatar, cx } from '../ui'

/* ------------------------------------------------------------------------------------------------
 * Pieces shared by the group ledger and a member's ledger. Every amount shown is read from the
 * ledger's postings or the stored expense; nothing is calculated here that the books don't hold.
 * ---------------------------------------------------------------------------------------------- */

export const ledgerPath = (groupId: string) => `/app/groups/${groupId}/ledger`
export const memberLedgerPath = (groupId: string, memberId: string) => `${ledgerPath(groupId)}/${memberId}`

/** A balance as a pill: "You get ₹600" / "Owes ₹300" / "Settled up". */
export function NetPill({ paise, you, className }: { paise: number; you: boolean; className?: string }) {
  const base = 'inline-block rounded-lg px-2 py-px text-[13px] font-extrabold whitespace-nowrap'
  if (paise > 0) return <span className={cx(base, 'bg-good text-goodi', className)}>{you ? 'You get' : 'Gets back'} {formatPaise(paise)}</span>
  if (paise < 0) return <span className={cx(base, 'bg-bad text-badi', className)}>{you ? 'You owe' : 'Owes'} {formatPaise(-paise)}</span>
  return <span className={cx(base, 'bg-chip text-mute', className)}>{you ? 'All settled' : 'Settled up'}</span>
}

/** A signed amount: green above zero, red below. */
export function Signed({ paise, className }: { paise: number; className?: string }) {
  return <span className={cx('font-extrabold whitespace-nowrap tabular-nums', paise > 0 ? 'text-goodi' : paise < 0 ? 'text-badi' : 'text-mute', className)}>{formatSigned(paise)}</span>
}

/** A figure tile. */
export function Stat({ label, children, caption }: { label: string; children: ReactNode; caption?: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col rounded-xl border border-line bg-bg px-3 py-2.5">
      <span className="text-[13px] font-bold text-mute">{label}</span>
      <b className="mt-1 block text-xl font-black [overflow-wrap:anywhere]">{children}</b>
      {caption && <small className="mt-0.5 block text-[12px] text-mute">{caption}</small>}
    </li>
  )
}

export function MemberChip({ member, name, note, size = 'sm' }: { member: LedgerMember | undefined; name: string; note?: string | null; size?: 'sm' | 'md' }) {
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar emoji={member?.avatarEmoji} imageUrl={member?.avatarUrl} name={member?.name ?? name} size={size} />
      <span className="min-w-0">
        <span className="block truncate font-extrabold">{name}</span>
        {note && <span className="block text-[12px] font-bold text-mute">{note}</span>}
      </span>
    </span>
  )
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/**
 * Why an entry made `from` owe `to` more (`adds`), or less: "Rahul's share of what you paid",
 * "You paid Rahul", "Hari got money back on your share".
 */
function debtSourceText(kind: Debt['sources'][number]['kind'], adds: boolean, from: string, to: string): string {
  const subject = (name: string) => (name === 'You' ? 'you' : name)
  const possessive = (name: string) => (name === 'You' ? 'your' : `${name}'s`)
  // The entry made `debtor` owe `creditor`.
  const [debtor, creditor] = adds ? [from, to] : [to, from]
  if (kind === 'settlement') return `${creditor} paid ${subject(debtor)}`
  if (kind === 'refund') return `${debtor} got money back on ${possessive(creditor)} share`
  const text = `${possessive(debtor)} share of what ${subject(creditor)} paid`
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * One expense, opening to show everything behind it: each person's share and how it was worked
 * out, the journal entry it posted (or that it isn't posted while pending), and its corrections.
 */
export function ExpenseDetails({
  groupId,
  ledger,
  expense,
  nameOf,
  highlight,
  actions,
}: {
  groupId: string
  ledger: GroupLedger
  expense: LedgerExpense
  nameOf: (memberId: string) => string
  /** A member whose line to pick out. */
  highlight?: string
  /** Buttons at the bottom (e.g. recording a refund). */
  actions?: ReactNode
}) {
  const category = EXPENSE_CATEGORIES[expense.category]
  const explanation = explainExpense(expense)
  const entry = entryInForce(ledger, expense.id)
  const history = expenseHistory(ledger, expense.id)
  const pending = expense.status !== 'approved'
  // An approved expense with a correction waiting (Phase 8): the version in force still counts.
  const correction = expense.status === 'approved' && expense.review && (expense.review.status === 'pending' || expense.review.status === 'disputed') ? expense.review : null
  const leftovers = explanation.people.filter((p) => p.leftoverPaise > 0)
  const refunds = ledger.refunds.filter((r) => r.expenseId === expense.id)
  const refunded = refunds.reduce((sum, r) => sum + r.amountPaise, 0)

  return (
    <details className="group rounded-xl border border-line bg-bg" data-expense={expense.id}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
          {category.emoji}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-extrabold">{expense.title}</span>
          <span className="block text-[13px] text-mute">
            {formatLedgerDate(expense.expenseDate)} · Paid by {nameOf(expense.paidBy) === 'You' ? 'you' : nameOf(expense.paidBy)} · {people(expense.participants.length)}
            {refunded > 0 && ` · ${formatPaise(refunded)} back`}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(expense.totalPaise)}</b>
          <StatusBadge status={expense.status} />
          {correction && <span className="rounded-md border border-dashed border-mute/60 px-1.5 text-[11px] font-extrabold text-ink">Correction waiting</span>}
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute transition-transform group-open:rotate-90" />
      </summary>

      <div className="grid gap-4 border-t border-line px-3 py-3 text-sm">
        {expense.description && <p className="m-0 text-mute">“{expense.description}”</p>}

        <div>
          <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">How it was split</h4>
          <p className="mt-1 mb-2">
            <b>{explanation.method}.</b> {explanation.summary}
          </p>
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">Shares of {expense.title}</caption>
            <thead>
              <tr className="text-[12px] text-mute">
                <th scope="col" className="py-1 pr-2 font-bold">
                  Person
                </th>
                <th scope="col" className="py-1 pr-2 font-bold">
                  Worked out as
                </th>
                <th scope="col" className="py-1 text-right font-bold">
                  Share
                </th>
              </tr>
            </thead>
            <tbody>
              {explanation.people.map((p) => (
                <tr key={p.memberId} className={cx('border-t border-line align-top', p.memberId === highlight && 'bg-chip')}>
                  <th scope="row" className="py-1.5 pr-2 font-extrabold">
                    {nameOf(p.memberId)}
                  </th>
                  <td className="py-1.5 pr-2 text-mute">
                    {p.basis.length > 0 ? p.basis.map((b) => <span key={b} className="block">{b}</span>) : '—'}
                    {p.leftoverPaise > 0 && <span className="block">+ {paiseLabel(p.leftoverPaise)} left over from rounding</span>}
                  </td>
                  <td className="py-1.5 text-right font-extrabold tabular-nums">{formatPaise(p.sharePaise)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line">
                <th scope="row" colSpan={2} className="py-1.5 pr-2 font-extrabold">
                  Total
                </th>
                <td className="py-1.5 text-right font-black tabular-nums">{formatPaise(expense.totalPaise)}</td>
              </tr>
            </tfoot>
          </table>
          {explanation.leftoverPaise > 0 && (
            <p className="mt-2 mb-0 text-[13px] text-mute">
              Rounding everyone down to the paisa left {paiseLabel(explanation.leftoverPaise)} over, given one at a time to the largest remainders
              {leftovers.length > 0 ? ` (${leftovers.map((p) => nameOf(p.memberId)).join(', ')})` : ''}, so the shares add up to exactly{' '}
              {formatPaise(expense.totalPaise)}.
            </p>
          )}
        </div>

        <div>
          <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">In the books</h4>
          {pending || !entry ? (
            <p className="mt-1 mb-0">
              {expense.status === 'disputed'
                ? "Not posted: someone in it disputed this expense, so it doesn't count towards anyone's balance until it's corrected and approved."
                : "Not posted: this expense is waiting for approval, so it doesn't count towards anyone's balance yet."}
            </p>
          ) : (
            <EntryPostings entry={entry} nameOf={nameOf} highlight={highlight} />
          )}
        </div>

        {refunds.length > 0 && (
          <div>
            <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">Refunds</h4>
            <ul className="mt-1 mb-0 grid list-none gap-3 p-0">
              {refunds.map((r) => {
                const entry = sourceEntryInForce(ledger, 'refund', r.id)
                const parts = explainRefund(ledger, r, expense)
                return (
                  <li key={r.id} className="grid gap-1.5" data-refund={r.id}>
                    <p className="m-0">
                      <b>{formatPaise(r.amountPaise)} back</b> on {formatLedgerDate(r.date)}, received by {nameOf(r.receivedBy) === 'You' ? 'you' : nameOf(r.receivedBy)}
                      {r.note ? <span className="text-mute"> · “{r.note}”</span> : null}
                    </p>
                    <table className="w-full border-collapse text-left">
                      <caption className="sr-only">Who the refund of {formatPaise(r.amountPaise)} is for</caption>
                      <thead>
                        <tr className="text-[12px] text-mute">
                          <th scope="col" className="py-1 pr-2 font-bold">
                            Person
                          </th>
                          <th scope="col" className="py-1 pr-2 font-bold">
                            Worked out as
                          </th>
                          <th scope="col" className="py-1 text-right font-bold">
                            Off their share
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {parts.map((p) => (
                          <tr key={p.memberId} className={cx('border-t border-line align-top', p.memberId === highlight && 'bg-chip')}>
                            <th scope="row" className="py-1.5 pr-2 font-extrabold">
                              {nameOf(p.memberId)}
                            </th>
                            <td className="py-1.5 pr-2 text-mute">
                              {p.refundablePaise === null
                                ? '—'
                                : `${formatPaise(r.amountPaise)} in proportion to ${formatPaise(p.refundablePaise)} still refundable`}
                            </td>
                            <td className="py-1.5 text-right font-extrabold tabular-nums">{formatPaise(p.amountPaise)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {entry ? (
                      <EntryPostings entry={entry} nameOf={nameOf} highlight={highlight} />
                    ) : (
                      <p className="m-0 text-mute">Not in the books while the expense isn't approved.</p>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        )}

        {history.length > 1 && (
          <div>
            <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">Corrections</h4>
            <ol className="mt-1 mb-0 grid list-none gap-1 p-0">
              {history.map((h) => (
                <li key={h.id} className="flex flex-wrap gap-x-2">
                  <span className="font-extrabold">Entry #{h.id}</span>
                  <span className="text-mute">{historyText(ledger, h)}</span>
                </li>
              ))}
            </ol>
          </div>
        )}

        <p className="m-0 text-[12px] text-mute">
          {expense.createdByName ? `Added by ${expense.createdByName}` : 'Added'} on {new Date(expense.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
          {expense.status === 'approved' ? ' · Approved' : expense.status === 'disputed' ? ' · Disputed' : ' · Pending approval'}
          {expense.approvedVersion && expense.approvedVersion > 1 ? ` · Version ${expense.approvedVersion} in force` : ''}
        </p>
        {correction && (
          <p className="m-0 rounded-lg border border-dashed border-mute/60 px-2.5 py-2">
            {correction.status === 'disputed' ? 'A correction (version ' + correction.version + ') was disputed' : `A correction (version ${correction.version}) is waiting for answers`}
            {correction.proposal ? `: ${formatPaise(correction.proposal.totalPaise)} instead of ${formatPaise(expense.totalPaise)}` : ''}. Until everyone agrees, the version above stays in force.
          </p>
        )}
        <p className="m-0">
          <Link to={`/app/groups/${groupId}/expenses/${expense.id}`} className="inline-flex min-h-9 items-center font-extrabold underline underline-offset-2">
            {pending || correction ? 'Review answers and versions' : 'Answers and versions'}
            <span className="sr-only">: {expense.title}</span>
          </Link>
        </p>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </details>
  )
}

function historyText(ledger: GroupLedger, entry: JournalEntry): string {
  const posted = new Date(entry.postedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })
  const total = entry.postings.find((p) => p.kind === 'paid')?.amountPaise ?? 0
  if (entry.kind === 'reversal') {
    return `${posted}: undid entry #${entry.reversesEntryId}${reversalReason(ledger, entry) === 'changed' ? ' (the expense was changed)' : ' (no longer approved)'}`
  }
  const inForce = entry.expenseId !== null && entryInForce(ledger, entry.expenseId)?.id === entry.id
  return `${posted}: posted ${formatPaise(total)}${inForce ? ' (in force)' : ''}`
}

/** "Rahul paid you, waiting for you to confirm": a payment that isn't in any balance yet. */
export function paymentWaitingText(settlement: Pick<LedgerSettlement, 'fromId' | 'toId'>, nameOf: (memberId: string) => string): string {
  const to = nameOf(settlement.toId)
  return `${paymentTitle(settlement, nameOf)}, waiting for ${to === 'You' ? 'you' : to} to confirm`
}

/** How each kind of posting reads in a journal entry. */
export const POSTING_LABELS: Record<PostingKind, string> = {
  paid: 'Paid the bill (credit)',
  share: 'Their share (debit)',
  payment_sent: 'Paid to settle up (credit)',
  payment_received: 'Was paid (debit)',
  refund_received: 'Got the refund (debit)',
  refund_share: 'Their part of the refund (credit)',
}

/** A journal entry's postings, which add up to zero. */
export function EntryPostings({ entry, nameOf, highlight }: { entry: JournalEntry; nameOf: (memberId: string) => string; highlight?: string }) {
  const payer = entryPayer(entry)
  const total = entry.postings.reduce((sum, p) => sum + p.amountPaise, 0)
  // Each person's net effect: what they paid minus their share.
  const net = new Map<string, number>()
  for (const p of entry.postings) net.set(p.memberId, (net.get(p.memberId) ?? 0) + p.amountPaise)
  return (
    <>
      <table className="mt-1 w-full border-collapse text-left">
        <caption className="mb-1 text-left text-mute">
          Journal entry #{entry.id}, {formatLedgerDate(entry.entryDate)}
        </caption>
        <thead>
          <tr className="text-[12px] text-mute">
            <th scope="col" className="py-1 pr-2 font-bold">
              Account
            </th>
            <th scope="col" className="py-1 pr-2 font-bold">
              Posting
            </th>
            <th scope="col" className="py-1 text-right font-bold">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {entry.postings.map((p, i) => (
            <tr key={i} className={cx('border-t border-line', p.memberId === highlight && 'bg-chip')}>
              <th scope="row" className="py-1.5 pr-2 font-extrabold">
                {nameOf(p.memberId)}
              </th>
              <td className="py-1.5 pr-2 text-mute">{POSTING_LABELS[p.kind]}</td>
              <td className="py-1.5 text-right">
                <Signed paise={p.amountPaise} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-line">
            <th scope="row" colSpan={2} className="py-1.5 pr-2 font-extrabold">
              Adds up to
            </th>
            <td className="py-1.5 text-right font-black tabular-nums">{formatPaise(total)}</td>
          </tr>
        </tfoot>
      </table>
      <p className="mt-2 mb-0 text-[13px] text-mute">
        Net effect:{' '}
        {[...net]
          .map(([id, amount]) => `${nameOf(id)} ${formatSigned(amount)}${id === payer && amount > 0 ? ' (paid for the others)' : ''}`)
          .join(' · ')}
      </p>
    </>
  )
}

const PAYMENT_STATUS: Record<LedgerSettlement['status'], { label: string; className: string }> = {
  pending: { label: 'Waiting to be confirmed', className: 'border border-dashed border-mute/60 text-ink' },
  confirmed: { label: 'Confirmed', className: 'bg-good text-goodi' },
  declined: { label: 'Declined', className: 'bg-bad text-badi' },
  cancelled: { label: 'Cancelled', className: 'bg-chip text-mute' },
}

export function PaymentStatusBadge({ status }: { status: LedgerSettlement['status'] }) {
  return <span className={cx('rounded-md px-1.5 text-[11px] font-extrabold whitespace-nowrap', PAYMENT_STATUS[status].className)}>{PAYMENT_STATUS[status].label}</span>
}

/**
 * A payment between two members, opening to show who recorded it, who confirmed (or declined or
 * cancelled) it, and the entry it posted once confirmed. `actions`: confirm, decline or cancel.
 */
export function PaymentRow({
  ledger,
  settlement,
  nameOf,
  highlight,
  actions,
}: {
  ledger: Pick<GroupLedger, 'entries'>
  settlement: LedgerSettlement
  nameOf: (memberId: string) => string
  highlight?: string
  actions?: ReactNode
}) {
  const entry = settlement.status === 'confirmed' ? sourceEntryInForce(ledger, 'settlement', settlement.id) : null
  const when = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  const resolution =
    settlement.status === 'confirmed'
      ? `Confirmed${settlement.resolvedByName ? ` by ${settlement.resolvedByName}` : ''}`
      : settlement.status === 'declined'
        ? `Declined${settlement.resolvedByName ? ` by ${settlement.resolvedByName}` : ''}: it never arrived, so it doesn't count`
        : settlement.status === 'cancelled'
          ? `Cancelled${settlement.resolvedByName ? ` by ${settlement.resolvedByName}` : ''}, so it doesn't count`
          : `Waiting for ${nameOf(settlement.toId) === 'You' ? 'you' : nameOf(settlement.toId)} to confirm it. It doesn't count until then.`
  return (
    <details className="group rounded-xl border border-line bg-bg" data-settlement={settlement.id}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
          🤝
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-extrabold">{paymentTitle(settlement, nameOf)}</span>
          <span className="block text-[13px] text-mute">
            {formatLedgerDate(settlement.date)}
            {settlement.method !== 'manual' && ` · ${METHOD_LABELS[settlement.method]}`}
            {settlement.roundTransferId && ' · Settle-up round'}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(settlement.amountPaise)}</b>
          <PaymentStatusBadge status={settlement.status} />
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute transition-transform group-open:rotate-90" />
      </summary>
      <div className="grid gap-3 border-t border-line px-3 py-3 text-sm">
        {settlement.note && <p className="m-0 text-mute">“{settlement.note}”</p>}
        <p className="m-0">
          Recorded by {settlement.recordedByName ?? 'a member'} on {when(settlement.createdAt)}. {resolution}
          {settlement.resolvedAt && settlement.status !== 'pending' ? ` (${when(settlement.resolvedAt)}).` : ''}
        </p>
        {entry && <EntryPostings entry={entry} nameOf={nameOf} highlight={highlight} />}
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </details>
  )
}

function StatusBadge({ status }: { status: LedgerExpense['status'] }) {
  return status === 'approved' ? (
    <span className="rounded-md bg-good px-1.5 text-[11px] font-extrabold text-goodi">Approved</span>
  ) : status === 'disputed' ? (
    <span className="rounded-md bg-bad px-1.5 text-[11px] font-extrabold text-badi">Disputed</span>
  ) : (
    <span className="rounded-md border border-dashed border-mute/60 px-1.5 text-[11px] font-extrabold text-ink">Pending</span>
  )
}

/**
 * A debt between two people, opening to show the expenses it comes from. On a member's ledger
 * (`perspective`: their member id) it links to the other person's ledger.
 */
export function DebtRow({
  debt,
  nameOf,
  perspective,
  groupId,
  action,
}: {
  debt: Debt
  nameOf: (memberId: string) => string
  perspective?: string
  groupId: string
  /** e.g. recording a payment to settle it. */
  action?: ReactNode
}) {
  const from = nameOf(debt.fromId)
  const to = nameOf(debt.toId)
  const subject = (name: string) => (name === 'You' ? 'you' : name)
  const possessive = (name: string) => (name === 'You' ? 'Your' : `${name}'s`)
  const headline = `${from} ${from === 'You' ? 'owe' : 'owes'} ${subject(to)}`
  const other = perspective === debt.fromId ? debt.toId : debt.fromId
  return (
    <li>
      <details className="group rounded-xl border border-line bg-bg">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1 font-extrabold">{headline}</span>
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(debt.amountPaise)}</b>
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute transition-transform group-open:rotate-90" />
        </summary>
        <div className="border-t border-line px-3 py-2.5 text-sm">
          <ul className="m-0 grid list-none gap-1 p-0">
            {debt.sources.map((s) => (
              <li key={`${s.entryId}`} className="flex justify-between gap-3">
                <span className="min-w-0">
                  {s.title} <span className="text-mute">· {formatLedgerDate(s.date)}</span>
                  <span className="block text-[12px] text-mute">{debtSourceText(s.kind, s.amountPaise > 0, from, to)}</span>
                </span>
                <Signed paise={s.amountPaise} />
              </li>
            ))}
          </ul>
          {perspective && (
            <Link to={memberLedgerPath(groupId, other)} className="mt-2 inline-flex min-h-9 items-center font-extrabold underline underline-offset-2">
              Open {nameOf(other) === 'You' ? 'your' : possessive(nameOf(other))} ledger
            </Link>
          )}
          {action && <div className="mt-2 flex flex-wrap gap-2">{action}</div>}
        </div>
      </details>
    </li>
  )
}

/** "₹600 to Hari and ₹100 to Dev", "₹500 from Rahul, ₹200 from Dev and ₹100 from you". */
function amountsList(items: { amountPaise: number; name: string }[], word: 'to' | 'from'): string {
  const parts = items.map((i) => `${formatPaise(i.amountPaise)} ${word} ${i.name === 'You' ? 'you' : i.name}`)
  return parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

/**
 * One payment in a group's settlement plan, as a statement ("Rahul owes Hari"), opening to show
 * where it fits: what the payer owes in all and whom they pay, what the receiver is owed in all and
 * who pays them, any payments between them still waiting to be confirmed, and links to both
 * members' ledgers, where every entry behind their balances is listed.
 */
export function PlanRow({
  transfer,
  plan,
  nameOf,
  groupId,
  pending = [],
  action,
}: {
  transfer: Transfer
  /** The whole plan this payment is part of. */
  plan: Transfer[]
  nameOf: (memberId: string) => string
  groupId: string
  /** Payments from the payer to the receiver that are waiting to be confirmed. */
  pending?: LedgerSettlement[]
  /** e.g. recording the payment. */
  action?: ReactNode
}) {
  const from = nameOf(transfer.fromId)
  const to = nameOf(transfer.toId)
  const subject = (name: string) => (name === 'You' ? 'you' : name)
  const possessive = (name: string) => (name === 'You' ? 'your' : `${name}'s`)
  const pays = plan.filter((t) => t.fromId === transfer.fromId)
  const gets = plan.filter((t) => t.toId === transfer.toId)
  const owes = pays.reduce((s, t) => s + t.amountPaise, 0)
  const owed = gets.reduce((s, t) => s + t.amountPaise, 0)
  const waiting = pending.reduce((s, x) => s + x.amountPaise, 0)
  const headline = `${from} ${from === 'You' ? 'owe' : 'owes'} ${subject(to)}`
  const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
  return (
    <li>
      <details className="group rounded-xl border border-line bg-bg" data-transfer={`${transfer.fromId}>${transfer.toId}`}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block font-extrabold">{headline}</span>
            {waiting > 0 && <span className="block text-[12px] font-bold text-mute">{formatPaise(waiting)} waiting to be confirmed</span>}
          </span>
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(transfer.amountPaise)}</b>
          <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute transition-transform group-open:rotate-90" />
        </summary>
        <div className="grid gap-1.5 border-t border-line px-3 py-2.5 text-sm">
          <p className="m-0">
            {capital(from === 'You' ? 'you owe' : `${from} owes`)} {formatPaise(owes)} in all
            {pays.length === 1 ? `, all of it to ${subject(to)}.` : `: ${amountsList(pays.map((t) => ({ amountPaise: t.amountPaise, name: nameOf(t.toId) })), 'to')}.`}
          </p>
          <p className="m-0">
            {capital(to === 'You' ? 'you are' : `${to} is`)} owed {formatPaise(owed)} in all
            {gets.length === 1 ? `, all of it by ${subject(from)}.` : `: ${amountsList(gets.map((t) => ({ amountPaise: t.amountPaise, name: nameOf(t.fromId) })), 'from')}.`}
          </p>
          {waiting > 0 && (
            <p className="m-0 text-mute">
              {from === 'You' ? 'You have' : `${from} has`} recorded paying {subject(to)} {formatPaise(waiting)}, waiting for {subject(to)} to confirm it. It isn't in
              the balances until then.
            </p>
          )}
          <p className="m-0 flex flex-wrap gap-x-4">
            {[transfer.fromId, transfer.toId].map((id) => (
              <Link key={id} to={memberLedgerPath(groupId, id)} className="inline-flex min-h-9 items-center font-extrabold underline underline-offset-2">
                Open {possessive(nameOf(id))} ledger
              </Link>
            ))}
          </p>
          {action && <div className="flex flex-wrap gap-2">{action}</div>}
        </div>
      </details>
    </li>
  )
}
