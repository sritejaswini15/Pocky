/**
 * Money is always an integer number of paise. These helpers only *display* it; they never do
 * arithmetic in floating point.
 */

const rupeeGrouping = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })

export function assertPaise(value: number): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Expected an integer amount in paise, got ${value}`)
}

/** 12345678 → "₹1,23,456.78"; 50000 → "₹500"; -2550 → "-₹25.50" */
export function formatPaise(paise: number): string {
  assertPaise(paise)
  const negative = paise < 0
  const abs = Math.abs(paise)
  const rupees = Math.trunc(abs / 100)
  const rest = abs % 100
  const text = `₹${rupeeGrouping.format(rupees)}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`
  return negative ? `-${text}` : text
}
