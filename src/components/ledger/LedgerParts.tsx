import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { EXPENSE_CATEGORIES } from '../../lib/expenses'
import {
  entryInForce,
  entryPayer,
  explainExpense,
  expenseHistory,
  formatLedgerDate,
  formatSigned,
  paiseLabel,
  reversalReason,
  type Debt,
  type GroupLedger,
  type JournalEntry,
  type LedgerExpense,
  type LedgerMember,
} from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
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
 * One expense, opening to show everything behind it: each person's share and how it was worked
 * out, the journal entry it posted (or that it isn't posted while pending), and its corrections.
 */
export function ExpenseDetails({
  ledger,
  expense,
  nameOf,
  highlight,
}: {
  ledger: GroupLedger
  expense: LedgerExpense
  nameOf: (memberId: string) => string
  /** A member whose line to pick out. */
  highlight?: string
}) {
  const category = EXPENSE_CATEGORIES[expense.category]
  const explanation = explainExpense(expense)
  const entry = entryInForce(ledger, expense.id)
  const history = expenseHistory(ledger, expense.id)
  const pending = expense.status === 'pending'
  const leftovers = explanation.people.filter((p) => p.leftoverPaise > 0)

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
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-0.5">
          <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(expense.totalPaise)}</b>
          <StatusBadge status={expense.status} />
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
              Not posted: this expense is waiting for approval, so it doesn't count towards anyone's balance yet.
            </p>
          ) : (
            <EntryPostings entry={entry} nameOf={nameOf} highlight={highlight} />
          )}
        </div>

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
          {expense.status === 'approved' ? ' · Approved' : ' · Pending approval'}
        </p>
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
  const inForce = entryInForce(ledger, entry.expenseId)?.id === entry.id
  return `${posted}: posted ${formatPaise(total)}${inForce ? ' (in force)' : ''}`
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
              <td className="py-1.5 pr-2 text-mute">{p.kind === 'paid' ? 'Paid the bill (credit)' : 'Their share (debit)'}</td>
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

function StatusBadge({ status }: { status: LedgerExpense['status'] }) {
  return status === 'approved' ? (
    <span className="rounded-md bg-good px-1.5 text-[11px] font-extrabold text-goodi">Approved</span>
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
}: {
  debt: Debt
  nameOf: (memberId: string) => string
  perspective?: string
  groupId: string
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
                  <span className="block text-[12px] text-mute">
                    {s.amountPaise > 0 ? `${possessive(from)} share of what ${subject(to)} paid` : `${possessive(to)} share of what ${subject(from)} paid`}
                  </span>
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
        </div>
      </details>
    </li>
  )
}
