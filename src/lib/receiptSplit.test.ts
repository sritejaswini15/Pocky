import { describe, expect, it, vi } from 'vitest'
import type { ExpenseMember } from './expenses'
import type { Receipt } from './receipts'
import {
  canSplitByQuantity,
  cannotSplit,
  describeSplitError,
  draftForGroup,
  evaluateSplit,
  itemPortion,
  newSplitDraft,
  receiptBill,
  setFeeDistribution,
  setItemSharing,
  setItemWeight,
  shareRestEqually,
  splitPath,
  splitReceipt,
  toggleItemEveryone,
  toggleItemPerson,
  toggleParticipant,
  toSplitReceiptRequest,
  type SplitDraft,
} from './receiptSplit'
import type { PockyClient } from './supabase'

/* Spice Garden: Pizza ₹400, Burger ₹200, Pasta ₹300, Cold Coffee 2 × ₹75; GST 5%, a 10% service
   charge, ₹210 off, ₹30 delivery, and CGST already in the prices. ₹1,027.50 in all. */
const item = (name: string, quantity: number | null, total: number | null) => ({ name, quantity, unit_price_minor: null, line_total_minor: total, uncertain: false })
const charge = (kind: 'tax' | 'service_charge' | 'delivery_fee' | 'packing_fee' | 'other_fee' | 'discount', label: string, amount: number | null, included = false) => ({
  kind,
  label,
  amount_minor: amount,
  included,
  uncertain: false,
})

function spiceGarden(patch: Partial<Receipt> = {}, bill: Partial<Receipt['bill']> = {}): Receipt {
  return {
    id: 'r1',
    status: 'confirmed',
    photo: null,
    extraction: null,
    personalExpenseId: null,
    confirmedAt: '2026-12-08T20:00:00Z',
    createdAt: '2026-12-08T19:00:00Z',
    itemIds: ['pizza', 'burger', 'pasta', 'coffee'],
    chargeIds: ['gst', 'service', 'offer', 'delivery', 'cgst'],
    expense: null,
    bill: {
      merchant: '  Spice   Garden ',
      date: '2026-12-08',
      receipt_number: null,
      payment_method: null,
      currency: 'INR',
      items: [item('Pizza', null, 40000), item('Burger', 1, 20000), item('Pasta', 1, 30000), item('Cold Coffee', 2, 15000)],
      charges: [
        charge('tax', 'GST 5%', 5250),
        charge('service_charge', '', 10500),
        charge('discount', 'Happy hour', 21000),
        charge('delivery_fee', '', 3000),
        charge('tax', 'CGST', 900, true),
      ],
      subtotal_minor: 105000,
      round_off_minor: null,
      total_minor: 102750,
      uncertain_fields: [],
      ...bill,
    },
    ...patch,
  }
}

const person = (memberId: string, name: string, extra: Partial<ExpenseMember> = {}): ExpenseMember => ({
  memberId,
  userId: `user-${memberId}`,
  name,
  avatarEmoji: null,
  avatarUrl: null,
  invited: false,
  ...extra,
})
const ASHA = person('m-asha', 'Asha')
const RAHUL = person('m-rahul', 'Rahul')
const PRIYA = person('m-priya', 'Priya', { userId: null, invited: true })
const MEMBERS = [ASHA, RAHUL, PRIYA]
const ORDER = MEMBERS.map((m) => m.memberId)
const TODAY = '2026-12-09'

const start = (receipt = spiceGarden()) => draftForGroup(newSplitDraft(receipt, TODAY), MEMBERS, 'user-m-asha')

/** The spec's dinner: Pizza Asha · Burger Rahul · Pasta Priya · Cold Coffee one each for Asha and Rahul. */
function dinner(receipt = spiceGarden()): SplitDraft {
  let d = start(receipt)
  d = toggleItemPerson(d, 'pizza', ASHA.memberId, null)
  d = toggleItemPerson(d, 'burger', RAHUL.memberId, 1)
  d = toggleItemPerson(d, 'pasta', PRIYA.memberId, 1)
  d = toggleItemPerson(d, 'coffee', ASHA.memberId, 2)
  d = toggleItemPerson(d, 'coffee', RAHUL.memberId, 2)
  return setFeeDistribution(d, 'delivery', 'equal')
}

describe('a new split', () => {
  it("is named after the shop and dated like the bill; you paid and everyone's there", () => {
    const d = start()
    expect(d).toEqual({
      title: 'Spice Garden',
      note: '',
      category: 'food',
      date: '2026-12-08',
      paidBy: ASHA.memberId,
      participants: ORDER,
      items: {},
      equalFees: [],
    })
  })

  it('falls back to "Receipt" and today for a nameless bill dated in the future', () => {
    expect(newSplitDraft(spiceGarden({}, { merchant: null, date: '2027-01-01' }), TODAY)).toMatchObject({ title: 'Receipt', date: TODAY })
    expect(newSplitDraft(spiceGarden({}, { merchant: 'x'.repeat(80) }), TODAY).title).toHaveLength(60)
  })

  it('choosing another group starts the items again', () => {
    const d = draftForGroup(dinner(), [RAHUL], 'user-m-asha')
    expect(d).toMatchObject({ paidBy: null, participants: [RAHUL.memberId], items: {} })
  })
})

describe('giving out items', () => {
  it('to one person, then to several (equally)', () => {
    let d = toggleItemPerson(start(), 'pizza', RAHUL.memberId, null)
    expect(d.items.pizza).toEqual({ sharing: 'equal', people: [RAHUL.memberId], weights: {} })
    // In the group's order, whatever order they were tapped in.
    d = toggleItemPerson(d, 'pizza', ASHA.memberId, null)
    expect(d.items.pizza!.people).toEqual([ASHA.memberId, RAHUL.memberId])
    d = toggleItemPerson(d, 'pizza', RAHUL.memberId, null)
    expect(d.items.pizza).toEqual({ sharing: 'equal', people: [ASHA.memberId], weights: {} })
  })

  it('by quantity: the units start even and follow who had it', () => {
    let d = toggleItemPerson(toggleItemPerson(start(), 'naan', ASHA.memberId, 3), 'naan', RAHUL.memberId, 3)
    d = setItemSharing(d, 'naan', 'units', 3)
    expect(d.items.naan).toEqual({ sharing: 'units', people: [ASHA.memberId, RAHUL.memberId], weights: { [ASHA.memberId]: '2', [RAHUL.memberId]: '1' } })
    d = toggleItemPerson(d, 'naan', PRIYA.memberId, 3)
    expect(d.items.naan!.weights).toEqual({ [ASHA.memberId]: '1', [RAHUL.memberId]: '1', [PRIYA.memberId]: '1' })
    d = setItemWeight(d, 'naan', PRIYA.memberId, '2')
    expect(d.items.naan!.weights[PRIYA.memberId]).toBe('2')
    // A fourth person when there are 3: equally, since they can't each have a whole one.
    const four = toggleItemPerson({ ...d, participants: [...d.participants, 'm-dev'] }, 'naan', 'm-dev', 3)
    expect(four.items.naan).toMatchObject({ sharing: 'equal', weights: {} })
    // Down to one person: all of it is theirs.
    d = toggleItemPerson(toggleItemPerson(d, 'naan', PRIYA.memberId, 3), 'naan', RAHUL.memberId, 3)
    expect(d.items.naan).toEqual({ sharing: 'equal', people: [ASHA.memberId], weights: {} })
  })

  it('by weight: 1 each to start, kept for those still in it', () => {
    let d = toggleItemPerson(toggleItemPerson(start(), 'pizza', ASHA.memberId, null), 'pizza', RAHUL.memberId, null)
    d = setItemSharing(d, 'pizza', 'weights', null)
    d = setItemWeight(d, 'pizza', ASHA.memberId, '3')
    d = toggleItemPerson(d, 'pizza', PRIYA.memberId, null)
    expect(d.items.pizza!.weights).toEqual({ [ASHA.memberId]: '3', [RAHUL.memberId]: '1', [PRIYA.memberId]: '1' })
  })

  it('to everyone, and back to nobody', () => {
    let d = toggleItemEveryone(start(), 'pasta')
    expect(d.items.pasta).toEqual({ sharing: 'equal', people: ORDER, weights: {} })
    d = toggleItemEveryone(d, 'pasta')
    expect(d.items.pasta!.people).toEqual([])
  })

  it('shares only the items nobody has had yet', () => {
    const d = shareRestEqually(toggleItemPerson(start(), 'pizza', ASHA.memberId, null), ['burger', 'pasta', 'coffee'])
    expect(d.items.pizza!.people).toEqual([ASHA.memberId])
    expect(d.items.coffee).toEqual({ sharing: 'equal', people: ORDER, weights: {} })
  })

  it("someone who wasn't there has none of the items", () => {
    let d = setItemSharing(toggleItemEveryone(start(), 'coffee'), 'coffee', 'weights', 2)
    d = toggleParticipant(d, RAHUL.memberId, ORDER)
    expect(d.participants).toEqual([ASHA.memberId, PRIYA.memberId])
    expect(d.items.coffee).toEqual({ sharing: 'weights', people: [ASHA.memberId, PRIYA.memberId], weights: { [ASHA.memberId]: '1', [PRIYA.memberId]: '1' } })
    d = toggleParticipant(d, PRIYA.memberId, ORDER)
    expect(d.items.coffee).toEqual({ sharing: 'equal', people: [ASHA.memberId], weights: {} })
    // Back again, in the group's order, with nothing yet.
    d = toggleParticipant(d, RAHUL.memberId, ORDER)
    expect(d.participants).toEqual([ASHA.memberId, RAHUL.memberId])
    expect(d.items.coffee!.people).toEqual([ASHA.memberId])
  })

  it('fees are divided in proportion unless divided equally', () => {
    let d = setFeeDistribution(start(), 'delivery', 'equal')
    expect(d.equalFees).toEqual(['delivery'])
    d = setFeeDistribution(d, 'delivery', 'proportional')
    expect(d.equalFees).toEqual([])
  })
})

describe('evaluateSplit', () => {
  it("works the dinner out with the bill splitter: everyone's part adds up to the bill", () => {
    const evaluation = evaluateSplit(dinner(), spiceGarden(), MEMBERS, { today: TODAY })
    expect(evaluation.ok).toBe(true)
    expect(evaluation.errors).toEqual({})
    if (!evaluation.result.ok) throw new Error('expected a split')
    const parts = evaluation.result.split.participants
    expect(parts.map((p) => [p.participantId, p.subtotalPaise, p.taxPaise, p.serviceChargePaise, p.discountPaise, p.feesPaise, p.totalPaise])).toEqual([
      [ASHA.memberId, 47500, 2375, 4750, -9500, 1000, 46125],
      [RAHUL.memberId, 27500, 1375, 2750, -5500, 1000, 27125],
      [PRIYA.memberId, 30000, 1500, 3000, -6000, 1000, 29500],
    ])
    expect(parts.reduce((sum, p) => sum + p.totalPaise, 0)).toBe(102750)
    expect(evaluation.result.summary.includedTaxPaise).toBe(900)
  })

  it('says what is still to give out, item by item', () => {
    const d = toggleItemPerson(start(), 'pizza', ASHA.memberId, null)
    const evaluation = evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY })
    expect(evaluation.ok).toBe(false)
    expect(evaluation.errors.items).toBe('3 items still to give out (₹650).')
    expect(evaluation.itemErrors).toEqual({ burger: 'Who had this?', pasta: 'Who had this?', coffee: 'Who had this?' })
    // Not yet "Rahul and Priya haven't had anything": the rest may be theirs.
    expect(evaluation.errors.participants).toBeUndefined()
    // The items so far, for the preview.
    expect(evaluation.result.summary.subtotals).toEqual({ [ASHA.memberId]: 40000, [RAHUL.memberId]: 0, [PRIYA.memberId]: 0 })
  })

  it('names who had nothing (they can be taken out of the bill)', () => {
    let d = start()
    for (const id of ['pizza', 'burger', 'pasta', 'coffee']) d = toggleItemPerson(d, id, ASHA.memberId, null)
    expect(evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY }).errors.participants).toBe(
      "Rahul and Priya haven't had anything. Give them an item, or take them out of the bill.",
    )
    d = toggleParticipant(toggleParticipant(d, RAHUL.memberId, ORDER), PRIYA.memberId, ORDER)
    expect(evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY }).ok).toBe(true)
  })

  it('asks for units that add up to the quantity', () => {
    const d = setItemWeight(setItemSharing(dinner(), 'coffee', 'units', 2), 'coffee', RAHUL.memberId, '2')
    const evaluation = evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY })
    expect(evaluation.ok).toBe(false)
    expect(evaluation.itemErrors.coffee).toMatch(/3 .*2|2 .*3/)
  })

  it('a weight that is blank or 0 is asked for', () => {
    const d = setItemWeight(setItemSharing(dinner(), 'coffee', 'weights', 2), 'coffee', RAHUL.memberId, '')
    expect(evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY }).itemErrors.coffee).toBeTruthy()
  })

  it('checks the details: title, date and who paid', () => {
    const d = { ...dinner(), title: '  ', date: '2026-12-10', paidBy: null }
    expect(evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY }).errors).toEqual({
      title: 'Give the expense a title.',
      date: "The date can't be in the future.",
      paidBy: 'Choose who paid.',
    })
  })

  it("a bill in another currency can't be split in a group", () => {
    const evaluation = evaluateSplit(dinner(), spiceGarden({}, { currency: 'USD' }), MEMBERS, { today: TODAY })
    expect(evaluation.ok).toBe(false)
    expect(evaluation.errors.bill).toMatch(/rupees/)
  })

  it('ignores people and fees that are no longer there', () => {
    const d = { ...dinner(), participants: [...ORDER, 'm-gone'], equalFees: ['delivery', 'gst', 'nope'] }
    const evaluation = evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY })
    expect(evaluation.input.participants).toEqual(ORDER)
    expect(evaluation.input.fees).toEqual([{ chargeId: 'delivery', distribution: 'equal' }])
    expect(evaluation.ok).toBe(true)
  })
})

describe('the request', () => {
  it('says who had what and how fees are divided, and never an amount', () => {
    const d = { ...setItemSharing(dinner(), 'coffee', 'units', 2), note: '  Birthday  ' }
    const evaluation = evaluateSplit(d, spiceGarden(), MEMBERS, { today: TODAY })
    const request = toSplitReceiptRequest('r1', 'g1', 'req-1', d, evaluation)
    expect(request).toEqual({
      receiptId: 'r1',
      groupId: 'g1',
      requestId: 'req-1',
      title: 'Spice Garden',
      note: 'Birthday',
      category: 'food',
      date: '2026-12-08',
      paidBy: ASHA.memberId,
      participants: ORDER,
      items: [
        { itemId: 'pizza', sharing: 'equal', people: [{ participantId: ASHA.memberId, weight: null }] },
        { itemId: 'burger', sharing: 'equal', people: [{ participantId: RAHUL.memberId, weight: null }] },
        { itemId: 'pasta', sharing: 'equal', people: [{ participantId: PRIYA.memberId, weight: null }] },
        {
          itemId: 'coffee',
          sharing: 'units',
          people: [
            { participantId: ASHA.memberId, weight: 1 },
            { participantId: RAHUL.memberId, weight: 1 },
          ],
        },
      ],
      fees: [{ chargeId: 'delivery', distribution: 'equal' }],
    })
    expect(JSON.stringify(request)).not.toMatch(/paise|amount|total/i)
  })

  it('a blank note is no note', () => {
    const evaluation = evaluateSplit(dinner(), spiceGarden(), MEMBERS, { today: TODAY })
    expect(toSplitReceiptRequest('r1', 'g1', 'q', dinner(), evaluation).note).toBeNull()
  })
})

describe('saving', () => {
  const clientWith = (result: { data: unknown; error: unknown }) => {
    const invoke = vi.fn(async () => result)
    return { client: { functions: { invoke } } as unknown as PockyClient, invoke }
  }
  const httpError = (status: number, error: unknown) =>
    Object.assign(new Error('Edge Function returned a non-2xx status code'), { name: 'FunctionsHttpError', context: new Response(JSON.stringify({ error }), { status }) })

  it('calls split-receipt and returns the expense', async () => {
    const { client, invoke } = clientWith({ data: { id: 'e1' }, error: null })
    const evaluation = evaluateSplit(dinner(), spiceGarden(), MEMBERS, { today: TODAY })
    const request = toSplitReceiptRequest('r1', 'g1', 'q', dinner(), evaluation)
    await expect(splitReceipt(client, request)).resolves.toBe('e1')
    expect(invoke).toHaveBeenCalledWith('split-receipt', { body: request })
  })

  it("passes on what the server says about the receipt's state", async () => {
    const changed = "The receipt has changed since you opened it. Open it again and split it again."
    const { client } = clientWith({ data: null, error: httpError(409, { code: 'PKY28', message: changed }) })
    await expect(splitReceipt(client, {} as never)).rejects.toMatchObject({ message: changed, code: 'PKY28' })
  })

  it('maps the other errors to messages', () => {
    expect(describeSplitError({ code: 'PKY03', message: 'x' }).message).toMatch(/archived/)
    expect(describeSplitError({ code: 'PKY14', message: 'x' }).message).toMatch(/isn't in the group/)
    expect(describeSplitError({ code: 'PKY15', message: 'x' }).message).toMatch(/don't add up/)
    expect(describeSplitError({ code: '22023', message: 'x' }).message).toMatch(/weren't accepted/)
    expect(describeSplitError({ code: 'network', message: 'x' }).message).toMatch(/reach Pocky/)
    expect(describeSplitError({ code: '42501', message: 'You can only split your own receipts.' }).message).toBe('You can only split your own receipts.')
    expect(describeSplitError({ code: 'unauthenticated', message: 'x' }).message).toMatch(/sign/i)
    expect(describeSplitError(null).message).toBe("We couldn't save the expense. Please try again.")
  })

  it('a response without an id is an error', async () => {
    const { client } = clientWith({ data: {}, error: null })
    await expect(splitReceipt(client, {} as never)).rejects.toThrow("We couldn't save the expense")
  })
})

describe('small things', () => {
  it('only a confirmed bill in rupees, not split yet, can be split', () => {
    expect(cannotSplit(spiceGarden())).toBeNull()
    expect(cannotSplit(spiceGarden({ status: 'review' }))).toMatch(/confirm the receipt first/)
    expect(cannotSplit(spiceGarden({}, { currency: 'USD' }))).toMatch(/in USD/)
    expect(cannotSplit(spiceGarden({ expense: { id: 'e1', groupId: 'g1', title: 'Dinner', groupName: 'Flat' } }))).toBe('This receipt has already been split.')
  })

  it('by quantity needs a whole number of 2 or more', () => {
    expect([null, 1, 2, 2.5, 999, 1000].map((q) => canSplitByQuantity(q))).toEqual([false, false, true, false, true, false])
    // At least one each.
    expect(canSplitByQuantity(2, 3)).toBe(false)
    expect(canSplitByQuantity(3, 3)).toBe(true)
  })

  it('describes how much of an item someone had', () => {
    expect(itemPortion('equal', null, 1, 2, 0)).toBe('×2')
    expect(itemPortion('equal', null, 1, null, 0)).toBeNull()
    expect(itemPortion('equal', null, 3, 1, 0)).toBe('shared by 3')
    expect(itemPortion('units', 2, 2, 3, 3)).toBe('2 of 3')
    expect(itemPortion('weights', 2, 2, null, 5)).toBe('2 of 5 parts')
  })

  it("reads the receipt's bill with its ids (and a missing amount as not a number)", () => {
    const bill = receiptBill(spiceGarden({}, { items: [item('Tea', 1, null)] }))
    expect(bill.items[0]).toEqual({ id: 'pizza', name: 'Tea', quantity: 1, amountPaise: Number.NaN })
    expect(bill.charges[4]).toEqual({ id: 'cgst', kind: 'tax', label: 'CGST', amountPaise: 900, included: true })
    expect(bill).toMatchObject({ currency: 'INR', roundOffPaise: null, totalPaise: 102750 })
  })

  it('lives at /app/receipts/:id/split', () => {
    expect(splitPath('r1')).toBe('/app/receipts/r1/split')
  })
})
