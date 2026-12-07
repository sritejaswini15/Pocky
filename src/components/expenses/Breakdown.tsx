import type { ReactNode } from 'react'
import {
  EXPENSE_CATEGORIES,
  formatBasisPoints,
  formatShare,
  SPLIT_TYPES,
  type DraftEvaluation,
  type ExpenseDraft,
  type ExpenseMember,
} from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { CheckIcon } from '../icons'
import { cx } from '../ui'
import { PersonAvatar, personLabel } from './fields'

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
const shareCount = (n: number) => `${n} ${n === 1 ? 'share' : 'shares'}`

function Row({ label, testId, children, warn }: { label: string; testId: string; children: ReactNode; warn?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className="text-mute">{label}</dt>
      <dd className={cx('m-0 font-extrabold tabular-nums', warn && 'text-badi')} data-testid={testId}>
        {children}
      </dd>
    </div>
  )
}

/**
 * The live breakdown beside (or, on phones, below) the form, straight from the expense splitting
 * engine: the total, what is shared out and what is left (in rupees, or for percentages in
 * percent), whether it adds up, and each person's percentage of the total and amount (with their
 * percentage or shares as entered, or their items for Dutch). Amounts appear only once the whole expense calculates, so
 * a half-finished expense never shows numbers that wouldn't be saved. `footer` holds the save button.
 */
export function Breakdown({
  draft,
  evaluation,
  members,
  meId,
  showIssues,
  footer,
}: {
  draft: ExpenseDraft
  evaluation: DraftEvaluation
  members: ExpenseMember[]
  meId: string | null
  /** After a save attempt: list what's still missing. */
  showIssues: boolean
  footer: ReactNode
}) {
  const byId = new Map(members.map((m) => [m.memberId, m]))
  const payer = draft.paidBy ? byId.get(draft.paidBy) : undefined
  const category = EXPENSE_CATEGORIES[draft.category]
  const { summary, people: allocations } = evaluation
  const totalPaise = summary.totalPaise
  const splitType = draft.splitType
  const dutch = splitType === 'DUTCH'
  const balanced = allocations !== null
  const amounts = new Map(allocations?.map((p) => [p.memberId, p]) ?? [])
  const remaining = summary.remainingPaise
  const remainingPercent = summary.remainingBasisPoints

  const method = dutch
    ? `Dutch · ${draft.items.length} ${draft.items.length === 1 ? 'item' : 'items'}`
    : `${SPLIT_TYPES[splitType].summary} · ${people(evaluation.participants.length)}`
  // Exact amounts, percentages and shares: someone's value is missing or can't be used.
  const valueError = evaluation.participants.map((id) => evaluation.errors.person[id]).find(Boolean)

  let status: ReactNode
  if (balanced) {
    status = (
      <>
        <CheckIcon className="size-3.5" /> Shares add up to {formatPaise(summary.allocatedPaise)}
      </>
    )
  } else if (totalPaise === null) {
    status = dutch ? 'Enter the total, then add the items and who had them' : "Enter the amount and who's in"
  } else if (dutch && summary.itemsTotalPaise !== null && summary.itemsTotalPaise !== totalPaise && evaluation.errors.items) {
    const gap = summary.itemsTotalPaise - totalPaise
    status = gap < 0 ? `Items are ${formatPaise(-gap)} short of the total` : `Items are ${formatPaise(gap)} over the total`
  } else if (dutch) {
    status = 'Finish the items and say who had them'
  } else if (evaluation.errors.participants) {
    status = evaluation.errors.participants
  } else if (splitType === 'UNEQUAL' && remaining !== null && remaining !== 0 && summary.allocatedPaise > 0) {
    status = remaining > 0 ? `${formatPaise(remaining)} left to assign` : `${formatPaise(-remaining)} over the total`
  } else if (splitType === 'PERCENTAGE' && remainingPercent !== null && remainingPercent !== 0 && (summary.allocatedBasisPoints ?? 0) > 0) {
    status = remainingPercent > 0 ? `${formatBasisPoints(remainingPercent)} left to assign` : `${formatBasisPoints(-remainingPercent)} over 100%`
  } else {
    status = evaluation.errors.amount ?? valueError ?? "Choose who's in the split"
  }

  return (
    <section aria-labelledby="expense-breakdown-title" className="rounded-2xl border border-line bg-panel shadow-soft">
      <div className="border-b border-line px-4 pt-4 pb-3">
        <h2 id="expense-breakdown-title" className="text-[19px]">
          Breakdown
        </h2>
        <div className="mt-2 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 flex items-center gap-1.5 text-sm font-bold text-mute">
              <span aria-hidden="true">{category.emoji}</span>
              <span className="truncate">{draft.title.trim() || 'New expense'}</span>
            </p>
            <p className="m-0 text-[13px] text-mute">{method}</p>
          </div>
          <div className="text-right">
            <span className="block text-[12px] font-extrabold tracking-wide text-mute uppercase">Total</span>
            <b className="block text-[28px] leading-tight font-black tabular-nums [overflow-wrap:anywhere]" data-testid="expense-total">
              {totalPaise !== null ? formatPaise(totalPaise) : '₹—'}
            </b>
          </div>
        </div>
        <p className="mt-2 mb-0 text-sm font-bold">
          Paid by <span className="font-black">{payer ? personLabel(payer, meId) : '—'}</span>
          {payer?.invited && <span className="font-semibold text-mute"> (invited)</span>}
        </p>
      </div>

      <div className="px-4 py-3">
        <dl aria-label="Totals" className="m-0 mb-3 grid gap-1 text-sm">
          {dutch && (
            <Row label="Items total" testId="items-total">
              {summary.itemsTotalPaise !== null ? formatPaise(summary.itemsTotalPaise) : '—'}
            </Row>
          )}
          {splitType === 'PERCENTAGE' && (
            <>
              <Row label="Percentages" testId="percent-allocated">
                {formatBasisPoints(summary.allocatedBasisPoints ?? 0)}
              </Row>
              <Row label={remainingPercent !== null && remainingPercent < 0 ? 'Over 100%' : 'Unassigned'} testId="percent-remaining" warn={!!remainingPercent}>
                {formatBasisPoints(Math.abs(remainingPercent ?? 0))}
              </Row>
            </>
          )}
          {splitType === 'SHARES' && (
            <Row label="Shares" testId="total-shares">
              {shareCount(summary.totalShares ?? 0)}
            </Row>
          )}
          <Row label="Allocated" testId="allocated">
            {formatPaise(summary.allocatedPaise)}
          </Row>
          {(dutch || splitType === 'UNEQUAL') && (
            <Row label={remaining !== null && remaining < 0 ? 'Over the total' : 'Remaining'} testId="remaining" warn={remaining !== null && remaining !== 0}>
              {remaining !== null ? formatPaise(Math.abs(remaining)) : '—'}
            </Row>
          )}
        </dl>

        {evaluation.participants.length === 0 ? (
          <p className="m-0 py-2 text-sm text-mute">Choose who's in the split to see everyone's share.</p>
        ) : (
          <ul aria-label="Each person's share" className="m-0 grid list-none gap-2.5 p-0">
            {evaluation.participants.map((memberId) => {
              const person = byId.get(memberId)
              if (!person) return null
              const allocation = amounts.get(memberId)
              // Their share of the total: for percentages, exactly as entered; otherwise worked out
              // from their amount (display only, to a tenth of a percent).
              const percent = allocation
                ? splitType === 'PERCENTAGE' && allocation.value !== null
                  ? formatBasisPoints(allocation.value)
                  : totalPaise !== null
                    ? formatShare(allocation.amountPaise, totalPaise)
                    : null
                : null
              return (
                <li key={memberId} className="grid gap-1">
                  <div className="flex items-center gap-2.5">
                    <PersonAvatar person={person} />
                    <span className="min-w-0 flex-1 truncate text-sm font-bold">
                      {personLabel(person, meId)}
                      {memberId === draft.paidBy && <span className="font-semibold text-mute"> · paid</span>}
                      {splitType === 'SHARES' && allocation?.value != null && (
                        <span className="font-semibold text-mute"> · {shareCount(allocation.value)}</span>
                      )}
                    </span>
                    {percent && <span className="text-[13px] font-bold text-mute tabular-nums">{percent}</span>}
                    <b className={cx('font-black tabular-nums', !allocation && 'text-mute')}>
                      {allocation ? formatPaise(allocation.amountPaise) : '—'}
                    </b>
                  </div>
                  {dutch && allocation && allocation.items.length > 0 && (
                    <ul aria-label={memberId === meId ? 'What you had' : `What ${person.name} had`} className="m-0 ml-[42px] grid list-none gap-0.5 p-0 text-[13px] text-mute">
                      {allocation.items.map((item) => (
                        <li key={item.key} className="flex justify-between gap-2">
                          <span className="min-w-0 truncate">
                            {item.name}
                            {item.units !== null && <> ×{item.units}</>}
                          </span>
                          <span className="font-bold tabular-nums">{formatPaise(item.amountPaise)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ul>
        )}

        <p
          aria-live="polite"
          data-testid="split-status"
          className={cx(
            'mt-3 mb-0 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-extrabold',
            balanced ? 'bg-good text-goodi' : 'bg-chip text-mute',
          )}
        >
          {status}
        </p>
        {!balanced && evaluation.participants.length > 0 && totalPaise !== null && (
          <p className="mt-1.5 mb-0 text-[12px] text-mute">Amounts appear once everything adds up.</p>
        )}

        {showIssues && evaluation.issues.length > 0 && (
          <div role="alert" className="mt-3 rounded-xl bg-bad px-3.5 py-2.5 text-sm font-bold text-badi">
            <p className="m-0">Before you save:</p>
            <ul className="mt-1 mb-0 grid gap-0.5 pl-5">
              {evaluation.issues.slice(0, 6).map((issue, i) => (
                <li key={i}>{issue}</li>
              ))}
              {evaluation.issues.length > 6 && <li>…and {evaluation.issues.length - 6} more</li>}
            </ul>
          </div>
        )}
      </div>

      <div className="border-t border-line px-4 py-3">{footer}</div>
    </section>
  )
}
