import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const signedIn = () =>
  createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🐼', onboarding_completed: true }),
  })

const at = () => screen.getByTestId('location').textContent

// Each section's route and the H1 it renders.
const PAGES: [link: string, path: string, heading: RegExp][] = [
  ['Groups', '/app/groups', /^Groups$/],
  ['Expenses', '/app/expenses', /^Expenses$/],
  ['Budgets', '/app/budgets', /^Budgets and savings$/],
  ['Ledgers', '/app/ledgers', /^Your ledger$/],
  ['Settlements', '/app/settlements', /^Settlements$/],
  ['Insights', '/app/insights', /^Insights$/],
  ['Inbox', '/app/inbox', /^Inbox$/],
  ['Settings', '/app/settings', /^Settings$/],
  ['Dashboard', '/app', /^Hey Hari/],
]

describe('AppShell navigation', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows a skeleton of the app while the session and profile load', () => {
    renderApp('/app', signedIn())
    expect(screen.getByText('Loading Pocky…')).toBeInTheDocument()
  })

  it('desktop sidebar: every item navigates client-side and keeps the session', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app', fake)
    await screen.findByRole('heading', { level: 1, name: /hey hari/i })
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' })

    for (const [link, path, heading] of PAGES) {
      await user.click(within(sidebar).getByRole('link', { name: link }))
      await waitFor(() => expect(at()).toBe(path))
      expect(screen.getByRole('heading', { level: 1, name: heading })).toBeInTheDocument()
      expect(within(sidebar).getByRole('link', { name: link })).toHaveAttribute('aria-current', 'page')
    }

    await user.click(within(sidebar).getByRole('link', { name: /hari/i }))
    await waitFor(() => expect(at()).toBe('/app/profile'))
    expect(screen.getByRole('heading', { level: 1, name: 'Profile' })).toBeInTheDocument()

    // The auth provider never remounted and nobody was signed out along the way.
    expect(fake.auth.onAuthStateChange).toHaveBeenCalledTimes(1)
    expect(fake.auth.signOut).not.toHaveBeenCalled()
  })

  it('sets the tab title for each page', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    await screen.findByRole('heading', { level: 1, name: /hey hari/i })
    expect(document.title).toBe('Dashboard · Pocky')
    await user.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: 'Groups' }))
    await waitFor(() => expect(document.title).toBe('Groups · Pocky'))
  })

  it('phone bottom bar: Dashboard, Groups, Add, Insights and Profile', async () => {
    const user = userEvent.setup()
    renderApp('/app/groups', signedIn())
    const bottom = await screen.findByRole('navigation', { name: 'Bottom' })
    const items = within(bottom).getAllByRole('listitem').map((li) => li.textContent?.trim() || within(li).getByRole('button').getAttribute('aria-label'))
    expect(items).toEqual(['Dashboard', 'Groups', 'Add', 'Insights', 'Profile'])

    await user.click(within(bottom).getByRole('link', { name: 'Insights' }))
    await waitFor(() => expect(at()).toBe('/app/insights'))
    await user.click(within(bottom).getByRole('link', { name: 'Profile' }))
    await waitFor(() => expect(at()).toBe('/app/profile'))
    await user.click(within(bottom).getByRole('link', { name: 'Dashboard' }))
    await waitFor(() => expect(at()).toBe('/app'))
  })

  it('the Add button opens the add sheet, where every action works', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    const bottom = await screen.findByRole('navigation', { name: 'Bottom' })
    await user.click(within(bottom).getByRole('button', { name: 'Add' }))
    const sheet = screen.getByRole('dialog', { name: 'Add to Pocky' })
    expect(within(sheet).queryByText('Coming soon')).not.toBeInTheDocument()
    const add = within(sheet).getByRole('link', { name: /add expense/i })
    expect(add).toHaveAttribute('href', '/app/expenses/new')
    const scan = within(sheet).getByRole('link', { name: /scan bill/i })
    expect(scan).toHaveAttribute('href', '/app/receipts/new')
    await user.click(scan)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/receipts/new'))
    expect(screen.queryByRole('dialog', { name: 'Add to Pocky' })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Scan a receipt' })).toBeInTheDocument()
  })

  it('"Create group" in the add sheet swaps the sheet for the create-group form', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    const bottom = await screen.findByRole('navigation', { name: 'Bottom' })
    await user.click(within(bottom).getByRole('button', { name: 'Add' }))
    const sheet = screen.getByRole('dialog', { name: 'Add to Pocky' })
    const create = within(sheet).getByRole('button', { name: /create group/i })
    expect(create).not.toHaveAttribute('aria-disabled')
    expect(create).not.toHaveTextContent('Coming soon')
    await user.click(create)
    expect(screen.queryByRole('dialog', { name: 'Add to Pocky' })).not.toBeInTheDocument()
    expect(await screen.findByRole('dialog', { name: 'Create a group' })).toBeInTheDocument()
  })

  it('"Add expense" in the add sheet closes it and opens the new-expense page', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    const bottom = await screen.findByRole('navigation', { name: 'Bottom' })
    await user.click(within(bottom).getByRole('button', { name: 'Add' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Add to Pocky' })).getByRole('link', { name: /add expense/i }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/expenses/new'))
    expect(screen.queryByRole('dialog', { name: 'Add to Pocky' })).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { level: 1, name: 'Add an expense' })).toBeInTheDocument()
  })

  it('the desktop "Add expense" button opens the same sheet', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    const sidebar = await screen.findByRole('complementary', { name: 'Sidebar' })
    await user.click(within(sidebar).getByRole('button', { name: 'Add expense' }))
    expect(screen.getByRole('dialog', { name: 'Add to Pocky' })).toBeInTheDocument()
  })

  it('phone menu opens a drawer with every section and closes after choosing one', async () => {
    const user = userEvent.setup()
    renderApp('/app', signedIn())
    await user.click(await screen.findByRole('button', { name: 'Open menu' }))
    const drawer = screen.getByRole('dialog', { name: 'Menu' })
    for (const name of ['Dashboard', 'Groups', 'Expenses', 'Budgets', 'Ledgers', 'Settlements', 'Insights', 'Inbox', 'Settings']) {
      expect(within(drawer).getByRole('link', { name })).toBeInTheDocument()
    }
    await user.click(within(drawer).getByRole('link', { name: 'Ledgers' }))
    await waitFor(() => expect(at()).toBe('/app/ledgers'))
    expect(screen.queryByRole('dialog', { name: 'Menu' })).not.toBeInTheDocument()
  })

  it('the inbox button counts the transactions waiting to be classified, and opens the inbox', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app', fake)
    const empty = await screen.findAllByRole('link', { name: 'No transactions to classify' })
    expect(empty.length).toBeGreaterThan(0)
    fake.groups.inbox.seed({ occurred_on: '2026-01-05', amount_paise: 45000, counterparty: 'Swiggy' })
    fake.groups.inbox.seed({ occurred_on: '2026-01-06', amount_paise: 12000, counterparty: 'Uber' })
    // Fetched again on the next page.
    await user.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: 'Groups' }))
    const buttons = await screen.findAllByRole('link', { name: '2 transactions to classify' })
    await user.click(buttons[0]!)
    await waitFor(() => expect(at()).toBe('/app/inbox'))
    expect(await screen.findByRole('heading', { name: 'Swiggy' })).toBeInTheDocument()
  })

  it('the bell counts unread notifications, on the phone bar and the sidebar, and opens them', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app', fake)
    expect((await screen.findAllByRole('link', { name: 'Notifications, none unread' })).length).toBe(2)
    fake.groups.notifications.seed({ kind: 'new_member', data: { group: { name: 'Goa Trip' }, member: 'Rahul' }, link: '/app/groups' })
    // Fetched again on the next page.
    await user.click(within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: 'Groups' }))
    const bells = await screen.findAllByRole('link', { name: 'Notifications, 1 unread' })
    expect(bells).toHaveLength(2)
    await user.click(bells[0]!)
    await waitFor(() => expect(at()).toBe('/app/notifications'))
    expect(await screen.findByRole('button', { name: 'Unread: Rahul joined Goa Trip' })).toBeInTheDocument()
  })

  it('unknown /app pages show an in-app not-found page, still signed in', async () => {
    renderApp('/app/nope', signedIn())
    expect(await screen.findByRole('heading', { level: 1, name: /wandered off/i })).toBeInTheDocument()
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument()
  })

  it('signed-out visitors to any /app page land on /login', async () => {
    renderApp('/app/settings', createFakeSupabase())
    await waitFor(() => expect(at()).toBe('/login'))
  })
})
