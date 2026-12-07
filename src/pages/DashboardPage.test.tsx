import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { formatLongDate } from '../lib/greeting'

function renderDashboard() {
  const fake = createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Ananya Rao', avatar_emoji: '🦋', onboarding_completed: true }),
  })
  renderApp('/app', fake)
  return fake
}

describe('DashboardPage (no financial modules yet; groups are real)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('greets the user by name with today’s date', async () => {
    renderDashboard()
    expect(await screen.findByRole('heading', { level: 1, name: 'Hey Ananya Rao 👋' })).toBeInTheDocument()
    expect(screen.getByText(formatLongDate(new Date()))).toBeInTheDocument()
  })

  it('shows all six overview cards with labelled empty states and no invented figures', async () => {
    renderDashboard()
    const overview = await screen.findByRole('region', { name: 'Your money at a glance' })
    const expectations: [string, string][] = [
      ['Available balance', 'Arrives with personal finance tracking'],
      ['Savings reserved', 'Arrives with savings goals'],
      ['Total personal spending', 'Arrives with expense tracking'],
      ['You owe', 'Arrives with group balances'],
      ['You are owed', 'Arrives with group balances'],
      ['Pending approvals', 'Arrives with expense approvals'],
    ]
    const cards = within(overview).getAllByRole('listitem')
    expect(cards).toHaveLength(6)
    expectations.forEach(([label, caption], i) => {
      expect(cards[i]).toHaveTextContent(label)
      expect(cards[i]).toHaveTextContent(caption)
      expect(cards[i]).toHaveTextContent('No figure yet.')
    })
    // Nothing anywhere on the dashboard is a money amount.
    expect(screen.getByRole('main').textContent).not.toMatch(/₹|\d+\.\d{2}/)
  })

  it('groups, activity and spending sections explain what will appear and when', async () => {
    renderDashboard()
    const groups = await screen.findByRole('region', { name: 'Your groups' })
    expect(await within(groups).findByText("You're not in any groups yet")).toBeInTheDocument()
    expect(within(groups).getByRole('button', { name: /create a group/i })).toBeInTheDocument()

    const activity = screen.getByRole('region', { name: 'Recent activity' })
    expect(within(activity).getByText('Nothing here yet')).toBeInTheDocument()

    const spending = screen.getByRole('region', { name: 'Spending overview' })
    for (const panel of ['By category', 'This week', 'This month', 'Budget progress']) {
      expect(within(spending).getByRole('heading', { name: panel })).toBeInTheDocument()
    }
    expect(within(spending).getAllByText('Not tracking yet')).toHaveLength(4)
    expect(within(spending).getByText(/arrives with budgets/i)).toBeInTheDocument()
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

  it('quick actions: unbuilt ones say so, Add expense and View settlements navigate', async () => {
    const user = userEvent.setup()
    renderDashboard()
    const actions = await screen.findByRole('region', { name: 'Quick actions' })
    expect(within(actions).getByRole('link', { name: /add expense/i })).toHaveAttribute('href', '/app/expenses/new')
    const scan = within(actions).getByRole('button', { name: /scan bill/i })
    expect(scan).toHaveAttribute('aria-disabled', 'true')
    await user.click(scan)
    expect(await screen.findByText('Scan bill arrives with bill scanning in an upcoming update.')).toBeInTheDocument()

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
