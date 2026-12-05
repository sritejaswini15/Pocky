import { useId, useMemo, useState, type FormEvent } from 'react'
import type { CountryCode } from 'libphonenumber-js/mobile'
import { DEFAULT_COUNTRY, isCountryCode, listCountries, normalizePhone } from '../lib/phone'
import { Button, cx } from './ui'
import { ArrowRightIcon } from './icons'

function flagOf(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}

type Props = {
  submitLabel: string
  busyLabel: string
  busy: boolean
  onSubmit: (e164: string) => void
  initialCountry?: CountryCode
  initialNumber?: string
  autoFocus?: boolean
  /** Shown under the field, e.g. "We'll text you a 6-digit code." */
  hint?: string
}

export function PhoneNumberForm({
  submitLabel,
  busyLabel,
  busy,
  onSubmit,
  initialCountry = DEFAULT_COUNTRY,
  initialNumber = '',
  autoFocus,
  hint,
}: Props) {
  const countries = useMemo(() => listCountries(), [])
  const [country, setCountry] = useState<CountryCode>(initialCountry)
  const [number, setNumber] = useState(initialNumber)
  const [error, setError] = useState<string | null>(null)
  const ids = { country: useId(), number: useId(), error: useId(), hint: useId() }
  const selected = countries.find((c) => c.code === country)

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    const result = normalizePhone(country, number)
    if (!result.ok) {
      setError(result.message)
      return
    }
    setError(null)
    onSubmit(result.e164)
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="text-left">
      <label htmlFor={ids.number} className="mb-1.5 block text-[15px] font-extrabold">
        Mobile number
      </label>
      <div className="mb-2 flex gap-2">
        {/* Native select for accessibility; the compact flag + code is drawn on top of it. */}
        <div className="relative shrink-0">
          <label htmlFor={ids.country} className="sr-only">
            Country
          </label>
          <select
            id={ids.country}
            value={country}
            disabled={busy}
            onChange={(e) => {
              if (isCountryCode(e.target.value)) setCountry(e.target.value)
              setError(null)
            }}
            className="peer absolute inset-0 z-10 cursor-pointer opacity-0 disabled:cursor-not-allowed"
          >
            {countries.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name} ({c.dialCode})
              </option>
            ))}
          </select>
          <span
            aria-hidden="true"
            className="pointer-events-none flex min-h-11 items-center gap-1.5 rounded-xl border border-line bg-bg px-3 font-bold peer-focus-visible:border-bar peer-focus-visible:ring-2 peer-focus-visible:ring-bar/40 peer-disabled:opacity-60"
          >
            <span>{flagOf(country)}</span>
            <span>{selected?.dialCode}</span>
            <svg className="size-3.5 text-mute" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </span>
        </div>
        <input
          id={ids.number}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          placeholder={country === 'IN' ? '98765 43210' : 'Mobile number'}
          value={number}
          disabled={busy}
          autoFocus={autoFocus}
          onChange={(e) => {
            setNumber(e.target.value)
            if (error) setError(null)
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={cx(error && ids.error, hint && ids.hint) || undefined}
          className={cx(
            'min-h-11 w-full flex-1 rounded-xl border bg-bg px-3.5 text-base font-semibold outline-none',
            'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60',
            error ? 'border-badi' : 'border-line',
          )}
        />
      </div>
      {error ? (
        <p id={ids.error} role="alert" className="mt-0 mb-2.5 text-sm font-bold text-badi">
          {error}
        </p>
      ) : hint ? (
        <p id={ids.hint} className="mt-0 mb-2.5 text-sm text-mute">
          {hint}
        </p>
      ) : null}
      <Button type="submit" variant="pink" wide loading={busy}>
        {busy ? busyLabel : submitLabel}
        {!busy && <ArrowRightIcon />}
      </Button>
    </form>
  )
}
