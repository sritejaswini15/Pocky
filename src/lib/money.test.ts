import { describe, expect, it } from 'vitest'
import { formatPaise } from './money'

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
