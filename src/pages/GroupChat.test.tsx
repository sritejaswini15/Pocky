import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow, type FakeActivityInput } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

function signedIn() {
  return createFakeSupabase({
    session: makeSession(),
    profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }),
  })
}

const RAHUL_ID = '22222222-2222-4222-8222-222222222222'
const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z' })

const feed = () => screen.getByRole('log', { name: 'Group activity' })
const posts = (fake: ReturnType<typeof signedIn>) => fake.groups.calls.filter((c) => c.fn === 'post_group_message')
const storedMessages = (fake: ReturnType<typeof signedIn>, groupId: string) =>
  fake.groups
    .activity(groupId)
    .filter((a) => a.kind === 'message')
    .map((a) => a.body)
    .reverse()

const message = (actor: 'me' | 'rahul', body: string, at: string): FakeActivityInput =>
  actor === 'me'
    ? { kind: 'message', actor_id: TEST_USER_ID, actor_name: 'Asha Rao', actor_avatar_emoji: '🦊', subject_name: null, details: {}, body, created_at: at }
    : { kind: 'message', actor_id: RAHUL_ID, actor_name: 'Rahul', actor_avatar_emoji: '😎', subject_name: null, details: {}, body, created_at: at }

async function openChat(fake: ReturnType<typeof signedIn>, groupId: string, name = 'Goa Trip') {
  renderApp(`/app/groups/${groupId}`, fake)
  await screen.findByRole('log', { name: 'Group activity' })
  return screen.getByRole('textbox', { name: `Message ${name}` })
}

describe('group chat', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('your message shows at once as "Sending…", then as sent; the box is ready for the next one', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    const box = await openChat(fake, g.id)

    const release = fake.groups.holdNext('post_group_message')
    await user.type(box, 'On my way{Enter}')
    const bubble = within(feed()).getByText('On my way').closest('li')!
    expect(bubble).toHaveTextContent('Sending…')
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled() // nothing typed

    act(() => release())
    await waitFor(() => expect(within(feed()).queryByText('Sending…')).not.toBeInTheDocument())
    expect(within(feed()).getAllByText('On my way')).toHaveLength(1)
    expect(within(feed()).getByText('On my way').closest('li')!.querySelector('time')).not.toBeNull()
    expect(storedMessages(fake, g.id)).toEqual(['On my way'])
  })

  it('messages written quickly go out one at a time, in the order they were written', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    const box = await openChat(fake, g.id)

    const release = fake.groups.holdNext('post_group_message')
    await user.type(box, 'one{Enter}two{Enter}three{Enter}')
    expect(within(feed()).getAllByText('Sending…')).toHaveLength(3)
    expect(posts(fake)).toHaveLength(1) // the others wait for the first

    act(() => release())
    await waitFor(() => expect(within(feed()).queryByText('Sending…')).not.toBeInTheDocument())
    expect(posts(fake).map((c) => c.args.p_body)).toEqual(['one', 'two', 'three'])
    expect(storedMessages(fake, g.id)).toEqual(['one', 'two', 'three'])
    const shown = within(feed())
      .getAllByText(/^(one|two|three)$/)
      .map((el) => el.textContent)
    expect(shown).toEqual(['one', 'two', 'three'])
  })

  it('a message that can’t be sent says why; Retry sends it again as the same request', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    const box = await openChat(fake, g.id)

    fake.groups.failNext('post_group_message', { code: 'PKY12', message: 'slow down' })
    await user.type(box, 'Hello{Enter}')
    const bubble = (await within(feed()).findByRole('alert')).closest('li')!
    expect(bubble).toHaveTextContent("Not sent. You're sending messages quickly. Wait a moment and try again.")
    expect(bubble).toHaveTextContent('Hello')
    expect(box).toHaveValue('')

    await user.click(within(bubble).getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(within(feed()).queryByRole('alert')).not.toBeInTheDocument())
    expect(within(feed()).getAllByText('Hello')).toHaveLength(1)
    const [first, second] = posts(fake)
    expect(second!.args.p_request_id).toBe(first!.args.p_request_id)
    expect(storedMessages(fake, g.id)).toEqual(['Hello'])
  })

  it('a message that wasn’t sent can be removed', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    const box = await openChat(fake, g.id)

    fake.groups.failNext('post_group_message', { code: '42501', message: 'not a member' })
    await user.type(box, 'Anyone there?{Enter}')
    const alert = await within(feed()).findByRole('alert')
    expect(alert).toHaveTextContent("Not sent. You can't post in this group. You may no longer be a member.")
    await user.click(within(alert.closest('li')!).getByRole('button', { name: 'Remove' }))
    expect(within(feed()).queryByText('Anyone there?')).not.toBeInTheDocument()
    expect(storedMessages(fake, g.id)).toEqual([])
  })

  it('shows each sender once for messages they send together; every message keeps its time', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), {
      members: [ME, RAHUL],
      // Newest first, as the database returns it.
      activity: [
        message('me', 'Got it', '2026-12-02T10:21:00Z'),
        message('rahul', 'Also, bring sunscreen', '2026-12-02T10:20:00Z'),
        message('rahul', 'Bus at 6', '2026-12-02T10:01:00Z'),
        message('rahul', 'Morning all', '2026-12-02T10:00:00Z'),
      ],
    })
    await openChat(fake, g.id)

    const log = feed()
    // Two runs from Rahul (a 19-minute gap starts a new one), so his name shows twice…
    expect(within(log).getAllByText('Rahul', { exact: true })).toHaveLength(2)
    // …and the follow-up in the first run still says who wrote it, for screen readers.
    expect(within(log).getByText('Bus at 6').closest('li')).toHaveTextContent('Rahul:')
    expect(within(log).getByText('Got it').closest('li')).toHaveTextContent('You:')
    expect(log.querySelectorAll('time')).toHaveLength(4)
  })

  it('an empty conversation invites the first message, and goes once someone writes', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    const box = await openChat(fake, g.id)

    expect(screen.getByText('No messages yet')).toBeInTheDocument()
    expect(screen.getByText('Say hello to everyone in Goa Trip. Only members can read this chat.')).toBeInTheDocument()
    expect(within(feed()).getByText('You created the group')).toBeInTheDocument()

    await user.type(box, 'Hi all{Enter}')
    expect(screen.queryByText('No messages yet')).not.toBeInTheDocument()
    expect(await within(feed()).findByText('Hi all')).toBeInTheDocument()
  })

  it('an archived group with no messages says so', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', status: 'archived' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByText('Nobody wrote in this group before it was archived.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message Goa Trip' })).not.toBeInTheDocument()
  })

  it('while history loads it says so; if it fails, it can be retried', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL], activity: [message('rahul', 'Welcome!', '2026-12-02T10:00:00Z')] })
    const release = fake.groups.holdNext('get_group_activity')
    fake.groups.failNext('get_group_activity', { code: 'XX000', message: 'boom' })
    renderApp(`/app/groups/${g.id}`, fake)

    expect(await screen.findByText('Loading activity')).toBeInTheDocument()
    act(() => release())
    const region = screen.getByRole('region', { name: 'Activity' })
    await user.click(await within(region).findByRole('button', { name: /try again/i }))
    expect(await within(await screen.findByRole('log', { name: 'Group activity' })).findByText('Welcome!')).toBeInTheDocument()
  })
})
