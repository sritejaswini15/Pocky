import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../../auth/context'
import { EXPENSE_NOTE_MAX, localDateInput } from '../../lib/expenses'
import { refundable, type GroupLedger, type LedgerExpense } from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { evaluateRefund, newRefundDraft, recordRefund, toRecordRefundRequest, type RefundDraft } from '../../lib/refunds'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { Modal } from '../Modal'
import { useToast } from '../Toast'
import { Button, cx, Notice } from '../ui'

/**
 * Records money back on an approved expense: how much, who got it, and who it is for. The parts are
 * worked out live (in proportion to what is still refundable to each person) by the same
 * calculation the server runs when it saves the refund.
 */
export function RefundDialog({
  open,
  onClose,
  groupId,
  ledger,
  expense,
  nameOf,
  onRecorded,
}: {
  open: boolean
  onClose: () => void
  groupId: string
  ledger: GroupLedger
  expense: LedgerExpense
  nameOf: (memberId: string) => string
  onRecorded?: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const ids = { amount: useId(), amountError: useId(), receiver: useId(), receiverError: useId(), forError: useId(), date: useId(), dateError: useId(), note: useId() }
  const [draft, setDraft] = useState<RefundDraft>(() => newRefundDraft(expense))
  const [attempted, setAttempted] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)

  useEffect(() => {
    if (!open) return
    setDraft(newRefundDraft(expense))
    setAttempted(false)
    setFormError(null)
    lastAttempt.current = null
  }, [open, expense])

  const left = useMemo(() => refundable(ledger, expense), [ledger, expense])
  const evaluation = useMemo(() => evaluateRefund(draft, ledger, expense), [draft, ledger, expense])
  const errors = attempted ? evaluation.errors : {}
  // Whoever got it back: the group's current and invited members.
  const receivers = ledger.members.filter((m) => m.status === 'active' || m.status === 'pending')
  const update = (patch: Partial<RefundDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const leftTotal = left.reduce((s, l) => s + l.leftPaise, 0)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    setAttempted(true)
    if (!evaluation.ok) return
    const request = toRecordRefundRequest(groupId, expense, '', draft, evaluation)
    const key = JSON.stringify(request)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    setSaving(true)
    setFormError(null)
    try {
      await recordRefund(client, { ...request, requestId: lastAttempt.current.requestId })
      toast.show(`↩️ ${formatPaise(request.amountPaise)} back on ${expense.title} recorded`)
      onRecorded?.()
      onClose()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't record the refund. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title="Record a refund" description={`Money back on ${expense.title} (${formatPaise(expense.totalPaise)}).`}>
      <form onSubmit={submit} noValidate className="grid gap-3.5" aria-label="Record a refund">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="grid content-start gap-1.5">
            <label htmlFor={ids.amount} className={labelClass}>
              How much came back?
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
              min={expense.expenseDate}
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

        <div className="grid gap-1.5">
          <label htmlFor={ids.receiver} className={labelClass}>
            Who got the money back?
          </label>
          <select
            id={ids.receiver}
            value={draft.receivedBy ?? ''}
            onChange={(e) => update({ receivedBy: e.target.value || null })}
            disabled={saving}
            aria-invalid={!!errors.receivedBy || undefined}
            aria-describedby={errors.receivedBy ? ids.receiverError : undefined}
            className={inputClass}
          >
            {receivers.map((m) => (
              <option key={m.memberId} value={m.memberId}>
                {nameOf(m.memberId)}
                {m.status === 'pending' ? ' (invited)' : ''}
              </option>
            ))}
          </select>
          <FieldError id={ids.receiverError}>{errors.receivedBy}</FieldError>
        </div>

        <fieldset className="m-0 grid gap-1.5 border-0 p-0" aria-describedby={errors.forMembers ? ids.forError : undefined}>
          <legend className={cx(labelClass, 'mb-1.5 p-0')}>Who is it for?</legend>
          <label className="flex min-h-10 items-center gap-2 text-sm font-bold">
            <input type="radio" name="refund-for" checked={draft.forEveryone} onChange={() => update({ forEveryone: true })} disabled={saving} />
            Everyone in the expense
          </label>
          <label className="flex min-h-10 items-center gap-2 text-sm font-bold">
            <input type="radio" name="refund-for" checked={!draft.forEveryone} onChange={() => update({ forEveryone: false })} disabled={saving} />
            Only some people
          </label>
          {!draft.forEveryone && (
            <ul className="m-0 grid list-none gap-1 p-0 pl-6">
              {left.map((l) => (
                <li key={l.memberId}>
                  <label className="flex min-h-10 items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.forMembers.includes(l.memberId)}
                      disabled={saving || l.leftPaise === 0}
                      onChange={(e) =>
                        update({ forMembers: e.target.checked ? [...draft.forMembers, l.memberId] : draft.forMembers.filter((id) => id !== l.memberId) })
                      }
                    />
                    <span className="font-bold">{nameOf(l.memberId)}</span>
                    <span className="text-mute">{l.leftPaise === 0 ? 'refunded in full' : `${formatPaise(l.leftPaise)} left to refund`}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          <FieldError id={ids.forError}>{errors.forMembers}</FieldError>
        </fieldset>

        <div className="rounded-xl border border-line bg-bg px-3 py-2.5 text-sm" aria-live="polite">
          <p className="m-0 font-extrabold">Off each share</p>
          {evaluation.plan?.ok ? (
            <ul className="mt-1 mb-0 grid list-none gap-0.5 p-0" data-testid="refund-preview">
              {evaluation.plan.parts.map((p) => (
                <li key={p.memberId} className="flex justify-between gap-2">
                  <span>{nameOf(p.memberId)}</span>
                  <b className="tabular-nums">{formatPaise(p.amountPaise)}</b>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 mb-0 text-mute">
              Divided in proportion to what's left of each person's share ({formatPaise(leftTotal)} in all).
            </p>
          )}
        </div>

        <div className="grid gap-1.5">
          <label htmlFor={ids.note} className={labelClass}>
            Note <span className="font-bold text-mute">(optional)</span>
          </label>
          <input
            id={ids.note}
            value={draft.note}
            onChange={(e) => update({ note: e.target.value })}
            maxLength={EXPENSE_NOTE_MAX}
            placeholder="One dish was cancelled"
            disabled={saving}
            className={inputClass}
          />
        </div>

        {formError && <Notice>{formError}</Notice>}
        <div className="flex gap-2.5">
          <Button variant="plain" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" variant="pink" wide loading={saving}>
            {saving ? 'Recording…' : 'Record refund'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
