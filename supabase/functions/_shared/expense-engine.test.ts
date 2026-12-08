import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  apportion,
  calculateExpense,
  FULL_PERCENT_BASIS_POINTS,
  MAX_EXPENSE_PAISE,
  MAX_ITEM_QUANTITY,
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  MAX_SHARES,
  percentTenths,
  splitRefund,
  type Allocation,
  type Calculation,
  type CalculationSummary,
  type DutchInput,
  type ExpenseInput,
  type IssueCode,
  type ItemInput,
  type ValueInput,
  type ValueMethod,
} from './expense-engine.ts'

/** The engine's allocation, or a failed test that shows its issues. */
function allocate(calculation: Calculation): Allocation {
  if (!calculation.ok) throw new Error(`Expected a valid expense, got: ${calculation.issues.map((i) => i.code).join(', ')}`)
  return calculation.allocation
}

const amounts = (a: Allocation) => Object.fromEntries(a.participants.map((p) => [p.participantId, p.amountPaise]))
const codes = (c: Calculation) => (c.ok ? [] : c.issues.map((i) => i.code))
const issuesOf = (c: Calculation) => (c.ok ? [] : c.issues)
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)
/** A summary, with the fields a method doesn't use left null. */
const summary = (s: Pick<CalculationSummary, 'totalPaise' | 'allocatedPaise' | 'remainingPaise'> & Partial<CalculationSummary>): CalculationSummary => ({
  itemsTotalPaise: null,
  allocatedBasisPoints: null,
  remainingBasisPoints: null,
  totalShares: null,
  ...s,
})
/** floor(amount × weight / total weight), exactly (BigInt). */
const floorShare = (amount: number, weight: number, totalWeight: number) => Number((BigInt(amount) * BigInt(weight)) / BigInt(totalWeight))

/** UNEQUAL / PERCENTAGE / SHARES with a value per person ({ asha: 2, bilal: 1 }), everyone listed in the split. */
const byValues = <M extends ValueMethod>(method: M, totalPaise: number, values: Record<string, number>, participants = Object.keys(values), groupMemberIds?: string[]) =>
  ({
    method,
    totalPaise,
    participants,
    values: Object.entries(values).map(([participantId, value]) => ({ participantId, value })),
    ...(groupMemberIds ? { groupMemberIds } : {}),
  }) as ValueInput & { method: M }
const unequal = (totalPaise: number, values: Record<string, number>, participants?: string[]) => byValues('UNEQUAL', totalPaise, values, participants)
const percentage = (totalPaise: number, values: Record<string, number>, participants?: string[]) => byValues('PERCENTAGE', totalPaise, values, participants)
const shares = (totalPaise: number, values: Record<string, number>, participants?: string[]) => byValues('SHARES', totalPaise, values, participants)

const equal = (id: string, unitPricePaise: number, who: string[], quantity = 1, name = id): ItemInput => ({
  id,
  name,
  unitPricePaise,
  quantity,
  sharing: 'equal',
  consumers: who.map((participantId) => ({ participantId, units: null })),
})
const byUnits = (id: string, unitPricePaise: number, units: Record<string, number>, quantity = sum(Object.values(units)), name = id): ItemInput => ({
  id,
  name,
  unitPricePaise,
  quantity,
  sharing: 'units',
  consumers: Object.entries(units).map(([participantId, n]) => ({ participantId, units: n })),
})
const dutch = (totalPaise: number, participants: string[], items: ItemInput[], groupMemberIds?: string[]): DutchInput => ({
  method: 'DUTCH',
  totalPaise,
  participants,
  items,
  ...(groupMemberIds ? { groupMemberIds } : {}),
})

/* ---------- Largest-remainder rounding ---------- */

describe('apportion', () => {
  it('divides an amount equally, the leftover paise to the lowest ids', () => {
    expect(apportion(100_000, [{ participantId: 'c', weight: 1 }, { participantId: 'a', weight: 1 }, { participantId: 'b', weight: 1 }])).toEqual([
      33_333, 33_334, 33_333,
    ])
  })

  it('divides by weight, the largest remainders first', () => {
    // 1000 × 1/6 = 166.67, × 2/6 = 333.33, × 3/6 = 500
    expect(apportion(1000, [{ participantId: 'a', weight: 1 }, { participantId: 'b', weight: 2 }, { participantId: 'c', weight: 3 }])).toEqual([167, 333, 500])
  })

  it('gives ties to whoever has had the fewest leftover paise so far, then the lowest id', () => {
    const extras = new Map<string, number>()
    const people = ['a', 'b', 'c'].map((participantId) => ({ participantId, weight: 1 }))
    expect(apportion(100, people, extras)).toEqual([34, 33, 33])
    expect(apportion(100, people, extras)).toEqual([33, 34, 33])
    expect(apportion(100, people, extras)).toEqual([33, 33, 34])
    expect(apportion(200, people, extras)).toEqual([67, 67, 66])
    expect(Object.fromEntries(extras)).toEqual({ a: 2, b: 2, c: 1 })
  })

  it('refuses amounts and weights it cannot divide exactly', () => {
    expect(() => apportion(1.5, [{ participantId: 'a', weight: 1 }])).toThrow(RangeError)
    expect(() => apportion(-1, [{ participantId: 'a', weight: 1 }])).toThrow(RangeError)
    expect(() => apportion(10, [])).toThrow(RangeError)
    expect(() => apportion(10, [{ participantId: 'a', weight: 0 }])).toThrow(RangeError)
    expect(() => apportion(10, [{ participantId: 'a', weight: 1.5 }])).toThrow(RangeError)
    expect(() => apportion(Number.MAX_SAFE_INTEGER, [{ participantId: 'a', weight: 3 }])).toThrow(RangeError)
  })

  it('never creates or loses a paisa, and each part is within a paisa of its exact share', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: MAX_EXPENSE_PAISE }),
        fc.array(fc.integer({ min: 1, max: MAX_ITEM_QUANTITY }), { minLength: 1, maxLength: 40 }),
        (amount, weights) => {
          const claims = weights.map((weight, i) => ({ participantId: `p${i}`, weight }))
          const parts = apportion(amount, claims)
          const totalWeight = sum(weights)
          expect(sum(parts)).toBe(amount)
          parts.forEach((part, i) => {
            const floor = Math.floor((amount * weights[i]!) / totalWeight)
            expect(part).toBeGreaterThanOrEqual(0)
            expect(part === floor || part === floor + 1).toBe(true)
          })
        },
      ),
    )
  })
})

/* ---------- SPLIT ---------- */

describe('SPLIT', () => {
  it('splits ₹1,000 between three people as ₹333.34, ₹333.33 and ₹333.33', () => {
    const c = calculateExpense({ method: 'SPLIT', totalPaise: 100_000, participants: ['asha', 'bilal', 'chitra'] })
    const a = allocate(c)
    expect(a.participants.map((p) => p.amountPaise)).toEqual([33_334, 33_333, 33_333])
    expect(a.participants.map((p) => p.value)).toEqual([null, null, null])
    expect(a.items).toEqual([])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 100_000, remainingPaise: 0 }))
  })

  it('gives one participant the whole amount', () => {
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 12_345, participants: ['solo'] }))
    expect(amounts(a)).toEqual({ solo: 12_345 })
  })

  it('splits evenly when the amount divides exactly', () => {
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 90_000, participants: ['a', 'b', 'c'] }))
    expect(amounts(a)).toEqual({ a: 30_000, b: 30_000, c: 30_000 })
  })

  it('splits between many people', () => {
    const participants = Array.from({ length: MAX_PARTICIPANTS }, (_, i) => `m${String(i).padStart(3, '0')}`)
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 1_000_007, participants }))
    expect(sum(a.participants.map((p) => p.amountPaise))).toBe(1_000_007)
    // 10,000.07 each: the 7 leftover paise go to the 7 lowest ids.
    expect(a.participants.filter((p) => p.amountPaise === 10_001).map((p) => p.participantId)).toEqual(participants.slice(0, 7))
  })

  it('splits the largest amount allowed exactly', () => {
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: MAX_EXPENSE_PAISE, participants: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }))
    expect(sum(a.participants.map((p) => p.amountPaise))).toBe(MAX_EXPENSE_PAISE)
    expect(a.participants.map((p) => p.amountPaise)).toEqual([1_428_571_429, 1_428_571_429, 1_428_571_429, 1_428_571_429, 1_428_571_428, 1_428_571_428, 1_428_571_428])
  })

  it('allocates to the selected participants only, in the order given', () => {
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 1000, participants: ['c', 'a'], groupMemberIds: ['a', 'b', 'c', 'd'] }))
    expect(a.participants.map((p) => p.participantId)).toEqual(['c', 'a'])
    expect(amounts(a)).toEqual({ a: 500, c: 500 })
  })

  it('gives the same amounts whatever order people were picked in', () => {
    const one = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 1001, participants: ['x', 'y', 'z'] }))
    const two = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 1001, participants: ['z', 'y', 'x'] }))
    expect(amounts(one)).toEqual(amounts(two))
    expect(amounts(one)).toEqual({ x: 334, y: 334, z: 333 })
  })

  it('refuses an amount smaller than the number of people', () => {
    const c = calculateExpense({ method: 'SPLIT', totalPaise: 2, participants: ['a', 'b', 'c'] })
    expect(codes(c)).toEqual(['total_too_small'])
    expect(c.summary).toEqual(summary({ totalPaise: 2, allocatedPaise: 0, remainingPaise: 2 }))
  })

  it.each([
    ['zero', 0],
    ['negative', -500],
    ['a fraction of a paisa', 100.5],
    ['not a number', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
    ['over ₹10 crore', MAX_EXPENSE_PAISE + 1],
  ])('refuses an amount that is %s', (_, totalPaise) => {
    const c = calculateExpense({ method: 'SPLIT', totalPaise, participants: ['a'] })
    expect(codes(c)).toEqual(['total_invalid'])
    expect(c.ok ? null : c.summary.totalPaise).toBeNull()
  })

  it('refuses an expense with nobody, someone twice, someone outside the group or too many people', () => {
    expect(codes(calculateExpense({ method: 'SPLIT', totalPaise: 100, participants: [] }))).toEqual(['participants_empty'])
    expect(codes(calculateExpense({ method: 'SPLIT', totalPaise: 100, participants: ['a', 'a'] }))).toEqual(['participant_duplicate'])
    expect(codes(calculateExpense({ method: 'SPLIT', totalPaise: 100, participants: ['a', ''] }))).toEqual(['participant_invalid'])
    const outsider = calculateExpense({ method: 'SPLIT', totalPaise: 100, participants: ['a', 'stranger'], groupMemberIds: ['a', 'b'] })
    expect(outsider.ok ? null : outsider.issues).toEqual([expect.objectContaining({ code: 'participant_not_in_group', participantIds: ['stranger'] })])
    const crowd = Array.from({ length: MAX_PARTICIPANTS + 1 }, (_, i) => `p${i}`)
    expect(codes(calculateExpense({ method: 'SPLIT', totalPaise: 1_000_000, participants: crowd }))).toEqual(['participants_too_many'])
  })

  it('reports every problem at once, and no allocation', () => {
    const c = calculateExpense({ method: 'SPLIT', totalPaise: 0, participants: [] })
    expect(c.ok).toBe(false)
    expect(codes(c)).toEqual(['total_invalid', 'participants_empty'])
    expect('allocation' in c).toBe(false)
  })
})

/* ---------- UNEQUAL ---------- */

describe('UNEQUAL (exact amounts)', () => {
  it('charges each person exactly what was entered', () => {
    const c = calculateExpense(unequal(100_000, { asha: 50_050, bilal: 30_000, chitra: 19_950 }))
    const a = allocate(c)
    expect(a.method).toBe('UNEQUAL')
    expect(a.participants).toEqual([
      { participantId: 'asha', amountPaise: 50_050, value: 50_050, items: [] },
      { participantId: 'bilal', amountPaise: 30_000, value: 30_000, items: [] },
      { participantId: 'chitra', amountPaise: 19_950, value: 19_950, items: [] },
    ])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 100_000, remainingPaise: 0 }))
  })

  it('lets one person owe the whole amount, and handles the largest amount allowed', () => {
    expect(amounts(allocate(calculateExpense(unequal(12_345, { solo: 12_345 }))))).toEqual({ solo: 12_345 })
    const big = allocate(calculateExpense(unequal(MAX_EXPENSE_PAISE, { a: MAX_EXPENSE_PAISE - 1, b: 1 })))
    expect(amounts(big)).toEqual({ a: MAX_EXPENSE_PAISE - 1, b: 1 })
  })

  it('refuses amounts a paisa short of the total, or a paisa over, with the difference and what remains', () => {
    const short = calculateExpense(unequal(100_000, { a: 50_000, b: 49_999 }))
    expect(issuesOf(short)).toEqual([expect.objectContaining({ code: 'amounts_total_mismatch', field: 'values', differencePaise: -1 })])
    expect(short.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 99_999, remainingPaise: 1 }))
    const over = calculateExpense(unequal(100_000, { a: 50_000, b: 50_001 }))
    expect(issuesOf(over)).toEqual([expect.objectContaining({ code: 'amounts_total_mismatch', differencePaise: 1, message: "The amounts come to more than the expense's total." })])
    expect(over.summary.remainingPaise).toBe(-1)
    expect('allocation' in over).toBe(false)
  })

  it('refuses a participant with no amount, and counts what has been entered so far', () => {
    const c = calculateExpense(unequal(100_000, { a: 60_000, b: 40_000 }, ['a', 'b', 'c']))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'value_missing', field: 'values', participantIds: ['c'], message: 'Enter how much each person owes.' })])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 100_000, remainingPaise: 0 }))
  })

  it.each([
    ['zero', 0, 'Enter more than zero, or leave them out of the split.'],
    ['negative', -100, 'Enter more than zero, or leave them out of the split.'],
    ['a fraction of a paisa', 10.5, 'Amounts are whole paise.'],
    ['not a number', Number.NaN, 'Amounts are whole paise.'],
    ['over ₹10 crore', MAX_EXPENSE_PAISE + 1, 'Keep it under ₹10,00,00,000.'],
  ])('refuses an amount that is %s', (_, value, message) => {
    const c = calculateExpense(unequal(1000, { a: 1000, b: value }))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'value_invalid', participantIds: ['b'], message })])
    // Only valid amounts count towards what is allocated.
    expect(c.summary.allocatedPaise).toBe(1000)
  })

  it('refuses amounts for people outside the split, or two amounts for one person', () => {
    const outsider = calculateExpense(unequal(1000, { a: 600, z: 400 }, ['a']))
    expect(codes(outsider)).toEqual(['value_not_participant', 'amounts_total_mismatch'])
    expect(issuesOf(outsider)[0]).toMatchObject({ participantIds: ['z'] })
    const twice = calculateExpense({ method: 'UNEQUAL', totalPaise: 1000, participants: ['a'], values: [{ participantId: 'a', value: 1000 }, { participantId: 'a', value: 1000 }] })
    expect(issuesOf(twice)).toEqual([expect.objectContaining({ code: 'value_duplicate', participantIds: ['a'] })])
  })

  it('reports every problem at once, and checks the total only once every amount is valid', () => {
    const c = calculateExpense(unequal(0, { a: 0 }, ['a', 'b']))
    expect(codes(c)).toEqual(['total_invalid', 'value_invalid', 'value_missing'])
  })
})

/* ---------- PERCENTAGE ---------- */

describe('PERCENTAGE', () => {
  it('works out each person’s part from their percentage', () => {
    const c = calculateExpense(percentage(100_000, { a: 5000, b: 2500, c: 2500 }))
    const a = allocate(c)
    expect(a.method).toBe('PERCENTAGE')
    expect(amounts(a)).toEqual({ a: 50_000, b: 25_000, c: 25_000 })
    expect(a.participants.map((p) => p.value)).toEqual([5000, 2500, 2500])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 100_000, remainingPaise: 0, allocatedBasisPoints: 10_000, remainingBasisPoints: 0 }))
  })

  it('takes percentages to two decimal places: 33.33% + 33.33% + 33.34%', () => {
    expect(amounts(allocate(calculateExpense(percentage(10_000, { a: 3333, b: 3333, c: 3334 }))))).toEqual({ a: 3333, b: 3333, c: 3334 })
  })

  it('rounds uneven amounts by largest remainder: the leftover paisa goes to the largest remainder', () => {
    // ₹100.01: 3333.33…, 3333.33… and 3334.33… paise. The one paisa left over goes to c (.3334 > .3333).
    expect(amounts(allocate(calculateExpense(percentage(10_001, { a: 3333, b: 3333, c: 3334 }))))).toEqual({ a: 3333, b: 3333, c: 3335 })
    // ₹0.03: 0.9999, 0.9999 and 1.0002 paise. Two paise left over: a and b have the largest remainders.
    expect(amounts(allocate(calculateExpense(percentage(3, { a: 3333, b: 3333, c: 3334 }))))).toEqual({ a: 1, b: 1, c: 1 })
  })

  it('breaks ties by the lowest id, whatever order people were listed in', () => {
    // ₹0.03 at 50% each: 1.5 paise each. The odd paisa goes to the lower id.
    expect(amounts(allocate(calculateExpense(percentage(3, { b: 5000, a: 5000 }, ['b', 'a']))))).toEqual({ a: 2, b: 1 })
    expect(amounts(allocate(calculateExpense(percentage(3, { a: 5000, b: 5000 }, ['a', 'b']))))).toEqual({ a: 2, b: 1 })
  })

  it('gives one person at 100% the whole amount, and splits the largest amount allowed exactly', () => {
    expect(amounts(allocate(calculateExpense(percentage(99_999, { solo: 10_000 }))))).toEqual({ solo: 99_999 })
    const big = allocate(calculateExpense(percentage(MAX_EXPENSE_PAISE, { a: 3333, b: 3333, c: 3334 })))
    expect(amounts(big)).toEqual({ a: 3_333_000_000, b: 3_333_000_000, c: 3_334_000_000 })
    const odd = allocate(calculateExpense(percentage(MAX_EXPENSE_PAISE - 1, { a: 1, b: 9999 })))
    expect(sum(odd.participants.map((p) => p.amountPaise))).toBe(MAX_EXPENSE_PAISE - 1)
  })

  it.each([
    ['99.99%', { a: 5000, b: 4999 }, -1, 'The percentages add up to less than 100%.'],
    ['100.01%', { a: 5000, b: 5001 }, 1, 'The percentages add up to more than 100%.'],
    ['90%', { a: 4500, b: 4500 }, -1000, 'The percentages add up to less than 100%.'],
    ['150%', { a: 10_000, b: 5000 }, 5000, 'The percentages add up to more than 100%.'],
  ])('refuses percentages that add up to %s, with the difference', (_, values, differenceBasisPoints, message) => {
    const c = calculateExpense(percentage(100_000, values))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'percentages_total_mismatch', field: 'values', differenceBasisPoints, message })])
    expect(c.summary).toMatchObject({ allocatedPaise: 0, remainingBasisPoints: -differenceBasisPoints })
    expect('allocation' in c).toBe(false)
  })

  it.each([
    ['0%', 0, 'Enter more than 0%, or leave them out of the split.'],
    ['negative', -2500, 'Enter more than 0%, or leave them out of the split.'],
    ['more than 100%', 10_001, "A percentage can't be more than 100%."],
    ['more precise than 0.01%', 3333.3, 'Percentages have at most two decimal places.'],
    ['not a number', Number.NaN, 'Percentages have at most two decimal places.'],
  ])('refuses a percentage that is %s', (_, value, message) => {
    const c = calculateExpense(percentage(100_000, { a: 10_000 - 2500, b: value }))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'value_invalid', participantIds: ['b'], message })])
  })

  it('refuses a participant with no percentage, and shows how much of 100% is left', () => {
    const c = calculateExpense(percentage(100_000, { a: 2500, b: 5000 }, ['a', 'b', 'c']))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'value_missing', participantIds: ['c'], message: 'Enter a percentage for each person.' })])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 0, remainingPaise: 100_000, allocatedBasisPoints: 7500, remainingBasisPoints: 2500 }))
  })

  it('refuses an amount too small for everyone to owe something', () => {
    // ₹0.01 at 50% each: one of them would owe nothing.
    const c = calculateExpense(percentage(1, { a: 5000, b: 5000 }))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'total_too_small', field: 'total', participantIds: ['b'], message: "That's too small to split this way: someone would owe nothing." })])
    expect(issuesOf(calculateExpense(percentage(1, { a: 9800, b: 100, c: 100 })))).toEqual([
      expect.objectContaining({ code: 'total_too_small', participantIds: ['b', 'c'], message: "That's too small to split this way: 2 people would owe nothing." }),
    ])
  })
})

/* ---------- SHARES ---------- */

describe('SHARES', () => {
  it('divides in proportion to the shares: 2, 1 and 1 pay half, a quarter and a quarter', () => {
    const c = calculateExpense(shares(100_000, { a: 2, b: 1, c: 1 }))
    const a = allocate(c)
    expect(a.method).toBe('SHARES')
    expect(amounts(a)).toEqual({ a: 50_000, b: 25_000, c: 25_000 })
    expect(a.participants.map((p) => p.value)).toEqual([2, 1, 1])
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, allocatedPaise: 100_000, remainingPaise: 0, totalShares: 4 }))
  })

  it('rounds uneven amounts by largest remainder', () => {
    // ₹1,000.01 in quarters: 50,000.5, 25,000.25 and 25,000.25 paise. The leftover paisa goes to a.
    expect(amounts(allocate(calculateExpense(shares(100_001, { a: 2, b: 1, c: 1 }))))).toEqual({ a: 50_001, b: 25_000, c: 25_000 })
    // ₹100 in sevenths (3, 2, 2): 4285.71…, 2857.14… and 2857.14… paise.
    expect(amounts(allocate(calculateExpense(shares(10_000, { a: 3, b: 2, c: 2 }))))).toEqual({ a: 4286, b: 2857, c: 2857 })
  })

  it('with one share each, splits exactly like an equal split', () => {
    const equal = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 100_000, participants: ['a', 'b', 'c'] }))
    expect(amounts(allocate(calculateExpense(shares(100_000, { a: 1, b: 1, c: 1 }))))).toEqual(amounts(equal))
  })

  it('splits the largest amount allowed with the most shares allowed', () => {
    const a = allocate(calculateExpense(shares(MAX_EXPENSE_PAISE, { a: MAX_SHARES, b: 1, c: 7 })))
    expect(sum(a.participants.map((p) => p.amountPaise))).toBe(MAX_EXPENSE_PAISE)
  })

  it.each([
    ['zero', 0, 'Give them at least one share, or leave them out of the split.'],
    ['negative', -1, 'Give them at least one share, or leave them out of the split.'],
    ['a fraction', 1.5, 'Shares are whole numbers.'],
    ['too many', MAX_SHARES + 1, `Up to ${MAX_SHARES} shares each.`],
  ])('refuses a number of shares that is %s', (_, value, message) => {
    const c = calculateExpense(shares(1000, { a: 1, b: value }))
    expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'value_invalid', participantIds: ['b'], message })])
    expect(c.summary.totalShares).toBe(1)
  })

  it('refuses a participant with no shares, and an amount too small for everyone to owe something', () => {
    expect(issuesOf(calculateExpense(shares(1000, { a: 2 }, ['a', 'b'])))).toEqual([expect.objectContaining({ code: 'value_missing', participantIds: ['b'] })])
    expect(issuesOf(calculateExpense(shares(1, { a: 1, b: 1 })))).toEqual([expect.objectContaining({ code: 'total_too_small', participantIds: ['b'] })])
  })
})

/* ---------- Anything else ---------- */

describe('any method', () => {
  it('refuses a method it does not know, with no allocation', () => {
    const c = calculateExpense({ method: 'BY_VIBES', totalPaise: 1000, participants: ['a'] } as unknown as ExpenseInput)
    expect(codes(c)).toEqual(['method_invalid'])
    expect('allocation' in c).toBe(false)
  })

  it('refuses people outside the group, whatever the method', () => {
    for (const input of [unequal(1000, { a: 500, z: 500 }), percentage(1000, { a: 5000, z: 5000 }), shares(1000, { a: 1, z: 1 })]) {
      const c = calculateExpense({ ...input, groupMemberIds: ['a', 'b'] })
      expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'participant_not_in_group', participantIds: ['z'] })])
    }
  })

  it('refuses an expense with nobody in it, whatever the method', () => {
    for (const method of ['UNEQUAL', 'PERCENTAGE', 'SHARES'] as const) {
      expect(codes(calculateExpense(byValues(method, 1000, {})))).toEqual(['participants_empty'])
    }
  })
})

/* ---------- DUTCH ---------- */

describe('DUTCH', () => {
  it('shares each item between only the people who had it', () => {
    const a = allocate(
      calculateExpense(
        dutch(130_000, ['asha', 'bilal', 'chitra'], [
          equal('pasta', 60_000, ['asha', 'bilal']),
          equal('dessert', 30_000, ['asha', 'bilal', 'chitra']),
          equal('wine', 40_000, ['chitra']),
        ]),
      ),
    )
    expect(amounts(a)).toEqual({ asha: 40_000, bilal: 40_000, chitra: 50_000 })
    expect(a.items.map((i) => [i.itemId, i.amountPaise, i.shares.map((s) => s.participantId)])).toEqual([
      ['pasta', 60_000, ['asha', 'bilal']],
      ['dessert', 30_000, ['asha', 'bilal', 'chitra']],
      ['wine', 40_000, ['chitra']],
    ])
  })

  it("sums each person's items into their amount, with what they had", () => {
    const a = allocate(calculateExpense(dutch(95_000, ['a', 'b'], [equal('pizza', 50_000, ['a', 'b']), byUnits('beer', 15_000, { a: 2, b: 1 })])))
    expect(a.participants).toEqual([
      { participantId: 'a', amountPaise: 55_000, value: null, items: [{ itemId: 'pizza', units: null, amountPaise: 25_000 }, { itemId: 'beer', units: 2, amountPaise: 30_000 }] },
      { participantId: 'b', amountPaise: 40_000, value: null, items: [{ itemId: 'pizza', units: null, amountPaise: 25_000 }, { itemId: 'beer', units: 1, amountPaise: 15_000 }] },
    ])
  })

  it('shares an item by quantity: unit price × units, exactly', () => {
    const a = allocate(calculateExpense(dutch(99_900, ['a', 'b', 'c'], [byUnits('beer', 11_100, { a: 4, b: 3, c: 2 })])))
    expect(amounts(a)).toEqual({ a: 44_400, b: 33_300, c: 22_200 })
  })

  it('shares an item with a quantity equally unless the quantities differ', () => {
    // 3 plates of momos shared equally between 2 people.
    const a = allocate(calculateExpense(dutch(45_000, ['a', 'b'], [equal('momos', 15_000, ['a', 'b'], 3)])))
    expect(amounts(a)).toEqual({ a: 22_500, b: 22_500 })
  })

  it('spreads the leftover paise of several items fairly', () => {
    // Each ₹1 item between 3 people leaves 1 paisa over: it goes to someone who hasn't had one yet.
    const a = allocate(calculateExpense(dutch(300, ['a', 'b', 'c'], [equal('x', 100, ['a', 'b', 'c']), equal('y', 100, ['a', 'b', 'c']), equal('z', 100, ['a', 'b', 'c'])])))
    expect(amounts(a)).toEqual({ a: 100, b: 100, c: 100 })
    expect(a.items.map((i) => i.shares.map((s) => s.amountPaise))).toEqual([
      [34, 33, 33],
      [33, 34, 33],
      [33, 33, 34],
    ])
  })

  it("gives nothing for an item to anyone who didn't have it", () => {
    const a = allocate(calculateExpense(dutch(1001, ['a', 'b', 'c'], [equal('x', 1000, ['a', 'c']), equal('y', 1, ['b'])])))
    expect(a.items[0]!.shares.map((s) => s.participantId)).toEqual(['a', 'c'])
    expect(a.participants.find((p) => p.participantId === 'b')!.items.map((i) => i.itemId)).toEqual(['y'])
  })

  it('updates correctly when who had an item changes', () => {
    const before = allocate(calculateExpense(dutch(90_000, ['a', 'b', 'c'], [equal('x', 60_000, ['a', 'b', 'c']), equal('y', 30_000, ['c'])])))
    expect(amounts(before)).toEqual({ a: 20_000, b: 20_000, c: 50_000 })
    const after = allocate(calculateExpense(dutch(90_000, ['a', 'b', 'c'], [equal('x', 60_000, ['a', 'b']), equal('y', 30_000, ['c'])])))
    expect(amounts(after)).toEqual({ a: 30_000, b: 30_000, c: 30_000 })
    const units = allocate(calculateExpense(dutch(90_000, ['a', 'b', 'c'], [byUnits('x', 20_000, { a: 1, b: 2 }), equal('y', 30_000, ['c'])])))
    expect(amounts(units)).toEqual({ a: 20_000, b: 40_000, c: 30_000 })
  })

  it("refuses items that don't add up to the expense amount, with the difference", () => {
    const short = calculateExpense(dutch(100_000, ['a', 'b'], [equal('x', 60_000, ['a', 'b'])]))
    expect(short.ok).toBe(false)
    expect(short.ok ? null : short.issues).toEqual([expect.objectContaining({ code: 'items_total_mismatch', field: 'items', differencePaise: -40_000 })])
    expect(short.summary).toEqual(summary({ totalPaise: 100_000, itemsTotalPaise: 60_000, allocatedPaise: 60_000, remainingPaise: 40_000 }))

    const over = calculateExpense(dutch(50_000, ['a'], [equal('x', 60_000, ['a'])]))
    expect(over.ok ? null : over.issues).toEqual([expect.objectContaining({ code: 'items_total_mismatch', differencePaise: 10_000 })])
    expect(over.summary.remainingPaise).toBe(-10_000)
  })

  it('refuses an expense where someone in the split had nothing', () => {
    const c = calculateExpense(dutch(1000, ['a', 'b', 'c'], [equal('x', 1000, ['a'])]))
    expect(c.ok ? null : c.issues).toEqual([expect.objectContaining({ code: 'participant_without_items', participantIds: ['b', 'c'] })])
  })

  it('refuses consumers who are not in the split, or on an item twice', () => {
    const outsider = calculateExpense(dutch(1000, ['a'], [equal('x', 1000, ['a', 'z'])]))
    expect(outsider.ok ? null : outsider.issues).toEqual([
      expect.objectContaining({ code: 'item_consumer_not_participant', itemId: 'x', itemField: 'consumers', participantIds: ['z'] }),
    ])
    expect(codes(calculateExpense(dutch(1000, ['a'], [equal('x', 1000, ['a', 'a'])])))).toEqual(['item_consumer_duplicate'])
  })

  it('checks that units add up to the quantity', () => {
    const under = calculateExpense(dutch(4000, ['a', 'b'], [byUnits('beer', 1000, { a: 1, b: 1 }, 4)]))
    expect(under.ok ? null : under.issues).toEqual([expect.objectContaining({ code: 'item_units_mismatch', unitsAssigned: 2, quantity: 4, message: '2 of 4 still to assign.' })])
    const over = calculateExpense(dutch(2000, ['a', 'b'], [byUnits('beer', 1000, { a: 2, b: 1 }, 2)]))
    expect(over.ok ? null : over.issues).toEqual([expect.objectContaining({ code: 'item_units_mismatch', unitsAssigned: 3, quantity: 2 })])
    expect(codes(calculateExpense(dutch(2000, ['a', 'b'], [byUnits('beer', 1000, { a: 2, b: 0 }, 2)])))).toContain('item_units_invalid')
    expect(codes(calculateExpense(dutch(2000, ['a'], [byUnits('beer', 1000, { a: 1.5 }, 2)])))).toContain('item_units_invalid')
    const equalWithUnits: ItemInput = { ...equal('x', 1000, ['a']), consumers: [{ participantId: 'a', units: 1 }] }
    expect(codes(calculateExpense(dutch(1000, ['a'], [equalWithUnits])))).toEqual(['item_units_invalid'])
  })

  it.each<[string, Partial<ItemInput>, IssueCode]>([
    ['an empty name', { name: '   ' }, 'item_name_empty'],
    ['a long name', { name: 'x'.repeat(61) }, 'item_name_too_long'],
    ['a zero price', { unitPricePaise: 0 }, 'item_price_invalid'],
    ['a negative price', { unitPricePaise: -100 }, 'item_price_invalid'],
    ['a fractional price', { unitPricePaise: 99.5 }, 'item_price_invalid'],
    ['a zero quantity', { quantity: 0 }, 'item_quantity_invalid'],
    ['a fractional quantity', { quantity: 1.5 }, 'item_quantity_invalid'],
    ['too large a quantity', { quantity: MAX_ITEM_QUANTITY + 1 }, 'item_quantity_invalid'],
    ['nobody who had it', { consumers: [] }, 'item_consumers_empty'],
    ['no id', { id: '' }, 'item_id_invalid'],
    ['an unknown way of sharing', { sharing: 'percent' as never }, 'item_sharing_invalid'],
  ])('refuses an item with %s', (_, patch, code) => {
    const c = calculateExpense(dutch(1000, ['a'], [{ ...equal('x', 1000, ['a']), ...patch }]))
    expect(c.ok).toBe(false)
    expect(c.ok ? null : c.issues[0]).toEqual(expect.objectContaining({ code, field: 'item', itemIndex: 0 }))
    expect('allocation' in c).toBe(false)
  })

  it('refuses an item too small to share between the people who had it', () => {
    expect(codes(calculateExpense(dutch(2, ['a', 'b', 'c'], [equal('mint', 2, ['a', 'b', 'c'])])))).toEqual(['item_too_small_to_share'])
  })

  it('refuses an item that comes to more than the limit', () => {
    expect(codes(calculateExpense(dutch(MAX_EXPENSE_PAISE, ['a'], [equal('yacht', MAX_EXPENSE_PAISE, ['a'], 2)])))).toContain('item_amount_too_large')
  })

  it('refuses no items, too many items, and two items with the same id', () => {
    expect(codes(calculateExpense(dutch(1000, ['a'], [])))).toEqual(['items_empty'])
    const many = Array.from({ length: MAX_ITEMS + 1 }, (_, i) => equal(`i${i}`, 1, ['a']))
    expect(codes(calculateExpense(dutch(MAX_ITEMS + 1, ['a'], many)))).toContain('items_too_many')
    expect(codes(calculateExpense(dutch(2000, ['a'], [equal('x', 1000, ['a']), equal('x', 1000, ['a'])])))).toEqual(['item_id_duplicate'])
  })

  it('totals what is complete while an expense is being entered, without allocating', () => {
    const c = calculateExpense(dutch(100_000, ['a', 'b'], [equal('x', 30_000, ['a', 'b']), equal('y', 20_000, []), { ...equal('z', 0, ['a']), name: '' }]))
    expect(c.ok).toBe(false)
    expect(c.summary).toEqual(summary({ totalPaise: 100_000, itemsTotalPaise: 50_000, allocatedPaise: 30_000, remainingPaise: 70_000 }))
    expect(codes(c)).toEqual(['item_consumers_empty', 'item_name_empty', 'item_price_invalid'])
  })
})

/* ---------- Display ---------- */

describe('percentTenths (display only)', () => {
  it('rounds to a tenth of a percent, half up, without floating point', () => {
    expect(percentTenths(33_334, 100_000)).toBe(333)
    expect(percentTenths(1, 3)).toBe(333)
    expect(percentTenths(2, 3)).toBe(667)
    expect(percentTenths(1, 2000)).toBe(1) // 0.05% → 0.1%
    expect(percentTenths(0, 100)).toBe(0)
    expect(percentTenths(MAX_EXPENSE_PAISE, MAX_EXPENSE_PAISE)).toBe(1000)
    expect(() => percentTenths(1, 0)).toThrow(RangeError)
  })
})

/* ---------- Properties ---------- */

const ids = fc.uniqueArray(fc.string({ minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 20 })

/** A valid Dutch expense: participants, items each had by some of them, and the total they come to. */
const validDutch = ids.chain((people) =>
  fc
    .array(
      fc.record({
        who: fc.subarray(people, { minLength: 1 }),
        units: fc.boolean(),
        price: fc.integer({ min: 1, max: 5_000_000 }),
        weights: fc.array(fc.integer({ min: 1, max: 9 }), { minLength: people.length, maxLength: people.length }),
        quantity: fc.integer({ min: 1, max: 20 }),
      }),
      { minLength: 1, maxLength: 12 },
    )
    .map((specs) => {
      const items: ItemInput[] = specs.map((spec, n) => {
        if (spec.units) {
          const units = Object.fromEntries(spec.who.map((id, i) => [id, spec.weights[i]!]))
          return byUnits(`item-${n}`, spec.price, units)
        }
        // Enough paise for everyone who had it to pay something.
        return equal(`item-${n}`, spec.price + spec.who.length, spec.who, spec.quantity)
      })
      const onItems = new Set(items.flatMap((i) => i.consumers.map((c) => c.participantId)))
      const participants = people.filter((id) => onItems.has(id))
      const total = sum(items.map((i) => i.unitPricePaise * i.quantity))
      return dutch(total, participants, items)
    }),
)

const shuffled = <T,>(xs: T[]) => fc.shuffledSubarray(xs, { minLength: xs.length, maxLength: xs.length })

describe('properties', () => {
  it('SPLIT: shares add up to the total, are never negative and differ by at most a paisa', () => {
    fc.assert(
      fc.property(ids, fc.integer({ min: 1, max: MAX_EXPENSE_PAISE }), (participants, total) => {
        fc.pre(total >= participants.length)
        const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: total, participants }))
        const shares = a.participants.map((p) => p.amountPaise)
        expect(sum(shares)).toBe(total)
        expect(Math.min(...shares)).toBeGreaterThanOrEqual(1)
        expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1)
        expect(a.participants.map((p) => p.participantId)).toEqual(participants)
      }),
    )
  })

  it('SPLIT: the same input gives the same result, whatever the order of the people', () => {
    fc.assert(
      fc.property(
        ids.chain((people) => fc.tuple(fc.constant(people), shuffled(people))),
        fc.integer({ min: 20, max: 10_000_000 }),
        ([people, reordered], total) => {
          const one = calculateExpense({ method: 'SPLIT', totalPaise: total, participants: people })
          expect(calculateExpense({ method: 'SPLIT', totalPaise: total, participants: people })).toEqual(one)
          expect(amounts(allocate(calculateExpense({ method: 'SPLIT', totalPaise: total, participants: reordered })))).toEqual(amounts(allocate(one)))
        },
      ),
    )
  })

  it('DUTCH: everything adds up, nobody pays for what they did not have, and nothing is negative', () => {
    fc.assert(
      fc.property(validDutch, (input) => {
        const a = allocate(calculateExpense(input))
        expect(sum(a.participants.map((p) => p.amountPaise))).toBe(input.totalPaise)
        a.items.forEach((item, n) => {
          const source = input.items[n]!
          const had = new Set(source.consumers.map((c) => c.participantId))
          expect(item.amountPaise).toBe(source.unitPricePaise * source.quantity)
          expect(sum(item.shares.map((s) => s.amountPaise))).toBe(item.amountPaise)
          for (const share of item.shares) {
            expect(had.has(share.participantId)).toBe(true)
            expect(share.amountPaise).toBeGreaterThan(0)
            if (source.sharing === 'units') expect(share.amountPaise).toBe(source.unitPricePaise * share.units!)
          }
          if (source.sharing === 'equal') {
            const parts = item.shares.map((s) => s.amountPaise)
            expect(Math.max(...parts) - Math.min(...parts)).toBeLessThanOrEqual(1)
          }
        })
        for (const person of a.participants) {
          expect(person.amountPaise).toBe(sum(person.items.map((i) => i.amountPaise)))
          expect(person.amountPaise).toBeGreaterThan(0)
        }
      }),
    )
  })

  it('DUTCH: deterministic, and independent of the order people were picked or listed on items', () => {
    fc.assert(
      fc.property(
        validDutch.chain((input) =>
          fc.tuple(
            fc.constant(input),
            shuffled(input.participants),
            fc.tuple(...input.items.map((item) => shuffled(item.consumers))),
          ),
        ),
        ([input, participants, consumers]) => {
          const one = calculateExpense(input)
          expect(calculateExpense(structuredClone(input))).toEqual(one)
          const reordered = { ...input, participants, items: input.items.map((item, n) => ({ ...item, consumers: consumers[n]! })) }
          const two = allocate(calculateExpense(reordered))
          expect(amounts(two)).toEqual(amounts(allocate(one)))
          expect(two.items.map((i) => Object.fromEntries(i.shares.map((s) => [s.participantId, s.amountPaise])))).toEqual(
            allocate(one).items.map((i) => Object.fromEntries(i.shares.map((s) => [s.participantId, s.amountPaise]))),
          )
        },
      ),
    )
  })

  it("DUTCH: an expense whose items don't match its amount is refused with the exact difference", () => {
    fc.assert(
      fc.property(validDutch, fc.integer({ min: -1_000_000, max: 1_000_000 }), (input, delta) => {
        fc.pre(delta !== 0 && input.totalPaise + delta > 0)
        const c = calculateExpense({ ...input, totalPaise: input.totalPaise + delta })
        expect(c.ok).toBe(false)
        expect(c.ok ? null : c.issues).toEqual([expect.objectContaining({ code: 'items_total_mismatch', differencePaise: -delta })])
        expect(c.summary.remainingPaise).toBe(delta)
      }),
    )
  })

  it('DUTCH: changing who had an item moves only that item, and still adds up', () => {
    fc.assert(
      fc.property(validDutch, fc.nat(), (input, pick) => {
        const n = pick % input.items.length
        const item = input.items[n]!
        // Give the item to its first consumer alone; keep everyone else on another item if they can be.
        const sole = item.consumers[0]!.participantId
        const changed = { ...input, items: input.items.map((i, k) => (k === n ? equal(i.id, i.unitPricePaise, [sole], i.quantity) : i)) }
        const onItems = new Set(changed.items.flatMap((i) => i.consumers.map((c) => c.participantId)))
        const next = calculateExpense({ ...changed, participants: input.participants.filter((id) => onItems.has(id)) })
        const a = allocate(next)
        expect(sum(a.participants.map((p) => p.amountPaise))).toBe(input.totalPaise)
        expect(a.items[n]!.shares).toEqual([{ participantId: sole, units: null, amountPaise: item.unitPricePaise * item.quantity }])
      }),
    )
  })

  it('never returns allocations for invalid input', () => {
    fc.assert(
      fc.property(
        fc.record({
          method: fc.constantFrom('SPLIT' as const, 'DUTCH' as const),
          totalPaise: fc.oneof(fc.integer({ min: -100, max: 1000 }), fc.double()),
          participants: fc.array(fc.constantFrom('a', 'b', 'c', ''), { maxLength: 4 }),
          items: fc.array(
            fc.record({
              id: fc.constantFrom('x', 'y', ''),
              name: fc.constantFrom('Tea', '', ' '),
              unitPricePaise: fc.oneof(fc.integer({ min: -5, max: 500 }), fc.double()),
              quantity: fc.oneof(fc.integer({ min: -1, max: 4 }), fc.double()),
              sharing: fc.constantFrom('equal' as const, 'units' as const),
              consumers: fc.array(
                fc.record({ participantId: fc.constantFrom('a', 'b', 'c', 'z'), units: fc.option(fc.integer({ min: -1, max: 4 })) }),
                { maxLength: 4 },
              ),
            }),
            { maxLength: 3 },
          ),
        }),
        (input) => {
          const c = calculateExpense(input as DutchInput)
          if (!c.ok) {
            expect(c.issues.length).toBeGreaterThan(0)
            expect('allocation' in c).toBe(false)
            return
          }
          // Whatever was accepted adds up and is whole paise.
          expect(sum(c.allocation.participants.map((p) => p.amountPaise))).toBe(input.totalPaise)
          for (const p of c.allocation.participants) expect(Number.isSafeInteger(p.amountPaise) && p.amountPaise > 0).toBe(true)
        },
      ),
    )
  })
})

/* ---------- Properties: exact amounts, percentages and shares ---------- */

/** Percentages for n people (1 to 20), at least 0.01% each, that add up to exactly 100%. */
const validBasisPoints = fc.integer({ min: 1, max: 20 }).chain((n) =>
  fc
    .uniqueArray(fc.integer({ min: 1, max: FULL_PERCENT_BASIS_POINTS - 1 }), { minLength: n - 1, maxLength: n - 1 })
    .map((cuts) => {
      const points = [0, ...cuts.sort((x, y) => x - y), FULL_PERCENT_BASIS_POINTS]
      return points.slice(1).map((p, i) => p - points[i]!)
    }),
)
/** Distinct ids for a list of values. */
const withIds = (values: number[]) => Object.fromEntries(values.map((v, i) => [`p${String(i).padStart(2, '0')}`, v]))
const anyTotal = fc.integer({ min: 1, max: MAX_EXPENSE_PAISE })
const someShares = fc.array(fc.integer({ min: 1, max: MAX_SHARES }), { minLength: 1, maxLength: 30 })

/** Checks a proportional allocation: it adds up, and each part is floor or floor + 1 of its exact share. */
function expectLargestRemainder(c: Calculation, total: number, weights: Record<string, number>) {
  const totalWeight = sum(Object.values(weights))
  if (!c.ok) {
    // Only ever refused because someone's exact share is under a paisa and no leftover paisa reached them.
    expect(codes(c)).toEqual(['total_too_small'])
    for (const id of c.issues[0]!.participantIds!) expect(floorShare(total, weights[id]!, totalWeight)).toBe(0)
    return
  }
  const parts = c.allocation.participants
  expect(sum(parts.map((p) => p.amountPaise))).toBe(total)
  for (const p of parts) {
    const floor = floorShare(total, weights[p.participantId]!, totalWeight)
    expect(p.amountPaise === floor || p.amountPaise === floor + 1).toBe(true)
    expect(p.amountPaise).toBeGreaterThan(0)
    expect(p.value).toBe(weights[p.participantId])
  }
  // The leftover paise go to the largest remainders: anyone rounded up had at least the remainder of anyone rounded down.
  const remainder = (id: string) => (BigInt(total) * BigInt(weights[id]!)) % BigInt(totalWeight)
  const up = parts.filter((p) => p.amountPaise > floorShare(total, weights[p.participantId]!, totalWeight)).map((p) => remainder(p.participantId))
  const down = parts.filter((p) => p.amountPaise === floorShare(total, weights[p.participantId]!, totalWeight)).map((p) => remainder(p.participantId))
  if (up.length && down.length) expect(up.reduce((m, r) => (r < m ? r : m)) >= down.reduce((m, r) => (r > m ? r : m))).toBe(true)
}

describe('properties: exact amounts, percentages and shares', () => {
  it('PERCENTAGE: shares add up to the total, each within a paisa of its exact percentage, by largest remainder', () => {
    fc.assert(
      fc.property(validBasisPoints, anyTotal, (basisPoints, total) => {
        const values = withIds(basisPoints)
        expectLargestRemainder(calculateExpense(percentage(total, values)), total, values)
      }),
    )
  })

  it('PERCENTAGE: anything but exactly 100% is refused, with the exact difference and no allocation', () => {
    fc.assert(
      fc.property(validBasisPoints, fc.integer({ min: -500, max: 500 }), fc.nat(), anyTotal, (basisPoints, delta, pick, total) => {
        const i = pick % basisPoints.length
        const changed = basisPoints.map((bp, k) => (k === i ? bp + delta : bp))
        fc.pre(delta !== 0 && changed[i]! >= 1 && changed[i]! <= FULL_PERCENT_BASIS_POINTS)
        const c = calculateExpense(percentage(total, withIds(changed)))
        expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'percentages_total_mismatch', differenceBasisPoints: delta })])
        expect(c.summary.remainingBasisPoints).toBe(-delta)
        expect('allocation' in c).toBe(false)
      }),
    )
  })

  it('SHARES: shares add up to the total, each within a paisa of its exact proportion, by largest remainder', () => {
    fc.assert(
      fc.property(someShares, anyTotal, (weights, total) => {
        const values = withIds(weights)
        expectLargestRemainder(calculateExpense(shares(total, values)), total, values)
      }),
    )
  })

  it('SHARES: multiplying everyone’s shares by the same number changes nothing', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 99 }), { minLength: 1, maxLength: 20 }), fc.integer({ min: 2, max: 10 }), anyTotal, (weights, k, total) => {
        const one = calculateExpense(shares(total, withIds(weights)))
        const scaled = calculateExpense(shares(total, withIds(weights.map((w) => w * k))))
        expect(scaled.ok).toBe(one.ok)
        if (one.ok && scaled.ok) expect(amounts(scaled.allocation)).toEqual(amounts(one.allocation))
      }),
    )
  })

  it('SHARES with equal shares, and PERCENTAGE with equal percentages, match an equal split', () => {
    fc.assert(
      fc.property(ids, fc.integer({ min: 1, max: 50 }), anyTotal, (people, weight, total) => {
        fc.pre(total >= people.length)
        const equal = amounts(allocate(calculateExpense({ method: 'SPLIT', totalPaise: total, participants: people })))
        const bySharing = calculateExpense({ ...shares(total, {}), participants: people, values: people.map((participantId) => ({ participantId, value: weight })) })
        expect(amounts(allocate(bySharing))).toEqual(equal)
        if (FULL_PERCENT_BASIS_POINTS % people.length === 0) {
          const each = FULL_PERCENT_BASIS_POINTS / people.length
          const byPercent = calculateExpense({ ...percentage(total, {}), participants: people, values: people.map((participantId) => ({ participantId, value: each })) })
          expect(amounts(allocate(byPercent))).toEqual(equal)
        }
      }),
    )
  })

  it('UNEQUAL: amounts that add up are charged exactly; any other total is refused with the exact difference', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 100_000_000 }), { minLength: 1, maxLength: 30 }), fc.integer({ min: -1_000_000, max: 1_000_000 }), (entered, delta) => {
        const values = withIds(entered)
        const total = sum(entered)
        const a = allocate(calculateExpense(unequal(total, values)))
        expect(amounts(a)).toEqual(values)
        fc.pre(delta !== 0 && total + delta >= 1)
        const c = calculateExpense(unequal(total + delta, values))
        expect(issuesOf(c)).toEqual([expect.objectContaining({ code: 'amounts_total_mismatch', differencePaise: -delta })])
        expect(c.summary).toMatchObject({ allocatedPaise: total, remainingPaise: delta })
      }),
    )
  })

  it('every method is deterministic and independent of the order people and their values are listed in', () => {
    const method = fc.constantFrom<ValueMethod>('UNEQUAL', 'PERCENTAGE', 'SHARES')
    fc.assert(
      fc.property(
        method,
        validBasisPoints.chain((bp) => fc.tuple(fc.constant(bp), fc.shuffledSubarray(bp.map((_, i) => i), { minLength: bp.length, maxLength: bp.length }))),
        fc.integer({ min: 1, max: 1_000_000 }),
        (m, [basisPoints, order], scale) => {
          // UNEQUAL: amounts from the percentages; SHARES: the percentages as weights.
          const values = withIds(m === 'UNEQUAL' ? basisPoints.map((bp) => bp * scale) : m === 'SHARES' ? basisPoints.map((bp) => (bp % MAX_SHARES) + 1) : basisPoints)
          const total = m === 'UNEQUAL' ? sum(Object.values(values)) : scale * 7 + 3
          const input = byValues(m, total, values)
          const one = calculateExpense(input)
          expect(calculateExpense(structuredClone(input))).toEqual(one)
          const keys = Object.keys(values)
          const reordered = { ...input, participants: order.map((i) => keys[i]!), values: [...input.values].reverse() }
          const two = calculateExpense(reordered)
          expect(two.ok).toBe(one.ok)
          if (one.ok && two.ok) expect(amounts(two.allocation)).toEqual(amounts(one.allocation))
        },
      ),
    )
  })

  it('never returns allocations for invalid values', () => {
    fc.assert(
      fc.property(
        fc.record({
          method: fc.constantFrom<ValueMethod>('UNEQUAL', 'PERCENTAGE', 'SHARES'),
          totalPaise: fc.oneof(fc.integer({ min: -100, max: 20_000 }), fc.double()),
          participants: fc.array(fc.constantFrom('a', 'b', 'c', ''), { maxLength: 4 }),
          values: fc.array(
            fc.record({ participantId: fc.constantFrom('a', 'b', 'c', 'z'), value: fc.oneof(fc.integer({ min: -10, max: 12_000 }), fc.double()) }),
            { maxLength: 5 },
          ),
        }),
        (input) => {
          const c = calculateExpense(input as ValueInput)
          if (!c.ok) {
            expect(c.issues.length).toBeGreaterThan(0)
            expect('allocation' in c).toBe(false)
            return
          }
          // Whatever was accepted adds up, is whole paise, and everyone owes something.
          expect(sum(c.allocation.participants.map((p) => p.amountPaise))).toBe(input.totalPaise)
          for (const p of c.allocation.participants) expect(Number.isSafeInteger(p.amountPaise) && p.amountPaise > 0).toBe(true)
          if (input.method === 'PERCENTAGE') expect(sum(c.allocation.participants.map((p) => p.value!))).toBe(FULL_PERCENT_BASIS_POINTS)
          if (input.method === 'UNEQUAL') for (const p of c.allocation.participants) expect(p.amountPaise).toBe(p.value)
        },
      ),
    )
  })
})

/* ---------- Refunds ---------- */

describe('splitRefund', () => {
  it('divides a refund in proportion to what is still refundable to each person', () => {
    // ₹300 back on the ₹900 dinner for three: ₹100 each.
    expect(splitRefund(30_000, [
      { participantId: 'hari', refundablePaise: 30_000 },
      { participantId: 'rahul', refundablePaise: 30_000 },
      { participantId: 'priya', refundablePaise: 30_000 },
    ])).toEqual([10_000, 10_000, 10_000])
    // Unequal shares: 2 : 1.
    expect(splitRefund(900, [
      { participantId: 'a', refundablePaise: 600 },
      { participantId: 'b', refundablePaise: 300 },
    ])).toEqual([600, 300])
    // Some already refunded: what's left counts, not the original share.
    expect(splitRefund(300, [
      { participantId: 'a', refundablePaise: 100 },
      { participantId: 'b', refundablePaise: 200 },
    ])).toEqual([100, 200])
  })

  it('gives leftover paise to the largest remainders, then the lowest id, whatever the order', () => {
    const claims = [
      { participantId: 'c', refundablePaise: 1000 },
      { participantId: 'a', refundablePaise: 1000 },
      { participantId: 'b', refundablePaise: 1000 },
    ]
    expect(splitRefund(100, claims)).toEqual([33, 34, 33])
    expect(splitRefund(100, [...claims].reverse())).toEqual([33, 34, 33])
    expect(splitRefund(1, claims)).toEqual([0, 1, 0])
  })

  it('refunds everything that is left exactly', () => {
    expect(splitRefund(3333, [
      { participantId: 'a', refundablePaise: 1111 },
      { participantId: 'b', refundablePaise: 2222 },
    ])).toEqual([1111, 2222])
  })

  it('refuses amounts it can’t divide: nothing, more than is refundable, nobody, fractions', () => {
    const one = [{ participantId: 'a', refundablePaise: 500 }]
    expect(() => splitRefund(0, one)).toThrow(RangeError)
    expect(() => splitRefund(1.5, one)).toThrow(RangeError)
    expect(() => splitRefund(501, one)).toThrow(/more than is refundable/)
    expect(() => splitRefund(100, [])).toThrow(/Nobody/)
    expect(() => splitRefund(100, [{ participantId: 'a', refundablePaise: 0 }])).toThrow(RangeError)
  })

  it('divides exactly up to the expense limit (BigInt arithmetic)', () => {
    expect(splitRefund(MAX_EXPENSE_PAISE, [
      { participantId: 'a', refundablePaise: MAX_EXPENSE_PAISE - 1 },
      { participantId: 'b', refundablePaise: 1 },
    ])).toEqual([MAX_EXPENSE_PAISE - 1, 1])
    const third = splitRefund(MAX_EXPENSE_PAISE, [
      { participantId: 'a', refundablePaise: 3_333_333_334 },
      { participantId: 'b', refundablePaise: 3_333_333_333 },
      { participantId: 'c', refundablePaise: 3_333_333_333 },
    ])
    expect(third).toEqual([3_333_333_334, 3_333_333_333, 3_333_333_333])
  })

  it('always adds up, never gives anyone more than is refundable to them, and is fair to the paisa', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 1_000_000_000 }), { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (refundable, seed) => {
          const total = sum(refundable)
          const amount = 1 + (seed % total)
          const claims = refundable.map((r, i) => ({ participantId: `p${String(i).padStart(2, '0')}`, refundablePaise: r }))
          const parts = splitRefund(amount, claims)
          expect(sum(parts)).toBe(amount)
          parts.forEach((p, i) => {
            expect(Number.isSafeInteger(p) && p >= 0).toBe(true)
            expect(p).toBeLessThanOrEqual(refundable[i]!)
            // Within a paisa of the exact proportion.
            const exact = (BigInt(amount) * BigInt(refundable[i]!)) / BigInt(total)
            expect(BigInt(p) - exact >= 0n && BigInt(p) - exact <= 1n).toBe(true)
          })
        },
      ),
    )
  })
})
