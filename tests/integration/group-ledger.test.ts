/**
 * The group ledger through the local stack: expenses saved with the app's own code (through the
 * create-group-expense Edge Function) post balanced journal entries, and the app's ledger code
 * (fetchGroupLedger and what it works out) reads them back through the real Data API. Covers the
 * spec's ₹900 dinner, balances matching list_my_groups, corrections by reversal, pending expenses,
 * who can read the books (and that nobody can write them), and the live "ledger" signal. The full
 * database rule set is in supabase/tests/group_ledger.test.sql.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type pg from 'pg'
import { correctGroupExpense } from '../../src/lib/approvals'
import { createGroupExpense, evaluateDraft, expenseMembers, newExpenseDraft, toCreateExpenseRequest, type ExpenseDraft, type ExpenseMember } from '../../src/lib/expenses'
import { fetchGroupMembers, listMyGroups } from '../../src/lib/groups'
import { debts, entriesInForce, expenseHistory, fetchGroupLedger, ledgerTotals, memberLedger, positions } from '../../src/lib/ledger'
import { SmsSink } from '../support/sms-sink'
import { randomIndianMobile, readLocalStack } from '../support/local-stack'
import { anonClient, approveExpense, dbClient, deleteTestGroups, deleteUsers, signInWithPhone, type Client } from './helpers'

type Person = { client: Client; userId: string; phone: string }

let sink: SmsSink
let db: pg.Client
let hari: Person
let rahul: Person
let sam: Person
const users: string[] = []
const createdGroups: string[] = []
const channels: [Client, RealtimeChannel][] = []

let goa: string
let people: ExpenseMember[]
/** Memberships in Goa Trip: Hari, Rahul, and Priya (invited by phone, not on Pocky yet). */
let mh: string, mr: string, mp: string
let dinner: string

async function signUp(name: string): Promise<Person> {
  const { client, user, phone } = await signInWithPhone(sink)
  users.push(user.id)
  const { error } = await client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', user.id)
  if (error) throw error
  return { client, userId: user.id, phone }
}

async function save(d: Partial<ExpenseDraft>, by: Person = hari, groupId = goa, members = people, { approve = true } = {}) {
  const full: ExpenseDraft = { ...newExpenseDraft(), title: 'Expense', paidBy: mh, participants: [mh, mr, mp], ...d }
  const evaluation = evaluateDraft(full, members)
  expect(evaluation.issues).toEqual([])
  const id = await createGroupExpense(by.client, toCreateExpenseRequest(groupId, randomUUID(), full, evaluation))
  // Everyone in it agrees (Phase 8): only then is it in the books.
  if (approve) await approveExpense(id, db)
  return id
}

const ledgerFor = async (person: Person, groupId = goa) => (await fetchGroupLedger(person.client, groupId))!
const balanceIn = async (person: Person, groupId = goa) => (await listMyGroups(person.client)).find((g) => g.id === groupId)!

beforeAll(async () => {
  sink = new SmsSink(readLocalStack().sinkSecret)
  await sink.start()
  db = await dbClient()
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
  for (const [client, channel] of channels) await client.removeChannel(channel)
  if (createdGroups.length) await deleteTestGroups('id = any($1::uuid[])', [createdGroups])
  await deleteUsers(users)
  await db?.end()
  await sink?.stop()
})

describe('the books', () => {
  it('the spec’s dinner: Hari pays ₹900 for three; one balanced entry; Hari +₹600, Rahul and Priya −₹300', async () => {
    dinner = await save({ title: 'Dinner', amount: '900' })
    const ledger = await ledgerFor(hari)
    const [entry, ...rest] = ledger.entries
    expect(rest).toEqual([])
    expect(entry).toMatchObject({ kind: 'expense', expenseId: dinner, reversesEntryId: null, description: 'Dinner' })
    expect(entry!.postings).toEqual([
      { memberId: mh, kind: 'paid', amountPaise: 90_000 },
      { memberId: mh, kind: 'share', amountPaise: -30_000 },
      { memberId: mr, kind: 'share', amountPaise: -30_000 },
      { memberId: mp, kind: 'share', amountPaise: -30_000 },
    ])
    expect(entry!.postings.reduce((s, p) => s + p.amountPaise, 0)).toBe(0)
    const p = positions(ledger)
    expect([p.get(mh)!.balancePaise, p.get(mr)!.balancePaise, p.get(mp)!.balancePaise]).toEqual([60_000, -30_000, -30_000])
    expect(debts(ledger).map((d) => [d.fromId, d.toId, d.amountPaise]).sort()).toEqual(
      [
        [mp, mh, 30_000],
        [mr, mh, 30_000],
      ].sort(),
    )
    // The invited person is named, and the expense is there with its shares.
    expect(ledger.members.find((m) => m.memberId === mp)).toMatchObject({ name: 'Priya', status: 'pending', userId: null })
    expect(ledger.expenses[0]).toMatchObject({ id: dinner, status: 'approved', totalPaise: 90_000, splitType: 'SPLIT', paidBy: mh })
  })

  it('every member reads the same books, and the group list’s balances are their postings', async () => {
    await save({ title: 'Cab', amount: '100.01', paidBy: mr, participants: [mh, mr] })
    const [forHari, forRahul] = await Promise.all([ledgerFor(hari), ledgerFor(rahul)])
    expect(forRahul).toEqual(forHari)
    const p = positions(forHari)
    expect((await balanceIn(hari)).myBalancePaise).toBe(p.get(mh)!.balancePaise)
    expect((await balanceIn(rahul)).myBalancePaise).toBe(p.get(mr)!.balancePaise)
    expect(await balanceIn(hari)).toMatchObject({ totalSpentPaise: 100_001, myPaidPaise: 90_000 })
    expect(ledgerTotals(forHari)).toMatchObject({ approvedPaise: 100_001, approvedCount: 2, balancesPaise: 0 })
    // What others owe Rahul less what he owes is his balance; his statement ends there.
    const rahulsLedger = memberLedger(forHari, mr)
    expect(rahulsLedger.owedToThemPaise - rahulsLedger.theyOwePaise).toBe(p.get(mr)!.balancePaise)
    expect(rahulsLedger.statement.at(-1)!.balancePaise).toBe(p.get(mr)!.balancePaise)
  })

  it('a correction is a reversal and a new entry once it is approved; the original stays', async () => {
    // Hari corrects the dinner (version 2): nothing changes in the books until everyone agrees.
    const draft: ExpenseDraft = {
      ...newExpenseDraft(),
      title: 'Dinner',
      amount: '900',
      paidBy: mh,
      participants: [mh, mr, mp],
      splitType: 'UNEQUAL',
      amounts: { [mh]: '300', [mr]: '200', [mp]: '400' },
    }
    const evaluation = evaluateDraft(draft, people)
    expect(evaluation.issues).toEqual([])
    const corrected = await correctGroupExpense(hari.client, toCreateExpenseRequest(goa, randomUUID(), draft, evaluation), {
      expenseId: dinner,
      baseVersion: 1,
      changeNote: 'Priya had the lobster',
    })
    expect(corrected).toEqual({ id: dinner, version: 2, status: 'pending' })
    expect(expenseHistory(await ledgerFor(rahul), dinner).map((e) => e.kind)).toEqual(['expense'])
    await approveExpense(dinner, db)

    const ledger = await ledgerFor(rahul)
    const history = expenseHistory(ledger, dinner)
    expect(history.map((e) => e.kind)).toEqual(['expense', 'reversal', 'expense'])
    expect(history[1]!.reversesEntryId).toBe(history[0]!.id)
    expect(history[1]!.postings).toEqual(history[0]!.postings.map((p) => ({ ...p, amountPaise: -p.amountPaise })))
    expect(history[2]!.postings.find((p) => p.memberId === mr)!.amountPaise).toBe(-20_000)
    const p = positions(ledger)
    expect(p.get(mp)!.balancePaise).toBe(-40_000)
    expect((await balanceIn(rahul)).myBalancePaise).toBe(p.get(mr)!.balancePaise)
  })

  it('a pending expense is listed but not posted, and counts once everyone in it agrees', async () => {
    const before = await balanceIn(hari)
    const snacks = await save({ title: 'Snacks', amount: '300' }, hari, goa, people, { approve: false })
    let ledger = await ledgerFor(hari)
    expect(ledger.expenses.find((e) => e.id === snacks)).toMatchObject({ status: 'pending', latestVersion: 1, approvedVersion: null })
    expect(ledger.expenses.find((e) => e.id === snacks)!.review).toMatchObject({ version: 1, status: 'pending', approvers: [mh, mr, mp] })
    expect(entriesInForce(ledger).some((e) => e.expenseId === snacks)).toBe(false)
    expect(ledgerTotals(ledger)).toMatchObject({ pendingPaise: 30_000, pendingCount: 1, approvedPaise: 100_001 })
    expect(await balanceIn(hari)).toMatchObject({ myBalancePaise: before.myBalancePaise, totalSpentPaise: before.totalSpentPaise })

    await approveExpense(snacks, db)
    ledger = await ledgerFor(hari)
    expect(expenseHistory(ledger, snacks).map((e) => e.kind)).toEqual(['expense'])
    expect(await balanceIn(hari)).toMatchObject({ myBalancePaise: before.myBalancePaise + 20_000, totalSpentPaise: before.totalSpentPaise + 30_000 })
  })

  it('nobody can rewrite the books, not even the database owner', async () => {
    await expect(db.query('update public.postings set amount_paise = 1 where group_id = $1', [goa])).rejects.toMatchObject({ code: 'PKY16' })
    await expect(db.query('delete from public.journal_entries where group_id = $1', [goa])).rejects.toMatchObject({ code: 'PKY16' })
    // A posting that leaves an entry unbalanced is refused when it commits.
    const { rows } = await db.query<{ id: string; account_id: string }>(
      `select j.id, a.id as account_id from public.journal_entries j join public.accounts a on a.group_id = j.group_id
        where j.group_id = $1 and not exists (select 1 from public.postings p where p.entry_id = j.id and p.account_id = a.id) limit 1`,
      [goa],
    )
    await expect(
      db.query("insert into public.postings (entry_id, group_id, account_id, kind, amount_paise) values ($1, $2, $3, 'share', -1)", [rows[0]!.id, goa, rows[0]!.account_id]),
    ).rejects.toMatchObject({ code: 'PKY15' })
  })
})

describe('who can read the books', () => {
  it('members read them; outsiders and signed-out visitors can’t; nobody writes them through the API', async () => {
    expect(await fetchGroupLedger(sam.client, goa)).toBeNull()
    for (const table of ['journal_entries', 'postings', 'accounts'] as const) {
      const outsider = await sam.client.from(table).select('id').eq('group_id', goa)
      expect(outsider.error).toBeNull()
      expect(outsider.data).toEqual([])
      const member = await rahul.client.from(table).select('id').eq('group_id', goa)
      expect(member.data!.length).toBeGreaterThan(0)
    }
    const anon = await anonClient().rpc('get_group_ledger', { p_group_id: goa })
    expect(anon.error).not.toBeNull()

    const { data: entry } = await rahul.client.from('journal_entries').select('id').eq('group_id', goa).limit(1).single()
    const update = await rahul.client.from('journal_entries').update({ description: 'Free dinner' }).eq('id', entry!.id).select()
    expect(update.error?.code).toBe('42501')
    const del = await rahul.client.from('postings').delete().eq('group_id', goa).select()
    expect(del.error?.code).toBe('42501')
  })

  it('members who owe can’t leave until they settle up', async () => {
    expect((await balanceIn(rahul)).myBalancePaise).not.toBe(0)
    const { error } = await rahul.client.rpc('leave_group', { p_group_id: goa })
    expect(error?.code).toBe('PKY01')
  })
})

describe('live updates', () => {
  it('members hear "ledger" when something is posted', async () => {
    const received: string[] = []
    const channel = rahul.client.channel(`group:${goa}`, { config: { private: true } })
    channels.push([rahul.client, channel])
    channel.on('broadcast', { event: 'ledger' }, () => received.push('ledger'))
    const status = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('NO ANSWER'), 10_000)
      channel.subscribe((state) => {
        if (state === 'SUBSCRIBED' || state === 'CHANNEL_ERROR' || state === 'TIMED_OUT') {
          clearTimeout(timer)
          resolve(state)
        }
      })
    })
    expect(status).toBe('SUBSCRIBED')
    // The local Realtime server may take a moment to start streaming after SUBSCRIBED.
    for (let i = 0; i < 30 && !received.includes('ledger'); i++) {
      await save({ title: `Snack ${i}`, amount: '20', participants: [mh] })
      await new Promise((r) => setTimeout(r, 500))
    }
    expect(received).toContain('ledger')
  }, 60_000)
})
