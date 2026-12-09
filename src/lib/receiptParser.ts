/**
 * Reading a bill out of OCR text: deterministic rules, no AI. Given the lines Tesseract read (each
 * word with its confidence), it finds what it can of the merchant, date, receipt number, items
 * (name, quantity, price each, amount), subtotal, taxes (GST: CGST, SGST, IGST, UTGST, cess; VAT),
 * discounts, other charges (service, delivery, packing, platform and other fees), round-off, total
 * and how it was paid.
 *
 * OCR text doesn't say which number is which, so this is an informed reading, not a certainty:
 *   - Every value is taken as printed. Nothing is changed to make the numbers add up.
 *   - A value is marked uncertain ("Check this") when OCR wasn't confident of its characters, when
 *     characters had to be read as digits (O → 0), or when the rules had to choose between readings
 *     (which number is the quantity, whether a tax is already in the prices, the sign of a
 *     round-off printed without one, a date that could be read two ways).
 *   - What can't be found is left empty (null), never guessed.
 */
import {
  HEADER_FIELDS,
  MAX_CHARGE_LABEL,
  MAX_ITEM_NAME,
  MAX_MERCHANT,
  MAX_PAYMENT_METHOD,
  MAX_QUANTITY,
  MAX_RECEIPT_CHARGES,
  MAX_RECEIPT_ITEMS,
  MAX_RECEIPT_MINOR,
  MAX_RECEIPT_NUMBER,
  type ChargeKind,
  type HeaderField,
  type ReceiptBill,
  type ReceiptBillCharge,
  type ReceiptBillItem,
} from './receiptBill'
import type { OcrLine } from './ocr/types'

/** Bumped when the rules change in a way that reads receipts differently (stored with each reading). */
export const PARSER_VERSION = 1

/** Below this OCR confidence (0–100), a value is marked "Check this". */
export const UNSURE_BELOW = 80

export interface ParsedReceipt {
  bill: ReceiptBill
  /** Something worth checking was found: at least one item or a total. */
  usable: boolean
  /** The mean confidence of the lines the bill was read from (0–100), or null if none. */
  confidence: number | null
}

/* ---------- Tokens and numbers ---------- */

interface Tok {
  text: string
  conf: number
}

interface Num {
  raw: string
  sign: 1 | -1
  /** Printed with a sign (-0.40, (0.40), 0.40-, +0.30). */
  signed: boolean
  int: string
  frac: string
  conf: number
  /** Characters that OCR read as letters were taken as digits (O → 0, l → 1), or a comma as a point. */
  fixed: boolean
}

const minorOf = (n: Num): number | null => {
  if (n.frac.length > 2) return null
  const value = Number(n.int || '0') * 100 + Number(n.frac.padEnd(2, '0'))
  if (value > MAX_RECEIPT_MINOR) return null
  return n.sign * value
}

const thousandthsOf = (n: Num): number | null => (n.frac.length > 3 ? null : Number(n.int || '0') * 1000 + Number(n.frac.padEnd(3, '0')))

/** A number as printed: "1,770.00", "Rs.120", "-0.40", "(0.40)", "0.40-", "120/-", "39,83". */
export function readNumber(token: string): Omit<Num, 'conf'> | null {
  let t = token.trim()
  let sign: 1 | -1 = 1
  let signed = false
  t = t.replace(/^(?:₹|rs\.?|inr)/i, '').replace(/(?:\/-|\/=|=)$/, '').replace(/\.$/, '')
  if (/^\(.*\)$/.test(t)) {
    sign = -1
    signed = true
    t = t.slice(1, -1)
  }
  if (/^[-−–]/.test(t)) {
    sign = -1
    signed = true
    t = t.slice(1)
  } else if (t.startsWith('+')) {
    signed = true
    t = t.slice(1)
  }
  if (/[-−–]$/.test(t)) {
    sign = -1
    signed = true
    t = t.slice(0, -1)
  }
  t = t.replace(/^(?:₹|rs\.?|inr)/i, '')
  if (!/\d/.test(t)) return null
  let fixed = false
  // O read for 0 and l, I or | for 1, inside something that is otherwise a number.
  if (/[OoIl|]/.test(t)) {
    if (!/^[\dOoIl|.,]+$/.test(t)) return null
    const digits = t.replace(/[^\d]/g, '').length
    const swaps = t.replace(/[^OoIl|]/g, '').length
    if (digits < 2 || swaps > 2) return null
    t = t.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1')
    fixed = true
  }
  if (/^\d{1,3}(?:(?:,\d{2})*,\d{3}|(?:,\d{3})+)(?:\.\d+)?$/.test(t)) t = t.replace(/,/g, '')
  else if (/^\d+,\d{2}$/.test(t)) {
    t = t.replace(',', '.')
    fixed = true
  }
  const m = /^(\d*)(?:\.(\d+))?$/.exec(t)
  if (!m || (m[1] === '' && m[2] === undefined)) return null
  const int = m[1] ?? ''
  const frac = m[2] ?? ''
  if (frac.length > 3 || int.length > 13) return null
  return { raw: token, sign, signed, int: int.replace(/^0+(?=\d)/, ''), frac, fixed }
}

/** "x2", "2x", "×2": a quantity printed with the multiplication sign. */
function qtyMarker(token: string): number | null {
  const m = /^(?:[x×*](\d{1,3})|(\d{1,3})[x×*])$/i.exec(token)
  return m ? Number(m[1] ?? m[2]) : null
}

const SEPARATOR = /^(?:x|×|\*|@|=|:|-|–|−|\/-|rs\.?|₹|inr|amt\.?)$/i

interface Line {
  index: number
  text: string
  /** Lower case, with digits inside words read as letters (T0TAL → total), for matching labels. */
  label: string
  tokens: Tok[]
  head: Tok[]
  tail: Num[]
  /** A quantity printed as "x2" among the numbers. */
  tailQty: number | null
  confidence: number
}

/** Labels glued to their values ("Total:1752.00") are split apart; times (20:41) aren't. */
const unglue = (text: string) => text.replace(/([A-Za-z.)\]])[:](?=\S)/g, '$1: ')

function tokensOf(line: OcrLine): Tok[] {
  const pieces = unglue(line.text).split(/\s+/).filter(Boolean)
  const words = line.words.flatMap((w) => unglue(w.text).split(/\s+/).filter(Boolean).map((text) => ({ text, conf: w.confidence })))
  // Words carry their own confidence where they line up with the text; otherwise the line's.
  if (words.length === pieces.length) return pieces.map((text, i) => ({ text, conf: words[i]!.conf }))
  const byText = new Map<string, number>()
  for (const w of words) byText.set(w.text, Math.min(byText.get(w.text) ?? 100, w.conf))
  return pieces.map((text) => ({ text, conf: byText.get(text) ?? line.confidence }))
}

function readLabel(text: string): string {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((word) => {
      const letters = word.replace(/[^a-z]/g, '').length
      return letters >= 2 && letters >= word.replace(/[^a-z0-9]/g, '').length * 0.6 ? word.replace(/0/g, 'o').replace(/5/g, 's').replace(/1/g, 'l') : word
    })
    .join(' ')
}

function toLine(line: OcrLine, index: number): Line {
  const tokens = tokensOf(line)
  const tail: Num[] = []
  let tailQty: number | null = null
  let leftmost = -1
  let i = tokens.length - 1
  for (; i >= 0; i--) {
    const tok = tokens[i]!
    if (SEPARATOR.test(tok.text)) {
      // "- 177.00": a minus sign printed apart from its number.
      if (/^[-–−]$/.test(tok.text) && leftmost === i + 1 && !tail[0]!.signed) tail[0] = { ...tail[0]!, sign: -1, signed: true }
      continue
    }
    const n = readNumber(tok.text)
    if (n) {
      tail.unshift({ ...n, conf: tok.conf })
      leftmost = i
      continue
    }
    const q = qtyMarker(tok.text)
    if (q !== null && tailQty === null) {
      tailQty = q
      continue
    }
    break
  }
  let head = tokens.slice(0, i + 1)
  while (head.length && SEPARATOR.test(head[head.length - 1]!.text)) head = head.slice(0, -1)
  const headText = head.map((t) => t.text).join(' ')
  return { index, text: tokens.map((t) => t.text).join(' '), label: readLabel(headText), tokens, head, tail, tailQty, confidence: line.confidence }
}

/* ---------- What each line is ---------- */

type Kind =
  | 'info'
  | 'itemHeader'
  | 'subtotal'
  | 'total'
  | 'roundOff'
  | 'tax'
  | 'taxTotal'
  | 'discount'
  | 'discountTotal'
  | 'service_charge'
  | 'delivery_fee'
  | 'packing_fee'
  | 'other_fee'
  | 'payment'
  | 'taxTable'
  | 'item'

const has = (re: RegExp, text: string) => re.test(text)

const INFO =
  /\b(?:gstin|gst\s*(?:no|number|reg)|fssai|ph|phone|tel|mob(?:ile)?|contact|whatsapp|email|www|http|thank|thanks|visit|welcome|cashier|waiter|steward|captain|table|tbl|covers?|pax|kot|guest|customer|cust|time|counter|terminal|till|shift|change|balance\s*returned|you\s*(?:have\s*)?saved|total\s*savings?|savings|no\.?\s*of\s*items|total\s*items?|total\s*qty|e\s*&\s*o\s*e|subject\s*to|jurisdiction|hsn\s*summary|gst\s*summary|tax\s*summary|tax\s*details|gst\s*break\s*up|taxable|token)\b|\b(?:items?|qty|quantity)\s*:|\b(?:bill|invoice|inv|receipt|rcpt|order|ord|txn|ref)\s*(?:(?:no|num|number|id)\b|#)/
const ITEM_HEADER_WORDS = /\b(?:item|items|particulars|description|desc|product|qty|quantity|rate|price|mrp|amount|amt|value|hsn|sac|s\.?\s*no|sl|sr)\b/g
const SUBTOTAL =
  /\b(?:sub\s*-?\s*total|subtotal|sub\s*tot|item\s*total|items?\s*total|total\s*before\s*(?:tax|taxes|gst|discount)|gross\s*(?:amount|amt|total|value|sale|sales)|basic\s*(?:amount|value)|food\s*total|bill\s*total\s*before)\b/
const ROUND_OFF = /\b(?:round(?:ed|ing)?\s*-?\s*off|rounding|round\s*(?:off\s*)?(?:adj|adjustment)|r\.?\s*\/?\s*off)\b/
const DISCOUNT = /\b(?:disc(?:ount)?s?|less|coupon|offer|promo(?:tion)?|cash\s*back|voucher|deduction|loyalty|redeemed|instant\s*off)\b/
const DISCOUNT_TOTAL = /\btotal\s*disc(?:ount)?s?\b/
const TAX = /\b(?:c\s*g\s*s\s*t|s\s*g\s*s\s*t|i\s*g\s*s\s*t|u\s*t?\s*g\s*s\s*t|gst|vat|cess|service\s*tax|taxes|tax)\b/
const TAX_TOTAL = /\b(?:total\s*(?:gst|tax|taxes|vat)|(?:gst|tax)\s*(?:total|amount|amt))\b/
const NOT_TAX = /\b(?:tax\s*invoice|invoice|before\s*tax|taxable|gstin|gst\s*(?:no|number|summary)|incl(?:usive|uding|\.)?\s*(?:of\s*)?(?:all\s*)?(?:gst|tax|taxes))\b/
const SERVICE = /\bservice\s*(?:charges?|chg|chrg|fee)\b|\bs\.?\s*chg\b/
const DELIVERY = /\bdeliver(?:y|ies)\b/
const PACKING = /\b(?:pack(?:ing|aging|ageing|age)|container|parcel)\b/
const OTHER_FEE = /\b(?:platform|convenience|handling|surcharge|small\s*order|late\s*night|rain|tip|tips|gratuity|bag\s*charge|fee|fees)\b/
const PAYMENT =
  /\b(?:cash|card|credit|debit|visa|master\s*card|mastercard|rupay|amex|upi|gpay|g\s*pay|google\s*pay|phonepe|phone\s*pe|paytm|bhim|netbanking|net\s*banking|wallet|tender(?:ed)?|paid|payment\s*(?:mode|method|type)|mode\s*of\s*payment)\b/
const TAX_TABLE_START = /\b(?:gst\s*summary|tax\s*summary|hsn\s*summary|tax\s*details|gst\s*break\s*up|gst\s*%|tax\s*%)/
/** "Prices inclusive of GST", "incl. of all taxes", "IGST @ 12% (incl.)": tax already in the prices. */
const INCLUSIVE =
  /\bincl(?:usive|uding|uded)?\b\.?.{0,30}?\b(?:[cisu]t?gst|gst|tax(?:es)?|vat)\b|\b(?:[cisu]t?gst|gst|tax(?:es)?|vat)\b.{0,20}?\bincl(?:usive|uded)?\b|\bprices?\s*(?:are\s*)?include/

/** How likely a line is the total: 3 grand total / net payable, 2 total amount, 1 plain total. */
function totalRank(label: string): number {
  if (/\b(?:grand\s*total|net\s*payable|total\s*payable|amount\s*payable|net\s*amount\s*payable|total\s*amount\s*payable|bill\s*amount|final\s*(?:amount|total)|total\s*due|amount\s*due|balance\s*due|net\s*to\s*pay|to\s*pay)\b/.test(label)) return 3
  if (/\b(?:net\s*(?:amount|amt|total|bill|value)|total\s*(?:amount|amt|bill|value|inr|rs|rupees)|invoice\s*(?:total|amount|value)|order\s*total|bill\s*total)\b/.test(label)) return 2
  if (/\b(?:total|payable)\b/.test(label)) return 1
  return 0
}

function classify(line: Line, inTaxTable: boolean): Kind | null {
  const { label } = line
  const amountish = line.tail.length > 0
  if (inTaxTable && line.tail.length >= 2 && !has(TAX_TOTAL, label) && totalRank(label) === 0) return 'taxTable'
  if (has(ROUND_OFF, label)) return amountish ? 'roundOff' : 'info'
  if (has(SUBTOTAL, label)) return amountish ? 'subtotal' : 'info'
  if (has(TAX_TOTAL, label) && amountish) return 'taxTotal'
  if (has(INFO, label)) return 'info'
  if (has(PAYMENT, label) && !has(/\b(?:cash\s*memo|card\s*no)\b/, label)) return 'payment'
  if (has(DISCOUNT_TOTAL, label)) return amountish ? 'discountTotal' : 'info'
  if (has(DISCOUNT, label)) return amountish ? 'discount' : 'info'
  if (has(TAX, label) && !has(NOT_TAX, label)) return amountish ? 'tax' : 'info'
  if (has(SERVICE, label)) return amountish ? 'service_charge' : 'info'
  if (has(DELIVERY, label) && amountish) return 'delivery_fee'
  if (has(PACKING, label) && amountish && /\b(?:charges?|fee|fees|chg|cost)\b/.test(label)) return 'packing_fee'
  if (totalRank(label) > 0) return amountish ? 'total' : 'info'
  if (has(OTHER_FEE, label) && amountish && /\b(?:fee|fees|charges?|tip|tips|gratuity|surcharge)\b/.test(label)) return 'other_fee'
  if (!amountish && (label.match(ITEM_HEADER_WORDS)?.length ?? 0) >= 2) return 'itemHeader'
  return null
}

/* ---------- Header fields ---------- */

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
}

const pad2 = (n: number) => String(n).padStart(2, '0')

function realDate(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null
  return `${y}-${pad2(m)}-${pad2(d)}`
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y))

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'
const DAY_MONTH_YEAR = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?[-\s/.,]*${MONTH}\b[-\s/.,']*(\d{4}|\d{2})\b`, 'g')
const MONTH_DAY_YEAR = new RegExp(String.raw`\b${MONTH}\b[-\s/.]*(\d{1,2})(?:st|nd|rd|th)?[,\s]+(\d{4})\b`, 'g')

/** The dates printed on a line: each as YYYY-MM-DD, whether it could be read another way, and the text. */
export function findDates(text: string): { date: string; ambiguous: boolean; raw: string }[] {
  const found: { date: string; ambiguous: boolean; raw: string }[] = []
  const t = text.toLowerCase()
  for (const m of t.matchAll(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g)) {
    const d = realDate(Number(m[1]), Number(m[2]), Number(m[3]))
    if (d) found.push({ date: d, ambiguous: false, raw: m[0] })
  }
  for (const m of t.matchAll(/\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b/g)) {
    const a = Number(m[1])
    const b = Number(m[2])
    const y = fullYear(m[3]!)
    // Indian receipts write the day first. Month first only where day first can't be a date.
    const dayFirst = realDate(y, b, a)
    const monthFirst = realDate(y, a, b)
    if (dayFirst) found.push({ date: dayFirst, ambiguous: monthFirst !== null && a !== b, raw: m[0] })
    else if (monthFirst) found.push({ date: monthFirst, ambiguous: true, raw: m[0] })
  }
  for (const m of t.matchAll(DAY_MONTH_YEAR)) {
    const d = realDate(fullYear(m[3]!), MONTHS[m[2]!.slice(0, 3)] ?? 0, Number(m[1]))
    if (d) found.push({ date: d, ambiguous: false, raw: m[0] })
  }
  for (const m of t.matchAll(MONTH_DAY_YEAR)) {
    const d = realDate(Number(m[3]), MONTHS[m[1]!.slice(0, 3)] ?? 0, Number(m[2]))
    if (d) found.push({ date: d, ambiguous: false, raw: m[0] })
  }
  return found
}

const RECEIPT_NUMBER_LABELS: [RegExp, number][] = [
  [/\b(?:bill|invoice|inv|receipt|rcpt|cash\s*memo|memo)\s*(?:no|num|number|#|id)?\b\.?/i, 3],
  [/\b(?:order|ord)\s*(?:no|num|number|#|id)?\b\.?/i, 2],
  [/\b(?:txn|transaction|ref|reference|voucher|trans)\s*(?:no|num|number|#|id)\b\.?/i, 1],
]

function findReceiptNumber(lines: Line[]): { value: string; conf: number } | null {
  let best: { value: string; conf: number; rank: number } | null = null
  for (const line of lines) {
    for (const [label, rank] of RECEIPT_NUMBER_LABELS) {
      const at = line.text.search(label)
      if (at < 0) continue
      const after = line.text.slice(at).replace(label, '').replace(/^[\s.:#-]+/, '')
      const m = /^([A-Za-z0-9][A-Za-z0-9/_.#-]{0,39})/.exec(after)
      const value = m?.[1]?.replace(/[.\-/]+$/, '')
      if (!value || !/\d/.test(value) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(value)) continue
      const conf = Math.min(...line.tokens.filter((t) => t.text.includes(value)).map((t) => t.conf), line.confidence)
      if (!best || rank > best.rank) best = { value: value.slice(0, MAX_RECEIPT_NUMBER), conf, rank }
    }
  }
  return best && { value: best.value, conf: best.conf }
}

function findPayment(lines: Line[]): { value: string; conf: number } | null {
  const text = lines.map((l) => l.label).join(' ')
  if (!text) return null
  const conf = Math.min(...lines.map((l) => l.confidence))
  const original = lines.map((l) => l.text).join(' ')
  const last4 = /(?:x{2,}|\*{2,}|•{2,}|ending\s*(?:in)?)\s*(\d{4})\b/i.exec(original)?.[1]
  const network = /\b(visa|master\s*card|mastercard|rupay|amex|maestro|diners)\b/i.exec(original)?.[1]
  const app = /\b(g\s*pay|google\s*pay|phone\s*pe|phonepe|paytm|bhim|amazon\s*pay|cred)\b/i.exec(original)?.[1]
  const appName = app && (/g\s*pay|google/i.test(app) ? 'GPay' : /phone/i.test(app) ? 'PhonePe' : /paytm/i.test(app) ? 'Paytm' : /bhim/i.test(app) ? 'BHIM' : /amazon/i.test(app) ? 'Amazon Pay' : 'CRED')
  let value: string | null = null
  if (/\bupi\b/.test(text) || appName) value = appName ? `UPI · ${appName}` : 'UPI'
  else if (/\b(?:card|credit|debit|visa|master\s*card|mastercard|rupay|amex)\b/.test(text)) {
    const brand = network ? network.replace(/\s+/g, '').toUpperCase().replace('MASTERCARD', 'Mastercard').replace('RUPAY', 'RuPay').replace('AMEX', 'Amex') : null
    const detail = [brand, last4 ? `••${last4}` : null].filter(Boolean).join(' ')
    value = detail ? `Card · ${detail}` : 'Card'
  } else if (/\b(?:net\s*banking|netbanking)\b/.test(text)) value = 'Net banking'
  else if (/\bwallet\b/.test(text)) value = 'Wallet'
  else if (/\bcash\b/.test(text)) value = 'Cash'
  return value ? { value: value.slice(0, MAX_PAYMENT_METHOD), conf } : null
}

const ADDRESS = /\b(?:road|rd|street|st|nagar|sector|plot|floor|lane|marg|colony|layout|cross|main|block|phase|near|opp|india|pin|pincode|dist|district|city|state|tower|building|bldg|complex|mall|shop\s*no|no\.)\b|\b\d{6}\b/
const NOT_MERCHANT =
  /^(?:tax\s*invoice|retail\s*invoice|invoice|bill\s*of\s*supply|cash\s*memo|cash\s*bill|receipt|bill|estimate|duplicate|original|copy|customer\s*copy|merchant\s*copy|order\s*summary|order\s*details|welcome|sale|sales|thank\s*you)\b/

function findMerchant(lines: Line[], before: number): { value: string; conf: number; first: boolean } | null {
  let seen = 0
  for (const line of lines.slice(0, Math.min(before, 8))) {
    const text = line.text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9).]+$/g, '').trim()
    const letters = text.replace(/[^A-Za-z]/g, '').length
    seen++
    if (letters < 3 || letters < text.replace(/\s/g, '').length * 0.6) continue
    const lower = readLabel(text)
    if (has(INFO, lower) || has(ADDRESS, lower) || has(NOT_MERCHANT, lower) || findDates(text).length) continue
    return { value: text.slice(0, MAX_MERCHANT), conf: line.confidence, first: seen <= 2 }
  }
  return null
}

function findCurrency(text: string): { code: string; sure: boolean } {
  if (/₹|\brs\.?\s*\d|\brs\b|\binr\b|\bgstin\b|\bc\s*gst\b|\bs\s*gst\b|\bi\s*gst\b|\+91|\bupi\b/i.test(text)) return { code: 'INR', sure: true }
  if (/\baed\b|\bdhs?\b/i.test(text)) return { code: 'AED', sure: true }
  if (/\bsgd\b|\bs\$/i.test(text)) return { code: 'SGD', sure: true }
  if (/€|\beur\b/i.test(text)) return { code: 'EUR', sure: true }
  if (/£|\bgbp\b/i.test(text)) return { code: 'GBP', sure: true }
  if (/\$|\busd\b/i.test(text)) return { code: 'USD', sure: false }
  // Pocky is for India first: rupees unless the receipt says otherwise (and then it's worth a look).
  return { code: 'INR', sure: false }
}

/* ---------- Items ---------- */

const clipName = (text: string, max: number) => text.replace(/\s+/g, ' ').trim().slice(0, max).trim()
const lettersIn = (text: string) => text.replace(/[^A-Za-z]/g, '').length
const lowConf = (...confs: number[]) => confs.some((c) => c < UNSURE_BELOW)

/** Does quantity × price each make the amount (to within a hundredth, as receipts round)? */
function multiplies(qty: Num, unit: Num, amount: number): boolean {
  const q = thousandthsOf(qty)
  const u = minorOf(unit)
  return q !== null && u !== null && q > 0 && Math.abs(q * u - amount * 1000) < 1000
}

const looksLikeQty = (n: Num) => n.sign === 1 && (n.frac.length === 0 || n.frac.length === 3 || (n.frac.length <= 3 && n.int === '')) && (thousandthsOf(n) ?? 0) > 0 && (thousandthsOf(n) ?? 0) <= MAX_QUANTITY * 1000
const looksLikeHsn = (n: Num) => n.frac === '' && n.int.length >= 4 && n.int.length <= 8

interface ColumnOrder {
  qtyFirst: boolean
  hsn: boolean
  serial: boolean
}

function columnOrder(header: Line | undefined): ColumnOrder {
  if (!header) return { qtyFirst: true, hsn: false, serial: false }
  const label = header.label
  const qty = label.search(/\b(?:qty|quantity|qnty|nos)\b/)
  const rate = label.search(/\b(?:rate|price|mrp|unit\s*price|each)\b/)
  return { qtyFirst: qty < 0 || rate < 0 || qty < rate, hsn: /\b(?:hsn|sac)\b/.test(label), serial: /\b(?:s\.?\s*no|sl|sr|#)\b/.test(label) }
}

interface ItemDraft {
  item: ReceiptBillItem
  lines: number[]
}

interface ItemRules {
  order: ColumnOrder
  money: (n: Num) => number | null
  /** Amounts on this receipt are printed with paise (120.00), so a bare integer is a quantity. */
  paise: boolean
}

function readItem(nameToks: Tok[], nums: Num[], tailQty: number | null, { order, money, paise }: ItemRules): ReceiptBillItem | null {
  const amountNum = nums[nums.length - 1]
  if (!amountNum) return null
  const amount = money(amountNum)
  if (amount === null) return null
  let unsure = amountNum.fixed || lowConf(amountNum.conf) || amountNum.sign < 0
  let quantity: number | null = null
  let unit: number | null = null
  let name = [...nameToks]

  // "2 x Masala Chai", "2 Masala Chai": a quantity printed before the name.
  let prefixQty: Num | null = null
  if (name.length >= 2) {
    const first = readNumber(name[0]!.text)
    const second = name[1]!.text
    if (first && looksLikeQty({ ...first, conf: name[0]!.conf }) && (/^[x×*]$/i.test(second) || (!order.serial && nums.length === 1 && first.frac === '' && Number(first.int) <= 99))) {
      prefixQty = { ...first, conf: name[0]!.conf }
      name = name.slice(/^[x×*]$/i.test(second) ? 2 : 1)
    } else if (/^\d{1,3}[x×*]$/i.test(name[0]!.text)) {
      prefixQty = { ...readNumber(name[0]!.text.slice(0, -1))!, conf: name[0]!.conf }
      name = name.slice(1)
    }
  }

  const rest = nums.slice(0, -1)
  const extras: Num[] = []
  if (rest.length === 0) {
    const q = prefixQty ?? (tailQty !== null ? ({ raw: String(tailQty), sign: 1, signed: false, int: String(tailQty), frac: '', conf: 100, fixed: false } as Num) : null)
    if (q) quantity = (thousandthsOf(q) ?? 0) / 1000
  } else if (rest.length === 1) {
    const a = rest[0]!
    if (prefixQty) {
      quantity = thousandthsOf(prefixQty)! / 1000
      unit = money(a)
      if (unit === null || !multiplies(prefixQty, a, amount)) unsure = true
    } else if (a.sign === 1 && a.frac.length === 3 && looksLikeQty(a)) {
      // "Tomato 0.535 21.40": a weight and the amount.
      quantity = thousandthsOf(a)! / 1000
    } else if (a.sign === 1 && a.frac === '' && Number(a.int) >= 1 && Number(a.int) <= (paise ? 99 : 9)) {
      // "Cappuccino 2 360.00": a quantity and the amount.
      quantity = Number(a.int)
    } else {
      // "Coffee 180.00 360.00": the price each and the amount; the quantity is what it takes.
      unit = money(a)
      if (unit !== null && unit > 0 && amount !== unit) {
        const q = (amount * 1000) / unit
        if (Number.isInteger(q) && q > 0 && q <= MAX_QUANTITY * 1000) quantity = q / 1000
        unsure = true
      }
    }
    unsure ||= a.fixed || lowConf(a.conf)
  } else {
    // Three or more numbers: find the quantity and price each that make the amount. Leading
    // numbers that aren't either are an HSN code (dropped), a serial number, or part of the name.
    const candidates = rest.slice(-3)
    let chosen: [Num, Num] | null = null
    for (let i = candidates.length - 2; i >= 0 && !chosen; i--) {
      const x = candidates[i]!
      const y = candidates[i + 1]!
      const [qtyFirst, unitFirst]: [Num, Num][] = [
        [x, y],
        [y, x],
      ]
      const tries = order.qtyFirst ? [qtyFirst!, unitFirst!] : [unitFirst!, qtyFirst!]
      for (const [q, u] of tries) {
        if (looksLikeQty(q) && multiplies(q, u, amount)) {
          chosen = [q, u]
          break
        }
      }
    }
    if (!chosen) {
      const x = rest[rest.length - 2]!
      const y = rest[rest.length - 1]!
      chosen = order.qtyFirst || !looksLikeQty(y) ? [x, y] : [y, x]
      unsure = true
    }
    const [q, u] = chosen
    quantity = looksLikeQty(q) ? thousandthsOf(q)! / 1000 : null
    unit = money(u)
    if (quantity === null || unit === null) unsure = true
    unsure ||= q.fixed || u.fixed || lowConf(q.conf, u.conf)
    for (const n of rest) if (n !== q && n !== u) extras.push(n)
  }

  // Leading extras: HSN codes go; anything else was part of the name.
  for (const n of extras) {
    if (order.hsn && looksLikeHsn(n)) continue
    if (looksLikeHsn(n) && extras.length === 1 && rest.length >= 3) continue
    name.push({ text: n.raw, conf: n.conf })
  }
  // A serial number in front of the name ("1 Paracetamol").
  if (order.serial && name.length >= 2 && /^\d{1,3}\.?$/.test(name[0]!.text)) name = name.slice(1)

  const nameText = clipName(
    name
      .map((t) => t.text)
      .join(' ')
      .replace(/^[|:;.,\-–*•]+|[|:;,\-–*•@=]+$/g, ''),
    MAX_ITEM_NAME,
  )
  if (lettersIn(nameText) < 2 || lowConf(...name.map((t) => t.conf))) unsure = true
  if (quantity !== null && (quantity <= 0 || quantity > MAX_QUANTITY)) {
    quantity = null
    unsure = true
  }
  return { name: nameText, quantity, unit_price_minor: unit, line_total_minor: amount, uncertain: unsure }
}

/* ---------- The receipt ---------- */

export function parseReceipt(ocrLines: OcrLine[], options: { today?: string } = {}): ParsedReceipt {
  const lines = ocrLines.map(toLine).filter((l) => l.text !== '' && !/^[-=_*~.·•\s]+$/.test(l.text))
  const allText = lines.map((l) => l.text).join('\n')
  const uncertain = new Set<HeaderField>()
  const used = new Set<number>()

  // What each line is. After a GST summary heading, rows of numbers are the summary, not items.
  const kinds: (Kind | null)[] = []
  let inTaxTable = false
  for (const line of lines) {
    if (has(TAX_TABLE_START, line.label)) inTaxTable = true
    const kind = classify(line, inTaxTable)
    kinds.push(kind)
    if (inTaxTable && kind && kind !== 'taxTable' && kind !== 'info' && kind !== 'itemHeader' && kind !== 'taxTotal') inTaxTable = false
  }
  const at = (kind: Kind) => kinds.flatMap((k, i) => (k === kind ? [i] : []))

  // Amounts: if most of them are printed with paise, only those count as money.
  const amountLines = lines.filter((l, i) => l.tail.length > 0 && kinds[i] !== 'info' && kinds[i] !== 'taxTable')
  const withPaise = amountLines.filter((l) => l.tail[l.tail.length - 1]!.frac.length === 2).length
  const paise = amountLines.length > 0 && withPaise / amountLines.length >= 0.6
  const money = (n: Num): number | null => {
    if (paise && n.frac.length !== 2) return null
    if (n.frac.length > 2) return null
    if (n.frac === '' && n.int.length >= 6) return null // a PIN code, phone or bill number, not money
    return minorOf(n)
  }
  const amountOf = (line: Line): number | null => {
    const last = line.tail[line.tail.length - 1]
    return last ? money(last) : null
  }

  // Where the items are: after the column headings (or, without any, after the header: the
  // date, bill number, GSTIN…), up to the first subtotal, total or round-off.
  const header = at('itemHeader')[0]
  const summaryKinds: Kind[] = ['subtotal', 'total', 'roundOff', 'taxTotal', 'discountTotal']
  const firstSummary = kinds.findIndex((k, i) => k !== null && summaryKinds.includes(k) && amountOf(lines[i]!) !== null)
  const itemEnd = firstSummary < 0 ? lines.length : firstSummary
  let itemStart = header !== undefined && header < itemEnd ? header + 1 : 0
  if (header === undefined || header >= itemEnd) {
    const firstItemLike = lines.findIndex((l, i) => i < itemEnd && kinds[i] === null && amountOf(l) !== null && lettersIn(l.head.map((t) => t.text).join(' ')) >= 2)
    for (let i = 0; i < (firstItemLike < 0 ? itemEnd : firstItemLike); i++) {
      const l = lines[i]!
      if (kinds[i] === 'info' || findDates(l.text).length || RECEIPT_NUMBER_LABELS.some(([re]) => re.test(l.text))) itemStart = i + 1
    }
  }
  const order = columnOrder(header !== undefined ? lines[header] : undefined)

  // Serial numbers: lines in the item area starting 1, 2, 3…
  const leading = lines.slice(itemStart, itemEnd).map((l) => (l.head[0] && /^\d{1,3}\.?$/.test(l.head[0].text) ? Number(l.head[0].text.replace('.', '')) : null))
  const numbered = leading.filter((n) => n !== null) as number[]
  if (numbered.length >= 2 && numbered.every((n, i) => n === i + 1)) order.serial = true

  const rules: ItemRules = { order, money, paise }
  const items: ItemDraft[] = []
  for (let i = itemStart; i < itemEnd; i++) {
    const line = lines[i]!
    if (kinds[i] !== null || used.has(i) || amountOf(line) === null) continue
    if (lettersIn(line.head.map((t) => t.text).join(' ')) < 2) {
      // "  2 x 180.00   360.00" under its name on the line above.
      const above = lines[i - 1]
      if (above && i - 1 >= itemStart && kinds[i - 1] === null && !used.has(i - 1) && amountOf(above) === null && lettersIn(above.text) >= 2) {
        const item = readItem([...above.tokens, ...line.head], line.tail, line.tailQty, rules)
        if (item) {
          items.push({ item: { ...item, uncertain: item.uncertain || lowConf(above.confidence) }, lines: [i - 1, i] })
          used.add(i - 1)
          used.add(i)
        }
      }
      continue
    }
    const item = readItem(line.head, line.tail, line.tailQty, rules)
    if (item) {
      items.push({ item, lines: [i] })
      used.add(i)
    }
  }

  // Taxes, charges and discounts, in the order printed, up to the total.
  const totals = at('total').filter((i) => amountOf(lines[i]!) !== null && i >= itemStart)
  let totalIndex: number | null = null
  for (const i of totals) {
    if (totalIndex === null || totalRank(lines[i]!.label) >= totalRank(lines[totalIndex]!.label)) totalIndex = i
  }
  const lastChargeLine = totalIndex ?? (at('payment')[0] ?? lines.length)
  const inclusiveWording = INCLUSIVE.test(allText.toLowerCase())

  const charges: ReceiptBillCharge[] = []
  const chargeKinds: Kind[] = ['tax', 'discount', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee']
  const chargeLines = kinds.flatMap((k, i) => (k !== null && chargeKinds.includes(k) && i >= itemStart && i < lastChargeLine ? [i] : []))
  for (const i of chargeLines) {
    const line = lines[i]!
    const kind = kinds[i] as Exclude<ChargeKind, 'tax'> | 'tax'
    const last = line.tail[line.tail.length - 1]!
    const minor = money(last)
    if (minor === null) continue
    const label = clipName(
      line.head
        .map((t) => t.text)
        .join(' ')
        .replace(/^less\s*:?\s*/i, '')
        .replace(/[:\-–=]+$/, ''),
      MAX_CHARGE_LABEL,
    )
    const included = kind === 'tax' && INCLUSIVE.test(line.label)
    charges.push({
      kind,
      label,
      amount_minor: Math.abs(minor),
      included,
      // A tax or fee printed negative is odd; a discount printed negative is how it's usually printed.
      uncertain: last.fixed || lowConf(last.conf, ...line.head.map((t) => t.conf)) || (kind !== 'discount' && minor < 0),
    })
    used.add(i)
  }
  // "Total discount" only when no discounts are listed one by one; "Total GST" likewise for taxes.
  for (const [kind, of] of [
    ['discountTotal', 'discount'],
    ['taxTotal', 'tax'],
  ] as const) {
    if (charges.some((c) => c.kind === of)) continue
    const i = at(kind).find((j) => j >= itemStart && amountOf(lines[j]!) !== null)
    if (i === undefined) continue
    const line = lines[i]!
    const last = line.tail[line.tail.length - 1]!
    // A tax total after the bill's total is a summary of tax already in the prices.
    const afterTotal = totalIndex !== null && i > totalIndex
    if (afterTotal && !(of === 'tax' && inclusiveWording)) continue
    charges.push({
      kind: of,
      label: clipName(line.head.map((t) => t.text).join(' ').replace(/[:\-–=]+$/, ''), MAX_CHARGE_LABEL),
      amount_minor: Math.abs(money(last)!),
      included: of === 'tax' && (afterTotal || INCLUSIVE.test(line.label) || inclusiveWording),
      uncertain: last.fixed || lowConf(last.conf),
    })
    used.add(i)
  }
  if (inclusiveWording) for (const c of charges) if (c.kind === 'tax') c.included = true

  // Subtotal: the first one printed after the items.
  const subtotalIndex = at('subtotal').find((i) => i >= itemStart && amountOf(lines[i]!) !== null)
  const subtotalNum = subtotalIndex !== undefined ? lines[subtotalIndex]!.tail[lines[subtotalIndex]!.tail.length - 1]! : null
  let subtotal_minor = subtotalNum ? money(subtotalNum) : null
  if (subtotalNum && (subtotalNum.fixed || lowConf(subtotalNum.conf))) uncertain.add('subtotal')
  if (subtotal_minor !== null && subtotal_minor < 0) {
    subtotal_minor = Math.abs(subtotal_minor)
    uncertain.add('subtotal')
  }

  // Round-off, signed as printed.
  const roundIndex = at('roundOff').find((i) => i >= itemStart && amountOf(lines[i]!) !== null)
  const roundNum = roundIndex !== undefined ? lines[roundIndex]!.tail[lines[roundIndex]!.tail.length - 1]! : null
  let round_off_minor = roundNum ? money(roundNum) : null
  if (roundNum && (roundNum.fixed || lowConf(roundNum.conf))) uncertain.add('round_off')

  // Total: the likeliest line; failing that, the largest amount below the items (and say so).
  let total_minor: number | null = null
  if (totalIndex !== null) {
    const n = lines[totalIndex]!.tail[lines[totalIndex]!.tail.length - 1]!
    total_minor = money(n)
    if (n.fixed || lowConf(n.conf) || n.sign < 0) uncertain.add('total')
    if (total_minor !== null) total_minor = Math.abs(total_minor)
  } else {
    const lastItemLine = items.length ? Math.max(...items.flatMap((d) => d.lines)) : -1
    const from = Math.min(itemEnd, lastItemLine + 1)
    const below = lines.filter((_, i) => i >= from && !used.has(i) && kinds[i] !== 'payment' && kinds[i] !== 'info' && kinds[i] !== 'taxTable')
    const amounts = below.map(amountOf).filter((a): a is number => a !== null && a > 0)
    if (amounts.length) {
      total_minor = Math.max(...amounts)
      uncertain.add('total')
    }
  }

  // Readings the arithmetic can settle between (marked, never changed): a round-off printed
  // without a sign, and taxes that are already in the prices.
  const itemList = items.slice(0, MAX_RECEIPT_ITEMS).map((d) => d.item)
  const chargeList = charges.slice(0, MAX_RECEIPT_CHARGES)
  const allLines = itemList.length > 0 && itemList.every((i) => i.line_total_minor !== null)
  const base = subtotal_minor ?? (allLines ? itemList.reduce((s, i) => s + (i.line_total_minor ?? 0), 0) : null)
  if (base !== null && total_minor !== null && chargeList.every((c) => c.amount_minor !== null)) {
    const sum = (kind: (c: ReceiptBillCharge) => boolean) => chargeList.filter(kind).reduce((s, c) => s + (c.amount_minor ?? 0), 0)
    const discounts = sum((c) => c.kind === 'discount')
    const fees = sum((c) => c.kind !== 'discount' && c.kind !== 'tax')
    const taxes = sum((c) => c.kind === 'tax' && !c.included)
    const adds = (taxesIn: boolean, round: number) => base + fees + (taxesIn ? taxes : 0) - discounts + round === total_minor
    const round = round_off_minor ?? 0
    if (roundNum && !roundNum.signed && round_off_minor !== null && !adds(true, round) && adds(true, -round)) {
      round_off_minor = -round_off_minor
      uncertain.add('round_off')
    } else if (taxes > 0 && !adds(true, round) && adds(false, round)) {
      for (const c of chargeList) {
        if (c.kind === 'tax' && !c.included) {
          c.included = true
          c.uncertain = true
        }
      }
    } else if (roundNum && !roundNum.signed && round_off_minor !== null && taxes > 0 && !adds(true, round) && adds(false, -round)) {
      round_off_minor = -round_off_minor
      uncertain.add('round_off')
      for (const c of chargeList) {
        if (c.kind === 'tax' && !c.included) {
          c.included = true
          c.uncertain = true
        }
      }
    }
  }

  // Header fields.
  const firstBody = Math.min(itemStart > 0 ? itemStart : itemEnd, header ?? lines.length)
  const merchant = findMerchant(lines, Math.max(firstBody, 1))
  if (merchant && (lowConf(merchant.conf) || !merchant.first)) uncertain.add('merchant')

  const dateLines = [...lines].sort((a, b) => Number(/\b(?:date|dt|dated)\b/i.test(b.text)) - Number(/\b(?:date|dt|dated)\b/i.test(a.text)))
  let date: string | null = null
  for (const line of dateLines) {
    const found = findDates(line.text)[0]
    if (!found) continue
    date = found.date
    const today = options.today
    // The confidence of the date's own words, not the whole line's.
    const words = line.tokens.filter((t) => /\d/.test(t.text) && found.raw.includes(t.text.toLowerCase().replace(/^[^\da-z]+|[^\da-z]+$/g, '')))
    const conf = words.length ? Math.min(...words.map((t) => t.conf)) : line.confidence
    if ((found.ambiguous && findCurrency(allText).code !== 'INR') || lowConf(conf) || (today && date > today) || date < '2000-01-01') uncertain.add('date')
    break
  }

  const number = findReceiptNumber(lines)
  if (number && lowConf(number.conf)) uncertain.add('receipt_number')

  const paymentLines = lines.filter((_, i) => kinds[i] === 'payment' || (i >= itemEnd && has(PAYMENT, lines[i]!.label)))
  const payment = paymentLines.length ? findPayment(paymentLines) : null
  if (payment && lowConf(payment.conf)) uncertain.add('payment_method')

  const currency = findCurrency(allText)
  if (!currency.sure) uncertain.add('currency')

  const usedLines = [...used, ...(totalIndex !== null ? [totalIndex] : []), ...(subtotalIndex !== undefined ? [subtotalIndex] : [])]
  const confidence = usedLines.length ? Math.round(usedLines.reduce((s, i) => s + lines[i]!.confidence, 0) / usedLines.length) : null

  const bill: ReceiptBill = {
    merchant: merchant?.value ?? null,
    date,
    receipt_number: number?.value ?? null,
    payment_method: payment?.value ?? null,
    currency: currency.code,
    items: itemList,
    charges: chargeList,
    subtotal_minor,
    round_off_minor,
    total_minor,
    uncertain_fields: HEADER_FIELDS.filter((f) => uncertain.has(f)),
  }
  // Enough of a bill to be worth reviewing: amounts, and something else that says it's a bill.
  const signs = [
    total_minor !== null && totalIndex !== null,
    subtotal_minor !== null,
    itemList.length >= 2,
    chargeList.length > 0,
    date !== null,
    number !== null,
    payment !== null,
    currency.sure,
  ].filter(Boolean).length
  const usable = (itemList.length > 0 || total_minor !== null) && signs >= 2
  return { bill, usable, confidence }
}
