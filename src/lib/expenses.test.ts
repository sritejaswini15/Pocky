import { describe, expect, it, vi } from 'vitest'
import {
  allocateDutch,
  allocateSplit,
  createGroupExpense,
  describeExpenseError,
  draftForMembers,
  evaluateDraft,
  expenseCardFacts,
  expenseMembers,
  listNames,
  newExpenseDraft,
  newItemDraft,
  setItemQuantity,
  setItemSplit,
  toCreateExpenseInput,
  type ExpenseDraft,
  type ExpenseMember,
  type ItemDraft,
} from './expenses'
import type { GroupMember } from './groups'
import type { PockyClient } from './supabase'

const TODAY = '2026-12-07'

const person = (memberId: string, name: string, extra: Partial<ExpenseMember> = {}): ExpenseMember => ({
  memberId,
  userId: `user-${memberId}`,
  name,
  avatarEmoji: null,
  avatarUrl: null,
  invited: false,
  ...extra,
})
const A = person('a', 'Asha')
const B = person('b', 'Bilal')
const C = person('c', 'Chitra')
const E = person('e', 'Esha', { userId: null, invited: true })
const MEMBERS = [A, B, C, E]

function draft(overrides: Partial<ExpenseDraft> = {}): ExpenseDraft {
  return {
    ...newExpenseDraft(TODAY),
    title: 'Cab to the airport',
    amount: '100',
    paidBy: 'a',
    participants: ['a', 'b', 'c'],
    ...overrides,
  }
}

function item(overrides: Partial<ItemDraft>): ItemDraft {
  return { ...newItemDraft(), ...overrides }
}

const evaluate = (d: ExpenseDraft, members = MEMBERS) => evaluateDraft(d, members, { today: TODAY })
const shareOf = (shares: { memberId: string; sharePaise: number }[]) => Object.fromEntries(shares.map((s) => [s.memberId, s.sharePaise]))

/** The spec's example: Pasta 1 (A, B), Pasta 2 (A, C), Coke (A). */
const DINNER = (): ExpenseDraft =>
  draft({
    title: 'Dinner at Thalassa',
    amount: '',
    splitType: 'DUTCH',
    items: [
      item({ key: 'p1', name: 'Pasta 1', price: '400', consumers: ['a', 'b'] }),
      item({ key: 'p2', name: 'Pasta 2', price: '400', consumers: ['a', 'c'] }),
      item({ key: 'coke', name: 'Coke', price: '100', consumers: ['a'] }),
    ],
  })

describe('who can be in an expense', () => {
  it('lists current members and invited people, not people who left or were removed', () => {
    const base = { avatarEmoji: null, avatarUrl: null, role: 'member', joinedAt: null, addedAt: '', leftAt: null, addedBy: null, addedByName: null, phone: null, inviteExpiresAt: null } as const
    const members: GroupMember[] = [
      { ...base, memberId: 'a', userId: 'u1', name: 'Asha', status: 'active', phoneLast4: null },
      { ...base, memberId: 'e', userId: null, name: null, status: 'pending', phoneLast4: '0005' },
      { ...base, memberId: 'd', userId: 'u4', name: 'Dev', status: 'left', phoneLast4: null },
      { ...base, memberId: 'r', userId: 'u5', name: 'Ravi', status: 'removed', phoneLast4: null },
    ]
    expect(expenseMembers(members)).toEqual([
      { memberId: 'a', userId: 'u1', name: 'Asha', avatarEmoji: null, avatarUrl: null, invited: false },
      { memberId: 'e', userId: null, name: '•••• 0005', avatarEmoji: null, avatarUrl: null, invited: true },
    ])
  })
})

describe('SPLIT: equal shares (same rule as create_group_expense)', () => {
  it('divides exactly when it can', () => {
    expect(allocateSplit(300_000, ['a', 'b', 'c'])).toEqual([
      { memberId: 'a', sharePaise: 100_000 },
      { memberId: 'b', sharePaise: 100_000 },
      { memberId: 'c', sharePaise: 100_000 },
    ])
  })

  it('gives leftover paise one each to the first people in the split, so the shares always add up', () => {
    expect(shareOf(allocateSplit(10_000, ['b', 'c', 'a']))).toEqual({ b: 3334, c: 3333, a: 3333 })
    expect(allocateSplit(10_001, ['a', 'b', 'c']).map((s) => s.sharePaise)).toEqual([3334, 3334, 3333])
    expect(allocateSplit(1, ['a']).map((s) => s.sharePaise)).toEqual([1])
    for (const total of [1, 7, 99, 100, 101, 999_999, 10_000_000_000]) {
      for (const n of [1, 2, 3, 7, 13]) {
        if (total < n) continue
        const shares = allocateSplit(total, Array.from({ length: n }, (_, i) => `m${i}`)).map((s) => s.sharePaise)
        expect(shares.reduce((x, y) => x + y, 0)).toBe(total)
        expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1)
      }
    }
  })
})

describe('DUTCH: item by item (same rule as create_group_expense)', () => {
  it('shares each item between only the people who had it', () => {
    const { shares, items } = allocateDutch(
      [
        { unitPricePaise: 40_000, quantity: 1, split: 'equal', consumers: [{ memberId: 'a', units: null }, { memberId: 'b', units: null }] },
        { unitPricePaise: 40_000, quantity: 1, split: 'equal', consumers: [{ memberId: 'a', units: null }, { memberId: 'c', units: null }] },
        { unitPricePaise: 10_000, quantity: 1, split: 'equal', consumers: [{ memberId: 'a', units: null }] },
      ],
      ['a', 'b', 'c'],
    )
    expect(shareOf(shares)).toEqual({ a: 50_000, b: 20_000, c: 20_000 })
    expect(Object.fromEntries(items[0]!)).toEqual({ a: 20_000, b: 20_000 })
  })

  it('by quantity, each person pays for the units they had; a quantity shared equally splits its whole amount', () => {
    const { shares } = allocateDutch(
      [
        { unitPricePaise: 15_000, quantity: 3, split: 'units', consumers: [{ memberId: 'a', units: 2 }, { memberId: 'b', units: 1 }] },
        { unitPricePaise: 30_000, quantity: 2, split: 'equal', consumers: ['a', 'b', 'c', 'd'].map((memberId) => ({ memberId, units: null })) },
      ],
      ['a', 'b', 'c', 'd'],
    )
    expect(shareOf(shares)).toEqual({ a: 45_000, b: 30_000, c: 15_000, d: 15_000 })
  })

  it('spreads leftover paise across items: whoever has had the fewest extra paise so far gets the next', () => {
    const chai = { unitPricePaise: 100, quantity: 1, split: 'equal' as const, consumers: ['a', 'b', 'c'].map((memberId) => ({ memberId, units: null })) }
    const { shares, items } = allocateDutch([chai, chai, chai], ['a', 'b', 'c'])
    expect(shareOf(shares)).toEqual({ a: 100, b: 100, c: 100 })
    expect(items.map((m) => Object.fromEntries(m))).toEqual([
      { a: 34, b: 33, c: 33 },
      { b: 34, a: 33, c: 33 },
      { c: 34, a: 33, b: 33 },
    ])
  })

  it('ignores anyone on an item who is not in the split', () => {
    const { shares } = allocateDutch([{ unitPricePaise: 900, quantity: 1, split: 'equal', consumers: [{ memberId: 'a', units: null }, { memberId: 'x', units: null }] }], ['a'])
    expect(shares).toEqual([{ memberId: 'a', sharePaise: 900 }])
  })
})

describe('evaluateDraft: the form', () => {
  it('accepts a complete equal split and shows every share', () => {
    const result = evaluate(draft())
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.totalPaise).toBe(10_000)
    expect(result.allocatedPaise).toBe(10_000)
    expect(shareOf(result.shares)).toEqual({ a: 3334, b: 3333, c: 3333 })
  })

  it('keeps the split in the group order, however people were picked', () => {
    expect(evaluate(draft({ participants: ['c', 'e', 'a'] })).participants).toEqual(['a', 'c', 'e'])
  })

  it('lets the payer stay out of the split and an invited person pay or take part', () => {
    const result = evaluate(draft({ paidBy: 'e', participants: ['b', 'e'] }))
    expect(result.ok).toBe(true)
    expect(shareOf(result.shares)).toEqual({ b: 5000, e: 5000 })
  })

  it('requires a title, a positive amount in paise, a date that is not in the future, a payer and someone to split with', () => {
    expect(evaluate(draft({ title: '   ' })).errors.title).toBe('Give the expense a title.')
    expect(evaluate(draft({ title: 'x'.repeat(61) })).errors.title).toMatch(/under 60/)
    expect(evaluate(draft({ amount: '' })).errors.amount).toBe('Enter the total amount.')
    expect(evaluate(draft({ amount: '0' })).errors.amount).toBe('The amount must be more than zero.')
    expect(evaluate(draft({ amount: 'ten' })).errors.amount).toMatch(/Enter an amount like/)
    expect(evaluate(draft({ amount: '10.005' })).errors.amount).toBe('Use at most two decimal places (paise).')
    expect(evaluate(draft({ amount: '100000000.01' })).errors.amount).toBe('Keep it under ₹10,00,00,000.')
    expect(evaluate(draft({ amount: '0.02' })).errors.amount).toBe("That's too small to split between 3 people.")
    expect(evaluate(draft({ date: '2026-12-08' })).errors.date).toBe('The date can’t be in the future.')
    expect(evaluate(draft({ date: '2026-02-30' })).errors.date).toBe('Pick the date of the expense.')
    expect(evaluate(draft({ date: '1999-12-31' })).errors.date).toBe('Pick a date from 2000 onwards.')
    expect(evaluate(draft({ paidBy: null })).errors.paidBy).toBe('Choose who paid.')
    expect(evaluate(draft({ paidBy: 'someone-who-left' })).errors.paidBy).toBe('Choose who paid.')
    expect(evaluate(draft({ participants: [] })).errors.participants).toBe('Pick at least one person to split with.')
    expect(evaluate(draft({ participants: ['someone-who-left'] })).errors.participants).toBe('Pick at least one person to split with.')
    expect(evaluate(draft({ note: 'n'.repeat(501) })).errors.note).toMatch(/under 500/)
    expect(evaluate(draft({ note: 'n'.repeat(500) })).ok).toBe(true)
  })

  it('lists every problem in the order of the form', () => {
    const result = evaluate(draft({ title: '', amount: '', paidBy: null, participants: [] }))
    expect(result.ok).toBe(false)
    expect(result.issues).toEqual(['Give the expense a title.', 'Enter the total amount.', 'Choose who paid.', 'Pick at least one person to split with.'])
    expect(result.shares).toEqual([])
  })

  it('works out a Dutch expense item by item, with its total from the items', () => {
    const result = evaluate(DINNER())
    expect(result.ok).toBe(true)
    expect(result.totalPaise).toBe(90_000)
    expect(result.allocatedPaise).toBe(90_000)
    expect(shareOf(result.shares)).toEqual({ a: 50_000, b: 20_000, c: 20_000 })
    expect(result.items.p1).toMatchObject({ amountPaise: 40_000, quantity: 1 })
    expect(Object.fromEntries(result.items.p2!.shares)).toEqual({ a: 20_000, c: 20_000 })
  })

  it('checks every item: a name, a price, a quantity and who had it', () => {
    const result = evaluate(
      draft({
        splitType: 'DUTCH',
        items: [
          item({ key: 'one', name: '', price: '0', quantity: '1', consumers: ['a'] }),
          item({ key: 'two', name: 'Fries', price: '12.345', quantity: '0', consumers: [] }),
          item({ key: 'three', name: 'Gum', price: '0.02', quantity: '1', consumers: ['a', 'b', 'c'] }),
          item({ key: 'four', name: 'Water', price: '20', quantity: '1', consumers: ['x'] }),
        ],
      }),
    )
    expect(result.ok).toBe(false)
    expect(result.errors.item.one).toEqual({ name: 'Name this item.', price: 'The price must be more than zero.' })
    expect(result.errors.item.two).toEqual({ price: 'Use at most two decimal places (paise).', quantity: 'Quantity is 1 to 999.', consumers: 'Pick who had this.' })
    expect(result.errors.item.three).toEqual({ consumers: 'Too small to share between 3 people.' })
    expect(result.errors.item.four).toEqual({ consumers: 'Pick who had this.' })
    expect(result.issues).toContain('Item 1: Name this item.')
    expect(result.issues).toContain('“Fries”: Quantity is 1 to 999.')
    // Only items with a valid price and quantity count towards the total so far.
    expect(result.totalPaise).toBe(2002)
  })

  it('by quantity, the units given out must match the quantity', () => {
    const beer = (units: Record<string, number>) =>
      evaluate(draft({ splitType: 'DUTCH', participants: ['a', 'b'], items: [item({ key: 'beer', name: 'Beer', price: '150', quantity: '3', split: 'units', units })] }))
    expect(beer({ a: 1 }).errors.item.beer?.consumers).toBe('2 of 3 still to assign.')
    expect(beer({ a: 3, b: 1 }).errors.item.beer?.consumers).toBe("That's 4 of 3. Take 1 away.")
    expect(beer({}).errors.item.beer?.consumers).toBe('Say who had how many.')
    const done = beer({ a: 2, b: 1 })
    expect(done.ok).toBe(true)
    expect(shareOf(done.shares)).toEqual({ a: 30_000, b: 15_000 })
    expect(done.items.beer?.unitsAssigned).toBe(3)
    // Units of people no longer in the split don't count.
    expect(evaluate(draft({ splitType: 'DUTCH', participants: ['a'], items: [item({ key: 'beer', name: 'Beer', price: '150', quantity: '3', split: 'units', units: { a: 2, b: 1 } })] })).errors.item.beer?.consumers).toBe(
      '1 of 3 still to assign.',
    )
  })

  it('needs at least one item, and everyone in a Dutch split to have had something', () => {
    expect(evaluate(draft({ splitType: 'DUTCH', items: [] })).errors.items).toBe('Add at least one item.')
    const result = evaluate(draft({ splitType: 'DUTCH', participants: ['a', 'b', 'c'], items: [item({ name: 'Dosa', price: '90', consumers: ['a'] })] }))
    expect(result.errors.participants).toBe("Bilal and Chitra aren't on any item. Add them to one, or take them out of the split.")
    expect(evaluate(draft({ splitType: 'DUTCH', participants: ['a', 'b'], items: [item({ name: 'Dosa', price: '90', consumers: ['a'] })] })).errors.participants).toBe(
      "Bilal isn't on any item. Add them to one, or take them out of the split.",
    )
  })

  it('refuses items that add up to more than ₹10 crore', () => {
    const result = evaluate(draft({ splitType: 'DUTCH', participants: ['a'], items: [item({ name: 'Yacht', price: '20000000', quantity: '6', consumers: ['a'] })] }))
    expect(result.errors.items).toBe('The items come to more than ₹10,00,00,000.')
  })
})

describe('what is sent to create_group_expense', () => {
  it('a Split: tidied title, total in paise, participants in group order, no items, no empty note', () => {
    const d = draft({ title: '  Cab   to the airport ', participants: ['c', 'a', 'b'], note: '  \n ' })
    expect(toCreateExpenseInput('g1', d, evaluate(d))).toEqual({
      groupId: 'g1',
      title: 'Cab to the airport',
      totalPaise: 10_000,
      category: 'food',
      date: TODAY,
      paidBy: 'a',
      splitType: 'SPLIT',
      participants: ['a', 'b', 'c'],
      note: null,
      items: null,
    })
  })

  it('a Dutch expense: each item with its price in paise and who had it, in split order', () => {
    const d: ExpenseDraft = {
      ...DINNER(),
      note: 'Paid by card ',
      items: [
        item({ name: ' Pasta ', price: '400', consumers: ['b', 'a'] }),
        item({ name: 'Beer', price: '150', quantity: '3', split: 'units', units: { b: 1, a: 2, c: 0 } }),
      ],
    }
    const input = toCreateExpenseInput('g1', d, evaluate({ ...d, participants: ['a', 'b'] }))
    expect(input.totalPaise).toBe(85_000)
    expect(input.note).toBe('Paid by card')
    expect(input.items).toEqual([
      { name: 'Pasta', unit_price_paise: 40_000, quantity: 1, split: 'equal', consumers: [{ member_id: 'a', units: null }, { member_id: 'b', units: null }] },
      { name: 'Beer', unit_price_paise: 15_000, quantity: 3, split: 'units', consumers: [{ member_id: 'a', units: 2 }, { member_id: 'b', units: 1 }] },
    ])
  })

  it('refuses a draft that is not ready', () => {
    const d = draft({ title: '' })
    expect(() => toCreateExpenseInput('g1', d, evaluate(d))).toThrow()
  })

  it('calls the RPC with a request id, leaving out what a Split does not have', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 'expense-1', error: null })
    const client = { rpc } as unknown as PockyClient
    const d = draft()
    await expect(createGroupExpense(client, toCreateExpenseInput('g1', d, evaluate(d)), 'req-1')).resolves.toBe('expense-1')
    expect(rpc).toHaveBeenCalledWith('create_group_expense', {
      p_group_id: 'g1',
      p_request_id: 'req-1',
      p_title: 'Cab to the airport',
      p_total_paise: 10_000,
      p_category: 'food',
      p_expense_date: TODAY,
      p_paid_by: 'a',
      p_split_type: 'SPLIT',
      p_participants: ['a', 'b', 'c'],
    })
  })

  it('turns database errors into messages people understand', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: 'PKY14', message: 'not in group' } })
    const d = draft()
    await expect(createGroupExpense({ rpc } as unknown as PockyClient, toCreateExpenseInput('g1', d, evaluate(d)), 'r')).rejects.toMatchObject({
      code: 'PKY14',
      message: expect.stringMatching(/isn't in the group any more/),
    })
    expect(describeExpenseError({ code: 'PKY03' }).message).toMatch(/archived/)
    expect(describeExpenseError({ code: 'PKY15' }).message).toMatch(/don't add up/)
    expect(describeExpenseError({ code: '42501' }).message).toMatch(/no longer be a member/)
    expect(describeExpenseError({ code: '22023' }).message).toMatch(/weren't accepted/)
    expect(describeExpenseError({ code: 'PGRST301', message: 'JWT expired' }).message).toBe('Your session has ended. Please sign in again.')
    expect(describeExpenseError(null).message).toBe("We couldn't save the expense. Please try again.")
  })
})

describe('editing the form', () => {
  it('gives every new item its own key', () => {
    expect(newItemDraft().key).not.toBe(newItemDraft().key)
  })

  it('choosing a group: you paid, everyone is in, nobody is on an item yet; the rest stays', () => {
    const d = draft({ title: 'Lunch', items: [item({ name: 'Thali', price: '120', consumers: ['old'], units: { old: 1 } })] })
    const next = draftForMembers(d, MEMBERS, 'user-b')
    expect(next.paidBy).toBe('b')
    expect(next.participants).toEqual(['a', 'b', 'c', 'e'])
    expect(next.title).toBe('Lunch')
    expect(next.items[0]).toMatchObject({ name: 'Thali', price: '120', consumers: [], units: {} })
    expect(draftForMembers(d, MEMBERS, 'someone-else').paidBy).toBeNull()
  })

  it('switching an item between shared equally and by quantity keeps who had it', () => {
    const shared = item({ quantity: '3', consumers: ['a', 'b'] })
    const byUnits = setItemSplit(shared, 'units')
    expect(byUnits).toMatchObject({ split: 'units', units: { a: 1, b: 1 } })
    expect(setItemSplit({ ...byUnits, units: { a: 2, b: 0, c: 1 } }, 'equal')).toMatchObject({ split: 'equal', consumers: ['a', 'c'] })
    expect(setItemSplit(shared, 'equal')).toBe(shared)
  })

  it('a quantity of one is always shared equally', () => {
    const beer = item({ quantity: '3', split: 'units', units: { a: 2, b: 1 } })
    expect(setItemQuantity(beer, '2')).toMatchObject({ quantity: '2', split: 'units' })
    expect(setItemQuantity(beer, '1')).toMatchObject({ quantity: '1', split: 'equal', consumers: ['a', 'b'] })
  })
})

describe('the feed card', () => {
  it('says who paid and how it was split', () => {
    const details = { split_type: 'SPLIT', participant_count: 3, category: 'travel' }
    expect(expenseCardFacts({ details, subjectId: 'u1', subjectName: 'Asha' }, 'u1')).toEqual({
      paidBy: 'Paid by you',
      split: 'Split equally · 3 people',
      category: { label: 'Travel', emoji: '🛺' },
    })
    expect(expenseCardFacts({ details: { split_type: 'DUTCH', participant_count: 1 }, subjectId: null, subjectName: 'Esha' }, 'u1')).toEqual({
      paidBy: 'Paid by Esha',
      split: 'Dutch, item by item · 1 person',
      category: null,
    })
    expect(expenseCardFacts({ details: {}, subjectId: null, subjectName: null }, 'u1')).toEqual({ paidBy: null, split: null, category: null })
  })

  it('names people naturally', () => {
    expect(listNames([])).toBe('')
    expect(listNames(['Asha'])).toBe('Asha')
    expect(listNames(['Asha', 'Bilal', 'Chitra'])).toBe('Asha, Bilal and Chitra')
  })
})
