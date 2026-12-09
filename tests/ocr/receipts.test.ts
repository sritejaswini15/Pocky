/**
 * Real OCR on the receipt photos in tests/fixtures/receipts (made by
 * scripts/make-receipt-fixtures.mjs): Tesseract as the browser runs it, the same settings, the same
 * model, here in Node, from node_modules. Nothing is fetched from the network.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { createWorker, type OEM, type Worker, type WorkerParams } from 'tesseract.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { readsWell, readUpright } from '../../src/lib/ocr/orient'
import { OCR_ENGINE_MODE, OCR_LANGUAGE, OCR_OUTPUT, OCR_PARAMETERS, OCR_RECOGNIZE_OPTIONS } from '../../src/lib/ocr/settings'
import { toOcrPage, type OcrPage, type Rotation } from '../../src/lib/ocr/types'
import { parseReceipt } from '../../src/lib/receiptParser'
import { checkBill } from '../../src/lib/receipts'
import { decodePng, encodePng, rotate } from '../support/png'

const FIXTURES = join(import.meta.dirname, '..', 'fixtures', 'receipts')
const MODEL = join(dirname(createRequire(import.meta.url).resolve('@tesseract.js-data/eng/package.json')), '4.0.0_best_int')
const TODAY = '2026-12-09'

let worker: Worker

beforeAll(async () => {
  worker = await createWorker(OCR_LANGUAGE, OCR_ENGINE_MODE as OEM, {
    langPath: MODEL,
    cacheMethod: 'none',
    gzip: true,
    logger: () => undefined,
    errorHandler: () => undefined,
  })
  await worker.setParameters(OCR_PARAMETERS as unknown as Partial<WorkerParams>)
})

afterAll(async () => {
  await worker?.terminate()
})

const read = async (image: Buffer): Promise<OcrPage> => toOcrPage((await worker.recognize(image, OCR_RECOGNIZE_OPTIONS, OCR_OUTPUT)).data)

/** Reads a PNG fixture turned as asked, the way the browser turns it on a canvas. */
function photo(name: string) {
  const pixels = decodePng(readFileSync(join(FIXTURES, name)))
  return (rotation: Rotation) => read(encodePng(rotate(pixels, rotation)))
}

const items = (bill: ReturnType<typeof parseReceipt>['bill']) => bill.items.map((i) => [i.name, i.quantity, i.unit_price_minor, i.line_total_minor])

const SPICE_GARDEN_ITEMS = [
  ['Paneer Butter Masala', 2, 28000, 56000],
  ['Butter Naan', 6, 5500, 33000],
  ['Veg Biryani', 1, 24000, 24000],
  ['Masala Papad', 2, 6000, 12000],
  ['Fresh Lime Soda', 4, 9000, 36000],
  ['Gulab Jamun', 2, 8000, 16000],
]

describe('reading receipt photos on the device', () => {
  it('reads a clear photo of a restaurant tax invoice the first time, and finds the whole bill', async () => {
    const upright = await readUpright(photo('restaurant-gst.png'))
    expect(upright.tried).toEqual([0])
    expect(upright.page.confidence).toBeGreaterThan(85)
    const { bill, usable } = parseReceipt(upright.page.lines, { today: TODAY })
    expect(usable).toBe(true)
    expect(bill).toMatchObject({ merchant: 'SPICE GARDEN FAMILY RESTAURANT', date: '2026-12-06', receipt_number: 'SG/2526/04817', payment_method: 'UPI' })
    expect(items(bill)).toEqual(SPICE_GARDEN_ITEMS)
    expect(bill.charges.map((c) => [c.kind, c.amount_minor])).toEqual([
      ['discount', 17700],
      ['tax', 3983],
      ['tax', 3983],
      ['service_charge', 7965],
    ])
    expect([bill.subtotal_minor, bill.round_off_minor, bill.total_minor]).toEqual([177000, -31, 175200])
    expect(checkBill(bill)).toEqual([])
  })

  it('turns a photo taken sideways until it reads well', async () => {
    // The receipt is turned a quarter clockwise in the photo: a quarter anticlockwise (270°) rights it.
    const upright = await readUpright(photo('restaurant-gst-rotated.png'))
    expect(upright.tried).toEqual([0, 90, 270])
    expect(upright.rotation).toBe(270)
    expect(readsWell(upright.page)).toBe(true)
    const { bill } = parseReceipt(upright.page.lines, { today: TODAY })
    expect(items(bill)).toEqual(SPICE_GARDEN_ITEMS)
    expect(bill.total_minor).toBe(175200)
  })

  it('starts from the way up the person chose, so a photo they turned is read once', async () => {
    const upright = await readUpright(photo('restaurant-gst-rotated.png'), 270)
    expect(upright.tried).toEqual([270])
  })

  it('reads a poor photo (tilted, washed out, blurred, noisy JPEG), marking what it was unsure of', async () => {
    const page = await read(readFileSync(join(FIXTURES, 'restaurant-gst-poor.jpg')))
    expect(readsWell(page)).toBe(true)
    const { bill } = parseReceipt(page.lines, { today: TODAY })
    expect(bill.total_minor).toBe(175200)
    expect(bill.subtotal_minor).toBe(177000)
    expect(bill.items).toHaveLength(6)
    // Whatever it was unsure of is marked to check, never quietly made to add up.
    const sure = bill.items.filter((i) => !i.uncertain)
    for (const item of sure) expect(SPICE_GARDEN_ITEMS).toContainEqual([item.name, item.quantity, item.unit_price_minor, item.line_total_minor])
  })

  it('reads a supermarket bill with weighed items and GST already in the prices', async () => {
    const upright = await readUpright(photo('supermarket-inclusive.png'))
    expect(upright.tried).toEqual([0])
    const { bill } = parseReceipt(upright.page.lines, { today: TODAY })
    expect(bill).toMatchObject({ merchant: 'FRESH BASKET SUPERMARKET', date: '2026-12-08', receipt_number: 'FB18-221093', total_minor: 88400 })
    expect(items(bill)).toContainEqual(['Tomato', 0.535, 4000, 2140])
    expect(bill.charges.find((c) => c.kind === 'tax')).toMatchObject({ amount_minor: 5249, included: true })
    expect(checkBill(bill)).toEqual([])
  })

  it('finds nothing in a photo with no text, quickly, without turning it', async () => {
    const started = performance.now()
    const upright = await readUpright(photo('no-receipt.png'))
    expect(upright.tried).toEqual([0])
    expect(parseReceipt(upright.page.lines, { today: TODAY }).usable).toBe(false)
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})
