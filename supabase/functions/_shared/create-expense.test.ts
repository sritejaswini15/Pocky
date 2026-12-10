import { describe, expect, it, vi } from 'vitest'
import {
  handleCreateExpense,
  parseCreateExpenseRequest,
  type CreateExpenseDeps,
  type GroupForExpense,
  type ReviseExpenseArgs,
  type SaveExpenseArgs,
} from './create-expense.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const GROUP = '10000000-0000-4000-8000-000000000001'
const REQUEST = '20000000-0000-4000-8000-000000000001'
const EXPENSE = '40000000-0000-4000-8000-000000000001'
const ME = '30000000-0000-4000-8000-00000000000a'
const BILAL = '30000000-0000-4000-8000-00000000000b'
const CHITRA = '30000000-0000-4000-8000-00000000000c'
const INVITED = '30000000-0000-4000-8000-00000000000d'
const STRANGER = '30000000-0000-4000-8000-0000000000ff'

const group = (patch: Partial<GroupForExpense> = {}): GroupForExpense => ({
  status: 'active',
  members: [
    { id: ME, userId: USER, status: 'active' },
    { id: BILAL, userId: '00000000-0000-4000-8000-000000000002', status: 'active' },
    { id: CHITRA, userId: '00000000-0000-4000-8000-000000000003', status: 'active' },
    { id: INVITED, userId: null, status: 'pending' },
  ],
  ...patch,
})

function deps(overrides: Partial<CreateExpenseDeps> = {}) {
  const saved: SaveExpenseArgs[] = []
  const revised: ReviseExpenseArgs[] = []
  const d = {
    authenticate: vi.fn(async () => USER as string | null),
    loadGroup: vi.fn(async () => group() as GroupForExpense | null),
    save: vi.fn(async (args: SaveExpenseArgs) => {
      saved.push(args)
      return { ok: true as const, id: 'expense-1' }
    }),
    revise: vi.fn(async (args: ReviseExpenseArgs) => {
      revised.push(args)
      return { ok: true as const, id: args.p_expense_id, version: args.p_base_version + 1, status: 'pending' }
    }),
    ...overrides,
  }
  return { deps: d as CreateExpenseDeps & typeof d, saved, revised }
}

const split = (patch: Record<string, unknown> = {}) => ({
  groupId: GROUP,
  requestId: REQUEST,
  title: 'Dinner',
  note: null,
  category: 'food',
  date: '2026-12-01',
  paidBy: ME,
  method: 'SPLIT',
  totalPaise: 100_000,
  participants: [ME, BILAL, CHITRA],
  items: null,
  ...patch,
})

/** UNEQUAL / PERCENTAGE / SHARES: a value for each participant, in the order given. */
const byValues = (method: string, totalPaise: number, values: [string, number][], patch: Record<string, unknown> = {}) =>
  split({
    method,
    totalPaise,
    participants: values.map(([id]) => id),
    values: values.map(([participantId, value]) => ({ participantId, value })),
    ...patch,
  })

const dutch = (patch: Record<string, unknown> = {}) =>
  split({
    method: 'DUTCH',
    totalPaise: 75_000,
    participants: [ME, BILAL],
    items: [
      { id: 'i1', name: 'Pasta', unitPricePaise: 45_000, quantity: 1, sharing: 'equal', consumers: [{ participantId: ME, units: null }, { participantId: BILAL, units: null }] },
      { id: 'i2', name: 'Beer', unitPricePaise: 10_000, quantity: 3, sharing: 'units', consumers: [{ participantId: ME, units: 1 }, { participantId: BILAL, units: 2 }] },
    ],
    ...patch,
  })

describe('handleCreateExpense', () => {
  it('calculates a Split expense itself and saves it', async () => {
    const { deps: d, saved } = deps()
    expect(await handleCreateExpense(split(), d)).toEqual({ status: 200, body: { id: 'expense-1' } })
    expect(saved).toEqual([
      {
        p_user_id: USER,
        p_group_id: GROUP,
        p_request_id: REQUEST,
        p_title: 'Dinner',
        p_description: null,
        p_category: 'food',
        p_expense_date: '2026-12-01',
        p_paid_by: ME,
        p_split_type: 'SPLIT',
        p_total_paise: 100_000,
        p_participants: [
          { member_id: ME, share_paise: 33_334 },
          { member_id: BILAL, share_paise: 33_333 },
          { member_id: CHITRA, share_paise: 33_333 },
        ],
        p_items: null,
      },
    ])
  })

  it('calculates a Dutch expense item by item', async () => {
    const { deps: d, saved } = deps()
    expect((await handleCreateExpense(dutch(), d)).status).toBe(200)
    expect(saved[0]!.p_participants).toEqual([
      { member_id: ME, share_paise: 32_500 },
      { member_id: BILAL, share_paise: 42_500 },
    ])
    expect(saved[0]!.p_items).toEqual([
      {
        name: 'Pasta',
        unit_price_paise: 45_000,
        quantity: 1,
        split: 'equal',
        consumers: [
          { member_id: ME, units: null, share_paise: 22_500 },
          { member_id: BILAL, units: null, share_paise: 22_500 },
        ],
      },
      {
        name: 'Beer',
        unit_price_paise: 10_000,
        quantity: 3,
        split: 'units',
        consumers: [
          { member_id: ME, units: 1, share_paise: 10_000 },
          { member_id: BILAL, units: 2, share_paise: 20_000 },
        ],
      },
    ])
  })

  it('saves exact amounts as entered', async () => {
    const { deps: d, saved } = deps()
    expect((await handleCreateExpense(byValues('UNEQUAL', 100_000, [[ME, 50_050], [BILAL, 30_000], [INVITED, 19_950]]), d)).status).toBe(200)
    expect(saved[0]).toMatchObject({
      p_split_type: 'UNEQUAL',
      p_total_paise: 100_000,
      p_participants: [
        { member_id: ME, share_paise: 50_050 },
        { member_id: BILAL, share_paise: 30_000 },
        { member_id: INVITED, share_paise: 19_950 },
      ],
      p_items: null,
    })
  })

  it('works out percentages itself, by largest remainder, and stores each percentage with its share', async () => {
    const { deps: d, saved } = deps()
    // ₹100.01 at 33.33%, 33.33% and 33.34%: the leftover paisa goes to the largest remainder.
    expect((await handleCreateExpense(byValues('PERCENTAGE', 10_001, [[ME, 3333], [BILAL, 3333], [CHITRA, 3334]]), d)).status).toBe(200)
    expect(saved[0]!.p_split_type).toBe('PERCENTAGE')
    expect(saved[0]!.p_participants).toEqual([
      { member_id: ME, share_paise: 3333, percentage_basis_points: 3333 },
      { member_id: BILAL, share_paise: 3333, percentage_basis_points: 3333 },
      { member_id: CHITRA, share_paise: 3335, percentage_basis_points: 3334 },
    ])
  })

  it('works out shares itself, and stores each person’s number of shares with their share', async () => {
    const { deps: d, saved } = deps()
    expect((await handleCreateExpense(byValues('SHARES', 100_000, [[ME, 2], [BILAL, 1], [CHITRA, 1]]), d)).status).toBe(200)
    expect(saved[0]!.p_split_type).toBe('SHARES')
    expect(saved[0]!.p_participants).toEqual([
      { member_id: ME, share_paise: 50_000, share_count: 2 },
      { member_id: BILAL, share_paise: 25_000, share_count: 1 },
      { member_id: CHITRA, share_paise: 25_000, share_count: 1 },
    ])
  })

  it("refuses exact amounts or percentages that don't add up, with the difference, never adjusting them", async () => {
    const amounts = deps()
    expect(await handleCreateExpense(byValues('UNEQUAL', 100_000, [[ME, 50_000], [BILAL, 49_999]]), amounts.deps)).toMatchObject({
      status: 422,
      body: { error: { code: 'PKY15', message: "The amounts don't add up to the expense's total.", issues: [expect.objectContaining({ code: 'amounts_total_mismatch', differencePaise: -1 })] } },
    })
    const percentages = deps()
    expect(await handleCreateExpense(byValues('PERCENTAGE', 100_000, [[ME, 5000], [BILAL, 5001]]), percentages.deps)).toMatchObject({
      status: 422,
      body: { error: { code: 'PKY15', message: "The percentages don't add up to 100%.", issues: [expect.objectContaining({ code: 'percentages_total_mismatch', differenceBasisPoints: 1 })] } },
    })
    expect([...amounts.saved, ...percentages.saved]).toEqual([])
  })

  it('refuses missing and invalid values, and values for people outside the split', async () => {
    const { deps: d, saved } = deps()
    const missing = await handleCreateExpense(byValues('SHARES', 1000, [[ME, 1]], { participants: [ME, BILAL] }), d)
    expect(missing).toMatchObject({ status: 422, body: { error: { code: '22023', issues: [expect.objectContaining({ code: 'value_missing', participantIds: [BILAL] })] } } })
    const invalid = await handleCreateExpense(byValues('PERCENTAGE', 1000, [[ME, 10_000], [BILAL, 0]]), d)
    expect(invalid).toMatchObject({ status: 422, body: { error: { code: '22023', issues: [expect.objectContaining({ code: 'value_invalid', participantIds: [BILAL] })] } } })
    const stranger = await handleCreateExpense(byValues('UNEQUAL', 1000, [[ME, 1000]], { values: [{ participantId: ME, value: 1000 }, { participantId: STRANGER, value: 5 }] }), d)
    expect(stranger).toMatchObject({ status: 422, body: { error: { code: '22023', issues: [expect.objectContaining({ code: 'value_not_participant', participantIds: [STRANGER] })] } } })
    const outsider = await handleCreateExpense(byValues('SHARES', 1000, [[ME, 1], [STRANGER, 1]]), d)
    expect(outsider).toMatchObject({ status: 422, body: { error: { code: 'PKY14' } } })
    expect(saved).toEqual([])
  })

  it('ignores shares sent by the client', async () => {
    const { deps: d, saved } = deps()
    const body = { ...split(), shares: [{ memberId: ME, sharePaise: 1 }], p_participants: [{ member_id: ME, share_paise: 100_000 }] }
    expect((await handleCreateExpense(body, d)).status).toBe(200)
    expect(saved[0]!.p_participants.map((p) => p.share_paise)).toEqual([33_334, 33_333, 33_333])
  })

  it('refuses a request without a verified session', async () => {
    const { deps: d } = deps({ authenticate: vi.fn(async () => null) })
    expect(await handleCreateExpense(split(), d)).toEqual({ status: 401, body: { error: { code: 'unauthenticated', message: 'Sign in to add an expense.' } } })
    expect(d.loadGroup).not.toHaveBeenCalled()
  })

  it("refuses people who aren't active members, and groups that don't exist", async () => {
    const left = deps({ loadGroup: vi.fn(async () => group({ members: [{ id: ME, userId: USER, status: 'pending' }, ...group().members.slice(1)] })) })
    expect((await handleCreateExpense(split(), left.deps)).body).toEqual({ error: expect.objectContaining({ code: '42501' }) })
    const missing = deps({ loadGroup: vi.fn(async () => null) })
    expect(await handleCreateExpense(split(), missing.deps)).toMatchObject({ status: 403, body: { error: { code: '42501' } } })
    expect(left.saved).toEqual([])
  })

  it('refuses an archived group', async () => {
    const { deps: d, saved } = deps({ loadGroup: vi.fn(async () => group({ status: 'archived' })) })
    expect(await handleCreateExpense(split(), d)).toMatchObject({ status: 409, body: { error: { code: 'PKY03' } } })
    expect(saved).toEqual([])
  })

  it('checks the payer on their own: in the group, but not necessarily in the split', async () => {
    const outside = deps()
    expect(await handleCreateExpense(split({ paidBy: STRANGER }), outside.deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY14' } } })
    const notInSplit = deps()
    expect((await handleCreateExpense(split({ paidBy: INVITED, participants: [ME, BILAL] }), notInSplit.deps)).status).toBe(200)
    expect(notInSplit.saved[0]!.p_paid_by).toBe(INVITED)
  })

  it('refuses participants outside the group', async () => {
    const { deps: d, saved } = deps()
    const result = await handleCreateExpense(split({ participants: [ME, STRANGER] }), d)
    expect(result).toMatchObject({ status: 422, body: { error: { code: 'PKY14', issues: [expect.objectContaining({ code: 'participant_not_in_group', participantIds: [STRANGER] })] } } })
    expect(saved).toEqual([])
  })

  it("refuses items that don't add up to the amount, never adjusting them", async () => {
    const { deps: d, saved } = deps()
    const result = await handleCreateExpense(dutch({ totalPaise: 80_000 }), d)
    expect(result).toMatchObject({ status: 422, body: { error: { code: 'PKY15', issues: [expect.objectContaining({ code: 'items_total_mismatch', differencePaise: -5_000 })] } } })
    expect(saved).toEqual([])
  })

  it('refuses whatever the engine refuses', async () => {
    const { deps: d, saved } = deps()
    const result = await handleCreateExpense(split({ totalPaise: 2 }), d)
    expect(result).toMatchObject({ status: 422, body: { error: { code: '22023', message: "That's too small to split between 3 people." } } })
    expect(saved).toEqual([])
  })

  it('passes on database refusals, and hides unexpected errors', async () => {
    const lost = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'PKY14', message: 'Everyone in the expense must be in the group.' })) })
    expect(await handleCreateExpense(split(), lost.deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY14' } } })
    const broken = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'XX000', message: 'internal details' })) })
    expect(await handleCreateExpense(split(), broken.deps)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't save the expense. Please try again." } },
    })
  })
})

describe('handleCreateExpense: correcting an expense (Phase 8)', () => {
  const correction = (patch: Record<string, unknown> = {}) =>
    byValues('UNEQUAL', 90_000, [[ME, 40_000], [BILAL, 30_000], [CHITRA, 20_000]], {
      expenseId: EXPENSE,
      baseVersion: 2,
      changeNote: 'Chitra only had soup',
      ...patch,
    })

  it('works out the shares itself and records a new version, from the version it was corrected from', async () => {
    const { deps: d, saved, revised } = deps()
    expect(await handleCreateExpense(correction(), d)).toEqual({ status: 200, body: { id: EXPENSE, version: 3, status: 'pending' } })
    expect(saved).toEqual([])
    expect(revised).toEqual([
      {
        p_user_id: USER,
        p_expense_id: EXPENSE,
        p_base_version: 2,
        p_change_note: 'Chitra only had soup',
        p_request_id: REQUEST,
        p_title: 'Dinner',
        p_description: null,
        p_category: 'food',
        p_expense_date: '2026-12-01',
        p_paid_by: ME,
        p_split_type: 'UNEQUAL',
        p_total_paise: 90_000,
        p_participants: [
          { member_id: ME, share_paise: 40_000 },
          { member_id: BILAL, share_paise: 30_000 },
          { member_id: CHITRA, share_paise: 20_000 },
        ],
        p_items: null,
      },
    ])
  })

  it('checks the correction like a new expense before anything is recorded', async () => {
    const { deps: d, revised } = deps()
    const result = await handleCreateExpense(correction({ values: [{ participantId: ME, value: 1 }, { participantId: BILAL, value: 1 }, { participantId: CHITRA, value: 1 }] }), d)
    expect(result).toMatchObject({ status: 422, body: { error: { code: 'PKY15' } } })
    expect(revised).toEqual([])
    const archived = deps({ loadGroup: vi.fn(async () => group({ status: 'archived' })) })
    expect(await handleCreateExpense(correction(), archived.deps)).toEqual({
      status: 409,
      body: { error: { code: 'PKY03', message: 'This group is archived. Restore it before correcting expenses.' } },
    })
  })

  it('needs the version it was corrected from', async () => {
    const { deps: d } = deps()
    for (const baseVersion of [undefined, 0, 1.5, '2']) {
      expect(await handleCreateExpense(correction({ baseVersion }), d)).toEqual({
        status: 400,
        body: { error: { code: '22023', message: 'Say which version of the expense you corrected.' } },
      })
    }
    expect((await handleCreateExpense(correction({ expenseId: 'nope' }), d)).status).toBe(400)
  })

  it('passes on a newer version (PKY31) and other refusals, and hides unexpected errors', async () => {
    const stale = deps({ revise: vi.fn(async () => ({ ok: false as const, code: 'PKY31', message: '“Dinner” has changed since you opened it.' })) })
    expect(await handleCreateExpense(correction(), stale.deps)).toEqual({
      status: 409,
      body: { error: { code: 'PKY31', message: '“Dinner” has changed since you opened it.' } },
    })
    const notYours = deps({ revise: vi.fn(async () => ({ ok: false as const, code: '42501', message: 'Only whoever added “Dinner” can correct it.' })) })
    expect(await handleCreateExpense(correction(), notYours.deps)).toMatchObject({ status: 403 })
    const refunded = deps({ revise: vi.fn(async () => ({ ok: false as const, code: 'PKY17', message: 'More was refunded than that.' })) })
    expect(await handleCreateExpense(correction(), refunded.deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY17' } } })
    const broken = deps({ revise: vi.fn(async () => ({ ok: false as const, code: 'XX000', message: 'internal details' })) })
    expect(await handleCreateExpense(correction(), broken.deps)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't save the correction. Please try again." } },
    })
  })
})

describe('parseCreateExpenseRequest', () => {
  it.each([
    ['not an object', []],
    ['no group', split({ groupId: 'nope' })],
    ['no request id', split({ requestId: undefined })],
    ['a title that is not text', split({ title: 5 })],
    ['an unknown category', split({ category: 'rent' })],
    ['a malformed date', split({ date: '1/12/2026' })],
    ['no payer', split({ paidBy: null })],
    ['an unknown method', split({ method: 'PERCENT' })],
    ['exact amounts without values', byValues('UNEQUAL', 1000, [[ME, 1000]], { values: undefined })],
    ['a value without a participant', byValues('SHARES', 1000, [[ME, 1]], { values: [{ value: 1 }] })],
    ['a value that is not a number', byValues('PERCENTAGE', 1000, [[ME, 10_000]], { values: [{ participantId: ME, value: '100%' }] })],
    ['values on an equal split', split({ values: [{ participantId: ME, value: 1 }] })],
    ['values on a Dutch expense', dutch({ values: [{ participantId: ME, value: 1 }] })],
    ['items on an exact-amount split', byValues('UNEQUAL', 1000, [[ME, 1000]], { items: [{}] })],
    ['an amount that is not a number', split({ totalPaise: '1000' })],
    ['participants that are not ids', split({ participants: ['me'] })],
    ['items on a Split expense', split({ items: [{}] })],
    ['a Dutch expense without items', dutch({ items: undefined })],
    ['an item with an unknown way of sharing', dutch({ items: [{ id: 'i', name: 'x', unitPricePaise: 1, quantity: 1, sharing: 'shares', consumers: [] }] })],
    ['a consumer without an id', dutch({ items: [{ id: 'i', name: 'x', unitPricePaise: 1, quantity: 1, sharing: 'equal', consumers: [{ units: null }] }] })],
  ])('refuses %s', (_, body) => {
    expect(parseCreateExpenseRequest(body).ok).toBe(false)
  })

  it('accepts a well-formed request, leaving the money rules to the engine', () => {
    const parsed = parseCreateExpenseRequest(dutch({ totalPaise: -1 }))
    expect(parsed.ok && parsed.request.totalPaise).toBe(-1)
    const values = parseCreateExpenseRequest(byValues('PERCENTAGE', 1000, [[ME, -5], [BILAL, 3333.5]], { extra: 'ignored' }))
    expect(values.ok && values.request).toMatchObject({ method: 'PERCENTAGE', values: [{ participantId: ME, value: -5 }, { participantId: BILAL, value: 3333.5 }], items: null })
    expect(values.ok && 'extra' in values.request).toBe(false)
    const equal = parseCreateExpenseRequest(split())
    expect(equal.ok && equal.request).toMatchObject({ values: null, items: null })
  })
})
