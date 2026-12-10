import { useId, useState, type FormEvent } from 'react'
import { DECISION_LABELS, partOf, REVIEW_NOTE_MAX, type ApproverState, type ReviewAnswer } from '../../lib/approvals'
import { explainExpense, type LedgerExpense, type ReviewDecision } from '../../lib/ledger'
import { formatPaise, parseRupees } from '../../lib/money'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { Button, Notice, cx } from '../ui'

/* ------------------------------------------------------------------------------------------------
 * What everyone in an expense sees before answering it (Phase 8), signed in or through a share
 * link: their own part (the items they had, their part of each tax and fee, their share, what they
 * owe and to whom), the bill or split it comes from, and the answer form.
 * ---------------------------------------------------------------------------------------------- */

const rowClass = 'flex items-baseline justify-between gap-3 border-t border-line py-1.5 first:border-t-0'

/** One person's part of a version: what it says is theirs, line by line, down to what they owe. */
export function PartBreakdown({
  expense,
  memberId,
  nameOf,
  headingId,
}: {
  expense: LedgerExpense
  memberId: string
  /** "You" for the viewer. */
  nameOf: (memberId: string) => string
  headingId?: string
}) {
  const part = partOf(expense, memberId)
  const payer = nameOf(expense.paidBy)
  const you = nameOf(memberId) === 'You'
  const subject = you ? 'You' : nameOf(memberId)
  const owesLine = part.paidPaise
    ? `${subject} paid the whole ${formatPaise(expense.totalPaise)}: the others owe ${you ? 'you' : nameOf(memberId)} ${formatPaise(expense.totalPaise - part.sharePaise)}`
    : part.sharePaise
      ? `${subject} ${you ? 'owe' : 'owes'} ${payer === 'You' ? 'you' : payer} ${formatPaise(part.owesPaise)}`
      : `${subject} ${you ? 'have' : 'has'} no share of this expense`
  return (
    <div className="grid gap-3" aria-labelledby={headingId}>
      <dl className="m-0 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Fact label="Expense total">{formatPaise(expense.totalPaise)}</Fact>
        <Fact label="Paid by">{payer}</Fact>
        <Fact label={you ? 'Your share' : `${nameOf(memberId)}'s share`}>{formatPaise(part.sharePaise)}</Fact>
      </dl>
      {part.items.length > 0 && (
        <div>
          <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">{you ? 'Your items' : 'Items'}</h4>
          <ul className="m-0 mt-1 list-none p-0 text-sm">
            {part.items.map((item, i) => (
              <li key={i} className={rowClass}>
                <span className="min-w-0">
                  {item.name}
                  {item.detail && <span className="text-mute"> · {item.detail}</span>}
                </span>
                <b className="tabular-nums">{formatPaise(item.amountPaise)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
      {part.charges.length > 0 && (
        <div>
          <h4 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">{you ? 'Your part of taxes and fees' : 'Taxes and fees'}</h4>
          <ul className="m-0 mt-1 list-none p-0 text-sm">
            {part.charges.map((charge, i) => (
              <li key={i} className={rowClass}>
                <span className="min-w-0">{charge.label}</span>
                <b className="tabular-nums">{charge.amountPaise < 0 ? `−${formatPaise(-charge.amountPaise)}` : formatPaise(charge.amountPaise)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="m-0 rounded-xl bg-chip px-3 py-2 text-sm font-extrabold" data-testid="amount-owed">
        {owesLine}
      </p>
    </div>
  )
}

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="rounded-xl border border-line bg-bg px-3 py-2">
      <dt className="text-[12px] font-bold text-mute">{label}</dt>
      <dd className="m-0 truncate font-black tabular-nums">{children}</dd>
    </div>
  )
}

/** The whole of a version: the bill line by line (from a receipt, or item by item), or how the total was split. */
export function VersionLines({ expense, nameOf, caption }: { expense: LedgerExpense; nameOf: (memberId: string) => string; caption: string }) {
  const explanation = explainExpense(expense)
  const who = (ids: string[]) => (ids.length ? ids.map(nameOf).join(', ') : 'nobody')
  return (
    <div className="grid gap-3 text-sm">
      <p className="m-0">
        <b>{explanation.method}.</b> {explanation.summary}
      </p>
      {expense.bill ? (
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">{caption}</caption>
          <tbody>
            {expense.bill.items.map((item, i) => (
              <tr key={`i${i}`} className="border-t border-line align-top first:border-t-0">
                <th scope="row" className="py-1.5 pr-2 font-bold">
                  {item.name}
                  <span className="block text-[12px] font-semibold text-mute">{who(item.shares.map((s) => s.memberId))}</span>
                </th>
                <td className="py-1.5 text-right font-extrabold tabular-nums">{formatPaise(item.amountPaise)}</td>
              </tr>
            ))}
            {expense.bill.charges.map((charge, i) => (
              <tr key={`c${i}`} className="border-t border-line align-top">
                <th scope="row" className="py-1.5 pr-2 font-bold">
                  {charge.label}
                  <span className="block text-[12px] font-semibold text-mute">{charge.distribution === 'equal' ? 'Divided equally' : 'In proportion to what each person had'}</span>
                </th>
                <td className="py-1.5 text-right font-extrabold tabular-nums">
                  {charge.amountPaise < 0 ? `−${formatPaise(-charge.amountPaise)}` : formatPaise(charge.amountPaise)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line">
              <th scope="row" className="py-1.5 pr-2 font-extrabold">
                Total
              </th>
              <td className="py-1.5 text-right font-black tabular-nums">{formatPaise(expense.totalPaise)}</td>
            </tr>
          </tfoot>
        </table>
      ) : (
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">{caption}</caption>
          <tbody>
            {explanation.people.map((p) => (
              <tr key={p.memberId} className="border-t border-line align-top first:border-t-0">
                <th scope="row" className="py-1.5 pr-2 font-bold">
                  {nameOf(p.memberId)}
                  {p.basis.length > 0 && <span className="block text-[12px] font-semibold text-mute">{p.basis.join(' · ')}</span>}
                </th>
                <td className="py-1.5 text-right font-extrabold tabular-nums">{formatPaise(p.sharePaise)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-line">
              <th scope="row" className="py-1.5 pr-2 font-extrabold">
                Total
              </th>
              <td className="py-1.5 text-right font-black tabular-nums">{formatPaise(expense.totalPaise)}</td>
            </tr>
          </tfoot>
        </table>
      )}
    </div>
  )
}

const DECISIONS: [ReviewDecision, string, string][] = [
  ['accepted', 'Accept', 'It’s right: count it in the balances'],
  ['disputed', 'Dispute', 'Something is wrong with it'],
  ['correction_requested', 'Ask for a correction', 'Say what it should be, and your share if you know it'],
]

/** A small pill for where someone stands on a version. */
export function DecisionBadge({ state }: { state: ApproverState }) {
  const tone =
    state === 'accepted'
      ? 'bg-good text-goodi'
      : state === 'waiting'
        ? 'border border-dashed border-mute/60 text-ink'
        : 'bg-bad text-badi'
  return <span className={cx('rounded-md px-1.5 text-[11px] font-extrabold whitespace-nowrap', tone)}>{DECISION_LABELS[state]}</span>
}

/**
 * Accept, dispute or ask for a correction (with a note, and a share you'd suggest). A dispute or a
 * correction request needs a note, so whoever added it knows what to put right.
 */
export function AnswerForm({
  totalPaise,
  current,
  onAnswer,
  disabled,
  label = 'Your answer',
}: {
  totalPaise: number
  current: ReviewDecision | null
  onAnswer: (answer: ReviewAnswer) => Promise<void>
  disabled?: boolean
  label?: string
}) {
  const ids = { note: useId(), noteError: useId(), share: useId(), shareError: useId(), legend: useId() }
  const [decision, setDecision] = useState<ReviewDecision | null>(null)
  const [note, setNote] = useState('')
  const [share, setShare] = useState('')
  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const needsNote = decision === 'disputed' || decision === 'correction_requested'
  const trimmed = note.trim()
  const noteError = attempted && needsNote && !trimmed ? "Say what's wrong, so it can be put right." : null
  const parsedShare = share.trim() ? parseRupees(share) : null
  const shareError =
    attempted && decision === 'correction_requested' && parsedShare
      ? !parsedShare.ok
        ? 'Enter an amount like 250 or 250.50.'
        : parsedShare.paise > totalPaise
          ? `It can't be more than the whole expense (${formatPaise(totalPaise)}).`
          : null
      : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!decision || saving) return
    setAttempted(true)
    const shareOk = !(decision === 'correction_requested' && parsedShare && (!parsedShare.ok || parsedShare.paise > totalPaise))
    if ((needsNote && !trimmed) || !shareOk) return
    setSaving(true)
    setError(null)
    try {
      await onAnswer({
        decision,
        note: needsNote ? trimmed : null,
        suggestedSharePaise: decision === 'correction_requested' && parsedShare?.ok ? parsedShare.paise : null,
      })
      setDecision(null)
      setNote('')
      setShare('')
      setAttempted(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't send your answer. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label={label} className="grid gap-3">
      <fieldset className="m-0 grid gap-2 border-0 p-0" aria-describedby={ids.legend}>
        <legend id={ids.legend} className={cx(labelClass, 'mb-1 p-0')}>
          {current ? 'Change your answer' : 'Is this right?'}
        </legend>
        {DECISIONS.map(([value, title, hint]) => (
          <label
            key={value}
            className={cx(
              'flex cursor-pointer items-start gap-2.5 rounded-xl border px-3 py-2.5',
              decision === value ? 'border-transparent bg-pink text-pinkink' : 'border-line bg-bg hover:bg-chip',
            )}
          >
            <input
              type="radio"
              name={`answer-${ids.legend}`}
              value={value}
              checked={decision === value}
              onChange={() => {
                setDecision(value)
                setError(null)
              }}
              disabled={disabled || saving}
              className="mt-1"
            />
            <span>
              <span className="block font-extrabold">
                {title}
                {current === value && <span className="font-semibold"> (your answer now)</span>}
              </span>
              <span className="block text-[13px]">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {needsNote && (
        <div className="grid gap-1.5">
          <label htmlFor={ids.note} className={labelClass}>
            {decision === 'disputed' ? 'What’s wrong?' : 'What should change?'}
          </label>
          <textarea
            id={ids.note}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={REVIEW_NOTE_MAX}
            rows={3}
            placeholder={decision === 'disputed' ? 'I wasn’t at this dinner' : 'I only had the soup, not the starters'}
            disabled={disabled || saving}
            aria-invalid={!!noteError || undefined}
            aria-describedby={noteError ? ids.noteError : undefined}
            className={cx(inputClass, 'resize-y py-2.5 leading-snug')}
          />
          <FieldError id={ids.noteError}>{noteError}</FieldError>
        </div>
      )}

      {decision === 'correction_requested' && (
        <div className="grid gap-1.5">
          <label htmlFor={ids.share} className={labelClass}>
            Your share should be <span className="font-semibold text-mute">(optional)</span>
          </label>
          <MoneyInput
            id={ids.share}
            value={share}
            onChange={(e) => setShare(e.target.value)}
            placeholder="0.00"
            disabled={disabled || saving}
            aria-invalid={!!shareError || undefined}
            aria-describedby={shareError ? ids.shareError : undefined}
          />
          <FieldError id={ids.shareError}>{shareError}</FieldError>
        </div>
      )}

      {error && <Notice className="mb-0">{error}</Notice>}
      <Button type="submit" variant="pink" loading={saving} disabled={disabled || !decision} className="justify-self-start">
        {saving ? 'Sending…' : decision === 'accepted' ? 'Accept' : decision === 'disputed' ? 'Send dispute' : decision === 'correction_requested' ? 'Ask for a correction' : 'Send answer'}
      </Button>
    </form>
  )
}
