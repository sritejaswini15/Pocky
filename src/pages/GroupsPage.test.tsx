import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

function signedIn() {
  return createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }),
  })
}

const location = () => screen.getByTestId('location').textContent

describe('GroupsPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('with no groups, invites the user to create one', async () => {
    renderApp('/app/groups', signedIn())
    expect(await screen.findByRole('heading', { level: 1, name: 'Groups' })).toBeInTheDocument()
    expect(await screen.findByText('No groups yet')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /create your first group/i })).toBeInTheDocument()
  })

  it('creates a group: validates, saves once, opens the new group and lists it afterwards', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app/groups', fake)
    await user.click(await screen.findByRole('button', { name: /new group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Create a group' })

    // Nothing is sent until the name is valid.
    await user.click(within(dialog).getByRole('button', { name: 'Create group' }))
    expect(within(dialog).getByText('Give your group a name.')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Group name')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.groups.calls.filter((c) => c.fn === 'create_group')).toHaveLength(0)

    await user.type(within(dialog).getByLabelText('Group name'), '  College   Friends ')
    await user.click(within(dialog).getByRole('radio', { name: 'Icon 🎓' }))
    await user.click(within(dialog).getByRole('radio', { name: 'Lavender' }))
    await user.type(within(dialog).getByLabelText(/description/i), 'Reunions and road trips')
    await user.click(within(dialog).getByRole('button', { name: 'Create group' }))

    await waitFor(() => expect(location()).toMatch(/^\/app\/groups\/[0-9a-f-]{36}$/))
    const creates = fake.groups.calls.filter((c) => c.fn === 'create_group')
    expect(creates).toHaveLength(1)
    expect(creates[0]!.args).toMatchObject({
      p_name: 'College Friends',
      p_emoji: '🎓',
      p_theme: 'lavender',
      p_description: 'Reunions and road trips',
      p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(await screen.findByRole('heading', { level: 1, name: 'College Friends' })).toBeInTheDocument()
    expect(screen.getByText('🎓 College Friends is ready')).toBeInTheDocument()

    await user.click(screen.getByRole('link', { name: /all groups/i }))
    expect(await screen.findByRole('link', { name: 'College Friends' })).toBeInTheDocument()
  })

  it('a retry after a failed save reuses the same request id, so it can never create two groups', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.failNext('create_group', { code: '', message: 'TypeError: Failed to fetch' })
    renderApp('/app/groups', fake)
    await user.click(await screen.findByRole('button', { name: /new group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Create a group' })
    await user.type(within(dialog).getByLabelText('Group name'), 'Roommates')
    await user.click(within(dialog).getByRole('button', { name: 'Create group' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("We couldn't create the group. Please try again.")

    await user.click(within(dialog).getByRole('button', { name: 'Create group' }))
    await waitFor(() => expect(location()).toMatch(/^\/app\/groups\/.+/))
    const creates = fake.groups.calls.filter((c) => c.fn === 'create_group')
    expect(creates).toHaveLength(2)
    expect(creates[1]!.args.p_request_id).toBe(creates[0]!.args.p_request_id)
    expect(fake.groups.groups).toHaveLength(1)
  })

  it('a double click on Create sends one request', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app/groups', fake)
    await user.click(await screen.findByRole('button', { name: /new group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Create a group' })
    await user.type(within(dialog).getByLabelText('Group name'), 'Family')
    await user.dblClick(within(dialog).getByRole('button', { name: 'Create group' }))
    await waitFor(() => expect(location()).toMatch(/^\/app\/groups\/.+/))
    expect(fake.groups.calls.filter((c) => c.fn === 'create_group')).toHaveLength(1)
    expect(fake.groups.groups).toHaveLength(1)
  })

  it('shows each group as a card with emoji, members, last activity, balance and status', async () => {
    const fake = signedIn()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip', emoji: '🏖️', my_balance_paise: 210_050 }), {
      members: [
        { user_id: 'u1', full_name: 'Asha Rao', avatar_emoji: '🦊', avatar_url: null, role: 'admin', joined_at: '2026-12-01T10:00:00Z' },
        { user_id: 'u2', full_name: 'Rahul', avatar_emoji: '😎', avatar_url: null, role: 'member', joined_at: '2026-12-01T10:00:00Z' },
      ],
      activity: [{ kind: 'group_renamed', actor_id: 'u2', actor_name: 'Rahul', subject_name: null, details: { to: 'Goa Trip' }, created_at: '2026-12-02T10:00:00Z' }],
    })
    fake.groups.seed(makeGroupRow({ name: 'Roommates', emoji: '🏠', my_role: 'member', my_balance_paise: -60_000 }))
    renderApp('/app/groups', fake)

    const cards = await screen.findAllByRole('article')
    expect(cards).toHaveLength(2)
    const goa = cards.find((c) => within(c).queryByRole('link', { name: 'Goa Trip' }))!
    expect(goa).toHaveTextContent('🏖️')
    expect(goa).toHaveTextContent('2 members')
    expect(goa).toHaveTextContent('Rahul renamed the group to “Goa Trip”')
    expect(goa).toHaveTextContent('2 Dec')
    expect(goa).toHaveTextContent('You get ₹2,100.50')
    expect(goa).toHaveTextContent('Active')
    expect(goa).toHaveTextContent('Admin')
    const flat = cards.find((c) => within(c).queryByRole('link', { name: 'Roommates' }))!
    expect(flat).toHaveTextContent('You owe ₹600')
    expect(flat).not.toHaveTextContent('Admin')
  })

  it('searches and filters, keeping the choice in the URL', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    fake.groups.seed(makeGroupRow({ name: 'Roommates', description: 'Flat 4B bills' }))
    fake.groups.seed(makeGroupRow({ name: 'Manali 2025', status: 'archived', archived_at: '2026-12-02T10:00:00Z' }))
    renderApp('/app/groups', fake)

    const names = () => screen.queryAllByRole('article').map((a) => within(a).getByRole('heading').textContent)
    await waitFor(() => expect(names()).toHaveLength(2))
    expect(screen.getByRole('button', { name: /^active/i })).toHaveAttribute('aria-pressed', 'true')
    expect(names()).not.toContain('Manali 2025')

    await user.type(screen.getByRole('searchbox', { name: 'Search groups' }), 'flat')
    expect(names()).toEqual(['Roommates'])
    expect(screen.getByText('1 group matching “flat”')).toBeInTheDocument()

    await user.clear(screen.getByRole('searchbox', { name: 'Search groups' }))
    await user.click(screen.getByRole('button', { name: /^archived/i }))
    expect(names()).toEqual(['Manali 2025'])
    expect(screen.getByRole('button', { name: /^archived/i })).toHaveAttribute('aria-pressed', 'true')

    await user.type(screen.getByRole('searchbox', { name: 'Search groups' }), 'goa')
    expect(screen.getByText('No groups match “goa”')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(names()).toHaveLength(3)
    expect(screen.getByRole('button', { name: /^all/i })).toHaveAttribute('aria-pressed', 'true')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort groups by' }), 'name')
    expect(names()).toEqual(['Goa Trip', 'Manali 2025', 'Roommates'])
  })

  it('restores search and filter from the URL', async () => {
    const fake = signedIn()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    fake.groups.seed(makeGroupRow({ name: 'Goa 2024', status: 'archived', archived_at: '2026-12-02T10:00:00Z' }))
    renderApp('/app/groups?q=goa&status=archived', fake)
    const card = await screen.findByRole('article')
    expect(card).toHaveTextContent('Goa 2024')
    expect(screen.getByRole('searchbox', { name: 'Search groups' })).toHaveValue('goa')
  })

  it('shows a retryable error if the groups cannot be loaded', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    fake.groups.failNext('list_my_groups', { code: '', message: 'Failed to fetch' })
    renderApp('/app/groups', fake)
    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load your groups. Please try again.")
    await user.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('link', { name: 'Goa Trip' })).toBeInTheDocument()
  })
})
