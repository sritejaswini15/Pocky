/**
 * The shape of a receipt's bill, as the database stores it (create_receipt's and save_receipt's
 * p_bill) and as the app edits it. Amounts are integer hundredths of the receipt's currency (paise
 * for rupees); quantities have up to three decimal places (0.535 kg).
 */

export const CHARGE_KINDS = ['tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount'] as const
export type ChargeKind = (typeof CHARGE_KINDS)[number]

/** The bill's own values that can be marked "Check this" (items and charges carry their own flag). */
export const HEADER_FIELDS = ['merchant', 'date', 'receipt_number', 'payment_method', 'currency', 'subtotal', 'round_off', 'total'] as const
export type HeaderField = (typeof HEADER_FIELDS)[number]

export const MAX_RECEIPT_ITEMS = 300
export const MAX_RECEIPT_CHARGES = 40
export const MAX_ITEM_NAME = 120
export const MAX_CHARGE_LABEL = 60
export const MAX_MERCHANT = 120
export const MAX_RECEIPT_NUMBER = 40
export const MAX_PAYMENT_METHOD = 40
/** ₹10,00,00,000 in paise: the largest amount Pocky takes anywhere. */
export const MAX_RECEIPT_MINOR = 10_000_000_000
export const MAX_QUANTITY = 100_000
/** A photo kept with a receipt (the receipts bucket's limit). */
export const MAX_RECEIPT_IMAGE_BYTES = 5 * 1024 * 1024

export type ReceiptImageType = 'image/jpeg' | 'image/png' | 'image/webp'

/** A line of the bill. */
export interface ReceiptBillItem {
  name: string
  quantity: number | null
  unit_price_minor: number | null
  line_total_minor: number | null
  uncertain: boolean
}

/** A tax, charge, fee or discount. A tax that is `included` is already in the prices. */
export interface ReceiptBillCharge {
  kind: ChargeKind
  label: string
  amount_minor: number | null
  included: boolean
  uncertain: boolean
}

export interface ReceiptBill {
  merchant: string | null
  date: string | null
  receipt_number: string | null
  payment_method: string | null
  currency: string | null
  items: ReceiptBillItem[]
  charges: ReceiptBillCharge[]
  subtotal_minor: number | null
  round_off_minor: number | null
  total_minor: number | null
  uncertain_fields: HeaderField[]
}

/** A bill with nothing on it yet. */
export function emptyBill(currency: string | null = 'INR'): ReceiptBill {
  return {
    merchant: null,
    date: null,
    receipt_number: null,
    payment_method: null,
    currency,
    items: [],
    charges: [],
    subtotal_minor: null,
    round_off_minor: null,
    total_minor: null,
    uncertain_fields: [],
  }
}

/** The most of what OCR read that is kept with a receipt. */
export const MAX_EXTRACTION_TEXT = 20_000

/**
 * How a receipt was read, kept with it: what read it (on the device), how sure it was, which way
 * up the photo was read, and the text it read, so its owner can compare the bill with it.
 */
export interface ReceiptExtraction {
  /** "tesseract.js 7.0.0 · eng 4.0.0_best_int" */
  engine: string
  parser_version: number
  /** Tesseract's confidence in the page, 0–100. */
  confidence: number | null
  /** Clockwise, in degrees. */
  rotation: 0 | 90 | 180 | 270
  /** Seconds the reading took on the device. */
  seconds: number
  text: string
}
