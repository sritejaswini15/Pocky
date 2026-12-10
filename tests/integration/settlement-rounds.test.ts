/**
 * Finalizing a group's expenses and settling up through the local stack, with the app's own code:
 * the plan the app proposes (finalizePreview) is the plan the finalize-settlement-round Edge
 * Function saves; payments by the plan, all at once or in parts, by UPI, cash or bank transfer;
 * the round settled once every payment is confirmed; a round carried forward; and the history kept.
 * The database's own rules are in supabase/tests/settlement_rounds.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseDraft, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupActivity, fetchGroupMembers } from '../../src/lib/groups'
import { fetchGroupLedger, positions } from '../../src/lib/ledger'
import { updateOwnProfile } from '../../src/lib/profile'
import {
  carryForwardRound,
  fetchMyRoundTransfers,
  fetchSettlementRounds,
  finalizePreview,
  finalizeRound,
  recordRoundPayment,
  roundOutOfDate,
  transferProgress,
  type SettlementRound,
} from '../../src/lib/settlementRounds'
import { recordPayment, resolvePayment } from '../../src/lib/settlements'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { anonClient, approveExpense, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let priya: Person
const users: string[] = []
const createdGroups: string[] = []

let goa: string
let people: ExpenseMember[]
let mh: string, mr: string, mp: string

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function save(by: Person, d: Partial<ExpenseDraft>) {
  const full: ExpenseDraft = { ...newExpenseDraft(), title: 'Expense', ...d }
  const evaluation = evaluateDraft(full, people)
  expect(evaluation.issues).toEqual([])
  const id = await createGroupExpense(by.client, toCreateExpenseRequest(goa, randomUUID(), full, evaluation))
  // Everyone in it agrees (Phase 8): only then is it in the balances.
  await approveExpense(id)
  return id
}

/** What the Settle up page shows `person`: the books, the rounds, and what finalizing would save. */
async function look(person: Person) {
  const ledger = (await fetchGroupLedger(person.client, goa))!
  const rounds = await fetchSettlementRounds(person.client, goa)
  return { ledger, rounds, preview: finalizePreview(ledger, rounds) }
}

const transferOf = (round: SettlementRound, from: string) => round.transfers.find((t) => t.fromId === from)!
const today = () => new Date().toISOString().slice(0, 10)
const pay = (person: Person, transferId: string, amountPaise: number, method: 'upi' | 'cash' | 'bank_transfer' | 'manual', note: string | null = null) =>
  recordRoundPayment(person.client, transferId, randomUUID(), { amountPaise, method, date: today(), note })
const failure = (promise: Promise<unknown>) => promise.then(
  () => null,
  (err: { message: string; code?: string | null }) => ({ message: err.message, code: err.code ?? null }),
)

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
  priya = await signUp('Priya')
  const { data: id, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  goa = id
  createdGroups.push(id)
  for (const p of [rahul, priya]) {
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: id, p_phone: p.phone })
    if (addError) throw addError
  }
  people = expenseMembers(await fetchGroupMembers(hari.client, goa))
  mh = people.find((p) => p.userId === hari.userId)!.memberId
  mr = people.find((p) => p.userId === rahul.userId)!.memberId
  mp = people.find((p) => p.userId === priya.userId)!.memberId
}, 90_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('finalizing and settling up', () => {
  let round1: SettlementRound

  it('nothing to finalize until something is spent', async () => {
    const { preview } = await look(hari)
    expect(preview.blocker).toBe('nothing')
    expect(await failure(finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: 1, carryForward: false }))).toMatchObject({ code: 'PKY21' })
  })

  it('Hari pays ₹1,000 for tickets and finalizes: the plan saved is the plan he was shown', async () => {
    await save(hari, { title: 'Tickets', amount: '1000', paidBy: mh, participants: [mr, mp], splitType: 'UNEQUAL', amounts: { [mr]: '600', [mp]: '400' } })
    const { preview } = await look(hari)
    expect(preview.blocker).toBeNull()
    expect(preview.plan).toEqual([
      { fromId: mr, toId: mh, amountPaise: 60000 },
      { fromId: mp, toId: mh, amountPaise: 40000 },
    ])

    // Only an admin finalizes; and only from the books as they stand.
    expect(await failure(finalizeRound(rahul.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: preview.asOfEntryId!, carryForward: false }))).toEqual({
      code: '42501',
      message: "Only the group's admins can finalize its expenses.",
    })
    expect(await failure(finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: preview.asOfEntryId! - 1, carryForward: false }))).toMatchObject({
      code: 'PKY20',
    })
    // Signed out, the function refuses outright.
    const { error } = await anonClient().functions.invoke('finalize-settlement-round', { body: { groupId: goa, requestId: randomUUID(), asOfEntryId: preview.asOfEntryId, carryForward: false } })
    expect(error).not.toBeNull()

    const requestId = randomUUID()
    const id = await finalizeRound(hari.client, { groupId: goa, requestId, asOfEntryId: preview.asOfEntryId!, carryForward: false })
    // The same request again (a retry after a lost response) returns the same round.
    expect(await finalizeRound(hari.client, { groupId: goa, requestId, asOfEntryId: preview.asOfEntryId!, carryForward: false })).toBe(id)
    // A second round for the same balances is refused.
    expect(await failure(finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: preview.asOfEntryId!, carryForward: false }))).toMatchObject({
      code: 'PKY19',
    })

    const { rounds } = await look(rahul)
    expect(rounds).toHaveLength(1)
    round1 = rounds[0]!
    expect(round1).toMatchObject({ id, number: 1, status: 'open', asOfEntryId: preview.asOfEntryId, finalizedByName: 'Hari' })
    expect(round1.balances).toEqual([
      { memberId: mh, balancePaise: 100000 },
      { memberId: mp, balancePaise: -40000 },
      { memberId: mr, balancePaise: -60000 },
    ])
    expect(round1.transfers.map(({ fromId, toId, amountPaise }) => ({ fromId, toId, amountPaise }))).toEqual(preview.plan)
    expect((await fetchGroupActivity(priya.client, goa)).find((a) => a.kind === 'settlement_round_finalized')?.details).toMatchObject({
      number: 1,
      amount_paise: 100000,
      payment_count: 2,
    })
  })

  it("Hari's UPI ID is shown to whoever pays him in the open round, and nobody else", async () => {
    await updateOwnProfile(hari.client, hari.userId, { upi_id: 'hari.menon@okaxis' })
    expect(transferOf((await fetchSettlementRounds(rahul.client, goa))[0]!, mr).toUpiId).toBe('hari.menon@okaxis')
    expect(transferOf((await fetchSettlementRounds(rahul.client, goa))[0]!, mp).toUpiId).toBeNull()
    expect(transferOf((await fetchSettlementRounds(hari.client, goa))[0]!, mr).toUpiId).toBeNull()
    expect((await fetchMyRoundTransfers(rahul.client)).find((t) => t.groupId === goa)).toMatchObject({
      roundNumber: 1,
      amountPaise: 60000,
      paidPaise: 0,
      toUpiId: 'hari.menon@okaxis',
      other: { name: 'Hari' },
    })
    // Nobody else can read it off his profile.
    const { data } = await rahul.client.from('profiles').select('upi_id').eq('id', hari.userId)
    expect(data).toEqual([])
  })

  it('Rahul pays ₹250 by UPI, then ₹350 in cash: each part tracked on its own, each counted once Hari confirms it', async () => {
    const t = transferOf(round1, mr)
    const upi = await pay(rahul, t.id, 25000, 'upi', 'UTR 4021')
    let { ledger } = await look(rahul)
    expect(transferProgress(t, round1, ledger.settlements)).toMatchObject({ paidPaise: 0, pendingPaise: 25000, leftPaise: 35000, status: 'awaiting_confirmation' })
    // Marking it paid moves no money in the books.
    expect(positions(ledger).get(mr)!.balancePaise).toBe(-60000)
    // Never more than what is left.
    expect(await failure(pay(rahul, t.id, 35001, 'cash'))).toMatchObject({ code: 'PKY23' })
    // Priya can't pay towards Rahul's payment.
    expect(await failure(pay(priya, t.id, 100, 'cash'))).toMatchObject({ code: '42501' })

    await resolvePayment(hari.client, 'confirm', upi)
    ;({ ledger } = await look(rahul))
    expect(transferProgress(t, round1, ledger.settlements)).toMatchObject({ paidPaise: 25000, leftPaise: 35000, status: 'partly_paid' })
    expect(positions(ledger).get(mr)!.balancePaise).toBe(-35000)
    expect(ledger.settlements.find((s) => s.id === upi)).toMatchObject({ method: 'upi', roundTransferId: t.id, roundId: round1.id, note: 'UTR 4021' })

    // Hari records the cash he got: it counts at once.
    await pay(hari, t.id, 35000, 'cash')
    const now = await look(hari)
    expect(transferProgress(t, round1, now.ledger.settlements)).toMatchObject({ paidPaise: 60000, leftPaise: 0, status: 'paid' })
    expect(now.rounds[0]!.status).toBe('open')
    expect(roundOutOfDate(now.rounds[0]!, now.ledger)).toBe(false)
  })

  it("Priya pays her ₹400 by bank transfer the usual way: it goes towards the plan, and once it's confirmed the round is settled", async () => {
    const id = await recordPayment(priya.client, goa, randomUUID(), { fromId: mp, toId: mh, amountPaise: 40000, date: today(), note: null, method: 'bank_transfer' })
    // While it waits to be confirmed, nothing more can be finalized: it would change the balances.
    const waiting = await look(hari)
    expect(waiting.preview.blocker).toBe('open_round')
    expect(await failure(finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: waiting.preview.asOfEntryId!, carryForward: false }))).toMatchObject({
      code: 'PKY22',
    })
    await resolvePayment(hari.client, 'confirm', id)

    const { ledger, rounds, preview } = await look(priya)
    expect(ledger.settlements.find((s) => s.id === id)).toMatchObject({ method: 'bank_transfer', roundTransferId: transferOf(round1, mp).id })
    expect(rounds[0]).toMatchObject({ status: 'settled', closedByName: 'Hari' })
    expect([...positions(ledger).values()].every((p) => p.balancePaise === 0)).toBe(true)
    expect(preview.blocker).toBe('nothing')
    expect(await fetchMyRoundTransfers(rahul.client)).toEqual([])
    expect((await fetchGroupActivity(priya.client, goa)).some((a) => a.kind === 'settlement_round_settled' && a.details.number === 1)).toBe(true)
  })

  it('round 2 is carried forward part-paid; round 3 picks up what was left, and the history keeps both', async () => {
    await save(priya, { title: 'Dinner', amount: '900', paidBy: mp, participants: [mh, mr, mp] })
    const first = await look(hari)
    expect(first.preview.plan).toEqual([
      { fromId: mh, toId: mp, amountPaise: 30000 },
      { fromId: mr, toId: mp, amountPaise: 30000 },
    ].sort((a, b) => (a.fromId < b.fromId ? -1 : 1)))
    const id2 = await finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: first.preview.asOfEntryId!, carryForward: false })
    const round2 = (await fetchSettlementRounds(hari.client, goa)).find((r) => r.id === id2)!
    await pay(priya, transferOf(round2, mh).id, 10000, 'cash')

    expect(await failure(carryForwardRound(rahul.client, id2))).toEqual({ code: '42501', message: "Only the group's admins can carry a round forward." })
    await carryForwardRound(hari.client, id2)
    expect(await failure(carryForwardRound(hari.client, id2))).toMatchObject({ code: 'PKY24' })

    const after = await look(hari)
    const carried = after.rounds.find((r) => r.id === id2)!
    expect(carried.status).toBe('carried_forward')
    expect(transferOf(carried, mh).carriedForwardPaise).toBe(20000)
    expect(transferOf(carried, mr).carriedForwardPaise).toBe(30000)
    // Carrying forward moves no money: Priya is still owed what wasn't paid.
    expect(positions(after.ledger).get(mp)!.balancePaise).toBe(50000)
    expect(after.preview).toMatchObject({ blocker: null, carriedFrom: { number: 2 } })

    const id3 = await finalizeRound(hari.client, { groupId: goa, requestId: randomUUID(), asOfEntryId: after.preview.asOfEntryId!, carryForward: false })
    const history = await fetchSettlementRounds(priya.client, goa)
    expect(history.map((r) => [r.number, r.status])).toEqual([
      [3, 'open'],
      [2, 'carried_forward'],
      [1, 'settled'],
    ])
    expect(history[0]!.id).toBe(id3)
    expect(history[0]!.transfers.reduce((s, t) => s + t.amountPaise, 0)).toBe(50000)
  })
})
