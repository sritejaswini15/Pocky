import type { InputHTMLAttributes, ReactNode } from 'react'
import { EXPENSE_CATEGORIES, EXPENSE_CATEGORY_KEYS, type ExpenseCategory, type ExpenseMember } from '../../lib/expenses'
import { CheckIcon } from '../icons'
import { cx } from '../ui'

/* Small pieces of the Add Expense form, in the prototype's style (.fl inputs, .pk person pills). */

/** A text field's look, without its width. */
const fieldClass = cx(
  'min-h-11 rounded-[10px] border border-line bg-bg px-3 text-base font-semibold outline-none',
  'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60 aria-[invalid=true]:border-badi',
)

export const inputClass = cx('w-full', fieldClass)

export const labelClass = 'text-[15px] font-extrabold'

export function FieldError({ id, children }: { id?: string; children?: ReactNode }) {
  if (!children) return null
  return (
    <p id={id} className="m-0 text-sm font-bold text-badi">
      {children}
    </p>
  )
}

/** A rupee amount: "₹" in front, a decimal keypad on phones. The value stays the text as typed. */
export function MoneyInput({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div className="relative">
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center font-extrabold text-mute">
        ₹
      </span>
      <input {...rest} type="text" inputMode="decimal" autoComplete="off" className={cx(inputClass, 'pl-7 tabular-nums', className)} />
    </div>
  )
}

const stepButton =
  'grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-chip text-lg font-black leading-none disabled:opacity-40'

/**
 * − value +. With `onType` the value is a text box (quantities, shares); without, it is read out as
 * text (units, which only change by one). `compact` keeps the text box narrow, for a row beside a name.
 */
export function Stepper({
  value,
  min,
  max,
  onChange,
  onType,
  label,
  lessLabel,
  moreLabel,
  invalid,
  describedBy,
  id,
  disabled,
  compact,
}: {
  value: string
  min: number
  max: number
  onChange: (next: number) => void
  onType?: (text: string) => void
  /** Accessible name of the value ("Item 1 quantity", "Beer: Asha's units"). */
  label: string
  lessLabel: string
  moreLabel: string
  invalid?: boolean
  describedBy?: string
  id?: string
  disabled?: boolean
  compact?: boolean
}) {
  const n = /^\d+$/.test(value.trim()) ? Number(value.trim()) : null
  return (
    <div className="flex items-center gap-1">
      <button type="button" className={stepButton} aria-label={lessLabel} disabled={disabled || n === null || n <= min} onClick={() => onChange(Math.max(min, (n ?? min) - 1))}>
        −
      </button>
      {onType ? (
        <input
          id={id}
          value={value}
          onChange={(e) => onType(e.target.value.replace(/[^\d]/g, '').slice(0, 3))}
          inputMode="numeric"
          autoComplete="off"
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          data-invalid={invalid ? '' : undefined}
          disabled={disabled}
          className={cx(compact ? cx(fieldClass, 'w-14') : inputClass, 'px-1 text-center tabular-nums')}
        />
      ) : (
        <output aria-label={label} className="min-w-7 text-center font-black tabular-nums">
          {value}
        </output>
      )}
      <button type="button" className={stepButton} aria-label={moreLabel} disabled={disabled || (n !== null && n >= max)} onClick={() => onChange(Math.min(max, (n ?? min - 1) + 1))}>
        +
      </button>
    </div>
  )
}

/** "You", or the member's name. */
export function personLabel(person: ExpenseMember, meId: string | null): string {
  return person.memberId === meId ? 'You' : person.name
}

export function PersonAvatar({ person, className }: { person: ExpenseMember; className?: string }) {
  return (
    <span aria-hidden="true" className={cx('grid shrink-0 place-items-center overflow-hidden rounded-full bg-chip', className ?? 'size-8 text-base')}>
      {person.avatarEmoji ? (
        person.avatarEmoji
      ) : person.avatarUrl ? (
        <img src={person.avatarUrl} alt="" className="size-full object-cover" referrerPolicy="no-referrer" />
      ) : (
        <span className="text-sm font-black text-mute">{(person.name.trim()[0] ?? '•').toUpperCase()}</span>
      )}
    </span>
  )
}

/** A person you can include or leave out (prototype .pk): pink with a tick when included. */
export function PersonChip({
  person,
  meId,
  pressed,
  onToggle,
  detail,
  disabled,
}: {
  person: ExpenseMember
  meId: string | null
  pressed: boolean
  onToggle: () => void
  /** Shown after the name, e.g. their share. */
  detail?: string | null
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onToggle}
      disabled={disabled}
      className={cx(
        'inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border py-1 pr-3 pl-1 text-sm font-bold transition-colors disabled:opacity-60',
        pressed ? 'border-transparent bg-pink text-pinkink' : 'border-line bg-bg text-ink/80 hover:bg-chip',
      )}
    >
      <PersonAvatar person={person} />
      <span className="truncate">{personLabel(person, meId)}</span>
      {person.invited && <span className={cx('text-[12px] font-semibold', pressed ? 'text-pinkink/80' : 'text-mute')}>invited</span>}
      {detail && <span className="font-black tabular-nums">{detail}</span>}
      {pressed && <CheckIcon className="size-3.5" />}
    </button>
  )
}

/** The categories as pills to pick one from. */
export function CategoryPicker({ value, onChange, disabled, name }: { value: ExpenseCategory; onChange: (c: ExpenseCategory) => void; disabled?: boolean; name: string }) {
  return (
    <fieldset className="m-0 grid gap-1.5 border-0 p-0">
      <legend className={cx(labelClass, 'mb-1.5 p-0')}>Category</legend>
      <div className="flex flex-wrap gap-1.5">
        {EXPENSE_CATEGORY_KEYS.map((key) => (
          <label key={key} className="cursor-pointer">
            <input type="radio" name={name} value={key} checked={value === key} onChange={() => onChange(key)} disabled={disabled} className="peer sr-only" />
            <span
              className={cx(
                'inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-bg px-3 text-sm font-bold transition-colors hover:bg-chip',
                'peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink',
                'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel',
              )}
            >
              <span aria-hidden="true">{EXPENSE_CATEGORIES[key].emoji}</span>
              {EXPENSE_CATEGORIES[key].label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
