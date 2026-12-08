import { describe, expect, it, vi } from 'vitest'
import { handleFinalizeRound, parseFinalizeRoundRequest, planRound, readSnapshot, type FinalizeRoundDeps, type SaveRoundArgs, type SettlementSnapshot } from './finalize-round.ts'

const USER = '00000000-0000-4000-8000-000000000001'
const RAHUL_USER = '00000000-0000-4000-8000-000000000002'
const GROUP = '10000000-0000-4000-8000-000000000001'
const REQUEST = '20000000-0000-4000-8000-000000000001'
const HARI = '30000000-0000-4000-8000-00000000000a'
const RAHUL = '30000000-0000-4000-8000-00000000000b'
const PRIYA = '30000000-0000-4000-8000-00000000000c'
const ISHA = '30000000-0000-4000-8000-00000000000d'

/** Hari paid ₹1,000 for tickets: Rahul owes ₹600 of it, Priya ₹400. Hari is the admin. */
const snapshot = (patch: Partial<SettlementSnapshot> = {}): SettlementSnapshot => ({
  groupStatus: 'active',
  members: [
    { id: HARI, userId: USER, status: 'active', role: 'admin' },
    { id: RAHUL, userId: RAHUL_USER, status: 'active', role: 'member' },
    { id: PRIYA, userId: '00000000-0000-4000-8000-000000000003', status: 'active', role: 'member' },
    { id: ISHA, userId: null, status: 'pending', role: 'member' },
  ],
  asOfEntryId: 42,
  balances: [
    { memberId: HARI, balancePaise: 100_000 },
    { memberId: RAHUL, balancePaise: -60_000 },
    { memberId: PRIYA, balancePaise: -40_000 },
  ],
  pendingPayments: 0,
  openRound: null,
  savedRoundId: null,
  ...patch,
})

function deps(overrides: Partial<FinalizeRoundDeps> = {}) {
  const saved: SaveRoundArgs[] = []
  const d = {
    authenticate: vi.fn(async () => USER as string | null),
    loadSnapshot: vi.fn(async () => snapshot() as SettlementSnapshot | null),
    save: vi.fn(async (args: SaveRoundArgs) => {
      saved.push(args)
      return { ok: true as const, id: 'round-1' }
    }),
    ...overrides,
  }
  return { deps: d as FinalizeRoundDeps & typeof d, saved }
}

const request = (patch: Record<string, unknown> = {}) => ({ groupId: GROUP, requestId: REQUEST, asOfEntryId: 42, carryForward: false, ...patch })

describe('planRound', () => {
  it('settles every balance in as few payments as the simplification takes, largest first', () => {
    expect(planRound(snapshot().balances)).toEqual([
      { fromId: RAHUL, toId: HARI, amountPaise: 60_000 },
      { fromId: PRIYA, toId: HARI, amountPaise: 40_000 },
    ])
  })

  it('moves exactly what is owed: no money is created or lost', () => {
    const balances = [
      { memberId: HARI, balancePaise: 70_001 },
      { memberId: RAHUL, balancePaise: -33_333 },
      { memberId: PRIYA, balancePaise: -33_334 },
      { memberId: ISHA, balancePaise: -3_334 },
    ]
    const plan = planRound(balances)
    const after = new Map(balances.map((b) => [b.memberId, b.balancePaise]))
    for (const t of plan) {
      after.set(t.fromId, after.get(t.fromId)! + t.amountPaise)
      after.set(t.toId, after.get(t.toId)! - t.amountPaise)
    }
    expect([...after.values()].every((b) => b === 0)).toBe(true)
  })
})

describe('parseFinalizeRoundRequest', () => {
  it('needs a group, a request id, the snapshot it was worked out from and a choice', () => {
    expect(parseFinalizeRoundRequest(request())).toEqual({ ok: true, request: request() })
    expect(parseFinalizeRoundRequest(null)).toMatchObject({ ok: false })
    expect(parseFinalizeRoundRequest(request({ groupId: 'goa' }))).toEqual({ ok: false, message: 'Choose a group.' })
    expect(parseFinalizeRoundRequest(request({ requestId: undefined }))).toMatchObject({ ok: false })
    expect(parseFinalizeRoundRequest(request({ asOfEntryId: 0 }))).toEqual({ ok: false, message: 'Say which balances the plan was worked out from.' })
    expect(parseFinalizeRoundRequest(request({ asOfEntryId: 4.5 }))).toMatchObject({ ok: false })
    expect(parseFinalizeRoundRequest(request({ carryForward: 'yes' }))).toMatchObject({ ok: false })
  })

  it('never takes a plan from the app: whatever is sent, the server works it out', () => {
    const parsed = parseFinalizeRoundRequest(request({ transfers: [{ fromId: HARI, toId: RAHUL, amountPaise: 1 }] }))
    expect(parsed).toEqual({ ok: true, request: request() })
  })
})

describe('handleFinalizeRound', () => {
  it('saves the snapshot and the plan worked out from it', async () => {
    const { deps: d, saved } = deps()
    expect(await handleFinalizeRound(request(), d)).toEqual({ status: 200, body: { id: 'round-1' } })
    expect(d.loadSnapshot).toHaveBeenCalledWith(GROUP, USER, REQUEST)
    expect(saved).toEqual([
      {
        p_user_id: USER,
        p_group_id: GROUP,
        p_request_id: REQUEST,
        p_as_of_entry_id: 42,
        p_balances: [
          { member_id: HARI, balance_paise: 100_000 },
          { member_id: RAHUL, balance_paise: -60_000 },
          { member_id: PRIYA, balance_paise: -40_000 },
        ],
        p_transfers: [
          { from_member_id: RAHUL, to_member_id: HARI, amount_paise: 60_000 },
          { from_member_id: PRIYA, to_member_id: HARI, amount_paise: 40_000 },
        ],
        p_carry_forward: false,
      },
    ])
  })

  it('a retry of a request already saved gets that round back, even once it is open or the books have moved on', async () => {
    const { deps: d, saved } = deps({ loadSnapshot: vi.fn(async () => snapshot({ savedRoundId: 'round-1', openRound: 1, asOfEntryId: 50, pendingPayments: 1 })) })
    expect(await handleFinalizeRound(request(), d)).toEqual({ status: 200, body: { id: 'round-1' } })
    expect(saved).toEqual([])
    // Not for someone who isn't a member any more.
    const gone = deps({
      authenticate: vi.fn(async () => '00000000-0000-4000-8000-0000000000ff'),
      loadSnapshot: vi.fn(async () => snapshot({ savedRoundId: 'round-1' })),
    })
    expect(await handleFinalizeRound(request(), gone.deps)).toMatchObject({ status: 403 })
  })

  it('can save it carried forward instead', async () => {
    const { deps: d, saved } = deps()
    await handleFinalizeRound(request({ carryForward: true }), d)
    expect(saved[0]!.p_carry_forward).toBe(true)
  })

  it('needs a verified session and a well-formed request', async () => {
    const { deps: d } = deps({ authenticate: vi.fn(async () => null) })
    expect(await handleFinalizeRound(request(), d)).toMatchObject({ status: 401, body: { error: { code: 'unauthenticated' } } })
    const { deps: d2 } = deps()
    expect(await handleFinalizeRound(request({ asOfEntryId: '42' }), d2)).toMatchObject({ status: 400, body: { error: { code: '22023' } } })
    expect(d2.loadSnapshot).not.toHaveBeenCalled()
  })

  it('lets only an admin who is an active member finalize', async () => {
    const outsider = deps({ authenticate: vi.fn(async () => '00000000-0000-4000-8000-0000000000ff') })
    expect(await handleFinalizeRound(request(), outsider.deps)).toMatchObject({ status: 403, body: { error: { code: '42501' } } })
    const member = deps({ authenticate: vi.fn(async () => RAHUL_USER) })
    expect(await handleFinalizeRound(request(), member.deps)).toEqual({
      status: 403,
      body: { error: { code: '42501', message: "Only admins can finalize the group's expenses." } },
    })
    const missing = deps({ loadSnapshot: vi.fn(async () => null) })
    expect(await handleFinalizeRound(request(), missing.deps)).toMatchObject({ status: 403 })
    expect(member.saved).toEqual([])
  })

  it.each([
    ['the group is archived', { groupStatus: 'archived' as const }, 'PKY03'],
    ['everyone is settled up', { balances: [] }, 'PKY21'],
    ['nothing was ever posted', { asOfEntryId: null, balances: [] }, 'PKY21'],
    ['the books moved on since the plan was shown', { asOfEntryId: 43 }, 'PKY20'],
    ['a payment is waiting to be confirmed', { pendingPayments: 1 }, 'PKY22'],
    ['a round is still open', { openRound: 3 }, 'PKY19'],
  ])('refuses when %s', async (_why, patch, code) => {
    const { deps: d, saved } = deps({ loadSnapshot: vi.fn(async () => snapshot(patch)) })
    expect(await handleFinalizeRound(request(), d)).toMatchObject({ status: 409, body: { error: { code } } })
    expect(saved).toEqual([])
  })

  it("passes on the database's refusals, and hides anything unexpected", async () => {
    const dup = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'PKY19', message: 'These balances were already finalized in round 2.' })) })
    expect(await handleFinalizeRound(request(), dup.deps)).toEqual({
      status: 409,
      body: { error: { code: 'PKY19', message: 'These balances were already finalized in round 2.' } },
    })
    const bad = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'PKY25', message: "The plan doesn't settle every balance." })) })
    expect(await handleFinalizeRound(request(), bad.deps)).toMatchObject({ status: 422, body: { error: { code: 'PKY25' } } })
    const odd = deps({ save: vi.fn(async () => ({ ok: false as const, code: 'XX000', message: 'connection reset' })) })
    expect(await handleFinalizeRound(request(), odd.deps)).toEqual({
      status: 500,
      body: { error: { code: 'internal', message: "We couldn't finalize the group's expenses. Please try again." } },
    })
  })
})

describe('readSnapshot', () => {
  it("reads get_settlement_snapshot's JSON", () => {
    expect(
      readSnapshot({
        group_status: 'active',
        members: [{ id: HARI, user_id: USER, status: 'active', role: 'admin' }],
        as_of_entry_id: 42,
        balances: [{ member_id: HARI, balance_paise: 0 }],
        pending_payments: 2,
        open_round: null,
        saved_round_id: 'round-1',
      }),
    ).toEqual({
      groupStatus: 'active',
      members: [{ id: HARI, userId: USER, status: 'active', role: 'admin' }],
      asOfEntryId: 42,
      balances: [{ memberId: HARI, balancePaise: 0 }],
      pendingPayments: 2,
      openRound: null,
      savedRoundId: 'round-1',
    })
    expect(readSnapshot(null)).toBeNull()
  })
})
