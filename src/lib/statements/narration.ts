/**
 * What a bank statement's description (its "narration") says: who the money went to or came
 * from, the payment's reference, and how it was paid. Narrations are codes joined by slashes or
 * dashes ("UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment", "NEFT-HDFCN52026121512345-RAHUL
 * SHARMA-…", "POS 512345XXXXXX1234 AMAZON PAY IN"): the name is the first part that's a name and
 * not a code. A best guess, always shown beside the narration itself, and changeable.
 */
import type { PaymentMethod } from '../personalExpenses'

/** Parts that are never the name: payment rails, directions and filler words. */
const FILLER = new Set(
  [
    'upi', 'dr', 'cr', 'p2a', 'p2m', 'p2p', 'pay', 'payment', 'payments', 'paid', 'collect', 'req', 'request', 'intent', 'na', 'n a', 'null',
    'neft', 'imps', 'rtgs', 'ach', 'ach d', 'ach c', 'nach', 'ecs', 'pos', 'ecom', 'mmt', 'inb', 'ib', 'mb', 'bil', 'onl', 'bill', 'billpay',
    'to', 'by', 'from', 'for', 'via', 'ref', 'txn', 'trf', 'transfer', 'to transfer', 'by transfer', 'fund transfer', 'ft',
    'debit', 'credit', 'purchase', 'sale', 'card', 'debit card', 'visa', 'rupay', 'mastercard', 'dc', 'atm', 'nfs', 'wdl',
    'upi intent', 'upi collect', 'payment from phonepe', 'payment from ph', 'sent using paytm', 'sent from paytm', 'paytm', 'phonepe', 'gpay',
    'google pay', 'bhim', 'inr', 'rs', 'india', 'in', 'ltd', 'online', 'mandate', 'si', 'auto', 'autopay', 'emi', 'cms', 'chq', 'cheque',
  ].map((w) => w),
)

/** Bank codes in narrations (the first four letters of an IFSC). */
const BANK_CODE = /^(yesb|hdfc|icic|sbin|utib|kkbk|punb|barb|idfb|indb|airp|pytm|fdrl|cnrb|ubin|ioba|bkid|mahb|cbin|ratn|aubl|esfb|jiop|kvbl|tmbl|sibl|cosb|idib|psib|ucba|allb|corp|andb|orbc|vijb|synb|dbss|scbl|citi|hsbc|dcbl|ibkl|jaka)$/i
const IFSC = /^[a-z]{4}0[a-z0-9]{6}$/i
const CARD = /\b\d{4,6}[x*]{4,}\d{2,4}\b|\b[x*]{4,}\d{3,4}\b/gi

const letters = (s: string) => (s.match(/[a-z]/gi) ?? []).length

/** Whether a part of a narration is a code (a number, an IFSC, a reference) and not a name. */
function isCode(part: string): boolean {
  const p = part.trim()
  if (!p) return true
  if (FILLER.has(p.toLowerCase())) return true
  if (IFSC.test(p) || BANK_CODE.test(p)) return true
  const compact = p.replace(/\s+/g, '')
  const digits = (compact.match(/\d/g) ?? []).length
  // A reference like N123456789012 or HDFCN52026121512345: mostly digits, few letters.
  if (digits >= 4 && digits >= letters(compact)) return true
  if (letters(p) < 2) return true
  // A bank's name ("AXIS BANK", "State Bank of India"): where the money went through, not to.
  if (/\bbank\b/i.test(p)) return true
  return false
}

/** ALL CAPS becomes Title Case ("RAHUL SHARMA" → "Rahul Sharma"); anything else stays as written. */
export function nameCase(text: string): string {
  if (/[a-z]/.test(text) || !/[A-Z]/.test(text)) return text
  return text.toLowerCase().replace(/(^|[\s.&(/-])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase())
}

/** Who the money went to or came from, as the narration says it, or null when it doesn't. */
export function counterpartyFrom(narration: string | null): string | null {
  if (!narration) return null
  let text = narration.replace(/\s+/g, ' ').trim()
  if (!text) return null
  if (/\batm\b/i.test(text) && /\b(wdl|withdrawal|cash|cwdr|nfs)\b/i.test(text)) return 'ATM withdrawal'
  text = text.replace(CARD, ' ').replace(/\s+/g, ' ')
  // Parts: split on slashes, pipes, colons, backslashes, and dashes between words.
  const parts = text
    .split(/\s*[/|\\:]\s*|\s+-\s*|\s*-\s+|(?<=[A-Za-z0-9])-(?=[A-Za-z0-9])/)
    .map((p) => p.trim())
    .filter(Boolean)
  for (const raw of parts) {
    // A UPI ID before any name: the name in it ("rahul.sharma@okaxis"), unless it's a code.
    if (raw.includes('@')) {
      const handle = raw.split('@')[0]!
      const name = handle.replace(/[._-]+/g, ' ').trim()
      if ((handle.match(/\d/g) ?? []).length < 4 && letters(name) >= 3) return finish(nameCase(name.toUpperCase()))
      continue
    }
    // Leading rails and filler inside a part: "POS AMAZON PAY IN", "UPI SWIGGY", "ACH D TP ACH ICICIPRULIFE".
    const words = raw.split(' ')
    while (words.length > 1 && (FILLER.has(words[0]!.toLowerCase()) || isCode(words[0]!))) words.shift()
    const part = words.join(' ').trim()
    if (isCode(part) || letters(part) < 3) continue
    return finish(part)
  }
  return null
}

function finish(name: string): string {
  const cleaned = name.replace(/[.,;]+$/, '').replace(/\s+/g, ' ').trim()
  const cased = nameCase(cleaned)
  return [...cased].length > 80 ? [...cased].slice(0, 80).join('').trim() : cased
}

/**
 * The payment's reference in a narration, when there's no reference column (or it's empty): a
 * UPI or IMPS reference (12 digits), or a NEFT or RTGS UTR (like HDFCN52026121512345).
 */
export function referenceFrom(narration: string | null): string | null {
  if (!narration) return null
  if (/\b(upi|imps)\b/i.test(narration)) {
    const m = /(?<![\d])(\d{12})(?![\d])/.exec(narration)
    if (m) return m[1]!
  }
  if (/\b(neft|rtgs)\b/i.test(narration)) {
    const m = /(?<![A-Za-z0-9])([A-Za-z]{4}[A-Za-z0-9]?\d{9,18}|N\d{9,18})(?![A-Za-z0-9])/.exec(narration)
    if (m) return m[1]!.toUpperCase()
  }
  return null
}

/** How it was paid, when the narration says: UPI, a card at a shop, or net banking. */
export function paymentMethodFrom(narration: string | null): PaymentMethod | null {
  if (!narration) return null
  if (/\bupi\b/i.test(narration)) return 'upi'
  if (/\b(pos|debit card|ecom|visa|rupay|mastercard)\b/i.test(narration)) return 'debit_card'
  if (/\b(neft|imps|rtgs|net ?banking|inb|billpay|bil\/onl)\b/i.test(narration)) return 'net_banking'
  return null
}
