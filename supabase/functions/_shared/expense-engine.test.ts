import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  apportion,
  calculateExpense,
  MAX_EXPENSE_PAISE,
  MAX_ITEM_QUANTITY,
  MAX_ITEMS,
  MAX_PARTICIPANTS,
  percentTenths,
  type Allocation,
  type Calculation,
  type DutchInput,
  type IssueCode,
  type ItemInput,
} from './expense-engine.ts'

/** The engine's allocation, or a failed test that shows its issues. */
function allocate(calculation: Calculation): Allocation {
  if (!calculation.ok) throw new Error(`Expected a valid expense, got: ${calculation.issues.map((i) => i.code).join(', ')}`)
  return calculation.allocation
}

const amounts = (a: Allocation) => Object.fromEntries(a.participants.map((p) => [p.participantId, p.amountPaise]))
const codes = (c: Calculation) => (c.ok ? [] : c.issues.map((i) => i.code))
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)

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
    const a = allocate(calculateExpense({ method: 'SPLIT', totalPaise: 100_000, participants: ['asha', 'bilal', 'chitra'] }))
    expect(a.participants.map((p) => p.amountPaise)).toEqual([33_334, 33_333, 33_333])
    expect(a.items).toEqual([])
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
    expect(c.summary).toEqual({ totalPaise: 2, itemsTotalPaise: null, allocatedPaise: 0, remainingPaise: 2 })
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
      { participantId: 'a', amountPaise: 55_000, items: [{ itemId: 'pizza', units: null, amountPaise: 25_000 }, { itemId: 'beer', units: 2, amountPaise: 30_000 }] },
      { participantId: 'b', amountPaise: 40_000, items: [{ itemId: 'pizza', units: null, amountPaise: 25_000 }, { itemId: 'beer', units: 1, amountPaise: 15_000 }] },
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
    expect(short.summary).toEqual({ totalPaise: 100_000, itemsTotalPaise: 60_000, allocatedPaise: 60_000, remainingPaise: 40_000 })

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
    expect(c.summary).toEqual({ totalPaise: 100_000, itemsTotalPaise: 50_000, allocatedPaise: 30_000, remainingPaise: 70_000 })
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
