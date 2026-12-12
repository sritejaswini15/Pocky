import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { localDateInput } from '../lib/expenses'
import { formatLongDate } from '../lib/greeting'

function renderDashboard() {
  const fake = createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
  })
  renderApp('/app', fake)
  return fake
}

describe('DashboardPage (every figure is real; notifications are still to come)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('greets the user by name with today’s date', async () => {
    renderDashboard()
    expect(await screen.findByRole('heading', { level: 1, name: 'Hey Ananya Rao 👋' })).toBeInTheDocument()
    expect(screen.getByText(formatLongDate(new Date()))).toBeInTheDocument()
  })

  it('shows all six overview cards, each a real figure (or, for a balance nobody has told Pocky, a way to give it)', async () => {
    renderDashboard()
    const overview = await screen.findByRole('region', { name: 'Your money at a glance' })
    const cards = within(overview).getAllByRole('listitem')
    expect(cards).toHaveLength(6)
    const card = (label: string) => cards.find((c) => c.textContent?.startsWith(label))!
    // Pocky doesn't know your balance until you tell it: no figure, and a link to give one.
    await waitFor(() => expect(card('Available balance')).toHaveTextContent('Not known yet.'))
    expect(within(card('Available balance')).getByRole('link', { name: 'Tell Pocky your balance' })).toHaveAttribute('href', '/app/budgets/setup')
    // Nothing set aside: a real ₹0 (Phase 9B).
    await waitFor(() => expect(card('Savings reserved')).toHaveTextContent('Savings reserved₹0'))
    // No groups, so nothing owed either way: real figures, not placeholders.
    await waitFor(() => expect(card('You owe')).toHaveTextContent('You owe₹0'))
    expect(card('You are owed')).toHaveTextContent('You are owed₹0')
    expect(card('You owe')).not.toHaveTextContent('No figure yet.')
    // Nothing spent yet: a real ₹0 from your ledger.
    await waitFor(() => expect(card('Total personal spending')).toHaveTextContent('Total personal spending₹0'))
    // Nothing waiting for an answer (Phase 8): a real 0.
    await waitFor(() => expect(card('Pending approvals')).toHaveTextContent('Pending approvals0'))
    expect(card('Pending approvals')).not.toHaveTextContent('No figure yet.')
  })

  it('"You owe" and "You are owed" add up your balance in every group, archived ones too', async () => {
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
    })
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_balance_paise: 60000 }))
    fake.groups.seed(makeGroupRow({ name: 'Flat', my_balance_paise: -25050 }))
    fake.groups.seed(makeGroupRow({ name: 'Office', my_balance_paise: -10000, status: 'archived' }))
    fake.groups.seed(makeGroupRow({ name: 'Even', my_balance_paise: 0 }))
    renderApp('/app', fake)
    const overview = await screen.findByRole('region', { name: 'Your money at a glance' })
    const card = (label: string) => within(overview).getAllByRole('listitem').find((c) => c.textContent?.startsWith(label))!
    await waitFor(() => expect(card('You owe')).toHaveTextContent('₹350.50'))
    expect(card('You are owed')).toHaveTextContent('₹600')
  })

  it('groups, activity and spending sections explain what will appear and when', async () => {
    renderDashboard()
    const groups = await screen.findByRole('region', { name: 'Your groups' })
    expect(await within(groups).findByText("You're not in any groups yet")).toBeInTheDocument()
    expect(within(groups).getByRole('button', { name: /create a group/i })).toBeInTheDocument()

    const activity = screen.getByRole('region', { name: 'Recent activity' })
    expect(await within(activity).findByText('No activity yet')).toBeInTheDocument()

    const spending = screen.getByRole('region', { name: 'Spending overview' })
    for (const panel of ['By category', 'This week', 'This month', 'Budget progress']) {
      expect(within(spending).getByRole('heading', { name: panel })).toBeInTheDocument()
    }
    // Spending is real (Phase 10): nothing yet.
    expect(await within(spending).findByText('Nothing spent this week.')).toBeInTheDocument()
    expect(await within(spending).findAllByText('Nothing spent this month.')).toHaveLength(2)
    expect(within(spending).queryByText('Not tracking yet')).not.toBeInTheDocument()
    // Budgets are real (Phase 9B): none set yet.
    expect(await within(spending).findByText('No overall monthly budget yet.')).toBeInTheDocument()
  })

  it('the spending overview: this month by category, and this week and month so far, leading to Insights', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
    })
    const today = localDateInput()
    fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 30_000, date: today, category: 'food' })
    fake.groups.seedPersonalExpense({ title: 'Cab', amountPaise: 45_050, date: today, category: 'travel' })
    renderApp('/app', fake)
    const spending = await screen.findByRole('region', { name: 'Spending overview' })
    const panel = (name: string) => within(spending).getByRole('heading', { name }).parentElement!
    await waitFor(() => expect(panel('By category')).toHaveTextContent('🛺 Travel₹450.50🍜 Food₹300'))
    // Her first records: nothing before them to compare with.
    await waitFor(() => expect(panel('This week')).toHaveTextContent(/^This weekSo far₹750\.50$/))
    expect(panel('This month')).toHaveTextContent(/^This monthSo far₹750\.50$/)
    await user.click(within(spending).getByRole('link', { name: 'See insights' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/insights'))
  })

  it('"View all groups" opens Groups', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await user.click(await screen.findByRole('link', { name: /view all groups/i }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/groups'))
  })

  it('lists the user’s active groups, newest activity first, linking to each group', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
    })
    const goa = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', created_at: '2026-12-03T10:00:00Z' }))
    fake.groups.seed(makeGroupRow({ name: 'Roommates', emoji: '🏠', theme: 'mint', created_at: '2026-12-01T10:00:00Z' }))
    fake.groups.seed(makeGroupRow({ name: 'Old Trip', status: 'archived', archived_at: '2026-12-02T10:00:00Z' }))
    renderApp('/app', fake)
    const groups = await screen.findByRole('region', { name: 'Your groups' })
    const rows = await within(groups).findAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('Goa Trip'),
      expect.stringContaining('Roommates'),
    ])
    expect(rows[0]).toHaveTextContent('1 member · You created the group')
    expect(rows[0]).toHaveTextContent('All settled')
    await user.click(within(rows[0]!).getByRole('link'))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/app/groups/${goa.id}`))
  })

  it('quick actions: Add expense, Scan bill and View settlements navigate', async () => {
    const user = userEvent.setup()
    renderDashboard()
    const actions = await screen.findByRole('region', { name: 'Quick actions' })
    expect(within(actions).getByRole('link', { name: /add expense/i })).toHaveAttribute('href', '/app/expenses/new')
    expect(within(actions).getByRole('link', { name: /scan bill/i })).toHaveAttribute('href', '/app/receipts/new')

    // Groups exist now: "Create group" opens the real form.
    const create = within(actions).getByRole('button', { name: /create group/i })
    expect(create).not.toHaveAttribute('aria-disabled')
    await user.click(create)
    const dialog = await screen.findByRole('dialog', { name: 'Create a group' })
    expect(within(dialog).getByLabelText('Group name')).toHaveFocus()
    await user.keyboard('{Escape}')

    await user.click(within(actions).getByRole('link', { name: /view settlements/i }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/settlements'))
    expect(screen.getByRole('heading', { level: 1, name: 'Settlements' })).toBeInTheDocument()
  })
})

describe('Safe to spend on the dashboard (Phase 9B)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('asks for your balance before it says what’s safe to spend', async () => {
    renderDashboard()
    const card = await screen.findByRole('region', { name: 'Safe to spend' })
    expect(await within(card).findByRole('link', { name: 'Set up' })).toHaveAttribute('href', '/app/budgets/setup')
    expect(within(card).queryByTestId('dashboard-safe-to-spend')).not.toBeInTheDocument()
  })

  it('shows safe to spend, what it’s after, money expected in and alerts; the cards and budget panel agree', async () => {
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
    })
    const today = localDateInput()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_balance_paise: 60_000 }))
    fake.groups.seed(makeGroupRow({ name: 'Flat', my_balance_paise: -25_000 }))
    fake.groups.money.seedSettings({ savings_target_paise: 500_000, alert_below_paise: 1_000_000 })
    fake.groups.money.seedBalance(3_000_000, today)
    fake.groups.money.seedMove('reserve', 500_000, today)
    fake.groups.money.seedBill({ name: 'Rent', amount_paise: 1_500_000, first_due: today, category: 'rent' })
    fake.groups.money.seedBudget({ category: 'food', amount_paise: 100_000 })
    fake.groups.money.seedBudget({ amount_paise: 2_000_000 })
    fake.groups.seedPersonalExpense({ title: 'Dinner', amountPaise: 90_000, category: 'food', date: today })
    renderApp('/app', fake)

    const card = await screen.findByRole('region', { name: 'Safe to spend' })
    // ₹30,000 − ₹900 = ₹29,100 available; − ₹5,000 savings − ₹250 owed − ₹15,000 rent.
    await waitFor(() => expect(within(card).getByTestId('dashboard-safe-to-spend')).toHaveTextContent('₹8,850'))
    expect(card).toHaveTextContent('₹29,100 available, after ₹5,000 in savings, ₹250 you owe in groups and ₹15,000 in bills due by')
    expect(card).toHaveTextContent('Expected in: ₹600')
    const alerts = within(card).getByRole('list', { name: 'Alerts' })
    expect(alerts).toHaveTextContent('Safe to spend is below ₹10,000')
    expect(alerts).toHaveTextContent('🍜 Food: 90% of the budget used')
    expect(within(card).getByRole('link', { name: /Budgets and savings/ })).toHaveAttribute('href', '/app/budgets')

    const overview = screen.getByRole('region', { name: 'Your money at a glance' })
    const metric = (label: string) => within(overview).getAllByRole('listitem').find((c) => c.textContent?.startsWith(label))!
    await waitFor(() => expect(metric('Available balance')).toHaveTextContent('Available balance₹29,100'))
    await waitFor(() => expect(metric('Savings reserved')).toHaveTextContent('Savings reserved₹5,000'))

    const spending = screen.getByRole('region', { name: 'Spending overview' })
    await waitFor(() => expect(within(spending).getByRole('progressbar', { name: 'Budget used' })).toHaveAttribute('aria-valuenow', '4'))
    expect(spending).toHaveTextContent('₹900 of ₹20,000')
  })
})
