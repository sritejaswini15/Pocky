import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { explainExpense, explainRefund, formatLedgerDate, formatSigned, paiseLabel, paymentTitle, type GroupLedger } from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { paymentLabel } from '../../lib/personalExpenses'
import { DIRECTIONS, TRANSACTION_TYPES, type PersonalBooks, type Transaction } from '../../lib/personalLedger'
import { ChevronRightIcon } from '../icons'
import { cx } from '../ui'
import { EntryPostings, ledgerPath, Signed } from './LedgerParts'

/* ------------------------------------------------------------------------------------------------
 * Your personal ledger's transactions. Each one opens to its full breakdown: what it was, what it
 * did to what you spent and to your balance with others, how your part was worked out, and the
 * journal entry it came from (every posting, adding up to zero).
 * ---------------------------------------------------------------------------------------------- */

/** One group's part of your books, in the group ledger's shape (for the group ledger's explanations). */
export function groupView(books: PersonalBooks, groupId: string): GroupLedger {
  return {
    members: books.members.filter((m) => m.groupId === groupId),
    expenses: books.expenses.filter((e) => e.groupId === groupId),
    settlements: books.settlements.filter((s) => s.groupId === groupId),
    refunds: books.refunds.filter((r) => r.groupId === groupId),
    entries: books.entries.filter((e) => e.groupId === groupId),
  }
}

export const personalExpenseEditPath = (id: string) => `/app/expenses/personal/${id}/edit`

function emojiOf(tx: Transaction): string {
  if (tx.type === 'adjustment') return TRANSACTION_TYPES.adjustment.emoji
  if (tx.source === 'settlement') return TRANSACTION_TYPES.settlement_paid.emoji
  if (tx.source === 'refund') return TRANSACTION_TYPES.refund.emoji
  return tx.category?.emoji ?? TRANSACTION_TYPES[tx.type].emoji
}

export function TransactionRow({
  tx,
  books,
  nameOf,
  showBalance,
  actions,
}: {
  tx: Transaction
  books: PersonalBooks
  nameOf: (memberId: string) => string
  /** Show the running balance (only over an unbroken run of transactions). */
  showBalance: boolean
  actions?: ReactNode
}) {
  const where = tx.group ? tx.group.name : 'Personal'
  return (
    <details className="group rounded-xl border border-line bg-bg" data-transaction={tx.key}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
          {emojiOf(tx)}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate font-extrabold">{tx.title}</span>
          <span className="block text-[13px] text-mute">
            {formatLedgerDate(tx.date)} · {TRANSACTION_TYPES[tx.type].label} · {where}
            {tx.category ? ` · ${tx.category.label}` : ''}
          </span>
          {tx.note && <span className="block text-[12px] font-bold text-mute">{tx.note}</span>}
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5 text-right">
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(tx.amountPaise)}</b>
          <span className={cx('text-[12px] font-extrabold whitespace-nowrap', tx.direction === 'received' || tx.direction === 'owed' ? 'text-goodi' : tx.direction === 'none' ? 'text-mute' : 'text-ink')}>
            {DIRECTIONS[tx.direction]}
          </span>
          {tx.status === 'pending' ? (
            <span className="rounded-md border border-dashed border-mute/60 px-1.5 text-[11px] font-extrabold">Not counted yet</span>
          ) : (
            showBalance &&
            tx.runningBalancePaise !== null && (
              <span className="text-[12px] whitespace-nowrap text-mute tabular-nums" title="Your balance with others after this">
                Balance {formatSigned(tx.runningBalancePaise)}
              </span>
            )
          )}
        </span>
        <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute transition-transform group-open:rotate-90" />
      </summary>
      <div className="grid gap-4 border-t border-line px-3 py-3 text-sm">
        <TransactionBreakdown tx={tx} books={books} nameOf={nameOf} />
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
    </details>
  )
}

const heading = 'm-0 text-[13px] font-extrabold tracking-wide text-mute uppercase'

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 border-b border-line py-1.5">
      <dt className="text-mute">{label}</dt>
      <dd className="m-0 text-right font-bold">{children}</dd>
    </div>
  )
}

/** Everything behind one transaction. */
export function TransactionBreakdown({ tx, books, nameOf }: { tx: Transaction; books: PersonalBooks; nameOf: (memberId: string) => string }) {
  const view = tx.group ? groupView(books, tx.group.groupId) : null
  const me = tx.group?.memberId
  const expense = tx.expenseId && view ? (view.expenses.find((e) => e.id === tx.expenseId) ?? null) : null
  const entry = tx.entryId !== null ? (books.entries.find((e) => e.id === tx.entryId) ?? null) : null
  const settlement = tx.settlementId ? books.settlements.find((s) => s.id === tx.settlementId) : undefined
  const refund = tx.refundId ? books.refunds.find((r) => r.id === tx.refundId) : undefined
  const personal = tx.personalExpenseId ? books.personalExpenses.find((e) => e.id === tx.personalExpenseId) : undefined
  const personalEntry = tx.personalEntryId !== null ? books.personalEntries.find((e) => e.id === tx.personalEntryId) : undefined
  const mine = expense && me ? explainExpense(expense).people.find((p) => p.memberId === me) : undefined
  const explanation = expense ? explainExpense(expense) : null

  return (
    <>
      <dl className="m-0 grid gap-x-8 sm:grid-cols-2" aria-label="Details">
        <Fact label="Type">{tx.types.map((t) => TRANSACTION_TYPES[t].label).join(' + ')}</Fact>
        <Fact label="Date">{formatLedgerDate(tx.date)}</Fact>
        {tx.category && <Fact label="Category">{`${tx.category.emoji} ${tx.category.label}`}</Fact>}
        <Fact label="Group">{tx.group ? tx.group.name : 'None (personal)'}</Fact>
        {personal && <Fact label="Merchant">{personal.merchant ?? 'None'}</Fact>}
        {personal && <Fact label="Paid by">{paymentLabel(personal.paymentMethod)}</Fact>}
        <Fact label="Payment direction">{DIRECTIONS[tx.direction]}</Fact>
        <Fact label="Amount">{formatPaise(tx.amountPaise)}</Fact>
        {tx.components.length > 1 &&
          tx.components.map((c) => (
            <Fact key={c.type} label={`· ${TRANSACTION_TYPES[c.type].label}`}>
              {formatPaise(c.amountPaise)}
            </Fact>
          ))}
        <Fact label="What you spent">
          <Signed paise={tx.spendingPaise} />
        </Fact>
        <Fact label="Your balance with others">
          <Signed paise={tx.balancePaise} />
        </Fact>
        {tx.status === 'confirmed' && tx.runningBalancePaise !== null && <Fact label="Balance with others after it">{formatSigned(tx.runningBalancePaise)}</Fact>}
        <Fact label="Status">{tx.status === 'pending' ? 'Pending: not counted in any balance yet' : 'Confirmed: in your ledger'}</Fact>
      </dl>

      {/* A group expense: how your share was worked out. */}
      {expense && tx.source === 'group_expense' && explanation && (
        <div>
          <h4 className={heading}>How your part was worked out</h4>
          <p className="mt-1 mb-1">
            <b>{expense.title}</b>: {formatPaise(expense.totalPaise)}, paid by {nameOf(expense.paidBy) === 'You' ? 'you' : nameOf(expense.paidBy)}. {explanation.method}.{' '}
            {explanation.summary}
          </p>
          {mine ? (
            <p className="m-0 text-mute">
              Your share, {formatPaise(mine.sharePaise)}: {mine.basis.length ? mine.basis.join('; ') : 'as entered'}
              {mine.leftoverPaise > 0 ? `, + ${paiseLabel(mine.leftoverPaise)} left over from rounding` : ''}.
            </p>
          ) : (
            <p className="m-0 text-mute">You weren't in this one: you paid it for the others.</p>
          )}
        </div>
      )}

      {/* A refund: who got it and each person's part. */}
      {refund && view && (
        <div>
          <h4 className={heading}>The refund</h4>
          <p className="mt-1 mb-1">
            {formatPaise(refund.amountPaise)} back on <b>{expense?.title ?? 'an expense'}</b>, received by {nameOf(refund.receivedBy) === 'You' ? 'you' : nameOf(refund.receivedBy)}, divided in proportion
            to what was still refundable of each share{refund.note ? ` (“${refund.note}”)` : ''}:
          </p>
          <ul className="m-0 grid list-none gap-0.5 p-0">
            {explainRefund(view, refund, expense).map((p) => (
              <li key={p.memberId} className={cx('flex justify-between gap-2', p.memberId === me && 'font-extrabold')}>
                <span>
                  {nameOf(p.memberId)}
                  {p.refundablePaise !== null && <span className="font-normal text-mute"> · {formatPaise(p.refundablePaise)} refundable</span>}
                </span>
                <span className="tabular-nums">{formatPaise(p.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* A payment. */}
      {settlement && (
        <div>
          <h4 className={heading}>The payment</h4>
          <p className="mt-1 mb-0">
            {paymentTitle(settlement, nameOf)} {formatPaise(settlement.amountPaise)} on {formatLedgerDate(settlement.date)}
            {settlement.note ? ` (“${settlement.note}”)` : ''}. Recorded by {settlement.recordedByName ?? 'a member'}
            {settlement.status === 'confirmed' ? `, confirmed by ${settlement.resolvedByName ?? 'whoever was paid'}.` : '.'}
            {settlement.status === 'pending' && ` It counts once ${nameOf(settlement.toId) === 'You' ? 'you confirm' : `${nameOf(settlement.toId)} confirms`} it.`}
          </p>
        </div>
      )}

      {tx.status === 'pending' && tx.source === 'group_expense' && <p className="m-0">Not posted: this expense is waiting for approval, so it isn't in any balance yet.</p>}

      {/* The group journal entry it came from. */}
      {entry && (
        <div>
          <h4 className={heading}>{entry.kind === 'reversal' ? 'The correction' : 'In the books'}</h4>
          {entry.kind === 'reversal' && <p className="mt-1 mb-0">This entry undoes entry #{entry.reversesEntryId} exactly: every posting reversed.</p>}
          <EntryPostings entry={entry} nameOf={nameOf} highlight={me} />
        </div>
      )}

      {/* Your own books. */}
      {personalEntry && (
        <div>
          <h4 className={heading}>In your books</h4>
          {personal?.description && <p className="mt-1 mb-0 text-mute">“{personal.description}”</p>}
          <table className="mt-1 w-full border-collapse text-left">
            <caption className="mb-1 text-left text-mute">
              Your journal entry #{personalEntry.id}, {formatLedgerDate(personalEntry.entryDate)}
            </caption>
            <thead>
              <tr className="text-[12px] text-mute">
                <th scope="col" className="py-1 pr-2 font-bold">
                  Account
                </th>
                <th scope="col" className="py-1 text-right font-bold">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {personalEntry.postings.map((p) => (
                <tr key={p.account} className="border-t border-line">
                  <th scope="row" className="py-1.5 pr-2 font-extrabold">
                    {p.account === 'spending' ? 'Spending (what you spent)' : 'Wallet (what you paid with)'}
                  </th>
                  <td className="py-1.5 text-right">
                    <Signed paise={p.amountPaise} />
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-line">
                <th scope="row" className="py-1.5 pr-2 font-extrabold">
                  Adds up to
                </th>
                <td className="py-1.5 text-right font-black tabular-nums">{formatPaise(personalEntry.postings.reduce((s, p) => s + p.amountPaise, 0))}</td>
              </tr>
            </tfoot>
          </table>
          {personalEntry.kind === 'reversal' && <p className="mt-1 mb-0 text-mute">This undoes entry #{personalEntry.reversesEntryId} exactly.</p>}
        </div>
      )}

      {tx.group && tx.group.membershipStatus === 'active' && (
        <Link to={ledgerPath(tx.group.groupId)} className="inline-flex min-h-9 items-center font-extrabold underline underline-offset-2">
          Open {tx.group.name}'s ledger
        </Link>
      )}
      {personal && personal.status === 'recorded' && tx.type === 'personal_expense' && !books.personalEntries.some((e) => e.reversesEntryId === tx.personalEntryId) && (
        <Link to={personalExpenseEditPath(personal.id)} className="inline-flex min-h-9 items-center font-extrabold underline underline-offset-2">
          Edit or delete this expense
        </Link>
      )}
    </>
  )
}
