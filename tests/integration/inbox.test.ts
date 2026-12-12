/**
 * The transaction inbox (Phase 11) through the local stack, with the app's own code and real phone
 * sign-ups. Hari types in a payment, then imports a bank statement read by the app's CSV reader:
 * the payment already there by reference is left out, the one typed in without a reference is
 * flagged for review. He classifies the rest (a personal expense, his share of a group dinner,
 * money in ignored), and nothing counts as spending until it's classified. Rahul sees none of it.
 * The full database rule set is in supabase/tests/transaction_inbox.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest } from '../../src/lib/expenses'
import { fetchGroupMembers } from '../../src/lib/groups'
import {
  addInboxTransaction,
  classifyInboxTransactions,
  deleteStatementImport,
  fetchInbox,
  fetchInboxTransaction,
  fetchStatementImports,
  groupDraftFromTransaction,
  importStatement,
  linkInboxTransaction,
  personalDraftFromTransaction,
  savePersonalExpenseFromInbox,
  type InboxTransaction,
} from '../../src/lib/inbox'
import { addDays } from '../../src/lib/insights'
import { readStatement } from '../../src/lib/statements/read'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack } from '../support/local-stack'
import { deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let hari: Person
let rahul: Person
let goa: string
const users: string[] = []
const createdGroups: string[] = []

const d = new Date()
const TODAY = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const ago = (n: number) => addDays(TODAY, -n)
const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

/** A made-up statement in a bank's layout: separate money-out and money-in columns, after a preamble. */
const STATEMENT = [
  'Example Bank Ltd',
  'Statement of account',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  `${dmy(ago(6))},UPI/DR/412345678901/BLUE TOKAI/YESB/bluetokai@ybl/Coffee,412345678901,${dmy(ago(6))},280.00,,"9,720.00"`,
  `${dmy(ago(5))},UPI/DR/412345678902/SWIGGY/YESB/swiggy@ybl/Payment,412345678902,${dmy(ago(5))},450.00,,"9,270.00"`,
  `${dmy(ago(4))},POS 512345XXXXXX1234 UBER INDIA,000000000000,${dmy(ago(4))},120.00,,"9,150.00"`,
  `${dmy(ago(3))},UPI/DR/412345678904/TOIT BREWPUB/HDFC/toit@okhdfc/Dinner,412345678904,${dmy(ago(3))},"3,000.00",,"6,150.00"`,
  `${dmy(ago(2))},NEFT-HDFCN52026110512345-ACME TECHNOLOGIES PVT LTD-SALARY,HDFCN52026110512345,${dmy(ago(2))},,"85,000.00","91,150.00"`,
  'Total,,,,"3,850.00","85,000.00",',
].join('\r\n')

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  hari = await signUp('Hari')
  rahul = await signUp('Rahul')
  const { data, error } = await hari.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  goa = data
  createdGroups.push(goa)
  const { error: addError } = await hari.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: rahul.phone })
  if (addError) throw addError
}, 60_000)

afterAll(async () => {
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await sink?.stop()
})

describe('transaction inbox', () => {
  let importId: string
  const byName = (list: InboxTransaction[], name: string) => list.find((t) => t.counterparty === name)!

  it('a typed-in payment, then a statement: certain duplicates left out, uncertain ones flagged', async () => {
    // Paid at Blue Tokai (reference noted), and Swiggy (no reference), typed in from the payment app.
    await addInboxTransaction(hari.client, randomUUID(), { direction: 'debit', amountPaise: 28_000, date: ago(6), counterparty: 'Blue Tokai', reference: '412345678901', description: null })
    await addInboxTransaction(hari.client, randomUUID(), { direction: 'debit', amountPaise: 45_000, date: ago(5), counterparty: 'Swiggy', reference: null, description: null })

    const { layout, read } = readStatement(STATEMENT, TODAY)
    expect(layout?.formatId).toBe('split_columns')
    expect(read!.rows).toHaveLength(5)
    const result = await importStatement(hari.client, randomUUID(), { fileName: 'statement.csv', formatId: layout!.formatId, accountLabel: 'Savings', rows: read!.rows })
    importId = result.importId
    expect(result).toMatchObject({ added: 4, skipped: 1, flagged: 1, skippedLines: [4] })

    const dupes = await fetchInbox(hari.client, 'duplicates', 50)
    expect(dupes.counts).toEqual({ open: 6, duplicates: 1, done: 0, ignored: 0 })
    expect(dupes.transactions).toHaveLength(1)
    expect(dupes.transactions[0]).toMatchObject({ source: 'csv', counterparty: 'Swiggy', reference: '412345678902', duplicateOf: { source: 'manual', counterparty: 'Swiggy' } })

    // The same statement again adds nothing.
    const again = await importStatement(hari.client, randomUUID(), { fileName: 'statement.csv', formatId: layout!.formatId, accountLabel: 'Savings', rows: read!.rows })
    expect(again).toMatchObject({ added: 1, skipped: 4, flagged: 1 })
    // (The Uber line has no usable reference, so it can only be flagged: never dropped.)
    const flagged = await fetchInbox(hari.client, 'duplicates', 50)
    expect(flagged.transactions.map((t) => t.counterparty).sort()).toEqual(['Swiggy', 'Uber India'])
    await classifyInboxTransactions(hari.client, flagged.transactions.map((t) => t.id), 'duplicate')
  })

  it('classifying: Personal, Group, Ignore; only the expenses count', async () => {
    const open = (await fetchInbox(hari.client, 'open', 50)).transactions
    expect(open.map((t) => t.counterparty).sort()).toEqual(['Acme Technologies Pvt Ltd', 'Blue Tokai', 'Swiggy', 'Toit Brewpub', 'Uber India'])

    // Personal: the Uber ride, from the form's starting values.
    const uber = byName(open, 'Uber India')
    const draft = personalDraftFromTransaction(uber, TODAY, 'cash')
    expect(draft).toMatchObject({ title: 'Uber India', amount: '120', date: ago(4), paymentMethod: 'debit_card' })
    const saved = await savePersonalExpenseFromInbox(hari.client, uber.id, randomUUID(), {
      title: draft.title,
      amountPaise: 12_000,
      date: draft.date,
      category: 'travel',
      merchant: draft.merchant,
      paymentMethod: 'debit_card',
      note: null,
      receiptId: null,
    })
    expect((await fetchInboxTransaction(hari.client, uber.id))?.personalExpense).toMatchObject({ id: saved.id, title: 'Uber India', amountPaise: 12_000 })

    // Group: the dinner at Toit, added to Goa Trip through the Edge Function, then linked.
    const toit = byName(open, 'Toit Brewpub')
    const people = expenseMembers(await fetchGroupMembers(hari.client, goa))
    const gd = { ...groupDraftFromTransaction(toit, newExpenseDraft(TODAY), TODAY), category: 'food' as const, paidBy: people.find((p) => p.userId === hari.userId)!.memberId, participants: people.map((p) => p.memberId) }
    const expenseId = await createGroupExpense(hari.client, toCreateExpenseRequest(goa, randomUUID(), gd, evaluateDraft(gd, people)))
    await linkInboxTransaction(hari.client, toit.id, 'group', expenseId)
    expect((await fetchInboxTransaction(hari.client, toit.id))?.groupExpense).toMatchObject({ id: expenseId, groupName: 'Goa Trip', amountPaise: 300_000 })

    // Ignore: the salary.
    await classifyInboxTransactions(hari.client, [byName(open, 'Acme Technologies Pvt Ltd').id], 'ignore')

    const after = await fetchInbox(hari.client, 'done', 50)
    expect(after.counts).toEqual({ open: 2, duplicates: 0, done: 2, ignored: 3 })
    // Only the expense he saved is a personal expense: nothing in the inbox counts by itself.
    const { data: personal } = await hari.client.from('personal_expenses').select('id, amount_paise')
    expect(personal).toEqual([{ id: saved.id, amount_paise: 12_000 }])
  })

  it('is his alone', async () => {
    const mine = (await fetchInbox(hari.client, 'open', 50)).transactions
    expect((await fetchInbox(rahul.client, 'open', 50)).counts).toEqual({ open: 0, duplicates: 0, done: 0, ignored: 0 })
    expect(await fetchInboxTransaction(rahul.client, mine[0]!.id)).toBeNull()
    expect(await fetchStatementImports(rahul.client)).toEqual([])
    const { data } = await rahul.client.from('inbox_transactions').select('id')
    expect(data).toEqual([])
    await expect(classifyInboxTransactions(rahul.client, [mine[0]!.id], 'ignore')).rejects.toThrow('You can only sort your own transactions.')
    await expect(linkInboxTransaction(hari.client, mine.find((t) => t.direction === 'debit')!.id, 'personal', randomUUID())).rejects.toThrow('You can only link one of your own expenses.')
  })

  it('removing the import keeps what was classified', async () => {
    const imports = await fetchStatementImports(hari.client)
    expect(imports.find((i) => i.id === importId)).toMatchObject({ fileName: 'statement.csv', accountLabel: 'Savings', added: 4, skipped: 1, classified: 2 })
    const done = await deleteStatementImport(hari.client, importId)
    expect(done).toEqual({ removed: 2, kept: 2 })
    const left = await fetchInbox(hari.client, 'done', 50)
    expect(left.transactions.map((t) => [t.counterparty, t.status, t.import])).toEqual(
      expect.arrayContaining([
        ['Uber India', 'personal', null],
        ['Toit Brewpub', 'group', null],
      ]),
    )
  })
})
