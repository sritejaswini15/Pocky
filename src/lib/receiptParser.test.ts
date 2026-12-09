import { describe, expect, it } from 'vitest'
import restaurantOcr from '../../tests/fixtures/receipts/restaurant-gst.ocr.json?raw'
import restaurantPoorOcr from '../../tests/fixtures/receipts/restaurant-gst-poor.ocr.json?raw'
import supermarketOcr from '../../tests/fixtures/receipts/supermarket-inclusive.ocr.json?raw'
import { ocrLinesFromText, type OcrLine } from './ocr/types'
import { findDates, parseReceipt, readNumber } from './receiptParser'
import { checkBill } from './receipts'

const ocr = (json: string) => (JSON.parse(json) as { lines: OcrLine[] }).lines
const parse = (text: string, confidence = 95) => parseReceipt(ocrLinesFromText(text, confidence), { today: '2026-12-09' })
const items = (bill: { items: { name: string; quantity: number | null; unit_price_minor: number | null; line_total_minor: number | null }[] }) =>
  bill.items.map((i) => [i.name, i.quantity, i.unit_price_minor, i.line_total_minor])
const charges = (bill: { charges: { kind: string; label: string; amount_minor: number | null; included: boolean }[] }) =>
  bill.charges.map((c) => [c.kind, c.label, c.amount_minor, c.included])

describe('numbers as printed', () => {
  it('reads Indian amounts, currency marks and signs', () => {
    const value = (t: string) => {
      const n = readNumber(t)
      return n && `${n.sign < 0 ? '-' : ''}${n.int}${n.frac ? `.${n.frac}` : ''}${n.fixed ? ' (fixed)' : ''}`
    }
    expect(value('1,77,000.00')).toBe('177000.00')
    expect(value('177,000.50')).toBe('177000.50')
    expect(value('Rs.120')).toBe('120')
    expect(value('₹1752.00')).toBe('1752.00')
    expect(value('120/-')).toBe('120')
    expect(value('-0.40')).toBe('-0.40')
    expect(value('(0.40)')).toBe('-0.40')
    expect(value('0.40-')).toBe('-0.40')
    expect(value('0.535')).toBe('0.535')
    expect(value('.75')).toBe('.75')
  })

  it("reads OCR's letters for digits, and says so", () => {
    expect(readNumber('3O.00')).toMatchObject({ int: '30', frac: '00', fixed: true })
    expect(readNumber('1l0.00')).toMatchObject({ int: '110', frac: '00', fixed: true })
    expect(readNumber('39,83')).toMatchObject({ int: '39', frac: '83', fixed: true })
  })

  it('leaves alone what is not a number', () => {
    for (const t of ['abc', '5kg', '2.5%', '06/12/2026', '20:41', '1.2.3', 'SG/2526', 'OOO', 'B12', '12.3456', 'Total']) expect(readNumber(t)).toBeNull()
  })
})

describe('dates', () => {
  it('reads the ways receipts print them, day first as in India', () => {
    expect(findDates('Date: 06/12/2026').map((d) => [d.date, d.ambiguous])).toEqual([['2026-12-06', true]])
    expect(findDates('Dt: 08-12-2026 18:22')[0]?.date).toBe('2026-12-08')
    expect(findDates('05.12.26')[0]?.date).toBe('2026-12-05')
    expect(findDates('Date: 2026-12-03')[0]).toMatchObject({ date: '2026-12-03', ambiguous: false })
    expect(findDates('07-Dec-2026')[0]?.date).toBe('2026-12-07')
    expect(findDates('12 Dec 2026 09:15 AM')[0]?.date).toBe('2026-12-12')
    expect(findDates('December 1st, 2026')[0]?.date).toBe('2026-12-01')
    expect(findDates('Dec 12, 2026')[0]?.date).toBe('2026-12-12')
    // Month first only when day first can't be a date.
    expect(findDates('12/25/2026')[0]).toMatchObject({ date: '2026-12-25', ambiguous: true })
  })

  it("doesn't take other numbers for dates", () => {
    for (const t of ['31/02/2026', 'Ph: 080 4123 4567', '2 Mars 20.00', 'Bill No: SG/2526/04817', '2 x 180.00', 'Time: 20:41']) expect(findDates(t)).toEqual([])
  })
})

describe('a restaurant tax invoice (OCR of tests/fixtures/receipts/restaurant-gst.png)', () => {
  const { bill, usable, confidence } = parseReceipt(ocr(restaurantOcr), { today: '2026-12-09' })

  it('finds the header: merchant, date, bill number, payment and currency', () => {
    expect(usable).toBe(true)
    expect(confidence).toBeGreaterThan(85)
    expect(bill).toMatchObject({
      merchant: 'SPICE GARDEN FAMILY RESTAURANT',
      date: '2026-12-06',
      receipt_number: 'SG/2526/04817',
      payment_method: 'UPI',
      currency: 'INR',
    })
  })

  it('finds every item with its quantity, price each and amount', () => {
    expect(items(bill)).toEqual([
      ['Paneer Butter Masala', 2, 28000, 56000],
      ['Butter Naan', 6, 5500, 33000],
      ['Veg Biryani', 1, 24000, 24000],
      ['Masala Papad', 2, 6000, 12000],
      ['Fresh Lime Soda', 4, 9000, 36000],
      ['Gulab Jamun', 2, 8000, 16000],
    ])
    expect(bill.items.every((i) => !i.uncertain)).toBe(true)
  })

  it('finds the subtotal, the discount, CGST and SGST, the service charge, the round-off and the total', () => {
    expect(bill.subtotal_minor).toBe(177000)
    expect(charges(bill)).toEqual([
      ['discount', 'Discount 10%', 17700, false],
      ['tax', 'CGST @ 2.5%', 3983, false],
      ['tax', 'SGST @ 2.5%', 3983, false],
      ['service_charge', 'Service Charge @ 5%', 7965, false],
    ])
    expect(bill.round_off_minor).toBe(-31)
    expect(bill.total_minor).toBe(175200)
    expect(checkBill(bill)).toEqual([])
  })

  it('marks what OCR was unsure of: here only the round-off (78% confident)', () => {
    expect(bill.uncertain_fields).toEqual(['round_off'])
  })
})

describe('the same bill, photographed poorly (tilted, washed out, noisy)', () => {
  const { bill } = parseReceipt(ocr(restaurantPoorOcr), { today: '2026-12-09' })

  it('still reads it, and marks the line and the date OCR struggled with', () => {
    expect(items(bill)).toEqual([
      ['Paneer Butter Masala', 2, 28000, 56000],
      ['Butter Naan', 6, 5500, 33000],
      ['Veg Biryani', 1, 24000, 24000],
      ['Masala Papad', 2, 6000, 12000],
      ['Fresh Lime Soda', 4, 9000, 36000],
      ['Gulab Jamun', 2, 8000, 16000],
    ])
    expect(bill.items.map((i) => i.uncertain)).toEqual([false, false, true, false, false, false])
    expect(bill.uncertain_fields).toEqual(['date'])
    expect(bill.total_minor).toBe(175200)
    expect(checkBill(bill)).toEqual([])
  })
})

describe('a supermarket bill with prices inclusive of GST (OCR of supermarket-inclusive.png)', () => {
  const { bill } = parseReceipt(ocr(supermarketOcr), { today: '2026-12-09' })

  it('reads weighed items, a coupon, the round-off and the total; the GST summary is not items', () => {
    expect(bill).toMatchObject({
      merchant: 'FRESH BASKET SUPERMARKET',
      date: '2026-12-08',
      receipt_number: 'FB18-221093',
      payment_method: 'Card · VISA ••1234',
      currency: 'INR',
      subtotal_minor: 93440,
      round_off_minor: -40,
      total_minor: 88400,
    })
    expect(items(bill)).toEqual([
      ['Toned Milk 1L', 2, 5400, 10800],
      ['Tomato', 0.535, 4000, 2140],
      ['Basmati Rice 5kg', 1, 62500, 62500],
      ['Detergent Powder 1kg', 1, 13500, 13500],
      ['Brown Bread 400g', 1, 4500, 4500],
    ])
  })

  it('keeps the GST as already included in the prices, as printed, so it is not added again', () => {
    expect(charges(bill)).toEqual([
      ['discount', 'Coupon FRESH50', 5000, false],
      ['tax', 'Total GST', 5249, true],
    ])
    expect(bill.charges.every((c) => !c.uncertain)).toBe(true)
    expect(checkBill(bill)).toEqual([])
  })
})

describe('other Indian receipt formats', () => {
  it('a café bill with items over two lines, and a card payment', () => {
    const { bill } = parse(`
THE BREW ROOM
80 Feet Road, Koramangala, Bengaluru
Order #A-1042
02 Dec 2026 09:15 AM
Cappuccino
  2 x 180.00              360.00
Blueberry Muffin
  1 x 150.00              150.00
Cold Coffee Large         220.00
Item Total                730.00
CGST 2.5%                  18.25
SGST 2.5%                  18.25
Total                     766.50
Paid via Card **** 4821`)
    expect(bill).toMatchObject({ merchant: 'THE BREW ROOM', date: '2026-12-02', receipt_number: 'A-1042', payment_method: 'Card · ••4821', currency: 'INR' })
    expect(items(bill)).toEqual([
      ['Cappuccino', 2, 18000, 36000],
      ['Blueberry Muffin', 1, 15000, 15000],
      ['Cold Coffee Large', null, null, 22000],
    ])
    expect(bill.subtotal_minor).toBe(73000)
    expect(charges(bill)).toEqual([
      ['tax', 'CGST 2.5%', 1825, false],
      ['tax', 'SGST 2.5%', 1825, false],
    ])
    expect(bill.total_minor).toBe(76650)
    expect(checkBill(bill)).toEqual([])
    expect(bill.uncertain_fields).toEqual([])
  })

  it('a food delivery order: quantities before the names, packing, delivery and platform fees, a coupon', () => {
    const { bill } = parse(`
Order Summary
Biryani Blues
Order ID: 182736451
Date: 07-Dec-2026
1 x Hyderabadi Chicken Biryani     349.00
2 x Mirchi Ka Salan                120.00
Item Total                         469.00
Packaging Charges                   25.00
Delivery Fee                        39.00
Platform Fee                         5.00
Discount (WELCOME50)               -50.00
Taxes (GST 5%)                      24.70
Grand Total                        512.70
Paid via UPI (PhonePe)`)
    expect(bill).toMatchObject({ merchant: 'Biryani Blues', date: '2026-12-07', receipt_number: '182736451', payment_method: 'UPI · PhonePe' })
    expect(items(bill)).toEqual([
      ['Hyderabadi Chicken Biryani', 1, null, 34900],
      ['Mirchi Ka Salan', 2, null, 12000],
    ])
    expect(charges(bill)).toEqual([
      ['packing_fee', 'Packaging Charges', 2500, false],
      ['delivery_fee', 'Delivery Fee', 3900, false],
      ['other_fee', 'Platform Fee', 500, false],
      ['discount', 'Discount (WELCOME50)', 5000, false],
      ['tax', 'Taxes (GST 5%)', 2470, false],
    ])
    expect(bill.subtotal_minor).toBe(46900)
    expect(bill.total_minor).toBe(51270)
    expect(checkBill(bill)).toEqual([])
  })

  it('a pharmacy invoice: serial numbers and HSN codes, IGST included in the prices, cash and change', () => {
    const { bill } = parse(`
CARE WELL PHARMACY
Shop 4, Lake View Complex, Pune 411001
GSTIN: 27AAKFC4321M1Z2
Invoice No: CW-7781    Date: 2026-12-03
Sl Description          HSN   Qty   Rate   Amount
1  Paracetamol 650mg    3004   2   30.50    61.00
2  Cough Syrup 100ml    3004   1  112.00   112.00
3  Crepe Bandage        3005   1   40.00    40.00
Gross Total                              213.00
IGST @ 12% (incl.)                        22.82
Net Payable                              213.00
Cash                                     500.00
Change                                   287.00`)
    expect(bill).toMatchObject({ merchant: 'CARE WELL PHARMACY', date: '2026-12-03', receipt_number: 'CW-7781', payment_method: 'Cash' })
    expect(items(bill)).toEqual([
      ['Paracetamol 650mg', 2, 3050, 6100],
      ['Cough Syrup 100ml', 1, 11200, 11200],
      ['Crepe Bandage', 1, 4000, 4000],
    ])
    expect(charges(bill)).toEqual([['tax', 'IGST @ 12% (incl.)', 2282, true]])
    expect(bill.subtotal_minor).toBe(21300)
    expect(bill.total_minor).toBe(21300)
    expect(checkBill(bill)).toEqual([])
  })

  it('a bill with integer amounts (no paise) and a quantity before the name', () => {
    const { bill } = parse(`
Sri Krishna Sweets
Date 04/12/2026
2 Samosa        30
Jalebi 250g     90
Kaju Katli 2 450 900
Total          1020`)
    expect(items(bill)).toEqual([
      ['Samosa', 2, null, 3000],
      ['Jalebi 250g', null, null, 9000],
      ['Kaju Katli', 2, 45000, 90000],
    ])
    expect(bill.total_minor).toBe(102000)
    expect(checkBill(bill)).toEqual([])
  })
})

describe('what it is unsure of', () => {
  it('marks values whose characters OCR mistook or was unsure of, and taxes it had to judge as included', () => {
    const { bill } = parse(`
ANNAPOORNA MESS
Date: 05/12/26
Meals                2   120.00   240.00
Curd                 1    30.00    3O.00
Sweet Pongal         1    60.00    ~60.00~
SUB T0TAL                         33O.00
CGST 2.5%                           7.86
SGST 2.5%                           7.86
TOTAL                             33O.00`)
    expect(bill.merchant).toBe('ANNAPOORNA MESS')
    expect(bill.date).toBe('2026-12-05')
    expect(items(bill)).toEqual([
      ['Meals', 2, 12000, 24000],
      ['Curd', 1, 3000, 3000],
      ['Sweet Pongal', 1, 6000, 6000],
    ])
    expect(bill.items.map((i) => i.uncertain)).toEqual([false, true, true])
    expect(bill.subtotal_minor).toBe(33000)
    expect(bill.total_minor).toBe(33000)
    expect(bill.uncertain_fields).toEqual(['subtotal', 'total'])
    // 330 + 7.86 + 7.86 isn't 330: the taxes must already be in the prices. Judged, so marked.
    expect(charges(bill)).toEqual([
      ['tax', 'CGST 2.5%', 786, true],
      ['tax', 'SGST 2.5%', 786, true],
    ])
    expect(bill.charges.every((c) => c.uncertain)).toBe(true)
  })

  it('gives a round-off printed without a sign the sign that makes the bill add up, and marks it', () => {
    const { bill } = parse(`
HOTEL SARAVANA
Bill No 4521   Date 01-12-2026
Idli                2   30.00   60.00
Masala Dosa         1   80.00   80.00
Filter Coffee       2   25.00   50.00
Total Amount                   190.00
CGST 2.5%                        4.75
SGST 2.5%                        4.75
Round Off                        0.50
Net Amount                     199.00`)
    expect(bill.receipt_number).toBe('4521')
    expect(bill.total_minor).toBe(19900)
    expect(bill.round_off_minor).toBe(-50)
    expect(bill.uncertain_fields).toContain('round_off')
    expect(checkBill(bill)).toEqual([])
  })

  it('never changes a value to make the bill add up: a wrong line stays wrong, for its owner to see', () => {
    const { bill } = parse(`
Paradise Biryani
Date: 06/12/2026
Chicken Biryani     2   260.00   540.00
Double Ka Meetha    1   120.00   120.00
Sub Total                        660.00
Grand Total                      660.00`)
    expect(items(bill)[0]).toEqual(['Chicken Biryani', 2, 26000, 54000])
    expect(bill.items[0]!.uncertain).toBe(true)
    expect(checkBill(bill).map((c) => c.kind)).toEqual(['line'])
  })

  it('marks a date in the future, and a currency it had to assume', () => {
    const { bill } = parse(`
Corner Store
Date: 24/12/2026
Bread     45.00
Total     45.00`)
    expect(bill.uncertain_fields).toEqual(expect.arrayContaining(['date', 'currency']))
    expect(bill.currency).toBe('INR')
  })

  it('takes the largest amount below the items as the total only when no total is printed, and marks it', () => {
    const { bill } = parse(`
Tea Stall
Date: 02/12/2026
Tea  2  15.00  30.00
Bun  1  20.00  20.00
CGST 2.5%  1.25
SGST 2.5%  1.25
          52.50`)
    expect(bill.total_minor).toBe(5250)
    expect(bill.uncertain_fields).toContain('total')
  })
})

describe('when there is no bill to read', () => {
  it('says so for text that is not a receipt, and for nothing at all', () => {
    expect(parse('Chapter 3\nThe quick brown fox jumps over the lazy dog.').usable).toBe(false)
    const empty = parseReceipt([])
    expect(empty.usable).toBe(false)
    expect(empty.bill.items).toEqual([])
    expect(empty.confidence).toBeNull()
  })

  it('does not take the address, phone number or GSTIN for items', () => {
    const { bill } = parse(`
Lakshmi Stores
14, Gandhi Road, Chennai 600017
Ph: 044 2434 5678
GSTIN: 33AAAPL1234C1ZV
Rice 5kg      1   350.00   350.00
Total                      350.00`)
    expect(items(bill)).toEqual([['Rice 5kg', 1, 35000, 35000]])
  })
})
