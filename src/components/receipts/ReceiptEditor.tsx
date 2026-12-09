import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAuth } from '../../auth/context'
import { localDateInput } from '../../lib/expenses'
import {
  CHARGE_KIND_LABELS,
  CHARGE_KIND_NAMES,
  CHARGE_KINDS,
  checkBill,
  COMMON_CURRENCIES,
  confirmProblems,
  describeCheck,
  draftToBill,
  emptyCharge,
  emptyItem,
  formatMinor,
  HEADER_FIELD_LABELS,
  MAX_CHARGE_LABEL,
  MAX_ITEM_NAME,
  MAX_MERCHANT,
  MAX_PAYMENT_METHOD,
  MAX_RECEIPT_NUMBER,
  MAX_RECEIPT_CHARGES,
  MAX_RECEIPT_ITEMS,
  minorToInput,
  saveReceipt,
  uncertainCount,
  type BillCheck,
  type ChargeDraft,
  type ChargeKind,
  type DraftErrors,
  type HeaderField,
  type ItemDraft,
  type Receipt,
  type ReceiptBill,
  type ReceiptDraft,
  type ReceiptStatus,
} from '../../lib/receipts'
import { ConfirmDialog } from '../ConfirmDialog'
import { FieldError, inputClass, labelClass, MoneyInput } from '../expenses/fields'
import { PlusIcon, TrashIcon } from '../icons'
import { SectionCard } from '../states'
import { useToast } from '../Toast'
import { Button, cx, Notice } from '../ui'
import { CheckWarning, UnsureBadge } from './ReceiptParts'

const smallLabel = 'text-[13px] font-extrabold text-mute'
const unsureRing = 'ring-2 ring-warni/60 ring-offset-2 ring-offset-panel'

type TotalKey = 'subtotal' | 'roundOff' | 'total'
const TOTAL_FIELDS: Record<TotalKey, HeaderField> = { subtotal: 'subtotal', roundOff: 'round_off', total: 'total' }

type DetailField = 'merchant' | 'date' | 'receipt_number' | 'payment_method' | 'currency'
/** Where each detail is in the draft (and its errors). */
const DETAIL_KEYS = {
  merchant: 'merchant',
  date: 'date',
  receipt_number: 'receiptNumber',
  payment_method: 'paymentMethod',
  currency: 'currency',
} as const satisfies Record<DetailField, keyof ReceiptDraft>

/**
 * The bill to check and correct: every value as read (or typed), editable. Values Pocky wasn't sure
 * of are marked "Check this" until edited or marked "Looks right". Where the numbers don't add up a
 * warning says so, with a fix that changes a value only when pressed: nothing is ever changed to
 * make the bill add up. Save draft keeps it as it is; Confirm needs a complete bill.
 */
export function ReceiptEditor({
  receipt,
  initial,
  onSaved,
  onCancel,
}: {
  receipt: Receipt
  initial: ReceiptDraft
  onSaved: (status: ReceiptStatus) => void
  onCancel?: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const base = useId()
  const [draft, setDraft] = useState(initial)
  const [errors, setErrors] = useState<DraftErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState<'draft' | 'confirm' | null>(null)
  const [asking, setAsking] = useState<{ bill: ReceiptBill; checks: BillCheck[]; unsure: number } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusInvalid, setFocusInvalid] = useState(0)
  const [focusId, setFocusId] = useState<string | null>(null)
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [focusInvalid])
  useEffect(() => {
    if (focusId) document.getElementById(focusId)?.focus()
  }, [focusId])

  const made = useMemo(() => draftToBill(draft), [draft])
  const checks = made.ok ? checkBill(made.bill) : []
  const currency = made.ok ? made.bill.currency : null
  const money = (minor: number) => formatMinor(minor, currency)
  const unsure = uncertainCount(draft)
  const lineCheck = (index: number) => checks.find((c): c is Extract<BillCheck, { kind: 'line' }> => c.kind === 'line' && c.index === index)
  const subtotalCheck = checks.find((c) => c.kind === 'subtotal')
  const totalCheck = checks.find((c) => c.kind === 'total')

  const id = (key: string) => `${base}-${key.replace(/\./g, '-')}`
  const errorProps = (key: string) =>
    errors[key] ? { 'aria-invalid': true as const, 'aria-describedby': `${id(key)}-error` } : { 'aria-invalid': undefined, 'aria-describedby': undefined }
  const clearError = (...keys: string[]) =>
    setErrors((e) => {
      if (!keys.some((k) => k in e)) return e
      const next = { ...e }
      for (const k of keys) delete next[k]
      return next
    })

  // Editing a value is looking at it: its "Check this" goes, and so does its error.
  const setHeader = (field: DetailField, value: string) => {
    setDraft((d) => ({ ...d, [DETAIL_KEYS[field]]: value, uncertain: d.uncertain.filter((f) => f !== field) }))
    clearError(DETAIL_KEYS[field])
  }
  const setTotal = (key: TotalKey, value: string) => {
    setDraft((d) => ({ ...d, [key]: value, uncertain: d.uncertain.filter((f) => f !== TOTAL_FIELDS[key]) }))
    clearError(key)
  }
  const looksRight = (field: HeaderField) => setDraft((d) => ({ ...d, uncertain: d.uncertain.filter((f) => f !== field) }))
  const setItem = (key: string, patch: Partial<ItemDraft>) => {
    setDraft((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? { ...i, uncertain: false, ...patch } : i)) }))
    clearError(...Object.keys(patch).map((field) => `items.${key}.${field}`), 'items')
  }
  const setCharge = (key: string, patch: Partial<ChargeDraft>) => {
    setDraft((d) => ({ ...d, charges: d.charges.map((c) => (c.key === key ? { ...c, uncertain: false, ...patch } : c)) }))
    clearError(...Object.keys(patch).map((field) => `charges.${key}.${field}`))
  }
  const addItem = () => {
    const item = emptyItem()
    setDraft((d) => ({ ...d, items: [...d.items, item] }))
    clearError('items')
    setFocusId(id(`items.${item.key}.name`))
  }
  const removeItem = (key: string) => setDraft((d) => ({ ...d, items: d.items.filter((i) => i.key !== key) }))
  const addCharge = (kind: ChargeKind) => {
    const charge = emptyCharge(kind)
    setDraft((d) => ({ ...d, charges: [...d.charges, charge] }))
    setFocusId(id(`charges.${charge.key}.amount`))
  }
  const removeCharge = (key: string) => setDraft((d) => ({ ...d, charges: d.charges.filter((c) => c.key !== key) }))

  function showProblems(problems: DraftErrors, message: string) {
    setErrors(problems)
    setFormError(message)
    setFocusInvalid((n) => n + 1)
  }

  async function persist(bill: ReceiptBill, confirm: boolean) {
    const status = await saveReceipt(client, receipt.id, bill, confirm)
    toast.show(confirm ? '✅ Receipt confirmed' : 'Draft saved')
    onSaved(status)
  }

  async function save(confirm: boolean) {
    if (saving) return
    const result = draftToBill(draft)
    if (!result.ok) return showProblems(result.errors, "Some values can't be read. Check the boxes marked in red.")
    if (confirm) {
      const problems = confirmProblems(draft, result.bill, localDateInput())
      if (Object.keys(problems).length) return showProblems(problems, "Fill in what's missing before confirming.")
      const found = checkBill(result.bill)
      const notChecked = uncertainCount(draft)
      if (found.length || notChecked) return setAsking({ bill: result.bill, checks: found, unsure: notChecked })
    }
    setErrors({})
    setFormError(null)
    setSaving(confirm ? 'confirm' : 'draft')
    try {
      await persist(result.bill, confirm)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save the receipt. Please try again.")
    } finally {
      setSaving(null)
    }
  }

  const header = (field: DetailField, control: ReactNode) => {
    const unsureHere = draft.uncertain.includes(field)
    const key = DETAIL_KEYS[field]
    return (
      <div className={cx('grid content-start gap-1.5 rounded-xl', field === 'merchant' && 'sm:col-span-2', unsureHere && cx('bg-warn/40 p-2', unsureRing))}>
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2">
          <label htmlFor={id(key)} className={labelClass}>
            {HEADER_FIELD_LABELS[field]}
          </label>
          {unsureHere && <UnsureBadge what={`The ${HEADER_FIELD_LABELS[field].toLowerCase()}`} onLooksRight={() => looksRight(field)} />}
        </div>
        {control}
        <FieldError id={`${id(key)}-error`}>{errors[key]}</FieldError>
      </div>
    )
  }

  const totalField = (key: TotalKey, label: string, hint: ReactNode, allowNegative = false) => {
    const field = TOTAL_FIELDS[key]
    const unsureHere = draft.uncertain.includes(field)
    return (
      <div className={cx('grid content-start gap-1.5 rounded-xl', unsureHere && cx('bg-warn/40 p-2', unsureRing))}>
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-2">
          <label htmlFor={id(key)} className={labelClass}>
            {label}
          </label>
          {unsureHere && <UnsureBadge what={`The ${label.toLowerCase()}`} onLooksRight={() => looksRight(field)} />}
        </div>
        <MoneyInput
          id={id(key)}
          value={draft[key]}
          onChange={(e) => setTotal(key, e.target.value)}
          placeholder={allowNegative ? '0.00' : ''}
          disabled={!!saving}
          {...errorProps(key)}
        />
        {hint && <p className="m-0 text-[13px] text-mute">{hint}</p>}
        <FieldError id={`${id(key)}-error`}>{errors[key]}</FieldError>
      </div>
    )
  }

  const itemsMinor = made.ok && made.bill.items.every((i) => i.line_total_minor !== null) ? made.bill.items.reduce((s, i) => s + (i.line_total_minor ?? 0), 0) : null

  return (
    <form
      ref={formRef}
      noValidate
      aria-label="Check the receipt"
      onSubmit={(e) => {
        e.preventDefault()
        void save(true)
      }}
      className="grid gap-[18px]"
    >
      <div className="grid gap-2">
        {unsure > 0 && (
          <Notice tone="info" className="mb-0">
            Pocky wasn't sure about {unsure === 1 ? '1 value' : `${unsure} values`}. They're marked "Check this": compare them with the photo.
          </Notice>
        )}
        {checks.length > 0 ? (
          <Notice tone="info" className="mb-0">
            {checks.length === 1 ? '1 number doesn’t add up.' : `${checks.length} numbers don’t add up.`} Pocky never changes a value to make it add up: check them
            below.
          </Notice>
        ) : (
          made.ok &&
          made.bill.total_minor !== null &&
          made.bill.items.length > 0 && (
            <Notice tone="success" className="mb-0">
              Everything adds up.
            </Notice>
          )
        )}
      </div>

      <SectionCard id="receipt-details" title="Details">
        <div className="grid gap-4 sm:grid-cols-2">
          {header(
            'merchant',
            <input
              id={id('merchant')}
              value={draft.merchant}
              onChange={(e) => setHeader('merchant', e.target.value)}
              maxLength={MAX_MERCHANT}
              autoComplete="off"
              placeholder="The shop or restaurant"
              disabled={!!saving}
              className={inputClass}
              {...errorProps('merchant')}
            />,
          )}
          {header(
            'date',
            <input
              id={id('date')}
              type="date"
              value={draft.date}
              max={localDateInput()}
              onChange={(e) => setHeader('date', e.target.value)}
              disabled={!!saving}
              className={inputClass}
              {...errorProps('date')}
            />,
          )}
          {header(
            'receipt_number',
            <input
              id={id('receiptNumber')}
              value={draft.receiptNumber}
              onChange={(e) => setHeader('receipt_number', e.target.value)}
              maxLength={MAX_RECEIPT_NUMBER}
              autoComplete="off"
              placeholder="Bill or invoice number"
              disabled={!!saving}
              className={inputClass}
              {...errorProps('receiptNumber')}
            />,
          )}
          {header(
            'payment_method',
            <input
              id={id('paymentMethod')}
              value={draft.paymentMethod}
              onChange={(e) => setHeader('payment_method', e.target.value)}
              maxLength={MAX_PAYMENT_METHOD}
              autoComplete="off"
              placeholder="UPI, card, cash…"
              disabled={!!saving}
              className={inputClass}
              {...errorProps('paymentMethod')}
            />,
          )}
          {header(
            'currency',
            <>
              <input
                id={id('currency')}
                value={draft.currency}
                onChange={(e) => setHeader('currency', e.target.value.toUpperCase())}
                list={`${base}-currencies`}
                maxLength={3}
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="INR"
                disabled={!!saving}
                className={inputClass}
                {...errorProps('currency')}
              />
              <datalist id={`${base}-currencies`}>
                {COMMON_CURRENCIES.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </>,
          )}
        </div>
      </SectionCard>

      <SectionCard id="receipt-items" title="Items" subtitle={draft.items.length === 1 ? '1 item' : `${draft.items.length} items`}>
        {draft.items.length === 0 && <p className="m-0 mb-3 text-sm text-mute">No items yet.</p>}
        <ol className="m-0 grid list-none gap-3 p-0">
          {draft.items.map((item, index) => {
            const n = index + 1
            const check = lineCheck(index)
            const fieldKey = (f: keyof ItemDraft) => `items.${item.key}.${f}`
            return (
              <li key={item.key} aria-label={`Item ${n}`} className={cx('grid gap-2.5 rounded-xl border border-line bg-bg p-3', item.uncertain && unsureRing)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-extrabold text-mute">Item {n}</span>
                  <span className="flex flex-wrap items-center gap-1">
                    {item.uncertain && <UnsureBadge what={`Item ${n}`} onLooksRight={() => setItem(item.key, {})} />}
                    <button
                      type="button"
                      onClick={() => removeItem(item.key)}
                      disabled={!!saving}
                      aria-label={`Remove item ${n}${item.name ? ` (${item.name})` : ''}`}
                      className="grid size-9 place-items-center rounded-lg text-mute hover:bg-chip hover:text-badi"
                    >
                      <TrashIcon className="size-[18px]" />
                    </button>
                  </span>
                </div>
                <div className="grid gap-1">
                  <span aria-hidden="true" className={smallLabel}>
                    Name
                  </span>
                  <input
                    id={id(fieldKey('name'))}
                    aria-label={`Item ${n} name`}
                    value={item.name}
                    onChange={(e) => setItem(item.key, { name: e.target.value })}
                    maxLength={MAX_ITEM_NAME}
                    autoComplete="off"
                    disabled={!!saving}
                    className={inputClass}
                    {...errorProps(fieldKey('name'))}
                  />
                  <FieldError id={`${id(fieldKey('name'))}-error`}>{errors[fieldKey('name')]}</FieldError>
                </div>
                <div className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] gap-2">
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      Qty
                    </span>
                    <input
                      id={id(fieldKey('quantity'))}
                      aria-label={`Item ${n} quantity`}
                      value={item.quantity}
                      onChange={(e) => setItem(item.key, { quantity: e.target.value })}
                      inputMode="decimal"
                      autoComplete="off"
                      placeholder="1"
                      disabled={!!saving}
                      className={cx(inputClass, 'tabular-nums')}
                      {...errorProps(fieldKey('quantity'))}
                    />
                  </div>
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      Price each
                    </span>
                    <MoneyInput
                      id={id(fieldKey('unitPrice'))}
                      aria-label={`Item ${n} price each`}
                      value={item.unitPrice}
                      onChange={(e) => setItem(item.key, { unitPrice: e.target.value })}
                      disabled={!!saving}
                      {...errorProps(fieldKey('unitPrice'))}
                    />
                  </div>
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      Amount
                    </span>
                    <MoneyInput
                      id={id(fieldKey('lineTotal'))}
                      aria-label={`Item ${n} amount`}
                      value={item.lineTotal}
                      onChange={(e) => setItem(item.key, { lineTotal: e.target.value })}
                      disabled={!!saving}
                      {...errorProps(fieldKey('lineTotal'))}
                    />
                  </div>
                </div>
                {(['quantity', 'unitPrice', 'lineTotal'] as const).map((f) => (
                  <FieldError key={f} id={`${id(fieldKey(f))}-error`}>
                    {errors[fieldKey(f)]}
                  </FieldError>
                ))}
                {check && (
                  <CheckWarning fix={{ label: `Use ${money(check.expectedMinor)}`, onFix: () => setItem(item.key, { lineTotal: minorToInput(check.expectedMinor) }) }}>
                    {describeCheck(check, { currency, subtotal_minor: null })}
                  </CheckWarning>
                )}
              </li>
            )
          })}
        </ol>
        <FieldError>{errors.items}</FieldError>
        <div className="mt-3">
          <Button onClick={addItem} disabled={!!saving || draft.items.length >= MAX_RECEIPT_ITEMS}>
            <PlusIcon className="size-4" /> Add item
          </Button>
        </div>
      </SectionCard>

      <SectionCard id="receipt-charges" title="Taxes, charges and discounts" subtitle="GST and other taxes, service charge, delivery and packing fees, and discounts, as printed.">
        {draft.charges.length === 0 && <p className="m-0 mb-3 text-sm text-mute">None on this receipt.</p>}
        <ol className="m-0 grid list-none gap-3 p-0">
          {draft.charges.map((charge, index) => {
            const n = index + 1
            const fieldKey = (f: keyof ChargeDraft) => `charges.${charge.key}.${f}`
            const discount = charge.kind === 'discount'
            return (
              <li key={charge.key} aria-label={`Charge ${n}`} className={cx('grid gap-2.5 rounded-xl border border-line bg-bg p-3', charge.uncertain && unsureRing)}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-extrabold text-mute">{discount ? 'Discount (taken off)' : CHARGE_KIND_NAMES[charge.kind]}</span>
                  <span className="flex flex-wrap items-center gap-1">
                    {charge.uncertain && <UnsureBadge what={`Charge ${n}`} onLooksRight={() => setCharge(charge.key, {})} />}
                    <button
                      type="button"
                      onClick={() => removeCharge(charge.key)}
                      disabled={!!saving}
                      aria-label={`Remove charge ${n}${charge.label ? ` (${charge.label})` : ''}`}
                      className="grid size-9 place-items-center rounded-lg text-mute hover:bg-chip hover:text-badi"
                    >
                      <TrashIcon className="size-[18px]" />
                    </button>
                  </span>
                </div>
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,1fr)]">
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      Kind
                    </span>
                    <select
                      aria-label={`Charge ${n} kind`}
                      value={charge.kind}
                      onChange={(e) => {
                        const kind = e.target.value as ChargeKind
                        setCharge(charge.key, { kind, included: kind === 'tax' && charge.included })
                      }}
                      disabled={!!saving}
                      className={inputClass}
                    >
                      {CHARGE_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {CHARGE_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      As printed
                    </span>
                    <input
                      aria-label={`Charge ${n} label`}
                      value={charge.label}
                      onChange={(e) => setCharge(charge.key, { label: e.target.value })}
                      maxLength={MAX_CHARGE_LABEL}
                      autoComplete="off"
                      placeholder={discount ? 'Coupon, offer…' : charge.kind === 'tax' ? 'CGST 2.5%' : CHARGE_KIND_NAMES[charge.kind]}
                      disabled={!!saving}
                      className={inputClass}
                    />
                  </div>
                  <div className="grid content-start gap-1">
                    <span aria-hidden="true" className={smallLabel}>
                      Amount
                    </span>
                    <MoneyInput
                      id={id(fieldKey('amount'))}
                      aria-label={`Charge ${n} amount`}
                      value={charge.amount}
                      onChange={(e) => setCharge(charge.key, { amount: e.target.value })}
                      disabled={!!saving}
                      {...errorProps(fieldKey('amount'))}
                    />
                  </div>
                </div>
                <FieldError id={`${id(fieldKey('amount'))}-error`}>{errors[fieldKey('amount')]}</FieldError>
                {charge.kind === 'tax' && (
                  <label className="flex min-h-9 items-center gap-2 text-sm font-bold">
                    <input
                      type="checkbox"
                      checked={charge.included}
                      onChange={(e) => setCharge(charge.key, { included: e.target.checked })}
                      disabled={!!saving}
                      className="size-[18px] accent-[var(--bar)]"
                    />
                    Already included in the prices (not added to the total)
                  </label>
                )}
              </li>
            )
          })}
        </ol>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button onClick={() => addCharge('tax')} disabled={!!saving || draft.charges.length >= MAX_RECEIPT_CHARGES}>
            <PlusIcon className="size-4" /> Add tax or charge
          </Button>
          <Button onClick={() => addCharge('discount')} disabled={!!saving || draft.charges.length >= MAX_RECEIPT_CHARGES}>
            <PlusIcon className="size-4" /> Add discount
          </Button>
        </div>
      </SectionCard>

      <SectionCard id="receipt-totals" title="Totals">
        <div className="grid gap-4 sm:grid-cols-3">
          {totalField('subtotal', 'Subtotal', itemsMinor !== null && draft.items.length > 0 ? `The items add up to ${money(itemsMinor)}.` : null)}
          {totalField('roundOff', 'Round-off', 'Like -0.40 or 0.30, if printed.', true)}
          {totalField('total', 'Total', null)}
        </div>
        {(subtotalCheck || totalCheck) && (
          <div className="mt-3 grid gap-2">
            {subtotalCheck && (
              <CheckWarning fix={{ label: `Use ${money(subtotalCheck.expectedMinor)}`, onFix: () => setTotal('subtotal', minorToInput(subtotalCheck.expectedMinor)) }}>
                {describeCheck(subtotalCheck, { currency, subtotal_minor: made.ok ? made.bill.subtotal_minor : null })}
              </CheckWarning>
            )}
            {totalCheck && (
              <CheckWarning fix={{ label: `Use ${money(totalCheck.expectedMinor)}`, onFix: () => setTotal('total', minorToInput(totalCheck.expectedMinor)) }}>
                {describeCheck(totalCheck, { currency, subtotal_minor: made.ok ? made.bill.subtotal_minor : null })}
              </CheckWarning>
            )}
          </div>
        )}
      </SectionCard>

      <div className="grid gap-2">
        {formError && (
          <Notice className="mb-0" key={formError}>
            {formError}
          </Notice>
        )}
        <div className="flex flex-wrap justify-end gap-2.5">
          {onCancel && (
            <Button variant="plain" onClick={onCancel} disabled={!!saving}>
              Cancel
            </Button>
          )}
          <Button onClick={() => void save(false)} loading={saving === 'draft'} disabled={!!saving}>
            {saving === 'draft' ? 'Saving…' : 'Save draft'}
          </Button>
          <Button type="submit" variant="pink" loading={saving === 'confirm'} disabled={!!saving}>
            {saving === 'confirm' ? 'Confirming…' : 'Confirm bill'}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        title="Confirm the bill as it is?"
        description="Pocky keeps your values exactly as they are."
        confirmLabel="Confirm anyway"
        busyLabel="Confirming…"
        tone="pink"
        onConfirm={async () => {
          if (!asking) return
          await persist(asking.bill, true)
          setAsking(null)
        }}
      >
        <ul className="m-0 mb-2 grid list-none gap-1.5 p-0 text-sm">
          {asking?.checks.map((check, i) => (
            <li key={i}>
              <CheckWarning>
                {check.kind === 'line' ? `${asking.bill.items[check.index]?.name || `Item ${check.index + 1}`}: ` : ''}
                {describeCheck(check, asking.bill)}
              </CheckWarning>
            </li>
          ))}
          {asking && asking.unsure > 0 && (
            <li className="rounded-xl bg-warn px-3 py-2 font-bold text-warni">
              {asking.unsure === 1 ? '1 value' : `${asking.unsure} values`} Pocky wasn't sure about {asking.unsure === 1 ? 'is' : 'are'} still marked "Check this".
            </li>
          )}
        </ul>
      </ConfirmDialog>
    </form>
  )
}
