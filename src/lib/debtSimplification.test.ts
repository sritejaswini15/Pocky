import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { DebtSimplificationError, simplifyDebts, type NetBalance, type Transfer } from './debtSimplification'

/* ---------- Helpers ---------- */

const balances = (entries: Record<string, number>): NetBalance[] => Object.entries(entries).map(([id, balancePaise]) => ({ id, balancePaise }))
const t = (fromId: string, toId: string, amountPaise: number): Transfer => ({ fromId, toId, amountPaise })

/** Everyone's balance after the payments: the payer's goes up, the receiver's down. */
function afterPaying(input: readonly NetBalance[], transfers: readonly Transfer[]): Map<string, number> {
  const left = new Map(input.map((b) => [b.id, b.balancePaise]))
  for (const { fromId, toId, amountPaise } of transfers) {
    left.set(fromId, (left.get(fromId) ?? 0) + amountPaise)
    left.set(toId, (left.get(toId) ?? 0) - amountPaise)
  }
  return left
}

const everyoneSettled = (input: readonly NetBalance[], transfers: readonly Transfer[]) => [...afterPaying(input, transfers).values()].every((b) => b === 0)

/** The same rule, written as plainly as possible (sort everything again at every step), to check the heaps against. */
function naive(input: readonly NetBalance[]): Transfer[] {
  const people = input.filter((b) => b.balancePaise !== 0).map((b) => ({ id: b.id, left: b.balancePaise }))
  const out: Transfer[] = []
  const first = (sign: 1 | -1) =>
    people.filter((p) => Math.sign(p.left) === sign).sort((a, b) => Math.abs(b.left) - Math.abs(a.left) || (a.id < b.id ? -1 : 1))[0]
  for (;;) {
    const debtor = first(-1)
    const creditor = first(1)
    if (!debtor || !creditor) return out
    const amount = Math.min(-debtor.left, creditor.left)
    out.push(t(debtor.id, creditor.id, amount))
    debtor.left += amount
    creditor.left -= amount
  }
}

/** A small deterministic pseudo-random sequence (mulberry32), so large-group tests are repeatable. */
function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let x = Math.imul(a ^ (a >>> 15), 1 | a)
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296
  }
}

/** A group of `size` people whose balances come from `debts` random debts of up to `maxPaise` each. */
function randomGroup(size: number, debts: number, maxPaise: number, seed: number): NetBalance[] {
  const next = random(seed)
  const pick = () => Math.floor(next() * size)
  const totals = new Array<number>(size).fill(0)
  for (let i = 0; i < debts; i++) {
    const from = pick()
    const to = pick()
    const amount = 1 + Math.floor(next() * maxPaise)
    totals[from]! -= amount
    totals[to]! += amount
  }
  return totals.map((balancePaise, i) => ({ id: `member-${String(i).padStart(6, '0')}`, balancePaise }))
}

/* ---------- Examples ---------- */

describe('simplifyDebts', () => {
  it('the spec example: A owes ₹500, B owes ₹300, C is owed ₹800 → A pays C ₹500, B pays C ₹300', () => {
    const input = balances({ A: -50_000, B: -30_000, C: 80_000 })
    expect(simplifyDebts(input)).toEqual([t('A', 'C', 50_000), t('B', 'C', 30_000)])
  })

  it('Rahul owes Hari ₹500 and Priya owes Hari ₹300: Hari is owed ₹800', () => {
    const input = balances({ hari: 80_000, rahul: -50_000, priya: -30_000 })
    expect(simplifyDebts(input)).toEqual([t('rahul', 'hari', 50_000), t('priya', 'hari', 30_000)])
  })

  it('several debtors and creditors: the largest debtor pays the largest creditor first', () => {
    // A owes ₹700 and B ₹300; C is owed ₹600 and D ₹400.
    // A pays C ₹600 (C settled; A has ₹100 left), B pays D ₹300 (B settled), A pays D ₹100.
    const input = balances({ A: -70_000, B: -30_000, C: 60_000, D: 40_000 })
    expect(simplifyDebts(input)).toEqual([t('A', 'C', 60_000), t('B', 'D', 30_000), t('A', 'D', 10_000)])
  })

  it('one person owes everyone', () => {
    const input = balances({ A: -90_000, B: 30_000, C: 60_000, D: 0 })
    expect(simplifyDebts(input)).toEqual([t('A', 'C', 60_000), t('A', 'B', 30_000)])
  })

  it('everyone owes one person', () => {
    const input = balances({ A: -10_000, B: -20_000, C: -30_000, D: 60_000 })
    expect(simplifyDebts(input)).toEqual([t('C', 'D', 30_000), t('B', 'D', 20_000), t('A', 'D', 10_000)])
  })

  it('a chain of debts becomes one payment: Priya owes Rahul ₹300 and Rahul owes Hari ₹300', () => {
    // Rahul's balance is zero, so he takes no part.
    const input = balances({ hari: 30_000, rahul: 0, priya: -30_000 })
    expect(simplifyDebts(input)).toEqual([t('priya', 'hari', 30_000)])
  })

  it('a payment that settles both sides at once', () => {
    expect(simplifyDebts(balances({ A: -12_345, B: 12_345 }))).toEqual([t('A', 'B', 12_345)])
  })

  it('works to the paisa', () => {
    expect(simplifyDebts(balances({ A: -1, B: -2, C: 3 }))).toEqual([t('B', 'C', 2), t('A', 'C', 1)])
    expect(simplifyDebts(balances({ A: -33_334, B: 16_667, C: 16_667 }))).toEqual([t('A', 'B', 16_667), t('A', 'C', 16_667)])
  })

  describe('zero balances', () => {
    it('nobody owes anything: no payments', () => {
      expect(simplifyDebts([])).toEqual([])
      expect(simplifyDebts(balances({ A: 0 }))).toEqual([])
      expect(simplifyDebts(balances({ A: 0, B: 0, C: 0 }))).toEqual([])
    })

    it('people at zero take no part', () => {
      const plan = simplifyDebts(balances({ A: 0, B: -5_000, C: 0, D: 5_000, E: 0 }))
      expect(plan).toEqual([t('B', 'D', 5_000)])
    })
  })

  describe('ties', () => {
    it('go to the lower id, among debtors and among creditors', () => {
      const input = balances({ d2: -10_000, d1: -10_000, c2: 10_000, c1: 10_000 })
      expect(simplifyDebts(input)).toEqual([t('d1', 'c1', 10_000), t('d2', 'c2', 10_000)])
    })

    it('compare ids by code unit, not by locale', () => {
      // 'B' (66) sorts before 'a' (97).
      expect(simplifyDebts(balances({ a: -100, B: -100, x: 200 }))).toEqual([t('B', 'x', 100), t('a', 'x', 100)])
    })

    it("don't depend on the order the balances are given in", () => {
      const input = balances({ A: -40_000, B: -40_000, C: 20_000, D: 20_000, E: 40_000 })
      const plan = simplifyDebts(input)
      expect(simplifyDebts([...input].reverse())).toEqual(plan)
      expect(simplifyDebts([input[2]!, input[0]!, input[4]!, input[1]!, input[3]!])).toEqual(plan)
    })
  })

  describe('large groups', () => {
    it('10,000 members: everyone settled, at most n − 1 payments, matching the simple version of the rule', () => {
      const input = randomGroup(10_000, 30_000, 1_000_000, 6)
      const plan = simplifyDebts(input)
      expect(everyoneSettled(input, plan)).toBe(true)
      const owing = input.filter((b) => b.balancePaise < 0).length
      const owed = input.filter((b) => b.balancePaise > 0).length
      expect(plan.length).toBeLessThanOrEqual(owing + owed - 1)
      expect(plan.reduce((s, x) => s + x.amountPaise, 0)).toBe(input.reduce((s, b) => s + Math.max(0, b.balancePaise), 0))
      // The plain sort-every-step version is O(n²): check it on a slice of the same size class.
      const smaller = randomGroup(500, 2_000, 1_000_000, 7)
      expect(simplifyDebts(smaller)).toEqual(naive(smaller))
    })

    it('100,000 members, in well under a few seconds (n log n)', () => {
      const input = randomGroup(100_000, 200_000, 100_000, 8)
      const started = performance.now()
      const plan = simplifyDebts(input)
      const elapsed = performance.now() - started
      expect(everyoneSettled(input, plan)).toBe(true)
      expect(elapsed).toBeLessThan(5_000)
    })

    it('100 members owing up to ₹10 crore each, to the paisa', () => {
      const input = randomGroup(100, 1_000, 10_000_000_000, 9)
      const plan = simplifyDebts(input)
      expect(everyoneSettled(input, plan)).toBe(true)
      for (const x of plan) expect(Number.isSafeInteger(x.amountPaise)).toBe(true)
    })

    it('amounts right up to the largest exact whole number', () => {
      const big = Number.MAX_SAFE_INTEGER
      expect(simplifyDebts(balances({ A: -big, B: big }))).toEqual([t('A', 'B', big)])
      expect(simplifyDebts(balances({ A: -big, B: big - 1, C: 1 }))).toEqual([t('A', 'B', big - 1), t('A', 'C', 1)])
    })
  })

  describe('refuses balances that would create or lose money', () => {
    it("balances that don't add up to zero", () => {
      expect(() => simplifyDebts(balances({ A: -50_000, C: 80_000 }))).toThrow(DebtSimplificationError)
      expect(() => simplifyDebts(balances({ A: -50_000, C: 80_000 }))).toThrow('The balances must add up to zero: 80000 paise is owed but 50000 paise is owing.')
      expect(() => simplifyDebts(balances({ A: 1 }))).toThrow(DebtSimplificationError)
    })

    it("amounts that aren't whole paise", () => {
      expect(() => simplifyDebts(balances({ A: -0.5, B: 0.5 }))).toThrow(/whole number of paise/)
      expect(() => simplifyDebts(balances({ A: Number.NaN, B: 0 }))).toThrow(DebtSimplificationError)
      expect(() => simplifyDebts(balances({ A: -Infinity, B: Infinity }))).toThrow(DebtSimplificationError)
      expect(() => simplifyDebts(balances({ A: -(2 ** 53), B: 2 ** 53 }))).toThrow(DebtSimplificationError)
    })

    it('totals too large to add up exactly', () => {
      const big = Number.MAX_SAFE_INTEGER
      expect(() => simplifyDebts(balances({ A: big, B: big, C: -big, D: -big }))).toThrow('The balances are too large to add up exactly.')
    })

    it('the same person twice', () => {
      expect(() => simplifyDebts([{ id: 'A', balancePaise: -100 }, { id: 'A', balancePaise: 100 }])).toThrow('A has more than one balance.')
    })
  })
})

/* ---------- Properties ---------- */

/**
 * A group's balances the way they arise: random debts between up to 40 people (some of whom never
 * owe or are owed anything), each adding to one balance and taking from another, so they add up to zero.
 */
const groupArb = fc
  .record({
    size: fc.integer({ min: 1, max: 40 }),
    debts: fc.array(fc.tuple(fc.nat(), fc.nat(), fc.integer({ min: 1, max: 10_000_000_000 })), { maxLength: 80 }),
  })
  .map(({ size, debts }) => {
    const totals = new Array<number>(size).fill(0)
    for (const [from, to, amount] of debts) {
      totals[from % size]! -= amount
      totals[to % size]! += amount
    }
    return totals.map((balancePaise, i) => ({ id: `m${i}`, balancePaise }))
  })

describe('simplifyDebts (properties)', () => {
  it('preserves every balance: after the payments, everyone is at exactly zero', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        expect(everyoneSettled(input, simplifyDebts(input))).toBe(true)
      }),
    )
  })

  it('pays only from people who owe to people who are owed, in whole paise above zero', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        const balance = new Map(input.map((b) => [b.id, b.balancePaise]))
        const payers = new Set<string>()
        const receivers = new Set<string>()
        const pairs = new Set<string>()
        for (const x of simplifyDebts(input)) {
          expect(Number.isSafeInteger(x.amountPaise) && x.amountPaise > 0).toBe(true)
          expect(balance.get(x.fromId)).toBeLessThan(0)
          expect(balance.get(x.toId)).toBeGreaterThan(0)
          // Nobody pays more than they owe or gets more than they're owed (both follow from settling exactly).
          payers.add(x.fromId)
          receivers.add(x.toId)
          expect(pairs.has(`${x.fromId}>${x.toId}`)).toBe(false)
          pairs.add(`${x.fromId}>${x.toId}`)
        }
        expect([...payers].some((id) => receivers.has(id))).toBe(false)
      }),
    )
  })

  it('moves exactly what is owed: the payments add up to the positive balances (and to the negative ones)', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        const paid = simplifyDebts(input).reduce((s, x) => s + x.amountPaise, 0)
        expect(paid).toBe(input.reduce((s, b) => s + Math.max(0, b.balancePaise), 0))
        expect(paid).toBe(input.reduce((s, b) => s + Math.max(0, -b.balancePaise), 0))
      }),
    )
  })

  it('needs at most (debtors + creditors − 1) payments, and none when nobody owes', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        const plan = simplifyDebts(input)
        const owing = input.filter((b) => b.balancePaise < 0).length
        const owed = input.filter((b) => b.balancePaise > 0).length
        if (owing === 0) expect(plan).toEqual([])
        else expect(plan.length).toBeLessThanOrEqual(owing + owed - 1)
      }),
    )
  })

  it('each payment is the largest debtor paying the largest creditor, settling at least one of them', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        const left = new Map(input.map((b) => [b.id, b.balancePaise]))
        for (const x of simplifyDebts(input)) {
          const largest = (sign: 1 | -1) => Math.max(0, ...[...left.values()].map((v) => v * sign))
          expect(-left.get(x.fromId)!).toBe(largest(-1))
          expect(left.get(x.toId)!).toBe(largest(1))
          left.set(x.fromId, left.get(x.fromId)! + x.amountPaise)
          left.set(x.toId, left.get(x.toId)! - x.amountPaise)
          expect(left.get(x.fromId) === 0 || left.get(x.toId) === 0).toBe(true)
        }
      }),
    )
  })

  it('lists the largest payments first', () => {
    fc.assert(
      fc.property(groupArb, (input) => {
        const amounts = simplifyDebts(input).map((x) => x.amountPaise)
        expect(amounts).toEqual([...amounts].sort((a, b) => b - a))
      }),
    )
  })

  it('gives the same plan whatever order the balances come in, and the same as the simple version of the rule', () => {
    fc.assert(
      fc.property(
        groupArb.chain((input) => fc.tuple(fc.constant(input), fc.shuffledSubarray(input, { minLength: input.length }))),
        ([input, shuffled]) => {
          const plan = simplifyDebts(input)
          expect(simplifyDebts(shuffled)).toEqual(plan)
          expect(plan).toEqual(naive(input))
        },
      ),
    )
  })

  it("refuses any balances that don't add up to zero", () => {
    fc.assert(
      fc.property(groupArb, fc.integer({ min: -1_000_000, max: 1_000_000 }).filter((n) => n !== 0), (input, off) => {
        const skewed = input.map((b, i) => (i === 0 ? { ...b, balancePaise: b.balancePaise + off } : b))
        expect(() => simplifyDebts(skewed)).toThrow(DebtSimplificationError)
      }),
    )
  })
})
