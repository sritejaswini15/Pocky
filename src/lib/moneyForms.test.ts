import { describe, expect, it } from 'vitest'
import type { LedgerExpense, LedgerRefund } from './ledger'
import { dateProblem, newPersonalExpenseDraft, readAmount, validatePersonalExpense } from './personalExpenses'
import { describeRefundError, evaluateRefund, newRefundDraft, toRecordRefundRequest } from './refunds'
import { describePaymentError, validatePayment } from './settlements'

const TODAY = '2026-12-08'

describe('personal expense form', () => {
  it('reads amounts in rupees, digit by digit', () => {
    expect(readAmount('1,250.50')).toEqual({ ok: true, paise: 125050 })
    expect(readAmount('')).toEqual({ ok: false, message: 'Enter the amount.' })
    expect(readAmount('0')).toMatchObject({ ok: false })
    expect(readAmount('1.234')).toEqual({ ok: false, message: 'Use at most two decimal places (paise).' })
    expect(readAmount('abc', 'how much came back')).toEqual({ ok: false, message: 'Enter how much came back in rupees, like 250 or 99.50.' })
    expect(readAmount('100000001')).toMatchObject({ ok: false })
  })

  it('checks dates: real, from 2000 (or the expense) on, not in the future', () => {
    expect(dateProblem('2026-12-08', TODAY)).toBeNull()
    expect(dateProblem('2026-12-09', TODAY)).toBe("Pick a date that isn't in the future.")
    expect(dateProblem('1999-12-31', TODAY)).toBe('Pick a date from 2000 onwards.')
    expect(dateProblem('2026-12-04', TODAY, '2026-12-05')).toBe('Pick a date on or after the expense.')
    expect(dateProblem('', TODAY)).toBe('Pick a date.')
  })

  it('tidies what is typed, and says what is wrong with each field', () => {
    expect(
      validatePersonalExpense({ ...newPersonalExpenseDraft(TODAY, 'upi'), title: '  Two   novels ', amount: '450', category: 'shopping', merchant: '  Sapna   Book House ', note: ' ' }, TODAY),
    ).toEqual({
      ok: true,
      values: { title: 'Two novels', amountPaise: 45000, date: TODAY, category: 'shopping', merchant: 'Sapna Book House', paymentMethod: 'upi', note: null, receiptId: null },
    })
    expect(
      validatePersonalExpense({ ...newPersonalExpenseDraft(TODAY), title: 'x'.repeat(61), amount: '', date: '2027-01-01', merchant: 'm'.repeat(81), note: 'n'.repeat(501) }, TODAY),
    ).toEqual({
      ok: false,
      errors: {
        title: 'Keep it to 60 characters.',
        amount: 'Enter the amount.',
        date: "Pick a date that isn't in the future.",
        merchant: "Keep the merchant's name to 80 characters.",
        category: 'Pick a category.',
        paymentMethod: 'Pick how you paid.',
        note: 'Keep the note under 500 characters.',
      },
    })
  })
})

describe('payment form', () => {
  const draft = { direction: 'paid' as const, otherId: 'rahul', amount: '200', date: TODAY, note: ' UPI ' }

  it('turns "I paid them" and "they paid me" into who paid whom', () => {
    expect(validatePayment(draft, 'me', TODAY)).toEqual({ ok: true, values: { fromId: 'me', toId: 'rahul', amountPaise: 20000, date: TODAY, note: 'UPI', method: 'manual' } })
    expect(validatePayment({ ...draft, direction: 'received' }, 'me', TODAY)).toMatchObject({ ok: true, values: { fromId: 'rahul', toId: 'me' } })
  })

  it('needs someone else, an amount and a date', () => {
    expect(validatePayment({ ...draft, otherId: null, amount: '' }, 'me', TODAY)).toEqual({ ok: false, errors: { otherId: 'Choose who you paid.', amount: 'Enter the amount.' } })
    expect(validatePayment({ ...draft, direction: 'received', otherId: 'me' }, 'me', TODAY)).toMatchObject({ ok: false, errors: { otherId: 'Choose who paid you.' } })
  })

  it('explains what the database refused', () => {
    expect(describePaymentError({ code: '42501' }, 'confirm').message).toBe('Only whoever was paid can confirm this payment.')
    expect(describePaymentError({ code: '42501' }, 'cancel').message).toBe('Only whoever recorded this payment can cancel it.')
    expect(describePaymentError({ code: 'PKY18' }, 'decline').message).toBe('This payment has already been confirmed, declined or cancelled.')
    expect(describePaymentError({ code: 'PKY03' }, 'record').message).toBe('This group is archived. Restore it to record or change payments.')
    expect(describePaymentError({ code: 'PGRST301', message: 'JWT expired' }, 'record').message).toBe('Your session has ended. Please sign in again.')
    expect(describePaymentError({ code: 'XX000' }, 'record').message).toBe("We couldn't record the payment. Please try again.")
  })
})

describe('refund form', () => {
  const dinner: LedgerExpense = {
    id: 'dinner',
    title: 'Dinner',
    description: null,
    category: 'food',
    expenseDate: '2026-12-05',
    totalPaise: 90000,
    splitType: 'SPLIT',
    status: 'approved',
    paidBy: 'hari',
    createdBy: null,
    createdByName: null,
    createdAt: '2026-12-05T10:00:00Z',
    participants: ['hari', 'rahul', 'priya'].map((memberId) => ({ memberId, sharePaise: 30000, percentageBasisPoints: null, shareCount: null })),
    items: [],
  }
  const earlier: LedgerRefund = {
    id: 'r1',
    expenseId: 'dinner',
    receivedBy: 'hari',
    amountPaise: 30000,
    date: '2026-12-06',
    note: null,
    recordedBy: null,
    recordedByName: null,
    createdAt: '2026-12-06T10:00:00Z',
    shares: [{ memberId: 'rahul', amountPaise: 30000 }],
  }

  it('starts with whoever paid getting it back, for everyone, today (or the expense’s date)', () => {
    expect(newRefundDraft(dinner, TODAY)).toEqual({ amount: '', receivedBy: 'hari', forEveryone: true, forMembers: [], date: TODAY, note: '' })
    expect(newRefundDraft(dinner, '2026-12-01').date).toBe('2026-12-05')
  })

  it('previews the parts in proportion to what is left of each share, leaving out anyone refunded in full', () => {
    const evaluation = evaluateRefund({ ...newRefundDraft(dinner, TODAY), amount: '300' }, { refunds: [earlier] }, dinner, TODAY)
    expect(evaluation).toMatchObject({
      ok: true,
      amountPaise: 30000,
      plan: { ok: true, parts: [{ memberId: 'hari', amountPaise: 15000 }, { memberId: 'priya', amountPaise: 15000 }] },
    })
    expect(toRecordRefundRequest('g', dinner, 'req', { ...newRefundDraft(dinner, TODAY), amount: '300' }, evaluation)).toEqual({
      groupId: 'g',
      expenseId: 'dinner',
      requestId: 'req',
      amountPaise: 30000,
      receivedBy: 'hari',
      forMembers: null,
      date: TODAY,
      note: null,
    })
  })

  it('refuses more than is left, nobody chosen, and dates before the expense', () => {
    const tooMuch = evaluateRefund({ ...newRefundDraft(dinner, TODAY), amount: '601' }, { refunds: [earlier] }, dinner, TODAY)
    expect(tooMuch.errors.amount).toBe("That's more than is left to refund: at most ₹600 for these people.")
    const nobody = evaluateRefund({ ...newRefundDraft(dinner, TODAY), amount: '10', forEveryone: false }, { refunds: [] }, dinner, TODAY)
    expect(nobody.errors.forMembers).toBe('Pick who the refund is for.')
    const early = evaluateRefund({ ...newRefundDraft(dinner, TODAY), amount: '10', date: '2026-12-04' }, { refunds: [] }, dinner, TODAY)
    expect(early.errors.date).toBe('Pick a date on or after the expense.')
    const rahulOnly = evaluateRefund({ ...newRefundDraft(dinner, TODAY), amount: '10', forEveryone: false, forMembers: ['rahul'] }, { refunds: [earlier] }, dinner, TODAY)
    expect(rahulOnly.errors.amount).toBe('Their shares have already been refunded in full.')
  })

  it('explains what the server refused', () => {
    expect(describeRefundError({ code: 'PKY17' }).message).toBe("That's more than is left to refund on this expense.")
    expect(describeRefundError({ code: 'PKY18' }).message).toBe('Only approved expenses can be refunded.')
    expect(describeRefundError({ code: 'unauthenticated' }).message).toBe('Your session has ended. Please sign in again.')
    expect(describeRefundError(null).message).toBe("We couldn't record the refund. Please try again.")
  })
})
