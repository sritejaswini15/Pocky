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

const RAHUL_ID = '22222222-2222-4222-8222-222222222222'
const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z', phone: '+919876543210', phone_last4: '3210' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z', phone_last4: '4455' })

const location = () => screen.getByTestId('location').textContent
const region = (name: string) => screen.getByRole('region', { name })

describe('GroupInfoPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows the group’s description, members, admins, invite link, settings and options', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(
      makeGroupRow({ name: 'Goa Trip', description: 'Beach,\nscooters', created_by: TEST_USER_ID, created_at: '2026-12-01T10:00:00Z' }),
      { members: [ME, RAHUL] },
    )
    renderApp(`/app/groups/${g.id}/info`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa Trip' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Group info · Goa Trip · Pocky'))
    expect(screen.getByRole('link', { name: 'Back to Goa Trip' })).toHaveAttribute('href', `/app/groups/${g.id}`)

    const about = region('About')
    expect(within(about).getByText(/Beach,\s+scooters/)).toBeInTheDocument()
    expect(within(about).getByText('Created 1 Dec 2026 by you')).toBeInTheDocument()

    const rows = within(region('Members')).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('Asha Rao (you)')
    expect(rows[0]).toHaveTextContent('+91 98765 43210')
    expect(rows[1]).toHaveTextContent('•••• 4455')
    expect(within(region('Members')).getByText('2 members')).toBeInTheDocument()

    const admins = within(region('Admins')).getAllByRole('listitem')
    expect(admins).toHaveLength(1)
    expect(admins[0]).toHaveTextContent('Asha Rao (you)')
    // The invite link loads on its own request, so wait for it.
    expect(await within(region('Invite link')).findByRole('button', { name: 'Create invite link' })).toBeInTheDocument()
    expect(within(region('Settings')).getByRole('switch', { name: 'Members can add people' })).toBeChecked()
    const manage = region('Leave or archive')
    for (const name of [/archive group/i, /leave group/i, /delete group/i]) expect(within(manage).getByRole('button', { name })).toBeInTheDocument()
  })

  it('an admin can rename the group and change its icon, colour and description', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', theme: 'peach' }))
    renderApp(`/app/groups/${g.id}/info`, fake)

    await user.click(await screen.findByRole('button', { name: /edit group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Edit group' })
    const name = within(dialog).getByLabelText('Group name')
    expect(name).toHaveValue('Goa Trip')
    expect(within(dialog).getByRole('radio', { name: 'Peach' })).toHaveAttribute('aria-checked', 'true')
    await user.clear(name)
    await user.type(name, 'Goa 2026')
    await user.click(within(dialog).getByRole('radio', { name: 'Icon 🏔️' }))
    await user.click(within(dialog).getByRole('radio', { name: 'Mint' }))
    await user.type(within(dialog).getByLabelText(/description/i), 'Beach week')
    await user.click(within(dialog).getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa 2026' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Edit group' })).not.toBeInTheDocument()
    expect(screen.getByText('Group updated')).toBeInTheDocument()
    expect(within(region('About')).getByText('Beach week')).toBeInTheDocument()
    expect(fake.groups.calls.find((c) => c.fn === 'groups.update')?.args).toEqual({ id: g.id, name: 'Goa 2026', emoji: '🏔️', theme: 'mint', description: 'Beach week' })

    // The workspace's feed has the changes.
    await user.click(screen.getByRole('link', { name: 'Back to Goa 2026' }))
    const feed = await screen.findByRole('log', { name: 'Group activity' })
    expect(await within(feed).findByText('You renamed the group to “Goa 2026”')).toBeInTheDocument()
    expect(within(feed).getByText('You changed the colour to mint')).toBeInTheDocument()
  })

  it('saving without changes sends nothing', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}/info`, fake)
    await user.click(await screen.findByRole('button', { name: /edit group/i }))
    await user.click(within(screen.getByRole('dialog', { name: 'Edit group' })).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit group' })).not.toBeInTheDocument())
    expect(fake.groups.calls.some((c) => c.fn === 'groups.update')).toBe(false)
  })

  it('archives a group (read-only) and restores it', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}/info`, fake)

    await user.click(await screen.findByRole('button', { name: /archive group/i }))
    const dialog = screen.getByRole('dialog', { name: 'Archive Goa Trip?' })
    await user.click(within(dialog).getByRole('button', { name: 'Archive group' }))

    expect(await screen.findByText(/this group is archived/i)).toBeInTheDocument()
    expect(screen.getByText('Archived')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit group/i })).not.toBeInTheDocument()
    expect(within(region('Invite link')).getByText('Restore the group to invite people.')).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Members can add people' })).not.toBeInTheDocument()

    await user.click(within(region('Leave or archive')).getByRole('button', { name: /restore group/i }))
    expect(await screen.findByRole('button', { name: /edit group/i })).toBeInTheDocument()
    expect(screen.queryByText(/this group is archived/i)).not.toBeInTheDocument()
    expect(screen.getByText('Goa Trip is active again')).toBeInTheDocument()
  })

  it('the only member cannot leave; with others, leaving takes you back to your groups', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const solo = fake.groups.seed(makeGroupRow({ name: 'Solo' }))
    const shared = fake.groups.seed(makeGroupRow({ name: 'Shared' }), { members: [ME, RAHUL] })
    const { unmount } = renderApp(`/app/groups/${solo.id}/info`, fake)

    await user.click(await screen.findByRole('button', { name: /leave group/i }))
    let dialog = screen.getByRole('dialog', { name: 'Leave Solo?' })
    expect(within(dialog).getByText(/you're the only member of solo/i)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Leave group' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'OK' }))
    unmount()

    renderApp(`/app/groups/${shared.id}/info`, fake)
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
    renderApp(`/app/groups/${g.id}/info`, fake)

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

  it('a member with an unsettled balance sees it, and is told to settle up before leaving', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_balance_paise: -2500 }), { members: [ME, RAHUL] })
    const { unmount } = renderApp(`/app/groups/${g.id}`, fake)
    const money = await screen.findByRole('region', { name: 'Your money here' })
    expect(within(money).getByText('You owe').closest('li')).toHaveTextContent('₹25')
    expect(within(money).getByText('Owed to you').closest('li')).toHaveTextContent('₹0')
    unmount()

    renderApp(`/app/groups/${g.id}/info`, fake)
    await user.click(await screen.findByRole('button', { name: /leave group/i }))
    expect(within(screen.getByRole('dialog', { name: 'Leave Goa Trip?' })).getByText(/settle up before leaving/i)).toBeInTheDocument()
  })

  it('regular members can view and leave, but not edit, archive, delete or manage the link', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Office', my_role: 'member', members_can_add: false }), {
      members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }],
    })
    renderApp(`/app/groups/${g.id}/info`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Office' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /edit group/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /archive group/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /delete group/i })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /leave group/i })).toBeInTheDocument()
    expect(screen.getByText('Only admins can edit, archive or delete this group.')).toBeInTheDocument()
    expect(within(region('Admins')).getByText('Rahul')).toBeInTheDocument()
    expect(within(region('Invite link')).getByText('Only admins can invite people to this group.')).toBeInTheDocument()
    expect(within(region('Settings')).getByText(/Only admins can add and invite people\./)).toHaveTextContent('Only admins can change this.')
    expect(fake.groups.calls.some((c) => c.fn === 'get_group_invite_link')).toBe(false)
  })

  it('the invite link: create, share, reset and turn off', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const card = await screen.findByRole('region', { name: 'Invite link' })
    await user.click(await within(card).findByRole('button', { name: 'Create invite link' }))
    const link = (await within(card).findByLabelText('Group invite link')) as HTMLInputElement
    const first = link.value
    expect(first).toMatch(/^http:\/\/localhost(:\d+)?\/join#tok\d{4}x+$/)
    expect(within(card).getByText(/Anyone with this link can join Goa Trip until/)).toHaveTextContent('Created by Asha Rao.')
    const whatsapp = within(card).getByRole('link', { name: /whatsapp/i })
    expect(decodeURIComponent(whatsapp.getAttribute('href')!)).toContain(`Asha Rao invited you to join “Goa Trip” on Pocky to split costs together. Join here: ${first}`)
    expect(whatsapp.getAttribute('href')).toMatch(/^https:\/\/wa\.me\/\?text=/)

    await user.click(within(card).getByRole('button', { name: /reset link/i }))
    await user.click(within(screen.getByRole('dialog', { name: 'Reset the invite link?' })).getByRole('button', { name: 'Reset link' }))
    expect(await screen.findByText('New invite link ready. The old one no longer works.')).toBeInTheDocument()
    expect((within(card).getByLabelText('Group invite link') as HTMLInputElement).value).not.toBe(first)
    expect(fake.groups.calls.filter((c) => c.fn === 'create_group_invite_link').map((c) => c.args.p_reset)).toEqual([false, true])

    await user.click(within(card).getByRole('button', { name: /turn off link/i }))
    await user.click(within(screen.getByRole('dialog', { name: 'Turn off the invite link?' })).getByRole('button', { name: 'Turn off link' }))
    expect(await within(card).findByRole('button', { name: 'Create invite link' })).toBeInTheDocument()
    expect(within(card).queryByLabelText('Group invite link')).not.toBeInTheDocument()
  })

  it('shows an existing link, and a member who may add people can share it but not reset it', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Office', my_role: 'member' }), { members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }] })
    fake.groups.seedLink(g.id, { token: 'tok9999'.padEnd(43, 'x'), expires_at: '2099-01-01T00:00:00Z', created_at: '2026-12-01T10:00:00Z', created_by_name: 'Rahul' })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const card = await screen.findByRole('region', { name: 'Invite link' })
    expect(((await within(card).findByLabelText('Group invite link')) as HTMLInputElement).value).toMatch(/\/join#tok9999x+$/)
    expect(within(card).getByText(/Created by Rahul\./)).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /reset link/i })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /turn off link/i })).not.toBeInTheDocument()
  })
})
