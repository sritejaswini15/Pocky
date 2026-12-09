import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  chargeEffect,
  divideAmount,
  MAX_BILL_PAISE,
  MAX_ITEM_WEIGHT,
  newTally,
  splitBill,
  type Bill,
  type BillCharge,
  type BillIssueCode,
  type BillSplit,
  type BillSplitInput,
  type BillSplitResult,
  type ItemAssignment,
  type ItemSharing,
} from './bill-split.ts'

/* People: ids sort as you < a < b would not, so the ties below are deliberate: 'a' < 'b' < 'you'. */
const YOU = 'you'
const A = 'a'
const B = 'b'

function split(result: BillSplitResult): BillSplit {
  if (!result.ok) throw new Error(`Expected a valid split, got: ${result.issues.map((i) => i.code).join(', ')}`)
  return result.split
}
const codes = (r: BillSplitResult): BillIssueCode[] => (r.ok ? [] : r.issues.map((i) => i.code))
const totals = (s: BillSplit) => Object.fromEntries(s.participants.map((p) => [p.participantId, p.totalPaise]))
const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)

const item = (id: string, amountPaise: number, quantity: number | null = null) => ({ id, name: id, quantity, amountPaise })
const charge = (id: string, kind: BillCharge['kind'], amountPaise: number, extra: Partial<BillCharge> = {}): BillCharge => ({
  id,
  kind,
  label: '',
  amountPaise,
  included: false,
  ...extra,
})
const to = (itemId: string, ...people: string[]): ItemAssignment => ({ itemId, sharing: 'equal', people: people.map((participantId) => ({ participantId, weight: null })) })
const byWeight = (itemId: string, sharing: ItemSharing, weights: Record<string, number>): ItemAssignment => ({
  itemId,
  sharing,
  people: Object.entries(weights).map(([participantId, weight]) => ({ participantId, weight })),
})

/** The spec's dinner: Pizza ₹400 you; Burger ₹200 A; Pasta ₹300 B; Cold Coffee ₹150 you and A. */
const DINNER_ITEMS = [item('pizza', 40_000), item('burger', 20_000), item('pasta', 30_000), item('coffee', 15_000)]
const DINNER_ASSIGNMENTS = [to('pizza', YOU), to('burger', A), to('pasta', B), to('coffee', YOU, A)]

function bill(partial: Partial<Bill> & Pick<Bill, 'totalPaise'>): Bill {
  return { currency: 'INR', items: DINNER_ITEMS, charges: [], roundOffPaise: null, ...partial }
}

describe('splitting a bill item by item', () => {
  it('gives each person what they had: the dinner from the spec', () => {
    const s = split(splitBill({ bill: bill({ totalPaise: 105_000 }), participants: [YOU, A, B], assignments: DINNER_ASSIGNMENTS }))
    expect(totals(s)).toEqual({ you: 47_500, a: 27_500, b: 30_000 })
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(105_000)
    // One person with several items, and a shared item.
    const you = s.participants[0]!
    expect(you.items).toEqual([
      { itemId: 'pizza', weight: null, amountPaise: 40_000 },
      { itemId: 'coffee', weight: null, amountPaise: 7_500 },
    ])
    expect(you.subtotalPaise).toBe(47_500)
    expect(s.items.find((i) => i.itemId === 'coffee')!.shares).toEqual([
      { participantId: YOU, weight: null, amountPaise: 7_500 },
      { participantId: A, weight: null, amountPaise: 7_500 },
    ])
    expect(s.charges).toEqual([])
  })

  it('divides GST, service charge and discounts in proportion, fees as chosen, and the round-off: adding up to the total', () => {
    // Subtotals 475 / 275 / 300 of 1,050. GST 5%, service 10%, discount 20%, delivery ₹30 equally,
    // packing ₹21 in proportion, round-off +₹1.50: 1,050 + 52.50 + 105 − 210 + 30 + 21 + 1.50 = 1,050.
    const result = splitBill({
      bill: bill({
        charges: [
          charge('gst', 'tax', 5_250, { label: 'GST 5%' }),
          charge('service', 'service_charge', 10_500),
          charge('discount', 'discount', 21_000, { label: 'Happy hour' }),
          charge('delivery', 'delivery_fee', 3_000),
          charge('packing', 'packing_fee', 2_100),
        ],
        roundOffPaise: 150,
        totalPaise: 105_000,
      }),
      participants: [YOU, A, B],
      assignments: DINNER_ASSIGNMENTS,
      fees: [{ chargeId: 'delivery', distribution: 'equal' }],
    })
    const s = split(result)
    expect(result.summary.differencePaise).toBe(0)
    const [you, a, b] = s.participants
    expect(you).toMatchObject({ subtotalPaise: 47_500, taxPaise: 2_375, serviceChargePaise: 4_750, discountPaise: -9_500, feesPaise: 1_000 + 950 })
    expect(a).toMatchObject({ subtotalPaise: 27_500, taxPaise: 1_375, serviceChargePaise: 2_750, discountPaise: -5_500, feesPaise: 1_000 + 550 })
    expect(b).toMatchObject({ subtotalPaise: 30_000, taxPaise: 1_500, serviceChargePaise: 3_000, discountPaise: -6_000, feesPaise: 1_000 + 600 })
    // ₹1.50 in proportion: 67.86 / 39.29 / 42.86 paise. Rounded down that's 148; the 2 left over go to
    // the largest remainders, you and B (tied, so the lower id, B, first; then you).
    expect([you!.roundOffPaise, a!.roundOffPaise, b!.roundOffPaise]).toEqual([68, 39, 43])
    expect(totals(s)).toEqual({ you: 47_143, a: 27_714, b: 30_143 })
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(105_000)
    expect(s.charges.map((c) => [c.kind, c.label, c.amountPaise, c.distribution])).toEqual([
      ['tax', 'GST 5%', 5_250, 'proportional'],
      ['service_charge', 'Service charge', 10_500, 'proportional'],
      ['discount', 'Happy hour', -21_000, 'proportional'],
      ['delivery_fee', 'Delivery fee', 3_000, 'equal'],
      ['packing_fee', 'Packing fee', 2_100, 'proportional'],
      ['round_off', 'Round-off', 150, 'proportional'],
    ])
  })

  it('takes a negative round-off off in proportion', () => {
    const s = split(splitBill({ bill: bill({ roundOffPaise: -100, totalPaise: 104_900 }), participants: [YOU, A, B], assignments: DINNER_ASSIGNMENTS }))
    expect(s.participants.map((p) => p.roundOffPaise)).toEqual([-45, -26, -29])
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(104_900)
  })

  it("doesn't add a tax that is already in the prices", () => {
    const result = splitBill({
      bill: bill({ charges: [charge('gst', 'tax', 5_000, { included: true })], totalPaise: 105_000 }),
      participants: [YOU, A, B],
      assignments: DINNER_ASSIGNMENTS,
    })
    expect(totals(split(result))).toEqual({ you: 47_500, a: 27_500, b: 30_000 })
    expect(result.summary.includedTaxPaise).toBe(5_000)
    expect(split(result).charges).toEqual([])
  })

  it('ignores a discount of ₹0 (and any other ₹0 charge)', () => {
    const s = split(
      splitBill({
        bill: bill({ charges: [charge('discount', 'discount', 0), charge('fee', 'other_fee', 0)], totalPaise: 105_000 }),
        participants: [YOU, A, B],
        assignments: DINNER_ASSIGNMENTS,
        fees: [{ chargeId: 'fee', distribution: 'equal' }],
      }),
    )
    expect(s.charges).toEqual([])
    expect(s.participants.every((p) => p.discountPaise === 0 && p.feesPaise === 0)).toBe(true)
    expect(totals(s)).toEqual({ you: 47_500, a: 27_500, b: 30_000 })
  })

  it('divides what the lines leave unexplained (a tax that was never printed) in proportion, as its own line', () => {
    const result = splitBill({ bill: bill({ totalPaise: 110_250 }), participants: [YOU, A, B], assignments: DINNER_ASSIGNMENTS })
    const s = split(result)
    expect(result.summary.differencePaise).toBe(5_250)
    expect(s.charges).toEqual([
      expect.objectContaining({ chargeId: null, kind: 'difference', label: 'Not itemised on the bill', amountPaise: 5_250 }),
    ])
    expect(s.participants.map((p) => p.unitemisedPaise)).toEqual([2_375, 1_375, 1_500])
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(110_250)
  })

  it('also when the lines come to more than the total', () => {
    const result = splitBill({ bill: bill({ totalPaise: 104_999 }), participants: [YOU, A, B], assignments: DINNER_ASSIGNMENTS })
    expect(result.summary.differencePaise).toBe(-1)
    const s = split(result)
    expect(sum(s.participants.map((p) => p.unitemisedPaise))).toBe(-1)
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(104_999)
  })

  it('rounds by largest remainder, spreading leftover paise across the bill', () => {
    const s = split(
      splitBill({
        bill: bill({ items: [item('one', 10_000), item('two', 10_000)], totalPaise: 20_000 }),
        participants: [YOU, A, B],
        assignments: [to('one', YOU, A, B), to('two', YOU, A, B)],
      }),
    )
    // ₹100 ÷ 3: the paisa left over goes to the lowest id (a) on the first item, then to the next
    // with none so far (b) on the second.
    expect(s.items.map((i) => i.shares.map((x) => x.amountPaise))).toEqual([
      [3_333, 3_334, 3_333],
      [3_333, 3_333, 3_334],
    ])
    expect(totals(s)).toEqual({ you: 6_666, a: 6_667, b: 6_667 })
  })

  it("doesn't depend on the order people were picked in", () => {
    const input = (participants: string[]): BillSplitInput => ({
      bill: bill({ charges: [charge('gst', 'tax', 999), charge('fee', 'other_fee', 101)], roundOffPaise: 1, totalPaise: 106_101 }),
      participants,
      assignments: [to('pizza', B, YOU, A), to('burger', A), to('pasta', B, A), to('coffee', YOU, A)],
      fees: [{ chargeId: 'fee', distribution: 'equal' }],
    })
    const first = totals(split(splitBill(input([YOU, A, B]))))
    expect(totals(split(splitBill(input([B, YOU, A]))))).toEqual(first)
    expect(totals(split(splitBill(input([A, B, YOU]))))).toEqual(first)
    expect(sum(Object.values(first))).toBe(106_101)
  })

  it('splits by quantity: 3 lassis as 2 and 1, even when the price has fractions of a paisa', () => {
    const s = split(
      splitBill({
        bill: bill({ items: [item('lassi', 10_000, 3)], totalPaise: 10_000 }),
        participants: [YOU, A],
        assignments: [byWeight('lassi', 'units', { you: 2, a: 1 })],
      }),
    )
    expect(s.items[0]!.shares).toEqual([
      { participantId: YOU, weight: 2, amountPaise: 6_667 },
      { participantId: A, weight: 1, amountPaise: 3_333 },
    ])
  })

  it('splits by custom weights', () => {
    const s = split(
      splitBill({
        bill: bill({ items: [item('platter', 90_000)], totalPaise: 90_000 }),
        participants: [YOU, A, B],
        assignments: [byWeight('platter', 'weights', { you: 2, a: 1, b: 3 })],
      }),
    )
    expect(totals(s)).toEqual({ you: 30_000, a: 15_000, b: 45_000 })
  })

  it('checks quantities and weights', () => {
    const lassi = item('lassi', 15_000, 3)
    const run = (assignment: ItemAssignment, items = [lassi], participants = [YOU, A]) =>
      splitBill({ bill: bill({ items, totalPaise: items.reduce((t, i) => t + i.amountPaise, 0) }), participants, assignments: [assignment] })

    const short = run(byWeight('lassi', 'units', { you: 1, a: 1 }))
    expect(codes(short)).toEqual(['item_units_mismatch'])
    expect(short.ok ? null : short.issues[0]).toMatchObject({ itemId: 'lassi', unitsAssigned: 2, quantity: 3, message: '1 of 3 still to give out.' })
    expect(codes(run(byWeight('lassi', 'units', { you: 3, a: 1 })))).toEqual(['item_units_mismatch'])
    // Rice by weight can't be split by quantity; by weights it can.
    expect(codes(run(byWeight('rice', 'units', { you: 1 }), [item('rice', 12_000, 0.535)]))).toEqual(['item_units_unavailable'])
    expect(run(byWeight('rice', 'weights', { you: 1, a: 1 }), [item('rice', 12_000, 0.535)]).ok).toBe(true)
    // No quantity printed: one.
    expect(run(byWeight('naan', 'units', { you: 1 }), [item('naan', 6_000)], [YOU]).ok).toBe(true)
    expect(codes(run(byWeight('lassi', 'weights', { you: 0, a: 1 })))).toEqual(['item_weight_invalid'])
    expect(codes(run(byWeight('lassi', 'weights', { you: MAX_ITEM_WEIGHT + 1, a: 1 })))).toEqual(['item_weight_invalid'])
    expect(codes(run(byWeight('lassi', 'weights', { you: 1.5, a: 1 })))).toEqual(['item_weight_invalid'])
    expect(codes(run({ itemId: 'lassi', sharing: 'equal', people: [{ participantId: YOU, weight: 2 }] }))).toEqual(['item_weight_invalid'])
    expect(codes(run({ itemId: 'lassi', sharing: 'halves' as ItemSharing, people: [{ participantId: YOU, weight: null }] }))).toContain('item_sharing_invalid')
  })

  it('waits for every item with an amount to be given to someone; a ₹0 line can stay unassigned', () => {
    const result = splitBill({
      bill: bill({ items: [...DINNER_ITEMS, item('water', 0)], totalPaise: 105_000 }),
      participants: [YOU, A, B],
      assignments: [to('pizza', YOU), to('burger', A), to('pasta', B), { itemId: 'coffee', sharing: 'equal', people: [] }],
    })
    expect(codes(result)).toEqual(['item_unassigned'])
    expect(result.summary.unassignedItemIds).toEqual(['coffee'])
    expect(result.summary.unassignedPaise).toBe(15_000)
    // What has been given out so far.
    expect(result.summary.subtotals).toEqual({ you: 40_000, a: 20_000, b: 30_000 })

    const done = split(
      splitBill({
        bill: bill({ items: [...DINNER_ITEMS, item('water', 0)], totalPaise: 105_000 }),
        participants: [YOU, A, B],
        assignments: DINNER_ASSIGNMENTS,
      }),
    )
    expect(done.items.at(-1)).toEqual({ itemId: 'water', amountPaise: 0, sharing: null, shares: [] })
  })

  it('leaves out of the bill anyone not picked, and wants everyone picked to have had something', () => {
    const left = split(
      splitBill({
        bill: bill({ items: [item('pizza', 40_000), item('coffee', 15_000)], totalPaise: 58_000, charges: [charge('fee', 'delivery_fee', 3_000)] }),
        participants: [YOU, A],
        assignments: [to('pizza', YOU), to('coffee', YOU, A)],
        fees: [{ chargeId: 'fee', distribution: 'equal' }],
        groupMemberIds: [YOU, A, B],
      }),
    )
    expect(left.participants.map((p) => p.participantId)).toEqual([YOU, A])
    expect(totals(left)).toEqual({ you: 47_500 + 1_500, a: 7_500 + 1_500 })
    expect(left.charges[0]!.shares).toEqual([
      { participantId: YOU, amountPaise: 1_500 },
      { participantId: A, amountPaise: 1_500 },
    ])

    const idle = splitBill({ bill: bill({ items: [item('pizza', 40_000)], totalPaise: 40_000 }), participants: [YOU, A, B], assignments: [to('pizza', YOU)] })
    expect(codes(idle)).toEqual(['participant_without_items'])
    expect(idle.ok ? null : idle.issues[0]!.participantIds).toEqual([A, B])
  })

  it('checks who is in the bill and who had each item', () => {
    const base = { bill: bill({ totalPaise: 105_000 }), assignments: DINNER_ASSIGNMENTS }
    expect(codes(splitBill({ ...base, participants: [] }))).toContain('participants_empty')
    expect(codes(splitBill({ ...base, participants: [YOU, A, B, A] }))).toContain('participant_duplicate')
    expect(codes(splitBill({ ...base, participants: [YOU, A, B], groupMemberIds: [YOU, A] }))).toEqual(['participant_not_in_group'])
    // B isn't in the bill, so the pasta can't be theirs.
    expect(codes(splitBill({ ...base, participants: [YOU, A] }))).toEqual(['item_person_not_participant'])
    expect(codes(splitBill({ ...base, participants: [YOU, A, B], assignments: [...DINNER_ASSIGNMENTS, to('coffee', B)] }))).toEqual(['assignment_duplicate'])
    expect(codes(splitBill({ ...base, participants: [YOU, A, B], assignments: [...DINNER_ASSIGNMENTS, to('cake', B)] }))).toEqual(['assignment_item_unknown'])
    expect(
      codes(splitBill({ ...base, participants: [YOU, A, B], assignments: [to('pizza', YOU, YOU), to('burger', A), to('pasta', B), to('coffee', A)] })),
    ).toEqual(['item_person_duplicate'])
  })

  it('splits only bills in rupees, and only complete ones', () => {
    expect(codes(splitBill({ bill: bill({ currency: 'USD', totalPaise: 105_000 }), participants: [YOU, A, B], assignments: DINNER_ASSIGNMENTS }))).toEqual([
      'currency_not_supported',
    ])
    expect(codes(splitBill({ bill: bill({ totalPaise: 0 }), participants: [YOU], assignments: [] }))).toEqual(['bill_invalid'])
    expect(codes(splitBill({ bill: bill({ items: [], totalPaise: 100 }), participants: [YOU], assignments: [] }))).toEqual(['bill_invalid'])
    expect(codes(splitBill({ bill: bill({ items: [item('x', 1.5)], totalPaise: 100 }), participants: [YOU], assignments: [] }))).toEqual(['bill_invalid'])
    expect(
      codes(splitBill({ bill: bill({ charges: [charge('c', 'discount', 100, { included: true })], totalPaise: 100 }), participants: [YOU], assignments: [] })),
    ).toEqual(['bill_invalid'])
    expect(codes(splitBill({ bill: undefined as unknown as Bill, participants: [YOU], assignments: [] }))).toEqual(['bill_invalid'])
  })

  it('lets only fees be divided equally', () => {
    const run = (fees: BillSplitInput['fees']) =>
      codes(
        splitBill({
          bill: bill({ charges: [charge('gst', 'tax', 5_250), charge('fee', 'packing_fee', 100)], totalPaise: 110_350 }),
          participants: [YOU, A, B],
          assignments: DINNER_ASSIGNMENTS,
          fees,
        }),
      )
    expect(run([{ chargeId: 'gst', distribution: 'equal' }])).toEqual(['fee_choice_invalid'])
    expect(run([{ chargeId: 'nope', distribution: 'equal' }])).toEqual(['fee_choice_invalid'])
    expect(run([{ chargeId: 'fee', distribution: 'halves' as 'equal' }])).toEqual(['fee_choice_invalid'])
    expect(run([{ chargeId: 'fee', distribution: 'equal' }, { chargeId: 'fee', distribution: 'proportional' }])).toEqual(['fee_choice_duplicate'])
    expect(run([{ chargeId: 'fee', distribution: 'proportional' }])).toEqual([])
  })

  it('takes a returned item (a negative line) off whoever it is given to, but nobody can end up below nothing', () => {
    const returned = split(
      splitBill({
        bill: bill({ items: [...DINNER_ITEMS, item('returned', -5_000)], totalPaise: 100_000 }),
        participants: [YOU, A, B],
        assignments: [...DINNER_ASSIGNMENTS, to('returned', YOU, B)],
      }),
    )
    expect(totals(returned)).toEqual({ you: 45_000, a: 27_500, b: 27_500 })

    const negative = splitBill({
      bill: bill({ items: [item('pizza', 40_000), item('returned', -50_000), item('pasta', 30_000)], totalPaise: 20_000 }),
      participants: [YOU, A],
      assignments: [to('pizza', YOU), to('returned', A), to('pasta', A)],
    })
    expect(codes(negative)).toEqual(['participant_subtotal_negative'])
  })

  it('wants everyone to owe something', () => {
    // A only had the free water: nothing of the bill is theirs.
    const result = splitBill({
      bill: bill({ items: [item('pizza', 40_000), item('water', 0)], charges: [charge('gst', 'tax', 2_000)], totalPaise: 42_000 }),
      participants: [YOU, A],
      assignments: [to('pizza', YOU), to('water', A)],
    })
    expect(codes(result)).toEqual(['participant_total_not_positive'])
    expect(result.ok ? null : result.issues[0]!.participantIds).toEqual([A])
  })

  it('divides ₹10 crore exactly', () => {
    const s = split(
      splitBill({
        bill: bill({ items: [item('hall', MAX_BILL_PAISE - 1_000), item('cake', 1_000)], charges: [], totalPaise: MAX_BILL_PAISE }),
        participants: [YOU, A, B],
        assignments: [to('hall', YOU, A, B), to('cake', A)],
      }),
    )
    expect(sum(s.participants.map((p) => p.totalPaise))).toBe(MAX_BILL_PAISE)
  })
})

describe('divideAmount', () => {
  it('divides by largest remainder, with the sign of the amount', () => {
    expect(divideAmount(100, [{ participantId: 'x', weight: 1n }, { participantId: 'y', weight: 2n }])).toEqual([33, 67])
    expect(divideAmount(-100, [{ participantId: 'x', weight: 1n }, { participantId: 'y', weight: 2n }])).toEqual([-33, -67])
    expect(divideAmount(5, [{ participantId: 'x', weight: 0n }, { participantId: 'y', weight: 3n }])).toEqual([0, 5])
    expect(Object.is(divideAmount(-5, [{ participantId: 'x', weight: 0n }, { participantId: 'y', weight: 3n }])[0], 0)).toBe(true)
  })

  it('keeps leftover paise added and taken off apart', () => {
    const tally = newTally()
    const claims = [
      { participantId: 'x', weight: 1n },
      { participantId: 'y', weight: 1n },
    ]
    expect(divideAmount(1, claims, tally)).toEqual([1, 0])
    expect(divideAmount(-1, claims, tally)).toEqual([-1, 0])
    expect(divideAmount(1, claims, tally)).toEqual([0, 1])
  })

  it('refuses what it cannot divide', () => {
    expect(() => divideAmount(1, [])).toThrow(RangeError)
    expect(() => divideAmount(1, [{ participantId: 'x', weight: 0n }])).toThrow(RangeError)
    expect(() => divideAmount(1.5, [{ participantId: 'x', weight: 1n }])).toThrow(RangeError)
    expect(() => divideAmount(1, [{ participantId: 'x', weight: -1n }])).toThrow(RangeError)
  })
})

describe('chargeEffect', () => {
  it('adds charges, takes discounts off, and leaves included taxes out', () => {
    expect(chargeEffect({ kind: 'tax', amountPaise: 500, included: false })).toBe(500)
    expect(chargeEffect({ kind: 'tax', amountPaise: 500, included: true })).toBe(0)
    expect(chargeEffect({ kind: 'discount', amountPaise: 500, included: false })).toBe(-500)
  })
})

/* ---------- Properties ---------- */

const PEOPLE = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']

/** A random bill fully assigned between some of PEOPLE, with random charges and round-off. */
const arbitrarySplit = fc
  .record({
    people: fc.shuffledSubarray(PEOPLE, { minLength: 1 }),
    items: fc.array(
      fc.record({
        amount: fc.oneof(fc.integer({ min: 1, max: 5_000_000 }), fc.constant(0)),
        quantity: fc.oneof(fc.constant(null), fc.integer({ min: 1, max: 6 })),
        sharing: fc.constantFrom<ItemSharing>('equal', 'units', 'weights'),
        pick: fc.array(fc.nat(), { minLength: 1, maxLength: 6 }),
        weights: fc.array(fc.integer({ min: 1, max: MAX_ITEM_WEIGHT }), { minLength: 6, maxLength: 6 }),
      }),
      { minLength: 1, maxLength: 12 },
    ),
    charges: fc.array(
      fc.record({
        kind: fc.constantFrom<BillCharge['kind']>('tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount'),
        amount: fc.integer({ min: 0, max: 200_000 }),
        included: fc.boolean(),
        equal: fc.boolean(),
      }),
      { maxLength: 6 },
    ),
    roundOff: fc.integer({ min: -99, max: 99 }),
    extra: fc.integer({ min: -500, max: 50_000 }),
  })
  .map(({ people, items, charges, roundOff, extra }) => {
    const billItems = items.map((it, i) => ({ id: `i${i}`, name: `Item ${i}`, quantity: it.sharing === 'units' ? (it.quantity ?? 1) : it.quantity, amountPaise: it.amount }))
    const assignments: ItemAssignment[] = items.map((it, i) => {
      const who = [...new Set(it.pick.map((n) => people[n % people.length]!))]
      if (it.sharing === 'units') {
        // Give the units out one at a time, round the people who had it.
        const quantity = billItems[i]!.quantity ?? 1
        const units = new Map<string, number>()
        for (let u = 0; u < quantity; u++) units.set(who[u % who.length]!, (units.get(who[u % who.length]!) ?? 0) + 1)
        return { itemId: `i${i}`, sharing: 'units', people: [...units].map(([participantId, weight]) => ({ participantId, weight })) }
      }
      return { itemId: `i${i}`, sharing: it.sharing, people: who.map((participantId, k) => ({ participantId, weight: it.sharing === 'weights' ? it.weights[k]! : null })) }
    })
    // Everyone picked has at least one item: the first item is shared by all of them too.
    assignments[0] = { itemId: 'i0', sharing: 'equal', people: people.map((participantId) => ({ participantId, weight: null })) }
    billItems[0]!.amountPaise = Math.max(billItems[0]!.amountPaise, people.length * 10_000)
    const billCharges: BillCharge[] = charges.map((c, i) => ({ id: `c${i}`, kind: c.kind, label: '', amountPaise: c.amount, included: c.kind === 'tax' && c.included }))
    // Keep discounts below the items, so everyone still owes something.
    const itemsTotal = billItems.reduce((t, i) => t + i.amountPaise, 0)
    let discounts = 0
    for (const c of billCharges) {
      if (c.kind !== 'discount') continue
      c.amountPaise = Math.min(c.amountPaise, Math.max(0, Math.floor(itemsTotal / 4) - discounts))
      discounts += c.amountPaise
    }
    const lines = itemsTotal + billCharges.reduce((t, c) => t + chargeEffect(c), 0) + roundOff
    const input: BillSplitInput = {
      bill: { currency: 'INR', items: billItems, charges: billCharges, roundOffPaise: roundOff || null, totalPaise: Math.max(1, lines + extra) },
      participants: people,
      assignments,
      fees: charges.flatMap((c, i) => (c.equal && ['delivery_fee', 'packing_fee', 'other_fee'].includes(c.kind) ? [{ chargeId: `c${i}`, distribution: 'equal' as const }] : [])),
    }
    return input
  })

describe('properties', () => {
  it("everyone's amounts add up to exactly the bill's total, and every line is divided in full", () => {
    fc.assert(
      fc.property(arbitrarySplit, (input) => {
        const result = splitBill(input)
        // A tiny subtotal can, with a big enough discount, come to nothing: then it says so.
        if (!result.ok) {
          expect(codes(result)).toEqual(['participant_total_not_positive'])
          return
        }
        const s = result.split
        expect(sum(s.participants.map((p) => p.totalPaise))).toBe(input.bill.totalPaise)
        for (const i of s.items) expect(sum(i.shares.map((x) => x.amountPaise))).toBe(i.amountPaise)
        for (const c of s.charges) expect(sum(c.shares.map((x) => x.amountPaise))).toBe(c.amountPaise)
        for (const p of s.participants) {
          expect(p.totalPaise).toBe(p.subtotalPaise + p.taxPaise + p.serviceChargePaise + p.feesPaise + p.discountPaise + p.roundOffPaise + p.unitemisedPaise)
          expect(p.subtotalPaise).toBe(sum(p.items.map((i) => i.amountPaise)))
          expect(p.discountPaise).toBeLessThanOrEqual(0)
        }
      }),
      { numRuns: 400 },
    )
  })

  it('gives items only to the people who had them, and nothing to anyone outside the bill', () => {
    fc.assert(
      fc.property(arbitrarySplit, (input) => {
        const result = splitBill(input)
        if (!result.ok) return
        const inBill = new Set(input.participants)
        for (const i of result.split.items) {
          const had = new Set(input.assignments.find((a) => a.itemId === i.itemId)!.people.map((p) => p.participantId))
          for (const share of i.shares) expect(had.has(share.participantId)).toBe(true)
        }
        for (const p of result.split.participants) expect(inBill.has(p.participantId)).toBe(true)
        expect(result.split.participants).toHaveLength(inBill.size)
      }),
      { numRuns: 300 },
    )
  })

  it("is the same whatever order people were picked in", () => {
    fc.assert(
      fc.property(arbitrarySplit, fc.nat(), (input, seed) => {
        const shuffled = [...input.participants].sort((x, y) => ((x.charCodeAt(1) * 7 + seed) % 11) - ((y.charCodeAt(1) * 7 + seed) % 11))
        const a = splitBill(input)
        const b = splitBill({ ...input, participants: shuffled })
        expect(b.ok).toBe(a.ok)
        if (a.ok && b.ok) expect(totals(b.split)).toEqual(totals(a.split))
      }),
      { numRuns: 300 },
    )
  })

  it('never moves a line by more than a paisa from its exact proportion', () => {
    fc.assert(
      fc.property(arbitrarySplit, (input) => {
        const result = splitBill(input)
        if (!result.ok) return
        const subtotal = sum(result.split.participants.map((p) => p.subtotalPaise))
        for (const c of result.split.charges) {
          if (c.distribution !== 'proportional') continue
          for (const share of c.shares) {
            const mine = result.split.participants.find((p) => p.participantId === share.participantId)!.subtotalPaise
            // |share − amount × mine ÷ subtotal| < 1, in integers.
            expect(Math.abs(share.amountPaise * subtotal - c.amountPaise * mine)).toBeLessThan(subtotal)
          }
        }
      }),
      { numRuns: 300 },
    )
  })
})
