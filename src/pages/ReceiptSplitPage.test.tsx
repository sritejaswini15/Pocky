import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import type { ReceiptBill } from '../lib/receipts'

/**
 * Spice Garden, the spec's dinner: Pizza ₹400, Burger ₹200, Pasta ₹300, Cold Coffee 2 × ₹75; GST 5%,
 * a 10% service charge, ₹210 off, ₹30 delivery, and CGST already in the prices: ₹1,027.50.
 */
const SPICE_GARDEN: ReceiptBill = {
  merchant: 'Spice Garden',
  date: '2026-12-08',
  receipt_number: null,
  payment_method: null,
  currency: 'INR',
  items: [
    { name: 'Pizza', quantity: null, unit_price_minor: null, line_total_minor: 40000, uncertain: false },
    { name: 'Burger', quantity: 1, unit_price_minor: 20000, line_total_minor: 20000, uncertain: false },
    { name: 'Pasta', quantity: 1, unit_price_minor: 30000, line_total_minor: 30000, uncertain: false },
    { name: 'Cold Coffee', quantity: 2, unit_price_minor: 7500, line_total_minor: 15000, uncertain: false },
  ],
  charges: [
    { kind: 'tax', label: 'GST 5%', amount_minor: 5250, included: false, uncertain: false },
    { kind: 'service_charge', label: '', amount_minor: 10500, included: false, uncertain: false },
    { kind: 'discount', label: 'Happy hour', amount_minor: 21000, included: false, uncertain: false },
    { kind: 'delivery_fee', label: '', amount_minor: 3000, included: false, uncertain: false },
    { kind: 'tax', label: 'CGST', amount_minor: 900, included: true, uncertain: false },
  ],
  subtotal_minor: 105000,
  round_off_minor: null,
  total_minor: 102750,
  uncertain_fields: [],
}

const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul', joined_at: '2026-12-02T10:00:00Z' })
const PRIYA = makeMemberRow({ full_name: 'Priya', status: 'pending', joined_at: null, phone_last4: '0005' })

function signedIn() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Asha', onboarding_completed: true }) })
}

function setUp({ bill = SPICE_GARDEN, status = 'confirmed' as 'confirmed' | 'review' } = {}) {
  const fake = signedIn()
  const g = fake.groups.seed(makeGroupRow({ name: 'Dinner Club', emoji: '🍕', created_by: TEST_USER_ID }), { members: [ME, RAHUL, PRIYA] })
  const r = fake.receipts.seed({ status, confirmed_at: status === 'confirmed' ? '2026-12-08T20:00:00Z' : null }, { bill, photo: false })
  return { fake, g, r }
}

const at = () => screen.getByTestId('location').textContent
const preview = () => screen.getByRole('region', { name: 'Who owes what' })
const status = () => within(preview()).getByTestId('split-status')
const whoHad = (item: string) => screen.getByRole('group', { name: `Who had ${item}?` })
const personCard = (name: RegExp | string) => within(preview()).getByRole('listitem', { name })

async function giveOut(user: ReturnType<typeof userEvent.setup>, item: string, ...people: (RegExp | string)[]) {
  for (const p of people) await user.click(within(whoHad(item)).getByRole('button', { name: p }))
}

beforeEach(() => {
  stubAuthSettings()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T12:00:00+05:30') })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('ReceiptSplitPage', () => {
  it('splits a scanned bill item by item; the parts add up exactly to the total; saved as a group expense', async () => {
    const user = userEvent.setup()
    const { fake, g, r } = setUp()
    const view = renderApp(`/app/receipts/${r.id}`, fake)

    // From the confirmed receipt.
    await user.click(await screen.findByRole('link', { name: /Split by item/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Split by item' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Split Spice Garden · Pocky'))
    // The only group is chosen; you paid; everyone was there; nothing given out yet.
    expect(screen.getByLabelText('Group')).toHaveValue(g.id)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    expect(screen.getByLabelText('What was it for?')).toHaveValue('Spice Garden')
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-08')
    expect(within(screen.getByRole('group', { name: 'Who was there?' })).getAllByRole('button', { pressed: true })).toHaveLength(3)
    expect(status()).toHaveTextContent('4 items still to give out (₹1,050)')
    expect(within(preview()).getByTestId('split-total')).toHaveTextContent('₹1,027.50')

    // Pizza: you · Burger: Rahul · Pasta: Priya · Cold Coffee: you and Rahul, one each.
    await giveOut(user, 'Pizza', 'You')
    expect(personCard('You')).toHaveTextContent('Items so far ₹400')
    await giveOut(user, 'Burger', 'Rahul')
    await giveOut(user, 'Pasta', /Priya/)
    await giveOut(user, 'Cold Coffee', 'You', 'Rahul')
    const coffee = screen.getByRole('group', { name: 'How is Cold Coffee shared?' })
    await user.click(within(coffee).getByRole('radio', { name: 'By quantity' }))
    expect(within(coffee).getByRole('textbox', { name: 'Cold Coffee: your quantity' })).toHaveValue('1')
    expect(within(coffee).getByRole('textbox', { name: "Cold Coffee: Rahul's quantity" })).toHaveValue('1')
    expect(within(coffee).getByText('2 of 2 given out')).toBeInTheDocument()
    // Only fees can be divided equally: delivery, ₹10 each.
    expect(screen.queryByRole('group', { name: 'How is GST 5% divided?' })).not.toBeInTheDocument()
    await user.click(within(screen.getByRole('group', { name: 'How is Delivery fee divided?' })).getByRole('radio', { name: 'Equally' }))
    expect(screen.getByText('Already in the prices, so not added again: CGST ₹9.')).toBeInTheDocument()

    // Everyone's part, line by line, adding up to the bill.
    expect(within(preview()).getByTestId('split-adds-up')).toHaveTextContent("Adds up to ₹1,027.50, the bill's total")
    const totals = within(preview()).getAllByTestId('split-person-total').map((el) => el.textContent)
    expect(totals).toEqual(['₹461.25', '₹271.25', '₹295'])
    const mine = personCard('You')
    for (const line of ['Pizza₹400', 'Cold Coffee(1 of 2)₹75', 'Subtotal₹475', 'Tax₹23.75', 'Service charge₹47.50', 'Fees₹10', 'Discount−₹95', 'Owes₹461.25']) {
      expect(mine.textContent).toContain(line)
    }

    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    await waitFor(() => expect(at()).toBe(`/app/groups/${g.id}`))
    expect(await screen.findByText('🍜 Spice Garden added to Dinner Club')).toBeInTheDocument()

    // Sent: who had what, never an amount. The server worked the parts out from the stored receipt.
    const call = fake.functions.invoke.mock.calls.find(([name]) => name === 'split-receipt')!
    expect(JSON.stringify(call[1])).not.toMatch(/paise|amount|total/i)
    expect(fake.groups.expenses).toHaveLength(1)
    const saved = fake.groups.expenses[0]!
    expect(saved.args).toMatchObject({
      p_split_type: 'RECEIPT',
      p_title: 'Spice Garden',
      p_paid_by: ME.member_id,
      p_participants: [
        { member_id: ME.member_id, share_paise: 46125 },
        { member_id: RAHUL.member_id, share_paise: 27125 },
        { member_id: PRIYA.member_id, share_paise: 29500 },
      ],
    })
    expect(saved.total_paise).toBe(102750)
    expect(saved.bill!.items.map((i) => [i.name, i.split_method, i.shares.map((s) => s.share_paise)])).toEqual([
      ['Pizza', 'equal', [40000]],
      ['Burger', 'equal', [20000]],
      ['Pasta', 'equal', [30000]],
      ['Cold Coffee', 'units', [7500, 7500]],
    ])
    expect(saved.bill!.charges.map((c) => [c.label, c.amount_paise, c.distribution])).toEqual([
      ['GST 5%', 5250, 'proportional'],
      ['Service charge', 10500, 'proportional'],
      ['Happy hour', -21000, 'proportional'],
      ['Delivery fee', 3000, 'equal'],
    ])
    expect(fake.receipts.receipts[0]!.expense_id).toBe(saved.id)

    // The receipt now says where it went, and can't be changed.
    view.unmount()
    renderApp(`/app/receipts/${r.id}`, fake)
    expect(await screen.findByTestId('receipt-split-into')).toHaveTextContent('Split into “Spice Garden” in Dinner Club.')
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the group' })).toHaveAttribute('href', `/app/groups/${g.id}`)
  })

  it("says what's still missing, and can share the rest with everyone", async () => {
    const user = userEvent.setup()
    const { fake, r } = setUp()
    renderApp(`/app/receipts/${r.id}/split`, fake)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))

    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    expect(screen.getAllByText('Who had this?')).toHaveLength(4)
    expect(screen.getByText('4 items still to give out (₹1,050).')).toBeInTheDocument()
    // The first thing to fix gets the focus.
    expect(document.activeElement).toHaveAttribute('data-testid', 'split-item')
    expect(fake.groups.expenses).toHaveLength(0)

    await giveOut(user, 'Pizza', 'You')
    await user.click(screen.getByRole('button', { name: 'Share the rest with everyone' }))
    expect(screen.queryByText('Who had this?')).not.toBeInTheDocument()
    expect(within(whoHad('Pizza')).getByRole('button', { name: 'You', pressed: true })).toBeInTheDocument()
    expect(within(whoHad('Pasta')).getByRole('button', { name: 'Everyone', pressed: true })).toBeInTheDocument()
    expect(within(preview()).getByTestId('split-adds-up')).toBeInTheDocument()
    const totals = within(preview())
      .getAllByTestId('split-person-total')
      .map((el) => Number(el.textContent!.replace(/[₹,]/g, '')) * 100)
    expect(Math.round(totals.reduce((sum, t) => sum + t, 0))).toBe(102750)

    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    await waitFor(() => expect(fake.groups.expenses).toHaveLength(1))
  })

  it("someone who had nothing is named, and can be taken out of the bill", async () => {
    const user = userEvent.setup()
    const { fake, r } = setUp()
    renderApp(`/app/receipts/${r.id}/split`, fake)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))

    await giveOut(user, 'Pizza', 'You')
    await giveOut(user, 'Burger', 'You')
    await giveOut(user, 'Pasta', 'Rahul')
    await giveOut(user, 'Cold Coffee', 'Rahul')
    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    const who = screen.getByRole('group', { name: 'Who was there?' })
    expect(within(who).getByText("Priya hasn't had anything. Give them an item, or take them out of the bill.")).toBeInTheDocument()
    expect(document.activeElement).toBe(who)

    await user.click(within(who).getByRole('button', { name: /Priya/ }))
    expect(within(whoHad('Pasta')).queryByRole('button', { name: /Priya/ })).not.toBeInTheDocument()
    expect(within(preview()).queryByRole('listitem', { name: /Priya/ })).not.toBeInTheDocument()
    expect(within(preview()).getByTestId('split-adds-up')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    await waitFor(() => expect(fake.groups.expenses).toHaveLength(1))
    expect(fake.groups.expenses[0]!.args.p_participants.map((p) => p.member_id)).toEqual([ME.member_id, RAHUL.member_id])
  })

  it('a ₹0 line can stay with nobody; what the lines don’t explain is shared in proportion', async () => {
    const user = userEvent.setup()
    // ₹10 more than the lines: a charge that wasn't printed.
    const bill: ReceiptBill = {
      ...SPICE_GARDEN,
      merchant: 'Chai Point',
      items: [
        { name: 'Chai', quantity: 3, unit_price_minor: 3000, line_total_minor: 9000, uncertain: false },
        { name: 'Water', quantity: 1, unit_price_minor: 0, line_total_minor: 0, uncertain: false },
      ],
      charges: [],
      subtotal_minor: 9000,
      total_minor: 10000,
    }
    const { fake, r } = setUp({ bill })
    renderApp(`/app/receipts/${r.id}/split`, fake)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    expect(screen.getByText('Not itemised on the bill')).toBeInTheDocument()
    expect(screen.getByText('₹0, so nobody needs to have it.')).toBeInTheDocument()

    await user.click(within(screen.getByRole('group', { name: 'Who was there?' })).getByRole('button', { name: /Priya/ }))
    await giveOut(user, 'Chai', 'You', 'Rahul')
    await user.click(within(screen.getByRole('group', { name: 'How is Chai shared?' })).getByRole('radio', { name: 'By quantity' }))
    // 3 between two: 2 and 1 to start.
    expect(screen.getByRole('textbox', { name: 'Chai: your quantity' })).toHaveValue('2')
    await user.click(screen.getByRole('button', { name: 'Less Chai for You' }))
    expect(screen.getByText('2 of 3 given out')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'More Chai for Rahul' }))
    expect(screen.getByText('3 of 3 given out')).toBeInTheDocument()
    expect(within(preview()).getAllByTestId('split-person-total').map((el) => el.textContent)).toEqual(['₹33.33', '₹66.67'])
    expect(personCard('Rahul').textContent).toContain('Not itemised on the bill₹6.67')

    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    await waitFor(() => expect(fake.groups.expenses).toHaveLength(1))
    expect(fake.groups.expenses[0]!.bill!.items[1]).toMatchObject({ name: 'Water', split_method: null, shares: [] })
    expect(fake.groups.expenses[0]!.bill!.charges).toMatchObject([{ kind: 'difference', label: 'Not itemised on the bill', amount_paise: 1000 }])
  })

  it('starts again when the receipt was changed elsewhere meanwhile', async () => {
    const user = userEvent.setup()
    const { fake, r } = setUp()
    renderApp(`/app/receipts/${r.id}/split`, fake)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    await user.click(screen.getByRole('button', { name: 'Share the rest with everyone' }))

    // Saved again in another tab: its lines have new ids.
    for (const item of fake.receipts.itemsOf(r.id)) item.id = item.id.replace(/.$/, (c) => (c === '9' ? '0' : String(Number(c) + 1)))
    await user.click(screen.getByRole('button', { name: 'Add to Dinner Club' }))
    expect(await screen.findByText('The receipt has changed since you opened it. Open it again and split it again.')).toBeInTheDocument()
    await waitFor(() => expect(status()).toHaveTextContent('4 items still to give out'))
    expect(fake.groups.expenses).toHaveLength(0)
  })

  it('needs a group to be chosen when there are several', async () => {
    const user = userEvent.setup()
    const { fake, r } = setUp()
    const flat = fake.groups.seed(makeGroupRow({ name: 'Flat', emoji: '🏠', created_by: TEST_USER_ID }), { members: [ME, RAHUL] })
    renderApp(`/app/receipts/${r.id}/split`, fake)
    expect(await screen.findByLabelText('Group')).toHaveValue('')
    expect(screen.getAllByText('Choose a group first.').length).toBeGreaterThan(0)

    await user.click(screen.getByRole('button', { name: 'Add to the group' }))
    expect(screen.getByText('Choose a group.')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('Group'), flat.id)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    expect(within(screen.getByRole('group', { name: 'Who was there?' })).getAllByRole('button')).toHaveLength(2)
    expect(at()).toBe(`/app/receipts/${r.id}/split`)
  })

  it("won't split a receipt that isn't confirmed, isn't in rupees, or is split already", async () => {
    const review = setUp({ status: 'review' })
    const first = renderApp(`/app/receipts/${review.r.id}/split`, review.fake)
    expect(await screen.findByText(/Check and confirm the receipt first/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Add to/ })).not.toBeInTheDocument()
    first.unmount()

    const usd = setUp({ bill: { ...SPICE_GARDEN, currency: 'USD' } })
    const second = renderApp(`/app/receipts/${usd.r.id}/split`, usd.fake)
    expect(await screen.findByText(/This bill is in USD/)).toBeInTheDocument()
    second.unmount()

    const split = setUp()
    Object.assign(split.r, { expense_id: 'e1', split: { id: 'e1', group_id: split.g.id, title: 'Dinner', group: { name: 'Dinner Club' } } })
    const third = renderApp(`/app/receipts/${split.r.id}/split`, split.fake)
    expect(await screen.findByText('This receipt has already been split into “Dinner” in Dinner Club.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the group' })).toHaveAttribute('href', `/app/groups/${split.g.id}`)
    third.unmount()

    // And the receipt page says so too, without a way to split it.
    renderApp(`/app/receipts/${review.r.id}`, review.fake)
    expect(await screen.findByRole('form', { name: 'Check the receipt' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Split by item/ })).not.toBeInTheDocument()
  })

  it('needs a group to split into, and a receipt of yours', async () => {
    const fake = signedIn()
    const r = fake.receipts.seed({ status: 'confirmed' }, { bill: SPICE_GARDEN, photo: false })
    const first = renderApp(`/app/receipts/${r.id}/split`, fake)
    expect(await screen.findByText('Start a group first')).toBeInTheDocument()
    first.unmount()

    renderApp('/app/receipts/00000000-0000-4000-8000-799999999999/split', fake)
    expect(await screen.findByText("We couldn't find that receipt")).toBeInTheDocument()
  })

  it('whoever split it corrects the split from the saved bill: a new version, answered afresh (Phase 8)', async () => {
    const user = userEvent.setup()
    const { fake, g, r } = setUp()
    const items = fake.receipts.itemsOf(r.id)
    const id = (name: string) => items.find((i) => i.name === name)!.id
    const { data } = await fake.client.functions.invoke('split-receipt', {
      body: {
        receiptId: r.id,
        groupId: g.id,
        requestId: '5a1e0000-0000-4000-8000-000000000001',
        title: 'Spice Garden',
        note: null,
        category: 'food',
        date: '2026-12-08',
        paidBy: ME.member_id,
        participants: [ME.member_id, RAHUL.member_id],
        items: [
          { itemId: id('Pizza'), sharing: 'equal', people: [{ participantId: ME.member_id, weight: null }] },
          { itemId: id('Burger'), sharing: 'equal', people: [{ participantId: RAHUL.member_id, weight: null }] },
          { itemId: id('Pasta'), sharing: 'equal', people: [{ participantId: ME.member_id, weight: null }] },
          { itemId: id('Cold Coffee'), sharing: 'equal', people: [{ participantId: ME.member_id, weight: null }, { participantId: RAHUL.member_id, weight: null }] },
        ],
        fees: [],
      },
    })
    const expenseId = (data as { id: string }).id
    const saved = fake.groups.expenses.find((e) => e.id === expenseId)!
    expect(saved.status).toBe('pending')
    const before = saved.args.p_participants.map((p) => [p.member_id, p.share_paise])

    renderApp(`/app/groups/${g.id}/expenses/${expenseId}/edit`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Correct an expense' })).toBeInTheDocument()
    expect(await screen.findByText(/The bill stays as it is/)).toBeInTheDocument()
    // The pasta was Rahul's, not mine.
    await waitFor(() => expect(within(whoHad('Pasta')).getByRole('button', { name: 'You' })).toHaveAttribute('aria-pressed', 'true'))
    await giveOut(user, 'Pasta', 'You', 'Rahul')
    await user.type(screen.getByLabelText(/What changed\?/), 'The pasta was Rahul’s')
    await user.click(screen.getByRole('button', { name: 'Send correction' }))

    await waitFor(() => expect(at()).toBe(`/app/groups/${g.id}/expenses/${expenseId}`))
    expect(saved.latest_version).toBe(2)
    expect(saved.versions.map((v) => v.status)).toEqual(['superseded', 'pending'])
    // The same bill, divided again: Rahul's share went up by the pasta and its part of the fees.
    const after = saved.args.p_participants.map((p) => [p.member_id, p.share_paise])
    expect(after).not.toEqual(before)
    expect(after.reduce((t, [, x]) => t + (x as number), 0)).toBe(102750)
    expect(saved.bill!.items.find((i) => i.name === 'Pasta')!.shares.map((x) => x.member_id)).toEqual([RAHUL.member_id])
    expect(saved.versions[0]!.content.bill!.items.find((i) => i.name === 'Pasta')!.shares.map((x) => x.member_id)).toEqual([ME.member_id])
  })
})
