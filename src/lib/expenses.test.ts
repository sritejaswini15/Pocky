import { describe, expect, it, vi } from 'vitest'
import { handleCreateExpense, type SaveExpenseArgs } from '../../supabase/functions/_shared/create-expense.ts'
import {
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
  setValueText,
  formatBasisPoints,
  formatShare,
  parsePercentage,
  toCreateExpenseRequest,
  valueText,
  type DraftEvaluation,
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
/** The engine's summary, with the fields that don't apply to the method left null. */
const summary = (s: { totalPaise: number | null; allocatedPaise: number; remainingPaise: number | null } & Partial<DraftEvaluation['summary']>) => ({
  itemsTotalPaise: null,
  allocatedBasisPoints: null,
  remainingBasisPoints: null,
  totalShares: null,
  ...s,
})
/** Each person's amount in the preview (null: no amounts shown). */
const shareOf = (result: DraftEvaluation) => (result.people ? Object.fromEntries(result.people.map((p) => [p.memberId, p.amountPaise])) : null)

/** The spec's example: Pasta 1 (A, B), Pasta 2 (A, C), Coke (A). */
const DINNER = (): ExpenseDraft =>
  draft({
    title: 'Dinner at Thalassa',
    amount: '900',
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

describe('evaluateDraft: the form', () => {
  it('accepts a complete equal split and shows every share', () => {
    const result = evaluate(draft())
    expect(result.ok).toBe(true)
    expect(result.issues).toEqual([])
    expect(result.summary).toEqual(summary({ totalPaise: 10_000, allocatedPaise: 10_000, remainingPaise: 0 }))
    expect(shareOf(result)).toEqual({ a: 3334, b: 3333, c: 3333 })
  })

  it('keeps the split in the group order, however people were picked', () => {
    expect(evaluate(draft({ participants: ['c', 'e', 'a'] })).participants).toEqual(['a', 'c', 'e'])
  })

  it('lets the payer stay out of the split and an invited person pay or take part', () => {
    const result = evaluate(draft({ paidBy: 'e', participants: ['b', 'e'] }))
    expect(result.ok).toBe(true)
    expect(shareOf(result)).toEqual({ b: 5000, e: 5000 })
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
    expect(result.people).toBeNull()
  })

  it('works out a Dutch expense item by item, with what each person had', () => {
    const result = evaluate(DINNER())
    expect(result.ok).toBe(true)
    expect(result.summary).toEqual(summary({ totalPaise: 90_000, itemsTotalPaise: 90_000, allocatedPaise: 90_000, remainingPaise: 0 }))
    expect(shareOf(result)).toEqual({ a: 50_000, b: 20_000, c: 20_000 })
    expect(result.people![0]!.items).toEqual([
      { key: 'p1', name: 'Pasta 1', units: null, amountPaise: 20_000 },
      { key: 'p2', name: 'Pasta 2', units: null, amountPaise: 20_000 },
      { key: 'coke', name: 'Coke', units: null, amountPaise: 10_000 },
    ])
    expect(result.items.p1).toMatchObject({ amountPaise: 40_000, quantity: 1 })
    expect(Object.fromEntries(result.items.p2!.shares)).toEqual({ a: 20_000, c: 20_000 })
  })

  it("needs the Dutch total too, and shows how far the items are from it, without adjusting anything", () => {
    expect(evaluate({ ...DINNER(), amount: '' }).errors.amount).toBe('Enter the total amount.')
    const short = evaluate({ ...DINNER(), amount: '1000' })
    expect(short.ok).toBe(false)
    expect(short.errors.items).toBe('The items come to ₹900: ₹100 less than the ₹1,000 total.')
    expect(short.summary).toEqual(summary({ totalPaise: 100_000, itemsTotalPaise: 90_000, allocatedPaise: 90_000, remainingPaise: 10_000 }))
    expect(short.people).toBeNull()
    expect(short.items.p1!.shares.size).toBe(0)
    const over = evaluate({ ...DINNER(), amount: '850.50' })
    expect(over.errors.items).toBe('The items come to ₹900: ₹49.50 more than the ₹850.50 total.')
    expect(over.summary.remainingPaise).toBe(-4950)
  })

  it('shows no amounts at all while anything about the money is invalid', () => {
    const d = DINNER()
    const result = evaluate({ ...d, items: [...d.items, item({ key: 'tip', name: 'Tip', price: '', consumers: ['a'] })] })
    expect(result.people).toBeNull()
    expect(Object.values(result.items).every((i) => i.shares.size === 0)).toBe(true)
    // What can be totalled still is.
    expect(result.summary.itemsTotalPaise).toBe(90_000)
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
    expect(result.summary.itemsTotalPaise).toBe(2002)
  })

  it('by quantity, the units given out must match the quantity', () => {
    const beer = (units: Record<string, number>) =>
      evaluate(draft({ amount: '450', splitType: 'DUTCH', participants: ['a', 'b'], items: [item({ key: 'beer', name: 'Beer', price: '150', quantity: '3', split: 'units', units })] }))
    expect(beer({ a: 1 }).errors.item.beer?.consumers).toBe('2 of 3 still to assign.')
    expect(beer({ a: 3, b: 1 }).errors.item.beer?.consumers).toBe("That's 4 of 3. Take 1 away.")
    expect(beer({}).errors.item.beer?.consumers).toBe('Say who had how many.')
    const done = beer({ a: 2, b: 1 })
    expect(done.ok).toBe(true)
    expect(shareOf(done)).toEqual({ a: 30_000, b: 15_000 })
    expect(done.people![0]!.items).toEqual([{ key: 'beer', name: 'Beer', units: 2, amountPaise: 30_000 }])
    expect(done.items.beer?.unitsAssigned).toBe(3)
    // Units of people no longer in the split don't count.
    expect(evaluate(draft({ splitType: 'DUTCH', participants: ['a'], items: [item({ key: 'beer', name: 'Beer', price: '150', quantity: '3', split: 'units', units: { a: 2, b: 1 } })] })).errors.item.beer?.consumers).toBe(
      '1 of 3 still to assign.',
    )
  })

  it('needs at least one item, and everyone in a Dutch split to have had something', () => {
    expect(evaluate(draft({ splitType: 'DUTCH', items: [] })).errors.items).toBe('Add at least one item.')
    const result = evaluate(draft({ amount: '90', splitType: 'DUTCH', participants: ['a', 'b', 'c'], items: [item({ name: 'Dosa', price: '90', consumers: ['a'] })] }))
    expect(result.errors.participants).toBe("Bilal and Chitra aren't on any item. Add them to one, or take them out of the split.")
    expect(evaluate(draft({ amount: '90', splitType: 'DUTCH', participants: ['a', 'b'], items: [item({ name: 'Dosa', price: '90', consumers: ['a'] })] })).errors.participants).toBe(
      "Bilal isn't on any item. Add them to one, or take them out of the split.",
    )
  })

  it('refuses an item that comes to more than ₹10 crore', () => {
    const result = evaluate(draft({ splitType: 'DUTCH', participants: ['a'], items: [item({ key: 'yacht', name: 'Yacht', price: '20000000', quantity: '6', consumers: ['a'] })] }))
    expect(result.errors.item.yacht?.price).toBe('This item comes to more than ₹10,00,00,000.')
  })

  it('shows percentages for display only, to a tenth of a percent', () => {
    expect(formatShare(3334, 10_000)).toBe('33.3%')
    expect(formatShare(10_000, 10_000)).toBe('100.0%')
    expect(formatShare(1, 3)).toBe('33.3%')
    expect(formatShare(5, 1000)).toBe('0.5%')
  })
})

describe('evaluateDraft: exact amounts, percentages and shares', () => {
  const values = (splitType: ExpenseDraft['splitType'], typed: Record<string, string>, overrides: Partial<ExpenseDraft> = {}) => {
    const key = splitType === 'UNEQUAL' ? 'amounts' : splitType === 'PERCENTAGE' ? 'percentages' : 'shares'
    return draft({ splitType, [key]: typed, ...overrides })
  }

  it('reads percentages digit by digit into basis points, never through floating point', () => {
    expect(parsePercentage('25')).toEqual({ ok: true, basisPoints: 2500 })
    expect(parsePercentage('33.33')).toEqual({ ok: true, basisPoints: 3333 })
    expect(parsePercentage(' 12.5 %')).toEqual({ ok: true, basisPoints: 1250 })
    expect(parsePercentage('.05')).toEqual({ ok: true, basisPoints: 5 })
    expect(parsePercentage('100.00')).toEqual({ ok: true, basisPoints: 10_000 })
    expect(parsePercentage('0')).toEqual({ ok: true, basisPoints: 0 })
    // 0.1 + 0.2 style inputs stay exact.
    expect(parsePercentage('0.29')).toEqual({ ok: true, basisPoints: 29 })
    expect(parsePercentage('')).toEqual({ ok: false, reason: 'empty' })
    expect(parsePercentage('33.333')).toEqual({ ok: false, reason: 'precision' })
    for (const bad of ['abc', '-5', '1e2', '.', '5..', '12,5', '1234567']) expect(parsePercentage(bad)).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('shows basis points as a percentage', () => {
    expect(formatBasisPoints(2500)).toBe('25%')
    expect(formatBasisPoints(3333)).toBe('33.33%')
    expect(formatBasisPoints(1250)).toBe('12.5%')
    expect(formatBasisPoints(5)).toBe('0.05%')
    expect(formatBasisPoints(10_000)).toBe('100%')
    expect(formatBasisPoints(-150)).toBe('-1.5%')
    expect(() => formatBasisPoints(1.5)).toThrow(RangeError)
  })

  it('exact amounts: each person owes what was typed for them, once together they come to the total', () => {
    const result = evaluate(values('UNEQUAL', { a: '50', b: '30.25', c: '19.75' }))
    expect(result.ok).toBe(true)
    expect(shareOf(result)).toEqual({ a: 5000, b: 3025, c: 1975 })
    expect(result.values).toEqual({ a: 5000, b: 3025, c: 1975 })
    expect(result.summary).toEqual(summary({ totalPaise: 10_000, allocatedPaise: 10_000, remainingPaise: 0 }))
  })

  it("exact amounts: shows what's left to assign as amounts are typed, and asks for the rest", () => {
    const partial = evaluate(values('UNEQUAL', { a: '50', b: '30' }))
    expect(partial.ok).toBe(false)
    expect(partial.summary).toEqual(summary({ totalPaise: 10_000, allocatedPaise: 8000, remainingPaise: 2000 }))
    expect(partial.errors.person).toEqual({ c: 'Enter how much they owe.' })
    expect(partial.issues).toEqual(['Chitra: Enter how much they owe.'])
    expect(partial.people).toBeNull()
  })

  it('exact amounts that come to less or more than the total: the difference, to the paisa, with nothing adjusted', () => {
    const short = evaluate(values('UNEQUAL', { a: '50', b: '30', c: '19.99' }))
    expect(short.errors.values).toBe('The amounts come to ₹99.99: ₹0.01 less than the ₹100 total.')
    expect(short.summary.remainingPaise).toBe(1)
    expect(short.people).toBeNull()
    const over = evaluate(values('UNEQUAL', { a: '50', b: '30', c: '20.01' }))
    expect(over.errors.values).toBe('The amounts come to ₹100.01: ₹0.01 more than the ₹100 total.')
    expect(over.summary.remainingPaise).toBe(-1)
  })

  it('exact amounts: every amount must be readable and above zero', () => {
    const errorFor = (typed: string) => evaluate(values('UNEQUAL', { a: '50', b: '50', c: typed })).errors.person.c
    expect(errorFor('abc')).toBe('Enter an amount like 250 or 99.50.')
    expect(errorFor('1.005')).toBe('Use at most two decimal places (paise).')
    expect(errorFor('0')).toBe('Enter more than zero, or leave them out of the split.')
    expect(errorFor('100000000.01')).toBe('Keep it under ₹10,00,00,000.')
  })

  it("only people in the split count: someone left out keeps what was typed, but it isn't used", () => {
    const d = values('UNEQUAL', { a: '60', b: '40', c: '25' }, { participants: ['a', 'b'] })
    const result = evaluate(d)
    expect(result.ok).toBe(true)
    expect(shareOf(result)).toEqual({ a: 6000, b: 4000 })
    expect(result.values).toEqual({ a: 6000, b: 4000 })
    expect(valueText(d, 'UNEQUAL', 'c')).toBe('25')
    // Back in the split, their amount counts again.
    expect(evaluate({ ...d, participants: ['a', 'b', 'c'] }).errors.values).toBe('The amounts come to ₹125: ₹25 more than the ₹100 total.')
  })

  it('percentages: amounts by largest remainder, adding up to the total exactly', () => {
    const result = evaluate(values('PERCENTAGE', { a: '50', b: '25', c: '25' }))
    expect(result.ok).toBe(true)
    expect(shareOf(result)).toEqual({ a: 5000, b: 2500, c: 2500 })
    expect(result.summary).toEqual(summary({ totalPaise: 10_000, allocatedPaise: 10_000, remainingPaise: 0, allocatedBasisPoints: 10_000, remainingBasisPoints: 0 }))
    expect(result.people!.map((p) => p.value)).toEqual([5000, 2500, 2500])
    // ₹100.01 at a third each: one leftover paisa, to the largest remainder (Chitra's 33.34%).
    const thirds = evaluate(values('PERCENTAGE', { a: '33.33', b: '33.33', c: '33.34' }, { amount: '100.01' }))
    expect(shareOf(thirds)).toEqual({ a: 3333, b: 3333, c: 3335 })
  })

  it("percentages must make exactly 100%: what's left, or how far over, is shown", () => {
    const short = evaluate(values('PERCENTAGE', { a: '50', b: '25', c: '20' }))
    expect(short.errors.values).toBe('The percentages add up to 95%: 5% short of 100%.')
    expect(short.summary).toMatchObject({ allocatedBasisPoints: 9500, remainingBasisPoints: 500, allocatedPaise: 0, remainingPaise: 10_000 })
    expect(short.people).toBeNull()
    expect(evaluate(values('PERCENTAGE', { a: '50', b: '25', c: '25.01' })).errors.values).toBe('The percentages add up to 100.01%: 0.01% over 100%.')
    // Typed so far, before everyone has one.
    expect(evaluate(values('PERCENTAGE', { a: '60' })).summary).toMatchObject({ allocatedBasisPoints: 6000, remainingBasisPoints: 4000 })
  })

  it('percentages: each between 0.01% and 100%, with at most two decimal places', () => {
    const errorFor = (typed: string) => evaluate(values('PERCENTAGE', { a: '50', b: '50', c: typed })).errors.person.c
    expect(errorFor('')).toBe('Enter their percentage.')
    expect(errorFor('0')).toBe('Enter more than 0%, or leave them out of the split.')
    expect(errorFor('100.01')).toBe("A percentage can't be more than 100%.")
    expect(errorFor('33.333')).toBe('Use at most two decimal places.')
    expect(errorFor('a lot')).toBe('Enter a percentage like 25 or 33.33.')
  })

  it("percentages or shares on an amount too small for them: says who'd owe nothing", () => {
    const result = evaluate(values('PERCENTAGE', { a: '99.99', b: '0.01' }, { amount: '1', participants: ['a', 'b'] }))
    expect(result.ok).toBe(false)
    expect(result.errors.amount).toBe('₹1 is too small to split this way: Bilal would owe nothing.')
    expect(result.people).toBeNull()
    expect(evaluate(values('SHARES', { a: '998', b: '1', c: '1' }, { amount: '1' })).errors.amount).toBe(
      '₹1 is too small to split this way: Bilal and Chitra would owe nothing.',
    )
  })

  it('shares: one each unless changed, so it starts out equal', () => {
    const d = draft({ splitType: 'SHARES' })
    expect(valueText(d, 'SHARES', 'a')).toBe('1')
    const result = evaluate(d)
    expect(shareOf(result)).toEqual({ a: 3334, b: 3333, c: 3333 })
    expect(result.summary.totalShares).toBe(3)
  })

  it('shares: proportional amounts (2, 1, 1 is a half and two quarters)', () => {
    const result = evaluate(values('SHARES', { a: '2', b: '1', c: '1' }))
    expect(shareOf(result)).toEqual({ a: 5000, b: 2500, c: 2500 })
    expect(result.summary).toEqual(summary({ totalPaise: 10_000, allocatedPaise: 10_000, remainingPaise: 0, totalShares: 4 }))
    // ₹100 in 3, 3 and 1 shares (7): 42.857…, 42.857…, 14.285…; the leftover paisa goes by remainder, then member id.
    expect(shareOf(evaluate(values('SHARES', { a: '3', b: '3', c: '1' })))).toEqual({ a: 4286, b: 4286, c: 1428 })
  })

  it('shares: whole numbers from 1 to 999', () => {
    const errorFor = (typed: string) => evaluate(values('SHARES', { a: '1', b: '1', c: typed })).errors.person.c
    expect(errorFor('')).toBe('Enter their shares.')
    expect(errorFor('0')).toBe('Give them at least one share, or leave them out of the split.')
    expect(errorFor('1.5')).toBe('Shares are whole numbers.')
    expect(errorFor('1000')).toBe('Up to 999 shares each.')
  })

  it('switching method keeps what was typed for each; choosing another group clears it', () => {
    let d = draft({ splitType: 'UNEQUAL' })
    d = setValueText(d, 'UNEQUAL', 'a', '70')
    d = setValueText(d, 'PERCENTAGE', 'a', '70')
    d = setValueText(d, 'SHARES', 'a', '7')
    expect([valueText(d, 'UNEQUAL', 'a'), valueText(d, 'PERCENTAGE', 'a'), valueText(d, 'SHARES', 'a')]).toEqual(['70', '70', '7'])
    expect(evaluate({ ...d, splitType: 'SPLIT' }).ok).toBe(true)
    expect(evaluate({ ...d, splitType: 'SHARES' }).summary.totalShares).toBe(9)
    const moved = draftForMembers(d, [A, B], 'user-a')
    expect([moved.amounts, moved.percentages, moved.shares]).toEqual([{}, {}, {}])
  })
})

describe('what is sent to the create-group-expense function', () => {
  it('a Split: tidied title, the amount in paise, participants in group order, no items, no empty note, no shares', () => {
    const d = draft({ title: '  Cab   to the airport ', participants: ['c', 'a', 'b'], note: '  \n ' })
    expect(toCreateExpenseRequest('g1', 'req-1', d, evaluate(d))).toEqual({
      groupId: 'g1',
      requestId: 'req-1',
      title: 'Cab to the airport',
      note: null,
      category: 'food',
      date: TODAY,
      paidBy: 'a',
      method: 'SPLIT',
      totalPaise: 10_000,
      participants: ['a', 'b', 'c'],
      values: null,
      items: null,
    })
  })

  it('exact amounts, percentages and shares: what was entered for each person in the split, in paise, basis points or shares, never their shares', () => {
    const typed = { amounts: { a: '50', b: '30.5', c: '19.50', e: '99' }, percentages: { a: '50', b: '33.33', c: '16.67' }, shares: { a: '2', c: '3' } }
    const request = (splitType: ExpenseDraft['splitType']) => {
      const d = draft({ ...typed, splitType, participants: ['c', 'b', 'a'] })
      return toCreateExpenseRequest('g1', 'req-1', d, evaluate(d))
    }
    expect(request('UNEQUAL')).toMatchObject({ method: 'UNEQUAL', totalPaise: 10_000, participants: ['a', 'b', 'c'], items: null })
    expect(request('UNEQUAL').values).toEqual([
      { participantId: 'a', value: 5000 },
      { participantId: 'b', value: 3050 },
      { participantId: 'c', value: 1950 },
    ])
    expect(request('PERCENTAGE').values).toEqual([
      { participantId: 'a', value: 5000 },
      { participantId: 'b', value: 3333 },
      { participantId: 'c', value: 1667 },
    ])
    // Bilal has no shares typed: one, as shown.
    expect(request('SHARES').values).toEqual([
      { participantId: 'a', value: 2 },
      { participantId: 'b', value: 1 },
      { participantId: 'c', value: 3 },
    ])
    expect(JSON.stringify(request('PERCENTAGE'))).not.toMatch(/share/i)
  })

  it('a Dutch expense: each item with its price in paise and who had it, in split order', () => {
    const d: ExpenseDraft = {
      ...DINNER(),
      amount: '850',
      note: 'Paid by card ',
      participants: ['a', 'b'],
      items: [
        item({ key: 'k1', name: ' Pasta ', price: '400', consumers: ['b', 'a'] }),
        item({ key: 'k2', name: 'Beer', price: '150', quantity: '3', split: 'units', units: { b: 1, a: 2, c: 0 } }),
      ],
    }
    const request = toCreateExpenseRequest('g1', 'req-1', d, evaluate(d))
    expect(request.totalPaise).toBe(85_000)
    expect(request.note).toBe('Paid by card')
    expect(request.items).toEqual([
      { id: 'k1', name: 'Pasta', unitPricePaise: 40_000, quantity: 1, sharing: 'equal', consumers: [{ participantId: 'a', units: null }, { participantId: 'b', units: null }] },
      { id: 'k2', name: 'Beer', unitPricePaise: 15_000, quantity: 3, sharing: 'units', consumers: [{ participantId: 'a', units: 2 }, { participantId: 'b', units: 1 }] },
    ])
    expect(JSON.stringify(request)).not.toMatch(/share/i)
  })

  it('refuses a draft that is not ready', () => {
    const d = draft({ title: '' })
    expect(() => toCreateExpenseRequest('g1', 'r', d, evaluate(d))).toThrow()
  })

  it('the server saves exactly what the preview shows', async () => {
    const GROUP = '10000000-0000-4000-8000-000000000001'
    const uuid = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const members = [person(uuid(3), 'Chitra'), person(uuid(1), 'Asha'), person(uuid(2), 'Bilal')]
    const [c, a, b] = members.map((m) => m.memberId) as [string, string, string]
    const drafts: ExpenseDraft[] = [
      draft({ amount: '1000.01', paidBy: a, participants: [a, b, c] }),
      draft({
        amount: '1230.10',
        paidBy: b,
        participants: [c, a, b],
        splitType: 'DUTCH',
        items: [
          item({ name: 'Chai', price: '10.01', quantity: '3', consumers: [a, b, c] }),
          item({ name: 'Samosa', price: '0.07', quantity: '1', consumers: [b, c] }),
          item({ name: 'Beer', price: '150', quantity: '8', split: 'units', units: { [a]: 3, [b]: 4, [c]: 1 } }),
        ],
      }),
      draft({ amount: '1000', paidBy: a, participants: [a, b, c], splitType: 'UNEQUAL', amounts: { [a]: '333.33', [b]: '333.33', [c]: '333.34' } }),
      draft({ amount: '1000.01', paidBy: c, participants: [a, b, c], splitType: 'PERCENTAGE', percentages: { [a]: '33.33', [b]: '33.33', [c]: '33.34' } }),
      draft({ amount: '999.99', paidBy: a, participants: [c, b], splitType: 'SHARES', shares: { [a]: '5', [b]: '2', [c]: '1' } }),
    ]
    for (const d of drafts) {
      const preview = evaluate(d, members)
      expect(preview.ok).toBe(true)
      const saved: SaveExpenseArgs[] = []
      const result = await handleCreateExpense(toCreateExpenseRequest(GROUP, uuid(99), d, preview), {
        authenticate: async () => 'user-1',
        loadGroup: async () => ({ status: 'active', members: members.map((m, i) => ({ id: m.memberId, userId: i === 1 ? 'user-1' : null, status: 'active' })) }),
        save: async (args) => (saved.push(args), { ok: true, id: 'e1' }),
        revise: async () => ({ ok: false, code: null, message: 'not used' }),
      })
      expect(result.status).toBe(200)
      expect(saved[0]!.p_participants).toEqual(
        preview.people!.map((p) => ({
          member_id: p.memberId,
          share_paise: p.amountPaise,
          ...(d.splitType === 'PERCENTAGE' ? { percentage_basis_points: p.value } : {}),
          ...(d.splitType === 'SHARES' ? { share_count: p.value } : {}),
        })),
      )
      if (d.splitType === 'DUTCH') {
        expect(saved[0]!.p_items!.map((i) => i.consumers.map((x) => x.share_paise))).toEqual(
          d.items.map((i) => [...preview.items[i.key]!.shares.values()]),
        )
      }
    }
  })

  it('calls the function with the request', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { id: 'expense-1' }, error: null })
    const client = { functions: { invoke } } as unknown as PockyClient
    const d = draft()
    const request = toCreateExpenseRequest('g1', 'req-1', d, evaluate(d))
    await expect(createGroupExpense(client, request)).resolves.toBe('expense-1')
    expect(invoke).toHaveBeenCalledWith('create-group-expense', { body: request })
  })

  it("turns the function's errors into messages people understand", async () => {
    const d = draft()
    const request = toCreateExpenseRequest('g1', 'r', d, evaluate(d))
    const httpError = (status: number, error: object) =>
      Object.assign(new Error('Edge Function returned a non-2xx status code'), {
        name: 'FunctionsHttpError',
        context: new Response(JSON.stringify({ error }), { status }),
      })
    const failing = (error: unknown) => ({ functions: { invoke: vi.fn().mockResolvedValue({ data: null, error }) } }) as unknown as PockyClient
    await expect(createGroupExpense(failing(httpError(422, { code: 'PKY14', message: 'not in group' })), request)).rejects.toMatchObject({
      code: 'PKY14',
      message: expect.stringMatching(/isn't in the group any more/),
    })
    await expect(createGroupExpense(failing(httpError(401, { code: 'unauthenticated', message: 'Sign in' })), request)).rejects.toMatchObject({
      message: 'Your session has ended. Please sign in again.',
    })
    await expect(createGroupExpense(failing(Object.assign(new Error('Failed to send'), { name: 'FunctionsFetchError' })), request)).rejects.toMatchObject({
      code: 'network',
      message: expect.stringMatching(/couldn't reach Pocky/),
    })
    await expect(createGroupExpense(failing(httpError(500, { code: 'internal', message: 'boom' })), request)).rejects.toMatchObject({
      message: "We couldn't save the expense. Please try again.",
    })
    expect(describeExpenseError({ code: 'PKY03' }).message).toMatch(/archived/)
    expect(describeExpenseError({ code: 'PKY15' }).message).toMatch(/don't add up/)
    expect(describeExpenseError({ code: '42501' }).message).toMatch(/no longer be a member/)
    expect(describeExpenseError({ code: '22023' }).message).toMatch(/weren't accepted/)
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
    const split = (split_type: string) => expenseCardFacts({ details: { split_type, participant_count: 2 }, subjectId: null, subjectName: 'Esha' }, 'u1').split
    expect(split('UNEQUAL')).toBe('Split by exact amounts · 2 people')
    expect(split('PERCENTAGE')).toBe('Split by percentage · 2 people')
    expect(split('SHARES')).toBe('Split by shares · 2 people')
    expect(split('RECEIPT')).toBe('Split by receipt items · 2 people')
    expect(split('toString')).toBeNull()
    expect(expenseCardFacts({ details: {}, subjectId: null, subjectName: null }, 'u1')).toEqual({ paidBy: null, split: null, category: null })
  })

  it('names people naturally', () => {
    expect(listNames([])).toBe('')
    expect(listNames(['Asha'])).toBe('Asha')
    expect(listNames(['Asha', 'Bilal', 'Chitra'])).toBe('Asha, Bilal and Chitra')
  })
})
