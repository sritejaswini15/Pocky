import { describe, expect, it, vi } from 'vitest'
import type { GroupForExpense } from './create-expense.ts'
import {
  handleReviseReceiptSplit,
  handleSplitReceipt,
  parseReviseReceiptSplitRequest,
  parseSplitReceiptRequest,
  storedReceiptBill,
  versionBill,
  type ReviseReceiptSplitArgs,
  type ReviseReceiptSplitDeps,
  type SaveReceiptSplitArgs,
  type SplitReceiptDeps,
  type StoredReceipt,
  type StoredSplitVersion,
} from './split-receipt.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const OTHER_USER = '00000000-0000-4000-8000-000000000009'
const RECEIPT = '40000000-0000-4000-8000-000000000001'
const GROUP = '10000000-0000-4000-8000-000000000001'
const REQUEST = '20000000-0000-4000-8000-000000000001'
const ME = '30000000-0000-4000-8000-00000000000a'
const ASHA = '30000000-0000-4000-8000-00000000000b'
const BEN = '30000000-0000-4000-8000-00000000000c'
const INVITED = '30000000-0000-4000-8000-00000000000d'
const STRANGER = '30000000-0000-4000-8000-0000000000ff'

const PIZZA = '50000000-0000-4000-8000-000000000001'
const BURGER = '50000000-0000-4000-8000-000000000002'
const PASTA = '50000000-0000-4000-8000-000000000003'
const COFFEE = '50000000-0000-4000-8000-000000000004'
const GST = '60000000-0000-4000-8000-000000000001'
const DELIVERY = '60000000-0000-4000-8000-000000000002'
const INCLUDED = '60000000-0000-4000-8000-000000000003'

/** The spec's dinner, as stored: GST 5%, a ₹30 delivery fee, a tax already in the prices, round-off. */
const receipt = (patch: Partial<StoredReceipt> = {}): StoredReceipt => ({
  userId: USER,
  status: 'confirmed',
  currency: 'INR',
  totalMinor: 113_250,
  roundOffMinor: 0,
  items: [
    // Stored order doesn't matter: the position does.
    { id: COFFEE, position: 4, name: 'Cold Coffee', quantity: 2, lineTotalMinor: 15_000 },
    { id: PIZZA, position: 1, name: 'Pizza', quantity: null, lineTotalMinor: 40_000 },
    { id: BURGER, position: 2, name: 'Burger', quantity: 1, lineTotalMinor: 20_000 },
    { id: PASTA, position: 3, name: 'Pasta', quantity: 1, lineTotalMinor: 30_000 },
  ],
  charges: [
    { id: GST, position: 1, kind: 'tax', label: 'GST 5%', amountMinor: 5_250, included: false },
    { id: DELIVERY, position: 2, kind: 'delivery_fee', label: '', amountMinor: 3_000, included: false },
    { id: INCLUDED, position: 3, kind: 'tax', label: 'VAT', amountMinor: 900, included: true },
  ],
  ...patch,
})

const group = (patch: Partial<GroupForExpense> = {}): GroupForExpense => ({
  status: 'active',
  members: [
    { id: ME, userId: USER, status: 'active' },
    { id: ASHA, userId: '00000000-0000-4000-8000-000000000002', status: 'active' },
    { id: BEN, userId: '00000000-0000-4000-8000-000000000003', status: 'active' },
    { id: INVITED, userId: null, status: 'pending' },
  ],
  ...patch,
})

function deps(overrides: Partial<SplitReceiptDeps> = {}) {
  const saved: SaveReceiptSplitArgs[] = []
  const d = {
    authenticate: vi.fn(async () => USER as string | null),
    loadReceipt: vi.fn(async () => receipt() as StoredReceipt | null),
    loadGroup: vi.fn(async () => group() as GroupForExpense | null),
    save: vi.fn(async (args: SaveReceiptSplitArgs) => {
      saved.push(args)
      return { ok: true as const, id: 'expense-1' }
    }),
    ...overrides,
  }
  return { deps: d as SplitReceiptDeps & typeof d, saved }
}

const everyone = (...ids: string[]) => ids.map((participantId) => ({ participantId, weight: null }))

const request = (patch: Record<string, unknown> = {}) => ({
  receiptId: RECEIPT,
  groupId: GROUP,
  requestId: REQUEST,
  title: 'Dinner at Spice Garden',
  note: null,
  category: 'food',
  date: '2026-12-08',
  paidBy: ME,
  participants: [ME, ASHA, BEN],
  items: [
    { itemId: PIZZA, sharing: 'equal', people: everyone(ME) },
    { itemId: BURGER, sharing: 'equal', people: everyone(ASHA) },
    { itemId: PASTA, sharing: 'equal', people: everyone(BEN) },
    { itemId: COFFEE, sharing: 'units', people: [{ participantId: ME, weight: 1 }, { participantId: ASHA, weight: 1 }] },
  ],
  fees: [{ chargeId: DELIVERY, distribution: 'equal' }],
  ...patch,
})

describe('handleSplitReceipt', () => {
  it('divides the receipt as stored and saves the parts, line by line', async () => {
    const { deps: d, saved } = deps()
    expect(await handleSplitReceipt(request(), d)).toEqual({ status: 200, body: { id: 'expense-1' } })
    expect(d.loadReceipt).toHaveBeenCalledWith(RECEIPT)
    expect(saved).toHaveLength(1)
    const args = saved[0]!
    expect(args).toMatchObject({
      p_user_id: USER,
      p_receipt_id: RECEIPT,
      p_group_id: GROUP,
      p_request_id: REQUEST,
      p_title: 'Dinner at Spice Garden',
      p_description: null,
      p_category: 'food',
      p_expense_date: '2026-12-08',
      p_paid_by: ME,
    })
    // Subtotals 475 / 275 / 300; GST in proportion; delivery ₹10 each.
    expect(args.p_participants).toEqual([
      { member_id: ME, share_paise: 47_500 + 2_375 + 1_000 },
      { member_id: ASHA, share_paise: 27_500 + 1_375 + 1_000 },
      { member_id: BEN, share_paise: 30_000 + 1_500 + 1_000 },
    ])
    expect(args.p_participants.reduce((t, p) => t + p.share_paise, 0)).toBe(113_250)
    // Every item, in the receipt's order, by position.
    expect(args.p_items).toEqual([
      { position: 1, split: 'equal', shares: [{ member_id: ME, weight: null, share_paise: 40_000 }] },
      { position: 2, split: 'equal', shares: [{ member_id: ASHA, weight: null, share_paise: 20_000 }] },
      { position: 3, split: 'equal', shares: [{ member_id: BEN, weight: null, share_paise: 30_000 }] },
      {
        position: 4,
        split: 'units',
        shares: [
          { member_id: ME, weight: 1, share_paise: 7_500 },
          { member_id: ASHA, weight: 1, share_paise: 7_500 },
        ],
      },
    ])
    // The included tax changes nothing, so it isn't a line; nor is a ₹0 round-off.
    expect(args.p_charges).toEqual([
      {
        kind: 'tax',
        distribution: 'proportional',
        shares: [
          { member_id: ME, share_paise: 2_375 },
          { member_id: ASHA, share_paise: 1_375 },
          { member_id: BEN, share_paise: 1_500 },
        ],
      },
      {
        kind: 'delivery_fee',
        distribution: 'equal',
        shares: [
          { member_id: ME, share_paise: 1_000 },
          { member_id: ASHA, share_paise: 1_000 },
          { member_id: BEN, share_paise: 1_000 },
        ],
      },
    ])
    // Nothing about amounts, names or the total is taken from the request.
    expect(Object.keys(args)).not.toContain('p_total_paise')
  })

  it('adds the round-off and what the lines leave unexplained', async () => {
    const { deps: d, saved } = deps({ loadReceipt: vi.fn(async () => receipt({ roundOffMinor: -50, totalMinor: 115_000 })) })
    expect((await handleSplitReceipt(request(), d)).status).toBe(200)
    expect(saved[0]!.p_charges.map((c) => c.kind)).toEqual(['tax', 'delivery_fee', 'round_off', 'difference'])
    expect(saved[0]!.p_charges[3]!.shares.reduce((t, s) => t + s.share_paise, 0)).toBe(115_000 - 113_250 + 50)
    expect(saved[0]!.p_participants.reduce((t, p) => t + p.share_paise, 0)).toBe(115_000)
  })

  it('ignores amounts slipped into the request', async () => {
    const { deps: d, saved } = deps()
    const sneaky = request({ totalPaise: 1, items: request().items.map((i) => ({ ...i, amountPaise: 1 })) })
    expect((await handleSplitReceipt(sneaky, d)).status).toBe(200)
    expect(saved[0]!.p_participants.reduce((t, p) => t + p.share_paise, 0)).toBe(113_250)
  })

  it('needs a signed-in owner of a confirmed receipt', async () => {
    expect(await handleSplitReceipt(request(), deps({ authenticate: vi.fn(async () => null) }).deps)).toMatchObject({
      status: 401,
      body: { error: { code: 'unauthenticated' } },
    })
    expect(await handleSplitReceipt(request(), deps({ loadReceipt: vi.fn(async () => null) }).deps)).toMatchObject({ status: 403, body: { error: { code: '42501' } } })
    expect(await handleSplitReceipt(request(), deps({ loadReceipt: vi.fn(async () => receipt({ userId: OTHER_USER })) }).deps)).toMatchObject({
      status: 403,
      body: { error: { code: '42501', message: 'You can only split your own receipts.' } },
    })
    expect(await handleSplitReceipt(request(), deps({ loadReceipt: vi.fn(async () => receipt({ status: 'review' })) }).deps)).toMatchObject({
      status: 409,
      body: { error: { code: 'PKY28', message: 'Confirm the receipt before splitting it.' } },
    })
    expect(await handleSplitReceipt(request(), deps({ loadReceipt: vi.fn(async () => receipt({ currency: 'USD' })) }).deps)).toMatchObject({
      status: 409,
      body: { error: { code: 'PKY28', message: 'Only a bill in rupees can be split in a group.' } },
    })
  })

  it('notices a receipt that changed since it was opened', async () => {
    const { deps: d, saved } = deps({ loadReceipt: vi.fn(async () => receipt({ items: receipt().items.filter((i) => i.id !== COFFEE) })) })
    expect(await handleSplitReceipt(request(), d)).toMatchObject({ status: 409, body: { error: { code: 'PKY28', message: expect.stringContaining('changed') } } })
    expect(saved).toEqual([])
    expect(
      await handleSplitReceipt(request(), deps({ loadReceipt: vi.fn(async () => receipt({ charges: receipt().charges.filter((c) => c.id !== DELIVERY) })) }).deps),
    ).toMatchObject({ status: 409, body: { error: { code: 'PKY28' } } })
  })

  it('checks the group, its members and the payer', async () => {
    expect(await handleSplitReceipt(request(), deps({ loadGroup: vi.fn(async () => null) }).deps)).toMatchObject({ status: 403, body: { error: { code: '42501' } } })
    expect(
      await handleSplitReceipt(request(), deps({ loadGroup: vi.fn(async () => group({ members: group().members.filter((m) => m.id !== ME) })) }).deps),
    ).toMatchObject({ status: 403 })
    expect(await handleSplitReceipt(request(), deps({ loadGroup: vi.fn(async () => group({ status: 'archived' })) }).deps)).toMatchObject({
      status: 409,
      body: { error: { code: 'PKY03' } },
    })
    expect(await handleSplitReceipt(request({ paidBy: STRANGER }), deps().deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY14' } } })
    const outsider = request({ participants: [ME, ASHA, STRANGER], items: [...request().items.slice(0, 2), { itemId: PASTA, sharing: 'equal', people: everyone(STRANGER) }, request().items[3]] })
    expect(await handleSplitReceipt(outsider, deps().deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY14' } } })
  })

  it('takes someone invited by phone, and leaves out whoever wasn’t there', async () => {
    const { deps: d, saved } = deps()
    const body = request({
      participants: [ME, INVITED],
      items: [
        { itemId: PIZZA, sharing: 'equal', people: everyone(ME) },
        { itemId: BURGER, sharing: 'equal', people: everyone(INVITED) },
        { itemId: PASTA, sharing: 'weights', people: [{ participantId: ME, weight: 2 }, { participantId: INVITED, weight: 1 }] },
        { itemId: COFFEE, sharing: 'equal', people: everyone(ME, INVITED) },
      ],
    })
    expect((await handleSplitReceipt(body, d)).status).toBe(200)
    expect(saved[0]!.p_participants.map((p) => p.member_id)).toEqual([ME, INVITED])
  })

  it('refuses a split that is incomplete, with the issues', async () => {
    const result = await handleSplitReceipt(request({ items: request().items.slice(0, 3) }), deps().deps)
    expect(result).toMatchObject({ status: 422, body: { error: { code: '22023', message: 'Give every item to someone.' } } })
    expect('error' in result.body && result.body.error.issues?.map((i) => i.code)).toEqual(['item_unassigned'])

    const unitsOff = request({ items: [...request().items.slice(0, 3), { itemId: COFFEE, sharing: 'units', people: [{ participantId: ME, weight: 1 }] }] })
    expect(await handleSplitReceipt(unitsOff, deps().deps)).toMatchObject({ status: 422, body: { error: { code: '22023', message: '1 of 2 still to give out.' } } })
  })

  it('passes on what the database refuses, and hides what it doesn’t expect', async () => {
    const refusing = (code: string | null, message = 'No.') => deps({ save: vi.fn(async () => ({ ok: false as const, code, message })) }).deps
    expect(await handleSplitReceipt(request(), refusing('PKY28', 'This receipt has already been split into a group expense.'))).toEqual({
      status: 409,
      body: { error: { code: 'PKY28', message: 'This receipt has already been split into a group expense.' } },
    })
    expect(await handleSplitReceipt(request(), refusing('PKY14'))).toMatchObject({ status: 422 })
    expect(await handleSplitReceipt(request(), refusing('PKY15'))).toMatchObject({ status: 422 })
    expect(await handleSplitReceipt(request(), refusing('42501'))).toMatchObject({ status: 403 })
    expect(await handleSplitReceipt(request(), refusing('XX000', 'secret detail'))).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't save the expense. Please try again." } },
    })
  })
})

describe('parseSplitReceiptRequest', () => {
  it('accepts a well-formed request, with fees optional', () => {
    const parsed = parseSplitReceiptRequest(request({ fees: undefined, note: 'Birthday' }))
    expect(parsed).toMatchObject({ ok: true, request: { note: 'Birthday', fees: [] } })
  })

  it.each([
    ['not an object', null],
    ['no receipt', request({ receiptId: 'r1' })],
    ['no group', request({ groupId: undefined })],
    ['no request id', request({ requestId: '' })],
    ['a title that is not text', request({ title: 5 })],
    ['an unknown category', request({ category: 'rent' })],
    ['a date that is not a date', request({ date: '8 Dec' })],
    ['no payer', request({ paidBy: null })],
    ['participants that are not ids', request({ participants: ['me'] })],
    ['items that are not a list', request({ items: {} })],
    ['an item without people', request({ items: [{ itemId: PIZZA, sharing: 'equal' }] })],
    ['a weight that is not a number', request({ items: [{ itemId: PIZZA, sharing: 'weights', people: [{ participantId: ME, weight: '2' }] }] })],
    ['fees that are not a list', request({ fees: 'equal' })],
    ['a fee without a charge', request({ fees: [{ distribution: 'equal' }] })],
  ])('refuses %s', (_, body) => {
    expect(parseSplitReceiptRequest(body).ok).toBe(false)
  })
})

describe('storedReceiptBill', () => {
  it('puts the lines in the receipt’s order, and marks a missing amount', () => {
    const bill = storedReceiptBill(receipt({ items: [{ id: PIZZA, position: 1, name: 'Pizza', quantity: null, lineTotalMinor: null }] }))
    expect(bill.items).toHaveLength(1)
    expect(Number.isNaN(bill.items[0]!.amountPaise)).toBe(true)
    expect(storedReceiptBill(receipt()).items.map((i) => i.name)).toEqual(['Pizza', 'Burger', 'Pasta', 'Cold Coffee'])
  })
})

/* ---------- Correcting an expense split from a receipt (Phase 8) ---------- */

const EXPENSE = '70000000-0000-4000-8000-000000000001'

/** Version 3 of the dinner, as stored: GST, delivery, a ₹20 discount, round-off and ₹1 not itemised. */
const stored = (patch: Partial<StoredSplitVersion> = {}): StoredSplitVersion => ({
  groupId: GROUP,
  createdBy: USER,
  splitType: 'RECEIPT',
  version: 3,
  totalPaise: 111_500,
  items: [
    { position: 1, name: 'Pizza', quantity: null, amountPaise: 40_000 },
    { position: 2, name: 'Burger', quantity: 1, amountPaise: 20_000 },
    { position: 3, name: 'Pasta', quantity: 1, amountPaise: 30_000 },
    { position: 4, name: 'Cold Coffee', quantity: 2, amountPaise: 15_000 },
  ],
  charges: [
    { position: 1, kind: 'tax', label: 'GST 5%', amountPaise: 5_250 },
    { position: 2, kind: 'delivery_fee', label: 'Delivery fee', amountPaise: 3_000 },
    { position: 3, kind: 'discount', label: 'Happy hour', amountPaise: -2_000 },
    { position: 4, kind: 'round_off', label: 'Round-off', amountPaise: 150 },
    { position: 5, kind: 'difference', label: 'Not itemised on the bill', amountPaise: 100 },
  ],
  ...patch,
})

function reviseDeps(overrides: Partial<ReviseReceiptSplitDeps> = {}) {
  const revised: ReviseReceiptSplitArgs[] = []
  const d = {
    authenticate: vi.fn(async () => USER as string | null),
    loadExpense: vi.fn(async () => stored() as StoredSplitVersion | null),
    loadGroup: vi.fn(async () => group() as GroupForExpense | null),
    revise: vi.fn(async (args: ReviseReceiptSplitArgs) => {
      revised.push(args)
      return { ok: true as const, id: args.p_expense_id, version: args.p_base_version + 1, status: 'pending' }
    }),
    ...overrides,
  }
  return { deps: d as ReviseReceiptSplitDeps & typeof d, revised }
}

const correction = (patch: Record<string, unknown> = {}) => ({
  expenseId: EXPENSE,
  baseVersion: 3,
  changeNote: 'Ben had the pasta, not Asha',
  requestId: REQUEST,
  title: 'Dinner at Spice Garden',
  note: null,
  category: 'food',
  date: '2026-12-08',
  paidBy: ME,
  participants: [ME, ASHA, BEN],
  items: [
    { position: 1, sharing: 'equal', people: everyone(ME) },
    { position: 2, sharing: 'equal', people: everyone(ASHA) },
    { position: 3, sharing: 'equal', people: everyone(BEN) },
    { position: 4, sharing: 'units', people: [{ participantId: ME, weight: 1 }, { participantId: ASHA, weight: 1 }] },
  ],
  fees: [{ position: 2, distribution: 'equal' }],
  ...patch,
})

describe('versionBill', () => {
  it('turns a stored version back into the bill it divided', () => {
    expect(versionBill(stored())).toEqual({
      currency: 'INR',
      items: [
        { id: 'item-1', name: 'Pizza', quantity: null, amountPaise: 40_000 },
        { id: 'item-2', name: 'Burger', quantity: 1, amountPaise: 20_000 },
        { id: 'item-3', name: 'Pasta', quantity: 1, amountPaise: 30_000 },
        { id: 'item-4', name: 'Cold Coffee', quantity: 2, amountPaise: 15_000 },
      ],
      // A discount as printed (what it takes off); the round-off on its own; the difference follows from the total.
      charges: [
        { id: 'charge-1', kind: 'tax', label: 'GST 5%', amountPaise: 5_250, included: false },
        { id: 'charge-2', kind: 'delivery_fee', label: 'Delivery fee', amountPaise: 3_000, included: false },
        { id: 'charge-3', kind: 'discount', label: 'Happy hour', amountPaise: 2_000, included: false },
      ],
      roundOffPaise: 150,
      totalPaise: 111_500,
    })
    expect(versionBill(stored({ charges: [] })).roundOffPaise).toBeNull()
  })
})

describe('handleReviseReceiptSplit', () => {
  it('divides the stored bill again and records a new version, line by line', async () => {
    const { deps: d, revised } = reviseDeps()
    expect(await handleReviseReceiptSplit(correction(), d)).toEqual({ status: 200, body: { id: EXPENSE, version: 4, status: 'pending' } })
    expect(d.loadExpense).toHaveBeenCalledWith(EXPENSE)
    expect(d.loadGroup).toHaveBeenCalledWith(GROUP)
    const args = revised[0]!
    expect(args).toMatchObject({
      p_user_id: USER,
      p_expense_id: EXPENSE,
      p_base_version: 3,
      p_change_note: 'Ben had the pasta, not Asha',
      p_request_id: REQUEST,
      p_paid_by: ME,
    })
    expect(args.p_items.map((i) => i.position)).toEqual([1, 2, 3, 4])
    // The same lines as the stored version, in its order: the charges, the round-off, the difference.
    expect(args.p_charges.map((c) => c.kind)).toEqual(['tax', 'delivery_fee', 'discount', 'round_off', 'difference'])
    expect(args.p_charges[1]!.distribution).toBe('equal')
    expect(args.p_participants.reduce((t, p) => t + p.share_paise, 0)).toBe(111_500)
  })

  it('refuses someone who didn’t add it, another kind of expense, and an old version', async () => {
    const theirs = reviseDeps({ loadExpense: vi.fn(async () => stored({ createdBy: OTHER_USER })) })
    expect(await handleReviseReceiptSplit(correction(), theirs.deps)).toMatchObject({ status: 403, body: { error: { code: '42501' } } })
    const missing = reviseDeps({ loadExpense: vi.fn(async () => null) })
    expect(await handleReviseReceiptSplit(correction(), missing.deps)).toMatchObject({ status: 403 })
    const plain = reviseDeps({ loadExpense: vi.fn(async () => stored({ splitType: 'SPLIT' })) })
    expect(await handleReviseReceiptSplit(correction(), plain.deps)).toMatchObject({ status: 422, body: { error: { code: '22023' } } })
    const stale = reviseDeps()
    expect(await handleReviseReceiptSplit(correction({ baseVersion: 2 }), stale.deps)).toMatchObject({
      status: 409,
      body: { error: { code: 'PKY31' } },
    })
    expect(stale.revised).toEqual([])
  })

  it('refuses a line that isn’t on the bill, and an item left with nobody', async () => {
    const { deps: d, revised } = reviseDeps()
    expect(await handleReviseReceiptSplit(correction({ fees: [{ position: 9, distribution: 'equal' }] }), d)).toMatchObject({
      status: 422,
      body: { error: { code: '22023', message: "That line isn't on this expense's bill." } },
    })
    const items = correction().items.slice(0, 3)
    expect(await handleReviseReceiptSplit(correction({ items }), d)).toMatchObject({ status: 422, body: { error: { code: '22023' } } })
    expect(revised).toEqual([])
  })

  it('passes on the database’s refusals, and hides unexpected errors', async () => {
    const stale = reviseDeps({ revise: vi.fn(async () => ({ ok: false as const, code: 'PKY31', message: 'Changed since you opened it.' })) })
    expect(await handleReviseReceiptSplit(correction(), stale.deps)).toMatchObject({ status: 409, body: { error: { code: 'PKY31' } } })
    const broken = reviseDeps({ revise: vi.fn(async () => ({ ok: false as const, code: 'XX000', message: 'internal details' })) })
    expect(await handleReviseReceiptSplit(correction(), broken.deps)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't save the correction. Please try again." } },
    })
  })

  it.each([
    ['no version', correction({ baseVersion: undefined })],
    ['no expense', correction({ expenseId: 'e1' })],
    ['an item without a position', correction({ items: [{ sharing: 'equal', people: everyone(ME) }] })],
    ['a fee at position 0', correction({ fees: [{ position: 0, distribution: 'equal' }] })],
  ])('refuses a correction with %s', (_, body) => {
    expect(parseReviseReceiptSplitRequest(body).ok).toBe(false)
  })
})
