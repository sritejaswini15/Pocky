import { describe, expect, it } from 'vitest'
import type { GroupLedger, LedgerSettlement } from './ledger'
import {
  describeRoundError,
  finalizePreview,
  methodPhrase,
  normalizeUpiId,
  parseRounds,
  roundOutOfDate,
  roundProgress,
  transferProgress,
  upiAmount,
  upiIdProblem,
  upiPaymentLink,
  validateRoundPayment,
  type SettlementRound,
} from './settlementRounds'

const TODAY = '2026-12-08'

/* Hari paid ₹1,000 for tickets: Rahul's share ₹600, Priya's ₹400 (journal entry 7). */
const member = (memberId: string, name: string) => ({ memberId, userId: `u-${memberId}`, name, avatarEmoji: null, avatarUrl: null, status: 'active' as const })
const entry = (id: number, postings: [string, number][]) => ({
  id,
  kind: 'expense' as const,
  expenseId: 'e1',
  settlementId: null,
  refundId: null,
  reversesEntryId: null,
  description: 'Tickets',
  date: '2026-12-01',
  postedAt: '2026-12-01T10:00:00Z',
  postings: postings.map(([memberId, amountPaise]) => ({ memberId, kind: amountPaise > 0 ? ('paid' as const) : ('share' as const), amountPaise })),
})
const books = (extra: { entries?: object[]; settlements?: LedgerSettlement[] } = {}) =>
  ({
    members: [member('h', 'Hari'), member('r', 'Rahul'), member('p', 'Priya')],
    entries: [
      entry(7, [
        ['h', 100_000],
        ['r', -60_000],
        ['p', -40_000],
      ]),
      ...(extra.entries ?? []),
    ],
    settlements: extra.settlements ?? [],
  }) as unknown as Pick<GroupLedger, 'members' | 'entries' | 'settlements'>

const payment = (id: string, patch: Partial<LedgerSettlement>): LedgerSettlement => ({
  id,
  fromId: 'r',
  toId: 'h',
  amountPaise: 0,
  date: TODAY,
  note: null,
  status: 'confirmed',
  method: 'upi',
  roundTransferId: 't1',
  roundId: 'round1',
  recordedBy: null,
  recordedByName: null,
  createdAt: '',
  resolvedAt: null,
  resolvedBy: null,
  resolvedByName: null,
  ...patch,
})

const round = (patch: Partial<SettlementRound> = {}): SettlementRound => ({
  id: 'round1',
  number: 1,
  status: 'open',
  asOfEntryId: 7,
  finalizedBy: 'u-h',
  finalizedByName: 'Hari',
  finalizedAt: '2026-12-07T10:00:00Z',
  closedAt: null,
  closedBy: null,
  closedByName: null,
  balances: [
    { memberId: 'h', balancePaise: 100_000 },
    { memberId: 'p', balancePaise: -40_000 },
    { memberId: 'r', balancePaise: -60_000 },
  ],
  transfers: [
    { id: 't1', fromId: 'r', toId: 'h', amountPaise: 60_000, carriedForwardPaise: null, toUpiId: 'hari@okaxis' },
    { id: 't2', fromId: 'p', toId: 'h', amountPaise: 40_000, carriedForwardPaise: null, toUpiId: null },
  ],
  ...patch,
})

/** The ledger entry a confirmed payment posts. */
const paid = (id: number, from: string, to: string, amount: number) => ({
  ...entry(id, [
    [from, amount],
    [to, -amount],
  ]),
  kind: 'settlement' as const,
  expenseId: null,
  settlementId: `s${id}`,
})

describe('parseRounds', () => {
  it("reads get_settlement_rounds' JSON", () => {
    expect(
      parseRounds([
        {
          id: 'round1',
          number: 1,
          status: 'open',
          as_of_entry_id: 7,
          finalized_by: 'u-h',
          finalized_by_name: 'Hari',
          finalized_at: '2026-12-07T10:00:00Z',
          closed_at: null,
          closed_by: null,
          closed_by_name: null,
          balances: [{ member_id: 'h', balance_paise: 100_000 }],
          transfers: [{ id: 't1', from_member_id: 'r', to_member_id: 'h', amount_paise: 60_000, carried_forward_paise: null, to_upi_id: 'hari@okaxis' }],
        },
      ]),
    ).toEqual([
      round({
        balances: [{ memberId: 'h', balancePaise: 100_000 }],
        transfers: [{ id: 't1', fromId: 'r', toId: 'h', amountPaise: 60_000, carriedForwardPaise: null, toUpiId: 'hari@okaxis' }],
      }),
    ])
    expect(parseRounds(null)).toEqual([])
    expect(() => parseRounds([{ id: 'x', number: 1.5 }])).toThrow()
  })
})

describe('transferProgress', () => {
  const t = round().transfers[0]!

  it('tracks each part of a payment on its own: ₹1,000 due, ₹400 paid, ₹600 left', () => {
    const due = { ...t, amountPaise: 100_000 }
    const p = transferProgress(due, round(), [payment('a', { amountPaise: 25_000 }), payment('b', { amountPaise: 15_000, method: 'cash' })])
    expect(p).toMatchObject({ paidPaise: 40_000, pendingPaise: 0, leftPaise: 60_000, status: 'partly_paid' })
    expect(p.payments.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('is not paid until something is, waits while a part is waiting to be confirmed, and is paid once all of it is confirmed', () => {
    expect(transferProgress(t, round(), []).status).toBe('unpaid')
    expect(transferProgress(t, round(), [payment('a', { amountPaise: 60_000, status: 'pending' })])).toMatchObject({
      status: 'awaiting_confirmation',
      pendingPaise: 60_000,
      leftPaise: 0,
    })
    expect(transferProgress(t, round(), [payment('a', { amountPaise: 60_000 })]).status).toBe('paid')
  })

  it("doesn't count declined or cancelled payments, or payments towards something else", () => {
    const p = transferProgress(t, round(), [
      payment('a', { amountPaise: 10_000, status: 'declined' }),
      payment('b', { amountPaise: 10_000, status: 'cancelled' }),
      payment('c', { amountPaise: 10_000, roundTransferId: 't2' }),
      payment('d', { amountPaise: 10_000, roundTransferId: null }),
    ])
    expect(p).toMatchObject({ paidPaise: 0, leftPaise: 60_000, status: 'unpaid' })
    expect(p.payments.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('is carried forward with the round, unless it was paid', () => {
    const carried = round({ status: 'carried_forward' })
    expect(transferProgress(t, carried, [payment('a', { amountPaise: 20_000 })]).status).toBe('carried_forward')
    expect(transferProgress(t, carried, [payment('a', { amountPaise: 60_000 })]).status).toBe('paid')
  })
})

describe('roundProgress', () => {
  it('adds up the whole round', () => {
    expect(roundProgress(round(), [payment('a', { amountPaise: 60_000 }), payment('b', { fromId: 'p', amountPaise: 10_000, status: 'pending', roundTransferId: 't2' })])).toEqual({
      totalPaise: 100_000,
      paidPaise: 60_000,
      pendingPaise: 10_000,
      leftPaise: 30_000,
      paidCount: 1,
      count: 2,
    })
  })
})

describe('roundOutOfDate', () => {
  it("isn't, while the books are the snapshot plus payments by the plan", () => {
    expect(roundOutOfDate(round(), books())).toBe(false)
    const s = payment('s9', { amountPaise: 25_000 })
    expect(roundOutOfDate(round(), books({ entries: [paid(9, 'r', 'h', 25_000)], settlements: [s] }))).toBe(false)
  })

  it('is, once something else is posted: a new expense, or a payment outside the plan', () => {
    expect(roundOutOfDate(round(), books({ entries: [entry(8, [['p', 5_000], ['r', -5_000]])] }))).toBe(true)
    const outside = payment('s9', { amountPaise: 25_000, roundTransferId: null })
    expect(roundOutOfDate(round(), books({ entries: [paid(9, 'r', 'h', 25_000)], settlements: [outside] }))).toBe(true)
  })

  it('only matters for an open round', () => {
    expect(roundOutOfDate(round({ status: 'settled' }), books({ entries: [entry(8, [['p', 5_000], ['r', -5_000]])] }))).toBe(false)
  })
})

describe('finalizePreview', () => {
  it('proposes the plan the server will save, from the books as they stand', () => {
    const preview = finalizePreview(books(), [])
    expect(preview).toMatchObject({
      asOfEntryId: 7,
      plan: [
        { fromId: 'r', toId: 'h', amountPaise: 60_000 },
        { fromId: 'p', toId: 'h', amountPaise: 40_000 },
      ],
      totalPaise: 100_000,
      blocker: null,
      canCarryForward: true,
      carriedFrom: null,
    })
    expect(preview.balances).toEqual([
      { memberId: 'h', balancePaise: 100_000 },
      { memberId: 'p', balancePaise: -40_000 },
      { memberId: 'r', balancePaise: -60_000 },
    ])
  })

  it('has nothing to finalize when everyone is settled up', () => {
    expect(finalizePreview({ members: [], entries: [], settlements: [] }, []).blocker).toBe('nothing')
    const square = books({ entries: [paid(8, 'r', 'h', 60_000), paid(9, 'p', 'h', 40_000)] })
    expect(finalizePreview(square, []).blocker).toBe('nothing')
  })

  it('waits for payments waiting to be confirmed, and for an open round', () => {
    const waiting = payment('w', { amountPaise: 100, status: 'pending', roundTransferId: null })
    expect(finalizePreview(books({ settlements: [waiting] }), [])).toMatchObject({ blocker: 'pending_payments', waiting: [waiting] })
    expect(finalizePreview(books(), [round()]).blocker).toBe('open_round')
  })

  it("won't finalize the same snapshot twice, unless it was carried forward (and then not carry it forward again)", () => {
    expect(finalizePreview(books(), [round({ status: 'settled' })]).blocker).toBe('finalized')
    const carried = finalizePreview(books(), [round({ status: 'carried_forward' })])
    expect(carried).toMatchObject({ blocker: null, canCarryForward: false, carriedFrom: { number: 1 } })
    const later = finalizePreview(books({ entries: [entry(8, [['p', 5_000], ['r', -5_000]])] }), [round({ status: 'carried_forward' })])
    expect(later).toMatchObject({ blocker: null, canCarryForward: true, carriedFrom: { number: 1 } })
  })
})

describe('paying by the plan', () => {
  const draft = { amount: '400', method: 'upi' as const, date: TODAY, note: ' UTR 1234 ' }

  it('takes all of what is left, or a part of it', () => {
    expect(validateRoundPayment(draft, 100_000, TODAY)).toEqual({ ok: true, values: { amountPaise: 40_000, method: 'upi', date: TODAY, note: 'UTR 1234' } })
    expect(validateRoundPayment({ ...draft, amount: '1000', note: '' }, 100_000, TODAY)).toMatchObject({ ok: true, values: { amountPaise: 100_000, note: null } })
  })

  it('never more than is left', () => {
    expect(validateRoundPayment({ ...draft, amount: '600.01' }, 60_000, TODAY)).toEqual({ ok: false, errors: { amount: "That's more than is left to pay: at most ₹600." } })
    expect(validateRoundPayment(draft, 0, TODAY)).toEqual({ ok: false, errors: { amount: 'Nothing is left to pay.' } })
    expect(validateRoundPayment({ ...draft, amount: '' }, 60_000, TODAY)).toMatchObject({ ok: false, errors: { amount: 'Enter the amount.' } })
    expect(validateRoundPayment({ ...draft, date: '2026-12-09' }, 60_000, TODAY)).toMatchObject({ ok: false, errors: { date: expect.any(String) } })
  })

  it('says how it was paid', () => {
    expect(['upi', 'cash', 'bank_transfer', 'manual'].map((m) => methodPhrase(m as 'upi'))).toEqual(['by UPI', 'in cash', 'by bank transfer', ''])
  })

  it("explains the server's refusals", () => {
    expect(describeRoundError({ code: '42501' }).message).toBe("Only the group's admins can finalize its expenses.")
    expect(describeRoundError({ code: 'PKY20' }).message).toBe('The balances changed while you were looking at them. Check the new plan and try again.')
    expect(describeRoundError({ code: 'PKY19', message: 'Round 2 is still open. Settle it or carry it forward first.' }).message).toBe(
      'Round 2 is still open. Settle it or carry it forward first.',
    )
    expect(describeRoundError({ code: 'network' }).message).toBe("We couldn't reach Pocky. Check your connection and try again.")
    expect(describeRoundError(null).message).toBe("We couldn't finalize the group's expenses. Please try again.")
    expect(describeRoundError({ code: 'unauthenticated' }).message).toMatch(/sign in/i)
  })
})

describe('UPI', () => {
  it('tidies and checks a UPI ID', () => {
    expect(normalizeUpiId(' Hari.Menon @OkAxis ')).toBe('hari.menon@okaxis')
    expect(upiIdProblem('hari.menon@okaxis')).toBeNull()
    expect(upiIdProblem('9876543210@ybl')).toBeNull()
    expect(upiIdProblem('')).toBeNull()
    expect(upiIdProblem('Hari Menon')).toBe('A UPI ID has an @ in it, like name@okaxis.')
    expect(upiIdProblem('hari@')).toMatch(/doesn't look like a UPI ID/)
    expect(upiIdProblem('hari@ok axis 1')).toBeNull()
    expect(upiIdProblem('.hari@okaxis')).toMatch(/doesn't look like a UPI ID/)
    expect(upiIdProblem('hari@1bank')).toMatch(/doesn't look like a UPI ID/)
  })

  it('writes amounts as UPI wants them: rupees, two decimals', () => {
    expect(upiAmount(60_000)).toBe('600.00')
    expect(upiAmount(60_050)).toBe('600.50')
    expect(upiAmount(5)).toBe('0.05')
  })

  it("builds a upi://pay link that fills in the receiver, the amount and a note, and nothing else (no PIN, ever)", () => {
    const link = upiPaymentLink({ upiId: 'Hari.Menon@okaxis', payeeName: 'Hari Menon', amountPaise: 60_050, note: 'Pocky: Goa Trip round 1' })
    expect(link).toBe('upi://pay?pa=hari.menon@okaxis&pn=Hari%20Menon&am=600.50&cu=INR&tn=Pocky%3A%20Goa%20Trip%20round%201')
    const params = new URLSearchParams(link.slice('upi://pay?'.length))
    expect([...params.keys()]).toEqual(['pa', 'pn', 'am', 'cu', 'tn'])
  })

  it('keeps the note and name short, and escapes what needs escaping', () => {
    const link = upiPaymentLink({ upiId: 'a@b1', payeeName: 'R&D 💸', amountPaise: 100, note: 'x'.repeat(80) })
    const params = new URLSearchParams(link.slice('upi://pay?'.length))
    expect(params.get('pn')).toBe('R&D 💸')
    expect(params.get('tn')).toHaveLength(50)
  })
})
