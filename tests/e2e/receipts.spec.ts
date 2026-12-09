import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BrowserContext, Page } from '@playwright/test'
import type pg from 'pg'
import { readLocalStack } from '../support/local-stack'
import type { SmsSink } from '../support/sms-sink'
import { authPhone } from '../integration/helpers'
import { expect, newPhone, signUp, test } from './fixtures'

/**
 * Scanning receipts in the real app against the local stack, with the real reader: Tesseract
 * (WebAssembly) reads the fixture photos in the browser, from the app's own copy of its code and
 * model, and Pocky's rules find the bill in what it read. Asha checks it, confirms it, keeps a
 * photo or doesn't, and types in a receipt the reader couldn't help with. Every request the
 * browser makes goes to the app or the local Supabase stack: no AI service, no CDN.
 * Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-receipt-${name}.png`, fullPage: true })
}

const fixture = (name: string) => ({
  name,
  mimeType: name.endsWith('.png') ? 'image/png' : 'image/jpeg',
  buffer: readFileSync(join(import.meta.dirname, '..', 'fixtures', 'receipts', name)),
})

/** Every http(s) request the browser makes, its pages and their workers alike. */
function watchRequests(context: BrowserContext) {
  const urls: string[] = []
  context.on('request', (request) => {
    if (/^https?:/.test(request.url())) urls.push(request.url())
  })
  return urls
}

/**
 * Only the app itself and the local Supabase stack: nothing is sent anywhere to be read. (The one
 * other origin is the app's web font, Nunito from Google Fonts, linked in index.html long before
 * receipts: GET requests for a stylesheet and font files, carrying nothing of the receipt.)
 */
function expectOnlyOwnServers(urls: string[]) {
  const allowed = new Set([new URL(test.info().project.use.baseURL!).origin, new URL(readLocalStack().apiUrl).origin])
  const font = (url: URL) =>
    (url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') || (url.origin === 'https://fonts.gstatic.com' && url.pathname.endsWith('.woff2'))
  expect(urls.filter((url) => !allowed.has(new URL(url).origin) && !font(new URL(url)))).toEqual([])
}

async function signedIn(page: Page, sink: SmsSink, db: pg.Client, createdPhones: Set<string>) {
  const phone = newPhone(createdPhones)
  await signUp(page, sink, phone, 'Asha Rao', '🦊')
  const { rows } = await db.query<{ id: string }>('select id from auth.users where phone = $1', [authPhone(phone)])
  return rows[0]!.id
}

/** Presses every "Looks right": the values in this photo were all printed clearly. */
async function checkEverything(page: Page) {
  const form = page.getByRole('form', { name: 'Check the receipt' })
  const buttons = form.getByRole('button', { name: /looks right$/ })
  while ((await buttons.count()) > 0) await buttons.first().click()
  await expect(form.getByText('Check this', { exact: true })).toHaveCount(0)
}

test('scan a receipt on the device, check it and confirm it, without uploading the photo', async ({ page, context, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const requests = watchRequests(context)
  const userId = await signedIn(page, sink, db, createdPhones)

  // From Expenses: Scan bill.
  await page.goto('/app/expenses')
  await page.getByRole('link', { name: 'Scan bill' }).click()
  await expect(page).toHaveURL(/\/app\/receipts\/new$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Scan a receipt' })).toBeVisible()
  await expect(page.getByText(/Pocky reads the receipt on this device/)).toContainText('no AI service is used')
  await expect(page.getByRole('checkbox', { name: 'Keep the photo with the receipt' })).not.toBeChecked()

  // Choose a photo: it is shown, and can be removed and chosen again.
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(fixture('restaurant-gst.png'))
  await expect(page.getByRole('img', { name: 'The receipt you chose' })).toBeVisible()
  await page.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByRole('img', { name: 'The receipt you chose' })).toHaveCount(0)
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(fixture('restaurant-gst.png'))
  await shot(page, '1-chosen')
  await page.getByRole('button', { name: 'Read receipt' }).click()

  // Read in the browser, with progress, and opened to check.
  await expect(page.getByRole('progressbar', { name: 'Reading the receipt' })).toBeVisible()
  await shot(page, '2-reading')
  await expect(page).toHaveURL(/\/app\/receipts\/[0-9a-f-]{36}$/, { timeout: 120_000 })
  const receiptId = page.url().split('/').pop()!
  await expect(page.getByRole('heading', { level: 1, name: 'SPICE GARDEN FAMILY RESTAURANT' })).toBeVisible()
  await expect(page.getByText('To check', { exact: true })).toBeVisible()
  const form = page.getByRole('form', { name: 'Check the receipt' })
  await expect(form.getByRole('textbox', { name: 'Receipt number' })).toHaveValue('SG/2526/04817')
  await expect(form.getByRole('textbox', { name: 'Paid by' })).toHaveValue('UPI')
  await expect(form.getByLabel('Date')).toHaveValue('2026-12-06')
  await expect(form.getByRole('textbox', { name: 'Item 1 name' })).toHaveValue('Paneer Butter Masala')
  await expect(form.getByRole('textbox', { name: 'Item 1 quantity' })).toHaveValue('2')
  await expect(form.getByRole('textbox', { name: 'Item 1 price each' })).toHaveValue('280.00')
  await expect(form.getByRole('textbox', { name: 'Item 6 name' })).toHaveValue('Gulab Jamun')
  await expect(form.getByRole('textbox', { name: 'Item 7 name' })).toHaveCount(0)
  await expect(form.getByRole('textbox', { name: 'Total', exact: true })).toHaveValue('1752.00')
  await expect(page.getByText('Everything adds up.')).toBeVisible()
  // The photo stays on this device; what the reader read can be seen.
  const photo = page.getByRole('img', { name: 'Photo of the receipt' })
  await expect(photo).toBeVisible()
  expect(await photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  await expect(page.getByText('On this device only: not kept with the receipt.')).toBeVisible()
  await page.getByText('What Pocky read').click()
  await expect(page.getByText(/GRAND TOTAL/)).toBeVisible()
  await shot(page, '3-check')

  await checkEverything(page)
  await page.getByRole('button', { name: 'Confirm bill' }).click()
  await expect(page.getByText('✅ Receipt confirmed')).toBeVisible()
  await expect(page.getByRole('region', { name: 'The bill' }).getByRole('row', { name: /Total ₹1,752.00/ })).toBeVisible()
  await shot(page, '4-confirmed')

  // Saved as checked, with how it was read, and no photo anywhere on the server.
  const saved = await db.query(
    "select status, total_minor, image_path, extraction->>'engine' as engine, (extraction->>'rotation')::int as rotation from public.receipts where id = $1",
    [receiptId],
  )
  expect(saved.rows[0]).toMatchObject({ status: 'confirmed', total_minor: '175200', image_path: null, rotation: 0 })
  expect(saved.rows[0].engine).toMatch(/^tesseract\.js /)
  const stored = await db.query("select count(*)::int as n from storage.objects where bucket_id = 'receipts' and name like $1", [`${userId}/%`])
  expect(stored.rows[0]).toEqual({ n: 0 })

  // In her receipts.
  await page.getByRole('link', { name: 'Receipts', exact: true }).click()
  const list = page.getByRole('region', { name: 'Your receipts' })
  await expect(list.getByRole('link')).toHaveCount(1)
  await expect(list.getByRole('link')).toContainText('SPICE GARDEN FAMILY RESTAURANT')
  await expect(list.getByRole('link')).toContainText('₹1,752.00')

  // The reader came from the app itself; nothing went anywhere else.
  expect(requests.some((url) => /\/ocr\/tesseract-core-[\d.]+\//.test(url))).toBe(true)
  expect(requests.some((url) => /\/ocr\/eng-[^/]+\/eng\.traineddata\.gz$/.test(url))).toBe(true)
  expectOnlyOwnServers(requests)
})

test('keep the photo of a receipt photographed sideways, then delete the photo and the receipt', async ({ page, context, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const requests = watchRequests(context)
  const userId = await signedIn(page, sink, db, createdPhones)
  await page.goto('/app/receipts/new')
  await page.getByRole('checkbox', { name: 'Keep the photo with the receipt' }).check()

  // The receipt is turned a quarter clockwise in the photo; Asha turns it upright before reading.
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(fixture('restaurant-gst-rotated.png'))
  await expect(page.getByRole('img', { name: 'The receipt you chose' })).toBeVisible()
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: /Rotate/ }).click()
  await expect(page.getByRole('img', { name: 'The receipt you chose, turned 270°' })).toBeVisible()
  await shot(page, '5-turned')
  await page.getByRole('button', { name: 'Read receipt' }).click()

  await expect(page).toHaveURL(/\/app\/receipts\/[0-9a-f-]{36}$/, { timeout: 120_000 })
  const receiptId = page.url().split('/').pop()!
  await expect(page.getByRole('heading', { level: 1, name: 'SPICE GARDEN FAMILY RESTAURANT' })).toBeVisible()
  await expect(page.getByRole('form', { name: 'Check the receipt' }).getByRole('textbox', { name: 'Total', exact: true })).toHaveValue('1752.00')

  // The photo, upright, kept in her private storage at the receipt's own path.
  const photo = page.getByRole('img', { name: 'Photo of the receipt' })
  await expect(photo).toBeVisible()
  await expect(page.getByText(/Kept with the receipt. Only you can see this photo./)).toBeVisible()
  const size = await photo.evaluate(async (img: HTMLImageElement) => {
    await img.decode()
    return { width: img.naturalWidth, height: img.naturalHeight }
  })
  expect(size.height).toBeGreaterThan(size.width)
  const saved = await db.query("select image_path, image_type, (extraction->>'rotation')::int as rotation from public.receipts where id = $1", [receiptId])
  expect(saved.rows[0]).toEqual({ image_path: `${userId}/${receiptId}.jpg`, image_type: 'image/jpeg', rotation: 270 })
  const stored = () => db.query("select name from storage.objects where bucket_id = 'receipts' and name like $1", [`${userId}/%`])
  expect((await stored()).rows).toEqual([{ name: `${userId}/${receiptId}.jpg` }])
  await shot(page, '6-kept')

  // Delete just the photo: the receipt stays.
  await page.getByRole('button', { name: 'Delete photo' }).click()
  await page.getByRole('dialog', { name: 'Delete the photo?' }).getByRole('button', { name: 'Delete photo' }).click()
  await expect(page.getByText('No photo kept with this receipt.')).toBeVisible()
  expect((await stored()).rows).toEqual([])
  expect((await db.query('select image_path from public.receipts where id = $1', [receiptId])).rows).toEqual([{ image_path: null }])

  // Then the receipt.
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog', { name: 'Delete this receipt?' }).getByRole('button', { name: 'Delete receipt' }).click()
  await expect(page).toHaveURL(/\/app\/receipts$/)
  await expect(page.getByText('No receipts yet')).toBeVisible()
  expectOnlyOwnServers(requests)
})

test('when the photo has no bill in it, type the receipt in instead', async ({ page, context, sink, db, createdPhones }) => {
  test.setTimeout(120_000)
  const requests = watchRequests(context)
  await signedIn(page, sink, db, createdPhones)
  await page.goto('/app/receipts/new')
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(fixture('no-receipt.png'))
  await page.getByRole('button', { name: 'Read receipt' }).click()
  await expect(page.getByText(/Pocky couldn't find a bill in this photo/)).toBeVisible({ timeout: 90_000 })
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
  await shot(page, '7-no-bill')
  await page.getByRole('button', { name: 'Type it in' }).click()

  await expect(page).toHaveURL(/\/app\/receipts\/[0-9a-f-]{36}$/)
  const form = page.getByRole('form', { name: 'Check the receipt' })
  await form.getByRole('textbox', { name: 'Merchant' }).fill('Corner Store')
  await form.getByLabel('Date').fill('2026-12-07')
  await form.getByRole('textbox', { name: 'Item 1 name' }).fill('Milk')
  await form.getByRole('textbox', { name: 'Item 1 amount' }).fill('56')
  await form.getByRole('textbox', { name: 'Total', exact: true }).fill('56')
  // What little was read (here, the currency it assumed) is marked to check, like any reading.
  await checkEverything(page)
  await page.getByRole('button', { name: 'Confirm bill' }).click()
  await expect(page.getByText('✅ Receipt confirmed')).toBeVisible()
  expectOnlyOwnServers(requests)
})

test("when the reader can't start, say so, and type the receipt in", async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(120_000)
  await signedIn(page, sink, db, createdPhones)
  // The reader's model can't be downloaded (offline, say).
  await page.route('**/ocr/eng-*/**', (route) => route.abort('internetdisconnected'))
  await page.goto('/app/receipts/new')
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(fixture('restaurant-gst.png'))
  await page.getByRole('button', { name: 'Read receipt' }).click()
  await expect(page.getByText(/The receipt reader couldn't start/)).toBeVisible({ timeout: 60_000 })
  await shot(page, '8-unavailable')

  await page.getByRole('button', { name: 'Type it in' }).click()
  await expect(page).toHaveURL(/\/app\/receipts\/[0-9a-f-]{36}$/)
  await expect(page.getByText('Type in the bill, then confirm it.')).toBeVisible()
  await expect(page.getByRole('form', { name: 'Check the receipt' }).getByRole('combobox', { name: 'Currency' })).toHaveValue('INR')
})
