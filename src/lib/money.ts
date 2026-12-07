/**
 * Money is always an integer number of paise. These helpers only *display* it; they never do
 * arithmetic in floating point.
 */

const rupeeGrouping = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })

export function assertPaise(value: number): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`Expected an integer amount in paise, got ${value}`)
}

export type RupeesInput = { ok: true; paise: number } | { ok: false; reason: 'empty' | 'invalid' | 'precision' }

/**
 * Reads an amount typed in rupees: "1,250", "₹ 1250.5", "0.75". Spaces, commas and a leading ₹
 * are ignored; at most two decimal places (paise). Converted digit by digit, never through a
 * floating-point number. Range checks (more than zero, a maximum) are up to the caller.
 */
export function parseRupees(input: string): RupeesInput {
  const text = input.replace(/[\s,]/g, '').replace(/^₹/, '')
  if (text === '') return { ok: false, reason: 'empty' }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text)
  const whole = match?.[1] ?? ''
  const fraction = match?.[2] ?? ''
  if (!match || (whole === '' && fraction === '')) return { ok: false, reason: 'invalid' }
  if (fraction.length > 2) return { ok: false, reason: 'precision' }
  // Beyond 13 digits of rupees the paise would stop being exact in a JS number.
  if (whole.replace(/^0+/, '').length > 13) return { ok: false, reason: 'invalid' }
  return { ok: true, paise: Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0')) }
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
