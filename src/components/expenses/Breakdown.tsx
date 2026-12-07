import type { ReactNode } from 'react'
import { EXPENSE_CATEGORIES, type DraftEvaluation, type ExpenseDraft, type ExpenseMember } from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { CheckIcon } from '../icons'
import { cx } from '../ui'
import { PersonAvatar, personLabel } from './fields'

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/**
 * The live breakdown beside (or, on phones, below) the form: the total, who paid, each person's
 * share as it will be saved, and whether the shares add up. `footer` holds the save button.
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
  const { totalPaise, allocatedPaise, shares } = evaluation
  const dutch = draft.splitType === 'DUTCH'
  const balanced = totalPaise !== null && totalPaise > 0 && allocatedPaise === totalPaise && shares.every((s) => s.sharePaise > 0)
  const left = totalPaise !== null ? totalPaise - allocatedPaise : null

  const method = dutch
    ? `Dutch · ${draft.items.length} ${draft.items.length === 1 ? 'item' : 'items'}`
    : `Split equally · ${people(evaluation.participants.length)}`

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
        {shares.length === 0 ? (
          <p className="m-0 py-2 text-sm text-mute">Choose who's in the split to see everyone's share.</p>
        ) : (
          <ul aria-label="Each person's share" className="m-0 grid list-none gap-2 p-0">
            {shares.map((share) => {
              const person = byId.get(share.memberId)
              if (!person) return null
              const known = dutch ? share.sharePaise > 0 || balanced : totalPaise !== null && !evaluation.errors.amount
              return (
                <li key={share.memberId} className="flex items-center gap-2.5">
                  <PersonAvatar person={person} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">
                    {personLabel(person, meId)}
                    {share.memberId === draft.paidBy && <span className="font-semibold text-mute"> · paid</span>}
                  </span>
                  <b className={cx('font-black tabular-nums', !known && 'text-mute')}>{known ? formatPaise(share.sharePaise) : '—'}</b>
                </li>
              )
            })}
          </ul>
        )}

        <p
          aria-live="polite"
          className={cx(
            'mt-3 mb-0 flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-extrabold',
            balanced ? 'bg-good text-goodi' : 'bg-chip text-mute',
          )}
        >
          {balanced ? (
            <>
              <CheckIcon className="size-3.5" /> Shares add up to {formatPaise(totalPaise ?? 0)}
            </>
          ) : dutch && left !== null && left > 0 && allocatedPaise > 0 ? (
            <>{formatPaise(left)} of the items still to share out</>
          ) : dutch ? (
            <>Add items and say who had them</>
          ) : (
            <>Enter the amount and who's in</>
          )}
        </p>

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
