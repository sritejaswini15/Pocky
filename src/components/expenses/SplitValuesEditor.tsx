import { useId, type InputHTMLAttributes } from 'react'
import {
  formatBasisPoints,
  formatShare,
  SHARES_MAX,
  valueText,
  type DraftErrors,
  type DraftEvaluation,
  type ExpenseDraft,
  type ExpenseMember,
  type ValueSplitType,
} from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { cx } from '../ui'
import { FieldError, inputClass, MoneyInput, PersonAvatar, personLabel, Stepper } from './fields'

/** A percentage: "%" after it, a decimal keypad on phones. The value stays the text as typed. */
function PercentInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <input {...rest} type="text" inputMode="decimal" autoComplete="off" className={cx(inputClass, 'pr-7 tabular-nums', className)} />
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center font-extrabold text-mute">
        %
      </span>
    </div>
  )
}

const shareCount = (n: number) => `${n} ${n === 1 ? 'share' : 'shares'}`

/**
 * Exact amounts, percentages or shares: a line for each person in the split, to type in what they
 * owe, their percentage or their number of shares. Shows what each person comes to once the whole
 * expense calculates (straight from the expense splitting engine), and how much of the total, or of
 * 100%, is still to assign.
 */
export function SplitValuesEditor({
  method,
  draft,
  evaluation,
  participants,
  meId,
  errors,
  onChange,
  disabled,
}: {
  method: ValueSplitType
  draft: ExpenseDraft
  evaluation: DraftEvaluation
  /** The people in the split, in split order. */
  participants: ExpenseMember[]
  meId: string | null
  /** Shown once the user has tried to save. */
  errors: Pick<DraftErrors, 'values' | 'person'>
  onChange: (memberId: string, text: string) => void
  disabled?: boolean
}) {
  const id = useId()
  const { summary, people, values } = evaluation
  const owed = new Map(people?.map((p) => [p.memberId, p.amountPaise]) ?? [])
  const total = summary.totalPaise

  let status: string | null = null
  let done = false
  if (method === 'UNEQUAL') {
    const remaining = summary.remainingPaise
    if (total !== null && remaining !== null) {
      done = remaining === 0
      status = remaining === 0 ? `All ${formatPaise(total)} assigned` : remaining > 0 ? `${formatPaise(remaining)} left to assign` : `${formatPaise(-remaining)} over the total`
    }
  } else if (method === 'PERCENTAGE') {
    const remaining = summary.remainingBasisPoints ?? 0
    done = remaining === 0
    status = remaining === 0 ? '100% assigned' : remaining > 0 ? `${formatBasisPoints(remaining)} left to assign` : `${formatBasisPoints(-remaining)} over 100%`
  } else {
    status = `${shareCount(summary.totalShares ?? 0)} in all`
  }

  const heading = method === 'UNEQUAL' ? 'Who owes how much?' : method === 'PERCENTAGE' ? 'What percentage each?' : 'How many shares each?'

  return (
    <div
      role="group"
      aria-labelledby={`${id}-heading`}
      aria-describedby={errors.values ? `${id}-error` : undefined}
      tabIndex={-1}
      data-invalid={errors.values ? '' : undefined}
      className="grid gap-2 outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span id={`${id}-heading`} className="text-[15px] font-extrabold">
          {heading}
        </span>
        {participants.length > 0 && (
          <span aria-live="polite" data-testid="values-status" className={cx('text-[13px] font-extrabold', done ? 'text-goodi' : 'text-mute')}>
            {status}
          </span>
        )}
      </div>

      {participants.length === 0 ? (
        <p className="m-0 text-sm text-mute">Choose who's in the split first.</p>
      ) : (
        <ul className="m-0 grid list-none gap-2.5 p-0">
          {participants.map((person) => {
            const name = personLabel(person, meId)
            const whom = name === 'You' ? 'you' : name
            const text = valueText(draft, method, person.memberId)
            const error = errors.person[person.memberId]
            const errorId = `${id}-${person.memberId}-error`
            const value = values[person.memberId]
            const amount = owed.get(person.memberId)
            // What their value comes to: the amount once everything adds up, or (exact amounts)
            // their part of the total. Display only.
            const detail =
              amount !== undefined
                ? method === 'UNEQUAL'
                  ? total !== null
                    ? `${formatShare(amount, total)} of the total`
                    : null
                  : formatPaise(amount)
                : method === 'UNEQUAL' && value !== undefined && value >= 0 && total !== null
                  ? `${formatShare(value, total)} of the total`
                  : null
            const field = {
              value: text,
              disabled,
              'aria-invalid': !!error || undefined,
              'aria-describedby': error ? errorId : undefined,
              'data-invalid': error ? '' : undefined,
            }
            return (
              <li key={person.memberId} className="grid gap-1">
                <div className="flex items-center gap-2.5">
                  <PersonAvatar person={person} />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm font-bold">
                      {name}
                      {person.invited && <span className="font-semibold text-mute"> (invited)</span>}
                    </span>
                    {detail && (
                      <span className="text-[13px] font-bold text-mute tabular-nums" data-testid="value-detail">
                        {detail}
                      </span>
                    )}
                  </span>
                  {method === 'UNEQUAL' ? (
                    <div className="w-32 shrink-0">
                      <MoneyInput {...field} onChange={(e) => onChange(person.memberId, e.target.value)} placeholder="0.00" aria-label={`Amount for ${whom}`} />
                    </div>
                  ) : method === 'PERCENTAGE' ? (
                    <div className="w-28 shrink-0">
                      <PercentInput {...field} onChange={(e) => onChange(person.memberId, e.target.value)} placeholder="0" aria-label={`Percentage for ${whom}`} />
                    </div>
                  ) : (
                    <Stepper
                      value={text}
                      min={1}
                      max={SHARES_MAX}
                      onChange={(n) => onChange(person.memberId, String(n))}
                      onType={(typed) => onChange(person.memberId, typed)}
                      label={`Shares for ${whom}`}
                      lessLabel={`One fewer share for ${whom}`}
                      moreLabel={`One more share for ${whom}`}
                      invalid={!!error}
                      describedBy={error ? errorId : undefined}
                      disabled={disabled}
                      compact
                    />
                  )}
                </div>
                <FieldError id={errorId}>{error}</FieldError>
              </li>
            )
          })}
        </ul>
      )}
      <FieldError id={`${id}-error`}>{errors.values}</FieldError>
    </div>
  )
}
