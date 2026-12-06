import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FakeInviteRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { clearPendingInvite, readPendingInvite, savePendingInvite } from '../lib/invites'

const TOKEN = 'QXRgGFEN6RxTtLPfokMGeRY8REJ8xJLqbB_rDDHMlKQ'
const GROUP_ID = '00000000-0000-4000-8000-00000000abcd'

function invite(overrides: Partial<FakeInviteRow> = {}): FakeInviteRow {
  return {
    group_id: GROUP_ID,
    group_name: 'Goa Trip',
    group_emoji: '🏖️',
    group_theme: 'sky',
    invited_name: 'Esha',
    inviter_name: 'Asha',
    member_count: 3,
    invite_status: 'pending',
    expires_at: '2099-01-01T00:00:00Z',
    ...overrides,
  }
}

const signedOut = () => createFakeSupabase({ session: null })
const signedIn = (onboarded = true) =>
  createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: onboarded ? 'Esha Nair' : null, avatar_emoji: onboarded ? '🐯' : null, onboarding_completed: onboarded }),
  })
const location = () => screen.getByTestId('location').textContent

describe('JoinPage (invitation links)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })
  afterEach(() => clearPendingInvite())

  it('signed out: shows the invitation and keeps the link while the person signs in', async () => {
    const user = userEvent.setup()
    const fake = signedOut()
    fake.groups.seedInvite(TOKEN, invite())
    renderApp(`/join#${TOKEN}`, fake)

    expect(await screen.findByRole('heading', { name: 'Join Goa Trip' })).toBeInTheDocument()
    expect(screen.getByText(/Asha invited Esha to split costs together on Pocky/)).toHaveTextContent('3 members so far.')
    expect(readPendingInvite()).toBe(TOKEN)
    expect(fake.rpc).toHaveBeenCalledWith('get_group_invite', { p_token: TOKEN })

    await user.click(screen.getByRole('button', { name: 'Sign in to join' }))
    await waitFor(() => expect(location()).toBe('/login'))
    expect(readPendingInvite()).toBe(TOKEN)
  })

  it('after signing in, Pocky comes back to the invitation', async () => {
    savePendingInvite(TOKEN)
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite())
    renderApp('/login', fake)
    expect(await screen.findByRole('heading', { name: 'Join Goa Trip' })).toBeInTheDocument()
    expect(location()).toBe('/join')
  })

  it('a new user who opened a link finishes setting up and lands back on the invitation', async () => {
    const user = userEvent.setup()
    savePendingInvite(TOKEN)
    const fake = signedIn(false)
    fake.groups.seedInvite(TOKEN, invite())
    renderApp('/onboarding', fake)
    await user.type(await screen.findByLabelText('What should we call you?'), 'Esha Nair')
    await user.click(screen.getByRole('radio', { name: 'Avatar 🐯' }))
    await user.click(screen.getByRole('button', { name: "Let's go" }))
    expect(await screen.findByRole('heading', { name: 'Join Goa Trip' })).toBeInTheDocument()
    expect(location()).toBe('/join')
    expect(screen.getByRole('button', { name: 'Join Goa Trip' })).toBeInTheDocument()
  })

  it('signed in: one tap joins the group and opens it', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite())
    renderApp(`/join#${TOKEN}`, fake)

    expect(await screen.findByText(/Asha invited you to split costs together/)).toBeInTheDocument()
    await user.dblClick(screen.getByRole('button', { name: 'Join Goa Trip' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${GROUP_ID}`))
    expect(screen.getByText('You joined Goa Trip 🎉')).toBeInTheDocument()
    expect(fake.rpc.mock.calls.filter(([fn]) => fn === 'accept_group_invite')).toEqual([['accept_group_invite', { p_token: TOKEN }]])
    expect(readPendingInvite()).toBeNull()
  })

  it('"Not now" forgets the invitation', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite())
    renderApp(`/join#${TOKEN}`, fake)
    await user.click(await screen.findByRole('button', { name: 'Not now' }))
    await waitFor(() => expect(location()).toBe('/app'))
    expect(readPendingInvite()).toBeNull()
    expect(fake.rpc.mock.calls.some(([fn]) => fn === 'accept_group_invite')).toBe(false)
  })

  it('asks a new user to finish their profile first', async () => {
    const fake = signedIn(false)
    fake.groups.seedInvite(TOKEN, invite())
    renderApp(`/join#${TOKEN}`, fake)
    expect(await screen.findByRole('button', { name: 'Finish setting up your profile' })).toBeInTheDocument()
  })

  it('someone who already joined (e.g. by signing up with the invited number) is sent to the group', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite({ invite_status: 'joined' }))
    renderApp(`/join#${TOKEN}`, fake)
    expect(await screen.findByRole('heading', { name: "You're in Goa Trip" })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Open the group' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${GROUP_ID}`))
  })

  it.each([
    ['expired', 'This invitation has expired', /Ask Asha to send you a new one/],
    ['used', 'This invitation has already been used', /Each link works once/],
    ['cancelled', 'This invitation was cancelled', /Ask Asha if you should still join Goa Trip/],
  ] as const)('explains a link that is %s, and forgets it', async (status, title, body) => {
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite({ invite_status: status }))
    renderApp(`/join#${TOKEN}`, fake)
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument()
    expect(screen.getByText(body)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /join/i })).not.toBeInTheDocument()
    await waitFor(() => expect(readPendingInvite()).toBeNull())
  })

  it('an unknown or replaced link reveals nothing', async () => {
    const fake = signedOut()
    renderApp(`/join#${TOKEN}`, fake)
    expect(await screen.findByRole('heading', { name: "This invitation link isn't valid" })).toBeInTheDocument()
    expect(screen.queryByText(/Goa Trip/)).not.toBeInTheDocument()
    await waitFor(() => expect(readPendingInvite()).toBeNull())
  })

  it('a link without a token asks for the full link', async () => {
    const fake = signedOut()
    renderApp('/join#not-a-token', fake)
    expect(await screen.findByRole('heading', { name: "This link isn't complete" })).toBeInTheDocument()
    expect(fake.rpc).not.toHaveBeenCalled()
  })

  it('a refusal when joining is explained', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.groups.seedInvite(TOKEN, invite())
    fake.groups.failNext('accept_group_invite', { code: 'PKY04', message: 'full' })
    renderApp(`/join#${TOKEN}`, fake)
    await user.click(await screen.findByRole('button', { name: 'Join Goa Trip' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This group is full. It can have up to 100 members and invitations.')
    expect(location()).toBe('/join')
  })
})
