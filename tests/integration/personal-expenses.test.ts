/**
 * Personal expense management (Phase 9A) through the local stack, with the app's own code and real
 * phone sign-ups: the built-in categories and categories of your own (nobody else sees or uses
 * them); category suggestions from your rules, the global rules and words; a correction saved as
 * your rule; expenses added, edited as new versions (a stale edit refused) and deleted, with every
 * version kept; a receipt attached once (never also split in a group); the history's filters on
 * what the database returns; and personal spending kept out of group balances. The full database
 * rule set is in supabase/tests/personal_expenses.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import { fetchGroupLedger, positions } from '../../src/lib/ledger'
import { deletePersonalCategory, deleteMerchantRule, fetchMerchantRules, saveMerchantRule, savePersonalCategory, suggestCategory } from '../../src/lib/personalCategories'
import {
  deletePersonalExpense,
  fetchPersonalExpenseVersions,
  filterPersonalExpenses,
  NO_EXPENSE_FILTERS,
  savePersonalExpense,
  type PersonalExpenseValues,
} from '../../src/lib/personalExpenses'
import { fetchPersonalLedger, personalTransactions, totals } from '../../src/lib/personalLedger'
import { createReceipt, fetchReceipt, saveReceipt, type Receipt, type ReceiptBill } from '../../src/lib/receipts'
import { draftForGroup, evaluateSplit, newSplitDraft, splitReceipt, toggleItemPerson, toSplitReceiptRequest } from '../../src/lib/receiptSplit'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { approveExpense, deleteReceiptPhotos, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
const users: string[] = []
const createdGroups: string[] = []

const TODAY = new Date().toISOString().slice(0, 10)
const BUILT_IN = ['food', 'groceries', 'travel', 'shopping', 'entertainment', 'education', 'healthcare', 'bills', 'rent', 'subscriptions', 'other']

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

const values = (patch: Partial<PersonalExpenseValues> = {}): PersonalExpenseValues => ({
  title: 'Coffee',
  amountPaise: 32000,
  date: TODAY,
  category: 'food',
  merchant: null,
  paymentMethod: 'upi',
  note: null,
  receiptId: null,
  ...patch,
})
const add = (person: Person, patch: Partial<PersonalExpenseValues> = {}) => savePersonalExpense(person.client, { id: null, requestId: randomUUID() }, values(patch))
const books = async (person: Person) => (await fetchPersonalLedger(person.client))!

/** A one-item bill, scanned and confirmed by Hari. */
async function confirmedReceipt(merchant: string): Promise<Receipt> {
  const bill: ReceiptBill = {
    merchant,
    date: TODAY,
    receipt_number: null,
    payment_method: 'UPI',
    currency: 'INR',
    items: [{ name: 'Masala chai', quantity: 1, unit_price_minor: null, line_total_minor: 11500, uncertain: false }],
    charges: [],
    subtotal_minor: 11500,
    round_off_minor: null,
    total_minor: 11500,
    uncertain_fields: [],
  }
  const { id } = await createReceipt(hari.client, randomUUID(), { bill, extraction: null, photo: null })
  await saveReceipt(hari.client, id, bill, true)
  return (await fetchReceipt(hari.client, id))!
}

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteReceiptPhotos(users)
  await deleteUsers(users)
  await sink?.stop()
})

describe('categories', () => {
  it('everyone has the eleven built in; categories of your own are yours alone', async () => {
    expect((await books(hari)).personalCategories.map((c) => c.id)).toEqual(BUILT_IN)

    const pets = await savePersonalCategory(hari.client, null, 'Pet care', '🐶')
    await expect(savePersonalCategory(hari.client, null, 'food', '🍕')).rejects.toThrow('“Food” is already a category.')
    const vet = await add(hari, { title: 'Vet', amountPaise: 90000, category: pets })
    expect((await books(hari)).personalCategories.at(-1)).toEqual({ id: pets, name: 'Pet care', emoji: '🐶', builtIn: false, archived: false })

    // Rahul neither sees it nor can use it.
    const { data } = await rahul.client.from('personal_categories').select('id')
    expect(data!.map((c) => c.id).sort()).toEqual([...BUILT_IN].sort())
    await expect(add(rahul, { category: pets })).rejects.toThrow('Pick one of your categories.')

    // Deleted: the expense keeps it, but it can't be picked again.
    await deletePersonalCategory(hari.client, pets)
    const after = await books(hari)
    expect(after.personalExpenses.find((e) => e.id === vet.id)!.category).toBe(pets)
    expect(after.personalCategories.at(-1)).toMatchObject({ id: pets, archived: true })
    await expect(add(hari, { category: pets })).rejects.toThrow('Pick one of your categories.')
    // Editing that expense can keep it.
    await savePersonalExpense(hari.client, { id: vet.id, baseVersion: 1 }, values({ title: 'Vet visit', amountPaise: 90000, category: pets }))
  })
})

describe('suggestions and rules', () => {
  it('suggests from the global merchants, then from words, else Other', async () => {
    expect(await suggestCategory(hari.client, 'Swiggy Instamart Pvt. Ltd.', '')).toEqual({ category: 'groceries', source: 'global', pattern: 'swiggy instamart' })
    expect(await suggestCategory(hari.client, '', 'Lunch with the team')).toEqual({ category: 'food', source: 'keyword', pattern: 'lunch' })
    expect(await suggestCategory(hari.client, 'Zzyzx Traders', '')).toEqual({ category: 'other', source: 'none', pattern: null })
  })

  it('a different pick is remembered as your rule, used first from then on, and only for you', async () => {
    expect(await suggestCategory(hari.client, 'Starbucks', '')).toMatchObject({ category: 'food', source: 'global' })
    const saved = await add(hari, { merchant: 'Starbucks', category: 'entertainment' })
    expect(saved.learned).toEqual({ merchant: 'Starbucks', category: 'entertainment' })
    expect(await suggestCategory(hari.client, 'STARBUCKS', 'Coffee')).toEqual({ category: 'entertainment', source: 'yours', pattern: 'Starbucks' })
    expect(await suggestCategory(rahul.client, 'Starbucks', '')).toMatchObject({ category: 'food', source: 'global' })
    // Agreeing with the suggestion teaches nothing.
    expect((await add(hari, { merchant: 'Swiggy', category: 'food' })).learned).toBeNull()

    const rules = await fetchMerchantRules(hari.client)
    expect(rules.map((r) => [r.merchant, r.category, r.origin])).toEqual([['Starbucks', 'entertainment', 'learned']])
    expect(await fetchMerchantRules(rahul.client)).toEqual([])
    await expect(deleteMerchantRule(rahul.client, rules[0]!.id)).rejects.toThrow('You can only change your own categories and rules.')

    // Changed by hand, then deleted: back to the global rule.
    await saveMerchantRule(hari.client, 'starbucks', 'bills')
    expect((await fetchMerchantRules(hari.client)).map((r) => [r.merchant, r.category, r.origin])).toEqual([['starbucks', 'bills', 'manual']])
    await deleteMerchantRule(hari.client, rules[0]!.id)
    expect(await suggestCategory(hari.client, 'Starbucks', '')).toMatchObject({ category: 'food', source: 'global' })
  })
})

describe('versions', () => {
  it('every change is a new version from the latest; a stale or empty edit makes none; deleting is the last', async () => {
    const { id } = await add(hari, { title: 'Books', amountPaise: 45000, category: 'education', merchant: 'Sapna' })
    const v2 = await savePersonalExpense(hari.client, { id, baseVersion: 1 }, values({ title: 'Books', amountPaise: 40000, category: 'education', merchant: 'Sapna', paymentMethod: 'cash' }))
    expect(v2).toEqual({ id, version: 2, learned: null })
    await expect(savePersonalExpense(hari.client, { id, baseVersion: 1 }, values({ title: 'Books', amountPaise: 1 }))).rejects.toThrow(/changed since you opened it/)
    expect((await savePersonalExpense(hari.client, { id, baseVersion: 2 }, values({ title: 'Books', amountPaise: 40000, category: 'education', merchant: 'Sapna', paymentMethod: 'cash' }))).version).toBe(2)
    await deletePersonalExpense(hari.client, id)

    const versions = await fetchPersonalExpenseVersions(hari.client, id)
    expect(versions.map((v) => [v.version, v.change, v.amountPaise, v.paymentMethod, v.status])).toEqual([
      [3, 'deleted', 40000, 'cash', 'deleted'],
      [2, 'edited', 40000, 'cash', 'recorded'],
      [1, 'created', 45000, 'upi', 'recorded'],
    ])
    expect(await fetchPersonalExpenseVersions(rahul.client, id)).toEqual([])
    const { error } = await hari.client.from('personal_expense_versions').delete().eq('expense_id', id)
    expect(error).not.toBeNull()
  })
})

describe('receipts', () => {
  it('a confirmed receipt is attached once, freed when the expense is deleted, and never also split in a group', async () => {
    const receipt = await confirmedReceipt('Chai Point')
    const { id } = await add(hari, { title: 'Chai', amountPaise: 11500, receiptId: receipt.id })
    expect((await fetchReceipt(hari.client, receipt.id))!.personalExpenseId).toBe(id)
    expect((await books(hari)).personalExpenses.find((e) => e.id === id)!.receiptId).toBe(receipt.id)
    await expect(add(hari, { receiptId: receipt.id })).rejects.toThrow('This receipt is already attached to another expense.')
    await expect(add(rahul, { receiptId: receipt.id })).rejects.toThrow('You can only attach your own receipts.')

    // Splitting it in a group is refused.
    const { data: group, error } = await hari.client.rpc('create_group', { p_name: 'Office', p_emoji: '💼', p_theme: 'peach', p_request_id: randomUUID() })
    if (error) throw error
    createdGroups.push(group)
    const members = expenseMembers(await fetchGroupMembers(hari.client, group))
    const me = members.find((m) => m.userId === hari.userId)!.memberId
    const draft = toggleItemPerson(draftForGroup(newSplitDraft(receipt), members, hari.userId), receipt.itemIds[0]!, me, null)
    const evaluation = evaluateSplit(draft, receipt, members)
    await expect(splitReceipt(hari.client, toSplitReceiptRequest(receipt.id, group, randomUUID(), draft, evaluation))).rejects.toMatchObject({ code: 'PKY28' })

    await deletePersonalExpense(hari.client, id)
    expect((await fetchReceipt(hari.client, receipt.id))!.personalExpenseId).toBeNull()
  })
})

describe('history', () => {
  it('filters what the database returns by date, category, merchant, amount and how you paid', async () => {
    const { id: a } = await add(hari, { title: 'Groceries', amountPaise: 120000, category: 'groceries', merchant: 'DMart', paymentMethod: 'debit_card' })
    const { id: b } = await add(hari, { title: 'Auto', amountPaise: 8000, category: 'travel', merchant: null, paymentMethod: 'cash' })
    const all = (await books(hari)).personalExpenses
    const ids = (f: Partial<typeof NO_EXPENSE_FILTERS>) => filterPersonalExpenses(all, { ...NO_EXPENSE_FILTERS, ...f }).map((e) => e.id)
    expect(ids({ merchant: 'dmart' })).toEqual([a])
    expect(ids({ method: 'cash', category: 'travel' })).toEqual([b])
    expect(ids({ min: '1000', from: TODAY, to: TODAY })).toEqual([a])
    expect(ids({ max: '100' })).toEqual([b])
  })
})

describe('kept apart from groups', () => {
  let goa: string
  let people: ExpenseMember[]

  it('personal expenses never change a group’s balances, and are added up apart from group spending', async () => {
    const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
    if (error) throw error
    goa = data
    createdGroups.push(goa)
    const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: randomIndianMobile(), p_name: 'Priya' })
    if (addError) throw addError
    people = expenseMembers(await fetchGroupMembers(hari.client, goa))
    const [mh, mp] = [people.find((p) => p.userId === hari.userId)!.memberId, people.find((p) => p.invited)!.memberId]
    const draft = { ...newExpenseDraft(), title: 'Dinner', amount: '900', paidBy: mh, participants: [mh, mp] }
    await approveExpense(await createGroupExpense(hari.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluateDraft(draft, people))))

    const before = positions((await fetchGroupLedger(hari.client, goa))!)
    const spentBefore = totals(personalTransactions(await books(hari), hari.userId).confirmed)
    await add(hari, { title: 'Dinner', amountPaise: 90000, category: 'food' })
    expect(positions((await fetchGroupLedger(hari.client, goa))!)).toEqual(before)

    const { confirmed } = personalTransactions(await books(hari), hari.userId)
    const spent = totals(confirmed)
    expect(spent.personalSpentPaise - spentBefore.personalSpentPaise).toBe(90000)
    expect(spent.groupSpentPaise).toBe(45000)
    expect(spent.spentPaise).toBe(spent.personalSpentPaise + spent.groupSpentPaise)
    const dinners = confirmed.filter((t) => t.title === 'Dinner')
    expect(dinners.map((t) => [t.scope, t.group?.name ?? null]).sort()).toEqual([
      ['group', 'Goa Trip'],
      ['personal', null],
    ])
  })
})
