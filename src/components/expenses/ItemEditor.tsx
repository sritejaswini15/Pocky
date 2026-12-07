import { useId } from 'react'
import {
  ITEM_NAME_MAX,
  ITEM_QUANTITY_MAX,
  setItemQuantity,
  setItemSplit,
  type ExpenseMember,
  type ItemDraft,
  type ItemErrors,
  type ItemPreview,
  type ItemSplit,
} from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { TrashIcon } from '../icons'
import { cx } from '../ui'
import { FieldError, inputClass, labelClass, MoneyInput, PersonAvatar, PersonChip, personLabel, Stepper } from './fields'

/**
 * One line of the bill, for a Dutch expense: what it was, its price and quantity, and who had it:
 * shared equally between them, or (for more than one) by how many each person had.
 */
export function ItemEditor({
  item,
  index,
  participants,
  meId,
  preview,
  errors,
  onChange,
  onRemove,
  disabled,
}: {
  item: ItemDraft
  index: number
  /** The people in the split, in split order. Only they can have an item. */
  participants: ExpenseMember[]
  meId: string | null
  preview: ItemPreview | undefined
  /** Shown once the user has tried to save. */
  errors: ItemErrors | undefined
  onChange: (next: ItemDraft) => void
  onRemove: (() => void) | null
  disabled?: boolean
}) {
  const id = useId()
  const ids = {
    title: `${id}-title`,
    name: `${id}-name`,
    nameError: `${id}-name-error`,
    price: `${id}-price`,
    priceError: `${id}-price-error`,
    quantity: `${id}-quantity`,
    quantityError: `${id}-quantity-error`,
    who: `${id}-who`,
    whoError: `${id}-who-error`,
    split: `${id}-split`,
  }
  const label = item.name.trim() || `Item ${index + 1}`
  const quantity = preview?.quantity ?? null
  const many = quantity !== null && quantity > 1
  const shares = preview?.shares ?? new Map<string, number>()
  const consumers = new Set(item.consumers)
  const everyone = participants.length > 0 && participants.every((p) => consumers.has(p.memberId))

  const toggle = (memberId: string) =>
    onChange({ ...item, consumers: consumers.has(memberId) ? item.consumers.filter((m) => m !== memberId) : [...item.consumers, memberId] })
  const setUnits = (memberId: string, n: number) => onChange({ ...item, units: { ...item.units, [memberId]: n } })

  const assigned = preview?.unitsAssigned ?? 0
  const unitsStatus =
    quantity === null ? null : assigned === quantity ? `All ${quantity} assigned` : assigned < quantity ? `${assigned} of ${quantity} assigned` : `${assigned} of ${quantity}: too many`

  return (
    <li aria-labelledby={ids.title} className="grid gap-3 rounded-xl border border-line bg-bg p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 id={ids.title} className="min-w-0 truncate text-base font-black">
          {label}
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          <b className="text-base font-black tabular-nums" aria-label={`${label} comes to`}>
            {preview?.amountPaise != null ? formatPaise(preview.amountPaise) : '—'}
          </b>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              disabled={disabled}
              aria-label={`Remove ${label}`}
              className="grid size-9 place-items-center rounded-lg text-mute hover:bg-chip hover:text-badi disabled:opacity-50"
            >
              <TrashIcon className="size-4" />
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-1.5">
        <label htmlFor={ids.name} className="text-sm font-extrabold">
          What was it?
        </label>
        <input
          id={ids.name}
          value={item.name}
          onChange={(e) => onChange({ ...item, name: e.target.value })}
          maxLength={ITEM_NAME_MAX}
          placeholder="Paneer tikka"
          autoComplete="off"
          enterKeyHint="next"
          disabled={disabled}
          aria-invalid={!!errors?.name || undefined}
          aria-describedby={errors?.name ? ids.nameError : undefined}
          data-invalid={errors?.name ? '' : undefined}
          className={inputClass}
        />
        <FieldError id={ids.nameError}>{errors?.name}</FieldError>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="grid gap-1.5">
          <label htmlFor={ids.price} className="text-sm font-extrabold">
            Price {many ? 'each' : ''}
          </label>
          <MoneyInput
            id={ids.price}
            value={item.price}
            onChange={(e) => onChange({ ...item, price: e.target.value })}
            placeholder="0"
            enterKeyHint="next"
            disabled={disabled}
            aria-invalid={!!errors?.price || undefined}
            aria-describedby={errors?.price ? ids.priceError : undefined}
            data-invalid={errors?.price ? '' : undefined}
          />
          <FieldError id={ids.priceError}>{errors?.price}</FieldError>
        </div>
        <div className="grid gap-1.5">
          <label htmlFor={ids.quantity} className="text-sm font-extrabold">
            Quantity
          </label>
          <Stepper
            id={ids.quantity}
            value={item.quantity}
            min={1}
            max={ITEM_QUANTITY_MAX}
            onChange={(n) => onChange(setItemQuantity(item, String(n)))}
            onType={(text) => onChange(setItemQuantity(item, text))}
            label={`${label} quantity`}
            lessLabel={`One fewer ${label}`}
            moreLabel={`One more ${label}`}
            invalid={!!errors?.quantity}
            describedBy={errors?.quantity ? ids.quantityError : undefined}
            disabled={disabled}
          />
          <FieldError id={ids.quantityError}>{errors?.quantity}</FieldError>
        </div>
      </div>

      {many && (
        <div className="grid gap-1.5">
          <span id={ids.split} className="text-sm font-extrabold">
            How was it shared?
          </span>
          <div role="radiogroup" aria-labelledby={ids.split} className="grid grid-cols-2 gap-1 rounded-xl bg-chip p-1">
            {(
              [
                ['equal', 'Shared equally'],
                ['units', 'By quantity'],
              ] as [ItemSplit, string][]
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={item.split === value}
                onClick={() => onChange(setItemSplit(item, value))}
                disabled={disabled}
                className={cx(
                  'min-h-9 rounded-lg px-2 text-sm font-extrabold transition-colors',
                  item.split === value ? 'bg-panel shadow-soft' : 'text-mute hover:text-ink',
                )}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        role="group"
        aria-labelledby={ids.who}
        aria-describedby={errors?.consumers ? ids.whoError : undefined}
        tabIndex={-1}
        data-invalid={errors?.consumers ? '' : undefined}
        className="grid gap-2 outline-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span id={ids.who} className={labelClass + ' text-sm'}>
            {item.split === 'units' ? 'Who had how many?' : 'Who had it?'}
          </span>
          {item.split === 'units' ? (
            unitsStatus && (
              <span className={cx('text-[13px] font-extrabold', quantity !== null && assigned === quantity ? 'text-goodi' : 'text-mute')} aria-live="polite">
                {unitsStatus}
              </span>
            )
          ) : (
            participants.length > 1 && (
              <button
                type="button"
                onClick={() => onChange({ ...item, consumers: everyone ? [] : participants.map((p) => p.memberId) })}
                disabled={disabled}
                className="min-h-9 rounded-lg px-2 text-sm font-extrabold text-mute underline-offset-2 hover:text-ink hover:underline"
              >
                {everyone ? 'Clear' : 'Everyone'}
              </button>
            )
          )}
        </div>

        {participants.length === 0 ? (
          <p className="m-0 text-sm text-mute">Choose who's in the split first.</p>
        ) : item.split === 'units' ? (
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {participants.map((person) => {
              const units = item.units[person.memberId] ?? 0
              const share = shares.get(person.memberId)
              const name = personLabel(person, meId)
              const whom = name === 'You' ? 'you' : name
              return (
                <li key={person.memberId} className="flex items-center gap-2">
                  <PersonAvatar person={person} />
                  <span className="min-w-0 flex-1 truncate text-sm font-bold">{name}</span>
                  {share !== undefined && <span className="text-sm font-black tabular-nums">{formatPaise(share)}</span>}
                  <Stepper
                    value={String(units)}
                    min={0}
                    max={quantity ?? ITEM_QUANTITY_MAX}
                    onChange={(n) => setUnits(person.memberId, n)}
                    label={`${label} for ${whom}`}
                    lessLabel={`One fewer ${label} for ${whom}`}
                    moreLabel={`One more ${label} for ${whom}`}
                    disabled={disabled}
                  />
                </li>
              )
            })}
          </ul>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {participants.map((person) => {
              const share = shares.get(person.memberId)
              return (
                <PersonChip
                  key={person.memberId}
                  person={person}
                  meId={meId}
                  pressed={consumers.has(person.memberId)}
                  onToggle={() => toggle(person.memberId)}
                  detail={share !== undefined ? formatPaise(share) : null}
                  disabled={disabled}
                />
              )
            })}
          </div>
        )}
        <FieldError id={ids.whoError}>{errors?.consumers}</FieldError>
      </div>
    </li>
  )
}
