import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', phone: '+919876543210', phone_last4: '3210' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', phone_last4: '4455', added_by: TEST_USER_ID, added_by_name: 'Asha Rao' })

const members = () => screen.getByRole('region', { name: 'Members' })

/** Goes back from the info panel to the group's workspace and checks its feed. */
async function expectInFeed(user: ReturnType<typeof userEvent.setup>, groupName: string, texts: string[]) {
  await user.click(screen.getByRole('link', { name: `Back to ${groupName}` }))
  const feed = await screen.findByRole('log', { name: 'Group activity' })
  for (const text of texts) expect(await within(feed).findByText(text)).toBeInTheDocument()
}

async function openAddPeople(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await within(await screen.findByRole('region', { name: 'Members' })).findByRole('button', { name: /add people/i }))
  return screen.getByRole('dialog', { name: 'Add people' })
}

describe('group members', () => {
  beforeEach(() => {
    stubAuthSettings()
  })
  afterEach(() => {
    delete (navigator as { contacts?: unknown }).contacts
  })

  it('adds a Pocky user by phone number: they join straight away', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.addPerson({ id: RAHUL_ID, name: 'Rahul', emoji: '😎', phone: '+919700000002' })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const dialog = await openAddPeople(user)
    expect(within(dialog).getByLabelText('Mobile number')).toHaveFocus()
    await user.type(within(dialog).getByLabelText('Mobile number'), '97000 00002')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    expect(await screen.findByText("They joined Goa Trip. They're already on Pocky.")).toBeInTheDocument()
    expect(fake.groups.calls.find((c) => c.fn === 'add_group_member_by_phone')?.args).toEqual({ p_group_id: g.id, p_phone: '+919700000002' })
    expect(within(dialog).getByLabelText('Mobile number')).toHaveValue('')
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(await within(members()).findByText('Rahul')).toBeInTheDocument()
    expect(within(members()).getByText('2 members')).toBeInTheDocument()
    await expectInFeed(user, 'Goa Trip', ['You added Rahul'])
  })

  it('invites someone who isn’t on Pocky: a link to share, and they show as invited', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const dialog = await openAddPeople(user)
    await user.type(within(dialog).getByLabelText(/^Name/), '  Esha ')
    await user.type(within(dialog).getByLabelText('Mobile number'), '97000 00099')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))

    const share = await screen.findByRole('dialog', { name: 'Send the invitation' })
    expect(fake.groups.calls.find((c) => c.fn === 'add_group_member_by_phone')?.args).toEqual({ p_group_id: g.id, p_phone: '+919700000099', p_name: 'Esha' })
    expect(within(share).getByText(/isn't on Pocky yet/)).toHaveTextContent("Esha isn't on Pocky yet. Send them this link to join Goa Trip.")
    expect(within(share).getByText(/sign up with \+91 97000 00099, they'll join automatically/)).toBeInTheDocument()
    const link = within(share).getByLabelText('Invitation link') as HTMLInputElement
    expect(link.value).toMatch(/^http:\/\/localhost(:\d+)?\/join#tok\d{4}x+$/)
    expect(within(share).getByText(/Works once, until/)).toBeInTheDocument()

    const whatsapp = within(share).getByRole('link', { name: /whatsapp/i })
    expect(whatsapp).toHaveAttribute('href', expect.stringMatching(/^https:\/\/wa\.me\/919700000099\?text=/))
    expect(decodeURIComponent(whatsapp.getAttribute('href')!)).toContain(`Asha Rao invited you to join “Goa Trip” on Pocky to split costs together. Join here: ${link.value}`)
    expect(whatsapp).toHaveAttribute('rel', 'noopener noreferrer')
    expect(within(share).getByRole('link', { name: /sms/i })).toHaveAttribute('href', expect.stringMatching(/^sms:\+919700000099\?body=/))

    await user.click(within(share).getByRole('button', { name: /copy link/i }))
    expect(await navigator.clipboard.readText()).toBe(link.value)
    expect(within(share).getByRole('button', { name: /copied/i })).toBeInTheDocument()

    await user.click(within(share).getByRole('button', { name: 'Done' }))
    const invited = within(members()).getByRole('region', { name: /invited/i })
    expect(within(invited).getByText('Esha')).toBeInTheDocument()
    expect(within(invited).getByText(/\+91 97000 00099 · Link expires in 7 days/)).toBeInTheDocument()
    expect(within(invited).getByText('Invited by you')).toBeInTheDocument()
    expect(within(members()).getByText('1 member · 1 invited')).toBeInTheDocument()
    await expectInFeed(user, 'Goa Trip', ['You invited Esha'])
  })

  it('checks the number first, and explains a refusal from the server', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const dialog = await openAddPeople(user)
    await user.type(within(dialog).getByLabelText('Mobile number'), '12345')
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a valid 10-digit Indian mobile number.')
    expect(within(dialog).getByLabelText('Mobile number')).toHaveAttribute('aria-invalid', 'true')
    expect(fake.groups.calls.some((c) => c.fn === 'add_group_member_by_phone')).toBe(false)

    await user.clear(within(dialog).getByLabelText('Mobile number'))
    await user.type(within(dialog).getByLabelText('Mobile number'), '+44 7400 123456')
    fake.groups.failNext('add_group_member_by_phone', { code: 'PKY06', message: 'already invited' })
    await user.click(within(dialog).getByRole('button', { name: 'Add' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("They're already in this group, or that number has already been invited.")
    expect(fake.groups.calls.find((c) => c.fn === 'add_group_member_by_phone')?.args.p_phone).toBe('+447400123456')
  })

  it('adds people you already know on Pocky with one tap', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.addPerson({ id: RAHUL_ID, name: 'Rahul', emoji: '😎', phone: '+919700004455', known: true })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const dialog = await openAddPeople(user)
    const known = await within(dialog).findByRole('region', { name: 'People you know on Pocky' })
    expect(within(known).getByText('•••• 4455 · 1 shared group')).toBeInTheDocument()
    await user.click(within(known).getByRole('button', { name: 'Add Rahul' }))
    expect(await screen.findByText('Rahul joined Goa Trip')).toBeInTheDocument()
    expect(within(dialog).queryByRole('region', { name: 'People you know on Pocky' })).not.toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Done' }))
    expect(await within(members()).findByText('Rahul')).toBeInTheDocument()
  })

  it('fills in a contact picked from the phone, where the browser offers a picker', async () => {
    const user = userEvent.setup()
    const select = vi.fn().mockResolvedValue([{ name: ['Esha Nair'], tel: ['+44 7400 123456', '+91 97000 00099'] }])
    Object.defineProperty(navigator, 'contacts', { value: { select }, configurable: true })
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const dialog = await openAddPeople(user)
    expect(within(dialog).getByText('Your phone asks first, and Pocky only sees the contact you pick.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Choose from contacts' }))
    expect(within(dialog).getByLabelText(/^Name/)).toHaveValue('Esha Nair')
    expect(within(dialog).getByRole('combobox', { name: 'Country' })).toHaveValue('GB')
    expect(within(dialog).getByLabelText('Mobile number')).toHaveValue('07400 123456')

    await user.click(within(dialog).getByRole('button', { name: '+91 97000 00099' }))
    expect(within(dialog).getByRole('combobox', { name: 'Country' })).toHaveValue('IN')
    expect(within(dialog).getByLabelText('Mobile number')).toHaveValue('097000 00099')
  })

  it('admins open a member’s profile to make them an admin or remove them; their history stays', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    await user.click(await within(await screen.findByRole('list', { name: 'Current members' })).findByRole('button', { name: /Rahul/ }))
    let sheet = screen.getByRole('dialog', { name: 'Rahul' })
    expect(within(sheet).getByText('•••• 4455')).toBeInTheDocument()
    expect(within(sheet).getByText('Added by')).toBeInTheDocument()
    await user.click(within(sheet).getByRole('button', { name: 'Make admin' }))
    expect(await screen.findByText('Rahul is now an admin')).toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Current members' })).getAllByRole('listitem')[1]).toHaveTextContent('Admin'))

    await user.click(within(screen.getByRole('list', { name: 'Current members' })).getByRole('button', { name: /Rahul/ }))
    sheet = screen.getByRole('dialog', { name: 'Rahul' })
    await user.click(within(sheet).getByRole('button', { name: 'Remove from group' }))
    const confirm = screen.getByRole('dialog', { name: 'Remove Rahul?' })
    expect(within(confirm).getByText(/Their history stays with the group/)).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: 'Remove from group' }))
    expect(await screen.findByText('Rahul was removed from Goa Trip')).toBeInTheDocument()
    await waitFor(() => expect(within(members()).getByText('Past members (1)')).toBeInTheDocument())
    expect(within(screen.getByRole('list', { name: 'Current members' })).queryByText('Rahul')).not.toBeInTheDocument()
    await expectInFeed(user, 'Goa Trip', ['You made Rahul an admin', 'You removed Rahul'])
  })

  it('pending invitations: invite again gives a new link; cancelling takes it away', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const esha = makeMemberRow({
      full_name: 'Esha',
      status: 'pending',
      joined_at: null,
      phone: '+919700000099',
      phone_last4: '0099',
      added_by: TEST_USER_ID,
      added_by_name: 'Asha Rao',
      invite_expires_at: '2026-01-01T00:00:00Z',
    })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, esha] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const invited = await within(await screen.findByRole('region', { name: 'Members' })).findByRole('region', { name: /invited/i })
    expect(within(invited).getByText(/Link expired/)).toBeInTheDocument()
    await user.click(within(invited).getByRole('button', { name: 'Invite Esha again' }))
    const share = await screen.findByRole('dialog', { name: 'Invite again' })
    expect(within(share).getByText(/new link for/)).toHaveTextContent("Here's a new link for Esha. Their previous link no longer works.")
    expect((within(share).getByLabelText('Invitation link') as HTMLInputElement).value).toMatch(/\/join#tok/)
    await user.click(within(share).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(within(members()).getByText(/Link expires in 7 days/)).toBeInTheDocument())

    await user.click(within(members()).getByRole('button', { name: 'Cancel the invitation for Esha' }))
    const confirm = screen.getByRole('dialog', { name: 'Cancel the invitation for Esha?' })
    await user.click(within(confirm).getByRole('button', { name: 'Cancel invitation' }))
    expect(await screen.findByText('Invitation for Esha cancelled')).toBeInTheDocument()
    await waitFor(() => expect(within(members()).queryByRole('region', { name: /invited/i })).not.toBeInTheDocument())
  })

  it('members see profiles but can’t manage others; admins can keep adding to themselves', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const pending = makeMemberRow({ full_name: 'Esha', status: 'pending', joined_at: null, phone_last4: '0099', added_by: RAHUL_ID, added_by_name: 'Rahul', invite_expires_at: '2099-01-01T00:00:00Z' })
    const g = fake.groups.seed(makeGroupRow({ name: 'Office', my_role: 'member', members_can_add: false }), {
      members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }, pending],
    })
    renderApp(`/app/groups/${g.id}/info`, fake)

    expect(await within(await screen.findByRole('region', { name: 'Members' })).findByText('Only admins can add people to this group.')).toBeInTheDocument()
    expect(within(members()).queryByRole('button', { name: /add people/i })).not.toBeInTheDocument()
    expect(within(members()).getByText('•••• 0099 · Link expires in', { exact: false })).toBeInTheDocument()
    expect(within(members()).queryByRole('button', { name: /invite esha again/i })).not.toBeInTheDocument()
    expect(within(members()).queryByRole('button', { name: /cancel the invitation/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Members can add people' })).not.toBeInTheDocument()

    await user.click(within(screen.getByRole('list', { name: 'Current members' })).getByRole('button', { name: /Rahul/ }))
    const sheet = screen.getByRole('dialog', { name: 'Rahul' })
    expect(within(sheet).getByText(/Admin: can edit the group and manage members/)).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /admin/i })).not.toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /remove/i })).not.toBeInTheDocument()
  })

  it('admins choose whether every member can add people', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}/info`, fake)

    const toggle = await screen.findByRole('switch', { name: 'Members can add people' })
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await user.click(toggle)
    expect(await screen.findByText('Only admins can add people now')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Members can add people' })).toHaveAttribute('aria-checked', 'false'))
    expect(fake.groups.calls.find((c) => c.fn === 'groups.update')?.args).toEqual({ id: g.id, members_can_add: false })
    await expectInFeed(user, 'Goa Trip', ['You let only admins add people'])
  })
})
