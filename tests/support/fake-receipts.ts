/**
 * TEST-ONLY: an in-memory receipts backend for unit tests. It covers the receipts tables, the
 * create_receipt, save_receipt, remove_receipt_photo and delete_receipt functions, and the private
 * receipts bucket, including uploads through a signed upload URL (a fake XMLHttpRequest, with
 * progress). Receipts are read on the device, so there is no reading here. It must never be
 * imported by app code.
 */
import { vi } from 'vitest'
import type { ReceiptBill, ReceiptExtraction, ReceiptImageType } from '../../src/lib/receiptBill'

type DbError = { code: string; message: string }
type Result = { data: unknown; error: DbError | null }

export type FakeReceiptRow = {
  id: string
  user_id: string
  status: 'review' | 'confirmed'
  creation_request_id: string
  image_path: string | null
  image_type: ReceiptImageType | null
  image_bytes: number | null
  extraction: ReceiptExtraction | null
  merchant: string | null
  receipt_date: string | null
  receipt_number: string | null
  payment_method: string | null
  currency: string | null
  subtotal_minor: number | null
  round_off_minor: number | null
  total_minor: number | null
  uncertain_fields: string[]
  confirmed_at: string | null
  created_at: string
  /** The group expense it was split into (Phase 7B). */
  expense_id: string | null
  /** The personal expense it is attached to (Phase 9A): a receipt is used once. */
  personal_expense_id: string | null
  /** That expense as the receipts query embeds it (split:expenses(id, group_id, title, group:groups(name))). */
  split: { id: string; group_id: string; title: string; group: { name: string } | null } | null
}

type ItemRow = { id: string; receipt_id: string; position: number; name: string; quantity: number | null; unit_price_minor: number | null; line_total_minor: number | null; uncertain: boolean }
type ChargeRow = { id: string; receipt_id: string; position: number; kind: string; label: string; amount_minor: number | null; included: boolean; uncertain: boolean }

/** A bill as read: two teas and a samosa at Chai Point, adding up. */
export const CHAI_POINT: ReceiptBill = {
  merchant: 'Chai Point',
  date: '2026-12-07',
  receipt_number: 'CP-0091',
  payment_method: 'UPI',
  currency: 'INR',
  items: [
    { name: 'Masala chai', quantity: 2, unit_price_minor: 4000, line_total_minor: 8000, uncertain: false },
    { name: 'Samosa', quantity: 1, unit_price_minor: 3000, line_total_minor: 3000, uncertain: false },
  ],
  charges: [{ kind: 'tax', label: 'GST 5%', amount_minor: 550, included: false, uncertain: false }],
  subtotal_minor: 11000,
  round_off_minor: -50,
  total_minor: 11500,
  uncertain_fields: [],
}

/** How Chai Point was read, as the scan page sends it. */
export const CHAI_POINT_EXTRACTION: ReceiptExtraction = {
  engine: 'tesseract.js 7.0.0 · eng 4.0.0_best_int',
  parser_version: 1,
  confidence: 91,
  rotation: 0,
  seconds: 1.4,
  text: 'CHAI POINT\nMasala chai 2 40.00 80.00\nSamosa 1 30.00 30.00\nSubtotal 110.00\nGST 5% 5.50\nRound off -0.50\nTotal 115.00\nPaid by UPI',
}

export const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1])

/** A small JPEG file, as if chosen from the phone's photos. */
export const receiptFile = (name = 'receipt.jpg') => new File([JPEG_BYTES], name, { type: 'image/jpeg' })

let seq = 0
const fakeId = () => `00000000-0000-4000-8000-7${String(++seq).padStart(11, '0')}`
const EXT: Record<ReceiptImageType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

export function createFakeReceipts(me: { id: string }) {
  let onDeleted: ((receiptId: string, personalExpenseId: string) => void) | null = null
  const receipts: FakeReceiptRow[] = []
  const items: ItemRow[] = []
  const charges: ChargeRow[] = []
  const photos = new Map<string, Uint8Array>()
  const failures = new Map<string, DbError>()
  const holds = new Map<string, Promise<void>>()
  const calls: { fn: string; args: Record<string, unknown> }[] = []
  const uploads: { path: string; headers: Record<string, string>; bytes: number }[] = []

  const now = () => new Date().toISOString()
  const find = (id: unknown) => receipts.find((r) => r.id === id)
  const fail = (code: string, message: string): Result => ({ data: null, error: { code, message } })

  function writeBill(r: FakeReceiptRow, bill: ReceiptBill) {
    r.merchant = bill.merchant
    r.receipt_date = bill.date
    r.receipt_number = bill.receipt_number
    r.payment_method = bill.payment_method
    r.currency = bill.currency
    r.subtotal_minor = bill.subtotal_minor
    r.round_off_minor = bill.round_off_minor
    r.total_minor = bill.total_minor
    r.uncertain_fields = [...bill.uncertain_fields]
    for (const list of [items, charges]) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.receipt_id === r.id) list.splice(i, 1)
    }
    // New ids every save, like the database (it deletes the lines and inserts them again).
    bill.items.forEach((item, i) => items.push({ id: fakeId(), receipt_id: r.id, position: i + 1, ...item }))
    bill.charges.forEach((charge, i) => charges.push({ id: fakeId(), receipt_id: r.id, position: i + 1, ...charge }))
  }

  /** What save_receipt asks for before confirming (the same messages as the database). */
  function confirmProblem(r: FakeReceiptRow): string | null {
    const mine = items.filter((i) => i.receipt_id === r.id)
    if (mine.length === 0) return 'Add at least one item before confirming.'
    if (mine.some((i) => !i.name)) return 'Give every item a name before confirming.'
    if (mine.some((i) => i.line_total_minor === null)) return 'Give every item an amount before confirming.'
    if (charges.some((c) => c.receipt_id === r.id && c.amount_minor === null)) return 'Give every tax, charge and discount an amount before confirming.'
    if (!r.currency) return "Pick the receipt's currency before confirming."
    if (!r.receipt_date || r.receipt_date > now().slice(0, 10)) return "Enter the receipt's date (not in the future) before confirming."
    if (r.total_minor === null || r.total_minor <= 0) return "Enter the receipt's total before confirming."
    return null
  }

  const handlers: Record<string, (args: Record<string, unknown>) => Result> = {
    create_receipt(args) {
      const existing = receipts.find((r) => r.creation_request_id === args.p_request_id)
      if (existing) return { data: { id: existing.id, image_path: existing.image_path }, error: null }
      const type = (args.p_photo_type ?? null) as ReceiptImageType | null
      const bytes = (args.p_photo_bytes ?? null) as number | null
      if ((type === null) !== (bytes === null)) return fail('22023', "Send both the photo's type and its size, or neither.")
      if (type !== null && !(type in EXT)) return fail('22023', 'Use a JPEG, PNG or WebP photo.')
      if (bytes !== null && bytes > 5 * 1024 * 1024) return fail('22023', 'The photo must be smaller than 5 MB.')
      const id = fakeId()
      const row = seedRow({
        id,
        creation_request_id: String(args.p_request_id),
        image_path: type ? `${me.id}/${id}.${EXT[type]}` : null,
        image_type: type,
        image_bytes: bytes,
        extraction: (args.p_extraction ?? null) as ReceiptExtraction | null,
      })
      writeBill(row, args.p_bill as ReceiptBill)
      return { data: { id: row.id, image_path: row.image_path }, error: null }
    },
    save_receipt(args) {
      const r = find(args.p_receipt_id)
      if (!r || r.user_id !== me.id) return fail('42501', 'You can only change your own receipts.')
      if (r.expense_id) return fail('PKY28', "This receipt has been split into a group expense, so it can't be changed.")
      const before = structuredClone({ r, items, charges })
      writeBill(r, args.p_bill as ReceiptBill)
      if (args.p_confirm) {
        const problem = confirmProblem(r)
        if (problem) {
          Object.assign(r, before.r)
          items.splice(0, items.length, ...before.items)
          charges.splice(0, charges.length, ...before.charges)
          return fail('PKY29', problem)
        }
        r.status = 'confirmed'
        r.confirmed_at = now()
      } else {
        r.status = 'review'
        r.confirmed_at = null
      }
      return { data: r.status, error: null }
    },
    remove_receipt_photo(args) {
      const r = find(args.p_receipt_id)
      if (!r || r.user_id !== me.id) return fail('42501', 'You can only change your own receipts.')
      if (r.image_path && photos.has(r.image_path)) return fail('PKY28', 'The photo is still stored. Delete it first.')
      Object.assign(r, { image_path: null, image_type: null, image_bytes: null })
      return { data: null, error: null }
    },
    delete_receipt(args) {
      const r = find(args.p_receipt_id)
      if (r && r.user_id !== me.id) return fail('42501', 'You can only delete your own receipts.')
      if (r?.image_path && photos.has(r.image_path)) return fail('PKY28', "The receipt's photo is still stored. Delete it first.")
      if (r) {
        receipts.splice(receipts.indexOf(r), 1)
        if (r.personal_expense_id) onDeleted?.(r.id, r.personal_expense_id)
        for (const list of [items, charges]) {
          for (let i = list.length - 1; i >= 0; i--) if (list[i]!.receipt_id === r.id) list.splice(i, 1)
        }
      }
      return { data: null, error: null }
    },
  }

  function seedRow(patch: Partial<FakeReceiptRow> = {}): FakeReceiptRow {
    const row: FakeReceiptRow = {
      id: patch.id ?? fakeId(),
      user_id: me.id,
      status: 'review',
      creation_request_id: fakeId(),
      image_path: null,
      image_type: null,
      image_bytes: null,
      expense_id: null,
      personal_expense_id: null,
      split: null,
      extraction: null,
      merchant: null,
      receipt_date: null,
      receipt_number: null,
      payment_method: null,
      currency: null,
      subtotal_minor: null,
      round_off_minor: null,
      total_minor: null,
      uncertain_fields: [],
      confirmed_at: null,
      created_at: now(),
      ...patch,
    }
    receipts.push(row)
    return row
  }

  /** A thenable query on one of the receipts tables: select, eq, order, maybeSingle. */
  function table(name: 'receipts' | 'receipt_items' | 'receipt_charges') {
    const filters: [string, unknown][] = []
    let ordering: { column: string; ascending: boolean } | null = null
    const rowsOf = (): Record<string, unknown>[] => {
      if (name === 'receipts') return receipts.filter((r) => r.user_id === me.id)
      const mine = new Set(receipts.filter((r) => r.user_id === me.id).map((r) => r.id))
      return (name === 'receipt_items' ? items : charges).filter((row) => mine.has(row.receipt_id))
    }
    const run = (): Result => {
      const failure = failures.get(name)
      if (failure) {
        failures.delete(name)
        return { data: null, error: failure }
      }
      const idFilter = filters.find(([k]) => k === 'id' || k === 'receipt_id')
      if (idFilter && !/^[0-9a-f-]{36}$/i.test(String(idFilter[1]))) return fail('22P02', 'invalid input syntax for type uuid')
      let rows = rowsOf().filter((row) => filters.every(([k, v]) => row[k] === v))
      if (ordering) {
        const { column, ascending } = ordering
        rows = [...rows].sort((a, b) => (String(a[column]) < String(b[column]) ? -1 : String(a[column]) > String(b[column]) ? 1 : 0) * (ascending ? 1 : -1))
      }
      return { data: structuredClone(rows), error: null }
    }
    const later = () => (holds.get(name) ?? Promise.resolve()).then(run)
    const builder = {
      select: () => builder,
      eq(column: string, value: unknown) {
        filters.push([column, value])
        return builder
      },
      order(column: string, options: { ascending?: boolean } = {}) {
        ordering = { column, ascending: options.ascending ?? true }
        return builder
      },
      abortSignal: () => builder,
      maybeSingle: () => later().then((r) => (r.error ? r : { data: (r.data as unknown[])[0] ?? null, error: null })),
      then<A, B>(resolve: (r: Result) => A, reject?: (e: unknown) => B) {
        return later().then(resolve, reject)
      },
    }
    return builder
  }

  async function rpc(fn: string, args: Record<string, unknown> = {}): Promise<Result> {
    calls.push({ fn, args: structuredClone(args) })
    const hold = holds.get(fn)
    if (hold) {
      holds.delete(fn)
      await hold
    }
    const failure = failures.get(fn)
    if (failure) {
      failures.delete(fn)
      return { data: null, error: failure }
    }
    return handlers[fn]!(args)
  }

/* ---------- Storage: the private receipts bucket ---------- */

  const UPLOAD_BASE = 'https://storage.test/upload/'
  let uploadHold: Promise<void> | null = null

  const bucket = {
    createSignedUploadUrl: vi.fn(async (path: string) => {
      const failure = failures.get('createSignedUploadUrl')
      if (failure) {
        failures.delete('createSignedUploadUrl')
        return { data: null, error: failure }
      }
      return { data: { signedUrl: `${UPLOAD_BASE}${encodeURIComponent(path)}?token=t`, token: 't', path }, error: null }
    }),
    createSignedUrl: vi.fn(async (path: string) =>
      photos.has(path) ? { data: { signedUrl: `https://storage.test/photo/${encodeURIComponent(path)}` }, error: null } : { data: null, error: { message: 'Object not found' } },
    ),
    remove: vi.fn(async (paths: string[]) => {
      const failure = failures.get('remove')
      if (failure) {
        failures.delete('remove')
        return { data: null, error: failure }
      }
      for (const p of paths) photos.delete(p)
      return { data: paths.map((name) => ({ name })), error: null }
    }),
  }
  const storage = { from: vi.fn(() => bucket) }

  /** The upload's answer: 200, 409 if the photo is already there, 403 where no receipt of yours has that path. */
  function receiveUpload(path: string, bytes: Uint8Array): { status: number; text: string } {
    const r = receipts.find((x) => x.image_path === path && x.user_id === me.id)
    if (photos.has(path)) return { status: 400, text: JSON.stringify({ statusCode: '409', error: 'Duplicate', message: 'The resource already exists' }) }
    if (!r) return { status: 400, text: JSON.stringify({ statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' }) }
    photos.set(path, bytes)
    return { status: 200, text: JSON.stringify({ Key: `receipts/${path}` }) }
  }

  /** XMLHttpRequest as uploadReceiptPhoto uses it: PUT to a signed upload URL, with progress. */
  class FakeXHR {
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    status = 0
    responseText = ''
    private url = ''
    private headers: Record<string, string> = {}
    private aborted = false
    open(_method: string, url: string) {
      this.url = url
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = value
    }
    abort() {
      this.aborted = true
      this.onabort?.()
    }
    send(body: Blob) {
      void (async () => {
        const bytes = await blobBytes(body)
        const total = bytes.length
        this.upload.onprogress?.({ lengthComputable: true, loaded: Math.floor(total / 2), total })
        if (uploadHold) await uploadHold
        if (this.aborted) return
        const failure = failures.get('upload')
        if (failure) {
          failures.delete('upload')
          if (failure.code === 'network') return this.onerror?.()
          this.status = 400
          this.responseText = JSON.stringify({ statusCode: failure.code, error: failure.message, message: failure.message })
          return this.onload?.()
        }
        this.upload.onprogress?.({ lengthComputable: true, loaded: total, total })
        const path = decodeURIComponent(this.url.slice(UPLOAD_BASE.length).split('?')[0]!)
        uploads.push({ path, headers: { ...this.headers }, bytes: total })
        const answer = receiveUpload(path, bytes)
        this.status = answer.status
        this.responseText = answer.text
        this.onload?.()
      })()
    }
  }

  return {
    table,
    rpc,
    storage,
    /** Called when a receipt attached to a personal expense is deleted (the expense loses it). */
    onDelete(handler: (receiptId: string, personalExpenseId: string) => void) {
      onDeleted = handler
    },
    bucket,
    handles: (fn: string) => fn in handlers,
    /** Routes uploads through the fake XMLHttpRequest (unstubbed after each test). */
    stubUploads() {
      vi.stubGlobal('XMLHttpRequest', FakeXHR)
    },
    /** Uploads stop half way until release() is called. */
    holdUploads() {
      let release!: () => void
      uploadHold = new Promise<void>((r) => (release = r))
      return () => {
        uploadHold = null
        release()
      }
    },
    /** A receipt as the database has it, with its bill (and a stored photo, unless photo: false). */
    seed(patch: Partial<FakeReceiptRow> = {}, { bill, photo = true }: { bill?: ReceiptBill; photo?: boolean } = {}) {
      const id = patch.id ?? fakeId()
      const row = seedRow({
        id,
        ...(photo ? { image_path: `${me.id}/${id}.jpg`, image_type: 'image/jpeg' as const, image_bytes: JPEG_BYTES.length } : {}),
        ...patch,
      })
      if (bill) {
        const status = row.status
        writeBill(row, bill)
        row.status = status
      }
      if (photo && row.image_path) photos.set(row.image_path, JPEG_BYTES)
      return row
    },
    /** The next call to fn (an rpc, a table, 'upload', 'remove', 'createSignedUploadUrl') fails. */
    failNext(fn: string, error: DbError) {
      failures.set(fn, error)
    },
    /** The next call to fn waits until release() is called. */
    hold(fn: string) {
      let release!: () => void
      holds.set(fn, new Promise<void>((r) => (release = r)))
      return () => release()
    },
    get receipts() {
      return receipts
    },
    itemsOf: (id: string) => items.filter((i) => i.receipt_id === id).sort((a, b) => a.position - b.position),
    chargesOf: (id: string) => charges.filter((c) => c.receipt_id === id).sort((a, b) => a.position - b.position),
    photos,
    uploads,
    calls,
  }
}

export type FakeReceipts = ReturnType<typeof createFakeReceipts>
