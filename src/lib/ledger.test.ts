import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import { apportion, type SplitMethod } from '../../supabase/functions/_shared/expense-engine.ts'
import {
  debts,
  entriesInForce,
  entryInForce,
  explainExpense,
  expenseHistory,
  fetchGroupLedger,
  formatSigned,
  groupBalances,
  ledgerName,
  ledgerTotals,
  memberLedger,
  memberStatusNote,
  parseGroupLedger,
  pendingPayments,
  positions,
  type GroupLedger,
  type JournalEntry,
  type LedgerExpense,
  type LedgerMember,
  type LedgerParticipant,
} from './ledger'
import type { PockyClient } from './supabase'

/* ---------- Building books the way the database does ---------- */

const member = (memberId: string, name: string, extra: Partial<LedgerMember> = {}): LedgerMember => ({
  memberId,
  userId: `user-${memberId}`,
  name,
  avatarEmoji: null,
  avatarUrl: null,
  status: 'active',
  ...extra,
})

const HARI = member('h', 'Hari')
const RAHUL = member('r', 'Rahul')
const PRIYA = member('p', 'Priya')

function expense(id: string, title: string, totalPaise: number, paidBy: string, participants: LedgerParticipant[], extra: Partial<LedgerExpense> = {}): LedgerExpense {
  return {
    id,
    title,
    description: null,
    category: 'food',
    expenseDate: '2026-12-01',
    totalPaise,
    splitType: 'SPLIT',
    status: 'approved',
    paidBy,
    createdBy: `user-${paidBy}`,
    createdByName: null,
    createdAt: '2026-12-01T10:00:00Z',
    participants,
    items: [],
    ...extra,
  }
}

const share = (memberId: string, sharePaise: number, extra: Partial<LedgerParticipant> = {}): LedgerParticipant => ({
  memberId,
  sharePaise,
  percentageBasisPoints: null,
  shareCount: null,
  ...extra,
})

/** The journal the database keeps: approved expenses posted, corrections as reversal + repost. */
class Books {
  members: LedgerMember[]
  expenses: LedgerExpense[] = []
  entries: JournalEntry[] = []
  private nextId = 1
  constructor(members: LedgerMember[]) {
    this.members = members
  }
  private postingsOf(e: LedgerExpense) {
    return [
      { memberId: e.paidBy, kind: 'paid' as const, amountPaise: e.totalPaise },
      ...e.participants.map((p) => ({ memberId: p.memberId, kind: 'share' as const, amountPaise: -p.sharePaise })),
    ]
  }
  private sync(e: LedgerExpense) {
    const current = entriesInForce(this).find((j) => j.expenseId === e.id)
    if (current) {
      this.entries.push({
        ...current,
        id: this.nextId++,
        kind: 'reversal',
        reversesEntryId: current.id,
        postings: current.postings.map((p) => ({ ...p, amountPaise: -p.amountPaise })),
      })
    }
    if (e.status === 'approved') {
      this.entries.push({
        id: this.nextId++,
        kind: 'expense',
        expenseId: e.id,
        settlementId: null,
        refundId: null,
        reversesEntryId: null,
        description: e.title,
        entryDate: e.expenseDate,
        postedAt: '2026-12-07T10:00:00Z',
        postings: this.postingsOf(e),
      })
    }
  }
  add(e: LedgerExpense) {
    this.expenses.unshift(e)
    this.sync(e)
    return this
  }
  change(id: string, patch: Partial<LedgerExpense>) {
    const i = this.expenses.findIndex((e) => e.id === id)
    const next = { ...this.expenses[i]!, ...patch }
    this.expenses[i] = next
    this.sync(next)
    return this
  }
  /** A confirmed payment: the payer credited, the receiver debited. */
  pay(fromId: string, toId: string, amountPaise: number) {
    const id = `pay-${this.nextId}`
    this.entries.push({
      id: this.nextId++,
      kind: 'settlement',
      expenseId: null,
      settlementId: id,
      refundId: null,
      reversesEntryId: null,
      description: 'Payment',
      entryDate: '2026-12-08',
      postedAt: '2026-12-08T10:00:00Z',
      postings: [
        { memberId: fromId, kind: 'payment_sent', amountPaise },
        { memberId: toId, kind: 'payment_received', amountPaise: -amountPaise },
      ],
    })
    return this
  }
  get ledger(): GroupLedger {
    return { members: this.members, expenses: this.expenses, settlements: [], refunds: [], entries: this.entries }
  }
}

const dinner = () => expense('dinner', 'Dinner', 90000, 'h', [share('h', 30000), share('r', 30000), share('p', 30000)])

describe('the ₹900 dinner', () => {
  const ledger = new Books([HARI, RAHUL, PRIYA]).add(dinner()).ledger

  it('posts one balanced entry: Hari credited ₹900, each share debited ₹300', () => {
    expect(ledger.entries).toHaveLength(1)
    expect(ledger.entries[0]!.postings).toEqual([
      { memberId: 'h', kind: 'paid', amountPaise: 90000 },
      { memberId: 'h', kind: 'share', amountPaise: -30000 },
      { memberId: 'r', kind: 'share', amountPaise: -30000 },
      { memberId: 'p', kind: 'share', amountPaise: -30000 },
    ])
  })

  it('leaves Hari at +₹600, Rahul and Priya at −₹300', () => {
    const p = positions(ledger)
    expect(p.get('h')).toEqual({ memberId: 'h', paidPaise: 90000, sharePaise: 30000, settledPaise: 0, balancePaise: 60000 })
    expect(p.get('r')).toEqual({ memberId: 'r', paidPaise: 0, sharePaise: 30000, settledPaise: 0, balancePaise: -30000 })
    expect(p.get('p')!.balancePaise).toBe(-30000)
  })

  it('Rahul and Priya each owe Hari ₹300, because of the dinner', () => {
    expect(debts(ledger)).toEqual([
      { fromId: 'p', toId: 'h', amountPaise: 30000, sources: [{ kind: 'expense', expenseId: 'dinner', settlementId: null, refundId: null, entryId: 1, title: 'Dinner', date: '2026-12-01', amountPaise: 30000 }] },
      { fromId: 'r', toId: 'h', amountPaise: 30000, sources: [{ kind: 'expense', expenseId: 'dinner', settlementId: null, refundId: null, entryId: 1, title: 'Dinner', date: '2026-12-01', amountPaise: 30000 }] },
    ])
  })

  it("Hari's ledger: paid ₹900, his share ₹300, owed ₹600, his statement ends at +₹600", () => {
    const m = memberLedger(ledger, 'h')
    expect(m.paid.map((p) => [p.expense.title, p.amountPaise])).toEqual([['Dinner', 90000]])
    expect(m.shares.map((s) => [s.expense.title, s.sharePaise])).toEqual([['Dinner', 30000]])
    expect(m.owedToThemPaise).toBe(60000)
    expect(m.theyOwePaise).toBe(0)
    expect(m.statement.map((l) => [l.amountPaise, l.balancePaise])).toEqual([[60000, 60000]])
  })

  it("Rahul's ledger: no payments, a ₹300 share, owes Hari ₹300", () => {
    const m = memberLedger(ledger, 'r')
    expect(m.paid).toEqual([])
    expect(m.theyOwe.map((d) => [d.toId, d.amountPaise])).toEqual([['h', 30000]])
    expect(m.statement.at(-1)!.balancePaise).toBe(-30000)
  })

  it('totals: ₹900 approved in 1 expense, nothing pending, balances add up to zero', () => {
    expect(ledgerTotals(ledger)).toEqual({
      approvedPaise: 90000,
      approvedCount: 1,
      refundedPaise: 0,
      pendingPaise: 0,
      pendingCount: 0,
      settledPaise: 0,
      pendingPaymentsPaise: 0,
      pendingPaymentsCount: 0,
      balancesPaise: 0,
    })
  })
})

describe('pending expenses', () => {
  const books = new Books([HARI, RAHUL, PRIYA]).add(dinner()).add(expense('cab', 'Cab', 60000, 'r', [share('r', 30000), share('p', 30000)], { status: 'pending' }))

  it('are listed but not posted, and change no balance', () => {
    const ledger = books.ledger
    expect(ledger.entries).toHaveLength(1)
    expect(entryInForce(ledger, 'cab')).toBeNull()
    expect(positions(ledger).get('r')!.balancePaise).toBe(-30000)
    expect(ledgerTotals(ledger)).toMatchObject({ approvedPaise: 90000, pendingPaise: 60000, pendingCount: 1 })
    expect(debts(ledger).some((d) => d.toId === 'r')).toBe(false)
  })

  it('count once approved', () => {
    const ledger = new Books(books.members).add(dinner()).add(expense('cab', 'Cab', 60000, 'r', [share('r', 30000), share('p', 30000)], { status: 'pending' })).change('cab', { status: 'approved' }).ledger
    expect(positions(ledger).get('r')!.balancePaise).toBe(0)
    expect(positions(ledger).get('p')!.balancePaise).toBe(-60000)
  })
})

describe('corrections', () => {
  const books = new Books([HARI, RAHUL, PRIYA]).add(dinner()).change('dinner', { participants: [share('h', 30000), share('r', 20000), share('p', 40000)], splitType: 'UNEQUAL' })
  const ledger = books.ledger

  it('reverse the old entry and post the expense again; the original stays in the books', () => {
    expect(expenseHistory(ledger, 'dinner').map((e) => [e.id, e.kind, e.reversesEntryId])).toEqual([
      [1, 'expense', null],
      [2, 'reversal', 1],
      [3, 'expense', null],
    ])
    expect(entryInForce(ledger, 'dinner')!.id).toBe(3)
    expect(ledgerTotals(ledger)).toMatchObject({ approvedPaise: 90000, approvedCount: 1, balancesPaise: 0 })
  })

  it("show up in each statement: Rahul's balance goes −₹300, back to ₹0, then −₹200", () => {
    const m = memberLedger(ledger, 'r')
    expect(m.statement.map((l) => [l.entry.kind, l.amountPaise, l.balancePaise, l.repost])).toEqual([
      ['expense', -30000, -30000, false],
      ['reversal', 30000, 0, false],
      ['expense', -20000, -20000, true],
    ])
    expect(m.position.balancePaise).toBe(-20000)
    // Shares and payments list each expense once, as it now stands.
    expect(m.shares.map((s) => s.sharePaise)).toEqual([20000])
  })

  it('debts follow the expense as it stands', () => {
    expect(debts(ledger).map((d) => [d.fromId, d.toId, d.amountPaise])).toEqual([
      ['p', 'h', 40000],
      ['r', 'h', 20000],
    ])
  })

  it('setting an approved expense back to pending reverses it', () => {
    const l = new Books([HARI, RAHUL, PRIYA]).add(dinner()).change('dinner', { status: 'pending' }).ledger
    expect(entriesInForce(l)).toEqual([])
    expect([...positions(l).values()].every((p) => p.balancePaise === 0 && p.paidPaise === 0 && p.sharePaise === 0)).toBe(true)
    expect(ledgerTotals(l)).toMatchObject({ approvedPaise: 0, approvedCount: 0, pendingCount: 1 })
  })
})

describe('debts between two people', () => {
  it('are netted: what each owes the other cancels out', () => {
    const ledger = new Books([HARI, RAHUL])
      .add(expense('a', 'Lunch', 10000, 'h', [share('h', 5000), share('r', 5000)]))
      .add(expense('b', 'Tickets', 4000, 'r', [share('h', 2000), share('r', 2000)]))
      .ledger
    const [debt, ...rest] = debts(ledger)
    expect(rest).toEqual([])
    expect(debt).toMatchObject({ fromId: 'r', toId: 'h', amountPaise: 3000 })
    expect(debt!.sources.map((s) => [s.title, s.amountPaise])).toEqual([
      ['Lunch', 5000],
      ['Tickets', -2000],
    ])
  })

  it('that cancel out completely leave no debt', () => {
    const ledger = new Books([HARI, RAHUL])
      .add(expense('a', 'Lunch', 10000, 'h', [share('h', 5000), share('r', 5000)]))
      .add(expense('b', 'Dinner', 10000, 'r', [share('h', 5000), share('r', 5000)]))
      .ledger
    expect(debts(ledger)).toEqual([])
  })

  it("aren't passed on: Rahul owes Hari and Priya owes Rahul, separately", () => {
    const ledger = new Books([HARI, RAHUL, PRIYA])
      .add(expense('a', 'Lunch', 10000, 'h', [share('r', 10000)]))
      .add(expense('b', 'Tea', 4000, 'r', [share('p', 4000)]))
      .ledger
    expect(debts(ledger).map((d) => [d.fromId, d.toId, d.amountPaise])).toEqual([
      ['r', 'h', 10000],
      ['p', 'r', 4000],
    ])
  })
})

/* ---------- Who owes whom: balances and the settlement plan ---------- */

describe('groupBalances', () => {
  it('the ₹900 dinner: Rahul and Priya owe ₹300 each, Hari is owed ₹600, and each pays Hari', () => {
    const ledger = new Books([HARI, RAHUL, PRIYA]).add(dinner()).ledger
    expect(groupBalances(ledger)).toEqual({
      owing: [
        { memberId: 'r', amountPaise: 30000 },
        { memberId: 'p', amountPaise: 30000 },
      ],
      owed: [{ memberId: 'h', amountPaise: 60000 }],
      settled: [],
      outstandingPaise: 60000,
      // Equal amounts: the lower member id first.
      plan: [
        { fromId: 'p', toId: 'h', amountPaise: 30000 },
        { fromId: 'r', toId: 'h', amountPaise: 30000 },
      ],
    })
  })

  it('the spec example: Rahul owes ₹500 and Priya ₹300, Hari is owed ₹800', () => {
    const ledger = new Books([HARI, RAHUL, PRIYA]).add(expense('x', 'Concert', 80000, 'h', [share('r', 50000), share('p', 30000)], { splitType: 'UNEQUAL' })).ledger
    const b = groupBalances(ledger)
    expect(b.owing).toEqual([
      { memberId: 'r', amountPaise: 50000 },
      { memberId: 'p', amountPaise: 30000 },
    ])
    expect(b.owed).toEqual([{ memberId: 'h', amountPaise: 80000 }])
    expect(b.plan).toEqual([
      { fromId: 'r', toId: 'h', amountPaise: 50000 },
      { fromId: 'p', toId: 'h', amountPaise: 30000 },
    ])
  })

  // Hari pays ₹900 for dinner for three; Rahul pays ₹600 for a cab for Rahul and Priya.
  const chain = () =>
    new Books([HARI, RAHUL, PRIYA]).add(dinner()).add(expense('cab', 'Cab', 60000, 'r', [share('r', 30000), share('p', 30000)], { expenseDate: '2026-12-02' }))

  it('simplifies a chain: three debts person to person, one payment in the plan', () => {
    const ledger = chain().ledger
    expect(debts(ledger).map((d) => [d.fromId, d.toId, d.amountPaise])).toEqual([
      ['p', 'h', 30000],
      ['p', 'r', 30000],
      ['r', 'h', 30000],
    ])
    const b = groupBalances(ledger)
    expect(b.settled).toEqual(['r'])
    expect(b.plan).toEqual([{ fromId: 'p', toId: 'h', amountPaise: 60000 }])
    expect(b.outstandingPaise).toBe(60000)
  })

  it('once the plan is paid, everyone is settled, even though pairs are left uneven', () => {
    const ledger = chain().pay('p', 'h', 60000).ledger
    const b = groupBalances(ledger)
    expect(b).toMatchObject({ owing: [], owed: [], outstandingPaise: 0, plan: [] })
    expect(b.settled.sort()).toEqual(['h', 'p', 'r'])
    // Pair by pair, Priya's payment to Hari covered what she owed Rahul and what Rahul owed Hari.
    expect(debts(ledger).map((d) => [d.fromId, d.toId, d.amountPaise])).toEqual([
      ['h', 'p', 30000],
      ['p', 'r', 30000],
      ['r', 'h', 30000],
    ])
  })

  it('a partial payment leaves the rest in the plan', () => {
    const b = groupBalances(chain().pay('p', 'h', 20000).ledger)
    expect(b.plan).toEqual([{ fromId: 'p', toId: 'h', amountPaise: 40000 }])
  })

  it('nothing posted: everyone settled, no plan', () => {
    const b = groupBalances(new Books([HARI, RAHUL]).ledger)
    expect(b).toEqual({ owing: [], owed: [], settled: ['h', 'r'], outstandingPaise: 0, plan: [] })
  })

  it("a member's part of the plan", () => {
    const ledger = new Books([HARI, RAHUL, PRIYA]).add(dinner()).ledger
    expect(memberLedger(ledger, 'h')).toMatchObject({
      toPay: [],
      toReceive: [
        { fromId: 'p', toId: 'h', amountPaise: 30000 },
        { fromId: 'r', toId: 'h', amountPaise: 30000 },
      ],
      toPayPaise: 0,
      toReceivePaise: 60000,
    })
    expect(memberLedger(ledger, 'r')).toMatchObject({ toPay: [{ fromId: 'r', toId: 'h', amountPaise: 30000 }], toPayPaise: 30000, toReceivePaise: 0 })
  })

  it('pendingPayments: only payments waiting to be confirmed, between those two, that way round', () => {
    const base = { note: null, recordedBy: null, recordedByName: null, createdAt: '', resolvedAt: null, resolvedBy: null, resolvedByName: null, method: 'manual' as const, roundTransferId: null, roundId: null, date: '2026-12-08' }
    const settlements = [
      { ...base, id: 's1', fromId: 'r', toId: 'h', amountPaise: 100, status: 'pending' as const },
      { ...base, id: 's2', fromId: 'r', toId: 'h', amountPaise: 200, status: 'confirmed' as const },
      { ...base, id: 's3', fromId: 'h', toId: 'r', amountPaise: 300, status: 'pending' as const },
      { ...base, id: 's4', fromId: 'r', toId: 'p', amountPaise: 400, status: 'pending' as const },
    ]
    expect(pendingPayments({ settlements }, 'r', 'h').map((s) => s.id)).toEqual(['s1'])
  })
})

/* ---------- Every balance adds up ---------- */

const ids = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5']

type ExpenseSpec = { payer: number; who: number[]; total: number; weights: number[]; pending: boolean }
const expenseSpec = fc
  .record({
    payer: fc.integer({ min: 0, max: ids.length - 1 }),
    who: fc.uniqueArray(fc.integer({ min: 0, max: ids.length - 1 }), { minLength: 1, maxLength: ids.length }),
    total: fc.integer({ min: 1, max: 100_000_000 }),
    weights: fc.array(fc.integer({ min: 1, max: 50 }), { minLength: ids.length, maxLength: ids.length }),
    pending: fc.boolean(),
  })
  .map((s): ExpenseSpec => s)

function build(spec: ExpenseSpec, id: string, status?: 'approved' | 'pending'): LedgerExpense {
  const who = spec.who.map((i) => ids[i]!)
  const amounts = apportion(
    spec.total,
    who.map((participantId, i) => ({ participantId, weight: spec.weights[i]! })),
  )
  return expense(
    id,
    `Expense ${id}`,
    spec.total,
    ids[spec.payer]!,
    who.map((m, i) => share(m, amounts[i]!, { shareCount: spec.weights[i]! })),
    { splitType: 'SHARES', status: status ?? (spec.pending ? 'pending' : 'approved') },
  )
}

const booksArb = fc
  .record({
    added: fc.array(expenseSpec, { minLength: 0, maxLength: 12 }),
    // Corrections: which expense (by index) and what it becomes.
    changes: fc.array(fc.tuple(fc.nat(), expenseSpec), { maxLength: 8 }),
  })
  .map(({ added, changes }) => {
    const books = new Books(ids.map((id) => member(id, id)))
    added.forEach((spec, i) => books.add(build(spec, `e${i}`)))
    if (added.length > 0) {
      for (const [index, spec] of changes) {
        const id = `e${index % added.length}`
        const { participants, paidBy, totalPaise, status } = build(spec, id)
        books.change(id, { participants, paidBy, totalPaise, status })
      }
    }
    return books.ledger
  })

describe('balanced books (property)', () => {
  it('every entry adds up to zero, and so do all the balances', () => {
    fc.assert(
      fc.property(booksArb, (ledger) => {
        for (const entry of ledger.entries) expect(entry.postings.reduce((s, p) => s + p.amountPaise, 0)).toBe(0)
        expect([...positions(ledger).values()].reduce((s, p) => s + p.balancePaise, 0)).toBe(0)
        expect(ledgerTotals(ledger).balancesPaise).toBe(0)
      }),
    )
  })

  it('each balance is what they paid minus their shares, counting approved expenses only', () => {
    fc.assert(
      fc.property(booksArb, (ledger) => {
        const approved = ledger.expenses.filter((e) => e.status === 'approved')
        for (const [id, p] of positions(ledger)) {
          const paid = approved.filter((e) => e.paidBy === id).reduce((s, e) => s + e.totalPaise, 0)
          const shares = approved.flatMap((e) => e.participants.filter((x) => x.memberId === id)).reduce((s, x) => s + x.sharePaise, 0)
          expect(p).toEqual({ memberId: id, paidPaise: paid, sharePaise: shares, settledPaise: 0, balancePaise: paid - shares })
        }
        expect(ledgerTotals(ledger).approvedPaise).toBe(approved.reduce((s, e) => s + e.totalPaise, 0))
      }),
    )
  })

  it('what others owe someone minus what they owe is their balance; their statement ends there', () => {
    fc.assert(
      fc.property(booksArb, (ledger) => {
        const all = debts(ledger)
        for (const d of all) {
          expect(d.amountPaise).toBeGreaterThan(0)
          expect(d.sources.reduce((s, x) => s + x.amountPaise, 0)).toBe(d.amountPaise)
        }
        for (const id of ids) {
          const m = memberLedger(ledger, id, all)
          expect(m.owedToThemPaise - m.theyOwePaise).toBe(m.position.balancePaise)
          expect(m.statement.at(-1)?.balancePaise ?? 0).toBe(m.position.balancePaise)
        }
      }),
    )
  })

  it('the settlement plan settles every balance; what each person pays or gets is their balance', () => {
    fc.assert(
      fc.property(booksArb, (ledger) => {
        const byMember = positions(ledger)
        const b = groupBalances(ledger, byMember)
        const left = new Map([...byMember].map(([id, p]) => [id, p.balancePaise]))
        for (const t of b.plan) {
          left.set(t.fromId, left.get(t.fromId)! + t.amountPaise)
          left.set(t.toId, left.get(t.toId)! - t.amountPaise)
        }
        expect([...left.values()].every((v) => v === 0)).toBe(true)
        expect(b.outstandingPaise).toBe(b.owed.reduce((s, o) => s + o.amountPaise, 0))
        expect(b.plan.reduce((s, t) => s + t.amountPaise, 0)).toBe(b.outstandingPaise)
        expect(b.owing.length + b.owed.length + b.settled.length).toBe(byMember.size)
        for (const id of ids) {
          const m = memberLedger(ledger, id, undefined, b.plan)
          expect(m.toReceivePaise - m.toPayPaise).toBe(m.position.balancePaise)
          expect(m.toPay.length === 0 || m.toReceive.length === 0).toBe(true)
        }
      }),
    )
  })

  it('every approved expense is in force exactly once, as it stands; pending ones not at all', () => {
    fc.assert(
      fc.property(booksArb, (ledger) => {
        for (const e of ledger.expenses) {
          const inForce = entriesInForce(ledger).filter((j) => j.expenseId === e.id)
          expect(inForce).toHaveLength(e.status === 'approved' ? 1 : 0)
        }
      }),
    )
  })
})

/* ---------- Explaining a calculation ---------- */

describe('explainExpense', () => {
  const at = (e: LedgerExpense) => explainExpense(e).people.map((p) => [p.memberId, p.sharePaise, p.basis, p.leftoverPaise])

  it('equal splits: the base share and who got the leftover paise', () => {
    const e = expense('x', 'Tea', 10000, 'h', [share('h', 3334), share('r', 3333), share('p', 3333)])
    expect(explainExpense(e)).toMatchObject({ method: 'Split equally', summary: '₹100 divided equally between 3 people.', leftoverPaise: 1 })
    expect(at(e)).toEqual([
      ['h', 3334, ['Equal share: ₹100 ÷ 3'], 1],
      ['r', 3333, ['Equal share: ₹100 ÷ 3'], 0],
      ['p', 3333, ['Equal share: ₹100 ÷ 3'], 0],
    ])
  })

  it('percentages', () => {
    const e = expense('x', 'Cab', 10001, 'r', [share('h', 5001, { percentageBasisPoints: 5000 }), share('r', 5000, { percentageBasisPoints: 5000 })], {
      splitType: 'PERCENTAGE',
    })
    expect(at(e)).toEqual([
      ['h', 5001, ['50% of ₹100.01'], 1],
      ['r', 5000, ['50% of ₹100.01'], 0],
    ])
  })

  it('shares', () => {
    const e = expense('x', 'Villa', 300000, 'h', [share('h', 200000, { shareCount: 2 }), share('r', 100000, { shareCount: 1 })], { splitType: 'SHARES' })
    expect(explainExpense(e).summary).toBe('₹3,000 divided in proportion to 3 shares.')
    expect(at(e)).toEqual([
      ['h', 200000, ['2 of 3 shares of ₹3,000'], 0],
      ['r', 100000, ['1 of 3 shares of ₹3,000'], 0],
    ])
  })

  it('exact amounts', () => {
    const e = expense('x', 'Gifts', 50000, 'h', [share('h', 20000), share('r', 30000)], { splitType: 'UNEQUAL' })
    expect(at(e)).toEqual([
      ['h', 20000, ['Exact amount entered: ₹200'], 0],
      ['r', 30000, ['Exact amount entered: ₹300'], 0],
    ])
  })

  it('Dutch: item by item, equal or by units', () => {
    const e = expense('x', 'Dinner', 100000, 'h', [share('h', 46667), share('r', 33333), share('p', 20000)], {
      splitType: 'DUTCH',
      items: [
        { name: 'Pasta', unitPricePaise: 40000, quantity: 1, amountPaise: 40000, split: 'equal', consumers: [{ memberId: 'h', units: null, sharePaise: 40000 }] },
        {
          name: 'Pizza',
          unitPricePaise: 20000,
          quantity: 1,
          amountPaise: 20000,
          split: 'equal',
          consumers: [
            { memberId: 'h', units: null, sharePaise: 6667 },
            { memberId: 'r', units: null, sharePaise: 6667 },
            { memberId: 'p', units: null, sharePaise: 6666 },
          ],
        },
        {
          name: 'Beer',
          unitPricePaise: 13333,
          quantity: 3,
          amountPaise: 39999,
          split: 'units',
          consumers: [
            { memberId: 'r', units: 2, sharePaise: 26666 },
            { memberId: 'p', units: 1, sharePaise: 13333 },
          ],
        },
      ],
    })
    // (The shares in this fixture needn't match the items exactly: the explanation only reads them.)
    const explained = explainExpense(e)
    expect(explained.summary).toBe('3 items adding up to ₹1,000, each shared by the people who had it.')
    expect(explained.people.find((p) => p.memberId === 'h')!.basis).toEqual(['Pasta: ₹400', 'Pizza: ₹200 ÷ 3 = ₹66.67 (incl. 1 paisa left over)'])
    expect(explained.people.find((p) => p.memberId === 'r')!.basis).toEqual(['Pizza: ₹200 ÷ 3 = ₹66.67 (incl. 1 paisa left over)', 'Beer: 2 × ₹133.33 = ₹266.66'])
    expect(explained.people.find((p) => p.memberId === 'p')!.basis).toEqual(['Pizza: ₹200 ÷ 3 = ₹66.66', 'Beer: 1 × ₹133.33 = ₹133.33'])
    expect(explained.leftoverPaise).toBe(2)
  })

  it('explains a receipt split item by item: each item, then each charge, as saved', () => {
    // Pizza ₹400 Hari · Burger ₹200 Rahul · Pasta ₹300 Priya · Cold Coffee (2) one each for Hari and Rahul;
    // GST in proportion, a discount in proportion, delivery equally.
    const e = expense('x', 'Spice Garden', 102750, 'h', [share('h', 46125), share('r', 27125), share('p', 29500)], {
      splitType: 'RECEIPT',
      bill: {
        items: [
          { name: 'Pizza', quantity: null, amountPaise: 40000, split: 'equal', shares: [{ memberId: 'h', weight: null, sharePaise: 40000 }] },
          { name: 'Burger', quantity: 1, amountPaise: 20000, split: 'equal', shares: [{ memberId: 'r', weight: null, sharePaise: 20000 }] },
          { name: 'Pasta', quantity: 1, amountPaise: 30000, split: 'equal', shares: [{ memberId: 'p', weight: null, sharePaise: 30000 }] },
          {
            name: 'Cold Coffee',
            quantity: 2,
            amountPaise: 15000,
            split: 'units',
            shares: [
              { memberId: 'h', weight: 1, sharePaise: 7500 },
              { memberId: 'r', weight: 1, sharePaise: 7500 },
            ],
          },
          { name: 'Water', quantity: 1, amountPaise: 0, split: null, shares: [] },
        ],
        charges: [
          { kind: 'tax', label: 'GST 5%', amountPaise: 5250, distribution: 'proportional', shares: [{ memberId: 'h', sharePaise: 2375 }, { memberId: 'r', sharePaise: 1375 }, { memberId: 'p', sharePaise: 1500 }] },
          { kind: 'service_charge', label: 'Service charge', amountPaise: 10500, distribution: 'proportional', shares: [{ memberId: 'h', sharePaise: 4750 }, { memberId: 'r', sharePaise: 2750 }, { memberId: 'p', sharePaise: 3000 }] },
          { kind: 'discount', label: 'Happy hour', amountPaise: -21000, distribution: 'proportional', shares: [{ memberId: 'h', sharePaise: -9500 }, { memberId: 'r', sharePaise: -5500 }, { memberId: 'p', sharePaise: -6000 }] },
          { kind: 'delivery_fee', label: 'Delivery fee', amountPaise: 3000, distribution: 'equal', shares: [{ memberId: 'h', sharePaise: 1000 }, { memberId: 'r', sharePaise: 1000 }, { memberId: 'p', sharePaise: 1000 }] },
        ],
      },
    })
    const explained = explainExpense(e)
    expect(explained.method).toBe('Split by receipt items')
    expect(explained.summary).toBe(
      '5 items and 4 charges from a receipt, adding up to ₹1,027.50. Each item is shared by the people who had it; taxes, charges and discounts in proportion to what each had, unless split equally.',
    )
    expect(explained.leftoverPaise).toBe(0)
    expect(explained.people.find((p) => p.memberId === 'h')!.basis).toEqual([
      'Pizza: ₹400',
      'Cold Coffee (1 of 2): ₹75',
      'GST 5% (in proportion): ₹23.75',
      'Service charge (in proportion): ₹47.50',
      'Happy hour (in proportion): −₹95',
      'Delivery fee (split equally): ₹10',
    ])
    expect(explained.people.find((p) => p.memberId === 'p')!.basis[0]).toBe('Pasta: ₹300')
  })

  it('explains items shared equally and by weight, and skips a part of nothing', () => {
    const e = expense('x', 'Lunch', 10000, 'h', [share('h', 6667), share('r', 3333)], {
      splitType: 'RECEIPT',
      bill: {
        items: [
          { name: 'Thali', quantity: null, amountPaise: 6000, split: 'equal', shares: [{ memberId: 'h', weight: null, sharePaise: 3000 }, { memberId: 'r', weight: null, sharePaise: 3000 }] },
          { name: 'Cake', quantity: 0.5, amountPaise: 4000, split: 'weights', shares: [{ memberId: 'h', weight: 3, sharePaise: 3667 }, { memberId: 'r', weight: 1, sharePaise: 333 }] },
        ],
        charges: [{ kind: 'round_off', label: 'Round-off', amountPaise: 0, distribution: 'proportional', shares: [{ memberId: 'h', sharePaise: 0 }, { memberId: 'r', sharePaise: 0 }] }],
      },
    })
    expect(explainExpense(e).people.map((p) => p.basis)).toEqual([
      ['Thali (₹60 ÷ 2): ₹30', 'Cake (3 of 4 parts): ₹36.67'],
      ['Thali (₹60 ÷ 2): ₹30', 'Cake (1 of 4 parts): ₹3.33'],
    ])
  })

  it('still names a receipt split whose bill it was not sent', () => {
    const e = expense('x', 'Old', 5000, 'h', [share('h', 5000)], { splitType: 'RECEIPT' })
    expect(explainExpense(e)).toMatchObject({ method: 'Split by receipt items', summary: 'A receipt of ₹50, split item by item.' })
    expect(explainExpense(e).people[0]!.basis).toEqual([])
  })

  it("doesn't claim a calculation a share doesn't fit", () => {
    const e = expense('x', 'Odd', 10000, 'h', [share('h', 9000), share('r', 1000)])
    expect(at(e)).toEqual([
      ['h', 9000, [], 0],
      ['r', 1000, [], 0],
    ])
  })

  it('the leftover paise it reports are exactly what rounding left (property)', () => {
    const methods: SplitMethod[] = ['SPLIT', 'PERCENTAGE', 'SHARES']
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 100_000_000 }),
        fc.array(fc.integer({ min: 1, max: 5000 }), { minLength: 1, maxLength: 8 }),
        fc.constantFrom(...methods),
        (total, rawWeights, method) => {
          const weights = method === 'SPLIT' ? rawWeights.map(() => 1) : rawWeights
          const people = weights.map((_, i) => `m${i}`)
          const amounts = apportion(
            total,
            people.map((participantId, i) => ({ participantId, weight: weights[i]! })),
          )
          const e = expense(
            'x',
            'X',
            total,
            'm0',
            people.map((m, i) =>
              share(m, amounts[i]!, method === 'PERCENTAGE' ? { percentageBasisPoints: weights[i]! } : method === 'SHARES' ? { shareCount: weights[i]! } : {}),
            ),
            { splitType: method },
          )
          const explained = explainExpense(e)
          const totalWeight = weights.reduce((s, w) => s + w, 0)
          const bases = weights.map((w) => Math.floor((total * w) / totalWeight))
          expect(explained.leftoverPaise).toBe(total - bases.reduce((s, b) => s + b, 0))
          for (const line of explained.people) expect(line.basis).toHaveLength(1)
        },
      ),
    )
  })
})

/* ---------- Reading and names ---------- */

const raw = {
  members: [{ member_id: 'h', user_id: 'u-h', name: 'Hari', avatar_emoji: '🦊', avatar_url: null, status: 'active' }],
  expenses: [
    {
      id: 'e1',
      title: 'Dinner',
      description: null,
      category: 'not-a-category',
      expense_date: '2026-12-01',
      total_amount_paise: 90000,
      split_type: 'SPLIT',
      status: 'approved',
      paid_by: 'h',
      created_by: 'u-h',
      created_by_name: 'Hari',
      created_at: '2026-12-01T10:00:00Z',
      participants: [{ member_id: 'h', share_paise: 90000, percentage_basis_points: null, share_count: null }],
      items: [],
    },
  ],
  entries: [
    {
      id: 1,
      kind: 'expense',
      expense_id: 'e1',
      reverses_entry_id: null,
      description: 'Dinner',
      entry_date: '2026-12-01',
      posted_at: '2026-12-01T10:00:00Z',
      postings: [
        { member_id: 'h', kind: 'paid', amount_paise: 90000 },
        { member_id: 'h', kind: 'share', amount_paise: -90000 },
      ],
    },
  ],
}

describe('parseGroupLedger', () => {
  it('reads get_group_ledger, with unknown categories as other', () => {
    const ledger = parseGroupLedger(raw)
    expect(ledger.members[0]).toEqual({ memberId: 'h', userId: 'u-h', name: 'Hari', avatarEmoji: '🦊', avatarUrl: null, status: 'active' })
    expect(ledger.expenses[0]).toMatchObject({ id: 'e1', category: 'other', totalPaise: 90000, splitType: 'SPLIT', paidBy: 'h' })
    expect(ledger.entries[0]!.postings).toEqual([
      { memberId: 'h', kind: 'paid', amountPaise: 90000 },
      { memberId: 'h', kind: 'share', amountPaise: -90000 },
    ])
  })

  it("reads a receipt split's bill, and only that expense has one", () => {
    const withBill = structuredClone(raw) as typeof raw & { expenses: Record<string, unknown>[] }
    withBill.expenses.push({
      ...raw.expenses[0]!,
      id: 'e2',
      split_type: 'RECEIPT',
      bill: {
        items: [{ position: 1, name: 'Dosa', quantity: '2.500', amount_paise: 90000, split_method: 'equal', shares: [{ member_id: 'h', weight: null, share_paise: 90000 }] }],
        charges: [{ position: 1, kind: 'difference', label: 'Not itemised on the bill', amount_paise: -10, distribution: 'proportional', shares: [{ member_id: 'h', share_paise: -10 }] }],
      },
    })
    const ledger = parseGroupLedger(withBill)
    expect(ledger.expenses[0]!.bill).toBeNull()
    expect(ledger.expenses[1]).toMatchObject({
      splitType: 'RECEIPT',
      bill: {
        items: [{ name: 'Dosa', quantity: 2.5, amountPaise: 90000, split: 'equal', shares: [{ memberId: 'h', weight: null, sharePaise: 90000 }] }],
        charges: [{ kind: 'difference', label: 'Not itemised on the bill', amountPaise: -10, distribution: 'proportional', shares: [{ memberId: 'h', sharePaise: -10 }] }],
      },
    })
  })

  it('rejects amounts that aren\'t whole paise', () => {
    const bad = structuredClone(raw)
    bad.entries[0]!.postings[0]!.amount_paise = 900.5
    expect(() => parseGroupLedger(bad)).toThrow()
  })
})

describe('fetchGroupLedger', () => {
  const clientReturning = (result: { data: unknown; error: unknown }) => {
    const rpc = vi.fn(() => ({ abortSignal: () => Promise.resolve(result), then: (f: (r: unknown) => unknown) => Promise.resolve(result).then(f) }))
    return { client: { rpc } as unknown as PockyClient, rpc }
  }

  it('calls get_group_ledger and parses it', async () => {
    const { client, rpc } = clientReturning({ data: raw, error: null })
    const ledger = await fetchGroupLedger(client, 'g1')
    expect(rpc).toHaveBeenCalledWith('get_group_ledger', { p_group_id: 'g1' })
    expect(ledger!.entries).toHaveLength(1)
  })

  it('is null for a group the user is not in', async () => {
    const { client } = clientReturning({ data: null, error: null })
    expect(await fetchGroupLedger(client, 'g1')).toBeNull()
  })

  it('throws a readable error', async () => {
    const { client } = clientReturning({ data: null, error: { code: 'PGRST301', message: 'JWT expired' } })
    await expect(fetchGroupLedger(client, 'g1')).rejects.toThrow(/sign/i)
  })
})

describe('names and amounts', () => {
  it('names the viewer "You"', () => {
    expect(ledgerName(HARI, 'user-h')).toBe('You')
    expect(ledgerName(HARI, 'user-r')).toBe('Hari')
    expect(ledgerName(undefined, 'user-h')).toBe('Someone')
  })

  it("notes people who aren't current members", () => {
    expect(memberStatusNote(HARI)).toBeNull()
    expect(memberStatusNote({ ...HARI, status: 'left' })).toBe('left')
    expect(memberStatusNote({ status: 'pending', userId: null })).toBe('invited')
    expect(memberStatusNote({ status: 'removed', userId: null })).toBe('invitation closed')
  })

  it('formats signed amounts', () => {
    expect(formatSigned(60000)).toBe('+₹600')
    expect(formatSigned(-30000)).toBe('−₹300')
    expect(formatSigned(0)).toBe('₹0')
  })
})
