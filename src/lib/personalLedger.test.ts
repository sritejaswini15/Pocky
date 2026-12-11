import fc from 'fast-check'
import { describe, expect, it, vi } from 'vitest'
import type { ExpenseCategory } from './expenses'
import { debts, groupPlans, positions, type JournalEntry, type LedgerExpense, type LedgerMember, type LedgerRefund, type LedgerSettlement, type Posting } from './ledger'
import {
  activeFilterCount,
  fetchPersonalLedger,
  matches,
  mySettlementPlan,
  NO_FILTERS,
  openingBalance,
  filterOptions,
  parsePersonalLedger,
  personalCategoryTag,
  personalTransactions,
  showsRunningBalance,
  standing,
  totals,
  type PersonalBooks,
  type PersonalExpense,
  type PersonalGroup,
} from './personalLedger'
import type { PockyClient } from './supabase'
import { BUILT_IN_CATEGORIES, rawCategory } from '../../tests/support/personal-categories'

/* ---------- Books built the way the database posts them ---------- */

const ME = 'user-me'
type Ref = { group: string; member: string }

class Books {
  groups: PersonalGroup[] = []
  members: (LedgerMember & { groupId: string })[] = []
  entries: (JournalEntry & { groupId: string })[] = []
  expenses: (LedgerExpense & { groupId: string })[] = []
  refunds: (LedgerRefund & { groupId: string })[] = []
  settlements: (LedgerSettlement & { groupId: string })[] = []
  personalExpenses: PersonalExpense[] = []
  personalEntries: PersonalBooks['personalEntries'] = []
  personalCategories: PersonalBooks['personalCategories'] = [...BUILT_IN_CATEGORIES]
  private seq = 0
  private pseq = 0
  private clock = 0
  private at = () => new Date(Date.UTC(2026, 11, 1, 10, 0, this.clock++)).toISOString()

  group(id: string, name: string, people: string[]): Ref[] {
    this.groups.push({ groupId: id, memberId: `${id}:me`, membershipStatus: 'active', name, emoji: '🏖️', theme: 'peach', groupStatus: 'active' })
    return ['me', ...people].map((p) => {
      this.members.push({ groupId: id, memberId: `${id}:${p}`, userId: p === 'me' ? ME : `user-${p}`, name: p === 'me' ? 'Me' : p, avatarEmoji: null, avatarUrl: null, status: 'active' })
      return { group: id, member: `${id}:${p}` }
    })
  }
  private post(groupId: string, kind: JournalEntry['kind'], refs: { expenseId?: string; settlementId?: string; refundId?: string }, date: string, postings: Posting[], description = 'x') {
    const entry = {
      id: ++this.seq,
      groupId,
      kind,
      expenseId: refs.expenseId ?? null,
      settlementId: refs.settlementId ?? null,
      refundId: refs.refundId ?? null,
      reversesEntryId: null,
      description,
      entryDate: date,
      postedAt: this.at(),
      postings,
    }
    this.entries.push(entry)
    return entry
  }
  reverse(entryId: number) {
    const e = this.entries.find((x) => x.id === entryId)!
    this.entries.push({ ...e, id: ++this.seq, kind: 'reversal', reversesEntryId: e.id, postedAt: this.at(), postings: e.postings.map((p) => ({ ...p, amountPaise: -p.amountPaise })) })
  }
  expense(
    id: string,
    title: string,
    groupId: string,
    paidBy: string,
    shares: [string, number][],
    { date = '2026-12-05', category = 'food' as ExpenseCategory, status = 'approved' as 'approved' | 'pending' } = {},
  ) {
    const total = shares.reduce((s, [, x]) => s + x, 0)
    this.expenses.push({
      id,
      groupId,
      title,
      description: null,
      category,
      expenseDate: date,
      totalPaise: total,
      splitType: 'SPLIT',
      status,
      paidBy,
      createdBy: null,
      createdByName: null,
      createdAt: this.at(),
      participants: shares.map(([memberId, sharePaise]) => ({ memberId, sharePaise, percentageBasisPoints: null, shareCount: null })),
      items: [],
    })
    if (status === 'approved') {
      return this.post(groupId, 'expense', { expenseId: id }, date, [
        { memberId: paidBy, kind: 'paid', amountPaise: total },
        ...shares.map(([memberId, s]) => ({ memberId, kind: 'share' as const, amountPaise: -s })),
      ], title)
    }
    return null
  }
  settlement(id: string, groupId: string, from: string, to: string, amount: number, { date = '2026-12-07', status = 'confirmed' as LedgerSettlement['status'] } = {}) {
    this.settlements.push({ id, groupId, fromId: from, toId: to, amountPaise: amount, date, note: null, status, recordedBy: null, recordedByName: null, createdAt: this.at(), resolvedAt: null, resolvedBy: null, resolvedByName: null, method: 'manual' as const, roundTransferId: null, roundId: null })
    if (status === 'confirmed') {
      this.post(groupId, 'settlement', { settlementId: id }, date, [
        { memberId: from, kind: 'payment_sent', amountPaise: amount },
        { memberId: to, kind: 'payment_received', amountPaise: -amount },
      ], 'Payment')
    }
  }
  refund(id: string, groupId: string, expenseId: string, receivedBy: string, parts: [string, number][], { date = '2026-12-06' } = {}) {
    const amount = parts.reduce((s, [, x]) => s + x, 0)
    this.refunds.push({ id, groupId, expenseId, receivedBy, amountPaise: amount, date, note: null, recordedBy: null, recordedByName: null, createdAt: this.at(), shares: parts.map(([memberId, amountPaise]) => ({ memberId, amountPaise })) })
    this.post(groupId, 'refund', { expenseId, refundId: id }, date, [
      { memberId: receivedBy, kind: 'refund_received', amountPaise: -amount },
      ...parts.map(([memberId, x]) => ({ memberId, kind: 'refund_share' as const, amountPaise: x })),
    ], 'Refund: x')
  }
  personal(id: string, title: string, amount: number, { date = '2026-12-04', category = 'shopping' } = {}) {
    this.personalExpenses.push({
      id,
      title,
      description: null,
      category,
      merchant: null,
      paymentMethod: 'upi',
      amountPaise: amount,
      date,
      status: 'recorded',
      version: 1,
      receiptId: null,
      createdAt: this.at(),
      updatedAt: this.at(),
      deletedAt: null,
    })
    this.postPersonal(id, title, amount, date)
  }
  private postPersonal(id: string, title: string, amount: number, date: string) {
    this.personalEntries.push({ id: ++this.pseq, kind: 'expense', personalExpenseId: id, reversesEntryId: null, description: title, entryDate: date, postedAt: this.at(), postings: [{ account: 'spending', amountPaise: amount }, { account: 'wallet', amountPaise: -amount }] })
  }
  private reversePersonal(id: string) {
    const current = [...this.personalEntries].reverse().find((e) => e.personalExpenseId === id && e.kind === 'expense')!
    this.personalEntries.push({ ...current, id: ++this.pseq, kind: 'reversal', reversesEntryId: current.id, postedAt: this.at(), postings: current.postings.map((p) => ({ ...p, amountPaise: -p.amountPaise })) })
  }
  editPersonal(id: string, amount: number) {
    const e = this.personalExpenses.find((x) => x.id === id)!
    this.reversePersonal(id)
    e.amountPaise = amount
    this.postPersonal(id, e.title, amount, e.date)
  }
  deletePersonal(id: string) {
    const e = this.personalExpenses.find((x) => x.id === id)!
    this.reversePersonal(id)
    e.status = 'deleted'
  }
  get books(): PersonalBooks {
    return this
  }
}

const shape = (t: ReturnType<typeof personalTransactions>['confirmed'][number]) => [t.title, t.type, t.direction, t.amountPaise, t.spendingPaise, t.balancePaise, t.cashPaise]

/* ---------- Hari's month ---------- */

function month() {
  const b = new Books()
  const [me, rahul, priya] = b.group('goa', 'Goa Trip', ['rahul', 'priya'])
  b.personal('books', 'Books', 45000)
  b.expense('dinner', 'Dinner', 'goa', me!.member, [
    [me!.member, 30000],
    [rahul!.member, 30000],
    [priya!.member, 30000],
  ])
  b.expense('tea', 'Tea', 'goa', priya!.member, [
    [me!.member, 5000],
    [priya!.member, 5000],
  ], { date: '2026-12-06' })
  b.refund('back', 'goa', 'dinner', me!.member, [
    [me!.member, 10000],
    [rahul!.member, 10000],
    [priya!.member, 10000],
  ])
  b.settlement('s1', 'goa', rahul!.member, me!.member, 20000)
  b.settlement('s2', 'goa', priya!.member, me!.member, 15000, { date: '2026-12-08', status: 'pending' })
  b.expense('cab', 'Cab', 'goa', rahul!.member, [
    [me!.member, 10000],
    [rahul!.member, 10000],
  ], { date: '2026-12-08', status: 'pending', category: 'travel' })
  return { b, me: me!, rahul: rahul!, priya: priya! }
}

describe('personalTransactions', () => {
  it('turns each entry into one transaction from your side: what you spent, your balance with others, your cash', () => {
    const { b } = month()
    const { confirmed } = personalTransactions(b.books, ME)
    expect(confirmed.map(shape)).toEqual([
      ['Me paid you', 'settlement_received', 'received', 20000, 0, -20000, 20000],
      ['Refund: Dinner', 'refund', 'received', 30000, -10000, -20000, 30000],
      ['Tea', 'group_share', 'owe', 5000, 5000, -5000, 0],
      ['Dinner', 'paid_for_others', 'paid', 90000, 30000, 60000, -90000],
      ['Books', 'personal_expense', 'paid', 45000, 45000, 0, -45000],
    ].map((row, i) => (i === 0 ? ['rahul paid you', ...row.slice(1)] : row)))
    expect(confirmed.find((t) => t.title === 'Dinner')!.components).toEqual([
      { type: 'group_share', amountPaise: 30000 },
      { type: 'paid_for_others', amountPaise: 60000 },
    ])
    expect(confirmed.map((t) => t.runningBalancePaise)).toEqual([15000, 35000, 55000, 60000, 0])
    expect(confirmed.map((t) => t.scope)).toEqual(['group', 'group', 'group', 'group', 'personal'])
  })

  it('keeps pending items apart, as they would count, in no balance', () => {
    const { b } = month()
    const { pending, confirmed } = personalTransactions(b.books, ME)
    expect(pending.map((t) => [t.title, t.type, t.direction, t.amountPaise, t.balancePaise, t.note])).toEqual([
      ['Cab', 'group_share', 'owe', 10000, -10000, 'Waiting for approval: not in any balance yet'],
      ['priya paid you', 'settlement_received', 'received', 15000, -15000, 'Waiting for you to confirm: not in any balance yet'],
    ])
    expect(pending.every((t) => t.status === 'pending' && t.runningBalancePaise === null)).toBe(true)
    expect(standing(b.books).balancePaise).toBe(confirmed[0]!.runningBalancePaise)
  })

  it('shows corrections as adjustments: an edited personal expense, a deleted one, and a reversed group entry', () => {
    const { b } = month()
    b.editPersonal('books', 40000)
    b.personal('coffee', 'Coffee', 12000)
    b.deletePersonal('coffee')
    b.reverse(b.entries.find((e) => e.description === 'Tea')!.id)
    const { confirmed } = personalTransactions(b.books, ME)
    const corrections = confirmed.filter((t) => t.correction)
    expect(corrections.map((t) => [t.title, t.type, t.correction, t.spendingPaise, t.note])).toEqual([
      ['Tea', 'adjustment', 'reversal', -5000, 'Entry #2 undone: the expense is no longer approved'],
      ['Coffee', 'adjustment', 'reversal', -12000, 'Entry #4 undone: the expense was deleted'],
      ['Books', 'personal_expense', 'repost', 40000, 'Posted again, as changed'],
      ['Books', 'adjustment', 'reversal', -45000, 'Entry #1 undone: the expense was changed'],
    ])
    expect(totals(confirmed).spentPaise).toBe(40000 + 30000 - 10000)
    expect(totals(confirmed).byType.adjustment).toBe(45000 + 12000 + 5000)
  })

  it('orders a reversal and the entry posted in its place by entry number when they share a posting time', () => {
    const b = new Books()
    const [me, rahul] = b.group('g', 'G', ['rahul'])
    const first = b.expense('e', 'Lunch', 'g', me!.member, [[me!.member, 100], [rahul!.member, 100]])!
    b.reverse(first.id)
    b.expense('e', 'Lunch', 'g', me!.member, [[me!.member, 100], [rahul!.member, 300]])
    // The database posts both in one transaction: the same time, and ids 9 and 10 sort as text the wrong way.
    for (const e of b.entries.slice(1)) e.postedAt = b.entries[0]!.postedAt
    for (const [i, e] of b.entries.entries()) e.id = [8, 9, 10][i]!
    b.entries[1]!.reversesEntryId = 8
    const { confirmed } = personalTransactions(b.books, ME)
    expect(confirmed.map((t) => [t.entryId, t.runningBalancePaise])).toEqual([
      [10, 300],
      [9, 0],
      [8, 100],
    ])
  })
})

/** Each group's plan from these books' balances (as list_my_group_balances gives them: everyone's, non-zero). */
function plansOf(b: Books) {
  const p = positions({ members: b.members, entries: b.entries })
  return groupPlans(b.members.map((m) => ({ ...m, balancePaise: p.get(m.memberId)?.balancePaise ?? 0 })).filter((m) => m.balancePaise !== 0))
}

describe('where you stand', () => {
  it('adds up your postings in each group, and your part in its settlement plan', () => {
    const { b, rahul, priya } = month()
    const s = standing(b.books)
    expect(s).toMatchObject({ balancePaise: 15000, youOwePaise: 0, owedToYouPaise: 15000 })
    const plan = mySettlementPlan(b.books, plansOf(b))
    expect(plan.map(({ group, transfer }) => [group.groupId, transfer.fromId, transfer.toId, transfer.amountPaise])).toEqual([['goa', priya.member, 'goa:me', 15000]])
    // Rahul: his ₹300 share − his ₹100 of the refund (Hari got it) − ₹200 he paid = ₹0.
    expect(plan.some(({ transfer }) => transfer.fromId === rahul.member)).toBe(false)
  })

  it("leaves out other people's payments, and groups without a plan", () => {
    const { b } = month()
    const plans = [
      { groupId: 'goa', members: [], plan: [{ fromId: 'x', toId: 'y', amountPaise: 100 }, { fromId: 'goa:me', toId: 'y', amountPaise: 50 }] },
      { groupId: 'elsewhere', members: [], plan: [{ fromId: 'goa:me', toId: 'z', amountPaise: 70 }] },
    ]
    expect(mySettlementPlan(b.books, plans).map(({ transfer }) => transfer.amountPaise)).toEqual([50])
    expect(mySettlementPlan(b.books, [])).toEqual([])
  })
})

describe('filters', () => {
  const { b } = month()
  const { confirmed, pending } = personalTransactions(b.books, ME)
  const titles = (f: Partial<typeof NO_FILTERS>) => [...confirmed, ...pending].filter((t) => matches(t, { ...NO_FILTERS, ...f })).map((t) => t.title)

  it('by date, personal or group, category, group, type and status', () => {
    expect(titles({ from: '2026-12-06', to: '2026-12-07' })).toEqual(['rahul paid you', 'Refund: Dinner', 'Tea'])
    expect(titles({ scope: 'personal' })).toEqual(['Books'])
    expect(titles({ scope: 'group', status: 'pending' })).toEqual(['Cab', 'priya paid you'])
    expect(titles({ category: 'travel' })).toEqual(['Cab'])
    expect(titles({ groupId: 'goa', category: 'food', status: 'confirmed' })).toEqual(['Refund: Dinner', 'Tea', 'Dinner'])
    expect(titles({ type: 'group_share' })).toEqual(['Tea', 'Dinner', 'Cab'])
    expect(titles({ type: 'paid_for_others' })).toEqual(['Dinner'])
    expect(titles({ type: 'settlement_received' })).toEqual(['rahul paid you', 'priya paid you'])
    expect(titles({ groupId: 'nowhere' })).toEqual([])
  })

  it('by a personal category too (built in or yours), with one choice per category in the menu', () => {
    const b = new Books()
    const [me, rahul] = b.group('goa', 'Goa Trip', ['rahul'])
    b.personalCategories.push({ id: 'c-pets', name: 'Pet care', emoji: '🐶', builtIn: false, archived: false })
    b.personal('lunch', 'Lunch', 30000, { category: 'food' })
    b.personal('vet', 'Vet', 90000, { category: 'c-pets' })
    b.expense('dinner', 'Dinner', 'goa', me!.member, [[me!.member, 100], [rahul!.member, 100]])
    const { confirmed } = personalTransactions(b.books, ME)
    const pick = (category: string) => confirmed.filter((t) => matches(t, { ...NO_FILTERS, category })).map((t) => t.title)
    expect(pick('food')).toEqual(['Dinner', 'Lunch'])
    expect(pick('c-pets')).toEqual(['Vet'])
    expect(confirmed.find((t) => t.title === 'Vet')!.category).toEqual({ key: 'c-pets', label: 'Pet care', emoji: '🐶' })
    expect(filterOptions(b.books).categories).toEqual([
      { key: 'food', label: 'Food', emoji: '🍜' },
      { key: 'c-pets', label: 'Pet care', emoji: '🐶' },
    ])
  })

  it('counts what is set, and shows the running balance only over unbroken runs', () => {
    expect(activeFilterCount(NO_FILTERS)).toBe(0)
    expect(activeFilterCount({ ...NO_FILTERS, from: '2026-12-01', to: '2026-12-31', type: 'refund' })).toBe(2)
    expect(showsRunningBalance(NO_FILTERS)).toBe(true)
    expect(showsRunningBalance({ ...NO_FILTERS, from: '2026-12-06' })).toBe(true)
    expect(showsRunningBalance({ ...NO_FILTERS, type: 'refund' })).toBe(false)
    expect(showsRunningBalance({ ...NO_FILTERS, scope: 'personal' })).toBe(false)
    expect(openingBalance(confirmed, '2026-12-06')).toBe(60000)
    expect(openingBalance(confirmed, '')).toBe(0)
  })

  it('totals what is shown, by type', () => {
    expect(totals(confirmed)).toEqual({
      count: 5,
      spentPaise: 45000 + 30000 + 5000 - 10000,
      // Kept apart: your own spending, and your part of the group's.
      personalSpentPaise: 45000,
      groupSpentPaise: 30000 + 5000 - 10000,
      balancePaise: 15000,
      byType: { personal_expense: 45000, group_share: 35000, paid_for_others: 60000, settlement_paid: 0, settlement_received: 20000, refund: 30000, adjustment: 0 },
    })
  })
})

/* ---------- Properties ---------- */

type Event =
  | { kind: 'expense'; payer: number; who: number[]; amounts: number[] }
  | { kind: 'payment'; from: number; to: number; amount: number }
  | { kind: 'refund'; expense: number; receiver: number; fraction: number }
  | { kind: 'personal'; amount: number }
  | { kind: 'undo'; index: number }

const people = ['me', 'a', 'b', 'c']
const event: fc.Arbitrary<Event> = fc.oneof(
  fc.record({ kind: fc.constant('expense' as const), payer: fc.nat(3), who: fc.uniqueArray(fc.nat(3), { minLength: 1, maxLength: 4 }), amounts: fc.array(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 4, maxLength: 4 }) }),
  fc.record({ kind: fc.constant('payment' as const), from: fc.nat(3), to: fc.nat(3), amount: fc.integer({ min: 1, max: 1_000_000 }) }),
  fc.record({ kind: fc.constant('refund' as const), expense: fc.nat(20), receiver: fc.nat(3), fraction: fc.integer({ min: 1, max: 100 }) }),
  fc.record({ kind: fc.constant('personal' as const), amount: fc.integer({ min: 1, max: 1_000_000 }) }),
  fc.record({ kind: fc.constant('undo' as const), index: fc.nat(40) }),
)

function play(events: Event[]): Books {
  const b = new Books()
  const refs = b.group('g', 'G', people.slice(1))
  const m = (i: number) => refs[i]!.member
  const expenseIds: string[] = []
  events.forEach((e, n) => {
    if (e.kind === 'expense') {
      const id = `e${n}`
      b.expense(id, `E${n}`, 'g', m(e.payer), e.who.map((w, i) => [m(w), e.amounts[i]!]))
      expenseIds.push(id)
    } else if (e.kind === 'payment' && e.from !== e.to) {
      b.settlement(`s${n}`, 'g', m(e.from), m(e.to), e.amount)
    } else if (e.kind === 'refund' && expenseIds.length) {
      const expense = b.expenses.find((x) => x.id === expenseIds[e.expense % expenseIds.length])!
      const parts = expense.participants
        .map((p): [string, number] => [p.memberId, Math.floor((p.sharePaise * e.fraction) / 1000)])
        .filter(([, x]) => x > 0)
      if (parts.length) b.refund(`r${n}`, 'g', expense.id, m(e.receiver), parts)
    } else if (e.kind === 'personal') {
      b.personal(`p${n}`, `P${n}`, e.amount)
    } else if (e.kind === 'undo') {
      const reversed = new Set(b.entries.map((x) => x.reversesEntryId))
      const live = b.entries.filter((x) => x.kind !== 'reversal' && !reversed.has(x.id))
      if (live.length) b.reverse(live[e.index % live.length]!.id)
    }
  })
  return b
}

describe('properties', () => {
  it('every transaction balances from your side (cash + spending + balance = 0), and the running balance ends at your balance', () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 30 }), (events) => {
        const b = play(events)
        const { confirmed } = personalTransactions(b.books, ME)
        const mine = b.entries.flatMap((e) => e.postings).filter((p) => p.memberId === 'g:me')
        const balance = mine.reduce((s, p) => s + p.amountPaise, 0)
        for (const t of confirmed) expect(t.cashPaise + t.spendingPaise + t.balancePaise).toBe(0)
        expect(standing(b.books).balancePaise).toBe(balance)
        expect(confirmed[0]?.runningBalancePaise ?? 0).toBe(balance)
        expect(totals(confirmed).balancePaise).toBe(balance)
        // What you spent: your shares less your refund parts, plus your personal expenses.
        const spent = mine.filter((p) => p.kind === 'share' || p.kind === 'refund_share').reduce((s, p) => s - p.amountPaise, 0) + b.personalEntries.reduce((s, e) => s + e.postings[0]!.amountPaise, 0)
        expect(totals(confirmed).spentPaise).toBe(spent)
        // Personal spending is only ever your personal expenses; the group part is only your shares.
        const personal = b.personalEntries.reduce((s, e) => s + e.postings[0]!.amountPaise, 0)
        expect(totals(confirmed).personalSpentPaise).toBe(personal)
        expect(totals(confirmed).groupSpentPaise).toBe(spent - personal)
        // Everything confirmed is in force or a correction; nothing pending is counted.
        expect(confirmed.length).toBe(b.entries.filter((e) => e.postings.some((p) => p.memberId === 'g:me')).length + b.personalEntries.length)
      }),
    )
  })

  it('who you owe and who owes you nets to your balance, and the group’s balances add up to zero', () => {
    fc.assert(
      fc.property(fc.array(event, { maxLength: 30 }), (events) => {
        const b = play(events)
        const net = mySettlementPlan(b.books, plansOf(b)).reduce((s, { transfer: t }) => s + (t.toId === 'g:me' ? t.amountPaise : -t.amountPaise), 0)
        expect(net).toBe(standing(b.books).balancePaise)
        const p = positions({ members: b.members, entries: b.entries })
        expect([...p.values()].reduce((s, x) => s + x.balancePaise, 0)).toBe(0)
        for (const x of p.values()) expect(x.balancePaise).toBe(x.paidPaise - x.sharePaise + x.settledPaise)
        // Every member's debts net to their balance too.
        const all = debts({ entries: b.entries, expenses: b.expenses })
        for (const [id, x] of p) {
          expect(all.reduce((s, d) => s + (d.toId === id ? d.amountPaise : d.fromId === id ? -d.amountPaise : 0), 0)).toBe(x.balancePaise)
        }
      }),
    )
  })
})

/* ---------- Reading ---------- */

describe('parsePersonalLedger and fetchPersonalLedger', () => {
  const raw = {
    groups: [{ group_id: 'g', member_id: 'm', membership_status: 'active', name: 'Goa', emoji: null, theme: 'peach', group_status: 'active' }],
    members: [{ group_id: 'g', member_id: 'm', user_id: 'u', name: 'Me', avatar_emoji: null, avatar_url: null, status: 'active' }],
    entries: [
      {
        group_id: 'g',
        id: 1,
        kind: 'settlement',
        expense_id: null,
        settlement_id: 's',
        refund_id: null,
        reverses_entry_id: null,
        description: 'Payment',
        entry_date: '2026-12-01',
        posted_at: '2026-12-01T10:00:00Z',
        postings: [
          { member_id: 'm', kind: 'payment_sent', amount_paise: 100 },
          { member_id: 'n', kind: 'payment_received', amount_paise: -100 },
        ],
      },
    ],
    expenses: [],
    refunds: [],
    settlements: [],
    personal_expenses: [
      {
        id: 'p',
        title: 'Books',
        description: null,
        category: 'nonsense',
        merchant: 'Sapna',
        payment_method: 'cheque',
        amount_paise: 100,
        expense_date: '2026-12-01',
        status: 'recorded',
        version: 2,
        receipt_id: null,
        created_at: 'x',
        updated_at: 'x',
        deleted_at: null,
      },
    ],
    personal_entries: [],
    personal_categories: [...BUILT_IN_CATEGORIES.map(rawCategory), { id: 'c1', name: 'Pets', emoji: '🐶', built_in: false, archived: true }],
  }

  it('reads every part; an unknown category shows as Other and an unknown payment method as not recorded', () => {
    const b = parsePersonalLedger(raw)
    expect(b.groups[0]).toMatchObject({ groupId: 'g', memberId: 'm', membershipStatus: 'active' })
    expect(b.entries[0]).toMatchObject({ groupId: 'g', kind: 'settlement', settlementId: 's', postings: [{ kind: 'payment_sent', amountPaise: 100 }, { kind: 'payment_received' }] })
    expect(b.personalExpenses[0]).toMatchObject({ category: 'nonsense', merchant: 'Sapna', paymentMethod: null, version: 2, receiptId: null })
    expect(personalCategoryTag(b, 'nonsense')).toEqual({ key: 'other', label: 'Other', emoji: '🪙' })
    expect(personalCategoryTag(b, 'c1')).toEqual({ key: 'c1', label: 'Pets', emoji: '🐶' })
    expect(b.personalCategories.at(-1)).toEqual({ id: 'c1', name: 'Pets', emoji: '🐶', builtIn: false, archived: true })
    expect(() => parsePersonalLedger({ ...raw, entries: [{ ...raw.entries[0], postings: [{ member_id: 'm', kind: 'paid', amount_paise: 1.5 }] }] })).toThrow()
  })

  it('calls get_personal_ledger, and throws a readable error', async () => {
    const result = { data: raw, error: null as unknown }
    const rpc = vi.fn(() => ({ abortSignal: () => Promise.resolve(result), then: (f: (r: unknown) => unknown) => Promise.resolve(result).then(f) }))
    const client = { rpc } as unknown as PockyClient
    expect((await fetchPersonalLedger(client))!.groups).toHaveLength(1)
    expect(rpc).toHaveBeenCalledWith('get_personal_ledger')
    result.data = null as never
    expect(await fetchPersonalLedger(client)).toBeNull()
    result.error = { code: 'PGRST301', message: 'JWT expired' }
    await expect(fetchPersonalLedger(client)).rejects.toThrow(/sign/i)
  })
})
