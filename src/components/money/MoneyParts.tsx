import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useAuth } from '../../auth/context'
import { localDateInput } from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import {
  BILL_FREQUENCIES,
  BILL_FREQUENCY_KEYS,
  BILL_NAME_MAX,
  billDraft,
  BUDGET_NAME_MAX,
  BUDGET_PERIODS,
  budgetDraft,
  formatDay,
  percentOf,
  payBill,
  recordBalance,
  SAVINGS_NOTE_MAX,
  saveBill,
  saveBudget,
  saveSavingsMove,
  shareOf,
  validateBalance,
  validateBill,
  validateBudget,
  validatePayBill,
  validateSavingsMove,
  type Bill,
  type BillDraft,
  type BudgetDraft,
  type BudgetErrors,
  type BudgetPeriod,
  type BudgetStatus,
  type MoneyAlert,
  type MoneyCategory,
  type PayBillDraft,
  type SavingsDraft,
  type SavingsMoveKind,
} from '../../lib/moneyPlan'
import type { PaymentMethod } from '../../lib/personalExpenses'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { PaymentMethodPicker } from '../expenses/PersonalExpenseParts'
import { Modal } from '../Modal'
import { Button, cx, Notice } from '../ui'

/* Budgets, savings and safe to spend (Phase 9B): the pieces the budgets page and its dialogs share. */

export const budgetsPath = '/app/budgets'
export const moneySetupPath = '/app/budgets/setup'

const pill = cx(
  'inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-bg px-3 text-sm font-bold transition-colors hover:bg-chip',
  'peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink',
  'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel',
)

/** A request id for a save, kept while what's being saved stays the same (so a retry can't save twice). */
function useRequestId() {
  const last = useRef<{ key: string; id: string } | null>(null)
  return (key: string) => {
    if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() }
    return last.current.id
  }
}

/** How far along something is: a bar (capped at full) that turns red past its end. */
export function Meter({ label, value, max, tone }: { label: string; value: number; max: number; tone?: 'ok' | 'warning' | 'reached' }) {
  const pct = Math.min(100, percentOf(value, max))
  const fill = tone === 'reached' ? 'bg-badi' : tone === 'warning' ? 'bg-[#E3A008]' : 'bg-bar'
  return (
    <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-2.5 overflow-hidden rounded-full bg-chip">
      <div className={cx('h-full rounded-full', fill)} style={{ width: `${pct}%` }} />
    </div>
  )
}

/** What needs attention: used-up budgets and a low safe to spend in red, budgets at 80% in amber. */
export function AlertList({ alerts, className }: { alerts: MoneyAlert[]; className?: string }) {
  if (alerts.length === 0) return null
  return (
    <ul aria-label="Alerts" className={cx('m-0 grid list-none gap-2 p-0', className)}>
      {alerts.map((a) => (
        <li
          key={a.key}
          className={cx('flex gap-2.5 rounded-xl px-3.5 py-2.5 text-sm', a.tone === 'danger' ? 'bg-bad text-badi' : 'bg-[#FFF1B8] text-[#5C4300]')}
        >
          <span aria-hidden="true">{a.tone === 'danger' ? '⚠️' : '🔔'}</span>
          <span>
            <b className="block">{a.title}</b>
            {a.detail}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** A labelled field with its error (wired up for screen readers). */
function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: (ids: { id: string; describedBy?: string }) => ReactNode }) {
  const id = useId()
  const hintId = useId()
  const errorId = useId()
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {children({ id, describedBy })}
      {hint && (
        <p id={hintId} className="m-0 text-[13px] text-mute">
          {hint}
        </p>
      )}
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  )
}

function CategorySelect({ id, value, onChange, categories, describedBy, invalid, disabled, everything }: {
  id: string
  value: string
  onChange: (id: string) => void
  categories: readonly MoneyCategory[]
  describedBy?: string
  invalid?: boolean
  disabled?: boolean
  everything?: boolean
}) {
  // A category you've since deleted stays on what has it, but can't be picked for anything else.
  const options = categories.filter((c) => !c.archived || c.id === value)
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} aria-describedby={describedBy} aria-invalid={invalid || undefined} className={inputClass}>
      {everything && <option value="">Everything</option>}
      {!everything && !value && <option value="">Pick one</option>}
      {options.map((c) => (
        <option key={c.id} value={c.id}>
          {c.emoji} {c.name}
        </option>
      ))}
    </select>
  )
}

function DialogButtons({ saving, label, busyLabel, onClose }: { saving: boolean; label: string; busyLabel: string; onClose: () => void }) {
  return (
    <div className="flex flex-wrap gap-2.5">
      <Button type="submit" variant="pink" loading={saving}>
        {saving ? busyLabel : label}
      </Button>
      <Button variant="plain" onClick={onClose} disabled={saving}>
        Cancel
      </Button>
    </div>
  )
}

/** Runs a save from a dialog: one at a time, its message shown if it fails. */
function useSaving() {
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const busy = useRef(false)
  async function run(work: () => Promise<void>, fallback: string) {
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setProblem(null)
    try {
      await work()
    } catch (err) {
      setProblem(err instanceof Error ? err.message : fallback)
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return { saving, problem, setProblem, run }
}

/* ---------- Budgets ---------- */

/** Add a budget, or change one (`budget`). `onSaved` gets a message to show. */
export function BudgetDialog({ open, onClose, budget, categories, onSaved }: {
  open: boolean
  onClose: () => void
  budget: BudgetStatus | null
  categories: readonly MoneyCategory[]
  onSaved: (message: string) => void
}) {
  const { client } = useAuth()
  const [draft, setDraft] = useState<BudgetDraft>(() => budgetDraft(budget))
  const [errors, setErrors] = useState<BudgetErrors>({})
  const { saving, problem, setProblem, run } = useSaving()
  const periodName = useId()

  useEffect(() => {
    if (!open) return
    setDraft(budgetDraft(budget))
    setErrors({})
    setProblem(null)
  }, [open, budget]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<BudgetDraft>) => setDraft((d) => ({ ...d, ...patch }))

  function submit(e: FormEvent) {
    e.preventDefault()
    const checked = validateBudget(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void run(async () => {
      await saveBudget(client, budget?.id ?? null, checked.values)
      const c = categories.find((x) => x.id === checked.values.category)
      const what = checked.values.name ?? (c ? `${c.emoji} ${c.name}` : 'Overall')
      onSaved(`${what} budget ${budget ? 'saved' : 'added'}: ${formatPaise(checked.values.amountPaise)}`)
      onClose()
    }, "We couldn't save the budget. Please try again.")
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title={budget ? 'Change budget' : 'New budget'} description="It counts your personal expenses and your share of group expenses.">
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label={budget ? 'Change budget' : 'New budget'}>
        <Field label="For" error={errors.category}>
          {({ id, describedBy }) => (
            <CategorySelect id={id} everything value={draft.category} onChange={(category) => set({ category })} categories={categories} describedBy={describedBy} disabled={saving} />
          )}
        </Field>
        <Field label="Budget" error={errors.amount}>
          {({ id, describedBy }) => (
            <MoneyInput
              id={id}
              data-autofocus
              value={draft.amount}
              onChange={(e) => set({ amount: e.target.value })}
              placeholder="4000"
              disabled={saving}
              aria-invalid={!!errors.amount || undefined}
              aria-describedby={describedBy}
            />
          )}
        </Field>
        <fieldset className="m-0 grid gap-1.5 border-0 p-0">
          <legend className={cx(labelClass, 'mb-1.5 p-0')}>Period</legend>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(BUDGET_PERIODS) as BudgetPeriod[]).map((p) => (
              <label key={p} className="cursor-pointer">
                <input type="radio" name={periodName} value={p} checked={draft.period === p} onChange={() => set({ period: p })} disabled={saving} className="peer sr-only" />
                <span className={pill}>{BUDGET_PERIODS[p].label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {draft.period === 'custom' && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From" error={errors.startsOn}>
                {({ id, describedBy }) => (
                  <input id={id} type="date" value={draft.startsOn} onChange={(e) => set({ startsOn: e.target.value })} disabled={saving} aria-invalid={!!errors.startsOn || undefined} aria-describedby={describedBy} className={inputClass} />
                )}
              </Field>
              <Field label="To" error={errors.endsOn}>
                {({ id, describedBy }) => (
                  <input id={id} type="date" value={draft.endsOn} onChange={(e) => set({ endsOn: e.target.value })} disabled={saving} aria-invalid={!!errors.endsOn || undefined} aria-describedby={describedBy} className={inputClass} />
                )}
              </Field>
            </div>
            <Field label="Name (optional)" error={errors.name}>
              {({ id, describedBy }) => (
                <input id={id} value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={BUDGET_NAME_MAX} placeholder="Goa trip" autoComplete="off" disabled={saving} aria-invalid={!!errors.name || undefined} aria-describedby={describedBy} className={inputClass} />
              )}
            </Field>
          </>
        )}
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <DialogButtons saving={saving} label={budget ? 'Save budget' : 'Add budget'} busyLabel="Saving…" onClose={onClose} />
      </form>
    </Modal>
  )
}

/* ---------- Bills ---------- */

/** Add a bill you pay regularly, or change one (`bill`). */
export function BillDialog({ open, onClose, bill, categories, onSaved }: {
  open: boolean
  onClose: () => void
  bill: Bill | null
  categories: readonly MoneyCategory[]
  onSaved: (message: string) => void
}) {
  const { client } = useAuth()
  const [draft, setDraft] = useState<BillDraft>(() => billDraft(bill))
  const [errors, setErrors] = useState<Partial<Record<'name' | 'amount' | 'category' | 'nextDue', string>>>({})
  const { saving, problem, setProblem, run } = useSaving()
  const requestId = useRequestId()

  useEffect(() => {
    if (!open) return
    setDraft(billDraft(bill))
    setErrors({})
    setProblem(null)
  }, [open, bill]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<BillDraft>) => setDraft((d) => ({ ...d, ...patch }))

  function submit(e: FormEvent) {
    e.preventDefault()
    const checked = validateBill(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void run(async () => {
      await saveBill(client, bill ? { id: bill.id } : { id: null, requestId: requestId(JSON.stringify(checked.values)) }, checked.values)
      onSaved(`${checked.values.name} ${bill ? 'saved' : 'added'}: ${formatPaise(checked.values.amountPaise)}, next due ${formatDay(checked.values.nextDue)}`)
      onClose()
    }, "We couldn't save the bill. Please try again.")
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title={bill ? `Change ${bill.name}` : 'New bill'} description="It's counted in upcoming bills, and kept out of safe to spend, until you mark it paid.">
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label={bill ? 'Change bill' : 'New bill'}>
        <Field label="Name" error={errors.name}>
          {({ id, describedBy }) => (
            <input id={id} data-autofocus value={draft.name} onChange={(e) => set({ name: e.target.value })} maxLength={BILL_NAME_MAX} placeholder="Rent, Phone, Netflix…" autoComplete="off" disabled={saving} aria-invalid={!!errors.name || undefined} aria-describedby={describedBy} className={inputClass} />
          )}
        </Field>
        <Field label="Amount" error={errors.amount}>
          {({ id, describedBy }) => (
            <MoneyInput id={id} value={draft.amount} onChange={(e) => set({ amount: e.target.value })} placeholder="15000" disabled={saving} aria-invalid={!!errors.amount || undefined} aria-describedby={describedBy} />
          )}
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category" error={errors.category}>
            {({ id, describedBy }) => (
              <CategorySelect id={id} value={draft.category} onChange={(category) => set({ category })} categories={categories} describedBy={describedBy} invalid={!!errors.category} disabled={saving} />
            )}
          </Field>
          <Field label="How often">
            {({ id }) => (
              <select id={id} value={draft.frequency} onChange={(e) => set({ frequency: e.target.value as BillDraft['frequency'] })} disabled={saving} className={inputClass}>
                {BILL_FREQUENCY_KEYS.map((f) => (
                  <option key={f} value={f}>
                    {BILL_FREQUENCIES[f]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
        <Field label="Next due" error={errors.nextDue} hint={bill ? 'Due dates after it follow on from this one.' : undefined}>
          {({ id, describedBy }) => (
            <input id={id} type="date" value={draft.nextDue} onChange={(e) => set({ nextDue: e.target.value })} disabled={saving} aria-invalid={!!errors.nextDue || undefined} aria-describedby={describedBy} className={inputClass} />
          )}
        </Field>
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <DialogButtons saving={saving} label={bill ? 'Save bill' : 'Add bill'} busyLabel="Saving…" onClose={onClose} />
      </form>
    </Modal>
  )
}

/**
 * Mark a bill's next due date paid. By default the payment is also added to your personal expenses
 * (in one step), so it's in your spending and out of your balance, and not an upcoming bill any more.
 */
export function PayBillDialog({ open, onClose, bill, lastMethod, onSaved }: {
  open: boolean
  onClose: () => void
  bill: Bill | null
  lastMethod: PaymentMethod | ''
  onSaved: (message: string) => void
}) {
  const { client } = useAuth()
  const fresh = (): PayBillDraft => ({ amount: bill ? (bill.amountPaise / 100).toFixed(2).replace(/\.00$/, '') : '', paidOn: localDateInput(), record: true, paymentMethod: lastMethod })
  const [draft, setDraft] = useState<PayBillDraft>(fresh)
  const [errors, setErrors] = useState<Partial<Record<'amount' | 'paidOn' | 'paymentMethod', string>>>({})
  const { saving, problem, setProblem, run } = useSaving()
  const requestId = useRequestId()
  const methodName = useId()

  useEffect(() => {
    if (!open) return
    setDraft(fresh())
    setErrors({})
    setProblem(null)
  }, [open, bill]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<PayBillDraft>) => setDraft((d) => ({ ...d, ...patch }))
  if (!bill || !bill.nextDue) return null
  const dueOn = bill.nextDue

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!bill) return
    const checked = validatePayBill(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void run(async () => {
      const paid = await payBill(client, bill.id, requestId(JSON.stringify([bill.id, dueOn, checked.values])), dueOn, checked.values)
      const next = paid.nextDue ? ` Next due ${formatDay(paid.nextDue)}.` : ''
      onSaved(`${bill.name} marked paid${checked.values.record ? ' and added to your expenses' : ''}.${next}`)
      onClose()
    }, "We couldn't mark the bill paid. Please try again.")
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title={`Mark ${bill.name} paid`} description={`Due ${formatDay(dueOn)}: ${formatPaise(bill.amountPaise)}.`}>
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label={`Mark ${bill.name} paid`}>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Amount paid" error={errors.amount}>
            {({ id, describedBy }) => (
              <MoneyInput id={id} value={draft.amount} onChange={(e) => set({ amount: e.target.value })} disabled={saving} aria-invalid={!!errors.amount || undefined} aria-describedby={describedBy} />
            )}
          </Field>
          <Field label="Paid on" error={errors.paidOn}>
            {({ id, describedBy }) => (
              <input id={id} type="date" value={draft.paidOn} onChange={(e) => set({ paidOn: e.target.value })} disabled={saving} aria-invalid={!!errors.paidOn || undefined} aria-describedby={describedBy} className={inputClass} />
            )}
          </Field>
        </div>
        <label className="flex items-start gap-2.5 text-sm font-bold">
          <input type="checkbox" checked={draft.record} onChange={(e) => set({ record: e.target.checked })} disabled={saving} className="mt-0.5 size-5 accent-[#E66A8E]" />
          <span>
            Also add it to my personal expenses
            <span className="block font-normal text-mute">Already recorded it, or paid it before you told Pocky your balance? Untick this, so it isn't counted twice.</span>
          </span>
        </label>
        {draft.record && (
          <div>
            <PaymentMethodPicker name={methodName} value={draft.paymentMethod} onChange={(paymentMethod) => set({ paymentMethod })} disabled={saving} invalid={!!errors.paymentMethod} />
            <FieldError>{errors.paymentMethod}</FieldError>
          </div>
        )}
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <DialogButtons saving={saving} label="Mark paid" busyLabel="Saving…" onClose={onClose} />
      </form>
    </Modal>
  )
}

/* ---------- Savings ---------- */

const SAVINGS_DIALOGS: Record<SavingsMoveKind, { title: string; description: string; submit: string }> = {
  reserve: { title: 'Set money aside', description: 'It stays in your balance, but it isn’t safe to spend.', submit: 'Set aside' },
  release: { title: 'Use some savings', description: 'It goes back to your spending money (and safe to spend).', submit: 'Use it' },
  moved_out: {
    title: 'Move savings out',
    description: 'Moved some to a savings account? It leaves your available balance and your savings together, so safe to spend stays the same.',
    submit: 'Move out',
  },
}

/** Set money aside (a fixed amount or a percentage of your income), use some, or move some out. */
export function SavingsDialog({ open, onClose, kind, incomePaise, reservedPaise, suggestedPaise, onSaved }: {
  open: boolean
  onClose: () => void
  kind: SavingsMoveKind
  incomePaise: number | null
  reservedPaise: number
  /** What to start with (this month's amount still to set aside, say). */
  suggestedPaise: number | null
  onSaved: (message: string) => void
}) {
  const { client } = useAuth()
  const fresh = (): SavingsDraft => ({
    kind,
    mode: 'amount',
    amount: suggestedPaise ? (suggestedPaise / 100).toFixed(2).replace(/\.00$/, '') : '',
    percent: '',
    movedOn: localDateInput(),
    note: '',
  })
  const [draft, setDraft] = useState<SavingsDraft>(fresh)
  const [errors, setErrors] = useState<Partial<Record<'amount' | 'percent' | 'movedOn' | 'note', string>>>({})
  const { saving, problem, setProblem, run } = useSaving()
  const requestId = useRequestId()
  const modeName = useId()

  useEffect(() => {
    if (!open) return
    setDraft(fresh())
    setErrors({})
    setProblem(null)
  }, [open, kind]) // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<SavingsDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const copy = SAVINGS_DIALOGS[kind]
  const pct = /^\d{1,3}$/.test(draft.percent.trim()) ? Number(draft.percent.trim()) : null

  function submit(e: FormEvent) {
    e.preventDefault()
    const checked = validateSavingsMove(draft, { incomePaise, reservedPaise })
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void run(async () => {
      await saveSavingsMove(client, requestId(JSON.stringify(checked.values)), checked.values)
      const amount = formatPaise(checked.values.amountPaise)
      onSaved(kind === 'reserve' ? `🐷 ${amount} set aside` : kind === 'release' ? `${amount} back in your spending money` : `🏦 ${amount} moved out to savings`)
      onClose()
    }, "We couldn't save that. Please try again.")
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title={copy.title} description={copy.description}>
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label={copy.title}>
        {kind === 'reserve' && (
          <fieldset className="m-0 grid gap-1.5 border-0 p-0">
            <legend className={cx(labelClass, 'mb-1.5 p-0')}>How much</legend>
            <div className="flex flex-wrap gap-1.5">
              {(['amount', 'percent'] as const).map((m) => (
                <label key={m} className="cursor-pointer">
                  <input type="radio" name={modeName} value={m} checked={draft.mode === m} onChange={() => set({ mode: m })} disabled={saving} className="peer sr-only" />
                  <span className={pill}>{m === 'amount' ? 'An amount' : 'A % of my income'}</span>
                </label>
              ))}
            </div>
          </fieldset>
        )}
        {kind === 'reserve' && draft.mode === 'percent' ? (
          <Field
            label="Percentage of your monthly income"
            error={errors.percent}
            hint={incomePaise !== null && pct !== null && pct >= 1 && pct <= 100 ? `${pct}% of ${formatPaise(incomePaise)} is ${formatPaise(shareOf(incomePaise, pct))}.` : incomePaise === null ? 'Add your monthly income in your settings first.' : undefined}
          >
            {({ id, describedBy }) => (
              <div className="relative">
                <input id={id} inputMode="numeric" value={draft.percent} onChange={(e) => set({ percent: e.target.value })} placeholder="20" autoComplete="off" disabled={saving} aria-invalid={!!errors.percent || undefined} aria-describedby={describedBy} className={cx(inputClass, 'pr-8')} />
                <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center font-extrabold text-mute">
                  %
                </span>
              </div>
            )}
          </Field>
        ) : (
          <Field label="Amount" error={errors.amount} hint={kind === 'reserve' ? undefined : `You have ${formatPaise(reservedPaise)} set aside.`}>
            {({ id, describedBy }) => (
              <MoneyInput id={id} data-autofocus value={draft.amount} onChange={(e) => set({ amount: e.target.value })} disabled={saving} aria-invalid={!!errors.amount || undefined} aria-describedby={describedBy} />
            )}
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="On" error={errors.movedOn}>
            {({ id, describedBy }) => (
              <input id={id} type="date" value={draft.movedOn} onChange={(e) => set({ movedOn: e.target.value })} disabled={saving} aria-invalid={!!errors.movedOn || undefined} aria-describedby={describedBy} className={inputClass} />
            )}
          </Field>
          <Field label="Note (optional)" error={errors.note}>
            {({ id, describedBy }) => (
              <input id={id} value={draft.note} onChange={(e) => set({ note: e.target.value })} maxLength={SAVINGS_NOTE_MAX} placeholder={kind === 'release' ? 'Laptop repair' : 'Emergency fund'} autoComplete="off" disabled={saving} aria-invalid={!!errors.note || undefined} aria-describedby={describedBy} className={inputClass} />
            )}
          </Field>
        </div>
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <DialogButtons saving={saving} label={copy.submit} busyLabel="Saving…" onClose={onClose} />
      </form>
    </Modal>
  )
}

/* ---------- Balance ---------- */

/** Tell Pocky your balance again (after payday, say): it counts what you record after it. */
export function BalanceDialog({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: (message: string) => void }) {
  const { client } = useAuth()
  const [draft, setDraft] = useState({ balance: '', asOf: localDateInput() })
  const [errors, setErrors] = useState<Partial<Record<'balance' | 'asOf', string>>>({})
  const { saving, problem, setProblem, run } = useSaving()
  const requestId = useRequestId()

  useEffect(() => {
    if (!open) return
    setDraft({ balance: '', asOf: localDateInput() })
    setErrors({})
    setProblem(null)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  function submit(e: FormEvent) {
    e.preventDefault()
    const checked = validateBalance(draft)
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void run(async () => {
      await recordBalance(client, requestId(JSON.stringify(checked.values)), checked.values)
      onSaved(`Balance saved: ${formatPaise(checked.values.paise)} on ${formatDay(checked.values.asOf)}`)
      onClose()
    }, "We couldn't save your balance. Please try again.")
  }

  return (
    <Modal open={open} onClose={saving ? () => {} : onClose} title="Update your balance" description="What your bank account and cash add up to. Pocky counts the money in and out you record after this.">
      <form onSubmit={submit} noValidate className="grid gap-4" aria-label="Update your balance">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Balance" error={errors.balance}>
            {({ id, describedBy }) => (
              <MoneyInput id={id} data-autofocus value={draft.balance} onChange={(e) => setDraft((d) => ({ ...d, balance: e.target.value }))} placeholder="30000" disabled={saving} aria-invalid={!!errors.balance || undefined} aria-describedby={describedBy} />
            )}
          </Field>
          <Field label="On" error={errors.asOf}>
            {({ id, describedBy }) => (
              <input id={id} type="date" value={draft.asOf} onChange={(e) => setDraft((d) => ({ ...d, asOf: e.target.value }))} disabled={saving} aria-invalid={!!errors.asOf || undefined} aria-describedby={describedBy} className={inputClass} />
            )}
          </Field>
        </div>
        <p className="m-0 text-[13px] text-mute">
          Savings you've set aside stay set aside: if you moved some to a savings account, record that under Savings too.
        </p>
        {problem && <Notice className="mb-0">{problem}</Notice>}
        <DialogButtons saving={saving} label="Save balance" busyLabel="Saving…" onClose={onClose} />
      </form>
    </Modal>
  )
}
