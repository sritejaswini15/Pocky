import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

function signedIn() {
  return createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }),
  })
}

const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z', phone: '+919876543210', phone_last4: '3210' })
const RAHUL = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z', phone_last4: '4455' })

const location = () => screen.getByTestId('location').textContent

describe('GroupPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows the group’s information, members, balance and history', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(
      makeGroupRow({ name: 'Goa Trip', description: 'Beach,\nscooters', created_by: TEST_USER_ID, created_at: '2026-12-01T10:00:00Z' }),
      { members: [ME, RAHUL] },
    )
    renderApp(`/app/groups/${g.id}`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa Trip' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Goa Trip · Pocky'))
    expect(screen.getByText(/Beach,\s+scooters/)).toBeInTheDocument()
    expect(screen.getByText('2 members · Created 1 Dec 2026 by you')).toBeInTheDocument()

    const members = screen.getByRole('region', { name: 'Members' })
    const rows = within(members).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Asha Rao (you)')
    expect(rows[0]).toHaveTextContent('Admin')
    expect(rows[1]).toHaveTextContent('Rahul')
    expect(rows[1]).not.toHaveTextContent('Admin')
    expect(rows[0]).toHaveTextContent('+91 98765 43210')
    expect(rows[1]).toHaveTextContent('•••• 4455')
    expect(within(members).getByRole('button', { name: /add people/i })).toBeInTheDocument()

    expect(within(screen.getByRole('region', { name: 'Your balance' })).getByText('All settled')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Activity' })).getByText('You created the group')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Expenses' })).getByText(/arrives with expense tracking/i)).toBeInTheDocument()
  })

  it('an admin can rename the group and change its icon, colour and description', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', theme: 'peach' }))
    renderApp(`/app/groups/${g.id}`, fake)

    await user.click(await screen.findByRole('button', { name: /edit group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Edit group' })
    const name = within(dialog).getByLabelText('Group name')
    expect(name).toHaveValue('Goa Trip')
    expect(within(dialog).getByRole('radio', { name: 'Peach' })).toHaveAttribute('aria-checked', 'true')
    await user.clear(name)
    await user.type(name, 'Goa 2026')
    await user.click(within(dialog).getByRole('radio', { name: 'Icon 🏔️' }))
    await user.click(within(dialog).getByRole('radio', { name: 'Mint' }))
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa 2026' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Edit group' })).not.toBeInTheDocument()
    expect(screen.getByText('Group updated')).toBeInTheDocument()
    expect(fake.groups.calls.find((c) => c.fn === 'groups.update')?.args).toEqual({ id: g.id, name: 'Goa 2026', emoji: '🏔️', theme: 'mint' })
    const activity = screen.getByRole('region', { name: 'Activity' })
    expect(within(activity).getByText('You renamed the group to “Goa 2026”')).toBeInTheDocument()
    expect(within(activity).getByText('You changed the colour to mint')).toBeInTheDocument()
  })

  it('saving without changes sends nothing', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}`, fake)
    await user.click(await screen.findByRole('button', { name: /edit group/i }))
    await user.click(within(screen.getByRole('dialog', { name: 'Edit group' })).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit group' })).not.toBeInTheDocument())
    expect(fake.groups.calls.some((c) => c.fn === 'groups.update')).toBe(false)
  })

  it('archives a group (read-only) and restores it', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}`, fake)

    await user.click(await screen.findByRole('button', { name: /archive group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Archive Goa Trip?' })
    await user.click(within(dialog).getByRole('button', { name: 'Archive group' }))

    expect(await screen.findByText(/this group is archived/i)).toBeInTheDocument()
    expect(screen.getByText('Archived')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit group/i })).not.toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Activity' })).getByText('You archived the group')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /restore/i }))
    expect(await screen.findByRole('button', { name: /edit group/i })).toBeInTheDocument()
    expect(screen.queryByText(/this group is archived/i)).not.toBeInTheDocument()
  })

  it('the only member cannot leave; with others, leaving takes you back to your groups', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const solo = fake.groups.seed(makeGroupRow({ name: 'Solo' }))
    const shared = fake.groups.seed(makeGroupRow({ name: 'Shared' }), { members: [ME, RAHUL] })
    const { unmount } = renderApp(`/app/groups/${solo.id}`, fake)

    await user.click(await screen.findByRole('button', { name: /leave group/i }))
    let dialog = screen.getByRole('dialog', { name: 'Leave Solo?' })
    expect(within(dialog).getByText(/you're the only member of solo/i)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Leave group' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'OK' }))
    unmount()

    renderApp(`/app/groups/${shared.id}`, fake)
    await user.click(await screen.findByRole('button', { name: /leave group/i }))
    dialog = screen.getByRole('dialog', { name: 'Leave Shared?' })
    expect(within(dialog).getByText(/another member will become admin/i)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Leave group' }))
    await waitFor(() => expect(location()).toBe('/app/groups'))
    expect(screen.getByText('You left Shared')).toBeInTheDocument()
    expect(fake.groups.groups.map((x) => x.name)).toEqual(['Solo'])
  })

  it('deleting asks first; a refusal from the server is explained', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}`, fake)

    await user.click(await screen.findByRole('button', { name: /delete group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Delete Goa Trip?' })
    expect(within(dialog).getByText(/can't be undone/i)).toBeInTheDocument()

    fake.groups.failNext('delete_group', { code: 'PKY01', message: 'outstanding balances' })
    await user.click(within(dialog).getByRole('button', { name: 'Delete for everyone' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This group still has unsettled balances. Settle up before deleting it.')
    expect(fake.groups.groups).toHaveLength(1)

    await user.click(within(dialog).getByRole('button', { name: 'Delete for everyone' }))
    await waitFor(() => expect(location()).toBe('/app/groups'))
    expect(screen.getByText('Goa Trip was deleted')).toBeInTheDocument()
    expect(fake.groups.groups).toHaveLength(0)
  })

  it('a member with an unsettled balance is told to settle up before leaving or deleting', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_balance_paise: -2500 }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByText('You owe ₹25')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /leave group/i }))
    expect(within(screen.getByRole('dialog', { name: 'Leave Goa Trip?' })).getByText(/settle up before leaving/i)).toBeInTheDocument()
  })

  it('regular members can view and leave, but not edit, archive or delete', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Office', my_role: 'member' }), { members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Office' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit group/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /archive group/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /delete group/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /leave group/i })).toBeInTheDocument()
    expect(screen.getByText('Only admins can edit, archive or delete this group.')).toBeInTheDocument()
  })

  it.each([
    ['a group the user is not in', '00000000-0000-4000-8000-0000000000ff'],
    ['a malformed id', 'not-a-group'],
  ])('shows "not available" for %s', async (_case, id) => {
    const fake = signedIn()
    renderApp(`/app/groups/${id}`, fake)
    expect(await screen.findByText("This group isn't available")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to your groups' })).toHaveAttribute('href', '/app/groups')
  })
})
