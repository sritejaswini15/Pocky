import { describe, expect, it } from 'vitest'
import { formatPaise, parseRupees } from './money'

describe('formatPaise', () => {
  it('formats integer paise as rupees with Indian digit grouping', () => {
    expect(formatPaise(0)).toBe('₹0')
    expect(formatPaise(5)).toBe('₹0.05')
    expect(formatPaise(50_000)).toBe('₹500')
    expect(formatPaise(12_345_678)).toBe('₹1,23,456.78')
    expect(formatPaise(1_000_000_000)).toBe('₹1,00,00,000')
  })

  it('keeps the sign and never shows float artefacts', () => {
    expect(formatPaise(-2550)).toBe('-₹25.50')
    expect(formatPaise(10)).toBe('₹0.10') // 0.1 would be a float artefact risk; we use integers
    expect(formatPaise(29)).toBe('₹0.29')
  })

  it('refuses non-integer amounts instead of rounding silently', () => {
    expect(() => formatPaise(10.5)).toThrow(RangeError)
    expect(() => formatPaise(Number.NaN)).toThrow(RangeError)
  })
})

describe('parseRupees', () => {
  it('reads rupees and paise digit by digit into integer paise', () => {
    expect(parseRupees('500')).toEqual({ ok: true, paise: 50_000 })
    expect(parseRupees('1250.5')).toEqual({ ok: true, paise: 125_050 })
    expect(parseRupees('0.29')).toEqual({ ok: true, paise: 29 }) // 0.29 * 100 is 28.999… in floating point
    expect(parseRupees('.75')).toEqual({ ok: true, paise: 75 })
    expect(parseRupees('12.')).toEqual({ ok: true, paise: 1200 })
    expect(parseRupees('0')).toEqual({ ok: true, paise: 0 })
  })

  it('ignores spaces, Indian or western commas and a leading ₹', () => {
    expect(parseRupees(' ₹ 1,23,456.78 ')).toEqual({ ok: true, paise: 12_345_678 })
    expect(parseRupees('1,250')).toEqual({ ok: true, paise: 125_000 })
  })

  it('says why an amount cannot be read', () => {
    expect(parseRupees('')).toEqual({ ok: false, reason: 'empty' })
    expect(parseRupees('  ₹ ')).toEqual({ ok: false, reason: 'empty' })
    expect(parseRupees('12.345')).toEqual({ ok: false, reason: 'precision' })
    for (const text of ['abc', '1e3', '-50', '+5', '1.2.3', '.', '12rs', '0x10']) expect(parseRupees(text)).toEqual({ ok: false, reason: 'invalid' })
  })

  it('refuses amounts too large to hold exactly, rather than rounding them', () => {
    expect(parseRupees('9999999999999.99')).toEqual({ ok: true, paise: 999_999_999_999_999 })
    expect(parseRupees('99999999999999')).toEqual({ ok: false, reason: 'invalid' })
    expect(parseRupees('0000000000000000001')).toEqual({ ok: true, paise: 100 })
  })
})
