import { describe, expect, it } from 'vitest'
import {
  billToDraft,
  blankDraft,
  checkBill,
  confirmProblems,
  describeCheck,
  draftToBill,
  formatMinor,
  minorToInput,
  parseAmount,
  parseQuantity,
  quantityToInput,
  uncertainCount,
  type ReceiptBill,
} from './receipts'

const paradise = (patch: Partial<ReceiptBill> = {}): ReceiptBill => ({
  merchant: 'Paradise Biryani',
  date: '2026-12-06',
  receipt_number: 'PB/1188',
  payment_method: 'UPI',
  currency: 'INR',
  items: [
    { name: 'Chicken Biryani', quantity: 2, unit_price_minor: 26000, line_total_minor: 52000, uncertain: false },
    { name: 'Double Ka Meetha', quantity: null, unit_price_minor: null, line_total_minor: 12000, uncertain: true },
  ],
  charges: [
    { kind: 'tax', label: 'CGST 2.5%', amount_minor: 1600, included: false, uncertain: false },
    { kind: 'tax', label: 'SGST 2.5%', amount_minor: 1600, included: false, uncertain: false },
    { kind: 'discount', label: 'Weekend offer', amount_minor: 5000, included: false, uncertain: false },
  ],
  subtotal_minor: 64000,
  round_off_minor: -20,
  total_minor: 62180,
  uncertain_fields: ['date'],
  ...patch,
})

describe('amounts as typed', () => {
  it('reads rupees and paise digit by digit', () => {
    expect(parseAmount('1,250')).toEqual({ ok: true, minor: 125000 })
    expect(parseAmount('₹ 1250.5')).toEqual({ ok: true, minor: 125050 })
    expect(parseAmount('Rs. 99.99')).toEqual({ ok: true, minor: 9999 })
    expect(parseAmount('.75')).toEqual({ ok: true, minor: 75 })
    expect(parseAmount('')).toEqual({ ok: true, minor: null })
    expect(parseAmount('  ')).toEqual({ ok: true, minor: null })
  })

  it('takes a minus sign only where it means something', () => {
    expect(parseAmount('-0.40', { allowNegative: true })).toEqual({ ok: true, minor: -40 })
    expect(parseAmount('-0.40')).toEqual({ ok: false, reason: 'negative' })
    expect(parseAmount('-0')).toEqual({ ok: true, minor: -0 })
  })

  it('refuses what is not an amount', () => {
    expect(parseAmount('12.345')).toEqual({ ok: false, reason: 'precision' })
    expect(parseAmount('12a')).toEqual({ ok: false, reason: 'invalid' })
    expect(parseAmount('.')).toEqual({ ok: false, reason: 'invalid' })
    expect(parseAmount('100000000.01')).toEqual({ ok: false, reason: 'range' })
  })

  it('writes amounts back the way they are typed', () => {
    expect(minorToInput(125050)).toBe('1250.50')
    expect(minorToInput(-40)).toBe('-0.40')
    expect(minorToInput(0)).toBe('0.00')
    expect(minorToInput(null)).toBe('')
  })

  it('reads quantities with up to three decimal places', () => {
    expect(parseQuantity('2')).toEqual({ ok: true, quantity: 2 })
    expect(parseQuantity('0.535')).toEqual({ ok: true, quantity: 0.535 })
    expect(parseQuantity('')).toEqual({ ok: true, quantity: null })
    expect(parseQuantity('0')).toEqual({ ok: false })
    expect(parseQuantity('1.2345')).toEqual({ ok: false })
    expect(parseQuantity('-1')).toEqual({ ok: false })
    expect(quantityToInput(0.535)).toBe('0.535')
    expect(quantityToInput(2)).toBe('2')
    expect(quantityToInput(1.5)).toBe('1.5')
    expect(quantityToInput(null)).toBe('')
  })

  it('shows money in the receipt currency', () => {
    expect(formatMinor(12345678, 'INR')).toBe('₹1,23,456.78')
    expect(formatMinor(-40, 'INR')).toBe('-₹0.40')
    expect(formatMinor(250000, 'USD')).toBe('$2,500.00')
    expect(formatMinor(500, null)).toBe('₹5.00')
    expect(formatMinor(500, 'XYZ')).toMatch(/^XYZ\s?5\.00$/)
  })
})

describe('the draft', () => {
  it('shows the bill as typed values, and gives the same bill back', () => {
    const bill = paradise()
    const draft = billToDraft(bill)
    expect(draft.items[0]).toMatchObject({ name: 'Chicken Biryani', quantity: '2', unitPrice: '260.00', lineTotal: '520.00', uncertain: false })
    expect(draft.items[1]).toMatchObject({ quantity: '', unitPrice: '', lineTotal: '120.00', uncertain: true })
    expect(draft.roundOff).toBe('-0.20')
    expect(draftToBill(draft)).toEqual({ ok: true, bill })
  })

  it('keeps what you typed, as typed: nothing is worked out for you', () => {
    const draft = billToDraft(paradise())
    draft.items[0]!.lineTotal = '999'
    draft.total = '1'
    const made = draftToBill(draft)
    expect(made.ok && made.bill.items[0]!.line_total_minor).toBe(99900)
    expect(made.ok && made.bill.total_minor).toBe(100)
  })

  it('says which values it cannot read', () => {
    const draft = billToDraft(paradise())
    draft.items[0]!.unitPrice = '26o'
    draft.items[1]!.quantity = 'two'
    draft.charges[2]!.amount = '-50'
    draft.subtotal = '640.001'
    draft.currency = 'Rupees'
    const made = draftToBill(draft)
    expect(made).toEqual({
      ok: false,
      errors: {
        [`items.${draft.items[0]!.key}.unitPrice`]: 'Enter an amount like 120.50.',
        [`items.${draft.items[1]!.key}.quantity`]: 'Enter a quantity like 2 or 0.5.',
        [`charges.${draft.charges[2]!.key}.amount`]: 'Enter it without a minus sign.',
        subtotal: 'Use at most two decimal places.',
        currency: 'Use a three-letter code such as INR.',
      },
    })
  })

  it('saves a half-done draft, but confirms only a complete bill', () => {
    const draft = blankDraft()
    const made = draftToBill(draft)
    expect(made.ok).toBe(true)
    if (!made.ok) return
    expect(made.bill).toMatchObject({ currency: 'INR', items: [{ name: '', line_total_minor: null }], total_minor: null })
    expect(confirmProblems(draft, made.bill, '2026-12-08')).toEqual({
      [`items.${draft.items[0]!.key}.name`]: 'Give the item a name.',
      [`items.${draft.items[0]!.key}.lineTotal`]: 'Enter the amount.',
      date: "Enter the receipt's date.",
      total: "Enter the receipt's total.",
    })
    const done = billToDraft(paradise())
    const doneBill = draftToBill(done)
    expect(doneBill.ok && confirmProblems(done, doneBill.bill, '2026-12-08')).toEqual({})
    expect(doneBill.ok && confirmProblems(done, { ...doneBill.bill, date: '2026-12-09' }, '2026-12-08')).toEqual({
      date: 'The date must be after 2000 and not in the future.',
    })
  })

  it('counts what Pocky was unsure of', () => {
    expect(uncertainCount(billToDraft(paradise()))).toBe(2)
  })

  it('keeps the receipt number and how it was paid, and says when they are too long', () => {
    const draft = billToDraft(paradise())
    expect([draft.receiptNumber, draft.paymentMethod]).toEqual(['PB/1188', 'UPI'])
    draft.receiptNumber = '  PB / 1188  '
    draft.paymentMethod = ''
    const made = draftToBill(draft)
    expect(made.ok && [made.bill.receipt_number, made.bill.payment_method]).toEqual(['PB / 1188', null])
    draft.receiptNumber = 'x'.repeat(41)
    draft.paymentMethod = 'y'.repeat(41)
    expect(draftToBill(draft)).toMatchObject({ ok: false, errors: { receiptNumber: 'Keep it to 40 characters.', paymentMethod: 'Keep it to 40 characters.' } })
  })
})

describe('checkBill', () => {
  it('finds nothing wrong with a bill that adds up', () => {
    // 520 + 120 = 640; 640 + 16 + 16 − 50 − 0.20 = 621.80
    expect(checkBill(paradise())).toEqual([])
  })

  it('checks quantity × unit price = line total, exactly, allowing receipts their rounding', () => {
    const wrong = paradise({ items: [{ name: 'Biryani', quantity: 2, unit_price_minor: 26000, line_total_minor: 54000, uncertain: false }], subtotal_minor: null, total_minor: null })
    expect(checkBill(wrong)).toEqual([{ kind: 'line', index: 0, quantityThousandths: 2000, unitPriceMinor: 26000, expectedMinor: 52000, foundMinor: 54000 }])
    // 0.333 kg × ₹90 = ₹29.97; 0.535 kg × ₹99.99 = ₹53.49465, printed as ₹53.49 or ₹53.50.
    const rounding = paradise({
      items: [
        { name: 'Grapes', quantity: 0.333, unit_price_minor: 9000, line_total_minor: 2997, uncertain: false },
        { name: 'Dates', quantity: 0.535, unit_price_minor: 9999, line_total_minor: 5349, uncertain: false },
        { name: 'Figs', quantity: 0.535, unit_price_minor: 9999, line_total_minor: 5350, uncertain: false },
      ],
      subtotal_minor: null,
      total_minor: null,
    })
    expect(checkBill(rounding)).toEqual([])
    // Without a quantity, the price is for one.
    const noQuantity = paradise({ items: [{ name: 'Tea', quantity: null, unit_price_minor: 2000, line_total_minor: 4000, uncertain: false }], subtotal_minor: null, total_minor: null })
    expect(checkBill(noQuantity)).toMatchObject([{ kind: 'line', quantityThousandths: 1000, expectedMinor: 2000 }])
  })

  it('checks the items add up to the subtotal', () => {
    const checks = checkBill(paradise({ subtotal_minor: 66000, total_minor: 64180 }))
    expect(checks).toEqual([{ kind: 'subtotal', expectedMinor: 64000, foundMinor: 66000 }])
  })

  it('checks subtotal + charges − discounts ± round-off = total, leaving out taxes already in the prices', () => {
    const bill = paradise({
      charges: [
        { kind: 'tax', label: 'GST (incl.)', amount_minor: 3048, included: true, uncertain: false },
        { kind: 'service_charge', label: 'Service charge', amount_minor: 3200, included: false, uncertain: false },
        { kind: 'packing_fee', label: 'Packing', amount_minor: 1000, included: false, uncertain: false },
        { kind: 'delivery_fee', label: 'Delivery', amount_minor: 3000, included: false, uncertain: false },
        { kind: 'discount', label: 'Coupon', amount_minor: 10000, included: false, uncertain: false },
      ],
      round_off_minor: 30,
      total_minor: 62000,
    })
    const [check] = checkBill(bill)
    expect(check).toEqual({ kind: 'total', baseMinor: 64000, chargesMinor: 7200, discountsMinor: 10000, roundOffMinor: 30, expectedMinor: 61230, foundMinor: 62000 })
    expect(describeCheck(check!, bill)).toBe('₹640.00 (subtotal) + ₹72.00 taxes and charges − ₹100.00 discounts + ₹0.30 round-off is ₹612.30, but the total says ₹620.00.')
  })

  it('uses the items when no subtotal is printed', () => {
    const [check] = checkBill(paradise({ subtotal_minor: null, total_minor: 70000 }))
    expect(check).toMatchObject({ kind: 'total', baseMinor: 64000 })
    expect(describeCheck(check!, paradise({ subtotal_minor: null }))).toContain('₹640.00 (the items)')
  })

  it('checks nothing it cannot work out: missing values are for confirming to catch', () => {
    const missing = paradise({
      items: [
        { name: 'Biryani', quantity: 2, unit_price_minor: 26000, line_total_minor: null, uncertain: false },
        { name: 'Raita', quantity: 1, unit_price_minor: null, line_total_minor: 4000, uncertain: false },
      ],
    })
    expect(checkBill(missing)).toEqual([])
    expect(checkBill(paradise({ total_minor: null }))).toEqual([])
    expect(checkBill(paradise({ charges: [{ kind: 'tax', label: 'GST', amount_minor: null, included: false, uncertain: false }] }))).toEqual([])
  })

  it('says what does not add up in words', () => {
    const bill = paradise()
    expect(describeCheck({ kind: 'line', index: 0, quantityThousandths: 2000, unitPriceMinor: 26000, expectedMinor: 52000, foundMinor: 54000 }, bill)).toBe(
      '2 × ₹260.00 is ₹520.00, but the line says ₹540.00.',
    )
    expect(describeCheck({ kind: 'subtotal', expectedMinor: 64000, foundMinor: 66000 }, bill)).toBe('The items add up to ₹640.00, but the subtotal says ₹660.00.')
    expect(describeCheck({ kind: 'total', baseMinor: 1000, chargesMinor: 0, discountsMinor: 0, roundOffMinor: -40, expectedMinor: 960, foundMinor: 1000 }, bill)).toBe(
      '₹10.00 (subtotal) − ₹0.40 round-off is ₹9.60, but the total says ₹10.00.',
    )
  })
})
