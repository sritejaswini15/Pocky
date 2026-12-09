/**
 * Makes the receipt photos the OCR tests read (tests/fixtures/receipts/*.png, *.jpg).
 *
 *   node scripts/make-receipt-fixtures.mjs
 *
 * Each receipt is fictional, typeset in Chromium (Playwright's, already installed for the e2e
 * tests) like a thermal-printer bill, and photographed three ways where it matters: straight, turned
 * a quarter (a photo taken sideways, with no orientation tag), and poorly (on a table, tilted, low
 * contrast, unevenly lit, blurred, noisy, a small JPEG). The images are committed: tests never make
 * them, so OCR results stay the same from run to run. Run this again only to change the receipts,
 * then update what the tests expect.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const OUT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures', 'receipts')
const WIDTH = 46 // characters per line, like an 80 mm thermal printer

const pad = (left, right, width = WIDTH) => `${left}${' '.repeat(Math.max(1, width - left.length - right.length))}${right}`
const center = (text) => `${' '.repeat(Math.max(0, Math.floor((WIDTH - text.length) / 2)))}${text}`
const rule = '-'.repeat(WIDTH)
const row = (name, qty, rate, amount) => `${name.padEnd(22)}${qty.padStart(5)}${rate.padStart(9)}${amount.padStart(10)}`

/** A restaurant tax invoice: CGST + SGST, a discount, a service charge and a round-off. Adds up. */
const RESTAURANT = [
  center('SPICE GARDEN FAMILY RESTAURANT'),
  center('12, MG Road, Indiranagar, Bengaluru 560038'),
  center('Ph: 080 4123 4567'),
  center('GSTIN: 29ABCDE1234F1Z5'),
  center('TAX INVOICE'),
  pad('Bill No: SG/2526/04817', 'Date: 06/12/2026'),
  pad('Table: 7  Covers: 4', 'Time: 20:41'),
  rule,
  row('Item', 'Qty', 'Rate', 'Amount'),
  rule,
  row('Paneer Butter Masala', '2', '280.00', '560.00'),
  row('Butter Naan', '6', '55.00', '330.00'),
  row('Veg Biryani', '1', '240.00', '240.00'),
  row('Masala Papad', '2', '60.00', '120.00'),
  row('Fresh Lime Soda', '4', '90.00', '360.00'),
  row('Gulab Jamun', '2', '80.00', '160.00'),
  rule,
  pad('Sub Total', '1770.00'),
  pad('Discount 10%', '-177.00'),
  pad('CGST @ 2.5%', '39.83'),
  pad('SGST @ 2.5%', '39.83'),
  pad('Service Charge @ 5%', '79.65'),
  pad('Round Off', '-0.31'),
  rule,
  pad('GRAND TOTAL', 'Rs. 1752.00'),
  rule,
  'Paid by: UPI',
  center('Thank you! Visit again.'),
]

/** A supermarket bill: prices include GST (with a summary), a weighed item, a coupon, paid by card. */
const SUPERMARKET = [
  center('FRESH BASKET SUPERMARKET'),
  center('Plot 22, Sector 18, Noida, UP 201301'),
  center('GSTIN: 09AAACF1234K1ZQ'),
  center('TAX INVOICE'),
  pad('Inv No: FB18-221093', 'Dt: 08-12-2026 18:22'),
  'Cashier: Ravi',
  rule,
  row('Particulars', 'Qty', 'Rate', 'Amount'),
  rule,
  row('Toned Milk 1L', '2', '54.00', '108.00'),
  row('Tomato', '0.535', '40.00', '21.40'),
  row('Basmati Rice 5kg', '1', '625.00', '625.00'),
  row('Detergent Powder 1kg', '1', '135.00', '135.00'),
  row('Brown Bread 400g', '1', '45.00', '45.00'),
  rule,
  pad('Items: 5', 'Qty: 5.535'),
  pad('Gross Amount', '934.40'),
  pad('Less: Coupon FRESH50', '50.00'),
  pad('Round Off', '-0.40'),
  pad('Total Payable', '884.00'),
  rule,
  'GST Summary (prices inclusive of GST)',
  pad('GST%   Taxable', 'CGST    SGST'),
  pad('0%     129.40', '0.00    0.00'),
  pad('5%     638.10', '15.95   15.95'),
  pad('18%    114.41', '10.30   10.29'),
  pad('Total GST', '52.49'),
  rule,
  pad('Card VISA XXXX1234', '884.00'),
  pad('You saved', 'Rs. 62.00'),
  center('Thank you for shopping with us'),
]

const page = (lines) => `<!doctype html><html><head><style>
  html, body { margin: 0; background: #fff; }
  #paper {
    display: inline-block; padding: 28px 24px 36px; background: #fff; color: #111;
    font: 600 17px/1.5 Consolas, "Courier New", monospace; white-space: pre;
  }
</style></head><body><div id="paper">${lines.map((l) => l.replace(/&/g, '&amp;').replace(/</g, '&lt;')).join('\n')}</div></body></html>`

/** Runs in the page: the receipt photographed sideways, and badly. Returns data URLs. */
function photographs(source) {
  return new Promise((done) => {
    const img = new Image()
    img.onload = () => {
      const w = img.naturalWidth
      const h = img.naturalHeight

      // A quarter turn clockwise: what a phone saves when it's held sideways and drops the tag.
      const turned = document.createElement('canvas')
      turned.width = h
      turned.height = w
      const t = turned.getContext('2d')
      t.translate(h, 0)
      t.rotate(Math.PI / 2)
      t.drawImage(img, 0, 0)

      // On a wooden table, tilted 2.5°, washed out, unevenly lit, slightly blurred, noisy.
      const scale = 0.72
      const poor = document.createElement('canvas')
      poor.width = Math.round(w * scale + 160)
      poor.height = Math.round(h * scale + 160)
      const p = poor.getContext('2d')
      p.fillStyle = '#6b4f3a'
      p.fillRect(0, 0, poor.width, poor.height)
      p.save()
      p.translate(poor.width / 2, poor.height / 2)
      p.rotate((2.5 * Math.PI) / 180)
      p.filter = 'contrast(0.62) brightness(1.08) blur(0.6px)'
      p.drawImage(img, (-w * scale) / 2, (-h * scale) / 2, w * scale, h * scale)
      p.restore()
      const light = p.createLinearGradient(0, 0, poor.width, poor.height)
      light.addColorStop(0, 'rgba(255,255,255,0.10)')
      light.addColorStop(1, 'rgba(0,0,0,0.22)')
      p.fillStyle = light
      p.fillRect(0, 0, poor.width, poor.height)
      const pixels = p.getImageData(0, 0, poor.width, poor.height)
      let seed = 7
      const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      for (let i = 0; i < pixels.data.length; i += 4) {
        const n = (random() - 0.5) * 36
        pixels.data[i] += n
        pixels.data[i + 1] += n
        pixels.data[i + 2] += n
      }
      p.putImageData(pixels, 0, 0)

      done({ turned: turned.toDataURL('image/png'), poor: poor.toDataURL('image/jpeg', 0.6) })
    }
    img.src = source
  })
}

const fromDataUrl = (url) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64')

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ deviceScaleFactor: 2, viewport: { width: 900, height: 1400 } })
  const tab = await context.newPage()
  for (const [name, lines, variants] of [
    ['restaurant-gst', RESTAURANT, true],
    ['supermarket-inclusive', SUPERMARKET, false],
  ]) {
    await tab.setContent(page(lines))
    const png = await tab.locator('#paper').screenshot({ type: 'png' })
    writeFileSync(resolve(OUT, `${name}.png`), png)
    console.log(`${name}.png  ${png.length} bytes`)
    if (!variants) continue
    const shots = await tab.evaluate(photographs, `data:image/png;base64,${png.toString('base64')}`)
    writeFileSync(resolve(OUT, `${name}-rotated.png`), fromDataUrl(shots.turned))
    writeFileSync(resolve(OUT, `${name}-poor.jpg`), fromDataUrl(shots.poor))
    console.log(`${name}-rotated.png, ${name}-poor.jpg`)
  }

  // A photo with no receipt in it: a few shapes, no text.
  await tab.setContent(`<!doctype html><body style="margin:0"><div id="scene" style="width:600px;height:450px;background:linear-gradient(160deg,#9cc5e8,#3d6f99);position:relative">
    <div style="position:absolute;left:80px;top:220px;width:240px;height:160px;border-radius:50%;background:#4f7f3a"></div>
    <div style="position:absolute;left:330px;top:90px;width:120px;height:120px;border-radius:50%;background:#f6d76b"></div></div></body>`)
  writeFileSync(resolve(OUT, 'no-receipt.png'), await tab.locator('#scene').screenshot({ type: 'png' }))
  console.log('no-receipt.png')
} finally {
  await browser.close()
}
