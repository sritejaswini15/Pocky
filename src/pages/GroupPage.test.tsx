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
const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z', phone: '+919876543210', phone_last4: '3210' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z', phone_last4: '4455' })

const location = () => screen.getByTestId('location').textContent
/** The group channels open (the app shell also keeps your own notifications channel, "user:<id>"). */
const groupChannels = (fake: ReturnType<typeof signedIn>) => fake.realtime.channels().filter((c) => c.topic.startsWith('group:'))
const feed = () => screen.getByRole('log', { name: 'Group activity' })

/** The database's live signal for this group, as Realtime delivers it. */
function signal(fake: ReturnType<typeof signedIn>, groupId: string, event: string) {
  act(() => {
    expect(fake.realtime.broadcast(`group:${groupId}`, event)).toBe(true)
  })
}

const fromRahul = (overrides: Partial<FakeActivityInput> & Pick<FakeActivityInput, 'kind'>) => ({
  actor_id: RAHUL_ID,
  actor_name: 'Rahul',
  actor_avatar_emoji: '😎',
  ...overrides,
})

describe('GroupPage (workspace)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows the group, who is in it, your money in it and its activity', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', created_by: TEST_USER_ID }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Goa Trip' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Goa Trip · Pocky'))
    expect(screen.getByRole('link', { name: '2 members' })).toHaveAttribute('href', `/app/groups/${g.id}/info`)
    expect(screen.getByRole('link', { name: /info & settings/i })).toHaveAttribute('href', `/app/groups/${g.id}/info`)
    expect(screen.getByRole('button', { name: 'Invite' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add expense' })).toHaveAttribute('href', `/app/expenses/new?group=${g.id}`)

    const money = screen.getByRole('region', { name: 'Your money here' })
    const figure = (label: string) => within(money).getByText(label).closest('li')!
    expect(figure('You owe')).toHaveTextContent('₹0')
    expect(figure('Owed to you')).toHaveTextContent('₹0')
    expect(figure('Total group spending')).toHaveTextContent('₹0')
    expect(figure('You paid')).toHaveTextContent('₹0')
    await waitFor(() => expect(figure('Pending expenses')).toHaveTextContent('₹0None awaiting approval'))
    expect(figure('Outstanding settlements')).toHaveTextContent('₹0Everyone is settled up')
    expect(within(money).getByRole('link', { name: 'Ledger' })).toHaveAttribute('href', `/app/groups/${g.id}/ledger`)
    expect(within(screen.getByRole('region', { name: 'Goa Trip' })).getByRole('link', { name: 'Ledger' })).toHaveAttribute('href', `/app/groups/${g.id}/ledger`)

    expect(await within(await screen.findByRole('log', { name: 'Group activity' })).findByText('You created the group')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Activity' })).getByRole('status')).toHaveTextContent('Live')
    expect(groupChannels(fake)).toEqual([{ topic: `group:${g.id}`, params: { config: { private: true } }, state: 'joined' }])
  })

  it('posts a message with Enter; it appears in the feed', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)

    const box = await screen.findByRole('textbox', { name: 'Message Goa Trip' })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    await user.type(box, 'Villa booked!{Shift>}{Enter}{/Shift}Pay me later  {Enter}')

    expect(await within(feed()).findByText(/Villa booked!\s+Pay me later/)).toBeInTheDocument()
    const call = fake.groups.calls.find((c) => c.fn === 'post_group_message')!
    expect(call.args).toEqual({ p_group_id: g.id, p_body: 'Villa booked!\nPay me later', p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(box).toHaveValue('')
    expect(box).toHaveFocus()
  })

  it('counts down near the limit and refuses messages that are too long', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }))
    renderApp(`/app/groups/${g.id}`, fake)

    const box = await screen.findByRole('textbox', { name: 'Message Goa Trip' })
    await user.click(box)
    await user.paste('a'.repeat(1001))
    expect(screen.getByText('1 character too long')).toBeInTheDocument()
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    await user.keyboard('{Backspace}{Backspace}')
    expect(screen.getByText('1 character left')).toBeInTheDocument()
  })

  it('your money here is added up from the ledger, and follows it live', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    fake.groups.seedExpense(g.id, { title: 'Dinner', totalPaise: 90000, paidBy: ME.member_id, shares: [[ME.member_id, 45000], [RAHUL.member_id, 45000]] })
    fake.groups.seedExpense(g.id, { title: 'Cab', totalPaise: 30000, paidBy: RAHUL.member_id, shares: [[ME.member_id, 15000], [RAHUL.member_id, 15000]], status: 'pending' })
    renderApp(`/app/groups/${g.id}`, fake)

    const money = await screen.findByRole('region', { name: 'Your money here' })
    const figure = (label: string) => within(money).getByText(label).closest('li')!
    expect(figure('Total group spending')).toHaveTextContent('₹900')
    expect(figure('You paid')).toHaveTextContent('₹900')
    expect(figure('Owed to you')).toHaveTextContent('₹450')
    expect(figure('You owe')).toHaveTextContent('₹0')
    await waitFor(() => expect(figure('Pending expenses')).toHaveTextContent('₹3001 expense awaiting approval'))
    expect(figure('Outstanding settlements')).toHaveTextContent('₹4501 payment to settle')
    await waitFor(() => expect(groupChannels(fake)[0]?.state).toBe('joined'))

    // Rahul's cab is approved elsewhere: the database posts it and signals the group.
    fake.groups.changeExpense(fake.groups.expenses[1]!.id, { status: 'approved' })
    signal(fake, g.id, 'ledger')
    await waitFor(() => expect(figure('Owed to you')).toHaveTextContent('₹300'))
    expect(figure('Total group spending')).toHaveTextContent('₹1,200')
    await waitFor(() => expect(figure('Pending expenses')).toHaveTextContent('₹0None awaiting approval'))
    expect(figure('Outstanding settlements')).toHaveTextContent('₹3001 payment to settle')
  })

  it('messages from others and money events arrive live; money events are cards', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)
    await within(await screen.findByRole('log', { name: 'Group activity' })).findByText('You created the group')
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Activity' })).getByRole('status')).toHaveTextContent('Live'))

    fake.groups.addActivity(g.id, fromRahul({ kind: 'message', body: 'Who has the keys?' }))
    signal(fake, g.id, 'activity')
    const message = await within(feed()).findByText('Who has the keys?')
    expect(message.closest('li')).toHaveTextContent('Rahul')
    expect(message.closest('article')).toBeNull()

    fake.groups.addActivity(g.id, fromRahul({ kind: 'expense_created', details: { amount_paise: 240000, title: 'Groceries' } }))
    fake.groups.addActivity(g.id, fromRahul({ kind: 'payment_recorded', subject_name: 'Asha Rao', details: { amount_paise: 50000, user_id: TEST_USER_ID } }))
    fake.groups.addActivity(g.id, fromRahul({ kind: 'expense_disputed', details: { amount_paise: 99900, title: 'Taxi', reason: 'I wasn’t there' } }))
    signal(fake, g.id, 'activity')

    const expense = await within(feed()).findByRole('article', { name: 'Expense added' })
    expect(expense).toHaveTextContent('Groceries')
    expect(expense).toHaveTextContent('₹2,400')
    expect(expense).toHaveTextContent('Rahul added an expense of ₹2,400 for “Groceries”')
    expect(within(feed()).getByRole('article', { name: 'Payment recorded' })).toHaveTextContent('Rahul paid you ₹500')
    expect(within(feed()).getByRole('article', { name: 'Expense disputed' })).toHaveTextContent('“I wasn’t there”')
  })

  it('changes made elsewhere show up live: new members, renames', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByRole('link', { name: '1 member' })).toBeInTheDocument()
    await waitFor(() => expect(groupChannels(fake)[0]?.state).toBe('joined'))

    fake.groups.members(g.id).push(RAHUL)
    fake.groups.groups.find((x) => x.id === g.id)!.name = 'Goa 2026'
    signal(fake, g.id, 'members')
    signal(fake, g.id, 'group')
    expect(await screen.findByRole('heading', { level: 1, name: 'Goa 2026' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '2 members' })).toBeInTheDocument()
  })

  it('says so when the group is deleted, or you are removed, while it is open', async () => {
    const fake = signedIn()
    const deleted = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    const { unmount } = renderApp(`/app/groups/${deleted.id}`, fake)
    await screen.findByRole('heading', { level: 1, name: 'Goa Trip' })
    await waitFor(() => expect(groupChannels(fake)[0]?.state).toBe('joined'))
    signal(fake, deleted.id, 'deleted')
    expect(await screen.findByRole('heading', { name: 'Goa Trip was deleted' })).toBeInTheDocument()
    unmount()

    const removed = fake.groups.seed(makeGroupRow({ name: 'Office' }), { members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }] })
    renderApp(`/app/groups/${removed.id}`, fake)
    await screen.findByRole('heading', { level: 1, name: 'Office' })
    await waitFor(() => expect(fake.realtime.channels().some((c) => c.topic === `group:${removed.id}` && c.state === 'joined')).toBe(true))
    fake.groups.groups.splice(fake.groups.groups.findIndex((x) => x.id === removed.id), 1)
    signal(fake, removed.id, 'members')
    expect(await screen.findByRole('heading', { name: "You're no longer in Office" })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to your groups' })).toHaveAttribute('href', '/app/groups')
  })

  it('shows when live updates drop, and catches up when they come back', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)
    const status = () => within(screen.getByRole('region', { name: 'Activity' })).getByRole('status')
    await waitFor(() => expect(status()).toHaveTextContent('Live'))

    act(() => fake.realtime.setStatus(`group:${g.id}`, 'CHANNEL_ERROR'))
    expect(status()).toHaveTextContent('Reconnecting…')
    fake.groups.addActivity(g.id, fromRahul({ kind: 'message', body: 'Sent while you were offline' }))
    act(() => fake.realtime.setStatus(`group:${g.id}`, 'SUBSCRIBED'))
    expect(await within(feed()).findByText('Sent while you were offline')).toBeInTheDocument()
    expect(status()).toHaveTextContent('Live')
  })

  it('loads earlier activity on request', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const history = Array.from({ length: 35 }, (_, i) => ({
      kind: 'message',
      actor_id: RAHUL_ID,
      actor_name: 'Rahul',
      subject_name: null,
      details: {},
      body: `Message ${35 - i}`,
      created_at: '2026-12-02T10:00:00Z',
    }))
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME, RAHUL], activity: history })
    renderApp(`/app/groups/${g.id}`, fake)

    expect(await within(await screen.findByRole('log', { name: 'Group activity' })).findByText('Message 35')).toBeInTheDocument()
    expect(within(feed()).queryByText('Message 5')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show earlier activity' }))
    expect(await within(feed()).findByText('Message 1')).toBeInTheDocument()
    expect(within(feed()).getAllByText(/^Message \d+$/)).toHaveLength(35)
    expect(screen.queryByRole('button', { name: 'Show earlier activity' })).not.toBeInTheDocument()
    const pages = fake.groups.calls.filter((c) => c.fn === 'get_group_activity')
    expect(pages.at(-1)!.args).toEqual({ p_group_id: g.id, p_limit: 30, p_before: expect.any(Number) })
  })

  it('an archived group is read-only: no messages, no inviting', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', status: 'archived' }), { members: [ME, RAHUL] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByText('This group is archived, so new messages are off.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message Goa Trip' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument()
    expect(screen.getByText(/This group is archived, so it's read-only/)).toHaveTextContent('Restore it from group info to make changes.')
  })

  it('members who may not add people see no Invite button', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Office', my_role: 'member', members_can_add: false }), { members: [{ ...RAHUL, role: 'admin' }, { ...ME, role: 'member' }] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Office' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Invite' })).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message Office' })).toBeInTheDocument()
  })

  it('Invite opens Add people, which can also share the group link', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}`, fake)

    await user.click(await screen.findByRole('button', { name: 'Invite' }))
    const dialog = screen.getByRole('dialog', { name: 'Add people' })
    await user.click(within(dialog).getByRole('button', { name: /invite with a link instead/i }))
    const share = screen.getByRole('dialog', { name: 'Share an invite link' })
    await user.click(within(share).getByRole('button', { name: 'Create invite link' }))
    expect(((await within(share).findByLabelText('Group invite link')) as HTMLInputElement).value).toMatch(/\/join#tok\d{4}x+$/)
    expect(within(share).queryByRole('button', { name: /reset link/i })).not.toBeInTheDocument()
    await user.click(within(share).getByRole('button', { name: 'Done' }))
    expect(location()).toBe(`/app/groups/${g.id}`)
  })

  it.each([
    ['a group the user is not in', '00000000-0000-4000-8000-0000000000ff'],
    ['a malformed id', 'not-a-group'],
  ])('shows "not available" for %s', async (_case, id) => {
    const fake = signedIn()
    renderApp(`/app/groups/${id}`, fake)
    expect(await screen.findByText("This group isn't available")).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to your groups' })).toHaveAttribute('href', '/app/groups')
    expect(groupChannels(fake)).toEqual([])
  })
})
