/**
 * Expense approvals and disputes (Phase 8) through the local stack, with the app's own code and real
 * phone sign-ups: an expense waits for everyone in it and is in nobody's balance until then; a
 * dispute or a correction request carries a note; whoever added it corrects it into a new version
 * (the old one and its answers kept), which everyone answers afresh; someone invited by phone
 * answers through an expiring share link, signed out, or is confirmed for by whoever added it,
 * with a record of who did; only then is it posted. An approved expense can be corrected too: the
 * approved version stays in force until the correction is approved, and the correction can be
 * withdrawn. A receipt split is corrected from its own bill through the split-receipt function.
 * The full database rule set is in supabase/tests/expense_approvals.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  confirmForMember,
  correctGroupExpense,
  correctReceiptSplit,
  createShareLink,
  fetchExpenseDetails,
  fetchMyReviews,
  fetchSharedExpense,
  receiptFromExpense,
  respondToExpense,
  respondToSharedExpense,
  splitDraftFromExpense,
  toReviseSplitRequest,
  withdrawCorrection,
} from '../../src/lib/approvals'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseDraft, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupActivity, fetchGroupMembers, listMyGroups } from '../../src/lib/groups'
import { entriesInForce, expenseHistory, fetchGroupLedger, ledgerTotals, positions } from '../../src/lib/ledger'
import { createReceipt, fetchReceipt, saveReceipt, type ReceiptBill } from '../../src/lib/receipts'
import { draftForGroup, evaluateSplit, newSplitDraft, splitReceipt, toggleItemPerson, toSplitReceiptRequest } from '../../src/lib/receiptSplit'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { anonClient, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let sam: Person
const users: string[] = []
const createdGroups: string[] = []

let goa: string
let people: ExpenseMember[]
/** Memberships in Goa Trip: Hari, Rahul, and Priya (invited by phone, not on Pocky). */
let mh: string, mr: string, mp: string
let dinner: string

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

function request(d: Partial<ExpenseDraft>) {
  const draft: ExpenseDraft = { ...newExpenseDraft(), title: 'Dinner', amount: '900', paidBy: mh, participants: [mh, mr, mp], ...d }
  const evaluation = evaluateDraft(draft, people)
  expect(evaluation.issues).toEqual([])
  return toCreateExpenseRequest(goa, randomUUID(), draft, evaluation)
}

const ledgerFor = async (person: Person) => (await fetchGroupLedger(person.client, goa))!
const tokenOf = (url: string) => url.slice(url.indexOf('#') + 1)

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
  sam = await signUp('Sam')
  const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  goa = data
  createdGroups.push(goa)
  for (const [phone, name] of [[rahul.phone, undefined], [randomIndianMobile(), 'Priya']] as const) {
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: phone, ...(name ? { p_name: name } : {}) })
    if (addError) throw addError
  }
  people = expenseMembers(await fetchGroupMembers(hari.client, goa))
  mh = people.find((p) => p.userId === hari.userId)!.memberId
  mr = people.find((p) => p.userId === rahul.userId)!.memberId
  mp = people.find((p) => p.invited)!.memberId
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('approving a shared expense', () => {
  it('a new expense waits for everyone in it, and is in nobody’s balance until then', async () => {
    dinner = await createGroupExpense(hari.client, request({}))
    const ledger = await ledgerFor(rahul)
    const expense = ledger.expenses.find((e) => e.id === dinner)!
    expect(expense).toMatchObject({ status: 'pending', latestVersion: 1, approvedVersion: null })
    expect(expense.review).toMatchObject({ version: 1, status: 'pending', origin: 'created', approvers: [mh, mr, mp] })
    // Adding it is Hari's acceptance.
    expect(expense.review!.responses).toMatchObject([{ memberId: mh, decision: 'accepted', via: 'proposer', respondedBy: hari.userId }])
    expect(entriesInForce(ledger)).toEqual([])
    expect(ledgerTotals(ledger)).toMatchObject({ pendingPaise: 90_000, pendingCount: 1, approvedPaise: 0 })
    expect((await listMyGroups(rahul.client)).find((g) => g.id === goa)).toMatchObject({ myBalancePaise: 0, totalSpentPaise: 0 })

    // It waits for Rahul, not for Hari; an outsider can't see it at all.
    expect((await fetchMyReviews(rahul.client)).find((r) => r.expenseId === dinner)).toMatchObject({ waitingForMe: true, mineToFix: false, mySharePaise: 30_000, paidByName: 'Hari' })
    expect((await fetchMyReviews(hari.client)).some((r) => r.expenseId === dinner)).toBe(false)
    expect(await fetchExpenseDetails(sam.client, dinner)).toBeNull()
    await expect(respondToExpense(sam.client, dinner, 1, { decision: 'accepted', note: null, suggestedSharePaise: null })).rejects.toMatchObject({ code: '42501' })
  })

  it('Rahul asks for a correction, with a note and the share he thinks is right; Hari has it to fix', async () => {
    await expect(respondToExpense(rahul.client, dinner, 1, { decision: 'disputed', note: '   ', suggestedSharePaise: null })).rejects.toMatchObject({
      code: '22023',
      message: "Say what's wrong, so it can be put right.",
    })
    const status = await respondToExpense(rahul.client, dinner, 1, { decision: 'correction_requested', note: 'I only had a soup', suggestedSharePaise: 10_000 })
    expect(status).toBe('disputed')
    expect((await ledgerFor(hari)).expenses.find((e) => e.id === dinner)!.status).toBe('disputed')
    expect((await fetchMyReviews(hari.client)).find((r) => r.expenseId === dinner)).toMatchObject({ mineToFix: true, status: 'disputed' })
    const feed = await fetchGroupActivity(hari.client, goa, { limit: 10 })
    expect(feed.find((a) => a.kind === 'expense_disputed')).toMatchObject({
      actorId: rahul.userId,
      details: { expense_id: dinner, version: 1, reason: 'I only had a soup', correction: true, suggested_share_paise: 10_000, member_id: mr },
    })
  })

  it('only Hari corrects it, from the latest version; version 2 is answered afresh and version 1 is kept', async () => {
    const fixed = request({ splitType: 'UNEQUAL', amounts: { [mh]: '400', [mr]: '100', [mp]: '400' } })
    await expect(correctGroupExpense(rahul.client, fixed, { expenseId: dinner, baseVersion: 1, changeNote: null })).rejects.toMatchObject({ code: '42501' })
    const done = await correctGroupExpense(hari.client, fixed, { expenseId: dinner, baseVersion: 1, changeNote: 'Rahul only had a soup' })
    expect(done).toEqual({ id: dinner, version: 2, status: 'pending' })
    // The same request again is the same correction; another from version 1 is out of date.
    expect(await correctGroupExpense(hari.client, fixed, { expenseId: dinner, baseVersion: 1, changeNote: 'Rahul only had a soup' })).toEqual(done)
    await expect(correctGroupExpense(hari.client, { ...fixed, requestId: randomUUID() }, { expenseId: dinner, baseVersion: 1, changeNote: null })).rejects.toMatchObject({
      code: 'PKY31',
    })

    const details = (await fetchExpenseDetails(rahul.client, dinner))!
    expect(details.versions.map((v) => [v.version, v.status, v.origin, v.changeNote])).toEqual([
      [2, 'pending', 'corrected', 'Rahul only had a soup'],
      [1, 'superseded', 'created', null],
    ])
    expect(details.versions[1]!.expense.participants.map((p) => p.sharePaise)).toEqual([30_000, 30_000, 30_000])
    expect(details.versions[1]!.responses.map((r) => [r.memberId, r.decision, r.note])).toEqual([
      [mh, 'accepted', null],
      [mr, 'correction_requested', 'I only had a soup'],
    ])
    expect(details.versions[0]!.expense.participants.map((p) => p.sharePaise)).toEqual([40_000, 10_000, 40_000])
    expect(details.versions[0]!.responses.map((r) => [r.memberId, r.decision])).toEqual([[mh, 'accepted']])
    // An answer to version 1 is too late now.
    await expect(respondToExpense(rahul.client, dinner, 1, { decision: 'accepted', note: null, suggestedSharePaise: null })).rejects.toMatchObject({ code: 'PKY30' })
    expect(entriesInForce(await ledgerFor(hari))).toEqual([])
  })

  it('Rahul accepts; Priya answers through her share link, signed out; then it is approved and posted', async () => {
    expect(await respondToExpense(rahul.client, dinner, 2, { decision: 'accepted', note: null, suggestedSharePaise: null })).toBe('pending')
    await expect(createShareLink(rahul.client, dinner, mp)).rejects.toMatchObject({ code: '42501' })
    await expect(createShareLink(hari.client, dinner, mr)).rejects.toMatchObject({ code: '22023' })
    const first = await createShareLink(hari.client, dinner, mp)
    const link = await createShareLink(hari.client, dinner, mp)
    // A new link replaces the old one.
    expect(await fetchSharedExpense(anonClient(), tokenOf(first.url))).toEqual({ state: 'replaced', sharedBy: 'Hari' })
    expect(await fetchSharedExpense(anonClient(), 'x'.repeat(43))).toEqual({ state: 'invalid' })

    const visitor = anonClient()
    const shared = await fetchSharedExpense(visitor, tokenOf(link.url))
    expect(shared.state).toBe('ok')
    if (shared.state !== 'ok') return
    expect(shared).toMatchObject({ sharedBy: 'Hari', you: { memberId: mp, name: 'Priya' }, group: { name: 'Goa Trip', archived: false }, response: null })
    expect(shared.version).toMatchObject({ number: 2, status: 'pending', changeNote: 'Rahul only had a soup', proposedByName: 'Hari', approvers: [mh, mr, mp] })
    expect(shared.version.expense.participants.find((p) => p.memberId === mp)!.sharePaise).toBe(40_000)
    // The link opens nothing else.
    const asVisitor = await visitor.from('expenses').select('id').eq('id', dinner)
    expect(asVisitor.data ?? []).toEqual([])

    expect(await respondToSharedExpense(visitor, tokenOf(link.url), 2, { decision: 'accepted', note: null, suggestedSharePaise: null })).toBe('approved')
    const ledger = await ledgerFor(hari)
    expect(ledger.expenses.find((e) => e.id === dinner)).toMatchObject({ status: 'approved', latestVersion: 2, approvedVersion: 2 })
    const posted = expenseHistory(ledger, dinner)
    expect(posted.map((e) => e.kind)).toEqual(['expense'])
    const p = positions(ledger)
    expect([p.get(mh)!.balancePaise, p.get(mr)!.balancePaise, p.get(mp)!.balancePaise]).toEqual([50_000, -10_000, -40_000])
    const details = (await fetchExpenseDetails(hari.client, dinner))!
    expect(details.versions[0]!.responses.at(-1)).toMatchObject({ memberId: mp, via: 'link', respondedBy: null })
    // Approved: the link has nothing more to answer.
    await expect(respondToSharedExpense(visitor, tokenOf(link.url), 2, { decision: 'disputed', note: 'No', suggestedSharePaise: null })).rejects.toMatchObject({ code: 'PKY30' })
  })

  it('correcting an approved expense leaves the approved version in force until everyone agrees; the correction can be withdrawn', async () => {
    const before = positions(await ledgerFor(hari))
    const done = await correctGroupExpense(hari.client, request({ amount: '960' }), { expenseId: dinner, baseVersion: 2, changeNote: 'Forgot the tip' })
    expect(done).toEqual({ id: dinner, version: 3, status: 'pending' })
    const ledger = await ledgerFor(rahul)
    const expense = ledger.expenses.find((e) => e.id === dinner)!
    expect(expense).toMatchObject({ status: 'approved', totalPaise: 90_000, latestVersion: 3, approvedVersion: 2 })
    expect(expense.review).toMatchObject({ version: 3, status: 'pending', proposal: { totalPaise: 96_000 } })
    expect(positions(ledger)).toEqual(before)
    expect((await fetchMyReviews(rahul.client)).find((r) => r.expenseId === dinner)).toMatchObject({ correction: true, waitingForMe: true, version: 3 })

    await expect(withdrawCorrection(rahul.client, dinner, 3)).rejects.toMatchObject({ code: '42501' })
    await withdrawCorrection(hari.client, dinner, 3)
    const details = (await fetchExpenseDetails(hari.client, dinner))!
    expect(details.versions.map((v) => [v.version, v.status])).toEqual([
      [3, 'withdrawn'],
      [2, 'approved'],
      [1, 'superseded'],
    ])
    expect(positions(await ledgerFor(hari))).toEqual(before)
  })

  it('Hari confirms for Priya, who has no account; the record says he did', async () => {
    const boat = await createGroupExpense(hari.client, request({ title: 'Boat', amount: '400', participants: [mh, mp] }))
    await expect(confirmForMember(rahul.client, boat, 1, mp)).rejects.toMatchObject({ code: '42501' })
    await expect(confirmForMember(hari.client, boat, 1, mr)).rejects.toMatchObject({ code: '22023' })
    expect(await confirmForMember(hari.client, boat, 1, mp)).toBe('approved')
    const details = (await fetchExpenseDetails(rahul.client, boat))!
    expect(details.versions[0]!.responses.at(-1)).toMatchObject({ memberId: mp, decision: 'accepted', via: 'on_behalf', respondedBy: hari.userId, respondedByName: 'Hari' })
    expect(details.expense.status).toBe('approved')
  })

  it('an expense split from a receipt is corrected from its own bill, through the split-receipt function', async () => {
    const bill: ReceiptBill = {
      merchant: 'Beach Shack',
      date: '2026-12-08',
      receipt_number: null,
      payment_method: null,
      currency: 'INR',
      items: [
        { name: 'Fish thali', quantity: 1, unit_price_minor: null, line_total_minor: 45000, uncertain: false },
        { name: 'Lime soda', quantity: 1, unit_price_minor: null, line_total_minor: 15000, uncertain: false },
      ],
      charges: [{ kind: 'tax', label: 'GST 5%', amount_minor: 3000, included: false, uncertain: false }],
      subtotal_minor: 60000,
      round_off_minor: null,
      total_minor: 63000,
      uncertain_fields: [],
    }
    const { id } = await createReceipt(hari.client, randomUUID(), { bill, extraction: null, photo: null })
    await saveReceipt(hari.client, id, bill, true)
    const receipt = (await fetchReceipt(hari.client, id))!
    const [thali, soda] = receipt.itemIds as [string, string]
    let draft = draftForGroup(newSplitDraft(receipt), people, hari.userId)
    draft = { ...draft, participants: [mh, mr] }
    draft = toggleItemPerson(toggleItemPerson(draft, thali, mh, 1), soda, mr, 1)
    const evaluation = evaluateSplit(draft, receipt, people)
    expect(evaluation.ok).toBe(true)
    const expenseId = await splitReceipt(hari.client, { ...toSplitReceiptRequest(receipt.id, goa, '', draft, evaluation), requestId: randomUUID() })

    // The soda was Hari's too: corrected from the expense's own bill.
    const latest = (await fetchExpenseDetails(hari.client, expenseId))!.versions[0]!
    const fromBill = receiptFromExpense(latest.expense)
    let fix = splitDraftFromExpense(latest.expense, fromBill)
    fix = toggleItemPerson(toggleItemPerson(fix, 'item-2', mr, 1), 'item-2', mh, 1)
    fix = { ...fix, participants: [mh] }
    const fixEvaluation = evaluateSplit(fix, fromBill, people)
    expect(fixEvaluation.ok).toBe(true)
    const revision = toReviseSplitRequest({ ...toSplitReceiptRequest(fromBill.id, goa, '', fix, fixEvaluation), requestId: randomUUID() }, {
      expenseId,
      baseVersion: 1,
      changeNote: 'The soda was mine',
    })
    await expect(correctReceiptSplit(rahul.client, revision)).rejects.toMatchObject({ code: '42501' })
    expect(await correctReceiptSplit(hari.client, revision)).toEqual({ id: expenseId, version: 2, status: 'approved' })
    const details = (await fetchExpenseDetails(hari.client, expenseId))!
    // Only Hari is in it now, so his correction is approved straight away; the bill is unchanged.
    expect(details.expense.participants.map((p) => [p.memberId, p.sharePaise])).toEqual([[mh, 63_000]])
    expect(details.expense.bill!.items.map((i) => [i.name, i.amountPaise, i.shares.map((s) => s.memberId)])).toEqual([
      ['Fish thali', 45_000, [mh]],
      ['Lime soda', 15_000, [mh]],
    ])
    expect(details.versions[1]!.expense.bill!.items[1]!.shares.map((s) => s.memberId)).toEqual([mr])
  })
})
