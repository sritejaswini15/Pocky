import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/context'
import { EXPENSE_NOTE_MAX, localDateInput } from '../../lib/expenses'
import { formatLedgerDate, type LedgerMember, type LedgerSettlement } from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { readAmount } from '../../lib/personalExpenses'
import {
  methodPhrase,
  recordRoundPayment,
  TRANSFER_STATUS_LABELS,
  transferProgress,
  upiPaymentLink,
  validateRoundPayment,
  type RoundPaymentDraft,
  type RoundPaymentErrors,
  type RoundStatus,
  type RoundTransfer,
  type SettlementRound,
  type TransferStatus,
} from '../../lib/settlementRounds'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { ArrowRightIcon } from '../icons'
import { PaymentStatusBadge } from '../ledger/LedgerParts'
import { MethodPicker, PaymentActions } from '../ledger/PaymentDialog'
import { Modal } from '../Modal'
import { useToast } from '../Toast'
import { Avatar, Button, cx, Notice } from '../ui'

/* ------------------------------------------------------------------------------------------------
 * Settling up by a round's plan: a card for each payment in it (who pays whom, how much, how far it
 * has got), the dialog to pay it (all or part, by UPI, cash, bank transfer or another way), and a
 * round's status. Nothing here moves money: a payment counts once whoever was paid confirms it.
 * ---------------------------------------------------------------------------------------------- */

const TRANSFER_BADGE: Record<TransferStatus, string> = {
  unpaid: 'bg-chip text-ink',
  partly_paid: 'bg-[#FFF1B8] text-[#2B2623]',
  awaiting_confirmation: 'border border-dashed border-mute/60 text-ink',
  paid: 'bg-good text-goodi',
  carried_forward: 'bg-chip text-mute',
}

export function TransferStatusBadge({ status }: { status: TransferStatus }) {
  return <span className={cx('rounded-md px-1.5 text-[11px] font-extrabold whitespace-nowrap', TRANSFER_BADGE[status])}>{TRANSFER_STATUS_LABELS[status]}</span>
}

const ROUND_BADGE: Record<RoundStatus, { label: string; className: string }> = {
  open: { label: 'Open', className: 'bg-[#FFF1B8] text-[#2B2623]' },
  settled: { label: 'Settled', className: 'bg-good text-goodi' },
  carried_forward: { label: 'Carried forward', className: 'bg-chip text-mute' },
}

export function RoundStatusBadge({ status }: { status: RoundStatus }) {
  return <span className={cx('rounded-md px-1.5 text-[11px] font-extrabold whitespace-nowrap', ROUND_BADGE[status].className)}>{ROUND_BADGE[status].label}</span>
}

/** "You pay Hari", "Rahul pays you", "Rahul pays Hari". */
export function paysText(fromName: string, toName: string): string {
  return `${fromName} ${fromName === 'You' ? 'pay' : 'pays'} ${toName === 'You' ? 'you' : toName}`
}

/** A part of the way along: confirmed, then waiting, out of what is due. */
function ProgressBar({ amountPaise, paidPaise, pendingPaise }: { amountPaise: number; paidPaise: number; pendingPaise: number }) {
  const pct = (paise: number) => `${Math.min(100, (paise / Math.max(1, amountPaise)) * 100)}%`
  return (
    <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-chip">
      <span className="h-full bg-goodi" style={{ width: pct(paidPaise) }} />
      <span className="h-full bg-goodi/35" style={{ width: pct(pendingPaise) }} />
    </div>
  )
}

/**
 * One payment of an open round's plan: who pays whom and how much, how much is paid (confirmed),
 * waiting to be confirmed and left, every payment towards it, and what you can do: pay it (or a
 * part of it) if you're paying, record what you got if you're being paid, confirm or decline what
 * someone says they paid you.
 */
export function SettlementCard({
  round,
  transfer,
  settlements,
  members,
  nameOf,
  myMemberId,
  myUserId,
  writable,
  onPay,
  onChanged,
}: {
  round: SettlementRound
  transfer: RoundTransfer
  /** The group's payments: those towards this one are picked out. */
  settlements: readonly LedgerSettlement[]
  members: ReadonlyMap<string, LedgerMember>
  nameOf: (memberId: string) => string
  myMemberId: string | null
  myUserId: string | null
  /** Whether you can pay or record (an active member of an active group). */
  writable: boolean
  onPay: (transfer: RoundTransfer, as: 'payer' | 'receiver') => void
  onChanged: () => void
}) {
  const progress = transferProgress(transfer, round, settlements)
  const from = nameOf(transfer.fromId)
  const to = nameOf(transfer.toId)
  const headingId = useId()
  const payer = myMemberId !== null && transfer.fromId === myMemberId
  const receiver = myMemberId !== null && transfer.toId === myMemberId
  const open = round.status === 'open'
  return (
    <li>
      <article aria-labelledby={headingId} className={cx('grid gap-2.5 rounded-xl border bg-bg p-3', payer || receiver ? 'border-pink' : 'border-line')} data-round-transfer={transfer.id}>
        <div className="flex items-center gap-3">
          <span className="flex shrink-0 items-center gap-1">
            <Avatar emoji={members.get(transfer.fromId)?.avatarEmoji} imageUrl={members.get(transfer.fromId)?.avatarUrl} name={from} size="sm" />
            <ArrowRightIcon aria-hidden="true" className="size-3.5 text-mute" />
            <Avatar emoji={members.get(transfer.toId)?.avatarEmoji} imageUrl={members.get(transfer.toId)?.avatarUrl} name={to} size="sm" />
          </span>
          <span className="min-w-0 flex-1">
            <h3 id={headingId} className="m-0 truncate text-base font-extrabold">
              {paysText(from, to)}
            </h3>
            <TransferStatusBadge status={progress.status} />
          </span>
          <b className="text-lg font-black whitespace-nowrap tabular-nums">{formatPaise(transfer.amountPaise)}</b>
        </div>

        <ProgressBar amountPaise={transfer.amountPaise} paidPaise={progress.paidPaise} pendingPaise={progress.pendingPaise} />
        <p className="m-0 text-sm" data-testid="transfer-progress">
          <b className="tabular-nums">{formatPaise(progress.paidPaise)}</b> paid ·{' '}
          {transfer.carriedForwardPaise !== null ? (
            <>
              <b className="tabular-nums">{formatPaise(transfer.carriedForwardPaise)}</b> carried forward
            </>
          ) : (
            <>
              <b className="tabular-nums">{formatPaise(progress.leftPaise)}</b> left
            </>
          )}
          {progress.pendingPaise > 0 && (
            <span className="block text-[13px] text-mute">
              {formatPaise(progress.pendingPaise)} waiting for {to === 'You' ? 'you' : to} to confirm. It counts once {to === 'You' ? 'you do' : 'they do'}.
            </span>
          )}
        </p>

        {progress.payments.length > 0 && (
          <ul className="m-0 grid list-none gap-1.5 border-t border-line p-0 pt-2.5" aria-label={`Payments towards ${paysText(from, to)}`}>
            {progress.payments.map((s) => (
              <li key={s.id} className="grid gap-1.5 text-sm" data-settlement={s.id}>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <b className="tabular-nums">{formatPaise(s.amountPaise)}</b>
                  <span className="text-mute">
                    {[methodPhrase(s.method) || 'recorded', `on ${formatLedgerDate(s.date)}`].join(' ')}
                    {s.recordedByName ? ` · marked by ${s.recordedBy === myUserId ? 'you' : s.recordedByName}` : ''}
                  </span>
                  <PaymentStatusBadge status={s.status} />
                </span>
                {s.note && <span className="text-[13px] text-mute">“{s.note}”</span>}
                {s.status === 'pending' && (
                  <span className="flex flex-wrap gap-2">
                    <PaymentActions settlement={s} myMemberId={myMemberId} myUserId={myUserId} payerName={from} onDone={onChanged} disabled={!writable} />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {open && writable && progress.leftPaise > 0 && (payer || receiver) && (
          <div className="flex flex-wrap gap-2">
            {payer ? (
              <Button variant="pink" onClick={() => onPay(transfer, 'payer')} className="min-h-10 px-3.5 text-sm">
                Pay {formatPaise(progress.leftPaise)}
              </Button>
            ) : (
              <Button onClick={() => onPay(transfer, 'receiver')} className="min-h-10 px-3.5 text-sm">
                Record {from}'s payment
              </Button>
            )}
          </div>
        )}
      </article>
    </li>
  )
}

/**
 * Paying one payment of a round's plan, or recording it as the one paid: all of what is left or a
 * part of it, by UPI, cash, bank transfer or another way. By UPI, the payer can open their UPI app
 * with the receiver's UPI ID and the amount filled in. That proves nothing, so the payer then marks
 * it paid and the receiver confirms it. Pocky never asks for a UPI PIN.
 */
export function PayDialog({
  open,
  onClose,
  round,
  transfer,
  as,
  leftPaise,
  fromName,
  toName,
  groupName,
  onRecorded,
}: {
  open: boolean
  onClose: () => void
  round: Pick<SettlementRound, 'number'>
  transfer: RoundTransfer
  /** Whether you're paying it, or recording that you were paid. */
  as: 'payer' | 'receiver'
  leftPaise: number
  /** Their names as the group knows them (not "You"). */
  fromName: string
  toName: string
  groupName: string
  onRecorded?: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const ids = { amount: useId(), amountError: useId(), amountHint: useId(), date: useId(), dateError: useId(), note: useId(), noteError: useId() }
  const blank = (): RoundPaymentDraft => ({ amount: (leftPaise / 100).toFixed(2).replace(/\.00$/, ''), method: 'upi', date: localDateInput(), note: '' })
  const [draft, setDraft] = useState<RoundPaymentDraft>(blank)
  const [errors, setErrors] = useState<RoundPaymentErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setDraft(blank())
    setErrors({})
    setFormError(null)
    lastAttempt.current = null
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const update = (patch: Partial<RoundPaymentDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const amount = readAmount(draft.amount)
  const amountPaise = amount.ok && amount.paise <= leftPaise ? amount.paise : null
  const partial = amountPaise !== null && amountPaise < leftPaise
  const payer = as === 'payer'

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = validateRoundPayment(draft, leftPaise)
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    // One request id per distinct payment: retrying the same one can never record it twice.
    const key = JSON.stringify(checked.values)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    setSaving(true)
    setFormError(null)
    try {
      await recordRoundPayment(client, transfer.id, lastAttempt.current.requestId, checked.values)
      toast.show(
        payer
          ? `🤝 Marked ${formatPaise(checked.values.amountPaise)} paid to ${toName}: waiting for them to confirm`
          : `🤝 ${fromName}'s payment of ${formatPaise(checked.values.amountPaise)} recorded`,
      )
      onRecorded?.()
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't record the payment. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={saving ? () => {} : onClose}
      title={payer ? `Pay ${toName}` : `Record ${fromName}'s payment`}
      description={`Round ${round.number}: ${formatPaise(leftPaise)} left to pay. Pay it all now, or a part of it and the rest later.`}
    >
      <form onSubmit={submit} noValidate className="grid gap-3.5" aria-label={payer ? `Pay ${toName}` : `Record ${fromName}'s payment`}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <label htmlFor={ids.amount} className={labelClass}>
              Amount
            </label>
            <MoneyInput
              id={ids.amount}
              value={draft.amount}
              onChange={(e) => update({ amount: e.target.value })}
              placeholder="0.00"
              disabled={saving}
              aria-invalid={!!errors.amount || undefined}
              aria-describedby={errors.amount ? ids.amountError : ids.amountHint}
            />
            <FieldError id={ids.amountError}>{errors.amount}</FieldError>
            {!errors.amount && (
              <span id={ids.amountHint} className="text-[12px] text-mute">
                {partial ? `A part payment: ${formatPaise(leftPaise - amountPaise)} will be left.` : `All of what's left: ${formatPaise(leftPaise)}.`}
              </span>
            )}
          </div>
          <div className="grid content-start gap-1.5">
            <label htmlFor={ids.date} className={labelClass}>
              Date
            </label>
            <input
              id={ids.date}
              type="date"
              value={draft.date}
              max={localDateInput()}
              onChange={(e) => update({ date: e.target.value })}
              disabled={saving}
              aria-invalid={!!errors.date || undefined}
              aria-describedby={errors.date ? ids.dateError : undefined}
              className={inputClass}
            />
            <FieldError id={ids.dateError}>{errors.date}</FieldError>
          </div>
        </div>

        <MethodPicker value={draft.method} onChange={(method) => update({ method })} disabled={saving} legend={payer ? 'How are you paying?' : 'How did they pay?'} />

        {payer && draft.method === 'upi' && (
          <UpiPanel upiId={transfer.toUpiId} toName={toName} amountPaise={amountPaise} note={`Pocky: ${groupName} round ${round.number}`} />
        )}

        <div className="grid gap-1.5">
          <label htmlFor={ids.note} className={labelClass}>
            Note <span className="font-bold text-mute">(optional)</span>
          </label>
          <input
            id={ids.note}
            value={draft.note}
            onChange={(e) => update({ note: e.target.value })}
            maxLength={EXPENSE_NOTE_MAX}
            placeholder={draft.method === 'upi' || draft.method === 'bank_transfer' ? 'Reference number, if you like' : 'Anything to remember'}
            disabled={saving}
            aria-invalid={!!errors.note || undefined}
            aria-describedby={errors.note ? ids.noteError : undefined}
            className={inputClass}
          />
          <FieldError id={ids.noteError}>{errors.note}</FieldError>
        </div>

        <p className="m-0 text-[13px] text-mute" data-testid="round-payment-hint">
          {payer
            ? `${toName} will be asked to confirm they got it. It counts once they do.`
            : "It counts straight away: you're confirming you got it."}
        </p>

        {formError && <Notice>{formError}</Notice>}
        <div className="flex gap-2.5">
          <Button variant="plain" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="pink" wide loading={saving}>
            {saving ? 'Recording…' : payer ? 'Mark as paid' : 'Record payment'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** Paying by UPI: the receiver's UPI ID, a link that opens the payer's UPI app, and what it does and doesn't do. */
function UpiPanel({ upiId, toName, amountPaise, note }: { upiId: string | null; toName: string; amountPaise: number | null; note: string }) {
  if (!upiId) {
    return (
      <div className="rounded-xl border border-line bg-chip px-3 py-2.5 text-sm" data-testid="upi-panel">
        <p className="m-0">
          {toName} hasn't added a UPI ID to Pocky. Ask them for it, pay in your UPI app, then mark it paid here.
        </p>
        <p className="mt-1 mb-0 text-[13px] text-mute">You enter your UPI PIN only in your UPI app. Pocky never asks for it.</p>
      </div>
    )
  }
  return (
    <div className="grid gap-2 rounded-xl border border-line bg-chip px-3 py-2.5 text-sm" data-testid="upi-panel">
      <p className="m-0">
        {toName}'s UPI ID: <b className="break-all">{upiId}</b>
      </p>
      {amountPaise !== null ? (
        <a
          href={upiPaymentLink({ upiId, payeeName: toName, amountPaise, note })}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-panel px-4 font-extrabold shadow-soft"
        >
          Open UPI app to pay {formatPaise(amountPaise)}
        </a>
      ) : (
        <p className="m-0 text-[13px] font-bold text-mute">Enter an amount to open your UPI app.</p>
      )}
      <p className="m-0 text-[13px] text-mute">
        On a phone, this opens your UPI app with the amount filled in. Check that the name it shows is {toName} before you pay. You enter your UPI
        PIN only in your UPI app: Pocky never asks for it.
      </p>
      <p className="m-0 text-[13px] font-bold">Opening your UPI app doesn't record the payment. Once the money has gone, mark it paid here.</p>
    </div>
  )
}
