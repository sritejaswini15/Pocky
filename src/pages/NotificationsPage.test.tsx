import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

/* Notifications (Phase 12): the bell's unread count, the list (read and unread), mark all as read,
   opening one goes to its screen, and new ones arrive live over your private channel. */

const group = { id: '10000000-0000-4000-8000-000000000001', name: 'Goa Trip', emoji: '🏖️' }
const location = () => screen.getByTestId('location').textContent
const toast = () => screen.getAllByRole('status').find((s) => s.getAttribute('aria-live') === 'polite')!
const bell = () => within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', { name: /^Notifications/ })
const list = () => screen.getByRole('list', { name: 'Notifications' })

function asha() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }) })
}
type Fake = ReturnType<typeof asha>

function seedThree(fake: Fake) {
  fake.groups.notifications.seed({
    kind: 'group_invitation',
    group_id: group.id,
    data: { group, actor: 'Rahul' },
    link: `/app/groups/${group.id}`,
    created_at: '2026-12-10T10:00:00Z',
    read_at: '2026-12-10T11:00:00Z',
  })
  fake.groups.notifications.seed({
    kind: 'expense_awaiting_approval',
    group_id: group.id,
    data: { group, expense: { title: 'Dinner', amount_paise: 90000 }, actor: 'Rahul', share_paise: 45000 },
    link: `/app/groups/${group.id}/expenses/20000000-0000-4000-8000-000000000001`,
    created_at: '2026-12-11T10:00:00Z',
  })
  fake.groups.notifications.seed({
    kind: 'budget_approaching',
    data: { budget: { category_name: 'Food', period: 'month', amount_paise: 1000000, spent_paise: 800000 } },
    link: '/app/budgets',
    created_at: '2026-12-12T08:00:00Z',
  })
}

describe('Notifications', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('the bell shows how many are unread and opens the list, newest first', async () => {
    const user = userEvent.setup()
    const fake = asha()
    seedThree(fake)
    renderApp('/app', fake)
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, 2 unread'))
    expect(within(bell()).getByText('2')).toBeInTheDocument()
    await user.click(bell())
    await waitFor(() => expect(location()).toBe('/app/notifications'))
    expect(await screen.findByRole('heading', { level: 1, name: 'Notifications' })).toBeInTheDocument()
    const items = within(list()).getAllByRole('listitem')
    expect(items.map((li) => within(li).getAllByRole('button')[0])).toEqual([
      screen.getByRole('button', { name: 'Unread: Food budget at 80%', description: /^₹8,000 of ₹10,000 this month\./ }),
      screen.getByRole('button', { name: 'Unread: Review “Dinner”' }),
      screen.getByRole('button', { name: 'You’re in 🏖️ Goa Trip' }),
    ])
    expect(items[1]).toHaveTextContent('Your share is ₹450')
    expect(screen.getByText(/2 unread\./)).toBeInTheDocument()
  })

  it('opening one marks it read and goes to what it’s about', async () => {
    const user = userEvent.setup()
    const fake = asha()
    seedThree(fake)
    renderApp('/app/notifications', fake)
    await user.click(await screen.findByRole('button', { name: /^Unread: Review “Dinner”/ }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${group.id}/expenses/20000000-0000-4000-8000-000000000001`))
    await waitFor(() => expect(fake.groups.notifications.list.find((n) => n.kind === 'expense_awaiting_approval')!.read_at).not.toBeNull())
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, 1 unread'))
  })

  it('marks one read or unread again, and all as read', async () => {
    const user = userEvent.setup()
    const fake = asha()
    seedThree(fake)
    renderApp('/app/notifications', fake)
    await user.click(await screen.findByRole('button', { name: 'Mark “Food budget at 80%” as read' }))
    expect(await screen.findByRole('button', { name: 'Mark “Food budget at 80%” as unread' })).toBeInTheDocument()
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, 1 unread'))
    await user.click(screen.getByRole('button', { name: 'Mark “You’re in 🏖️ Goa Trip” as unread' }))
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, 2 unread'))

    await user.click(screen.getByRole('button', { name: 'Mark all as read' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Marked 2 notifications as read.'))
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, none unread'))
    expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled()
    expect(screen.getByText(/You’re all caught up\./)).toBeInTheDocument()
    expect(fake.groups.notifications.list.every((n) => n.read_at !== null)).toBe(true)
  })

  it('shows only unread ones when asked', async () => {
    const user = userEvent.setup()
    const fake = asha()
    seedThree(fake)
    renderApp('/app/notifications', fake)
    await screen.findByRole('list', { name: 'Notifications' })
    await user.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Unread/ }))
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(2))
    expect(screen.getByTestId('search')).toHaveTextContent('?show=unread')
    await user.click(screen.getByRole('button', { name: 'Mark all as read' }))
    expect(await screen.findByText('Nothing unread')).toBeInTheDocument()
  })

  it('says when there are none yet', async () => {
    renderApp('/app/notifications', asha())
    expect(await screen.findByText('No notifications yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Mark all as read' })).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Choose what you get' })).toHaveAttribute('href', '/app/settings#notifications')
  })

  it('a new one arrives live over your private channel', async () => {
    const fake = asha()
    renderApp('/app/notifications', fake)
    await screen.findByText('No notifications yet')
    await waitFor(() => expect(fake.realtime.channels()).toContainEqual({ topic: `user:${TEST_USER_ID}`, params: { config: { private: true } }, state: 'joined' }))
    const n = fake.groups.notifications.seed({
      kind: 'payment_confirmation_requested',
      group_id: group.id,
      data: { group, actor: 'Rahul', amount_paise: 45000 },
      link: '/app/settlements',
    })
    act(() => {
      expect(fake.realtime.broadcast(`user:${TEST_USER_ID}`, 'notification', { id: n.id, kind: n.kind })).toBe(true)
    })
    expect(await screen.findByRole('button', { name: /^Unread: Did you get ₹450\?/ })).toBeInTheDocument()
    await waitFor(() => expect(bell()).toHaveAccessibleName('Notifications, 1 unread'))
  })

  it('a push notification opened in the app marks it read', async () => {
    const fake = asha()
    seedThree(fake)
    const id = fake.groups.notifications.list.find((n) => n.kind === 'budget_approaching')!.id
    renderApp(`/app/budgets?notification=${id}`, fake)
    await waitFor(() => expect(fake.groups.notifications.list.find((n) => n.id === id)!.read_at).not.toBeNull())
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(''))
    expect(location()).toBe('/app/budgets')
  })

  it('a failed load can be tried again', async () => {
    const user = userEvent.setup()
    const fake = asha()
    seedThree(fake)
    renderApp('/app/notifications', fake)
    await screen.findByRole('list', { name: 'Notifications' })
    fake.groups.failNext('get_notifications', { code: 'XX000', message: 'boom' })
    await user.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Unread/ }))
    expect(await screen.findByText("We couldn't load your notifications. Please try again.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /try again/i }))
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(2))
  })
})
