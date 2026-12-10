/**
 * Splitting a receipt item by item through the local stack: the split-receipt Edge Function and the
 * real Data API, with real phone sign-ups. Receipts are scanned-and-confirmed with the app's own code
 * (createReceipt, saveReceipt), split with it (the draft functions, evaluateSplit,
 * toSplitReceiptRequest, splitReceipt), and read back as a member would (the bill tables, the
 * group's ledger). So this checks end to end that what the preview shows (the bill splitter in the
 * browser) is exactly what the server works out from the stored receipt and the database keeps,
 * paisa for paisa, and that the parts always add up to the bill's total, for the spec's dinner and
 * a batch of generated bills. Also: the server never takes amounts from the client, only a
 * receipt's owner can split it, into a group they're in, once; and a split receipt is locked. The
 * full database rule set is covered in supabase/tests/receipt_splits.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { expenseMembers, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import { explainExpense, fetchGroupLedger, positions } from '../../src/lib/ledger'
import { createReceipt, deleteReceipt, fetchReceipt, saveReceipt, type Receipt, type ReceiptBill } from '../../src/lib/receipts'
import {
  draftForGroup,
  evaluateSplit,
  newSplitDraft,
  setFeeDistribution,
  setItemSharing,
  setItemWeight,
  splitReceipt,
  toggleItemPerson,
  toSplitReceiptRequest,
  type SplitDraft,
} from '../../src/lib/receiptSplit'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { approveExpense, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let asha: Person
let bilal: Person
let farid: Person
const users: string[] = []
const createdGroups: string[] = []

let dinnerClub: string
let people: ExpenseMember[]
/** Membership ids in Dinner Club: Asha, Bilal, and Esha (invited by phone). */
let ma: string, mb: string, me: string

const TODAY = new Date().toISOString().slice(0, 10)

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function createGroup(person: Person, name: string) {
  const { data, error } = await person.client.rpc('create_group', { p_name: name, p_emoji: '🍕', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  createdGroups.push(data)
  return data
}

/** A receipt scanned and confirmed by `by`, as the app loads it. */
async function confirmedReceipt(bill: ReceiptBill, by: Person = asha): Promise<Receipt> {
  const { id } = await createReceipt(by.client, randomUUID(), { bill, extraction: null, photo: null })
  await saveReceipt(by.client, id, bill, true)
  return (await fetchReceipt(by.client, id))!
}

const line = (name: string, quantity: number | null, total: number) => ({ name, quantity, unit_price_minor: null, line_total_minor: total, uncertain: false })
const charge = (kind: ReceiptBill['charges'][number]['kind'], label: string, amount: number, included = false) => ({ kind, label, amount_minor: amount, included, uncertain: false })

/** The spec's dinner: Pizza ₹400, Burger ₹200, Pasta ₹300, Cold Coffee 2 × ₹75, with every kind of charge. */
const SPICE_GARDEN: ReceiptBill = {
  merchant: 'Spice Garden',
  date: '2026-12-08',
  receipt_number: null,
  payment_method: null,
  currency: 'INR',
  items: [line('Pizza', null, 40000), line('Burger', 1, 20000), line('Pasta', 1, 30000), line('Cold Coffee', 2, 15000)],
  charges: [
    charge('tax', 'GST 5%', 5250),
    charge('service_charge', '', 10500),
    charge('discount', 'Happy hour', 21000),
    charge('delivery_fee', '', 3000),
    charge('packing_fee', 'Packing', 2100),
    charge('tax', 'CGST (in the prices)', 900, true),
    charge('discount', 'Coupon', 0),
  ],
  subtotal_minor: 105000,
  round_off_minor: 150,
  total_minor: 105000,
  uncertain_fields: [],
}

/** Pizza Asha · Burger Bilal · Pasta Esha · Cold Coffee one each for Asha and Bilal; delivery equally. */
function dinnerDraft(receipt: Receipt): SplitDraft {
  const [pizza, burger, pasta, coffee] = receipt.itemIds as [string, string, string, string]
  let d = draftForGroup(newSplitDraft(receipt), people, asha.userId)
  d = toggleItemPerson(d, pizza, ma, null)
  d = toggleItemPerson(d, burger, mb, 1)
  d = toggleItemPerson(d, pasta, me, 1)
  d = toggleItemPerson(toggleItemPerson(d, coffee, ma, 2), coffee, mb, 2)
  d = setItemSharing(d, coffee, 'units', 2)
  return setFeeDistribution(d, receipt.chargeIds[3]!, 'equal')
}

/** Calls the function directly with any body; returns its status and JSON. */
async function callFunction(body: unknown, token: string | null) {
  const { apiUrl, publishableKey } = readLocalStack()
  const response = await fetch(`${apiUrl}/functions/v1/split-receipt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: publishableKey, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: response.status, json: (await response.json()) as { id?: string; error?: { code: string; message: string } } }
}

const tokenOf = async (person: Person) => (await person.client.auth.getSession()).data.session!.access_token

/** What the database stored, read by Bilal (a member) through the Data API. */
async function stored(expenseId: string) {
  const c = bilal.client
  const [expense, participants, items, itemShares, charges, chargeShares] = await Promise.all([
    c.from('expenses').select('title, total_amount_paise, split_type, paid_by, category, expense_date').eq('id', expenseId).single(),
    c.from('expense_participants').select('member_id, share_paise').eq('expense_id', expenseId).order('position'),
    c.from('expense_bill_items').select('id, position, name, quantity, amount_paise, split_method').eq('expense_id', expenseId).order('position'),
    c.from('expense_bill_item_shares').select('item_id, member_id, weight, share_paise').eq('expense_id', expenseId),
    c.from('expense_bill_charges').select('id, position, kind, label, amount_paise, distribution').eq('expense_id', expenseId).order('position'),
    c.from('expense_bill_charge_shares').select('charge_id, member_id, share_paise').eq('expense_id', expenseId),
  ])
  for (const r of [expense, participants, items, itemShares, charges, chargeShares]) if (r.error) throw r.error
  return {
    expense: expense.data!,
    participants: participants.data!,
    items: items.data!,
    itemShares: itemShares.data!,
    charges: charges.data!,
    chargeShares: chargeShares.data!,
  }
}

const sum = (xs: number[]) => xs.reduce((t, x) => t + x, 0)

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  asha = await signUp('Asha')
  bilal = await signUp('Bilal')
  farid = await signUp('Farid')

  dinnerClub = await createGroup(asha, 'Dinner Club')
  for (const [phone, name] of [[bilal.phone, undefined], [randomIndianMobile(), 'Esha']] as const) {
    const { error } = await asha.client.rpc('add_group_member_by_phone', { p_group_id: dinnerClub, p_phone: phone, ...(name ? { p_name: name } : {}) })
    if (error) throw error
  }
  people = expenseMembers(await fetchGroupMembers(asha.client, dinnerClub))
  ma = people.find((p) => p.userId === asha.userId)!.memberId
  mb = people.find((p) => p.userId === bilal.userId)!.memberId
  me = people.find((p) => p.invited)!.memberId
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('splitting a scanned bill item by item', () => {
  let dinner: Receipt
  let dinnerId: string
  let requestId: string

  it("the spec's dinner: stored exactly as the preview showed it, adding up to the bill's total", async () => {
    dinner = await confirmedReceipt(SPICE_GARDEN)
    const draft = dinnerDraft(dinner)
    const evaluation = evaluateSplit(draft, dinner, people)
    expect(evaluation.ok).toBe(true)
    if (!evaluation.result.ok) throw new Error('expected a split')
    const preview = evaluation.result.split
    expect(sum(preview.participants.map((p) => p.totalPaise))).toBe(105000)

    requestId = randomUUID()
    dinnerId = await splitReceipt(asha.client, toSplitReceiptRequest(dinner.id, dinnerClub, requestId, draft, evaluation))
    const db = await stored(dinnerId)
    expect(db.expense).toEqual({ title: 'Spice Garden', total_amount_paise: 105000, split_type: 'RECEIPT', paid_by: ma, category: 'food', expense_date: '2026-12-08' })
    // Everyone's share, exactly the preview's, adding up to the bill.
    expect(db.participants.map((p) => [p.member_id, p.share_paise])).toEqual(preview.participants.map((p) => [p.participantId, p.totalPaise]))
    expect(sum(db.participants.map((p) => p.share_paise))).toBe(105000)
    // The receipt's lines, copied from it, with every part as the preview had it.
    expect(db.items.map((i) => [i.name, i.quantity === null ? null : Number(i.quantity), i.amount_paise, i.split_method])).toEqual([
      ['Pizza', null, 40000, 'equal'],
      ['Burger', 1, 20000, 'equal'],
      ['Pasta', 1, 30000, 'equal'],
      ['Cold Coffee', 2, 15000, 'units'],
    ])
    for (const [i, item] of db.items.entries()) {
      const shares = db.itemShares.filter((s) => s.item_id === item.id)
      expect(Object.fromEntries(shares.map((s) => [s.member_id, s.share_paise]))).toEqual(
        Object.fromEntries(preview.items[i]!.shares.map((s) => [s.participantId, s.amountPaise])),
      )
    }
    expect(db.charges.map((c) => [c.kind, c.label, c.amount_paise, c.distribution])).toEqual([
      ['tax', 'GST 5%', 5250, 'proportional'],
      ['service_charge', 'Service charge', 10500, 'proportional'],
      ['discount', 'Happy hour', -21000, 'proportional'],
      ['delivery_fee', 'Delivery fee', 3000, 'equal'],
      ['packing_fee', 'Packing', 2100, 'proportional'],
      ['round_off', 'Round-off', 150, 'proportional'],
    ])
    for (const [i, c] of db.charges.entries()) {
      const shares = db.chargeShares.filter((s) => s.charge_id === c.id)
      expect(Object.fromEntries(shares.map((s) => [s.member_id, s.share_paise]))).toEqual(
        Object.fromEntries(preview.charges[i]!.shares.map((s) => [s.participantId, s.amountPaise])),
      )
    }
    expect(sum(db.items.map((i) => i.amount_paise)) + sum(db.charges.map((c) => c.amount_paise))).toBe(105000)
  })

  it("is in the group's books once everyone in it agrees, with how each share was worked out", async () => {
    // Waiting for Bilal and Esha (Phase 8): listed, but in nobody's balance yet.
    let ledger = (await fetchGroupLedger(bilal.client, dinnerClub))!
    expect(ledger.expenses.find((e) => e.id === dinnerId)!.status).toBe('pending')
    expect(positions(ledger).get(ma)?.balancePaise ?? 0).toBe(0)
    await approveExpense(dinnerId)
    ledger = (await fetchGroupLedger(bilal.client, dinnerClub))!
    const expense = ledger.expenses.find((e) => e.id === dinnerId)!
    expect(expense.status).toBe('approved')
    expect(expense.splitType).toBe('RECEIPT')
    expect(expense.bill!.items.map((i) => i.name)).toEqual(['Pizza', 'Burger', 'Pasta', 'Cold Coffee'])
    const explained = explainExpense(expense)
    expect(explained.method).toBe('Split by receipt items')
    expect(explained.people.find((p) => p.memberId === ma)!.basis.slice(0, 2)).toEqual(['Pizza: ₹400', 'Cold Coffee (1 of 2): ₹75'])
    // Asha paid ₹1,050 and owes her share: the others owe her the rest.
    const ashaShare = expense.participants.find((p) => p.memberId === ma)!.sharePaise
    expect(positions(ledger).get(ma)!.balancePaise).toBe(105000 - ashaShare)
  })

  it('the receipt remembers the expense, and is locked', async () => {
    const receipt = (await fetchReceipt(asha.client, dinner.id))!
    expect(receipt.expense).toEqual({ id: dinnerId, groupId: dinnerClub, title: 'Spice Garden', groupName: 'Dinner Club' })
    await expect(saveReceipt(asha.client, dinner.id, SPICE_GARDEN, true)).rejects.toThrow("This receipt has been split into a group expense, so it can't be changed.")
  })

  it('a repeated request returns the same expense; a second split is refused', async () => {
    const evaluation = evaluateSplit(dinnerDraft(dinner), dinner, people)
    expect(await splitReceipt(asha.client, toSplitReceiptRequest(dinner.id, dinnerClub, requestId, dinnerDraft(dinner), evaluation))).toBe(dinnerId)
    await expect(splitReceipt(asha.client, toSplitReceiptRequest(dinner.id, dinnerClub, randomUUID(), dinnerDraft(dinner), evaluation))).rejects.toMatchObject({
      code: 'PKY28',
      message: 'This receipt has already been split into a group expense.',
    })
  })

  it('deleting the receipt keeps the expense', async () => {
    await deleteReceipt(asha.client, { id: dinner.id, photo: null })
    expect(await fetchReceipt(asha.client, dinner.id)).toBeNull()
    expect((await stored(dinnerId)).items).toHaveLength(4)
  })
})

describe('the server works it out itself', () => {
  it('amounts sent along are ignored, and only fees can be divided equally', async () => {
    const receipt = await confirmedReceipt({ ...SPICE_GARDEN, merchant: 'Sneaky' })
    const evaluation = evaluateSplit(dinnerDraft(receipt), receipt, people)
    const request = toSplitReceiptRequest(receipt.id, dinnerClub, randomUUID(), dinnerDraft(receipt), evaluation)
    const token = await tokenOf(asha)

    const gst = await callFunction({ ...request, fees: [{ chargeId: receipt.chargeIds[0], distribution: 'equal' }] }, token)
    expect(gst.status).toBe(422)
    expect(gst.json.error!.code).toBe('22023')

    const sneaky = await callFunction({ ...request, total: 1, shares: { [ma]: 1 }, participants: request.participants, amounts: [1, 2, 3] }, token)
    expect(sneaky.status).toBe(200)
    const db = await stored(sneaky.json.id!)
    expect(sum(db.participants.map((p) => p.share_paise))).toBe(105000)
    if (!evaluation.result.ok) throw new Error('expected a split')
    expect(db.participants.map((p) => p.share_paise)).toEqual(evaluation.result.split.participants.map((p) => p.totalPaise))
  })

  it('a receipt saved again since it was opened is refused as changed', async () => {
    const receipt = await confirmedReceipt({ ...SPICE_GARDEN, merchant: 'Changed' })
    const evaluation = evaluateSplit(dinnerDraft(receipt), receipt, people)
    await saveReceipt(asha.client, receipt.id, { ...SPICE_GARDEN, merchant: 'Changed' }, true)
    await expect(splitReceipt(asha.client, toSplitReceiptRequest(receipt.id, dinnerClub, randomUUID(), dinnerDraft(receipt), evaluation))).rejects.toMatchObject({
      code: 'PKY28',
      message: 'The receipt has changed since you opened it. Open it again and split it again.',
    })
  })

  it('only its owner splits a receipt, only into a group they are in, and only when signed in', async () => {
    const receipt = await confirmedReceipt({ ...SPICE_GARDEN, merchant: 'Mine' })
    const evaluation = evaluateSplit(dinnerDraft(receipt), receipt, people)
    const request = toSplitReceiptRequest(receipt.id, dinnerClub, randomUUID(), dinnerDraft(receipt), evaluation)
    // Bilal is in the group, but it isn't his receipt.
    await expect(splitReceipt(bilal.client, request)).rejects.toMatchObject({ code: '42501', message: 'You can only split your own receipts.' })
    // Farid's own receipt, into a group he isn't in.
    const his = await confirmedReceipt({ ...SPICE_GARDEN, merchant: 'Farid' }, farid)
    const hisEval = evaluateSplit(dinnerDraft(his), his, people)
    await expect(splitReceipt(farid.client, toSplitReceiptRequest(his.id, dinnerClub, randomUUID(), dinnerDraft(his), hisEval))).rejects.toMatchObject({ code: '42501' })
    expect((await callFunction(request, null)).status).toBe(401)
  })

  it('Farid, outside the group, can read none of its bills', async () => {
    const { data, error } = await farid.client.from('expense_bill_items').select('id')
    expect(error).toBeNull()
    expect(data).toEqual([])
  })
})

/* ---------- Generated bills ---------- */

/** A small seeded random number generator (mulberry32), so a failure can be replayed. */
function random(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('a batch of generated bills', () => {
  it('every one: stored as previewed, the parts adding up exactly to the total', async () => {
    const rand = random(20261209)
    const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1))
    for (let n = 0; n < 12; n++) {
      const items = Array.from({ length: int(1, 7) }, (_, i) => line(`Dish ${i + 1}`, rand() < 0.3 ? null : int(1, 4), int(1000, 60000)))
      const itemsPaise = sum(items.map((i) => i.line_total_minor))
      const charges: ReceiptBill['charges'] = []
      if (rand() < 0.8) charges.push(charge('tax', 'GST', int(0, Math.floor(itemsPaise * 0.18))))
      if (rand() < 0.5) charges.push(charge('service_charge', '', int(1, Math.floor(itemsPaise * 0.1) + 1)))
      if (rand() < 0.5) charges.push(charge('discount', 'Offer', int(0, Math.floor(itemsPaise * 0.2))))
      if (rand() < 0.4) charges.push(charge('delivery_fee', '', int(1, 9900)))
      if (rand() < 0.3) charges.push(charge('other_fee', 'Platform fee', int(1, 1500)))
      if (rand() < 0.3) charges.push(charge('tax', 'In the prices', int(1, 2000), true))
      const roundOff = rand() < 0.5 ? int(-99, 99) : null
      const signed = sum(charges.filter((c) => !c.included).map((c) => (c.kind === 'discount' ? -c.amount_minor! : c.amount_minor!)))
      // Sometimes the total says more (or less) than the lines: the difference is shared too.
      const difference = rand() < 0.3 ? int(-500, 2000) : 0
      const bill: ReceiptBill = {
        ...SPICE_GARDEN,
        merchant: `Generated ${n + 1}`,
        date: TODAY,
        items,
        charges,
        subtotal_minor: itemsPaise,
        round_off_minor: roundOff,
        total_minor: itemsPaise + signed + (roundOff ?? 0) + difference,
      }
      const receipt = await confirmedReceipt(bill)

      // Who was there (at least one), who had what, how shared; everyone with an item.
      const there = [ma, mb, me].filter(() => rand() < 0.7)
      if (there.length === 0) there.push(ma)
      let d = draftForGroup(newSplitDraft(receipt), people, asha.userId)
      d = { ...d, participants: there }
      receipt.itemIds.forEach((itemId, i) => {
        const quantity = items[i]!.quantity
        const had = there.filter(() => rand() < 0.5)
        if (had.length === 0) had.push(there[i % there.length]!)
        for (const m of had) d = toggleItemPerson(d, itemId, m, quantity)
        if (had.length >= 2) {
          const r = rand()
          if (r < 0.3 && quantity !== null && quantity >= had.length) {
            d = setItemSharing(d, itemId, 'units', quantity)
          } else if (r < 0.6) {
            d = setItemSharing(d, itemId, 'weights', quantity)
            for (const m of had) d = setItemWeight(d, itemId, m, String(int(1, 5)))
          }
        }
      })
      for (const m of there) {
        if (!Object.values(d.items).some((it) => it.people.includes(m))) d = toggleItemPerson(d, receipt.itemIds[0]!, m, items[0]!.quantity)
      }
      // Units must still add up after anyone was added: back to equal where they don't.
      receipt.itemIds.forEach((itemId, i) => {
        const it = d.items[itemId]
        if (it?.sharing === 'units' && sum(it.people.map((p) => Number(it.weights[p] ?? 0))) !== items[i]!.quantity) d = setItemSharing(d, itemId, 'equal', null)
      })
      receipt.chargeIds.forEach((chargeId, i) => {
        if (['delivery_fee', 'other_fee'].includes(charges[i]!.kind) && rand() < 0.5) d = setFeeDistribution(d, chargeId, 'equal')
      })

      const evaluation = evaluateSplit(d, receipt, people)
      if (!evaluation.result.ok) throw new Error(`bill ${n + 1}: ${JSON.stringify(evaluation.result.issues)}`)
      expect(evaluation.ok).toBe(true)
      const preview = evaluation.result.split
      const id = await splitReceipt(asha.client, toSplitReceiptRequest(receipt.id, dinnerClub, randomUUID(), d, evaluation))
      const db = await stored(id)
      expect(db.expense.total_amount_paise).toBe(bill.total_minor)
      expect(db.participants.map((p) => [p.member_id, p.share_paise])).toEqual(preview.participants.map((p) => [p.participantId, p.totalPaise]))
      expect(sum(db.participants.map((p) => p.share_paise))).toBe(bill.total_minor)
      expect(db.charges.map((c) => c.amount_paise)).toEqual(preview.charges.map((c) => c.amountPaise))
    }
  }, 120_000)
})
