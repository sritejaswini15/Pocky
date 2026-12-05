import { describe, expect, it } from 'vitest'
import { DEFAULT_COUNTRY, formatPhoneForDisplay, listCountries, normalizePhone, splitE164 } from './phone'

describe('normalizePhone', () => {
  it('defaults to India and accepts a 10-digit mobile in common formats', () => {
    expect(DEFAULT_COUNTRY).toBe('IN')
    for (const input of ['9876543210', '98765 43210', '098765 43210', '+91 98765-43210']) {
      expect(normalizePhone('IN', input)).toEqual({ ok: true, e164: '+919876543210' })
    }
  })

  it('rejects empty, too short, letters and non-mobile Indian numbers', () => {
    expect(normalizePhone('IN', '   ')).toMatchObject({ ok: false, message: 'Enter your mobile number.' })
    expect(normalizePhone('IN', '987')).toMatchObject({ ok: false })
    expect(normalizePhone('IN', '98765abc10')).toMatchObject({ ok: false, message: 'Use digits only.' })
    // Indian mobiles start with 6–9; 5xxxxxxxxx is not a valid mobile number.
    expect(normalizePhone('IN', '5876543210')).toMatchObject({ ok: false })
    // Delhi landline: valid phone number, but it can't receive an SMS.
    expect(normalizePhone('IN', '011 2345 6789')).toMatchObject({ ok: false })
    expect(normalizePhone('IN', '98765432101')).toMatchObject({ ok: false })
  })

  it('validates against the selected country', () => {
    expect(normalizePhone('US', '201-555-0100')).toEqual({ ok: true, e164: '+12015550100' })
    expect(normalizePhone('GB', '07400 123456')).toEqual({ ok: true, e164: '+447400123456' })
    expect(normalizePhone('US', '98765 43210')).toMatchObject({ ok: false })
  })
})

describe('phone display helpers', () => {
  it('formats E.164 for people and splits it for prefilling', () => {
    expect(formatPhoneForDisplay('+919876543210')).toBe('+91 98765 43210')
    expect(formatPhoneForDisplay(null)).toBe('')
    expect(splitE164('+919876543210')).toEqual({ country: 'IN', national: '098765 43210' })
  })

  it('lists every country with its dialling code, including India', () => {
    const countries = listCountries()
    expect(countries.length).toBeGreaterThan(200)
    expect(countries.find((c) => c.code === 'IN')).toMatchObject({ name: 'India', dialCode: '+91' })
  })
})
