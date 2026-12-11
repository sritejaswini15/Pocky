/**
 * Receipts: scanning a bill on this device, and checking, correcting and confirming what it says.
 *
 *   1. The photo is read on the device (lib/ocr/scan: Tesseract OCR, then lib/receiptParser's
 *      rules). Nothing is uploaded to be read, and no AI service or API key is involved.
 *   2. createReceipt: the receipt, with the bill as read (or blank, to type in) and how it was read.
 *   3. uploadReceiptPhoto: the photo, only if its owner chose to keep it, to the private bucket.
 *   4. The bill becomes a draft (billToDraft) to edit: what you type is kept as typed.
 *   5. checkBill shows where the numbers don't add up. Nothing is ever changed to make them add
 *      up: a suggested fix ("Use ₹240.00") changes a value only when pressed.
 *   6. saveReceipt saves the draft, or confirms it (save_receipt).
 *
 * Money is an integer number of hundredths of the receipt's currency, as everywhere in Pocky.
 */
import { z } from 'zod'
import {
  CHARGE_KINDS,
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
  type ReceiptExtraction,
  type ReceiptImageType,
} from './receiptBill'
import type { PockyClient } from './supabase'

export { CHARGE_KINDS, HEADER_FIELDS, MAX_RECEIPT_CHARGES, MAX_RECEIPT_ITEMS, MAX_ITEM_NAME, MAX_CHARGE_LABEL, MAX_MERCHANT, MAX_RECEIPT_NUMBER, MAX_PAYMENT_METHOD }
export type { ChargeKind, HeaderField, ReceiptBill, ReceiptBillCharge, ReceiptBillItem, ReceiptExtraction, ReceiptImageType }

export const RECEIPTS_BUCKET = 'receipts'

/* ---------- Statuses ---------- */

export const RECEIPT_STATUSES = ['review', 'confirmed'] as const
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number]

export const RECEIPT_STATUS_LABELS: Record<ReceiptStatus, string> = {
  review: 'To check',
  confirmed: 'Confirmed',
}

export const CHARGE_KIND_LABELS: Record<ChargeKind, string> = {
  tax: 'Tax (GST, VAT…)',
  service_charge: 'Service charge',
  delivery_fee: 'Delivery fee',
  packing_fee: 'Packing fee',
  other_fee: 'Other fee',
  discount: 'Discount',
}

/** "Service charge" for a charge printed without a label. */
export const CHARGE_KIND_NAMES: Record<ChargeKind, string> = {
  tax: 'Tax',
  service_charge: 'Service charge',
  delivery_fee: 'Delivery fee',
  packing_fee: 'Packing fee',
  other_fee: 'Fee',
  discount: 'Discount',
}

export const HEADER_FIELD_LABELS: Record<HeaderField, string> = {
  merchant: 'Merchant',
  date: 'Date',
  receipt_number: 'Receipt number',
  payment_method: 'Paid by',
  currency: 'Currency',
  subtotal: 'Subtotal',
  round_off: 'Round-off',
  total: 'Total',
}

/** Common currencies first; any three-letter code can be typed. */
export const COMMON_CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'THB', 'AUD', 'CAD', 'JPY', 'LKR', 'NPR'] as const

/* ---------- Reading receipts from the database ---------- */

const minor = z.number().int().nullable()
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

const ExtractionSchema = z.object({
  engine: z.string(),
  parser_version: z.number(),
  confidence: z.number().nullable(),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  seconds: z.number(),
  text: z.string(),
})

const ReceiptRowSchema = z.object({
  id: z.string(),
  status: z.enum(RECEIPT_STATUSES),
  image_path: z.string().nullable(),
  image_type: z.enum(IMAGE_TYPES).nullable(),
  extraction: z.unknown().nullable(),
  merchant: z.string().nullable(),
  receipt_date: z.string().nullable(),
  receipt_number: z.string().nullable(),
  payment_method: z.string().nullable(),
  currency: z.string().nullable(),
  subtotal_minor: minor,
  round_off_minor: minor,
  total_minor: minor,
  uncertain_fields: z.array(z.enum(HEADER_FIELDS)),
  confirmed_at: z.string().nullable(),
  created_at: z.string(),
  expense_id: z.string().nullable(),
  // The personal expense it is attached to (Phase 9A).
  personal_expense_id: z.string().nullable(),
  // The expense it was split into, when its owner can still see it (they may have left the group).
  split: z
    .object({ id: z.string(), group_id: z.string(), title: z.string(), group: z.object({ name: z.string() }).nullable() })
    .nullable()
    .optional(),
})

const SUMMARY_COLUMNS = 'id, status, image_path, merchant, receipt_date, currency, total_minor, created_at, expense_id, personal_expense_id'
const RECEIPT_COLUMNS =
  'id, status, image_path, image_type, extraction, merchant, receipt_date, receipt_number, payment_method, currency, ' +
  'subtotal_minor, round_off_minor, total_minor, uncertain_fields, confirmed_at, created_at, expense_id, personal_expense_id, ' +
  'split:expenses(id, group_id, title, group:groups(name))'

const SummaryRowSchema = ReceiptRowSchema.pick({
  id: true,
  status: true,
  image_path: true,
  merchant: true,
  receipt_date: true,
  currency: true,
  total_minor: true,
  created_at: true,
  expense_id: true,
  personal_expense_id: true,
})

const ItemRowSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  name: z.string(),
  quantity: z.coerce.number().nullable(),
  unit_price_minor: minor,
  line_total_minor: minor,
  uncertain: z.boolean(),
})

const ChargeRowSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  kind: z.enum(CHARGE_KINDS),
  label: z.string(),
  amount_minor: minor,
  included: z.boolean(),
  uncertain: z.boolean(),
})

export interface ReceiptPhotoRef {
  path: string
  type: ReceiptImageType
}

export interface Receipt {
  id: string
  status: ReceiptStatus
  /** The photo, if its owner kept it. */
  photo: ReceiptPhotoRef | null
  /** How it was read on the device; null when it was typed in. */
  extraction: ReceiptExtraction | null
  confirmedAt: string | null
  createdAt: string
  bill: ReceiptBill
  /** The ids of the bill's items and charges, in order (new ones every time the receipt is saved). */
  itemIds: string[]
  chargeIds: string[]
  /** The group expense it was split into (Phase 7B): a split receipt can't be changed. */
  expense: ReceiptExpense | null
  /** The personal expense it is attached to (Phase 9A). A receipt is used once: split or attached. */
  personalExpenseId: string | null
}

/** The group expense a receipt became; its details are null when its owner can't see it any more. */
export interface ReceiptExpense {
  id: string
  groupId: string | null
  title: string | null
  groupName: string | null
}

export interface ReceiptSummary {
  id: string
  status: ReceiptStatus
  merchant: string | null
  date: string | null
  currency: string | null
  totalMinor: number | null
  hasPhoto: boolean
  createdAt: string
  /** Split into a group expense. */
  split: boolean
  /** Attached to this personal expense. */
  personalExpenseId: string | null
}

export class ReceiptError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message)
    this.name = 'ReceiptError'
  }
}

const LOAD_ERROR = "We couldn't load your receipts right now."

export async function fetchReceipts(client: PockyClient): Promise<ReceiptSummary[]> {
  const { data, error } = await client.from('receipts').select(SUMMARY_COLUMNS).order('created_at', { ascending: false })
  if (error) throw new ReceiptError(LOAD_ERROR, error.code ?? null)
  return z
    .array(SummaryRowSchema)
    .parse(data)
    .map((r) => ({
      id: r.id,
      status: r.status,
      merchant: r.merchant,
      date: r.receipt_date,
      currency: r.currency,
      totalMinor: r.total_minor,
      hasPhoto: r.image_path !== null,
      createdAt: r.created_at,
      split: r.expense_id !== null,
      personalExpenseId: r.personal_expense_id,
    }))
}

/** One of your receipts with its bill, or null if there is no such receipt (or it isn't yours). */
export async function fetchReceipt(client: PockyClient, id: string): Promise<Receipt | null> {
  const [receipt, items, charges] = await Promise.all([
    client.from('receipts').select(RECEIPT_COLUMNS).eq('id', id).maybeSingle(),
    client.from('receipt_items').select('id, position, name, quantity, unit_price_minor, line_total_minor, uncertain').eq('receipt_id', id).order('position'),
    client.from('receipt_charges').select('id, position, kind, label, amount_minor, included, uncertain').eq('receipt_id', id).order('position'),
  ])
  const error = receipt.error ?? items.error ?? charges.error
  if (error) {
    // Not a receipt id at all: there is no such receipt.
    if (error.code === '22P02') return null
    throw new ReceiptError(LOAD_ERROR, error.code ?? null)
  }
  if (!receipt.data) return null
  const r = ReceiptRowSchema.parse(receipt.data)
  const itemRows = z.array(ItemRowSchema).parse(items.data).sort((a, b) => a.position - b.position)
  const chargeRows = z.array(ChargeRowSchema).parse(charges.data).sort((a, b) => a.position - b.position)
  const extraction = ExtractionSchema.safeParse(r.extraction)
  return {
    id: r.id,
    status: r.status,
    photo: r.image_path && r.image_type ? { path: r.image_path, type: r.image_type } : null,
    extraction: extraction.success ? extraction.data : null,
    confirmedAt: r.confirmed_at,
    createdAt: r.created_at,
    itemIds: itemRows.map((i) => i.id),
    chargeIds: chargeRows.map((c) => c.id),
    expense: r.expense_id
      ? { id: r.expense_id, groupId: r.split?.group_id ?? null, title: r.split?.title ?? null, groupName: r.split?.group?.name ?? null }
      : null,
    personalExpenseId: r.personal_expense_id,
    bill: {
      merchant: r.merchant,
      date: r.receipt_date,
      receipt_number: r.receipt_number,
      payment_method: r.payment_method,
      currency: r.currency,
      items: itemRows.map(({ name, quantity, unit_price_minor, line_total_minor, uncertain }) => ({ name, quantity, unit_price_minor, line_total_minor, uncertain })),
      charges: chargeRows.map(({ kind, label, amount_minor, included, uncertain }) => ({ kind, label, amount_minor, included, uncertain })),
      subtotal_minor: r.subtotal_minor,
      round_off_minor: r.round_off_minor,
      total_minor: r.total_minor,
      uncertain_fields: r.uncertain_fields,
    },
  }
}

/** A link to look at a kept photo, valid for a few minutes (the bucket is private). */
export async function receiptPhotoUrl(client: PockyClient, path: string): Promise<string | null> {
  const { data, error } = await client.storage.from(RECEIPTS_BUCKET).createSignedUrl(path, 10 * 60)
  return error || !data ? null : data.signedUrl
}

/* ---------- Creating a receipt ---------- */

function describeReceiptError(error: { code?: string | null; message?: string | null } | null): ReceiptError {
  const code = error?.code ?? null
  const message = error?.message ?? null
  if (code === 'network') return new ReceiptError("We couldn't reach Pocky. Check your connection and try again.", code)
  if (code === '42501') return new ReceiptError('You can only change your own receipts.', code)
  if (code && message && (code === '22023' || code.startsWith('PKY'))) return new ReceiptError(message, code)
  return new ReceiptError('Something went wrong. Please try again.', code)
}

export interface NewReceipt {
  /** The bill as read on the device, or a blank one to type in. */
  bill: ReceiptBill
  /** How it was read; null when typed in. */
  extraction: ReceiptExtraction | null
  /** The photo to keep with it (uploaded next), or null to keep none. */
  photo: { type: ReceiptImageType; bytes: number } | null
}

/**
 * A new receipt, in review. Returns where its photo goes (null when none is kept). The same
 * request id returns the same receipt, so a retry never makes two.
 */
export async function createReceipt(client: PockyClient, requestId: string, receipt: NewReceipt): Promise<{ id: string; imagePath: string | null }> {
  const { data, error } = await client.rpc('create_receipt', {
    p_request_id: requestId,
    p_bill: receipt.bill as unknown as never,
    p_extraction: receipt.extraction as unknown as never,
    // Null, not left out: PostgREST finds the function by the names of the arguments sent.
    p_photo_type: (receipt.photo?.type ?? null) as string,
    p_photo_bytes: (receipt.photo?.bytes ?? null) as number,
  })
  if (error) throw describeReceiptError(error)
  const parsed = z.object({ id: z.string(), image_path: z.string().nullable() }).safeParse(data)
  if (!parsed.success) throw describeReceiptError(null)
  return { id: parsed.data.id, imagePath: parsed.data.image_path }
}

export type UploadOptions = {
  /** 0 to 1, as the photo goes up. */
  onProgress?: (fraction: number) => void
  signal?: AbortSignal
}

/** PUT with upload progress (XMLHttpRequest; fetch, without progress, where there's none). */
function put(url: string, body: Blob, headers: Record<string, string>, { onProgress, signal }: UploadOptions): Promise<{ status: number; text: string }> {
  if (typeof XMLHttpRequest === 'undefined') {
    onProgress?.(0)
    return fetch(url, { method: 'PUT', body, headers, signal }).then(async (res) => {
      onProgress?.(1)
      return { status: res.status, text: await res.text() }
    })
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', url)
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => resolve({ status: xhr.status, text: xhr.responseText })
    xhr.onerror = () => reject(new ReceiptError("The photo didn't upload. Check your connection and try again.", 'network'))
    xhr.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'))
    if (signal) {
      if (signal.aborted) return reject(new DOMException('Upload cancelled', 'AbortError'))
      signal.addEventListener('abort', () => xhr.abort(), { once: true })
    }
    onProgress?.(0)
    xhr.send(body)
  })
}

/**
 * Uploads the photo of one of your receipts, to the private bucket, through a signed upload URL
 * for that receipt's path alone. Uploading it again after it arrived does nothing.
 */
export async function uploadReceiptPhoto(client: PockyClient, apiKey: string, path: string, photo: Blob, options: UploadOptions = {}): Promise<void> {
  const { data, error } = await client.storage.from(RECEIPTS_BUCKET).createSignedUploadUrl(path)
  if (error || !data) throw new ReceiptError("The photo couldn't be uploaded. Please try again.")
  const res = await put(data.signedUrl, photo, { apikey: apiKey, 'content-type': photo.type, 'x-upsert': 'false', 'cache-control': 'max-age=3600' }, options)
  if (res.status >= 200 && res.status < 300) {
    options.onProgress?.(1)
    return
  }
  const body = (() => {
    try {
      return JSON.parse(res.text) as { statusCode?: string; error?: string; message?: string }
    } catch {
      return null
    }
  })()
  // Already there (an upload retried after its answer was lost).
  if (res.status === 409 || body?.statusCode === '409' || body?.error === 'Duplicate') {
    options.onProgress?.(1)
    return
  }
  if (res.status === 413 || body?.statusCode === '413') throw new ReceiptError('The photo must be smaller than 5 MB.')
  if (body?.statusCode === '415' || /mime type/i.test(body?.message ?? '')) throw new ReceiptError('Use a JPEG, PNG or WebP photo.')
  throw new ReceiptError("The photo couldn't be uploaded. Please try again.")
}

/* ---------- Saving, removing the photo, deleting ---------- */

/** Saves the bill as a draft, or confirms it. Returns the receipt's status. */
export async function saveReceipt(client: PockyClient, id: string, bill: ReceiptBill, confirm: boolean): Promise<ReceiptStatus> {
  const { data, error } = await client.rpc('save_receipt', { p_receipt_id: id, p_bill: bill as unknown as never, p_confirm: confirm })
  if (error) throw describeReceiptError(error)
  return z.enum(RECEIPT_STATUSES).parse(data)
}

/** Deletes a kept photo from storage, then the receipt forgets it. The bill stays. */
export async function removeReceiptPhoto(client: PockyClient, receipt: Pick<Receipt, 'id' | 'photo'>): Promise<void> {
  if (receipt.photo) {
    const removed = await client.storage.from(RECEIPTS_BUCKET).remove([receipt.photo.path])
    if (removed.error) throw new ReceiptError("We couldn't delete the photo. Please try again.")
  }
  const { error } = await client.rpc('remove_receipt_photo', { p_receipt_id: receipt.id })
  if (error) throw describeReceiptError(error)
}

/** Deletes the receipt: its photo first, if it has one (so none is ever left behind), then the receipt. */
export async function deleteReceipt(client: PockyClient, receipt: Pick<Receipt, 'id' | 'photo'>): Promise<void> {
  if (receipt.photo) {
    const removed = await client.storage.from(RECEIPTS_BUCKET).remove([receipt.photo.path])
    if (removed.error) throw new ReceiptError("We couldn't delete the photo. Please try again.")
  }
  const { error } = await client.rpc('delete_receipt', { p_receipt_id: receipt.id })
  if (error) throw describeReceiptError(error)
}

/* ---------- Money ---------- */

/** 12345 → "123.45"; -40 → "-0.40": an amount as typed in a box. */
export function minorToInput(value: number | null): string {
  if (value === null) return ''
  const sign = value < 0 ? '-' : ''
  const abs = Math.abs(value)
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

export type AmountInput = { ok: true; minor: number | null } | { ok: false; reason: 'invalid' | 'precision' | 'negative' | 'range' }

/**
 * An amount as typed: "1,250", "₹ 1250.5", "-0.40". Empty is null. At most two decimal places,
 * converted digit by digit, never through a floating-point number.
 */
export function parseAmount(input: string, { allowNegative = false } = {}): AmountInput {
  const text = input.replace(/[\s,]/g, '').replace(/^(-?)(?:₹|rs\.?|inr|\$|€|£)/i, '$1')
  if (text === '') return { ok: true, minor: null }
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(text)
  if (!match || (match[2] === '' && (match[3] ?? '') === '')) return { ok: false, reason: 'invalid' }
  const negative = match[1] === '-'
  const whole = match[2] ?? ''
  const fraction = match[3] ?? ''
  if (fraction.length > 2) return { ok: false, reason: 'precision' }
  if (whole.replace(/^0+/, '').length > 13) return { ok: false, reason: 'range' }
  const value = Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0'))
  if (value > MAX_RECEIPT_MINOR) return { ok: false, reason: 'range' }
  if (negative && value !== 0 && !allowNegative) return { ok: false, reason: 'negative' }
  return { ok: true, minor: negative ? -value : value }
}

export type QuantityInput = { ok: true; quantity: number | null } | { ok: false }

/** A quantity as typed: "2", "0.535". Empty is null (not printed). More than 0, 3 decimal places. */
export function parseQuantity(input: string): QuantityInput {
  const text = input.replace(/\s/g, '')
  if (text === '') return { ok: true, quantity: null }
  const match = /^(\d*)(?:\.(\d{0,3}))?$/.exec(text)
  if (!match || (match[1] === '' && (match[2] ?? '') === '')) return { ok: false }
  const thousandths = Number(match[1] || '0') * 1000 + Number((match[2] ?? '').padEnd(3, '0'))
  if (thousandths <= 0 || thousandths > MAX_QUANTITY * 1000) return { ok: false }
  return { ok: true, quantity: thousandths / 1000 }
}

/** 0.535 → 535: a quantity in thousandths, exactly. */
export const quantityThousandths = (quantity: number) => Math.round(quantity * 1000)

export function quantityToInput(quantity: number | null): string {
  if (quantity === null) return ''
  const t = quantityThousandths(quantity)
  const fraction = String(t % 1000).padStart(3, '0').replace(/0+$/, '')
  return fraction ? `${Math.trunc(t / 1000)}.${fraction}` : String(Math.trunc(t / 1000))
}

/** "₹1,234.50" in the receipt's currency (or a plain number for a code the browser doesn't know). */
export function formatMinor(value: number, currency: string | null): string {
  const code = currency && /^[A-Z]{3}$/.test(currency) ? currency : 'INR'
  const abs = Math.abs(value)
  // Whole units and hundredths apart: no floating-point arithmetic on money.
  const units = Math.trunc(abs / 100)
  const hundredths = String(abs % 100).padStart(2, '0')
  let text: string
  try {
    const whole = new Intl.NumberFormat('en-IN', { style: 'currency', currency: code, minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(units)
    const lastDigit = whole.search(/\d(?!.*\d)/)
    text = `${whole.slice(0, lastDigit + 1)}.${hundredths}${whole.slice(lastDigit + 1)}`
  } catch {
    text = `${code} ${units}.${hundredths}`
  }
  return value < 0 ? `-${text}` : text
}

/* ---------- The draft: the bill as you edit it ---------- */

export interface ItemDraft {
  key: string
  name: string
  quantity: string
  unitPrice: string
  lineTotal: string
  uncertain: boolean
}

export interface ChargeDraft {
  key: string
  kind: ChargeKind
  label: string
  amount: string
  included: boolean
  uncertain: boolean
}

export interface ReceiptDraft {
  merchant: string
  date: string
  receiptNumber: string
  paymentMethod: string
  currency: string
  items: ItemDraft[]
  /** Taxes, charges and fees, and discounts (kind 'discount'), in the order printed. */
  charges: ChargeDraft[]
  subtotal: string
  roundOff: string
  total: string
  uncertain: HeaderField[]
}

let keyCounter = 0
export const draftKey = () => `k${++keyCounter}`

export function billToDraft(bill: ReceiptBill): ReceiptDraft {
  return {
    merchant: bill.merchant ?? '',
    date: bill.date ?? '',
    receiptNumber: bill.receipt_number ?? '',
    paymentMethod: bill.payment_method ?? '',
    currency: bill.currency ?? '',
    items: bill.items.map((i) => ({
      key: draftKey(),
      name: i.name,
      quantity: quantityToInput(i.quantity),
      unitPrice: minorToInput(i.unit_price_minor),
      lineTotal: minorToInput(i.line_total_minor),
      uncertain: i.uncertain,
    })),
    charges: bill.charges.map((c) => ({
      key: draftKey(),
      kind: c.kind,
      label: c.label,
      amount: minorToInput(c.amount_minor),
      included: c.included,
      uncertain: c.uncertain,
    })),
    subtotal: minorToInput(bill.subtotal_minor),
    roundOff: minorToInput(bill.round_off_minor),
    total: minorToInput(bill.total_minor),
    uncertain: [...bill.uncertain_fields],
  }
}

export const emptyItem = (): ItemDraft => ({ key: draftKey(), name: '', quantity: '', unitPrice: '', lineTotal: '', uncertain: false })
export const emptyCharge = (kind: ChargeKind): ChargeDraft => ({ key: draftKey(), kind, label: '', amount: '', included: false, uncertain: false })

/** A bill typed in from scratch: one empty item, and the currency you'd expect. */
export function blankDraft(currency = 'INR'): ReceiptDraft {
  return {
    merchant: '',
    date: '',
    receiptNumber: '',
    paymentMethod: '',
    currency,
    items: [emptyItem()],
    charges: [],
    subtotal: '',
    roundOff: '',
    total: '',
    uncertain: [],
  }
}

/** Where a draft's value can't be read, keyed like "items.k3.unitPrice", "subtotal". */
export type DraftErrors = Record<string, string>

const AMOUNT_ERRORS: Record<'invalid' | 'precision' | 'negative' | 'range', string> = {
  invalid: 'Enter an amount like 120.50.',
  precision: 'Use at most two decimal places.',
  negative: 'Enter it without a minus sign.',
  range: 'That amount is too large.',
}

/**
 * The draft as a bill to save, or what can't be read in it. Empty boxes are fine (null): a draft
 * can be saved half done. Values are taken exactly as typed.
 */
export function draftToBill(draft: ReceiptDraft): { ok: true; bill: ReceiptBill } | { ok: false; errors: DraftErrors } {
  const errors: DraftErrors = {}
  const amount = (key: string, text: string, allowNegative = false) => {
    const parsed = parseAmount(text, { allowNegative })
    if (!parsed.ok) {
      errors[key] = AMOUNT_ERRORS[parsed.reason]
      return null
    }
    return parsed.minor
  }

  const merchant = draft.merchant.replace(/\s+/g, ' ').trim()
  if (merchant.length > MAX_MERCHANT) errors.merchant = `Keep it to ${MAX_MERCHANT} characters.`
  const receiptNumber = draft.receiptNumber.replace(/\s+/g, ' ').trim()
  if (receiptNumber.length > MAX_RECEIPT_NUMBER) errors.receiptNumber = `Keep it to ${MAX_RECEIPT_NUMBER} characters.`
  const paymentMethod = draft.paymentMethod.replace(/\s+/g, ' ').trim()
  if (paymentMethod.length > MAX_PAYMENT_METHOD) errors.paymentMethod = `Keep it to ${MAX_PAYMENT_METHOD} characters.`
  const date = draft.date.trim()
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) errors.date = 'Pick the date of the receipt.'
  const currency = draft.currency.trim().toUpperCase()
  if (currency && !/^[A-Z]{3}$/.test(currency)) errors.currency = 'Use a three-letter code such as INR.'
  if (draft.items.length > MAX_RECEIPT_ITEMS) errors.items = `A receipt can have up to ${MAX_RECEIPT_ITEMS} items.`
  if (draft.charges.length > MAX_RECEIPT_CHARGES) errors.charges = `A receipt can have up to ${MAX_RECEIPT_CHARGES} taxes, charges and discounts.`

  const items: ReceiptBillItem[] = draft.items.map((i) => {
    const name = i.name.replace(/\s+/g, ' ').trim()
    if (name.length > MAX_ITEM_NAME) errors[`items.${i.key}.name`] = `Keep it to ${MAX_ITEM_NAME} characters.`
    const q = parseQuantity(i.quantity)
    if (!q.ok) errors[`items.${i.key}.quantity`] = 'Enter a quantity like 2 or 0.5.'
    return {
      name,
      quantity: q.ok ? q.quantity : null,
      unit_price_minor: amount(`items.${i.key}.unitPrice`, i.unitPrice, true),
      line_total_minor: amount(`items.${i.key}.lineTotal`, i.lineTotal, true),
      uncertain: i.uncertain,
    }
  })
  const charges: ReceiptBillCharge[] = draft.charges.map((c) => {
    const label = c.label.replace(/\s+/g, ' ').trim()
    if (label.length > MAX_CHARGE_LABEL) errors[`charges.${c.key}.label`] = `Keep it to ${MAX_CHARGE_LABEL} characters.`
    return {
      kind: c.kind,
      label,
      amount_minor: amount(`charges.${c.key}.amount`, c.amount),
      included: c.kind === 'tax' && c.included,
      uncertain: c.uncertain,
    }
  })

  const bill: ReceiptBill = {
    merchant: merchant || null,
    date: date || null,
    receipt_number: receiptNumber || null,
    payment_method: paymentMethod || null,
    currency: currency || null,
    items,
    charges,
    subtotal_minor: amount('subtotal', draft.subtotal),
    round_off_minor: amount('roundOff', draft.roundOff, true),
    total_minor: amount('total', draft.total),
    uncertain_fields: HEADER_FIELDS.filter((f) => draft.uncertain.includes(f)),
  }
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, bill }
}

/**
 * What a bill still needs before it can be confirmed (as save_receipt checks it), keyed like the
 * draft's errors. `bill` is draftToBill(draft).
 */
export function confirmProblems(draft: ReceiptDraft, bill: ReceiptBill, today: string): DraftErrors {
  const problems: DraftErrors = {}
  if (bill.items.length === 0) problems.items = 'Add at least one item.'
  bill.items.forEach((item, i) => {
    const key = draft.items[i]?.key ?? String(i)
    if (!item.name) problems[`items.${key}.name`] = 'Give the item a name.'
    if (item.line_total_minor === null) problems[`items.${key}.lineTotal`] = 'Enter the amount.'
  })
  bill.charges.forEach((charge, i) => {
    if (charge.amount_minor === null) problems[`charges.${draft.charges[i]?.key ?? String(i)}.amount`] = 'Enter the amount.'
  })
  if (!bill.currency) problems.currency = "Pick the receipt's currency."
  if (!bill.date) problems.date = "Enter the receipt's date."
  else if (bill.date < '2000-01-01' || bill.date > today) problems.date = 'The date must be after 2000 and not in the future.'
  if (bill.total_minor === null || bill.total_minor <= 0) problems.total = "Enter the receipt's total."
  return problems
}

/* ---------- Checking the arithmetic ---------- */

export type BillCheck =
  | { kind: 'line'; index: number; quantityThousandths: number; unitPriceMinor: number; expectedMinor: number; foundMinor: number }
  | { kind: 'subtotal'; expectedMinor: number; foundMinor: number }
  | {
      kind: 'total'
      baseMinor: number
      /** Taxes, charges and fees added on top (not ones already in the prices). */
      chargesMinor: number
      discountsMinor: number
      roundOffMinor: number
      expectedMinor: number
      foundMinor: number
    }

/**
 * Where the numbers don't add up:
 *   - quantity × unit price = line total, for each item that has all three (a missing quantity
 *     counts as 1: most receipts only print one when it isn't);
 *   - the items add up to the subtotal;
 *   - subtotal (or the items, without one) + taxes and charges − discounts ± round-off = total.
 * Exact, in hundredths (a line may be off by less than one hundredth: receipts round). Nothing is
 * checked where a value is missing.
 */
export function checkBill(bill: ReceiptBill): BillCheck[] {
  const checks: BillCheck[] = []
  bill.items.forEach((item, index) => {
    if (item.unit_price_minor === null || item.line_total_minor === null) return
    const q = item.quantity === null ? 1000 : quantityThousandths(item.quantity)
    const exactThousandths = q * item.unit_price_minor // the line total × 1000
    if (Math.abs(exactThousandths - item.line_total_minor * 1000) >= 1000) {
      checks.push({
        kind: 'line',
        index,
        quantityThousandths: q,
        unitPriceMinor: item.unit_price_minor,
        expectedMinor: Math.round(exactThousandths / 1000),
        foundMinor: item.line_total_minor,
      })
    }
  })

  const allLines = bill.items.every((i) => i.line_total_minor !== null)
  const itemsMinor = bill.items.reduce((sum, i) => sum + (i.line_total_minor ?? 0), 0)
  if (allLines && bill.items.length > 0 && bill.subtotal_minor !== null && itemsMinor !== bill.subtotal_minor) {
    checks.push({ kind: 'subtotal', expectedMinor: itemsMinor, foundMinor: bill.subtotal_minor })
  }

  const base = bill.subtotal_minor ?? (allLines && bill.items.length > 0 ? itemsMinor : null)
  const allCharges = bill.charges.every((c) => c.amount_minor !== null)
  if (base !== null && allCharges && bill.total_minor !== null) {
    const chargesMinor = bill.charges.filter((c) => c.kind !== 'discount' && !c.included).reduce((s, c) => s + (c.amount_minor ?? 0), 0)
    const discountsMinor = bill.charges.filter((c) => c.kind === 'discount').reduce((s, c) => s + (c.amount_minor ?? 0), 0)
    const roundOffMinor = bill.round_off_minor ?? 0
    const expectedMinor = base + chargesMinor - discountsMinor + roundOffMinor
    if (expectedMinor !== bill.total_minor) {
      checks.push({ kind: 'total', baseMinor: base, chargesMinor, discountsMinor, roundOffMinor, expectedMinor, foundMinor: bill.total_minor })
    }
  }
  return checks
}

const quantityText = (thousandths: number) => quantityToInput(thousandths / 1000)

/** What a check says, in words. */
export function describeCheck(check: BillCheck, bill: Pick<ReceiptBill, 'currency' | 'subtotal_minor'>): string {
  const money = (v: number) => formatMinor(v, bill.currency)
  switch (check.kind) {
    case 'line':
      return `${quantityText(check.quantityThousandths)} × ${money(check.unitPriceMinor)} is ${money(check.expectedMinor)}, but the line says ${money(check.foundMinor)}.`
    case 'subtotal':
      return `The items add up to ${money(check.expectedMinor)}, but the subtotal says ${money(check.foundMinor)}.`
    case 'total': {
      const parts = [`${money(check.baseMinor)} ${bill.subtotal_minor === null ? '(the items)' : '(subtotal)'}`]
      if (check.chargesMinor) parts.push(`+ ${money(check.chargesMinor)} taxes and charges`)
      if (check.discountsMinor) parts.push(`− ${money(check.discountsMinor)} discounts`)
      if (check.roundOffMinor) parts.push(`${check.roundOffMinor < 0 ? '−' : '+'} ${money(Math.abs(check.roundOffMinor))} round-off`)
      return `${parts.join(' ')} is ${money(check.expectedMinor)}, but the total says ${money(check.foundMinor)}.`
    }
  }
}

/** How many values Pocky wasn't sure of and nobody has checked yet. */
export function uncertainCount(draft: ReceiptDraft): number {
  return draft.uncertain.length + draft.items.filter((i) => i.uncertain).length + draft.charges.filter((c) => c.uncertain).length
}

/** What the confirmed bill adds up to, for a summary. */
export function billTotals(bill: ReceiptBill) {
  const itemsMinor = bill.items.reduce((sum, i) => sum + (i.line_total_minor ?? 0), 0)
  const chargesMinor = bill.charges.filter((c) => c.kind !== 'discount' && !c.included).reduce((s, c) => s + (c.amount_minor ?? 0), 0)
  const discountsMinor = bill.charges.filter((c) => c.kind === 'discount').reduce((s, c) => s + (c.amount_minor ?? 0), 0)
  return { itemsMinor, chargesMinor, discountsMinor }
}
