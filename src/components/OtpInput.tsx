import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent, type ChangeEvent } from 'react'
import { OTP_LENGTH } from '../lib/otp'
import { cx } from './ui'

type Props = {
  value: string
  onChange: (value: string) => void
  /** Fired when the last digit is entered (typing, paste or SMS autofill). */
  onComplete?: (value: string) => void
  disabled?: boolean
  invalid?: boolean
  autoFocus?: boolean
  /** Bump to move focus back to the first box (e.g. after a wrong code). */
  focusKey?: number
  describedBy?: string
  length?: number
}

/**
 * Six single-digit boxes that behave like one field: typing advances, Backspace goes back,
 * arrows move, and pasting or SMS autofill ("one-time-code") fills every box at once.
 * The value is always a contiguous string of digits.
 */
export function OtpInput({
  value,
  onChange,
  onComplete,
  disabled,
  invalid,
  autoFocus,
  focusKey,
  describedBy,
  length = OTP_LENGTH,
}: Props) {
  const refs = useRef<Array<HTMLInputElement | null>>([])
  const digits = Array.from({ length }, (_, i) => value[i] ?? '')
  // Focus moves inside the same event that changes the value, before React re-renders with the
  // new `value` prop. Handlers therefore read the latest value from this ref, not the prop.
  const latest = useRef(value)
  latest.current = value

  const focusAt = (index: number) => {
    const target = refs.current[Math.max(0, Math.min(length - 1, index))]
    target?.focus()
    target?.select()
  }

  useEffect(() => {
    // Only on mount and when the caller asks for focus again (focusKey), not on every keystroke.
    if (autoFocus) focusAt(Math.min(latest.current.length, length - 1))
  }, [autoFocus, focusKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const commit = (next: string) => {
    const clean = next.replace(/\D/g, '').slice(0, length)
    if (clean === latest.current) return
    latest.current = clean
    onChange(clean)
    if (clean.length === length) onComplete?.(clean)
  }

  const setDigitAt = (index: number, digit: string) => {
    const current = latest.current
    const at = Math.min(index, current.length) // never leave gaps
    commit(current.slice(0, at) + digit + current.slice(at + 1))
    focusAt(at + 1)
  }

  const fillFrom = (index: number, incoming: string) => {
    const current = latest.current
    const at = Math.min(index, current.length)
    const next = (current.slice(0, at) + incoming).slice(0, length)
    commit(next)
    focusAt(next.length)
  }

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    const current = latest.current
    if (e.key === 'Backspace') {
      e.preventDefault()
      if (current[index]) {
        commit(current.slice(0, index) + current.slice(index + 1))
        focusAt(index)
      } else if (index > 0) {
        commit(current.slice(0, index - 1) + current.slice(index))
        focusAt(index - 1)
      }
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      focusAt(index - 1)
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      focusAt(Math.min(index + 1, current.length))
      return
    }
    if (/^\d$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      setDigitAt(index, e.key)
    }
  }

  // Android keyboards and SMS autofill don't always send usable key events: handle the input itself.
  const handleChange = (index: number, e: ChangeEvent<HTMLInputElement>) => {
    let typed = e.target.value.replace(/\D/g, '')
    const existing = latest.current[index]
    if (existing && typed.length === 2) typed = typed.startsWith(existing) ? typed.slice(1) : typed.slice(0, 1)
    if (!typed) return
    if (typed.length === 1) setDigitAt(index, typed)
    else fillFrom(index, typed)
  }

  const handlePaste = (index: number, e: ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '')
    e.preventDefault()
    if (!pasted) return
    fillFrom(pasted.length >= length ? 0 : index, pasted)
  }

  const handleFocus = (index: number) => {
    // Keep the digits contiguous: focusing past the first empty box jumps back to it.
    const filled = latest.current.length
    if (index > filled) focusAt(filled)
    else refs.current[index]?.select()
  }

  return (
    <div className="flex justify-center gap-2" role="group" aria-label="One-time code">
      {digits.map((digit, i) => (
        <input
          key={i}
          ref={(el) => {
            refs.current[i] = el
          }}
          value={digit}
          onChange={(e) => handleChange(i, e)}
          onKeyDown={(e) => handleKeyDown(i, e)}
          onPaste={(e) => handlePaste(i, e)}
          onFocus={() => handleFocus(i)}
          disabled={disabled}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={length}
          autoComplete={i === 0 ? 'one-time-code' : 'off'}
          aria-label={`Digit ${i + 1} of ${length}`}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={cx(
            'h-12 w-11 rounded-xl border bg-bg text-center text-[22px] font-black outline-none transition-colors',
            'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60 sm:h-14 sm:w-12',
            invalid ? 'border-badi' : 'border-line',
          )}
        />
      ))}
    </div>
  )
}
