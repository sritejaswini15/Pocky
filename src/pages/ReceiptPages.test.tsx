import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHAI_POINT, CHAI_POINT_EXTRACTION, receiptFile } from '../../tests/support/fake-receipts'
import { createFakeSupabase, makeProfile, makeSession, TEST_CONFIG, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import type { ScanOptions, ScanResult } from '../lib/ocr/scan'
import type { Rotation } from '../lib/ocr/types'
import { emptyBill } from '../lib/receiptBill'
import type { ReceiptPicture } from '../lib/receiptImage'
import type { ReceiptBill } from '../lib/receipts'

// Reading itself (Tesseract, then the rules) is tested in lib/ocr, lib/receiptParser and tests/ocr.
// Here the scanner is replaced, to test the page around it.
const scanner = vi.hoisted(() => ({ scanReceipt: vi.fn(), warmUpOcr: vi.fn(), stopOcr: vi.fn() }))
vi.mock('../lib/ocr/scan', () => scanner)

/** Paradise Biryani: the biryani line says ₹540 for 2 × ₹260, and Pocky wasn't sure of the date or the dessert. */
const PARADISE: ReceiptBill = {
  merchant: 'Paradise Biryani',
  date: '2026-12-06',
  receipt_number: 'PB/1188',
  payment_method: 'Card · VISA ••4821',
  currency: 'INR',
  items: [
    { name: 'Chicken Biryani', quantity: 2, unit_price_minor: 26000, line_total_minor: 54000, uncertain: false },
    { name: 'Double Ka Meetha', quantity: 1, unit_price_minor: 12000, line_total_minor: 12000, uncertain: true },
  ],
  charges: [
    { kind: 'tax', label: 'CGST 2.5%', amount_minor: 1600, included: false, uncertain: false },
    { kind: 'tax', label: 'SGST 2.5%', amount_minor: 1600, included: false, uncertain: false },
    { kind: 'discount', label: 'Weekend offer', amount_minor: 5000, included: false, uncertain: false },
  ],
  subtotal_minor: 66000,
  round_off_minor: -20,
  total_minor: 64180,
  uncertain_fields: ['date'],
}

const read = (bill: ReceiptBill = CHAI_POINT, rotation: Rotation = 0, usable = true): ScanResult => ({
  parsed: { bill, usable, confidence: 91 },
  rotation,
  extraction: { ...CHAI_POINT_EXTRACTION, rotation },
})

const ocrError = (reason: 'unavailable' | 'failed') => Object.assign(new Error(reason), { name: 'OcrError', reason })

function signedIn() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Asha', onboarding_completed: true }) })
}

const at = () => screen.getByTestId('location').textContent

beforeEach(() => {
  stubAuthSettings()
  // Receipts can't be dated in the future: a fixed today keeps these tests' dates in the past.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T12:00:00+05:30') })
  scanner.scanReceipt.mockImplementation(async (_picture: unknown, rotation: Rotation, options: ScanOptions) => {
    options.onProgress?.({ stage: 'starting', progress: null, turning: false })
    options.onProgress?.({ stage: 'reading', progress: 1, turning: false })
    return read(CHAI_POINT, rotation)
  })
  // jsdom has no object URLs: photos shown on the page need them.
  URL.createObjectURL = vi.fn(() => `blob:pocky/${crypto.randomUUID()}`)
  URL.revokeObjectURL = vi.fn()
})

afterEach(() => {
  vi.unstubAllGlobals()
  // @ts-expect-error put back as jsdom has it
  delete URL.createObjectURL
  // @ts-expect-error put back as jsdom has it
  delete URL.revokeObjectURL
})

describe('scanning a receipt', () => {
  it('reads the photo on the device, with progress, and opens the bill to check; the photo is not uploaded', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.receipts.stubUploads()
    let finish!: (result: ScanResult) => void
    scanner.scanReceipt.mockImplementationOnce(async (_p: unknown, _r: Rotation, options: ScanOptions) => {
      options.onProgress?.({ stage: 'starting', progress: null, turning: false })
      await Promise.resolve()
      options.onProgress?.({ stage: 'reading', progress: 0.5, turning: false })
      return new Promise<ScanResult>((resolve) => (finish = resolve))
    })
    renderApp('/app/receipts/new', fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Scan a receipt' })).toBeInTheDocument()
    expect(screen.getByText(/Pocky reads the receipt on this device/)).toHaveTextContent("The photo isn't sent anywhere to be read, and no AI service is used.")
    const keep = screen.getByRole('checkbox', { name: 'Keep the photo with the receipt' })
    expect(keep).not.toBeChecked()
    expect(keep).toHaveAccessibleDescription(/stays on this device and isn't uploaded/)
    expect(screen.getByRole('button', { name: 'Read receipt' })).toBeDisabled()

    await user.upload(screen.getByLabelText('Receipt photo'), receiptFile('dinner.jpg'))
    expect(await screen.findByText('dinner.jpg')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'The receipt you chose' })).toBeInTheDocument()
    // The reader starts getting ready as soon as there is a photo.
    await waitFor(() => expect(scanner.warmUpOcr).toHaveBeenCalled())
    // Remove it, and choose it again.
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.queryByText('dinner.jpg')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Read receipt' })).toBeDisabled()
    await user.upload(screen.getByLabelText('Receipt photo'), receiptFile('dinner.jpg'))
    await screen.findByText('dinner.jpg')

    await user.click(screen.getByRole('button', { name: 'Read receipt' }))
    const progress = await screen.findByRole('progressbar', { name: 'Reading the receipt' })
    await waitFor(() => expect(progress).toHaveAttribute('aria-valuenow', '50'))
    expect(screen.getByText('Reading the receipt… 50%')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled()
    expect(screen.getByRole('button', { name: /Rotate/ })).toBeDisabled()
    expect(screen.getByRole('checkbox', { name: 'Keep the photo with the receipt' })).toBeDisabled()
    act(() => finish(read()))

    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    const [receipt] = fake.receipts.receipts
    expect(at()).toBe(`/app/receipts/${receipt!.id}`)
    // Saved without a photo, with how it was read; nothing uploaded.
    expect(fake.receipts.calls.map((c) => c.fn)).toEqual(['create_receipt'])
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_bill: CHAI_POINT, p_extraction: CHAI_POINT_EXTRACTION, p_photo_type: null, p_photo_bytes: null })
    expect(fake.receipts.uploads).toEqual([])
    expect(receipt).toMatchObject({ image_path: null, status: 'review' })
    expect(scanner.scanReceipt).toHaveBeenCalledWith(expect.anything(), 0, expect.objectContaining({ signal: expect.any(AbortSignal) }))

    // What was read, to check.
    expect(await screen.findByRole('heading', { level: 1, name: 'Chai Point' })).toBeInTheDocument()
    expect(screen.getByText('To check')).toBeInTheDocument()
    expect(screen.getByText(/Read on this device. Compare it with the photo/)).toBeInTheDocument()
    const form = screen.getByRole('form', { name: 'Check the receipt' })
    expect(within(form).getByRole('textbox', { name: 'Merchant' })).toHaveValue('Chai Point')
    expect(within(form).getByRole('textbox', { name: 'Receipt number' })).toHaveValue('CP-0091')
    expect(within(form).getByRole('textbox', { name: 'Paid by' })).toHaveValue('UPI')
    expect(within(form).getByRole('textbox', { name: 'Item 1 name' })).toHaveValue('Masala chai')
    expect(within(form).getByRole('textbox', { name: 'Item 1 quantity' })).toHaveValue('2')
    expect(within(form).getByRole('textbox', { name: 'Item 1 price each' })).toHaveValue('40.00')
    expect(within(form).getByRole('textbox', { name: 'Item 1 amount' })).toHaveValue('80.00')
    expect(within(form).getByRole('textbox', { name: 'Charge 1 amount' })).toHaveValue('5.50')
    expect(within(form).getByRole('textbox', { name: 'Round-off' })).toHaveValue('-0.50')
    expect(within(form).getByRole('textbox', { name: 'Total' })).toHaveValue('115.00')
    expect(screen.getByText('Everything adds up.')).toBeInTheDocument()
    // The photo, from this device only, and what the reader read.
    expect(screen.getByRole('img', { name: 'Photo of the receipt' })).toHaveAttribute('src', expect.stringMatching(/^blob:/))
    expect(screen.getByText('On this device only: not kept with the receipt.')).toBeInTheDocument()
    await user.click(screen.getByText('What Pocky read'))
    expect(screen.getByText(/Read on this device, 91% sure overall, in 1.4 s/)).toBeInTheDocument()
    expect(screen.getByText(/Masala chai 2 40.00 80.00/)).toBeInTheDocument()
  })

  it('keeps the photo when asked: it is uploaded, with progress, to the receipt’s own private path', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.receipts.stubUploads()
    renderApp('/app/receipts/new', fake)
    await user.click(await screen.findByRole('checkbox', { name: 'Keep the photo with the receipt' }))
    expect(screen.getByRole('checkbox', { name: 'Keep the photo with the receipt' })).toHaveAccessibleDescription(/uploaded to your private storage/)
    // The choice is remembered on this device.
    expect(localStorage.getItem('pocky.receipts.keepPhoto')).toBe('yes')

    await user.upload(screen.getByLabelText('Receipt photo'), receiptFile())
    const release = fake.receipts.holdUploads()
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))
    expect(await screen.findByText('Uploading the photo… 50%')).toBeInTheDocument()
    act(() => release())

    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    const [receipt] = fake.receipts.receipts
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_photo_type: 'image/jpeg', p_photo_bytes: 12 })
    expect(fake.receipts.uploads).toEqual([
      {
        path: `${TEST_USER_ID}/${receipt!.id}.jpg`,
        headers: { apikey: TEST_CONFIG.supabaseKey, 'content-type': 'image/jpeg', 'x-upsert': 'false', 'cache-control': 'max-age=3600' },
        bytes: 12,
      },
    ])
    expect(await screen.findByRole('img', { name: 'Photo of the receipt' })).toHaveAttribute('src', expect.stringContaining('https://storage.test/photo/'))
    expect(screen.getByText(/Kept with the receipt. Only you can see this photo./)).toBeInTheDocument()
  })

  it('remembers keeping photos', async () => {
    localStorage.setItem('pocky.receipts.keepPhoto', 'yes')
    renderApp('/app/receipts/new', signedIn())
    expect(await screen.findByRole('checkbox', { name: 'Keep the photo with the receipt' })).toBeChecked()
  })

  it('saves the receipt even if the photo to keep could not be uploaded, and says so', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.receipts.stubUploads()
    localStorage.setItem('pocky.receipts.keepPhoto', 'yes')
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    fake.receipts.failNext('upload', { code: 'network', message: 'offline' })
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))

    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(await screen.findByText(/The receipt is saved, but its photo couldn't be uploaded/)).toBeInTheDocument()
    // It doesn't keep a path to a photo that isn't there.
    expect(fake.receipts.calls.map((c) => c.fn)).toEqual(['create_receipt', 'remove_receipt_photo'])
    expect(fake.receipts.receipts[0]).toMatchObject({ image_path: null, merchant: 'Chai Point' })
    expect(screen.getByText('On this device only: not kept with the receipt.')).toBeInTheDocument()
  })

  it("says what's wrong with a file that isn't a photo it can read", async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderApp('/app/receipts/new', signedIn())
    const input = await screen.findByLabelText('Receipt photo')
    await user.upload(input, new File(['%PDF-1.7'], 'bill.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText('Choose a photo of the receipt (an image file).')).toBeInTheDocument()
    await user.upload(input, new File(['GIF89a'], 'bill.gif', { type: 'image/gif' }))
    expect(await screen.findByText("Pocky can't open this kind of image. Use a JPEG, PNG or WebP photo.")).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Read receipt' })).toBeDisabled()
    expect(scanner.warmUpOcr).not.toHaveBeenCalled()
  })

  it('cancels a reading', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    scanner.scanReceipt.mockImplementationOnce(
      (_p: unknown, _r: Rotation, options: ScanOptions) =>
        new Promise((_resolve, reject) => options.signal?.addEventListener('abort', () => reject(new Error('Reading cancelled.')))),
    )
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('button', { name: 'Read receipt' })).toBeEnabled()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(fake.receipts.calls).toEqual([])
  })

  it("when the reader can't start, says so, and the receipt can be typed in instead", async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    scanner.scanReceipt.mockRejectedValueOnce(ocrError('unavailable'))
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))

    expect(await screen.findByText(/The receipt reader couldn't start. The first scan downloads it \(about 4 MB\)/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled()
    expect(screen.getAllByRole('button', { name: /Rotate/ })).toHaveLength(2)
    await user.click(screen.getByRole('button', { name: 'Type it in' }))

    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_bill: emptyBill(), p_extraction: null, p_photo_type: null })
    const form = await screen.findByRole('form', { name: 'Check the receipt' })
    expect(screen.getByText('Type in the bill, then confirm it.')).toBeInTheDocument()
    expect(within(form).getByRole('combobox', { name: 'Currency' })).toHaveValue('INR')
    await user.type(within(form).getByRole('textbox', { name: 'Merchant' }), 'Corner Store')
    await user.type(within(form).getByLabelText('Date'), '2026-12-07')
    await user.type(within(form).getByRole('textbox', { name: 'Item 1 name' }), 'Milk')
    await user.type(within(form).getByRole('textbox', { name: 'Item 1 amount' }), '56')
    await user.type(within(form).getByRole('textbox', { name: 'Total' }), '56')
    await user.click(screen.getByRole('button', { name: 'Confirm bill' }))

    expect(await screen.findByText('✅ Receipt confirmed')).toBeInTheDocument()
    const [r] = fake.receipts.receipts
    expect(r).toMatchObject({ status: 'confirmed', merchant: 'Corner Store', receipt_date: '2026-12-07', total_minor: 5600 })
    expect(fake.receipts.itemsOf(r!.id)).toMatchObject([{ name: 'Milk', quantity: null, unit_price_minor: null, line_total_minor: 5600 }])
  })

  it('when no bill is found, the photo can be turned and read again', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    scanner.scanReceipt.mockResolvedValueOnce(read(emptyBill(), 0, false))
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))
    expect(await screen.findByText(/Pocky couldn't find a bill in this photo/)).toBeInTheDocument()

    await user.click(screen.getAllByRole('button', { name: /Rotate/ }).at(-1)!)
    expect(screen.getByRole('img', { name: 'The receipt you chose, turned 90°' })).toBeInTheDocument()
    expect(screen.queryByText(/Pocky couldn't find a bill/)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Read receipt' }))
    expect(scanner.scanReceipt).toHaveBeenLastCalledWith(expect.anything(), 90, expect.anything())
    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_extraction: { rotation: 90 } })
  })

  it('types in what was read when no bill was found in it, keeping the text read', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const partial = { ...emptyBill(), merchant: 'Lakshmi Stores' }
    scanner.scanReceipt.mockResolvedValueOnce(read(partial, 0, false))
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))
    await user.click(await screen.findByRole('button', { name: 'Type it in' }))
    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_bill: partial, p_extraction: CHAI_POINT_EXTRACTION })
    expect(await screen.findByRole('textbox', { name: 'Merchant' })).toHaveValue('Lakshmi Stores')
    expect(screen.getByText('What Pocky read')).toBeInTheDocument()
  })

  it("keeps what was read when it can't be saved, and trying again saves the same receipt", async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.receipts.failNext('create_receipt', { code: 'PKY27', message: "You've added 60 receipts today. Try again tomorrow." })
    renderApp('/app/receipts/new', fake)
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile())
    await user.click(await screen.findByRole('button', { name: 'Read receipt' }))
    expect(await screen.findByText("You've added 60 receipts today. Try again tomorrow.")).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(scanner.scanReceipt).toHaveBeenCalledTimes(1)
    const creates = fake.receipts.calls.filter((c) => c.fn === 'create_receipt')
    expect(creates).toHaveLength(2)
    expect(creates[0]!.args.p_request_id).toBe(creates[1]!.args.p_request_id)
  })

  it('keeps the decoded photo while it is turned, read and kept, and lets it go only with the photo', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    // As in a browser: a decoded photo that can't be drawn once it is closed.
    const bitmap = {
      width: 1200,
      height: 1600,
      closed: false,
      close: vi.fn(() => {
        bitmap.closed = true
      }),
    }
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          fillStyle: '',
          imageSmoothingQuality: 'low',
          fillRect() {},
          translate() {},
          rotate() {},
          drawImage() {
            if (bitmap.closed) throw new DOMException('The image source is detached', 'InvalidStateError')
          },
        }) as never,
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => callback(new Blob(['jpeg'], { type })))
    scanner.scanReceipt.mockImplementationOnce(async (picture: ReceiptPicture, rotation: Rotation) => {
      await picture.forReading(rotation)
      return read(CHAI_POINT, rotation)
    })
    renderApp('/app/receipts/new', fake)

    // Another photo chosen: the first is let go.
    await user.upload(await screen.findByLabelText('Receipt photo'), receiptFile('first.jpg'))
    await screen.findByText('first.jpg')
    await user.upload(screen.getByLabelText('Receipt photo'), receiptFile('dinner.jpg'))
    await screen.findByText(/dinner\.jpg/)
    expect(bitmap.close).toHaveBeenCalledTimes(1)
    bitmap.closed = false
    bitmap.close.mockClear()

    // Turned twice, then read and saved with the photo it shows: never let go meanwhile.
    await user.click(screen.getByRole('button', { name: 'Rotate' }))
    await user.click(screen.getByRole('button', { name: 'Rotate' }))
    expect(screen.getByRole('img', { name: 'The receipt you chose, turned 180°' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Read receipt' }))
    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_extraction: { rotation: 180 } })
    expect(await screen.findByText('On this device only: not kept with the receipt.')).toBeInTheDocument()
    // Let go once, as the page is left.
    expect(bitmap.close).toHaveBeenCalledTimes(1)
  })

  it('types a receipt in without a photo', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app/receipts/new', fake)
    await user.click(await screen.findByRole('button', { name: 'Type a receipt in' }))
    await waitFor(() => expect(at()).toMatch(/^\/app\/receipts\/[0-9a-f-]{36}$/))
    expect(fake.receipts.calls[0]!.args).toMatchObject({ p_bill: emptyBill(), p_extraction: null, p_photo_type: null, p_photo_bytes: null })
    expect(await screen.findByText('No photo kept with this receipt.')).toBeInTheDocument()
    expect(scanner.scanReceipt).not.toHaveBeenCalled()
  })

  it('offers the camera on a phone, and dropping a photo on a desktop', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)', media: query, addEventListener() {}, removeEventListener() {} }))
    const phone = renderApp('/app/receipts/new', signedIn())
    expect(await screen.findByRole('button', { name: 'Take a photo' })).toBeInTheDocument()
    expect(screen.getByLabelText('Receipt photo from the camera')).toHaveAttribute('capture', 'environment')
    expect(screen.queryByText('or drop it here')).not.toBeInTheDocument()
    phone.unmount()
    vi.unstubAllGlobals()

    renderApp('/app/receipts/new', signedIn())
    expect(await screen.findByText('or drop it here')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Take a photo' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose an image' })).toBeInTheDocument()
  })
})

describe('checking and correcting a receipt', () => {
  function paradise() {
    const fake = signedIn()
    const r = fake.receipts.seed({ status: 'review', extraction: CHAI_POINT_EXTRACTION }, { bill: PARADISE })
    return { fake, r }
  }

  it("marks what Pocky wasn't sure of until it's checked", async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    renderApp(`/app/receipts/${r.id}`, fake)
    const form = await screen.findByRole('form', { name: 'Check the receipt' })
    expect(screen.getByText(/Pocky wasn't sure about 2 values/)).toBeInTheDocument()
    expect(within(form).getAllByText('Check this')).toHaveLength(2)

    await user.click(within(form).getByRole('button', { name: 'The date looks right' }))
    expect(screen.getByText(/Pocky wasn't sure about 1 value\b/)).toBeInTheDocument()
    // Editing the item is checking it.
    await user.type(within(form).getByRole('textbox', { name: 'Item 2 name' }), ' (2 pcs)')
    expect(within(form).queryByText('Check this')).not.toBeInTheDocument()
    expect(screen.queryByText(/Pocky wasn't sure/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText('Draft saved')).toBeInTheDocument()
    expect(fake.receipts.receipts[0]!.uncertain_fields).toEqual([])
    expect(fake.receipts.itemsOf(r.id).map((i) => [i.name, i.uncertain])).toEqual([
      ['Chicken Biryani', false],
      ['Double Ka Meetha (2 pcs)', false],
    ])
  })

  it("shows where the numbers don't add up and never changes a value unless asked", async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    renderApp(`/app/receipts/${r.id}`, fake)
    const form = await screen.findByRole('form', { name: 'Check the receipt' })
    expect(screen.getByText('1 number doesn’t add up.', { exact: false })).toBeInTheDocument()
    expect(within(form).getByText('2 × ₹260.00 is ₹520.00, but the line says ₹540.00.')).toBeInTheDocument()

    // Saving keeps the values exactly as they are.
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await screen.findByText('Draft saved')
    expect(fake.receipts.itemsOf(r.id)[0]!.line_total_minor).toBe(54000)
    expect(fake.receipts.receipts[0]!.subtotal_minor).toBe(66000)

    // The fix changes the line only when pressed; then the subtotal doesn't follow.
    await user.click(within(form).getByRole('button', { name: 'Use ₹520.00' }))
    expect(within(form).getByRole('textbox', { name: 'Item 1 amount' })).toHaveValue('520.00')
    expect(within(form).getByText('The items add up to ₹640.00, but the subtotal says ₹660.00.')).toBeInTheDocument()
    expect(within(form).getByRole('textbox', { name: 'Subtotal' })).toHaveValue('660.00')
    await user.click(within(form).getByRole('button', { name: 'Use ₹640.00' }))
    // 640 + 16 + 16 − 50 − 0.20 = 621.80, but the total says 641.80.
    expect(within(form).getByText('₹640.00 (subtotal) + ₹32.00 taxes and charges − ₹50.00 discounts − ₹0.20 round-off is ₹621.80, but the total says ₹641.80.')).toBeInTheDocument()
    await user.clear(within(form).getByRole('textbox', { name: 'Total' }))
    await user.type(within(form).getByRole('textbox', { name: 'Total' }), '621.80')
    expect(screen.getByText('Everything adds up.')).toBeInTheDocument()
  })

  it('confirms a bill that does not add up only when asked to confirm it anyway', async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    renderApp(`/app/receipts/${r.id}`, fake)
    await screen.findByRole('form', { name: 'Check the receipt' })
    await user.click(screen.getByRole('button', { name: 'Confirm bill' }))

    const dialog = await screen.findByRole('dialog', { name: 'Confirm the bill as it is?' })
    expect(within(dialog).getByText(/Chicken Biryani: 2 × ₹260.00 is ₹520.00/)).toBeInTheDocument()
    expect(within(dialog).getByText(/2 values Pocky wasn't sure about are still marked/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    expect(fake.receipts.receipts[0]!.status).toBe('review')

    await user.click(screen.getByRole('button', { name: 'Confirm bill' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirm anyway' }))
    expect(await screen.findByText('✅ Receipt confirmed')).toBeInTheDocument()
    expect(fake.receipts.receipts[0]).toMatchObject({ status: 'confirmed', total_minor: 64180 })
    expect(fake.receipts.itemsOf(r.id)[0]!.line_total_minor).toBe(54000)

    // The confirmed bill, as it reads, still saying what doesn't add up.
    const bill = await screen.findByRole('region', { name: 'The bill' })
    expect(within(bill).getByRole('row', { name: /Total ₹641.80/ })).toBeInTheDocument()
    expect(within(bill).getByRole('row', { name: /Weekend offer −₹50.00/ })).toBeInTheDocument()
    expect(within(bill).getByText(/Chicken Biryani: 2 × ₹260.00 is ₹520.00/)).toBeInTheDocument()
    expect(screen.getByText('Confirmed')).toBeInTheDocument()
    // Confirmed: it can be split by item now.
    expect(screen.getByRole('link', { name: /Split by item/ })).toHaveAttribute('href', `/app/receipts/${r.id}/split`)
  })

  it('adds, edits and removes items, taxes and discounts', async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    renderApp(`/app/receipts/${r.id}`, fake)
    const form = await screen.findByRole('form', { name: 'Check the receipt' })

    await user.click(within(form).getByRole('button', { name: 'Remove item 2 (Double Ka Meetha)' }))
    expect(within(form).queryByRole('textbox', { name: 'Item 2 name' })).not.toBeInTheDocument()
    await user.click(within(form).getByRole('button', { name: 'Add item' }))
    expect(within(form).getByRole('textbox', { name: 'Item 2 name' })).toHaveFocus()
    await user.keyboard('Raita')
    await user.type(within(form).getByRole('textbox', { name: 'Item 2 quantity' }), '0.5')
    await user.type(within(form).getByRole('textbox', { name: 'Item 2 price each' }), '80')
    await user.type(within(form).getByRole('textbox', { name: 'Item 2 amount' }), '40')

    await user.click(within(form).getByRole('button', { name: 'Remove charge 2 (SGST 2.5%)' }))
    await user.click(within(form).getByRole('button', { name: 'Add tax or charge' }))
    await user.keyboard('30')
    await user.selectOptions(within(form).getByRole('combobox', { name: 'Charge 3 kind' }), 'service_charge')
    await user.type(within(form).getByRole('textbox', { name: 'Charge 3 label' }), 'Service 5%')
    await user.click(within(form).getByRole('checkbox', { name: /Already included in the prices/ }))

    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await screen.findByText('Draft saved')
    expect(fake.receipts.itemsOf(r.id).map((i) => [i.name, i.quantity, i.unit_price_minor, i.line_total_minor])).toEqual([
      ['Chicken Biryani', 2, 26000, 54000],
      ['Raita', 0.5, 8000, 4000],
    ])
    expect(fake.receipts.chargesOf(r.id).map((c) => [c.kind, c.label, c.amount_minor, c.included])).toEqual([
      ['tax', 'CGST 2.5%', 1600, true],
      ['discount', 'Weekend offer', 5000, false],
      ['service_charge', 'Service 5%', 3000, false],
    ])
  })

  it("says what can't be read, and what's missing before confirming", async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    renderApp(`/app/receipts/${r.id}`, fake)
    const form = await screen.findByRole('form', { name: 'Check the receipt' })

    await user.clear(within(form).getByRole('textbox', { name: 'Item 1 price each' }))
    await user.type(within(form).getByRole('textbox', { name: 'Item 1 price each' }), '26o')
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText("Some values can't be read. Check the boxes marked in red.")).toBeInTheDocument()
    expect(within(form).getByRole('textbox', { name: 'Item 1 price each' })).toHaveFocus()
    expect(within(form).getByRole('textbox', { name: 'Item 1 price each' })).toHaveAccessibleDescription('Enter an amount like 120.50.')
    expect(fake.receipts.calls.some((c) => c.fn === 'save_receipt')).toBe(false)

    await user.clear(within(form).getByRole('textbox', { name: 'Item 1 price each' }))
    await user.type(within(form).getByRole('textbox', { name: 'Item 1 price each' }), '270')
    await user.clear(within(form).getByRole('textbox', { name: 'Total' }))
    await user.clear(within(form).getByRole('textbox', { name: 'Item 2 name' }))
    await user.click(screen.getByRole('button', { name: 'Confirm bill' }))
    expect(await screen.findByText("Fill in what's missing before confirming.")).toBeInTheDocument()
    expect(within(form).getByRole('textbox', { name: 'Item 2 name' })).toHaveFocus()
    expect(within(form).getByRole('textbox', { name: 'Item 2 name' })).toHaveAccessibleDescription('Give the item a name.')
    expect(within(form).getByRole('textbox', { name: 'Total' })).toHaveAccessibleDescription("Enter the receipt's total.")
    expect(fake.receipts.receipts[0]!.status).toBe('review')
  })

  it('shows the server refusing to save', async () => {
    const user = userEvent.setup()
    const { fake, r } = paradise()
    fake.receipts.failNext('save_receipt', { code: '22023', message: 'Keep the receipt number to 40 characters.' })
    renderApp(`/app/receipts/${r.id}`, fake)
    await screen.findByRole('form', { name: 'Check the receipt' })
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText('Keep the receipt number to 40 characters.')).toBeInTheDocument()
  })
})

describe('a confirmed receipt', () => {
  function confirmed() {
    const fake = signedIn()
    const bill = { ...PARADISE, items: [{ ...PARADISE.items[0]!, line_total_minor: 52000 }, PARADISE.items[1]!], subtotal_minor: 64000, total_minor: 62180, uncertain_fields: [] }
    const r = fake.receipts.seed({ status: 'confirmed', confirmed_at: '2026-12-07T10:00:00Z', extraction: CHAI_POINT_EXTRACTION }, { bill })
    return { fake, r }
  }

  it('reads as the bill, and can be changed again', async () => {
    const user = userEvent.setup()
    const { fake, r } = confirmed()
    renderApp(`/app/receipts/${r.id}`, fake)
    const bill = await screen.findByRole('region', { name: 'The bill' })
    expect(within(bill).getByText('Confirmed 7 Dec 2026')).toBeInTheDocument()
    expect(within(bill).getByText('PB/1188')).toBeInTheDocument()
    expect(within(bill).getByText('Card · VISA ••4821')).toBeInTheDocument()
    expect(within(bill).getByRole('row', { name: /Chicken Biryani 2 × ₹260.00 ₹520.00/ })).toBeInTheDocument()
    expect(within(bill).getByRole('row', { name: /Round-off −₹0.20/ })).toBeInTheDocument()
    expect(within(bill).queryByText(/Confirmed as printed, though/)).not.toBeInTheDocument()

    await user.click(within(bill).getByRole('button', { name: 'Edit' }))
    const form = await screen.findByRole('form', { name: 'Check the receipt' })
    expect(within(form).getByRole('textbox', { name: 'Total' })).toHaveValue('621.80')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await screen.findByRole('region', { name: 'The bill' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Edit' }))
    await user.clear(screen.getByRole('textbox', { name: 'Merchant' }))
    await user.type(screen.getByRole('textbox', { name: 'Merchant' }), 'Paradise, Secunderabad')
    await user.click(screen.getByRole('button', { name: 'Save draft' }))
    await screen.findByText('Draft saved')
    expect(fake.receipts.receipts[0]).toMatchObject({ status: 'review', merchant: 'Paradise, Secunderabad', confirmed_at: null })
    expect(await screen.findByText('To check')).toBeInTheDocument()
  })

  it('is deleted with its photo', async () => {
    const user = userEvent.setup()
    const { fake, r } = confirmed()
    renderApp(`/app/receipts/${r.id}`, fake)
    await screen.findByRole('region', { name: 'The bill' })
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete this receipt?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete receipt' }))
    await waitFor(() => expect(at()).toBe('/app/receipts'))
    expect(screen.getByText('Receipt deleted')).toBeInTheDocument()
    expect(fake.receipts.bucket.remove).toHaveBeenCalledWith([r.image_path])
    expect(fake.receipts.photos.size).toBe(0)
    expect(fake.receipts.receipts).toEqual([])
    expect(await screen.findByText('No receipts yet')).toBeInTheDocument()
  })

  it('deletes just its photo, keeping the receipt', async () => {
    const user = userEvent.setup()
    const { fake, r } = confirmed()
    const path = r.image_path
    renderApp(`/app/receipts/${r.id}`, fake)
    expect(await screen.findByRole('img', { name: 'Photo of the receipt' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete photo' }))
    const dialog = await screen.findByRole('dialog', { name: 'Delete the photo?' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete photo' }))
    expect(await screen.findByText('Photo deleted')).toBeInTheDocument()
    expect(fake.receipts.bucket.remove).toHaveBeenCalledWith([path])
    expect(fake.receipts.photos.size).toBe(0)
    expect(fake.receipts.receipts[0]).toMatchObject({ image_path: null, status: 'confirmed', merchant: 'Paradise Biryani' })
    expect(await screen.findByText('No photo kept with this receipt.')).toBeInTheDocument()
  })

  it('deletes a receipt without a photo without touching storage', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const r = fake.receipts.seed({ status: 'review' }, { bill: PARADISE, photo: false })
    renderApp(`/app/receipts/${r.id}`, fake)
    expect(await screen.findByText('No photo kept with this receipt.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete photo' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Delete this receipt?' })).getByRole('button', { name: 'Delete receipt' }))
    await waitFor(() => expect(at()).toBe('/app/receipts'))
    expect(fake.receipts.bucket.remove).not.toHaveBeenCalled()
    expect(fake.receipts.receipts).toEqual([])
  })

  it('keeps the receipt if its photo could not be deleted', async () => {
    const user = userEvent.setup()
    const { fake, r } = confirmed()
    fake.receipts.failNext('remove', { code: '500', message: 'storage down' })
    renderApp(`/app/receipts/${r.id}`, fake)
    await screen.findByRole('region', { name: 'The bill' })
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete receipt' }))
    expect(await screen.findByText("We couldn't delete the photo. Please try again.")).toBeInTheDocument()
    expect(fake.receipts.receipts).toHaveLength(1)
  })
})

describe('your receipts', () => {
  it('lists them, the newest first, with what each needs', async () => {
    const fake = signedIn()
    fake.receipts.seed({ status: 'confirmed', merchant: 'Paradise Biryani', receipt_date: '2026-12-06', currency: 'INR', total_minor: 62180, created_at: '2026-12-06T20:00:00Z' })
    fake.receipts.seed({ status: 'review', created_at: '2026-12-07T09:00:00Z' }, { photo: false })
    fake.receipts.seed({ status: 'review', merchant: 'Chai Point', receipt_date: '2026-12-07', currency: 'INR', total_minor: 11500, created_at: '2026-12-07T18:00:00Z' })
    renderApp('/app/receipts', fake)
    const list = await screen.findByRole('region', { name: 'Your receipts' })
    await waitFor(() => expect(within(list).getAllByRole('link')).toHaveLength(3))
    expect(within(list).getAllByRole('link').map((l) => l.textContent)).toEqual([
      '🧾Chai Point7 Dec 2026To check₹115.00',
      '🧾Receipt7 Dec 2026To check',
      '🧾Paradise Biryani6 Dec 2026Confirmed₹621.80',
    ])
    expect(screen.getByRole('link', { name: /Scan a receipt/ })).toHaveAttribute('href', '/app/receipts/new')
  })

  it.each(['00000000-0000-4000-8000-000000000999', 'not-a-receipt'])("says when there's no such receipt (%s)", async (id) => {
    renderApp(`/app/receipts/${id}`, signedIn())
    expect(await screen.findByRole('heading', { name: "We couldn't find that receipt" })).toBeInTheDocument()
  })

  it('opens from Expenses', async () => {
    const user = userEvent.setup()
    renderApp('/app/expenses', signedIn())
    expect(await screen.findByRole('link', { name: /Scan bill/ })).toHaveAttribute('href', '/app/receipts/new')
    await user.click(screen.getByRole('link', { name: /Your receipts/ }))
    await waitFor(() => expect(at()).toBe('/app/receipts'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Receipts' })).toBeInTheDocument()
  })
})
