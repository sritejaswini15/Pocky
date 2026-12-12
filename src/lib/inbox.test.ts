import { describe, expect, it } from 'vitest'
import { newExpenseDraft } from './expenses'
import {
  cannotClassify,
  groupDraftFromTransaction,
  importSummary,
  linesText,
  parseInbox,
  personalDraftFromTransaction,
  signedAmount,
  sourceLabel,
  statusLabel,
  transactionName,
  validateManualTransaction,
  newManualTransactionDraft,
} from './inbox'

/* The transaction inbox's logic (Phase 11): reading what get_inbox returns, how a transaction
   reads, and the expense forms started from one. */

const TODAY = '2026-12-12'

const row = (patch: Record<string, unknown> = {}) => ({
  id: 't1',
  source: 'csv',
  import: { id: 'i1', file_name: 'nov.csv', account_label: 'HDFC savings' },
  line: 7,
  date: '2026-11-03',
  direction: 'debit',
  amount_paise: 45_000,
  counterparty: 'Swiggy',
  description: 'UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment',
  reference: '412345678901',
  status: 'unclassified',
  ignored_reason: null,
  classified_at: null,
  created_at: '2026-12-01T10:00:00Z',
  duplicate_of: null,
  personal_expense: null,
  group_expense: null,
  recorded: [],
  ...patch,
})

describe('reading the inbox', () => {
  it('turns get_inbox into transactions', () => {
    const inbox = parseInbox({
      counts: { open: 2, duplicates: 1, done: 0, ignored: 0 },
      has_more: false,
      transactions: [
        row({
          duplicate_of: {
            id: 't0',
            source: 'manual',
            file_name: null,
            account_label: null,
            date: '2026-11-03',
            direction: 'debit',
            amount_paise: 45_000,
            counterparty: 'Swiggy',
            description: null,
            reference: null,
            status: 'unclassified',
            ignored_reason: null,
          },
          recorded: [{ kind: 'group', id: 'e1', title: 'Dinner', category: 'food', amount_paise: 45_000, date: '2026-11-02', group_id: 'g1', group_name: 'Goa', group_emoji: '🏖️' }],
        }),
      ],
    })
    expect(inbox.counts).toEqual({ open: 2, duplicates: 1, done: 0, ignored: 0 })
    const t = inbox.transactions[0]!
    expect(t).toMatchObject({ id: 't1', amountPaise: 45_000, import: { fileName: 'nov.csv', accountLabel: 'HDFC savings' }, duplicateOf: { id: 't0', source: 'manual' } })
    expect(t.recorded).toEqual([{ kind: 'group', id: 'e1', title: 'Dinner', category: 'food', amountPaise: 45_000, date: '2026-11-02', groupId: 'g1', groupName: 'Goa', groupEmoji: '🏖️' }])
    expect(() => parseInbox({ counts: {}, transactions: [], has_more: false })).toThrow()
  })

  it('says how a transaction reads', () => {
    const [t] = parseInbox({ counts: { open: 1, duplicates: 0, done: 0, ignored: 0 }, has_more: false, transactions: [row()] }).transactions
    expect(transactionName(t!)).toBe('Swiggy')
    expect(transactionName({ counterparty: null, description: null })).toBe('No description')
    expect(sourceLabel(t!)).toBe('Bank statement · nov.csv · HDFC savings')
    expect(sourceLabel({ source: 'manual' })).toBe('Added by you')
    expect(signedAmount(t!)).toBe('−₹450')
    expect(signedAmount({ direction: 'credit', amountPaise: 500_050 })).toBe('+₹5,000.50')
    expect(statusLabel({ status: 'ignored', ignoredReason: 'duplicate' })).toBe('Duplicate')
    expect(statusLabel({ status: 'unclassified', ignoredReason: null })).toBe('To classify')
  })
})

describe('turning a payment into an expense', () => {
  const payment = { counterparty: 'Swiggy', description: 'UPI/DR/412345678901/SWIGGY', amountPaise: 45_050, date: '2026-11-03' }

  it('the personal form starts with its payee, amount, date and how it was paid', () => {
    expect(personalDraftFromTransaction(payment, TODAY, 'cash')).toEqual({
      title: 'Swiggy',
      amount: '450.50',
      date: '2026-11-03',
      category: '',
      merchant: 'Swiggy',
      paymentMethod: 'upi',
      note: '',
      receiptId: null,
    })
    // Without a payee: the narration is the title; how it was paid is what you used last.
    expect(personalDraftFromTransaction({ ...payment, counterparty: null, description: 'Rent for December' }, TODAY, 'cash')).toMatchObject({
      title: 'Rent for December',
      merchant: '',
      paymentMethod: 'cash',
    })
  })

  it('the group form starts with its title, amount and date', () => {
    expect(groupDraftFromTransaction({ ...payment, amountPaise: 300_000 }, newExpenseDraft(TODAY), TODAY)).toMatchObject({ title: 'Swiggy', amount: '3000', date: '2026-11-03' })
  })

  it('only an unclassified payment can become an expense', () => {
    expect(cannotClassify({ status: 'unclassified', direction: 'debit' })).toBeNull()
    expect(cannotClassify({ status: 'unclassified', direction: 'credit' })).toBe('This is money you received, so it can’t be an expense.')
    expect(cannotClassify({ status: 'personal', direction: 'debit' })).toBe('This transaction has already been classified.')
  })
})

describe('typing one in', () => {
  it('checks the payment', () => {
    expect(validateManualTransaction({ ...newManualTransactionDraft(TODAY), amount: '' }, TODAY)).toEqual({
      ok: false,
      errors: { amount: 'Enter the amount.', counterparty: 'Say who you paid.' },
    })
    expect(validateManualTransaction({ ...newManualTransactionDraft(TODAY), direction: 'credit', amount: '5', date: '2026-12-13' }, TODAY)).toEqual({
      ok: false,
      errors: { date: "Pick a date that isn't in the future.", counterparty: 'Say who paid you.' },
    })
    expect(
      validateManualTransaction({ direction: 'debit', amount: '450.5', date: '2026-12-10', counterparty: '  Blue   Tokai ', reference: ' 412345678901 ', description: '' }, TODAY),
    ).toEqual({
      ok: true,
      values: { direction: 'debit', amountPaise: 45_050, date: '2026-12-10', counterparty: 'Blue Tokai', reference: '412345678901', description: null },
    })
  })
})

describe('importing', () => {
  it('says what an import did', () => {
    expect(importSummary({ added: 4, skipped: 0, flagged: 0 })).toBe('4 transactions added to your inbox.')
    expect(importSummary({ added: 1, skipped: 2, flagged: 1 })).toBe(
      '1 transaction added to your inbox. 1 of them may be a duplicate, for you to check. 2 were already there, so they weren’t added again.',
    )
    expect(linesText([7])).toBe('line 7')
    expect(linesText([4, 9, 12])).toBe('lines 4, 9 and 12')
    expect(linesText(Array.from({ length: 14 }, (_, i) => i + 1))).toBe('lines 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12 and 2 more')
  })
})
