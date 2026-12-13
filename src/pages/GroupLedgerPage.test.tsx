import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const HARI = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z' })
const PRIYA = makeMemberRow({ user_id: '33333333-3333-4333-8333-333333333333', full_name: 'Priya', avatar_emoji: '🌸', joined_at: '2026-12-03T10:00:00Z' })

/** Hari pays ₹900 for dinner for three; Rahul's ₹600 cab is waiting for approval. */
function goaTrip() {
  const fake = createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🦊', onboarding_completed: true }),
  })
  const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL, PRIYA] })
  const dinner = fake.groups.seedExpense(g.id, {
    title: 'Dinner',
    totalPaise: 90000,
    paidBy: HARI.member_id,
    date: '2026-12-05',
    shares: [
      [HARI.member_id, 30000],
      [RAHUL.member_id, 30000],
      [PRIYA.member_id, 30000],
    ],
  })
  const cab = fake.groups.seedExpense(g.id, {
    title: 'Cab',
    totalPaise: 60000,
    paidBy: RAHUL.member_id,
    date: '2026-12-06',
    category: 'travel',
    shares: [
      [RAHUL.member_id, 30000],
      [PRIYA.member_id, 30000],
    ],
    status: 'pending',
  })
  return { fake, g, dinner, cab }
}

const region = (name: string) => screen.getByRole('region', { name })
/** The debts listed in a section (each opens to the expenses behind it). */
const debtsIn = (name: string) => [...region(name).querySelectorAll('li')].filter((li) => li.querySelector(':scope > details > summary'))
const headline = (li: Element) => li.querySelector('summary')!.textContent
const location = () => screen.getByTestId('location').textContent
const stat = (label: string) => within(region('Group overview')).getByText(label).closest('li')!

describe('GroupLedgerPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows the group overview, every member’s position, who owes whom and what is pending', async () => {
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}/ledger`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa Trip' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Goa Trip ledger · Pocky'))
    const overview = await screen.findByRole('region', { name: 'Group overview' })
    const stat = (label: string) => within(overview).getByText(label).closest('li')!
    expect(stat('Approved spending')).toHaveTextContent('₹9001 approved expense')
    expect(stat('Pending expenses')).toHaveTextContent('₹6001 expense awaiting approval')
    expect(stat('Outstanding settlements')).toHaveTextContent('₹6002 payments to settle')
    expect(stat('Your balance')).toHaveTextContent('You get ₹600')

    // Where everyone stands: who owes, who is owed, and the group balancing to zero.
    const balances = region('Balances')
    expect(within(balances).getAllByRole('list', { name: 'Owe money' })[0]!.textContent).toBe('😎Rahul owes ₹300🌸Priya owes ₹300')
    expect(within(balances).getByRole('list', { name: 'Are owed money' }).textContent).toBe('🦊You are owed ₹600')
    expect(within(balances).getByRole('link', { name: /Rahul owes ₹300/ })).toHaveAttribute('href', `/app/groups/${g.id}/ledger/${RAHUL.member_id}`)
    expect(screen.getByTestId('group-balance')).toHaveTextContent('Owing in all ₹600 · owed in all ₹600 · group balance ₹0')
    expect(balances).toHaveTextContent('No payments waiting to be confirmed.')

    // Each member's breakdown.
    const rows = within(region('Members')).getAllByRole('row')
    expect(rows.map((r) => r.textContent)).toEqual([
      'MemberPaidShareOwesIs owedBalance',
      '🦊You₹900₹300₹0₹600+₹600',
      '😎Rahul₹0₹300₹300₹0−₹300',
      '🌸Priya₹0₹300₹300₹0−₹300',
      'Total₹900₹900₹600₹600₹0',
    ])
    expect(within(region('Members')).getByRole('link', { name: "Rahul's ledger" })).toHaveAttribute('href', `/app/groups/${g.id}/ledger/${RAHUL.member_id}`)

    // Who owes whom: the settlement plan, each payment opening to where it fits.
    const plan = debtsIn('Who owes whom')
    expect(plan.map(headline)).toEqual(['Rahul owes you₹300', 'Priya owes you₹300'])
    expect(plan[0]).toHaveTextContent('Rahul owes ₹300 in all, all of it to you.You are owed ₹600 in all: ₹300 from Rahul and ₹300 from Priya.')
    expect(within(plan[0] as HTMLElement).getByRole('link', { name: "Open Rahul's ledger" })).toHaveAttribute('href', `/app/groups/${g.id}/ledger/${RAHUL.member_id}`)
    expect(within(plan[0] as HTMLElement).getByRole('button', { name: "Record Rahul's payment" })).toBeInTheDocument()

    // The cab is listed as pending, and isn't in anyone's balance.
    const pending = region('Pending expenses')
    expect(within(pending).getByText('Cab')).toBeInTheDocument()
    expect(pending).toHaveTextContent("Not posted: this expense is waiting for approval, so it doesn't count towards anyone's balance yet.")
    expect(within(region('Transaction history')).queryByText('Cab')).toBeNull()
  })

  it('opens an expense to show each share, how it was worked out and the balanced journal entry', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const history = await screen.findByRole('region', { name: 'Transaction history' })
    const dinner = within(history).getByText('Dinner').closest('details')!
    expect(dinner).not.toHaveAttribute('open')
    expect(dinner.querySelector('summary')).toHaveTextContent('Dinner5 Dec 2026 · Paid by you · 3 people₹900Approved')
    await user.click(within(dinner).getByText('Dinner'))
    expect(dinner).toHaveAttribute('open')

    expect(dinner).toHaveTextContent('Split equally. ₹900 divided equally between 3 people.')
    const shares = within(dinner).getByRole('table', { name: 'Shares of Dinner' })
    expect(within(shares).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'PersonWorked out asShare',
      'YouEqual share: ₹900 ÷ 3₹300',
      'RahulEqual share: ₹900 ÷ 3₹300',
      'PriyaEqual share: ₹900 ÷ 3₹300',
      'Total₹900',
    ])
    const entry = within(dinner).getByRole('table', { name: /Journal entry #1/ })
    expect(within(entry).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'AccountPostingAmount',
      'YouPaid the bill (credit)+₹900',
      'YouTheir share (debit)−₹300',
      'RahulTheir share (debit)−₹300',
      'PriyaTheir share (debit)−₹300',
      'Adds up to₹0',
    ])
    expect(dinner).toHaveTextContent('Net effect: You +₹600 (paid for the others) · Rahul −₹300 · Priya −₹300')
  })

  it('shows corrections as reversal entries, and the paise rounding gave out', async () => {
    const user = userEvent.setup()
    const { fake, g, dinner } = goaTrip()
    fake.groups.changeExpense(dinner.id, {
      totalPaise: 100000,
      shares: [
        [HARI.member_id, 33334],
        [RAHUL.member_id, 33333],
        [PRIYA.member_id, 33333],
      ],
    })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const history = await screen.findByRole('region', { name: 'Transaction history' })
    const details = within(history).getByText('Dinner').closest('details')!
    await user.click(within(details).getByText('Dinner'))
    expect(details).toHaveTextContent('Rounding everyone down to the paisa left 1 paisa over, given one at a time to the largest remainders (You)')
    expect(within(details).getByRole('table', { name: /Journal entry #3/ })).toHaveTextContent('Adds up to₹0')
    const corrections = within(details).getByRole('heading', { name: 'Corrections' }).nextElementSibling!
    expect(within(corrections as HTMLElement).getAllByRole('listitem').map((li) => li.textContent?.replace(/^Entry #(\d).*?: /, '#$1 '))).toEqual([
      '#1 posted ₹900',
      '#2 undid entry #1 (the expense was changed)',
      '#3 posted ₹1,000 (in force)',
    ])
    expect(within(region('Members')).getAllByRole('row')[1]).toHaveTextContent('🦊You₹1,000₹333.34₹0₹666.66+₹666.66')
    expect(debtsIn('Who owes whom').map(headline)).toEqual(['Rahul owes you₹333.33', 'Priya owes you₹333.33'])
  })

  it('a member’s ledger lists what they paid, their shares, their part in the plan, person to person, and a statement that ends at their balance', async () => {
    const user = userEvent.setup()
    const { fake, g, dinner } = goaTrip()
    // Priya pays for tea for herself and Hari; then the dinner is corrected.
    fake.groups.seedExpense(g.id, {
      title: 'Tea',
      totalPaise: 10000,
      paidBy: PRIYA.member_id,
      date: '2026-12-06',
      shares: [
        [HARI.member_id, 5000],
        [PRIYA.member_id, 5000],
      ],
    })
    fake.groups.changeExpense(dinner.id, {
      shares: [
        [HARI.member_id, 30000],
        [RAHUL.member_id, 20000],
        [PRIYA.member_id, 40000],
      ],
    })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    await user.click(await within(await screen.findByRole('region', { name: 'Members' })).findByRole('link', { name: "Priya's ledger" }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}/ledger/${PRIYA.member_id}`))

    expect(await screen.findByRole('heading', { level: 1, name: "Priya's ledger" })).toBeInTheDocument()
    expect(document.title).toBe("Priya's ledger · Goa Trip · Pocky")
    const summary = region("How Priya's balance adds up")
    const stat = (label: string) => within(summary).getByText(label).closest('li')!
    expect(stat('Paid')).toHaveTextContent('₹1001 expense')
    expect(stat('Their shares')).toHaveTextContent('₹4502 expenses')
    expect(stat('Owed to Priya')).toHaveTextContent('₹0Nothing to get back')
    expect(stat('Priya owes')).toHaveTextContent('₹350To 1 person')
    expect(stat('Net balance')).toHaveTextContent('−₹350')
    expect(screen.getByTestId('balance-equation')).toHaveTextContent('₹100 paid − ₹450 in shares = −₹350 · owed ₹0 − owing ₹350 = −₹350')

    const statement = within(region('Statement')).getAllByRole('row')
    expect(statement.map((r) => r.textContent)).toEqual([
      'DateEntryPaidShareBalance',
      'Opening balance₹0',
      '5 Dec 2026DinnerEntry #1−₹300−₹300',
      '6 Dec 2026TeaEntry #2+₹100−₹50−₹250',
      '5 Dec 2026DinnerEntry #3 · Entry #1 undone: the expense was changed+₹300+₹50',
      '5 Dec 2026DinnerEntry #4 · Posted again, as changed−₹400−₹350',
      'Current balance−₹350',
    ])

    // In the plan she pays Hari ₹350; Rahul pays Hari the rest of what Hari is owed.
    const settle = debtsIn('Settling up')
    expect(settle.map(headline)).toEqual(['Priya owes you₹350'])
    expect(settle[0]).toHaveTextContent('You are owed ₹550 in all: ₹350 from Priya and ₹200 from Rahul.')
    // Person to person: ₹400 for dinner less Hari's ₹50 share of her tea.
    const pairs = debtsIn('Person to person')
    expect(pairs.map(headline)).toEqual(['Priya owes you₹350'])
    expect(pairs[0]).toHaveTextContent("Dinner · 5 Dec 2026Priya's share of what you paid+₹400")
    expect(pairs[0]).toHaveTextContent("Tea · 6 Dec 2026Your share of what Priya paid−₹50")
    expect(region('Person to person')).toHaveTextContent("Owed ₹0 − owing ₹350 = −₹350, Priya's balance.")

    expect(within(region('Expenses Priya paid for')).getByText('Tea')).toBeInTheDocument()
    const shares = region("Priya's shares")
    expect(within(shares).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Tea6 Dec 2026 · ₹100 paid by PriyaEqual share: ₹100 ÷ 2₹50',
      'Dinner5 Dec 2026 · ₹900 paid by you₹400',
    ])
    expect(region('Settlements')).toHaveTextContent('No payments yet')
    expect(region('Refunds')).toHaveTextContent('No refunds')

    // Back to the group's ledger.
    await user.click(screen.getByRole('link', { name: 'Goa Trip ledger' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}/ledger`))
  })

  it('your own ledger speaks to you', async () => {
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}/ledger/${HARI.member_id}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Your ledger' })).toBeInTheDocument()
    expect(screen.getByText('You get ₹600', { selector: 'header span' })).toBeInTheDocument()
    const settle = debtsIn('Settling up')
    expect(settle.map(headline)).toEqual(['Rahul owes you₹300', 'Priya owes you₹300'])
    expect(within(settle[0] as HTMLElement).getByRole('link', { name: "Open Rahul's ledger" })).toHaveAttribute('href', `/app/groups/${g.id}/ledger/${RAHUL.member_id}`)
    expect(within(settle[0] as HTMLElement).getByRole('button', { name: "Record Rahul's payment" })).toBeInTheDocument()
    expect(debtsIn('Person to person').map(headline)).toEqual(['Rahul owes you₹300', 'Priya owes you₹300'])
    expect(screen.getByTestId('balance-equation')).toHaveTextContent('₹900 paid − ₹300 in shares = +₹600 · owed ₹600 − owing ₹0 = +₹600')
  })

  it('the spec example: Rahul owes Hari ₹500, Priya owes Hari ₹300, and Hari is owed ₹800', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const g = fake.groups.seed(makeGroupRow({ name: 'Concert' }), { members: [HARI, RAHUL, PRIYA] })
    fake.groups.seedExpense(g.id, {
      title: 'Tickets',
      totalPaise: 80000,
      paidBy: HARI.member_id,
      splitType: 'UNEQUAL',
      shares: [
        [RAHUL.member_id, 50000],
        [PRIYA.member_id, 30000],
      ],
    })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const balances = await screen.findByRole('region', { name: 'Balances' })
    expect(within(balances).getByRole('list', { name: 'Owe money' }).textContent).toBe('😎Rahul owes ₹500🌸Priya owes ₹300')
    expect(within(balances).getByRole('list', { name: 'Are owed money' }).textContent).toBe('🦊You are owed ₹800')
    expect(debtsIn('Who owes whom').map(headline)).toEqual(['Rahul owes you₹500', 'Priya owes you₹300'])
    expect(stat('Outstanding settlements')).toHaveTextContent('₹8002 payments to settle')
  })

  it('simplifies a chain: Priya pays Hari once instead of three payments person to person', async () => {
    const user = userEvent.setup()
    const { fake, g, cab } = goaTrip()
    // The cab Rahul paid for Rahul and Priya counts: Rahul is owed ₹300 by Priya and owes Hari ₹300.
    fake.groups.changeExpense(cab.id, { status: 'approved' })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const plan = await screen.findByRole('region', { name: 'Who owes whom' })
    await waitFor(() => expect(debtsIn('Who owes whom').map(headline)).toEqual(['Priya owes you₹600']))
    expect(plan).toHaveTextContent('Priya owes ₹600 in all, all of it to you.You are owed ₹600 in all, all of it by Priya.')
    expect(region('Balances')).toHaveTextContent('Settled up: Rahul.')
    expect(stat('Outstanding settlements')).toHaveTextContent('₹6001 payment to settle')

    // Rahul's ledger: nothing to pay or get, though pair by pair he owes Hari and Priya owes him.
    await user.click(within(region('Members')).getByRole('link', { name: "Rahul's ledger" }))
    expect(await screen.findByRole('heading', { level: 1, name: "Rahul's ledger" })).toBeInTheDocument()
    expect(within(region('Settling up')).getByText('Rahul is settled up')).toBeInTheDocument()
    expect(debtsIn('Person to person').map(headline)).toEqual(['Priya owes Rahul₹300', 'Rahul owes you₹300'])
    expect(region('Person to person')).toHaveTextContent("Owed ₹300 − owing ₹300 = ₹0, Rahul's balance.")
  })

  it('once the plan is paid everyone is settled up, and a payment waiting to be confirmed shows on its row', async () => {
    const { fake, g, cab } = goaTrip()
    fake.groups.changeExpense(cab.id, { status: 'approved' })
    fake.groups.seedSettlement(g.id, { from: PRIYA.member_id, to: HARI.member_id, amountPaise: 40000 })
    fake.groups.seedSettlement(g.id, { from: PRIYA.member_id, to: HARI.member_id, amountPaise: 20000, status: 'pending' })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    await screen.findByRole('region', { name: 'Who owes whom' })
    // ₹400 confirmed; the other ₹200 is recorded but not in the balances until Hari confirms it.
    expect(debtsIn('Who owes whom').map(headline)).toEqual(['Priya owes you₹200 waiting to be confirmed₹200'])
    expect(debtsIn('Who owes whom')[0]).toHaveTextContent('Priya has recorded paying you ₹200, waiting for you to confirm it.')
    expect(within(region('Balances')).getByRole('list', { name: 'Pending settlements' }).textContent).toBe(
      "Priya paid you, waiting for you to confirmNot in these balances until it's confirmed₹200",
    )

    const payments = region('Payments')
    const pending = [...payments.querySelectorAll('details')].find((d) => d.textContent!.includes('Waiting to be confirmed'))!
    await userEvent.setup().click(pending.querySelector('summary')!)
    await userEvent.setup().click(within(pending as HTMLElement).getByRole('button', { name: 'Confirm I got it' }))
    await waitFor(() => expect(within(region('Who owes whom')).getByText('Nobody owes anybody')).toBeInTheDocument())
    expect(region('Who owes whom')).toHaveTextContent('Everyone is settled up.')
    expect(stat('Outstanding settlements')).toHaveTextContent('₹0Everyone is settled up')
    expect(within(region('Members')).getAllByRole('row').at(-1)).toHaveTextContent('Total₹1,500₹1,500₹0₹0₹0₹0')
  })

  it('follows the books live: an approval elsewhere shows up without reloading', async () => {
    const { fake, g, cab } = goaTrip()
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const overview = await screen.findByRole('region', { name: 'Group overview' })
    await waitFor(() => expect(fake.realtime.channels().find((c) => c.topic.startsWith('group:'))?.state).toBe('joined'))
    fake.groups.changeExpense(cab.id, { status: 'approved' })
    act(() => {
      expect(fake.realtime.broadcast(`group:${g.id}`, 'ledger')).toBe(true)
    })
    await waitFor(() => expect(within(overview).getByText('Approved spending').closest('li')).toHaveTextContent('₹1,5002 approved expenses'))
    expect(within(overview).getByText('Pending expenses').closest('li')).toHaveTextContent('None awaiting approval')
    expect(within(region('Transaction history')).getByText('Cab')).toBeInTheDocument()
    expect(within(region('Pending expenses')).getByText('Nothing awaiting approval')).toBeInTheDocument()
  })

  it('an empty ledger explains itself', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const g = fake.groups.seed(makeGroupRow({ name: 'Flat' }), { members: [HARI] })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    expect(await within(await screen.findByRole('region', { name: 'Transaction history' })).findByText('No approved expenses yet')).toBeInTheDocument()
    expect(within(region('Transaction history')).getByRole('link', { name: 'Add expense' })).toHaveAttribute('href', `/app/expenses/new?group=${g.id}`)
    expect(within(region('Who owes whom')).getByText('Nobody owes anybody')).toBeInTheDocument()
    expect(within(region('Balances')).getByText('Nobody owes anything.')).toBeInTheDocument()
    expect(within(region('Balances')).getByText('Nobody is owed anything.')).toBeInTheDocument()
    expect(within(region('Pending expenses')).getByText('Nothing awaiting approval')).toBeInTheDocument()
  })

  it('an unknown member, or a failed load, says so', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip()
    renderApp(`/app/groups/${g.id}/ledger/00000000-0000-4000-9000-999999999999`, fake)
    expect(await screen.findByRole('heading', { name: "We couldn't find that member" })).toBeInTheDocument()
    // Joining the live channel reloads the books in the background, which would use up the failure
    // below: wait until that reload has been made (the page's first load, then the rejoin's).
    await waitFor(() => expect(fake.realtime.channels().find((c) => c.topic.startsWith('group:'))?.state).toBe('joined'))
    await waitFor(() => expect(fake.groups.calls.filter((c) => c.fn === 'get_group_ledger')).toHaveLength(2))

    fake.groups.failNext('get_group_ledger', { code: 'XX000', message: 'boom' })
    await user.click(screen.getByRole('link', { name: 'Goa Trip ledger' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again')
    await user.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('region', { name: 'Group overview' })).toBeInTheDocument()
  })
})

describe('LedgersPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('lists every group’s ledger with your balance, active groups first', async () => {
    const user = userEvent.setup()
    const { fake, g } = goaTrip()
    fake.groups.seed(makeGroupRow({ name: 'Old flat', status: 'archived', my_balance_paise: -5000 }))
    renderApp('/app/ledgers', fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Your ledger' })).toBeInTheDocument()
    const rows = await within(region('Group ledgers')).findAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual(['🏖️Goa Trip₹900 spent · 3 membersYou get ₹600', '🏖️Old flatArchived₹0 spent · 1 memberYou owe ₹50'])
    expect(rows[1]).toHaveTextContent('You owe ₹50')
    await user.click(within(rows[0]!).getByRole('link'))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}/ledger`))
  })

  it('with no groups, points to Groups', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app/ledgers', fake)
    expect(await screen.findByText('No group ledgers yet')).toBeInTheDocument()
    expect(within(region('Group ledgers')).getByRole('link', { name: 'Go to groups' })).toHaveAttribute('href', '/app/groups')
    expect(await screen.findByText('Nothing in your ledger yet')).toBeInTheDocument()
  })
})
