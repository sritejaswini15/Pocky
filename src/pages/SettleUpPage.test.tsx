import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const HARI_USER = '11111111-1111-4111-8111-11111111111a'
const RAHUL_USER = '22222222-2222-4222-8222-222222222222'

/**
 * Goa Trip: Hari (the admin) paid ₹1,000 for tickets; Rahul's share is ₹600, Priya's ₹400.
 * `me` says who is signed in: Hari, or Rahul (a member).
 */
function goaTrip(me: 'hari' | 'rahul' = 'hari') {
  const HARI = makeMemberRow({ user_id: me === 'hari' ? TEST_USER_ID : HARI_USER, full_name: 'Hari', avatar_emoji: '🦊', role: 'admin' })
  const RAHUL = makeMemberRow({ user_id: me === 'rahul' ? TEST_USER_ID : RAHUL_USER, full_name: 'Rahul', avatar_emoji: '😎' })
  const PRIYA = makeMemberRow({ user_id: '33333333-3333-4333-8333-333333333333', full_name: 'Priya', avatar_emoji: '🌸' })
  const fake = createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: me === 'hari' ? 'Hari' : 'Rahul', onboarding_completed: true }),
  })
  const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_role: me === 'hari' ? 'admin' : 'member' }), { members: [HARI, RAHUL, PRIYA] })
  fake.groups.seedExpense(g.id, {
    title: 'Tickets',
    totalPaise: 100000,
    paidBy: HARI.member_id,
    shares: [
      [RAHUL.member_id, 60000],
      [PRIYA.member_id, 40000],
    ],
  })
  return { fake, g, HARI, RAHUL, PRIYA }
}

const region = (name: string) => screen.getByRole('region', { name })
const card = (name: string) => screen.getByRole('article', { name })
/** A figure tile in a section, by its label. */
const stat = (section: string, label: string) => [...region(section).querySelectorAll('li > span:first-child')].find((s) => s.textContent === label)!.closest('li')!
const listText = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((li) => li.textContent)

describe('SettleUpPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it("an admin finalizes the group's expenses: the proposed settlements, then a round with the balances as they stood", async () => {
    const user = userEvent.setup()
    const { fake, g, HARI, RAHUL, PRIYA } = goaTrip()
    renderApp(`/app/groups/${g.id}/settle`, fake)

    const finalize = await screen.findByRole('region', { name: 'Finalize group expenses' })
    await waitFor(() => expect(document.title).toBe('Settle up · Goa Trip · Pocky'))
    expect(within(finalize).getByRole('list', { name: 'Owe money' }).textContent).toBe('😎Rahul−₹600🌸Priya−₹400')
    expect(within(finalize).getByRole('list', { name: 'Are owed money' }).textContent).toBe('🦊You+₹1,000')
    expect(listText('Proposed settlements')).toEqual(['Rahul pays you₹600', 'Priya pays you₹400'])
    expect(screen.getByTestId('finalize-summary')).toHaveTextContent('₹1,000 in 2 payments.')
    expect(within(region('Past rounds')).getByText('No past rounds')).toBeInTheDocument()

    await user.click(within(finalize).getByRole('button', { name: 'Finalize group expenses' }))
    const dialog = screen.getByRole('dialog', { name: 'Finalize group expenses?' })
    expect(dialog).toHaveTextContent('as round 1')
    expect(listText('Settlements to save')).toEqual(['Rahul pays you₹600', 'Priya pays you₹400'])
    await user.click(within(dialog).getByRole('button', { name: 'Finalize and settle up' }))

    expect(await screen.findByText('✅ Round 1 finalized: 2 payments to settle up')).toBeInTheDocument()
    const round = await screen.findByRole('region', { name: 'Round 1' })
    expect(screen.queryByRole('region', { name: 'Finalize group expenses' })).not.toBeInTheDocument()
    // The server worked the plan out from the snapshot the page showed; the request never carried it.
    const call = fake.functions.invoke.mock.calls.find(([name]) => name === 'finalize-settlement-round')!
    expect(call[1]).toEqual({ body: { groupId: g.id, requestId: expect.any(String), asOfEntryId: 1, carryForward: false } })
    expect(fake.groups.rounds).toHaveLength(1)
    expect(fake.groups.rounds[0]).toMatchObject({
      number: 1,
      status: 'open',
      as_of_entry_id: 1,
      balances: expect.arrayContaining([
        { member_id: HARI.member_id, balance_paise: 100000 },
        { member_id: RAHUL.member_id, balance_paise: -60000 },
        { member_id: PRIYA.member_id, balance_paise: -40000 },
      ]),
    })

    // A card for each settlement: payer, receiver, amount and status.
    expect(card('Rahul pays you')).toHaveTextContent('Not paid₹600')
    expect(card('Rahul pays you')).toHaveTextContent('₹0 paid · ₹600 left')
    expect(card('Priya pays you')).toHaveTextContent('Not paid₹400')
    expect(stat('Round 1', 'To settle')).toHaveTextContent('₹1,0002 payments')
    expect(within(round).getByRole('button', { name: 'Carry forward' })).toBeInTheDocument()
  })

  it('a retry after a lost connection sends the same request, so it can only ever save one round', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}/settle`, fake)
    await user.click(await screen.findByRole('button', { name: 'Finalize group expenses' }))
    fake.groups.failNext('finalize-settlement-round', { code: '', message: 'Failed to fetch' })
    const dialog = screen.getByRole('dialog', { name: 'Finalize group expenses?' })
    await user.click(within(dialog).getByRole('button', { name: 'Finalize and settle up' }))
    expect(await within(dialog).findByText("We couldn't reach Pocky. Check your connection and try again.")).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Finalize and settle up' }))
    await screen.findByRole('region', { name: 'Round 1' })
    const ids = fake.functions.invoke.mock.calls.filter(([name]) => name === 'finalize-settlement-round').map(([, options]) => (options as { body: { requestId: string } }).body.requestId)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
    expect(fake.groups.rounds).toHaveLength(1)
  })

  it('waits for payments waiting to be confirmed: they would change the balances under the plan', async () => {
    const user = userEvent.setup()
    const { fake, g, RAHUL, HARI } = goaTrip()
    fake.groups.seedSettlement(g.id, { from: RAHUL.member_id, to: HARI.member_id, amountPaise: 10000, status: 'pending' })
    renderApp(`/app/groups/${g.id}/settle`, fake)
    const finalize = await screen.findByRole('region', { name: 'Finalize group expenses' })
    expect(within(finalize).getByRole('button', { name: 'Finalize group expenses' })).toBeDisabled()
    const waiting = screen.getByTestId('finalize-waiting')
    expect(waiting).toHaveTextContent('1 payment is waiting to be confirmed.')
    expect(waiting).toHaveTextContent('Rahul paid you, waiting for you to confirm₹100')

    await user.click(within(waiting).getByRole('button', { name: 'Confirm I got it' }))
    await waitFor(() => expect(within(finalize).getByRole('button', { name: 'Finalize group expenses' })).toBeEnabled())
    expect(listText('Proposed settlements')).toEqual(['Rahul pays you₹500', 'Priya pays you₹400'])
  })

  it("members see the plan, but only admins finalize", async () => {
    const { fake, g } = goaTrip('rahul')
    renderApp(`/app/groups/${g.id}/settle`, fake)
    const finalize = await screen.findByRole('region', { name: 'Finalize group expenses' })
    expect(listText('Proposed settlements')).toEqual(['You pay Hari₹600', 'Priya pays Hari₹400'])
    expect(within(finalize).queryByRole('button', { name: 'Finalize group expenses' })).not.toBeInTheDocument()
    expect(screen.getByTestId('finalize-admins')).toHaveTextContent("Only the group's admins can finalize its expenses (Hari).")
  })

  it('the payer pays part now by UPI: it opens their UPI app, then waits for the receiver to confirm', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip('rahul')
    fake.groups.seedUpiId(HARI_USER, 'hari.menon@okaxis')
    fake.groups.seedRound(g.id)
    renderApp(`/app/groups/${g.id}/settle`, fake)

    const mine = await screen.findByRole('article', { name: 'You pay Hari' })
    expect(mine).toHaveTextContent('Not paid₹600')
    // Not your payment: nothing to do on Priya's.
    expect(within(card('Priya pays Hari')).queryByRole('button')).not.toBeInTheDocument()

    await user.click(within(mine).getByRole('button', { name: 'Pay ₹600' }))
    const dialog = screen.getByRole('dialog', { name: 'Pay Hari' })
    expect(within(dialog).getByLabelText('Amount')).toHaveValue('600')
    expect(within(dialog).getByRole('radio', { name: 'UPI' })).toBeChecked()
    await user.clear(within(dialog).getByLabelText('Amount'))
    await user.type(within(dialog).getByLabelText('Amount'), '250')
    expect(dialog).toHaveTextContent('A part payment: ₹350 will be left.')

    const upi = within(dialog).getByTestId('upi-panel')
    expect(upi).toHaveTextContent("Hari's UPI ID: hari.menon@okaxis")
    expect(within(upi).getByRole('link', { name: 'Open UPI app to pay ₹250' })).toHaveAttribute(
      'href',
      'upi://pay?pa=hari.menon@okaxis&pn=Hari&am=250.00&cu=INR&tn=Pocky%3A%20Goa%20Trip%20round%201',
    )
    expect(upi).toHaveTextContent("Opening your UPI app doesn't record the payment.")
    expect(upi).toHaveTextContent('Pocky never asks for it.')
    // Never a PIN.
    expect(within(dialog).queryByLabelText(/pin/i)).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Mark as paid' }))
    expect(await screen.findByText('🤝 Marked ₹250 paid to Hari: waiting for them to confirm')).toBeInTheDocument()
    await waitFor(() => expect(card('You pay Hari')).toHaveTextContent('Waiting for confirmation'))
    expect(card('You pay Hari')).toHaveTextContent('₹0 paid · ₹350 left')
    expect(card('You pay Hari')).toHaveTextContent('₹250 waiting for Hari to confirm.')
    expect(within(card('You pay Hari')).getByRole('list', { name: 'Payments towards You pay Hari' })).toHaveTextContent('₹250by UPI on')
    expect(fake.rpc).toHaveBeenCalledWith('record_round_payment', expect.objectContaining({ p_amount_paise: 25000, p_method: 'upi' }))
    // The rest can be paid now too, but no more than what's left.
    await user.click(within(card('You pay Hari')).getByRole('button', { name: 'Pay ₹350' }))
    await user.clear(screen.getByLabelText('Amount'))
    await user.type(screen.getByLabelText('Amount'), '400')
    await user.click(screen.getByRole('button', { name: 'Mark as paid' }))
    expect(await screen.findByText("That's more than is left to pay: at most ₹350.")).toBeInTheDocument()
  })

  it("asks for the receiver's UPI ID when they haven't added one", async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip('rahul')
    fake.groups.seedRound(g.id)
    renderApp(`/app/groups/${g.id}/settle`, fake)
    await user.click(await within(await screen.findByRole('article', { name: 'You pay Hari' })).findByRole('button', { name: 'Pay ₹600' }))
    expect(screen.getByTestId('upi-panel')).toHaveTextContent("Hari hasn't added a UPI ID to Pocky. Ask them for it")
    await user.click(screen.getByRole('radio', { name: 'Cash' }))
    expect(screen.queryByTestId('upi-panel')).not.toBeInTheDocument()
  })

  it('the receiver confirms what they got and records cash; once every payment is confirmed the round is settled', async () => {
    const user = userEvent.setup()
    const { fake, g, RAHUL, HARI } = goaTrip()
    const round = fake.groups.seedRound(g.id)
    const toRahul = round.transfers.find((t) => t.from_member_id === RAHUL.member_id)!
    fake.groups.seedSettlement(g.id, { from: RAHUL.member_id, to: HARI.member_id, amountPaise: 60000, status: 'pending', method: 'upi', roundTransferId: toRahul.id })
    renderApp(`/app/groups/${g.id}/settle`, fake)

    const rahul = await screen.findByRole('article', { name: 'Rahul pays you' })
    expect(rahul).toHaveTextContent('Waiting for confirmation')
    expect(rahul).toHaveTextContent('₹600 waiting for you to confirm. It counts once you do.')
    await user.click(within(rahul).getByRole('button', { name: 'Confirm I got it' }))
    await waitFor(() => expect(card('Rahul pays you')).toHaveTextContent('Paid₹600'))
    expect(card('Rahul pays you')).toHaveTextContent('₹600 paid · ₹0 left')
    expect(stat('Round 1', 'Paid')).toHaveTextContent('₹6001 of 2 done')

    await user.click(within(card('Priya pays you')).getByRole('button', { name: "Record Priya's payment" }))
    const dialog = screen.getByRole('dialog', { name: "Record Priya's payment" })
    await user.click(within(dialog).getByRole('radio', { name: 'Cash' }))
    expect(within(dialog).queryByTestId('upi-panel')).not.toBeInTheDocument()
    expect(dialog).toHaveTextContent("It counts straight away: you're confirming you got it.")
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))

    expect(await screen.findByText("🤝 Priya's payment of ₹400 recorded")).toBeInTheDocument()
    // Settled: the round moves to the history, and there's nothing left to finalize.
    const finalize = await screen.findByRole('region', { name: 'Finalize group expenses' })
    expect(within(finalize).getByText('Everyone is settled up')).toBeInTheDocument()
    const past = within(region('Past rounds')).getByText('Round 1').closest('details')!
    expect(past).toHaveTextContent('Settled')
    await user.click(past.querySelector('summary')!)
    expect(past).toHaveTextContent('every payment confirmed')
    expect(past).toHaveTextContent('₹600 by UPI on')
    expect(past).toHaveTextContent('₹400 in cash on')
    expect(fake.groups.rounds[0]!.status).toBe('settled')
  })

  it('carrying a round forward keeps what was left outstanding, and the history keeps it all', async () => {
    const user = userEvent.setup()
    const { fake, g, RAHUL, HARI } = goaTrip()
    const round = fake.groups.seedRound(g.id)
    const toRahul = round.transfers.find((t) => t.from_member_id === RAHUL.member_id)!
    fake.groups.seedSettlement(g.id, { from: RAHUL.member_id, to: HARI.member_id, amountPaise: 20000, method: 'cash', roundTransferId: toRahul.id })
    renderApp(`/app/groups/${g.id}/settle`, fake)

    expect(await screen.findByRole('article', { name: 'Rahul pays you' })).toHaveTextContent('Partly paid')
    expect(card('Rahul pays you')).toHaveTextContent('₹200 paid · ₹400 left')
    await user.click(within(region('Round 1')).getByRole('button', { name: 'Carry forward' }))
    const dialog = screen.getByRole('dialog', { name: 'Carry round 1 forward?' })
    expect(dialog).toHaveTextContent("₹800 of it hasn't been confirmed as paid.")
    await user.click(within(dialog).getByRole('button', { name: 'Carry forward' }))

    expect(await screen.findByText('🗂️ Round 1 carried forward')).toBeInTheDocument()
    const finalize = await screen.findByRole('region', { name: 'Finalize group expenses' })
    expect(finalize).toHaveTextContent('Round 1 was carried forward: what was left of it is still in these balances')
    expect(listText('Proposed settlements').sort()).toEqual(['Priya pays you₹400', 'Rahul pays you₹400'])

    const past = within(region('Past rounds')).getByText('Round 1').closest('details')!
    expect(past).toHaveTextContent('Carried forward')
    await user.click(past.querySelector('summary')!)
    expect(past).toHaveTextContent('₹800 kept outstanding')
    expect(past).toHaveTextContent('₹200 paid · ₹400 carried forward')
    expect(past).toHaveTextContent('₹200 in cash on')
  })

  it('says when the books have moved on since the round was finalized', async () => {
    const { fake, g, HARI, PRIYA } = goaTrip()
    fake.groups.seedRound(g.id)
    fake.groups.seedExpense(g.id, { title: 'Snacks', totalPaise: 10000, paidBy: PRIYA.member_id, shares: [[HARI.member_id, 10000]] })
    renderApp(`/app/groups/${g.id}/settle`, fake)
    expect(await within(await screen.findByRole('region', { name: 'Round 1' })).findByText(/The books have changed since this round was finalized/)).toBeInTheDocument()
  })

  it('is reached from the group page and the ledger', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}`, fake)
    await user.click(await screen.findByRole('link', { name: 'Settle up' }))
    expect(await screen.findByRole('region', { name: 'Finalize group expenses' })).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent(`/app/groups/${g.id}/settle`)
  })
})

describe('Settlements page', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('lists your payments in open rounds across groups', async () => {
    const { fake, g } = goaTrip('rahul')
    fake.groups.seedRound(g.id)
    renderApp('/app/settlements', fake)
    const rounds = await screen.findByRole('region', { name: 'Settle-up rounds' })
    expect(within(rounds).getByText('You pay Hari').closest('li')).toHaveTextContent('Goa Trip · round 1 · ₹0 of ₹600 paid₹600Pay')
    expect(within(rounds).getByRole('link', { name: 'Pay Hari in Goa Trip' })).toHaveAttribute('href', `/app/groups/${g.id}/settle`)
  })
})
