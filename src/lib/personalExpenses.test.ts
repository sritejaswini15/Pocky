import { describe, expect, it, vi } from 'vitest'
import { BUILT_IN_CATEGORIES } from '../../tests/support/personal-categories'
import { formatLedgerDate } from './ledger'
import {
  activeExpenseFilterCount,
  amountRange,
  cannotAttach,
  draftFromReceipt,
  draftOf,
  filterPersonalExpenses,
  groupLookalikes,
  knownMerchants,
  lastPaymentMethod,
  learnedMessage,
  NO_EXPENSE_FILTERS,
  paymentLabel,
  paymentMethodFromReceipt,
  readExpenseFilters,
  savePersonalExpense,
  usedCategories,
  versionChanges,
  writeExpenseFilters,
  type ExpenseFilters,
  type PersonalExpenseVersion,
} from './personalExpenses'
import type { PersonalBooks, PersonalExpense } from './personalLedger'
import type { Receipt } from './receipts'
import type { PockyClient } from './supabase'

const TODAY = '2026-12-10'
const PETS = { id: 'c-pets', name: 'Pet care', emoji: '🐶', builtIn: false, archived: false }
const CATEGORIES = [...BUILT_IN_CATEGORIES, PETS]

let seq = 0
function expense(patch: Partial<PersonalExpense> = {}): PersonalExpense {
  seq += 1
  return {
    id: `e${seq}`,
    title: `Expense ${seq}`,
    description: null,
    category: 'food',
    merchant: null,
    paymentMethod: 'upi',
    amountPaise: 10000,
    date: '2026-12-01',
    status: 'recorded',
    version: 1,
    receiptId: null,
    createdAt: `2026-12-01T10:00:${String(seq % 60).padStart(2, '0')}Z`,
    updatedAt: '2026-12-01T10:00:00Z',
    deletedAt: null,
    ...patch,
  }
}

function receipt(patch: Partial<Receipt> = {}, bill: Partial<Receipt['bill']> = {}): Receipt {
  return {
    id: 'r1',
    status: 'confirmed',
    photo: null,
    extraction: null,
    confirmedAt: '2026-12-08T20:00:00Z',
    createdAt: '2026-12-08T19:00:00Z',
    expense: null,
    personalExpenseId: null,
    bill: {
      merchant: 'Apollo Pharmacy',
      date: '2026-12-08',
      receipt_number: null,
      payment_method: 'Paid by UPI',
      currency: 'INR',
      items: [],
      charges: [],
      subtotal_minor: null,
      round_off_minor: null,
      total_minor: 64050,
      uncertain_fields: [],
      ...bill,
    },
    ...patch,
  } as Receipt
}

describe('payment methods', () => {
  it('labels them, and says when one was never recorded', () => {
    expect(paymentLabel('credit_card')).toBe('Credit card')
    expect(paymentLabel(null)).toBe('Not recorded')
  })

  it('starts a new expense with the one you used last, and offers the merchants you use most', () => {
    expect(lastPaymentMethod([])).toBe('')
    expect(lastPaymentMethod([expense({ paymentMethod: 'cash', createdAt: '2026-12-02T00:00:00Z' }), expense({ paymentMethod: null, createdAt: '2026-12-03T00:00:00Z' })])).toBe('cash')
    expect(knownMerchants([expense({ merchant: 'DMart' }), expense({ merchant: 'Swiggy' }), expense({ merchant: 'dmart' }), expense({ merchant: null })])).toEqual(['DMart', 'Swiggy'])
  })

  it('reads one from a receipt only when it says so clearly', () => {
    expect(paymentMethodFromReceipt('Paid via GPay')).toBe('upi')
    expect(paymentMethodFromReceipt('CASH')).toBe('cash')
    expect(paymentMethodFromReceipt('HDFC Credit Card xx1234')).toBe('credit_card')
    expect(paymentMethodFromReceipt('Debit')).toBe('debit_card')
    expect(paymentMethodFromReceipt('Paytm wallet')).toBe('wallet')
    expect(paymentMethodFromReceipt('NEFT')).toBe('net_banking')
    expect(paymentMethodFromReceipt('VISA')).toBeNull()
    expect(paymentMethodFromReceipt(null)).toBeNull()
  })
})

describe('from a receipt', () => {
  it('fills in the merchant, title, date, total and how it was paid', () => {
    expect(draftFromReceipt(receipt(), TODAY, 'cash')).toEqual({
      title: 'Apollo Pharmacy',
      merchant: 'Apollo Pharmacy',
      amount: '640.50',
      date: '2026-12-08',
      category: '',
      paymentMethod: 'upi',
      note: '',
      receiptId: 'r1',
    })
  })

  it('leaves out what it can’t trust: a total in another currency, a date in the future, an unclear payment', () => {
    const draft = draftFromReceipt(receipt({}, { currency: 'USD', date: '2027-01-01', payment_method: 'VISA', merchant: null }), TODAY, 'cash')
    expect(draft).toMatchObject({ title: 'Receipt', merchant: '', amount: '', date: TODAY, paymentMethod: '' })
    // Nothing on the receipt: the method you used last.
    expect(draftFromReceipt(receipt({}, { payment_method: null }), TODAY, 'cash').paymentMethod).toBe('cash')
  })

  it('is used once: a receipt split in a group, attached elsewhere or not confirmed can’t be attached', () => {
    expect(cannotAttach(receipt())).toBeNull()
    expect(cannotAttach(receipt({ expense: { id: 'x', groupId: 'g', title: 'Dinner', groupName: 'Goa' } as Receipt['expense'] }))).toMatch(/split into a group expense/)
    expect(cannotAttach(receipt({ personalExpenseId: 'e1' }))).toBe('This receipt is already attached to another expense.')
    expect(cannotAttach(receipt({ personalExpenseId: 'e1' }), 'e1')).toBeNull()
    expect(cannotAttach(receipt({ status: 'review' }))).toBe('Check and confirm the receipt first.')
  })

  it('an expense opens in the form as it stands', () => {
    expect(draftOf(expense({ title: 'Vet', amountPaise: 90000, category: 'c-pets', merchant: 'Cessna', paymentMethod: null, description: 'Shots', receiptId: 'r9' }))).toEqual({
      title: 'Vet',
      amount: '900',
      date: '2026-12-01',
      category: 'c-pets',
      merchant: 'Cessna',
      paymentMethod: '',
      note: 'Shots',
      receiptId: 'r9',
    })
  })
})

describe('history filters', () => {
  const list = [
    expense({ id: 'a', title: 'Swiggy dinner', merchant: 'Swiggy', amountPaise: 45000, date: '2026-12-03', category: 'food', paymentMethod: 'upi' }),
    expense({ id: 'b', title: 'Groceries', merchant: 'DMart', amountPaise: 120000, date: '2026-12-01', category: 'groceries', paymentMethod: 'debit_card' }),
    expense({ id: 'c', title: 'Vet', merchant: "Dr. Rao's Clinic", amountPaise: 90000, date: '2026-12-05', category: 'c-pets', paymentMethod: 'cash' }),
    expense({ id: 'd', title: 'Lunch', merchant: null, amountPaise: 25000, date: '2026-12-03', category: 'food', paymentMethod: null }),
    expense({ id: 'x', title: 'Gone', amountPaise: 1000, date: '2026-12-04', status: 'deleted' }),
  ]
  const ids = (f: Partial<ExpenseFilters>) => filterPersonalExpenses(list, { ...NO_EXPENSE_FILTERS, ...f }).map((e) => e.id)

  it('lists recorded expenses newest first (or oldest first), by date then when they were added', () => {
    expect(ids({})).toEqual(['c', 'd', 'a', 'b'])
    expect(ids({ sort: 'oldest' })).toEqual(['b', 'a', 'd', 'c'])
  })

  it('filters by date, category, merchant, amount range and payment method', () => {
    expect(ids({ from: '2026-12-02', to: '2026-12-04' })).toEqual(['d', 'a'])
    expect(ids({ category: 'food' })).toEqual(['d', 'a'])
    expect(ids({ category: 'c-pets' })).toEqual(['c'])
    expect(ids({ merchant: 'rao' })).toEqual(['c'])
    expect(ids({ merchant: 'raos clinic' })).toEqual(['c'])
    expect(ids({ merchant: 'swig' })).toEqual(['a'])
    expect(ids({ min: '400', max: '1,000' })).toEqual(['c', 'a'])
    expect(ids({ min: '900' })).toEqual(['c', 'b'])
    expect(ids({ method: 'cash' })).toEqual(['c'])
    expect(ids({ category: 'food', method: 'upi', min: '300' })).toEqual(['a'])
  })

  it('ignores an amount range that doesn’t make sense, and says why', () => {
    expect(amountRange({ min: 'abc', max: '' })).toEqual({ min: null, max: null, problem: 'Enter amounts in rupees, like 250 or 99.50.' })
    expect(amountRange({ min: '500', max: '100' })).toEqual({ min: null, max: null, problem: 'The lowest amount is more than the highest.' })
    expect(amountRange({ min: '99.50', max: '' })).toEqual({ min: 9950, max: null, problem: null })
    expect(ids({ min: '500', max: '100' })).toHaveLength(4)
  })

  it('round-trips through the address, dropping what doesn’t make sense, and counts what is set', () => {
    const f: ExpenseFilters = { from: '2026-12-01', to: '2026-12-31', category: 'c-pets', merchant: 'Rao', min: '100', max: '', method: 'cash', sort: 'oldest' }
    expect(readExpenseFilters(writeExpenseFilters(f))).toEqual(f)
    expect(writeExpenseFilters(NO_EXPENSE_FILTERS).toString()).toBe('')
    expect(readExpenseFilters(new URLSearchParams('from=yesterday&category=<b>&method=cheque&sort=sideways'))).toEqual(NO_EXPENSE_FILTERS)
    expect(activeExpenseFilterCount(f)).toBe(5)
    expect(activeExpenseFilterCount({ ...NO_EXPENSE_FILTERS, sort: 'oldest' })).toBe(0)
  })

  it('offers the categories in use, in your list’s order', () => {
    expect(usedCategories(list, CATEGORIES).map((c) => c.id)).toEqual(['food', 'groceries', 'c-pets'])
  })
})

describe('versions', () => {
  const v = (patch: Partial<PersonalExpenseVersion>): PersonalExpenseVersion => ({
    version: 1,
    change: 'created',
    title: 'Coffee',
    description: null,
    category: 'food',
    merchant: 'Starbucks',
    paymentMethod: 'upi',
    amountPaise: 32000,
    date: '2026-12-04',
    status: 'recorded',
    createdAt: '2026-12-04T10:00:00Z',
    ...patch,
  })

  it('says what changed, one line per field', () => {
    const after = v({ version: 2, change: 'edited', amountPaise: 36000, category: 'entertainment', merchant: null, paymentMethod: 'credit_card', date: '2026-12-05', description: 'With Priya' })
    expect(versionChanges(v({}), after, CATEGORIES, formatLedgerDate)).toEqual([
      'Amount: ₹320 → ₹360',
      'Date: 4 Dec 2026 → 5 Dec 2026',
      'Category: Food → Entertainment',
      'Merchant: Starbucks → none',
      'Paid by: UPI → Credit card',
      'Note changed',
    ])
    expect(versionChanges(v({ description: 'x' }), v({ version: 2 }), CATEGORIES, formatLedgerDate)).toEqual(['Note removed'])
    expect(versionChanges(v({}), v({ version: 2 }), CATEGORIES, formatLedgerDate)).toEqual([])
  })

  it('says what was learned', () => {
    expect(learnedMessage({ merchant: 'Starbucks', category: 'entertainment' }, CATEGORIES)).toBe("We'll suggest 🎬 Entertainment for Starbucks from now on.")
  })
})

describe('keeping personal and group money apart', () => {
  it('finds a group expense you paid, of the same amount, within a day: maybe the same payment', () => {
    const books = {
      groups: [{ groupId: 'goa', memberId: 'me', name: 'Goa Trip' }],
      expenses: [
        { groupId: 'goa', paidBy: 'me', totalPaise: 90000, expenseDate: '2026-12-05', title: 'Dinner' },
        { groupId: 'goa', paidBy: 'rahul', totalPaise: 90000, expenseDate: '2026-12-05', title: 'Cab' },
        { groupId: 'goa', paidBy: 'me', totalPaise: 90000, expenseDate: '2026-12-08', title: 'Later' },
      ],
    } as unknown as Pick<PersonalBooks, 'groups' | 'expenses'>
    expect(groupLookalikes(books, 90000, '2026-12-06')).toEqual([{ title: 'Dinner', groupName: 'Goa Trip', date: '2026-12-05' }])
    expect(groupLookalikes(books, 90100, '2026-12-05')).toEqual([])
  })
})

describe('saving', () => {
  const values = { title: 'Coffee', amountPaise: 32000, date: '2026-12-04', category: 'food', merchant: 'Starbucks', paymentMethod: 'upi' as const, note: null, receiptId: null }
  const client = (result: { data: unknown; error: unknown }) => ({ rpc: vi.fn(() => Promise.resolve(result)) }) as unknown as PockyClient & { rpc: ReturnType<typeof vi.fn> }

  it('adds with a request id, and edits from the version it was opened at', async () => {
    const c = client({ data: { id: 'e1', version: 1, learned: null }, error: null })
    expect(await savePersonalExpense(c, { id: null, requestId: 'req' }, values)).toEqual({ id: 'e1', version: 1, learned: null })
    expect(c.rpc).toHaveBeenLastCalledWith('save_personal_expense', expect.objectContaining({ p_expense_id: null, p_request_id: 'req', p_base_version: null, p_merchant: 'Starbucks', p_payment_method: 'upi', p_receipt_id: null }))
    await savePersonalExpense(c, { id: 'e1', baseVersion: 3 }, { ...values, receiptId: 'r1' })
    expect(c.rpc).toHaveBeenLastCalledWith('save_personal_expense', expect.objectContaining({ p_expense_id: 'e1', p_request_id: null, p_base_version: 3, p_receipt_id: 'r1' }))
  })

  it('explains a stale edit, and passes on what the database says about receipts and categories', async () => {
    await expect(savePersonalExpense(client({ data: null, error: { code: 'PKY31', message: 'x' } }), { id: 'e1', baseVersion: 1 }, values)).rejects.toThrow(/changed since you opened it/)
    await expect(
      savePersonalExpense(client({ data: null, error: { code: 'PKY28', message: 'This receipt is already attached to another expense.' } }), { id: null, requestId: 'r' }, values),
    ).rejects.toThrow('This receipt is already attached to another expense.')
    await expect(savePersonalExpense(client({ data: null, error: { code: '22023', message: 'Pick one of your categories.' } }), { id: null, requestId: 'r' }, values)).rejects.toThrow(
      'Pick one of your categories.',
    )
    await expect(savePersonalExpense(client({ data: 'not-json', error: null }), { id: null, requestId: 'r' }, values)).rejects.toThrow(/couldn't save/)
  })
})
