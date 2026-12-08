import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/context'
import { EXPENSE_NOTE_MAX, localDateInput } from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { recordPayment, resolvePayment, validatePayment, type PaymentDraft, type PaymentErrors } from '../../lib/settlements'
import { PAYMENT_METHODS, type LedgerSettlement, type PaymentMethod } from '../../lib/ledger'
import { METHOD_LABELS } from '../../lib/settlementRounds'
import { ConfirmDialog } from '../ConfirmDialog'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { Modal } from '../Modal'
import { useToast } from '../Toast'
import { Button, cx, Notice } from '../ui'

export type PaymentPerson = { memberId: string; name: string; invited: boolean }

/** How a payment was made: UPI, cash, bank transfer, or another way ("manual"). */
export function MethodPicker({ value, onChange, disabled, legend = 'How was it paid?' }: { value: PaymentMethod; onChange: (method: PaymentMethod) => void; disabled?: boolean; legend?: string }) {
  const name = useId()
  return (
    <fieldset className="m-0 grid gap-1.5 border-0 p-0">
      <legend className={cx(labelClass, 'mb-1.5 p-0')}>{legend}</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {PAYMENT_METHODS.map((method) => (
          <label key={method} className="cursor-pointer">
            <input type="radio" name={name} value={method} checked={value === method} onChange={() => onChange(method)} disabled={disabled} className="peer sr-only" />
            <span className="flex min-h-11 items-center justify-center rounded-xl border border-line bg-bg px-2 text-center text-sm font-extrabold peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink peer-focus-visible:ring-2 peer-focus-visible:ring-bar">
              {METHOD_LABELS[method]}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/**
 * Records a payment you made or received in a group. Recorded by whoever received the money, it
 * counts at once; recorded by whoever paid, it waits for the other person to confirm it.
 */
export function RecordPaymentDialog({
  open,
  onClose,
  groupId,
  myMemberId,
  people,
  initial,
  onRecorded,
}: {
  open: boolean
  onClose: () => void
  groupId: string
  myMemberId: string
  /** Who else can be paid or have paid: the group's current and invited members, not you. */
  people: PaymentPerson[]
  /** Prefilled from a debt: who and how much. */
  initial?: { direction: 'paid' | 'received'; otherId: string; amountPaise: number }
  onRecorded?: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const ids = { direction: useId(), who: useId(), whoError: useId(), amount: useId(), amountError: useId(), date: useId(), dateError: useId(), note: useId(), noteError: useId() }
  const blank = (): PaymentDraft => ({
    direction: initial?.direction ?? 'paid',
    otherId: initial?.otherId ?? (people.length === 1 ? people[0]!.memberId : null),
    amount: initial ? (initial.amountPaise / 100).toFixed(2).replace(/\.00$/, '') : '',
    date: localDateInput(),
    note: '',
    method: 'manual',
  })
  const [draft, setDraft] = useState<PaymentDraft>(blank)
  const [errors, setErrors] = useState<PaymentErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)

  // A fresh form each time it opens.
  useEffect(() => {
    if (!open) return
    setDraft(blank())
    setErrors({})
    setFormError(null)
    lastAttempt.current = null
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  const other = people.find((p) => p.memberId === draft.otherId)
  const update = (patch: Partial<PaymentDraft>) => setDraft((d) => ({ ...d, ...patch }))

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = validatePayment(draft, myMemberId)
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
      await recordPayment(client, groupId, lastAttempt.current.requestId, checked.values)
      const name = other?.name ?? 'them'
      toast.show(
        draft.direction === 'paid'
          ? `🤝 Payment of ${formatPaise(checked.values.amountPaise)} to ${name} recorded: waiting for them to confirm`
          : `🤝 ${name}'s payment of ${formatPaise(checked.values.amountPaise)} recorded`,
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
    <Modal open={open} onClose={saving ? () => {} : onClose} title="Record a payment" description="Money you paid someone in this group, or they paid you, to settle up.">
      <form onSubmit={submit} noValidate className="grid gap-3.5" aria-label="Record a payment">
        <fieldset className="m-0 grid gap-1.5 border-0 p-0">
          <legend className={cx(labelClass, 'mb-1.5 p-0')}>What happened</legend>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['paid', 'I paid someone'],
                ['received', 'Someone paid me'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="cursor-pointer">
                <input
                  type="radio"
                  name={ids.direction}
                  value={value}
                  checked={draft.direction === value}
                  onChange={() => update({ direction: value })}
                  disabled={saving}
                  className="peer sr-only"
                />
                <span className="flex min-h-11 items-center justify-center rounded-xl border border-line bg-bg px-2 text-center text-sm font-extrabold peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink peer-focus-visible:ring-2 peer-focus-visible:ring-bar">
                  {label}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div className="grid gap-1.5">
          <label htmlFor={ids.who} className={labelClass}>
            {draft.direction === 'paid' ? 'Who did you pay?' : 'Who paid you?'}
          </label>
          <select
            id={ids.who}
            value={draft.otherId ?? ''}
            onChange={(e) => update({ otherId: e.target.value || null })}
            disabled={saving}
            aria-invalid={!!errors.otherId || undefined}
            aria-describedby={errors.otherId ? ids.whoError : undefined}
            className={inputClass}
          >
            <option value="" disabled>
              Choose someone
            </option>
            {people.map((p) => (
              <option key={p.memberId} value={p.memberId}>
                {p.name}
                {p.invited ? ' (invited)' : ''}
              </option>
            ))}
          </select>
          <FieldError id={ids.whoError}>{errors.otherId}</FieldError>
        </div>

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
              aria-describedby={errors.amount ? ids.amountError : undefined}
            />
            <FieldError id={ids.amountError}>{errors.amount}</FieldError>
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

        <MethodPicker value={draft.method ?? 'manual'} onChange={(method) => update({ method })} disabled={saving} />

        <div className="grid gap-1.5">
          <label htmlFor={ids.note} className={labelClass}>
            Note <span className="font-bold text-mute">(optional)</span>
          </label>
          <input
            id={ids.note}
            value={draft.note}
            onChange={(e) => update({ note: e.target.value })}
            maxLength={EXPENSE_NOTE_MAX}
            placeholder="What it was for"
            disabled={saving}
            aria-invalid={!!errors.note || undefined}
            aria-describedby={errors.note ? ids.noteError : undefined}
            className={inputClass}
          />
          <FieldError id={ids.noteError}>{errors.note}</FieldError>
        </div>

        <p className="m-0 text-[13px] text-mute" data-testid="payment-hint">
          {draft.direction === 'paid'
            ? `${other ? other.name : 'They'} will be asked to confirm they got it${other?.invited ? ' once they join Pocky' : ''}. It doesn't count until then.`
            : "It counts straight away: you're confirming you got it."}
        </p>

        {formError && <Notice>{formError}</Notice>}
        <div className="flex gap-2.5">
          <Button variant="plain" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="pink" wide loading={saving}>
            {saving ? 'Recording…' : 'Record payment'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/**
 * What you can do with a pending payment: confirm or decline it if you were paid, cancel it if you
 * recorded it. Nothing for anyone else, or once it isn't pending.
 */
export function PaymentActions({
  settlement,
  myMemberId,
  myUserId,
  payerName,
  onDone,
  disabled,
}: {
  settlement: Pick<LedgerSettlement, 'id' | 'status' | 'toId' | 'recordedBy' | 'amountPaise'>
  myMemberId: string | null
  myUserId: string | null
  payerName: string
  onDone: () => void
  /** e.g. the group is archived. */
  disabled?: boolean
}) {
  const { client } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState<'decline' | 'cancel' | null>(null)
  if (settlement.status !== 'pending') return null
  const receiver = myMemberId !== null && settlement.toId === myMemberId
  const recorder = myUserId !== null && settlement.recordedBy === myUserId
  if (!receiver && !recorder) return null

  async function act(action: 'confirm' | 'decline' | 'cancel') {
    setBusy(true)
    setError(null)
    try {
      await resolvePayment(client, action, settlement.id)
      toast.show(action === 'confirm' ? `✅ Payment of ${formatPaise(settlement.amountPaise)} confirmed` : action === 'decline' ? 'Payment declined' : 'Payment cancelled')
      setAsking(null)
      onDone()
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong. Please try again.'
      if (action === 'confirm') setError(message)
      else throw err
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      {receiver && (
        <>
          <Button variant="pink" loading={busy && asking === null} disabled={busy || disabled} onClick={() => void act('confirm')}>
            Confirm I got it
          </Button>
          <Button variant="danger" disabled={busy || disabled} onClick={() => setAsking('decline')}>
            Decline
          </Button>
        </>
      )}
      {recorder && !receiver && (
        <Button variant="danger" disabled={busy || disabled} onClick={() => setAsking('cancel')}>
          Cancel payment
        </Button>
      )}
      {error && (
        <p role="alert" className="m-0 w-full text-sm font-bold text-badi">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title={asking === 'decline' ? 'Decline this payment?' : 'Cancel this payment?'}
        description={
          asking === 'decline'
            ? `${payerName} says they paid you ${formatPaise(settlement.amountPaise)}. Decline it if the money never arrived: it won't count.`
            : `It hasn't been confirmed, so it doesn't count yet. Cancelling withdraws it.`
        }
        confirmLabel={asking === 'decline' ? 'Decline payment' : 'Cancel payment'}
        busyLabel={asking === 'decline' ? 'Declining…' : 'Cancelling…'}
        onConfirm={() => act(asking ?? 'cancel')}
      />
    </>
  )
}
