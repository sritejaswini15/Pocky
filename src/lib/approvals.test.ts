import { describe, expect, it } from 'vitest'
import {
  approverLines,
  describeApprovalError,
  draftFromExpense,
  parseSharedExpense,
  partOf,
  receiptFromExpense,
  rupeesText,
  splitDraftFromExpense,
  toReviseSplitRequest,
  viaText,
  type ExpenseVersion,
} from './approvals'
import { evaluateDraft, toCreateExpenseRequest, type ExpenseMember } from './expenses'
import type { LedgerExpense } from './ledger'
import { evaluateSplit, toSplitReceiptRequest } from './receiptSplit'

const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
const C = '00000000-0000-4000-8000-00000000000c'
const people: ExpenseMember[] = [A, B, C].map((memberId, i) => ({
  memberId,
  userId: i === 2 ? null : `user-${i}`,
  name: ['Asha', 'Ben', 'Chitra'][i]!,
  avatarEmoji: null,
  avatarUrl: null,
  invited: i === 2,
}))

function expense(overrides: Partial<LedgerExpense>): LedgerExpense {
  return {
    id: 'e1',
    title: 'Dinner',
    description: null,
    category: 'food',
    expenseDate: '2026-12-05',
    totalPaise: 90000,
    splitType: 'SPLIT',
    status: 'pending',
    paidBy: A,
    createdBy: 'user-0',
    createdByName: 'Asha',
    createdAt: '2026-12-05T10:00:00Z',
    participants: [A, B, C].map((memberId) => ({ memberId, sharePaise: 30000, percentageBasisPoints: null, shareCount: null })),
    items: [],
    ...overrides,
  }
}

/** A receipt split: two items, GST in proportion, delivery equally, a 50 paise round-off. */
const receiptExpense = expense({
  splitType: 'RECEIPT',
  totalPaise: 63050,
  participants: [
    { memberId: A, sharePaise: 41866, percentageBasisPoints: null, shareCount: null },
    { memberId: B, sharePaise: 21184, percentageBasisPoints: null, shareCount: null },
  ],
  bill: {
    items: [
      { position: 1, name: 'Thali', quantity: 2, amountPaise: 40000, split: 'units', shares: [{ memberId: A, weight: 2, sharePaise: 40000 }] },
      { position: 2, name: 'Lassi', quantity: null, amountPaise: 20000, split: 'equal', shares: [{ memberId: B, weight: null, sharePaise: 20000 }] },
    ],
    charges: [
      { position: 1, kind: 'tax', label: 'GST', amountPaise: 3000, distribution: 'proportional', shares: [{ memberId: A, sharePaise: 2000 }, { memberId: B, sharePaise: 1000 }] },
      { position: 2, kind: 'delivery_fee', label: 'Delivery', amountPaise: 1000, distribution: 'equal', shares: [{ memberId: A, sharePaise: 500 }, { memberId: B, sharePaise: 500 }] },
      { position: 3, kind: 'discount', label: 'Promo', amountPaise: -1000, distribution: 'proportional', shares: [{ memberId: A, sharePaise: -667 }, { memberId: B, sharePaise: -333 }] },
      { position: 4, kind: 'round_off', label: 'Round off', amountPaise: 50, distribution: 'proportional', shares: [{ memberId: A, sharePaise: 33 }, { memberId: B, sharePaise: 17 }] },
    ],
  },
})

describe('approvals', () => {
  it('writes paise as typed in a money field', () => {
    expect([10000, 3334, 5, 0, 123456].map(rupeesText)).toEqual(['100', '33.34', '0.05', '0', '1234.56'])
  })

  it("someone's part: their items, their part of every tax and fee, their share and what they owe", () => {
    expect(partOf(receiptExpense, B)).toEqual({
      sharePaise: 21184,
      paidPaise: 0,
      owesPaise: 21184,
      items: [{ name: 'Lassi', amountPaise: 20000, detail: null }],
      charges: [
        { label: 'GST', kind: 'tax', amountPaise: 1000 },
        { label: 'Delivery', kind: 'delivery_fee', amountPaise: 500 },
        { label: 'Promo', kind: 'discount', amountPaise: -333 },
        { label: 'Round off', kind: 'round_off', amountPaise: 17 },
      ],
    })
    // Whoever paid owes nothing.
    expect(partOf(receiptExpense, A)).toMatchObject({ sharePaise: 41866, paidPaise: 63050, owesPaise: 0, items: [{ name: 'Thali', amountPaise: 40000 }] })
    // Item by item (Dutch): the items they had.
    const dutch = expense({
      splitType: 'DUTCH',
      totalPaise: 30000,
      participants: [
        { memberId: A, sharePaise: 20000, percentageBasisPoints: null, shareCount: null },
        { memberId: B, sharePaise: 10000, percentageBasisPoints: null, shareCount: null },
      ],
      items: [
        { name: 'Pizza', unitPricePaise: 10000, quantity: 3, amountPaise: 30000, split: 'units', consumers: [{ memberId: A, units: 2, sharePaise: 20000 }, { memberId: B, units: 1, sharePaise: 10000 }] },
      ],
    })
    expect(partOf(dutch, B).items).toEqual([{ name: 'Pizza', amountPaise: 10000, detail: '1 × ₹100' }])
  })

  it('lists everyone who must agree with their latest answer; anyone else is waiting', () => {
    const version = {
      approvers: [A, B, C],
      expense: expense({ participants: [A, B].map((memberId) => ({ memberId, sharePaise: 45000, percentageBasisPoints: null, shareCount: null })), paidBy: C }),
      responses: [
        { id: 1, memberId: A, decision: 'accepted', note: null, suggestedSharePaise: null, via: 'proposer', respondedBy: 'user-0', respondedByName: 'Asha', at: '2026-12-05T10:00:00Z' },
        { id: 2, memberId: B, decision: 'disputed', note: 'Wrong', suggestedSharePaise: null, via: 'member', respondedBy: 'user-1', respondedByName: 'Ben', at: '2026-12-05T11:00:00Z' },
        { id: 3, memberId: B, decision: 'accepted', note: null, suggestedSharePaise: null, via: 'member', respondedBy: 'user-1', respondedByName: 'Ben', at: '2026-12-05T12:00:00Z' },
      ],
    } satisfies Pick<ExpenseVersion, 'approvers' | 'responses' | 'expense'>
    expect(approverLines(version).map((l) => [l.memberId, l.state, l.inExpense])).toEqual([
      [A, 'accepted', true],
      [B, 'accepted', true],
      [C, 'waiting', false],
    ])
    expect(viaText({ via: 'on_behalf', respondedByName: 'Asha' }, 'Chitra')).toBe('confirmed for Chitra by Asha')
    expect(viaText({ via: 'link', respondedByName: null }, 'Chitra')).toBe('Chitra, through a share link')
    expect(viaText({ via: 'proposer', respondedByName: 'Asha' }, 'Asha')).toBe('Asha, by proposing this version')
  })

  it('fills the expense form with a version, so an unchanged correction is exactly the same expense', () => {
    const cases: Partial<LedgerExpense>[] = [
      {},
      {
        splitType: 'UNEQUAL',
        participants: [
          { memberId: A, sharePaise: 50050, percentageBasisPoints: null, shareCount: null },
          { memberId: B, sharePaise: 39950, percentageBasisPoints: null, shareCount: null },
        ],
      },
      {
        splitType: 'PERCENTAGE',
        participants: [
          { memberId: A, sharePaise: 29997, percentageBasisPoints: 3333, shareCount: null },
          { memberId: B, sharePaise: 29997, percentageBasisPoints: 3333, shareCount: null },
          { memberId: C, sharePaise: 30006, percentageBasisPoints: 3334, shareCount: null },
        ],
      },
      {
        splitType: 'SHARES',
        participants: [
          { memberId: A, sharePaise: 60000, percentageBasisPoints: null, shareCount: 2 },
          { memberId: C, sharePaise: 30000, percentageBasisPoints: null, shareCount: 1 },
        ],
      },
      {
        splitType: 'DUTCH',
        participants: [
          { memberId: A, sharePaise: 60000, percentageBasisPoints: null, shareCount: null },
          { memberId: B, sharePaise: 30000, percentageBasisPoints: null, shareCount: null },
        ],
        items: [
          { name: 'Pizza', unitPricePaise: 30000, quantity: 3, amountPaise: 90000, split: 'units', consumers: [{ memberId: A, units: 2, sharePaise: 60000 }, { memberId: B, units: 1, sharePaise: 30000 }] },
        ],
      },
    ]
    for (const overrides of cases) {
      const version = expense(overrides)
      const draft = draftFromExpense(version)
      const evaluation = evaluateDraft(draft, people, { today: '2026-12-09' })
      expect(evaluation.ok, version.splitType).toBe(true)
      const request = toCreateExpenseRequest('g1', 'r1', draft, evaluation)
      expect(request.totalPaise).toBe(version.totalPaise)
      expect(request.paidBy).toBe(version.paidBy)
      expect(evaluation.people!.map((p) => [p.memberId, p.amountPaise])).toEqual(version.participants.map((p) => [p.memberId, p.sharePaise]))
    }
    expect(() => draftFromExpense(receiptExpense)).toThrow(/receipt/)
  })

  it('turns a receipt split back into its bill, divided as it was; a correction names lines by position', () => {
    const receipt = receiptFromExpense(receiptExpense)
    expect(receipt.itemIds).toEqual(['item-1', 'item-2'])
    // The round-off is the bill's own; the charges as printed (a discount as what it takes off).
    expect(receipt.chargeIds).toEqual(['charge-1', 'charge-2', 'charge-3'])
    expect(receipt.bill.charges.map((c) => [c.kind, c.amount_minor])).toEqual([
      ['tax', 3000],
      ['delivery_fee', 1000],
      ['discount', 1000],
    ])
    expect(receipt.bill.round_off_minor).toBe(50)

    const draft = splitDraftFromExpense(receiptExpense, receipt)
    expect(draft.equalFees).toEqual(['charge-2'])
    const evaluation = evaluateSplit(draft, receipt, people, { today: '2026-12-09' })
    expect(evaluation.ok).toBe(true)
    // The splitter divides it exactly as it was saved.
    expect(evaluation.result.ok && evaluation.result.split.participants.map((p) => [p.participantId, p.totalPaise])).toEqual([
      [A, 41866],
      [B, 21184],
    ])
    const request = toReviseSplitRequest(toSplitReceiptRequest(receipt.id, 'g1', 'r1', draft, evaluation), { expenseId: 'e1', baseVersion: 3, changeNote: null })
    expect(request).toMatchObject({
      expenseId: 'e1',
      baseVersion: 3,
      requestId: 'r1',
      items: [
        { position: 1, sharing: 'units', people: [{ participantId: A, weight: 2 }] },
        { position: 2, sharing: 'equal', people: [{ participantId: B, weight: null }] },
      ],
    })
    expect(request.fees.find((f) => f.position === 2)).toEqual({ position: 2, distribution: 'equal' })
  })

  it('reads what a share link opens, in every state', () => {
    expect(parseSharedExpense({ state: 'invalid' })).toEqual({ state: 'invalid' })
    expect(parseSharedExpense({ state: 'expired', shared_by: 'Asha' })).toEqual({ state: 'expired', sharedBy: 'Asha' })
    const ok = parseSharedExpense({
      state: 'ok',
      shared_by: 'Asha',
      expires_at: '2026-12-16T10:00:00Z',
      group: { name: 'Goa', emoji: null, archived: false },
      you: { member_id: C, name: 'Chitra' },
      expense: { status: 'pending', approved_version: null, created_by_name: 'Asha' },
      version: {
        number: 1,
        status: 'pending',
        change_note: null,
        proposed_at: '2026-12-09T10:00:00Z',
        proposed_by_name: 'Asha',
        snapshot: {
          title: 'Dinner',
          description: null,
          total_amount_paise: 90000,
          category: 'food',
          expense_date: '2026-12-05',
          split_type: 'SPLIT',
          paid_by: A,
          participants: [A, B, C].map((member_id) => ({ member_id, position: 1, share_paise: 30000, percentage_basis_points: null, share_count: null })),
          items: [],
        },
        approvers: [A, B, C],
      },
      people: [
        { member_id: A, name: 'Asha' },
        { member_id: B, name: 'Ben' },
        { member_id: C, name: 'Chitra' },
      ],
      response: null,
    })
    expect(ok.state).toBe('ok')
    if (ok.state !== 'ok') return
    expect(ok.version.expense.participants.map((p) => p.sharePaise)).toEqual([30000, 30000, 30000])
    expect(ok.people.get(B)).toBe('Ben')
    expect(partOf(ok.version.expense, C).owesPaise).toBe(30000)
  })

  it('explains what went wrong in words', () => {
    expect(describeApprovalError({ code: 'PKY31' }).message).toMatch(/Someone has corrected this expense since you opened it/)
    expect(describeApprovalError({ code: 'PKY32' }).message).toMatch(/This link doesn't work any more/)
    // The database's own words for what was entered.
    expect(describeApprovalError({ code: '22023', message: "Say what's wrong, so it can be put right." }).message).toBe("Say what's wrong, so it can be put right.")
    expect(describeApprovalError({ code: '22023', message: 'invalid input syntax for type uuid' }).message).toMatch(/weren’t accepted/)
  })
})
