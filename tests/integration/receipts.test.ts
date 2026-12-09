/**
 * Receipts through the local stack, with the app's own code. A receipt is read on its owner's
 * device (here: the parser, on what Tesseract read from a fixture photo), so the server only stores
 * it: the bill exactly as read, how it was read, and a photo only when its owner keeps one, in the
 * private receipts bucket at that receipt's own path. Nothing here calls any reading service.
 * The database's own rules are in supabase/tests/receipts.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { OcrLine } from '../../src/lib/ocr/types'
import { emptyBill } from '../../src/lib/receiptBill'
import { PARSER_VERSION, parseReceipt } from '../../src/lib/receiptParser'
import {
  billToDraft,
  checkBill,
  createReceipt,
  deleteReceipt,
  draftToBill,
  fetchReceipt,
  fetchReceipts,
  removeReceiptPhoto,
  saveReceipt,
  uploadReceiptPhoto,
  type ReceiptExtraction,
} from '../../src/lib/receipts'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { adminClient, anonClient, deleteReceiptPhotos, deleteUsers, signInWithPhone, type Client } from './helpers'

/** A real 1 × 1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const photo = (bytes: Buffer = PNG, type = 'image/png') => new Blob([new Uint8Array(bytes)], { type })

/** What Tesseract read from tests/fixtures/receipts/restaurant-gst.png, and the bill the parser finds in it. */
const fixture = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/receipts/restaurant-gst.ocr.json', import.meta.url)), 'utf8')) as {
  confidence: number
  lines: OcrLine[]
}
const parsed = parseReceipt(fixture.lines, { today: '2026-12-09' })
const extraction: ReceiptExtraction = {
  engine: 'tesseract.js 7.0.0 · eng 4.0.0_best_int',
  parser_version: PARSER_VERSION,
  confidence: fixture.confidence,
  rotation: 0,
  seconds: 2.4,
  text: fixture.lines.map((l) => l.text).join('\n'),
}

type Person = { client: Client; userId: string }

describe('receipts', () => {
  let sink: SmsSink
  let asha: Person
  let ben: Person
  const users: string[] = []
  const { publishableKey } = readLocalStack()

  async function signUp(name: string): Promise<Person> {
    const { client, user } = await signInWithPhone(sink)
    users.push(user.id)
    const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
    if (error) throw error
    return { client, userId: user.id }
  }

  /** Saves a scanned receipt the way the app does: create it, then upload its photo if it is kept. */
  async function scan(person: Person, { keepPhoto }: { keepPhoto: boolean }) {
    const created = await createReceipt(person.client, randomUUID(), {
      bill: parsed.bill,
      extraction,
      photo: keepPhoto ? { type: 'image/png', bytes: PNG.length } : null,
    })
    if (created.imagePath) {
      const progress: number[] = []
      await uploadReceiptPhoto(person.client, publishableKey, created.imagePath, photo(), { onProgress: (f) => progress.push(f) })
      expect(progress.at(-1)).toBe(1)
    }
    return created
  }

  const storedPhotos = async (userId: string) => ((await adminClient().storage.from('receipts').list(userId, { limit: 1000 })).data ?? []).map((o) => `${userId}/${o.name}`)

  beforeAll(async () => {
    sink = new SmsSink(readLocalStack().sinkSecret)
    await sink.start()
    asha = await signUp('Asha Rao')
    ben = await signUp('Ben Thomas')
  }, 120_000)

  afterAll(async () => {
    await deleteReceiptPhotos(users)
    await deleteUsers(users)
    await sink?.stop()
  })

  it('keeps a receipt read on the device exactly as read, and uploads no photo unless asked', async () => {
    expect(parsed.usable).toBe(true)
    const { id, imagePath } = await scan(asha, { keepPhoto: false })
    expect(imagePath).toBeNull()

    const receipt = (await fetchReceipt(asha.client, id))!
    expect(receipt).toMatchObject({ status: 'review', photo: null, extraction, confirmedAt: null })
    // The bill is what the parser found, with nothing "fixed".
    expect(receipt.bill).toEqual(parsed.bill)
    expect(receipt.bill.merchant).toBe('SPICE GARDEN FAMILY RESTAURANT')
    expect(receipt.bill.items.length).toBeGreaterThan(1)
    expect(await storedPhotos(asha.userId)).toEqual([])

    const list = await fetchReceipts(asha.client)
    expect(list.find((r) => r.id === id)).toMatchObject({ status: 'review', merchant: 'SPICE GARDEN FAMILY RESTAURANT', hasPhoto: false })
  }, 60_000)

  it('keeps the photo when asked: uploaded to the receipt’s own private path, once', async () => {
    const requestId = randomUUID()
    const created = await createReceipt(asha.client, requestId, { bill: parsed.bill, extraction, photo: { type: 'image/png', bytes: PNG.length } })
    expect(created.imagePath).toBe(`${asha.userId}/${created.id}.png`)
    // The same request (a retry) gives the same receipt, not two.
    expect(await createReceipt(asha.client, requestId, { bill: emptyBill(), extraction: null, photo: null })).toEqual(created)
    await uploadReceiptPhoto(asha.client, publishableKey, created.imagePath!, photo())

    const receipt = (await fetchReceipt(asha.client, created.id))!
    expect(receipt.photo).toEqual({ path: created.imagePath, type: 'image/png' })
    expect(await storedPhotos(asha.userId)).toContain(created.imagePath)
    const signed = await asha.client.storage.from('receipts').createSignedUrl(created.imagePath!, 60)
    expect((await fetch(signed.data!.signedUrl)).status).toBe(200)

    // Never uploaded over.
    await expect(uploadReceiptPhoto(asha.client, publishableKey, created.imagePath!, photo())).rejects.toThrow()
    expect((await asha.client.storage.from('receipts').upload(created.imagePath!, photo(), { upsert: true })).error).not.toBeNull()
  }, 60_000)

  it('keeps receipts and their photos private to their owner', async () => {
    const { id, imagePath } = await scan(asha, { keepPhoto: true })
    const withoutPhoto = await scan(asha, { keepPhoto: false })

    // Ben can't see the receipt, its bill, or its photo, nor change or delete them.
    expect(await fetchReceipt(ben.client, id)).toBeNull()
    expect((await fetchReceipts(ben.client)).some((r) => r.id === id)).toBe(false)
    expect((await ben.client.storage.from('receipts').createSignedUrl(imagePath!, 60)).data).toBeNull()
    expect((await ben.client.storage.from('receipts').download(imagePath!)).data).toBeNull()
    await expect(saveReceipt(ben.client, id, parsed.bill, false)).rejects.toThrow('You can only change your own receipts.')
    await expect(removeReceiptPhoto(ben.client, { id, photo: null })).rejects.toThrow('You can only change your own receipts.')
    await expect(deleteReceipt(ben.client, { id, photo: null })).rejects.toThrow('You can only change your own receipts.')
    expect((await ben.client.storage.from('receipts').remove([imagePath!])).data ?? []).toEqual([])
    expect(await storedPhotos(asha.userId)).toContain(imagePath)

    // Photos go only where one of the uploader's own receipts keeps one.
    const upload = (client: Client, path: string) => client.storage.from('receipts').upload(path, photo())
    expect((await upload(ben.client, `${asha.userId}/${randomUUID()}.png`)).error).not.toBeNull()
    expect((await upload(ben.client, `${ben.userId}/${id}.png`)).error).not.toBeNull()
    expect((await upload(ben.client, `${ben.userId}/${randomUUID()}.png`)).error).not.toBeNull()
    expect((await upload(asha.client, `${asha.userId}/${withoutPhoto.id}.png`)).error).not.toBeNull()
    expect((await upload(asha.client, `${asha.userId}/notes.png`)).error).not.toBeNull()

    // Signed out, nothing at all.
    expect((await anonClient().storage.from('receipts').createSignedUrl(imagePath!, 60)).data).toBeNull()
    expect((await anonClient().from('receipts').select('id')).data ?? []).toEqual([])
  }, 60_000)

  it('types a receipt in, and saves corrections as typed, confirming the bill only when it is complete', async () => {
    const { id } = await createReceipt(asha.client, randomUUID(), { bill: emptyBill(), extraction: null, photo: null })
    expect(await fetchReceipt(asha.client, id)).toMatchObject({ status: 'review', extraction: null, photo: null, bill: emptyBill() })

    const draft = billToDraft(emptyBill())
    Object.assign(draft, { merchant: 'Chai Point', date: '2026-12-07', receiptNumber: 'CP-0091', paymentMethod: 'UPI', subtotal: '110', roundOff: '-0.50', total: '115' })
    draft.items = [
      { key: 'chai', name: 'Masala chai', quantity: '2', unitPrice: '40', lineTotal: '80', uncertain: false },
      { key: 'bun', name: 'Bun maska', quantity: '1', unitPrice: '30', lineTotal: '30', uncertain: false },
    ]
    draft.charges = [{ key: 'gst', kind: 'tax', label: 'GST 5%', amount: '5.50', included: false, uncertain: false }]
    const made = draftToBill(draft)
    if (!made.ok) throw new Error(JSON.stringify(made.errors))
    expect(checkBill(made.bill)).toEqual([])

    // An incomplete bill can't be confirmed (and stays as it was).
    expect(await saveReceipt(asha.client, id, made.bill, false)).toBe('review')
    await expect(saveReceipt(asha.client, id, { ...made.bill, total_minor: null }, true)).rejects.toThrow("Enter the receipt's total before confirming.")
    expect((await fetchReceipt(asha.client, id))!.bill).toEqual(made.bill)

    expect(await saveReceipt(asha.client, id, made.bill, true)).toBe('confirmed')
    const confirmed = (await fetchReceipt(asha.client, id))!
    expect(confirmed.confirmedAt).not.toBeNull()
    expect(confirmed.bill).toEqual(made.bill)
    expect(confirmed.bill).toMatchObject({ receipt_number: 'CP-0091', payment_method: 'UPI', total_minor: 11500, round_off_minor: -50 })

    // A bill that doesn't add up is saved as it is: never changed by the server.
    const wrong = { ...made.bill, total_minor: 12000 }
    expect(await saveReceipt(asha.client, id, wrong, false)).toBe('review')
    expect((await fetchReceipt(asha.client, id))!.bill.total_minor).toBe(12000)
  }, 60_000)

  it('deletes just the photo, and receipts with or without one, never leaving a photo behind', async () => {
    const kept = await scan(asha, { keepPhoto: true })
    // The receipt can't forget a photo that is still stored.
    const early = await asha.client.rpc('remove_receipt_photo', { p_receipt_id: kept.id })
    expect(early.error?.code).toBe('PKY28')
    const earlyDelete = await asha.client.rpc('delete_receipt', { p_receipt_id: kept.id })
    expect(earlyDelete.error?.code).toBe('PKY28')

    let receipt = (await fetchReceipt(asha.client, kept.id))!
    await removeReceiptPhoto(asha.client, receipt)
    receipt = (await fetchReceipt(asha.client, kept.id))!
    expect(receipt.photo).toBeNull()
    expect(receipt.bill).toEqual(parsed.bill)
    expect(await storedPhotos(asha.userId)).not.toContain(kept.imagePath)

    await deleteReceipt(asha.client, receipt)
    expect(await fetchReceipt(asha.client, kept.id)).toBeNull()

    const another = await scan(asha, { keepPhoto: true })
    await deleteReceipt(asha.client, (await fetchReceipt(asha.client, another.id))!)
    expect(await fetchReceipt(asha.client, another.id)).toBeNull()
    expect(await storedPhotos(asha.userId)).not.toContain(another.imagePath)
  }, 60_000)
})
