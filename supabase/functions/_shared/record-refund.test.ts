import { describe, expect, it, vi } from 'vitest'
import { handleRecordRefund, parseRecordRefundRequest, planRefund, type ExpenseForRefund, type RecordRefundDeps, type SaveRefundArgs } from './record-refund.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const GROUP = '10000000-0000-4000-8000-000000000001'
const EXPENSE = '40000000-0000-4000-8000-000000000001'
const REQUEST = '20000000-0000-4000-8000-000000000001'
const HARI = '30000000-0000-4000-8000-00000000000a'
const RAHUL = '30000000-0000-4000-8000-00000000000b'
const PRIYA = '30000000-0000-4000-8000-00000000000c'
const ISHA = '30000000-0000-4000-8000-00000000000d'
const STRANGER = '30000000-0000-4000-8000-0000000000ff'

/** The ₹900 dinner: Hari, Rahul and Priya, ₹300 each. */
const dinner = { participants: [HARI, RAHUL, PRIYA].map((memberId) => ({ memberId, sharePaise: 30_000 })), refunded: [] as { memberId: string; amountPaise: number }[] }

const loaded = (patch: Partial<ExpenseForRefund> = {}): ExpenseForRefund => ({
  groupStatus: 'active',
  members: [
    { id: HARI, userId: USER, status: 'active' },
    { id: RAHUL, userId: '00000000-0000-4000-8000-000000000002', status: 'active' },
    { id: PRIYA, userId: '00000000-0000-4000-8000-000000000003', status: 'active' },
    { id: ISHA, userId: null, status: 'pending' },
  ],
  expense: { status: 'approved', ...dinner },
  ...patch,
})

function deps(overrides: Partial<RecordRefundDeps> = {}) {
  const saved: SaveRefundArgs[] = []
  const d = {
    authenticate: vi.fn(async () => USER as string | null),
    loadExpense: vi.fn(async () => loaded() as ExpenseForRefund | null),
    save: vi.fn(async (args: SaveRefundArgs) => {
      saved.push(args)
      return { ok: true as const, id: 'refund-1' }
    }),
    ...overrides,
  }
  return { deps: d as RecordRefundDeps & typeof d, saved }
}

const request = (patch: Record<string, unknown> = {}) => ({
  groupId: GROUP,
  expenseId: EXPENSE,
  requestId: REQUEST,
  amountPaise: 30_000,
  receivedBy: HARI,
  forMembers: null,
  date: '2026-12-05',
  note: 'One dish was cancelled',
  ...patch,
})

describe('planRefund', () => {
  it('divides a refund in proportion to what is still refundable to each person it is for', () => {
    expect(planRefund({ amountPaise: 30_000, ...dinner, forMembers: null })).toEqual({
      ok: true,
      parts: [
        { memberId: HARI, amountPaise: 10_000 },
        { memberId: RAHUL, amountPaise: 10_000 },
        { memberId: PRIYA, amountPaise: 10_000 },
      ],
      refundablePaise: 90_000,
    })
    // Only Rahul's dish came back.
    expect(planRefund({ amountPaise: 12_000, ...dinner, forMembers: [RAHUL] })).toMatchObject({ ok: true, parts: [{ memberId: RAHUL, amountPaise: 12_000 }] })
  })

  it('counts what was refunded already, and leaves out people with nothing left', () => {
    const refunded = [
      { memberId: HARI, amountPaise: 30_000 },
      { memberId: RAHUL, amountPaise: 10_000 },
    ]
    expect(planRefund({ amountPaise: 30_000, participants: dinner.participants, refunded, forMembers: null })).toEqual({
      ok: true,
      parts: [
        { memberId: RAHUL, amountPaise: 12_000 },
        { memberId: PRIYA, amountPaise: 18_000 },
      ],
      refundablePaise: 50_000,
    })
  })

  it('refuses more than is left, nobody left to refund, strangers and bad amounts', () => {
    expect(planRefund({ amountPaise: 30_001, ...dinner, forMembers: [RAHUL] })).toMatchObject({
      ok: false,
      code: 'too_much',
      message: "That's more than is left to refund: at most ₹300 for them.",
    })
    expect(planRefund({ amountPaise: 100, participants: dinner.participants, refunded: [{ memberId: RAHUL, amountPaise: 30_000 }], forMembers: [RAHUL] })).toMatchObject({
      ok: false,
      code: 'nothing_left',
    })
    expect(planRefund({ amountPaise: 100, ...dinner, forMembers: [STRANGER] })).toMatchObject({ ok: false, code: 'people' })
    expect(planRefund({ amountPaise: 100, ...dinner, forMembers: [] })).toMatchObject({ ok: false, code: 'people' })
    expect(planRefund({ amountPaise: 100, ...dinner, forMembers: [RAHUL, RAHUL] })).toMatchObject({ ok: false, code: 'people' })
    expect(planRefund({ amountPaise: 0, ...dinner, forMembers: null })).toMatchObject({ ok: false, code: 'amount' })
    expect(planRefund({ amountPaise: 10.5, ...dinner, forMembers: null })).toMatchObject({ ok: false, code: 'amount' })
  })

  it('leaves out anyone whose part rounds to nothing', () => {
    const plan = planRefund({ amountPaise: 1, ...dinner, forMembers: null })
    expect(plan).toMatchObject({ ok: true, parts: [{ memberId: [HARI, RAHUL, PRIYA].sort()[0], amountPaise: 1 }] })
  })
})

describe('parseRecordRefundRequest', () => {
  it('accepts a well-formed request and checks every field’s type', () => {
    expect(parseRecordRefundRequest(request())).toMatchObject({ ok: true, request: { amountPaise: 30_000, forMembers: null } })
    expect(parseRecordRefundRequest(request({ forMembers: [RAHUL] }))).toMatchObject({ ok: true, request: { forMembers: [RAHUL] } })
    for (const bad of [
      null,
      [],
      request({ groupId: 'nope' }),
      request({ expenseId: 1 }),
      request({ requestId: undefined }),
      request({ amountPaise: '300' }),
      request({ receivedBy: null }),
      request({ forMembers: ['x'] }),
      request({ date: '5 Dec' }),
      request({ note: 5 }),
    ]) {
      expect(parseRecordRefundRequest(bad).ok).toBe(false)
    }
  })
})

describe('handleRecordRefund', () => {
  it('saves the refund with the parts the engine worked out, never the client’s', async () => {
    const { deps: d, saved } = deps()
    expect(await handleRecordRefund({ ...request(), parts: [{ memberId: HARI, amountPaise: 30_000 }] }, d)).toEqual({ status: 200, body: { id: 'refund-1' } })
    expect(d.loadExpense).toHaveBeenCalledWith(GROUP, EXPENSE)
    expect(saved).toEqual([
      {
        p_user_id: USER,
        p_group_id: GROUP,
        p_expense_id: EXPENSE,
        p_request_id: REQUEST,
        p_received_by: HARI,
        p_amount_paise: 30_000,
        p_refund_date: '2026-12-05',
        p_note: 'One dish was cancelled',
        p_shares: [
          { member_id: HARI, amount_paise: 10_000 },
          { member_id: RAHUL, amount_paise: 10_000 },
          { member_id: PRIYA, amount_paise: 10_000 },
        ],
      },
    ])
  })

  it('needs a verified session and a well-formed request', async () => {
    expect(await handleRecordRefund(request(), deps({ authenticate: vi.fn(async () => null) }).deps)).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } })
    expect(await handleRecordRefund({ nope: true }, deps().deps)).toMatchObject({ status: 400, body: { error: { code: '22023' } } })
  })

  it('is only for active members of active groups, for approved expenses, received by someone in the group', async () => {
    const cases: [Partial<RecordRefundDeps>, Record<string, unknown>, number, string][] = [
      [{ loadExpense: vi.fn(async () => null) }, {}, 403, '42501'],
      [{ loadExpense: vi.fn(async () => loaded({ members: loaded().members.filter((m) => m.id !== HARI) })) }, {}, 403, '42501'],
      [{ loadExpense: vi.fn(async () => loaded({ groupStatus: 'archived' })) }, {}, 409, 'PKY03'],
      [{ loadExpense: vi.fn(async () => loaded({ expense: null })) }, {}, 422, '22023'],
      [{ loadExpense: vi.fn(async () => loaded({ expense: { status: 'pending', ...dinner } })) }, {}, 409, 'PKY18'],
      [{}, { receivedBy: STRANGER }, 422, 'PKY14'],
      [{}, { amountPaise: 90_001 }, 422, 'PKY17'],
      [{}, { forMembers: [ISHA] }, 422, '22023'],
    ]
    for (const [override, patch, status, code] of cases) {
      const { deps: d, saved } = deps(override)
      expect(await handleRecordRefund(request(patch), d)).toMatchObject({ status, body: { error: { code } } })
      expect(saved).toEqual([])
    }
  })

  it('passes on what the database refuses, and hides unexpected errors', async () => {
    const refused = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'PKY17', message: 'Nobody can be refunded more than their share of “Dinner”.' })) })
    expect(await handleRecordRefund(request(), refused.deps)).toEqual({
      status: 422,
      body: { error: { code: 'PKY17', message: 'Nobody can be refunded more than their share of “Dinner”.' } },
    })
    const broken = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'XX000', message: 'internal details' })) })
    expect(await handleRecordRefund(request(), broken.deps)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't record the refund. Please try again." } },
    })
  })
})
