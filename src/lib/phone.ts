import {
  getCountries,
  getCountryCallingCode,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/mobile'

/**
 * Phone validation uses libphonenumber's *mobile* metadata, so only numbers that can receive an
 * SMS pass (an Indian landline such as 011-2345-6789 is rejected).
 */

export const DEFAULT_COUNTRY: CountryCode = 'IN'

export type CountryOption = { code: CountryCode; name: string; dialCode: string }

let cachedCountries: CountryOption[] | null = null

export function listCountries(): CountryOption[] {
  if (cachedCountries) return cachedCountries
  let names: Intl.DisplayNames | null = null
  try {
    names = new Intl.DisplayNames(['en-IN', 'en'], { type: 'region' })
  } catch {
    names = null
  }
  cachedCountries = getCountries()
    .map((code) => ({
      code,
      name: names?.of(code) ?? code,
      dialCode: `+${getCountryCallingCode(code)}`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'))
  return cachedCountries
}

export function isCountryCode(value: string): value is CountryCode {
  return (getCountries() as string[]).includes(value)
}

export type PhoneResult = { ok: true; e164: string } | { ok: false; message: string }

export function normalizePhone(country: CountryCode, input: string): PhoneResult {
  const raw = input.trim()
  if (!raw) return { ok: false, message: 'Enter your mobile number.' }
  if (/[^\d\s()+.-]/.test(raw)) return { ok: false, message: 'Use digits only.' }
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 4) return { ok: false, message: 'That number looks too short.' }
  if (digits.length > 15) return { ok: false, message: 'That number looks too long.' }

  const parsed = parsePhoneNumberFromString(raw, country)
  if (!parsed || !parsed.isValid()) {
    return {
      ok: false,
      message:
        country === 'IN'
          ? 'Enter a valid 10-digit Indian mobile number.'
          : 'Enter a valid mobile number for the selected country.',
    }
  }
  return { ok: true, e164: parsed.number }
}

/** "+919876543210" → "+91 98765 43210" for display. Falls back to the raw value. */
export function formatPhoneForDisplay(e164: string | null | undefined): string {
  if (!e164) return ''
  const parsed = parsePhoneNumberFromString(e164)
  return parsed ? parsed.formatInternational() : e164
}

/** National part only, e.g. for prefilling the number field when the user taps "Change number". */
export function splitE164(e164: string): { country: CountryCode; national: string } | null {
  const parsed = parsePhoneNumberFromString(e164)
  if (!parsed?.country) return null
  return { country: parsed.country, national: parsed.formatNational() }
}
