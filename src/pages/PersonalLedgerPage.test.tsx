import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const HARI = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z' })
const PRIYA = makeMemberRow({ user_id: '33333333-3333-4333-8333-333333333333', full_name: 'Priya', avatar_emoji: '🌸', joined_at: '2026-12-03T10:00:00Z' })

/**
 * Hari's month: ₹450 of books for himself; he pays ₹900 for dinner for three; Priya pays ₹100 for
 * tea for her and Hari; ₹300 of the dinner comes back to Hari, for everyone; Rahul pays Hari ₹200
 * (confirmed); Priya says she paid Hari ₹150 (waiting for him to confirm).
 */
function haris() {
  const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🦊', onboarding_completed: true }) })
  const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL, PRIYA] })
  fake.groups.seedPersonalExpense({ title: 'Books', amountPaise: 45000, category: 'shopping', date: '2026-12-04', note: 'Two novels' })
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
  fake.groups.seedRefund(g.id, {
    expenseId: dinner.id,
    receivedBy: HARI.member_id,
    amountPaise: 30000,
    date: '2026-12-06',
    parts: [
      [HARI.member_id, 10000],
      [RAHUL.member_id, 10000],
      [PRIYA.member_id, 10000],
    ],
  })
  fake.groups.seedSettlement(g.id, { from: RAHUL.member_id, to: HARI.member_id, amountPaise: 20000, date: '2026-12-07', note: 'UPI' })
  const waiting = fake.groups.seedSettlement(g.id, { from: PRIYA.member_id, to: HARI.member_id, amountPaise: 15000, date: '2026-12-08', status: 'pending' })
  return { fake, g, dinner, waiting }
}

const region = (name: string) => screen.getByRole('region', { name })
const rowsOf = (name: string) => [...region(name).querySelectorAll(':scope li > details')] as HTMLDetailsElement[]
const summaries = (name: string) => rowsOf(name).map((d) => d.querySelector('summary')!.textContent)
const stat = (section: string, label: string) => within(region(section)).getByText(label).closest('li, div')!
const location = () => screen.getByTestId('location').textContent

describe('Your ledger', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('combines personal and group activity, newest first, with the running balance ending where you stand', async () => {
    const { fake } = haris()
    renderApp('/app/ledgers', fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Your ledger' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Your ledger · Pocky'))

    await screen.findByRole('region', { name: 'Where you stand' })
    expect(stat('Where you stand', 'Balance with others')).toHaveTextContent('You get ₹150Across 1 group')
    expect(stat('Where you stand', 'You owe')).toHaveTextContent('₹0')
    expect(stat('Where you stand', 'Owed to you')).toHaveTextContent('₹150')
    expect(stat('Where you stand', 'Pending')).toHaveTextContent('₹1501 not counted yet')

    expect(summaries('Transactions')).toEqual([
      '🤝Rahul paid you7 Dec 2026 · Settlement received · Goa TripUPI₹200You receivedBalance +₹150',
      '↩️Refund: Dinner6 Dec 2026 · Refund · Goa Trip · Food₹300You receivedBalance +₹350',
      '🍜Tea6 Dec 2026 · Your share · Goa Trip · Food₹50You oweBalance +₹550',
      '🍜Dinner5 Dec 2026 · Paid for others · Goa Trip · Food₹900You paidBalance +₹600',
      '🛍️Books4 Dec 2026 · Personal expense · Personal · Shopping₹450You paidBalance ₹0',
    ])
    expect(screen.getByTestId('balance-note')).toHaveTextContent('Balance with others starts at ₹0')

    // What it all adds up to: ₹450 + ₹300 + ₹50 − ₹100 back.
    expect(stat('In this view', 'You spent')).toHaveTextContent('₹700')
    expect(stat('In this view', 'Personal expenses')).toHaveTextContent('₹450')
    expect(stat('In this view', 'Your shares of group expenses')).toHaveTextContent('₹350')
    expect(stat('In this view', 'Paid on behalf of others')).toHaveTextContent('₹600')
    expect(stat('In this view', 'Settlements received')).toHaveTextContent('₹200')
    expect(stat('In this view', 'Refunds')).toHaveTextContent('₹300')
    expect(stat('In this view', 'Effect on your balance with others')).toHaveTextContent('+₹150')

    // Pending, apart: not counted.
    expect(summaries('Pending')).toEqual(['🤝Priya paid you8 Dec 2026 · Settlement received · Goa TripWaiting for you to confirm: not in any balance yet₹150You receivedNot counted yet'])
  })

  it('opens any transaction to its full breakdown: what it did, how your part was worked out, and its journal entry', async () => {
    const user = userEvent.setup()
    const { fake } = haris()
    renderApp('/app/ledgers', fake)
    await screen.findByRole('region', { name: 'Transactions' })
    const dinner = rowsOf('Transactions').find((d) => d.querySelector('summary')!.textContent!.includes('Dinner5 Dec'))!
    await user.click(dinner.querySelector('summary')!)
    expect(dinner).toHaveAttribute('open')
    const facts = within(dinner).getAllByRole('term').map((t) => `${t.textContent}: ${t.nextElementSibling!.textContent}`)
    expect(facts).toEqual([
      'Type: Your share + Paid for others',
      'Date: 5 Dec 2026',
      'Category: 🍜 Food',
      'Group: Goa Trip',
      'Payment direction: You paid',
      'Amount: ₹900',
      '· Your share: ₹300',
      '· Paid for others: ₹600',
      'What you spent: +₹300',
      'Your balance with others: +₹600',
      'Balance with others after it: +₹600',
      'Status: Confirmed: in your ledger',
    ])
    expect(dinner).toHaveTextContent('Dinner: ₹900, paid by you. Split equally. ₹900 divided equally between 3 people.')
    expect(dinner).toHaveTextContent('Your share, ₹300: Equal share: ₹900 ÷ 3.')
    expect(within(within(dinner).getByRole('table', { name: /Journal entry #1/ })).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'AccountPostingAmount',
      'YouPaid the bill (credit)+₹900',
      'YouTheir share (debit)−₹300',
      'RahulTheir share (debit)−₹300',
      'PriyaTheir share (debit)−₹300',
      'Adds up to₹0',
    ])
    expect(within(dinner).getByRole('link', { name: "Open Goa Trip's ledger" })).toBeInTheDocument()

    const refund = rowsOf('Transactions').find((d) => d.querySelector('summary')!.textContent!.includes('Refund: Dinner'))!
    await user.click(refund.querySelector('summary')!)
    expect(refund).toHaveTextContent('₹300 back on Dinner, received by you, divided in proportion to what was still refundable of each share')
    expect(refund).toHaveTextContent('What you spent−₹100')
    expect(refund).toHaveTextContent('Your balance with others−₹200')
    expect(within(within(refund).getByRole('table', { name: /Journal entry/ })).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'AccountPostingAmount',
      'YouGot the refund (debit)−₹300',
      'YouTheir part of the refund (credit)+₹100',
      'RahulTheir part of the refund (credit)+₹100',
      'PriyaTheir part of the refund (credit)+₹100',
      'Adds up to₹0',
    ])

    const books = rowsOf('Transactions').find((d) => d.querySelector('summary')!.textContent!.includes('Books'))!
    await user.click(books.querySelector('summary')!)
    expect(books).toHaveTextContent('“Two novels”')
    expect(within(within(books).getByRole('table', { name: /Your journal entry #1/ })).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'AccountAmount',
      'Spending (what you spent)+₹450',
      'Wallet (what you paid with)−₹450',
      'Adds up to₹0',
    ])
    expect(within(books).getByRole('link', { name: 'Edit or delete this expense' })).toBeInTheDocument()
  })

  it('filters by date, personal or group, category, group, type and status; the running balance only over unbroken runs', async () => {
    const user = userEvent.setup()
    const { fake, g } = haris()
    renderApp('/app/ledgers', fake)
    await screen.findByRole('region', { name: 'Transactions' })
    const filters = region('Filters')

    await user.selectOptions(within(filters).getByLabelText('Transaction type'), 'refund')
    expect(location()).toBe('/app/ledgers')
    expect(summaries('Transactions')).toEqual(['↩️Refund: Dinner6 Dec 2026 · Refund · Goa Trip · Food₹300You received'])
    expect(screen.getByTestId('balance-note')).toHaveTextContent('The running balance is shown when every transaction is listed')
    expect(region('Filters')).toHaveTextContent('1 filter on')

    await user.selectOptions(within(filters).getByLabelText('Transaction type'), 'all')
    await user.selectOptions(within(filters).getByLabelText('Personal or group'), 'personal')
    expect(summaries('Transactions')).toEqual(['🛍️Books4 Dec 2026 · Personal expense · Personal · Shopping₹450You paid'])
    expect(stat('In this view', 'You spent')).toHaveTextContent('₹450')
    expect(within(region('Pending')).getByText('Nothing pending matches these filters')).toBeInTheDocument()
    expect(stat('In this view', 'Personal expenses')).toHaveTextContent('₹450')
    expect(stat('In this view', 'Personal spending (just you)')).toHaveTextContent('₹450')
    expect(stat('In this view', 'Group spending (your part)')).toHaveTextContent('₹0')

    await user.click(within(filters).getByRole('button', { name: 'Clear filters' }))
    // Personal spending and your part of group spending, always told apart: ₹300 + ₹50 − ₹100.
    expect(stat('In this view', 'Personal spending (just you)')).toHaveTextContent('₹450')
    expect(stat('In this view', 'Group spending (your part)')).toHaveTextContent('₹250')
    await user.click(within(filters).getByRole('button', { name: /More filters/ }))
    await user.selectOptions(within(filters).getByLabelText('Group'), g.id)
    await user.selectOptions(within(filters).getByLabelText('Category'), 'food')
    expect(summaries('Transactions').map((s) => s!.split('·')[0])).toEqual(['↩️Refund: Dinner6 Dec 2026 ', '🍜Tea6 Dec 2026 ', '🍜Dinner5 Dec 2026 '])

    await user.click(within(filters).getByRole('button', { name: 'Clear filters' }))
    await user.selectOptions(within(filters).getByLabelText('Payment status'), 'pending')
    expect(screen.queryByRole('region', { name: 'Transactions' })).toBeNull()
    expect(summaries('Pending')).toHaveLength(1)

    // A date range keeps the running balance, from the balance before it.
    await user.click(within(filters).getByRole('button', { name: 'Clear filters' }))
    await user.type(within(filters).getByLabelText('From'), '2026-12-06')
    await user.type(within(filters).getByLabelText('To'), '2026-12-06')
    expect(summaries('Transactions')).toEqual([
      '↩️Refund: Dinner6 Dec 2026 · Refund · Goa Trip · Food₹300You receivedBalance +₹350',
      '🍜Tea6 Dec 2026 · Your share · Goa Trip · Food₹50You oweBalance +₹550',
    ])
    expect(screen.getByTestId('balance-note')).toHaveTextContent('Balance with others before 6 Dec 2026: +₹600.')
  })

  it('reads its filters from the address, so they can be linked to', async () => {
    const { fake } = haris()
    renderApp('/app/ledgers?type=settlement_received&scope=group', fake)
    await screen.findByRole('region', { name: 'Transactions' })
    expect(summaries('Transactions')).toEqual(['🤝Rahul paid you7 Dec 2026 · Settlement received · Goa TripUPI₹200You received'])
    expect(within(region('Filters')).getByLabelText('Transaction type')).toHaveValue('settlement_received')
  })

  it('confirms a pending payment right from the ledger: it moves into the balance', async () => {
    const user = userEvent.setup()
    const { fake } = haris()
    renderApp('/app/ledgers', fake)
    const pending = await screen.findByRole('region', { name: 'Pending' })
    await user.click(rowsOf('Pending')[0]!.querySelector('summary')!)
    await user.click(within(pending).getByRole('button', { name: 'Confirm I got it' }))
    expect(await screen.findByText('✅ Payment of ₹150 confirmed')).toBeInTheDocument()
    await waitFor(() => expect(summaries('Transactions')[0]).toBe('🤝Priya paid you8 Dec 2026 · Settlement received · Goa Trip₹150You receivedBalance ₹0'))
    expect(stat('Where you stand', 'Balance with others')).toHaveTextContent('All settled')
    // Nothing pending any more: the section goes.
    expect(screen.queryByRole('region', { name: 'Pending' })).toBeNull()
  })

  it('with nothing yet, says where things will come from', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app/ledgers', fake)
    expect(await screen.findByText('Nothing in your ledger yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add a personal expense' })).toHaveAttribute('href', '/app/expenses/personal/new')
    expect(screen.queryByRole('region', { name: 'Filters' })).toBeNull()
  })

  it('says so when the ledger can’t be read, and tries again', async () => {
    const user = userEvent.setup()
    const { fake } = haris()
    fake.groups.failNext('get_personal_ledger', { code: 'XX000', message: 'boom' })
    renderApp('/app/ledgers', fake)
    expect(await screen.findByText("We couldn't load your groups. Please try again.")).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: /try again/i })[0]!)
    expect(await screen.findByRole('region', { name: 'Transactions' })).toBeInTheDocument()
  })
})

describe('The dashboard', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows what you spent and your latest activity, from your ledger', async () => {
    const { fake } = haris()
    renderApp('/app', fake)
    const overview = await screen.findByRole('region', { name: 'Your money at a glance' })
    const card = (label: string) => within(overview).getAllByRole('listitem').find((c) => c.textContent?.startsWith(label))!
    await waitFor(() => expect(card('Total personal spending')).toHaveTextContent('Total personal spending₹700'))
    const activity = screen.getByRole('region', { name: 'Recent activity' })
    const rows = await within(activity).findAllByRole('listitem')
    expect(rows.map((r) => r.textContent!.replace(/ · [^·]*₹/, ' · …₹'))).toEqual([
      '🤝Priya paid youNeeds your action: Goa Trip · You received · not counted yet · …₹150',
      '🤝Rahul paid youSettlement: Goa Trip · You received · …₹200',
      '↩️Refund: DinnerGroup expense: Goa Trip · You received · …₹300',
      '🍜TeaGroup expense: Goa Trip · You owe · …₹50',
      '🍜DinnerGroup expense: Goa Trip · You paid · …₹900',
      '🛍️BooksPersonal expense: Personal · You paid · …₹450',
    ])
  })
})

describe('Personal expenses', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('adds one, lists it, and shows it in your ledger posted to your own books', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app/expenses', fake)
    expect(await screen.findByText('No personal expenses yet')).toBeInTheDocument()
    await user.click(screen.getAllByRole('link', { name: /Personal expense/ })[0]!)
    expect(await screen.findByRole('heading', { level: 1, name: 'Add a personal expense' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(screen.getByText('Say what it was for.')).toBeInTheDocument()
    expect(screen.getByText('Enter the amount.')).toBeInTheDocument()
    expect(screen.getByText('Pick a category.')).toBeInTheDocument()
    expect(screen.getByText('Pick how you paid.')).toBeInTheDocument()
    expect(screen.getByLabelText('What was it for?')).toHaveFocus()
    expect(fake.groups.personalExpenses).toEqual([])

    await user.type(screen.getByLabelText('What was it for?'), 'Haircut')
    await user.type(screen.getByLabelText('Amount'), '350')
    await user.click(within(screen.getByRole('group', { name: 'Category' })).getByRole('radio', { name: 'Other' }))
    await user.click(within(screen.getByRole('group', { name: 'How did you pay?' })).getByRole('radio', { name: 'UPI' }))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(screen.getByText('🪙 Haircut added (₹350)')).toBeInTheDocument()
    expect(fake.groups.personalExpenses).toMatchObject([{ title: 'Haircut', amount_paise: 35000, category: 'other', status: 'recorded' }])
    expect(fake.groups.personalEntries.map((e) => e.postings)).toEqual([
      [
        { account: 'spending', amount_paise: 35000 },
        { account: 'wallet', amount_paise: -35000 },
      ],
    ])
    const list = await screen.findByRole('region', { name: 'Your personal expenses' })
    expect(within(list).getByRole('link', { name: 'Edit Haircut' })).toHaveTextContent('₹350')
  })

  it('edits one as a correction (reversal + new entry), and deletes one as a reversal', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const books = fake.groups.seedPersonalExpense({ title: 'Books', amountPaise: 45000, category: 'shopping' })
    renderApp(`/app/expenses/personal/${books.id}/edit`, fake)
    const amount = await screen.findByLabelText('Amount')
    expect(amount).toHaveValue('450')
    await user.clear(amount)
    await user.type(amount, '400')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(fake.groups.personalEntries.map((e) => [e.kind, e.postings[0]!.amount_paise])).toEqual([
      ['expense', 45000],
      ['reversal', -45000],
      ['expense', 40000],
    ])

    await user.click(await screen.findByRole('link', { name: 'Edit Books' }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Delete Books?' })).getByRole('button', { name: 'Delete expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(fake.groups.personalExpenses[0]).toMatchObject({ status: 'deleted' })
    expect(fake.groups.personalEntries.map((e) => e.kind)).toEqual(['expense', 'reversal', 'expense', 'reversal'])
    expect(await screen.findByText('No personal expenses yet')).toBeInTheDocument()

    // In the ledger, the corrections are adjustments, and nothing is spent.
    renderApp('/app/ledgers', fake)
    await screen.findAllByRole('region', { name: 'Transactions' })
    const ledger = screen.getAllByRole('region', { name: 'Transactions' }).at(-1)!
    const titles = [...ledger.querySelectorAll('summary')].map((s) => s.textContent)
    expect(titles.filter((t) => t!.includes('Adjustment'))).toHaveLength(2)
  })
})

describe('Payments and refunds in a group’s ledger', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('records a payment from the settlement plan: Rahul owes Hari, Hari records receiving it, and it counts at once', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL, PRIYA] })
    fake.groups.seedExpense(g.id, {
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
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const owed = await screen.findByRole('region', { name: 'Who owes whom' })
    const rahul = [...owed.querySelectorAll('li > details')].find((d) => d.textContent!.includes('Rahul owes you'))!
    await user.click(rahul.querySelector('summary')!)
    await user.click(within(rahul as HTMLElement).getByRole('button', { name: "Record Rahul's payment" }))

    const dialog = screen.getByRole('dialog', { name: 'Record a payment' })
    expect(within(dialog).getByRole('radio', { name: 'Someone paid me' })).toBeChecked()
    expect(within(dialog).getByLabelText('Who paid you?')).toHaveValue(RAHUL.member_id)
    expect(within(dialog).getByLabelText('Amount')).toHaveValue('300')
    expect(within(dialog).getByTestId('payment-hint')).toHaveTextContent("It counts straight away: you're confirming you got it.")
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText("🤝 Rahul's payment of ₹300 recorded")).toBeInTheDocument()
    expect(fake.groups.settlements).toMatchObject([{ from_member_id: RAHUL.member_id, to_member_id: HARI.member_id, amount_paise: 30000, status: 'confirmed' }])

    await waitFor(() => expect([...region('Who owes whom').querySelectorAll('summary')].map((s) => s.textContent)).toEqual(['Priya owes you₹300']))
    const payments = region('Payments')
    expect(payments.querySelector('summary')).toHaveTextContent('Rahul paid you')
    expect(payments.querySelector('summary')).toHaveTextContent('₹300Confirmed')
    expect(within(region('Members')).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'MemberPaidShareSettledOwesIs owedBalance',
      '🦊You₹900₹300−₹300₹0₹300+₹300',
      '😎Rahul₹0₹300+₹300₹0₹0₹0',
      '🌸Priya₹0₹300₹0₹300₹0−₹300',
      'Total₹900₹900₹0₹300₹300₹0',
    ])
    expect(region('Balances')).toHaveTextContent('Settled up: Rahul.')
  })

  it('a payment Hari makes waits for whoever received it; he can cancel it', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL] })
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    await user.click(await within(await screen.findByRole('region', { name: 'Who owes whom' })).findByRole('button', { name: 'Record a payment' }))
    const dialog = screen.getByRole('dialog', { name: 'Record a payment' })
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(within(dialog).getByText('Enter the amount.')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Amount'), '120')
    expect(within(dialog).getByTestId('payment-hint')).toHaveTextContent("Rahul will be asked to confirm they got it. It doesn't count until then.")
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('🤝 Payment of ₹120 to Rahul recorded: waiting for them to confirm')).toBeInTheDocument()

    // Not in any balance yet: listed with the group's balances as pending.
    const waiting = await within(region('Balances')).findByRole('list', { name: 'Pending settlements' })
    expect(within(waiting).getAllByRole('listitem').map((li) => li.textContent)).toEqual(["You paid Rahul, waiting for Rahul to confirmNot in these balances until it's confirmed₹120"])
    expect(stat('Group overview', 'Outstanding settlements')).toHaveTextContent('₹0Everyone is settled up · 1 payment awaiting confirmation')
    const payment = await within(region('Payments')).findByText('You paid Rahul')
    const row = payment.closest('details')!
    expect(row.querySelector('summary')).toHaveTextContent('Waiting to be confirmed')
    await user.click(row.querySelector('summary')!)
    expect(row).toHaveTextContent("Waiting for Rahul to confirm it. It doesn't count until then.")
    await user.click(within(row).getByRole('button', { name: 'Cancel payment' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Cancel this payment?' })).getByRole('button', { name: 'Cancel payment' }))
    await waitFor(() => expect(region('Payments').querySelector('summary')).toHaveTextContent('Cancelled'))
    expect(fake.groups.entries).toEqual([])
    expect(within(region('Balances')).getByText('No payments waiting to be confirmed.')).toBeInTheDocument()
  })

  it('records a refund with a live preview of each person’s part, worked out again by the server', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL, PRIYA] })
    fake.groups.seedExpense(g.id, {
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
    renderApp(`/app/groups/${g.id}/ledger`, fake)
    const history = await screen.findByRole('region', { name: 'Transaction history' })
    const dinner = within(history).getByText('Dinner').closest('details')!
    await user.click(dinner.querySelector('summary')!)
    await user.click(within(dinner).getByRole('button', { name: 'Record a refund' }))

    const dialog = screen.getByRole('dialog', { name: 'Record a refund' })
    expect(within(dialog).getByLabelText('Who got the money back?')).toHaveValue(HARI.member_id)
    await user.type(within(dialog).getByLabelText('How much came back?'), '1000')
    await user.click(within(dialog).getByRole('button', { name: 'Record refund' }))
    expect(within(dialog).getByText("That's more than is left to refund: at most ₹900 for these people.")).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('How much came back?'))
    await user.type(within(dialog).getByLabelText('How much came back?'), '100')
    expect(within(dialog).getByTestId('refund-preview').textContent).toBe('You₹33.34Rahul₹33.33Priya₹33.33')

    await user.click(within(dialog).getByRole('radio', { name: 'Only some people' }))
    await user.click(within(dialog).getByRole('checkbox', { name: /Rahul/ }))
    expect(within(dialog).getByTestId('refund-preview').textContent).toBe('Rahul₹100')
    await user.click(within(dialog).getByRole('button', { name: 'Record refund' }))
    expect(await screen.findByText('↩️ ₹100 back on Dinner recorded')).toBeInTheDocument()
    expect(fake.groups.refunds).toMatchObject([{ amount_paise: 10000, received_by: HARI.member_id, shares: [{ member_id: RAHUL.member_id, amount_paise: 10000 }] }])

    await waitFor(() => expect(within(region('Transaction history')).getByText('Dinner').closest('details')!.querySelector('summary')).toHaveTextContent('₹100 back'))
    expect(within(region('Members')).getAllByRole('row').map((r) => r.textContent)).toEqual([
      'MemberPaidShareOwesIs owedBalance',
      '🦊You₹800₹300₹0₹500+₹500',
      '😎Rahul₹0₹200₹200₹0−₹200',
      '🌸Priya₹0₹300₹300₹0−₹300',
      'Total₹800₹800₹500₹500₹0',
    ])
    expect(stat('Group overview', 'Approved spending')).toHaveTextContent('₹8001 approved expense · ₹100 refunded')
  })
})

describe('SettlementsPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  /**
   * Hari's month in Goa (Priya owes him ₹150, which she says she has paid), and a flat where Priya
   * paid ₹500 for Rahul and Rahul paid ₹300 for Hari. In the flat's plan Hari pays Priya, whom he
   * never shared an expense with: only balances count.
   */
  function twoGroups() {
    const { fake } = haris()
    const me = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', avatar_emoji: '🦊', role: 'admin' })
    const rahul = makeMemberRow({ user_id: RAHUL.user_id, full_name: 'Rahul', avatar_emoji: '😎' })
    const priya = makeMemberRow({ user_id: PRIYA.user_id, full_name: 'Priya', avatar_emoji: '🌸' })
    const flat = fake.groups.seed(makeGroupRow({ name: 'Flat', emoji: '🏠' }), { members: [me, rahul, priya] })
    fake.groups.seedExpense(flat.id, { title: 'Groceries', totalPaise: 50000, paidBy: priya.member_id, shares: [[rahul.member_id, 50000]] })
    fake.groups.seedExpense(flat.id, { title: 'Internet', totalPaise: 30000, paidBy: rahul.member_id, shares: [[me.member_id, 30000]] })
    return { fake, flat, priya }
  }

  it('lists your part in each group’s settlement plan, with payments waiting to be confirmed', async () => {
    const user = userEvent.setup()
    const { fake, priya } = twoGroups()
    renderApp('/app/settlements', fake)
    const section = await screen.findByRole('region', { name: 'Who you owe, and who owes you' })
    expect(within(section).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Priya owes youGoa Trip₹150 waiting to be confirmed₹150Record their payment',
      'You owe PriyaFlat₹300Record paying',
    ])

    // Paying Priya, from the flat's plan: she's preselected, with what Hari owes her.
    await user.click(within(section).getByRole('button', { name: 'Record paying' }))
    const dialog = screen.getByRole('dialog', { name: 'Record a payment' })
    expect(within(dialog).getByLabelText('Who did you pay?')).toHaveValue(priya.member_id)
    expect(within(dialog).getByLabelText('Amount')).toHaveValue('300')
    await user.click(within(dialog).getByRole('button', { name: 'Record payment' }))
    expect(await screen.findByText('🤝 Payment of ₹300 to Priya recorded: waiting for them to confirm')).toBeInTheDocument()
    await waitFor(() =>
      expect(within(region('Who you owe, and who owes you')).getAllByRole('listitem')[1]).toHaveTextContent('You owe PriyaFlat₹300 waiting to be confirmed₹300Record paying'),
    )
    expect(within(region('Waiting for others')).getByText('You paid Priya')).toBeInTheDocument()
  })

  it('settled up everywhere, or balances that fail to load, say so', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [HARI, RAHUL] })
    fake.groups.failNext('list_my_group_balances', { code: 'XX000', message: 'boom' })
    renderApp('/app/settlements', fake)
    expect(await screen.findByRole('alert')).toHaveTextContent('Try again')
    await user.click(screen.getByRole('button', { name: /try again/i }))
    expect(await within(await screen.findByRole('region', { name: 'Who you owe, and who owes you' })).findByText("You're settled up with everyone")).toBeInTheDocument()
  })
})
