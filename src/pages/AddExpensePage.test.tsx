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
const ME = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z' })
const PRIYA = makeMemberRow({ full_name: 'Priya', status: 'pending', joined_at: null, phone_last4: '0005' })
const DEV = makeMemberRow({ user_id: '33333333-3333-4333-8333-333333333333', full_name: 'Dev', status: 'left', left_at: '2026-12-03T10:00:00Z' })

const location = () => screen.getByTestId('location').textContent

/** An element's text without the parts hidden from assistive tech (avatars). */
function spoken(el: Element): string {
  const copy = el.cloneNode(true) as Element
  copy.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove())
  return copy.textContent ?? ''
}
const breakdown = () => screen.getByRole('region', { name: 'Breakdown' })
/** Each person's row in the breakdown: name, percentage and amount (their items are listed below it). */
const shares = () =>
  Array.from(within(breakdown()).getByRole('list', { name: "Each person's share" }).children).map((li) => li.firstElementChild!)
const splitBetween = () => screen.getByRole('group', { name: /Split between/ })

function seedGoa(fake: ReturnType<typeof signedIn>, members = [ME, RAHUL, PRIYA, DEV]) {
  return fake.groups.seed(makeGroupRow({ name: 'Goa Trip', emoji: '🏖️', created_by: TEST_USER_ID }), { members })
}

describe('AddExpensePage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('splits an expense equally between the group (invited people too), saves it and opens the group', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake)
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Add an expense' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Add expense · Pocky'))
    expect(await screen.findByLabelText('Group')).toHaveValue(g.id)
    // You paid, and everyone who can be in an expense is in: not Dev, who left.
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    expect(within(screen.getByLabelText('Paid by')).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Choose who paid',
      'You (Asha Rao)',
      'Rahul',
      'Priya (invited)',
    ])
    expect(within(splitBetween()).getAllByRole('button', { pressed: true }).map(spoken)).toEqual(['You', 'Rahul', 'Priyainvited'])
    expect(screen.getByRole('tab', { name: /Split/, selected: true })).toBeInTheDocument()

    await user.type(screen.getByLabelText('What was it for?'), 'Cab to the airport')
    await user.type(screen.getByLabelText('Total amount'), '100')
    await user.click(screen.getByRole('radio', { name: 'Travel' }))

    // The live breakdown: ₹100 between three, the leftover paisa to the lowest member id (yours here).
    expect(within(breakdown()).getByTestId('expense-total')).toHaveTextContent('₹100')
    expect(within(breakdown()).getByTestId('allocated')).toHaveTextContent('₹100')
    expect(shares().map(spoken)).toEqual(['You · paid33.3%₹33.34', 'Rahul33.3%₹33.33', 'Priya33.3%₹33.33'])
    expect(within(breakdown()).getByText('Shares add up to ₹100')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}`))
    expect(await screen.findByText('🛺 Cab to the airport added to Goa Trip')).toBeInTheDocument()
    expect(fake.groups.expenses).toHaveLength(1)
    // Saved through the create-group-expense function, which worked the shares out itself.
    expect(fake.functions.invoke).toHaveBeenCalledWith('create-group-expense', { body: expect.not.objectContaining({ shares: expect.anything() }) })
    expect(fake.groups.expenses[0]!.args).toEqual({
      p_user_id: TEST_USER_ID,
      p_group_id: g.id,
      p_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      p_title: 'Cab to the airport',
      p_description: null,
      p_total_paise: 10_000,
      p_category: 'travel',
      p_expense_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
      p_paid_by: ME.member_id,
      p_split_type: 'SPLIT',
      p_participants: [
        { member_id: ME.member_id, share_paise: 3334 },
        { member_id: RAHUL.member_id, share_paise: 3333 },
        { member_id: PRIYA.member_id, share_paise: 3333 },
      ],
      p_items: null,
    })

    // The group shows the new spending and the expense card.
    const money = await screen.findByRole('region', { name: 'Your money here' })
    const figure = (label: string) => within(money).getByText(label).closest('li')!
    expect(figure('Total group spending')).toHaveTextContent('₹100')
    expect(figure('You paid')).toHaveTextContent('₹100')
    const feed = await screen.findByRole('log', { name: 'Group activity' })
    const card = (await within(feed).findByText('Cab to the airport')).closest('article')!
    expect(card).toHaveTextContent('You added an expense of ₹100 for “Cab to the airport”')
    expect(card).toHaveTextContent('Paid by you · Split equally · 3 people')
  })

  it('someone else can have paid, and anyone can be left out of the split', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake)
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    await user.type(screen.getByLabelText('What was it for?'), 'Groceries')
    await user.type(screen.getByLabelText('Total amount'), '1,250.50')
    await user.selectOptions(screen.getByLabelText('Paid by'), RAHUL.member_id)
    // Rahul paid for Asha and Priya: he isn't in the split himself.
    await user.click(within(splitBetween()).getByRole('button', { name: 'Rahul' }))
    expect(within(splitBetween()).getByRole('button', { name: 'Rahul' })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('group', { name: /Split between \(2 of 3\)/ })).toBeInTheDocument()
    await user.type(screen.getByLabelText(/^Note/), 'Weekly shop')
    expect(shares().map(spoken)).toEqual(['You50.0%₹625.25', 'Priya50.0%₹625.25'])
    expect(within(breakdown()).getByText(/Paid by/)).toHaveTextContent('Paid by Rahul')

    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}`))
    expect(fake.groups.expenses[0]!.args).toMatchObject({
      p_total_paise: 125_050,
      p_paid_by: RAHUL.member_id,
      p_participants: [
        { member_id: ME.member_id, share_paise: 62_525 },
        { member_id: PRIYA.member_id, share_paise: 62_525 },
      ],
      p_description: 'Weekly shop',
    })
    const money = await screen.findByRole('region', { name: 'Your money here' })
    expect(within(money).getByText('You paid').closest('li')).toHaveTextContent('₹0')
  })

  it('Select all and Clear all pick everyone or no one', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake)
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    await user.click(await screen.findByRole('button', { name: 'Clear all' }))
    expect(within(splitBetween()).queryAllByRole('button', { pressed: true })).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Select all' }))
    expect(within(splitBetween()).getAllByRole('button', { pressed: true })).toHaveLength(3)
  })

  it('Dutch: items shared by the people who had them, or by how many each had', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake)
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    await user.type(screen.getByLabelText('What was it for?'), 'Dinner at Thalassa')
    await user.type(screen.getByLabelText('Total amount'), '850')
    await user.click(screen.getByRole('tab', { name: /Dutch/ }))
    expect(screen.getByRole('tab', { name: /Dutch/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tabpanel')).toHaveAccessibleName(/Dutch/)

    // Item 1: pasta, shared by you and Rahul.
    await user.type(screen.getByLabelText('What was it?'), 'Pasta')
    await user.type(screen.getByLabelText('Price'), '400')
    const pasta = () => screen.getByRole('listitem', { name: 'Pasta' })
    const pastaWho = () => within(pasta()).getByRole('group', { name: 'Who had it?' })
    await user.click(within(pastaWho()).getByRole('button', { name: 'You' }))
    await user.click(within(pastaWho()).getByRole('button', { name: 'Rahul' }))
    // ₹400 of ₹850 so far: no amounts until the items add up.
    expect(within(breakdown()).getByTestId('remaining')).toHaveTextContent('₹450')
    expect(within(breakdown()).getByTestId('split-status')).toHaveTextContent('Items are ₹450 short of the total')
    expect(shares().map(spoken)).toEqual(['You · paid—', 'Rahul—', 'Priya—'])
    expect(within(pastaWho()).getByRole('button', { name: /^You/ })).not.toHaveTextContent('₹')

    // Item 2: three beers; you had two, Priya one.
    await user.click(screen.getByRole('button', { name: 'Add item' }))
    await user.type(screen.getAllByLabelText('What was it?')[1]!, 'Beer')
    const beer = () => screen.getByRole('listitem', { name: 'Beer' })
    await user.type(within(beer()).getByLabelText(/^Price/), '150')
    await user.click(within(beer()).getByRole('button', { name: 'One more Beer' }))
    await user.click(within(beer()).getByRole('button', { name: 'One more Beer' }))
    expect(within(beer()).getByLabelText('Beer quantity')).toHaveValue('3')
    expect(within(beer()).getByLabelText('Price each')).toBeInTheDocument()
    await user.click(within(beer()).getByRole('radio', { name: 'By quantity' }))
    const beerWho = within(beer()).getByRole('group', { name: 'Who had how many?' })
    await user.click(within(beerWho).getByRole('button', { name: 'One more Beer for you' }))
    await user.click(within(beerWho).getByRole('button', { name: 'One more Beer for you' }))
    expect(within(beerWho).getByText('2 of 3 assigned')).toBeInTheDocument()
    await user.click(within(beerWho).getByRole('button', { name: 'One more Beer for Priya' }))
    expect(within(beerWho).getByText('All 3 assigned')).toBeInTheDocument()

    // The items add up to the total: everyone's share, with what they had.
    expect(screen.getByText('The items come to ₹850. They must add up to the total.')).toBeInTheDocument()
    expect(within(breakdown()).getByTestId('expense-total')).toHaveTextContent('₹850')
    expect(within(breakdown()).getByTestId('items-total')).toHaveTextContent('₹850')
    expect(within(breakdown()).getByTestId('remaining')).toHaveTextContent('₹0')
    expect(shares().map(spoken)).toEqual(['You · paid58.8%₹500', 'Rahul23.5%₹200', 'Priya17.6%₹150'])
    expect(within(breakdown()).getByRole('list', { name: 'What you had' })).toHaveTextContent('Pasta₹200Beer ×2₹300')
    expect(within(breakdown()).getByRole('list', { name: 'What Priya had' })).toHaveTextContent('Beer ×1₹150')
    expect(within(breakdown()).getByText('Shares add up to ₹850')).toBeInTheDocument()
    expect(within(pastaWho()).getByRole('button', { name: /^You/ })).toHaveTextContent('₹200')

    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}`))
    expect(fake.groups.expenses[0]!.args).toMatchObject({
      p_title: 'Dinner at Thalassa',
      p_total_paise: 85_000,
      p_split_type: 'DUTCH',
      p_participants: [
        { member_id: ME.member_id, share_paise: 50_000 },
        { member_id: RAHUL.member_id, share_paise: 20_000 },
        { member_id: PRIYA.member_id, share_paise: 15_000 },
      ],
      p_items: [
        {
          name: 'Pasta',
          unit_price_paise: 40_000,
          quantity: 1,
          split: 'equal',
          consumers: [
            { member_id: ME.member_id, units: null, share_paise: 20_000 },
            { member_id: RAHUL.member_id, units: null, share_paise: 20_000 },
          ],
        },
        {
          name: 'Beer',
          unit_price_paise: 15_000,
          quantity: 3,
          split: 'units',
          consumers: [
            { member_id: ME.member_id, units: 2, share_paise: 30_000 },
            { member_id: PRIYA.member_id, units: 1, share_paise: 15_000 },
          ],
        },
      ],
    })
    const card = (await within(await screen.findByRole('log', { name: 'Group activity' })).findByText('Dinner at Thalassa')).closest('article')!
    expect(card).toHaveTextContent('Paid by you · Dutch, item by item · 3 people')
  })

  it("says what's missing, focuses it and saves nothing", async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake)
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(screen.getByLabelText('What was it for?')).toHaveFocus()
    expect(screen.getByLabelText('What was it for?')).toHaveAccessibleDescription('Give the expense a title.')
    expect(screen.getByLabelText('Total amount')).toHaveAccessibleDescription('Enter the total amount.')
    const alert = within(breakdown()).getByRole('alert')
    expect(alert).toHaveTextContent('Before you save:')
    expect(alert).toHaveTextContent('Give the expense a title.')

    await user.type(screen.getByLabelText('What was it for?'), 'Gum')
    await user.type(screen.getByLabelText('Total amount'), '0.02')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(screen.getByLabelText('Total amount')).toHaveFocus()
    expect(screen.getByLabelText('Total amount')).toHaveAccessibleDescription("That's too small to split between 3 people.")
    expect(within(breakdown()).getByTestId('split-status')).toHaveTextContent("That's too small to split between 3 people.")
    expect(shares().map(spoken)).toEqual(['You · paid—', 'Rahul—', 'Priya—'])

    // Dutch: everyone in the split must have had something.
    await user.clear(screen.getByLabelText('Total amount'))
    await user.type(screen.getByLabelText('Total amount'), '90')
    await user.click(screen.getByRole('tab', { name: /Dutch/ }))
    await user.type(screen.getByLabelText('What was it?'), 'Dosa')
    await user.type(screen.getByLabelText('Price'), '90')
    await user.click(within(screen.getByRole('group', { name: 'Who had it?' })).getByRole('button', { name: 'You' }))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(splitBetween()).toHaveFocus()
    expect(splitBetween()).toHaveAccessibleDescription("Rahul and Priya aren't on any item. Add them to one, or take them out of the split.")

    // The items must add up to the total: the difference is shown, nothing is adjusted.
    await user.click(within(splitBetween()).getByRole('button', { name: 'Rahul' }))
    await user.click(within(splitBetween()).getByRole('button', { name: /^Priya/ }))
    await user.clear(screen.getByLabelText('Total amount'))
    await user.type(screen.getByLabelText('Total amount'), '100')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(within(breakdown()).getByRole('alert')).toHaveTextContent('The items come to ₹90: ₹10 less than the ₹100 total.')
    expect(within(breakdown()).getByTestId('remaining')).toHaveTextContent('₹10')
    expect(shares().map(spoken)).toEqual(['You · paid—'])

    expect(fake.groups.expenses).toHaveLength(0)
    expect(location()).toBe('/app/expenses/new')
  })

  it('a member who left meanwhile: explains, refreshes the members, and saves once fixed', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const g = seedGoa(fake, [ME, RAHUL])
    renderApp(`/app/expenses/new?group=${g.id}`, fake)

    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(ME.member_id))
    await user.type(screen.getByLabelText('What was it for?'), 'Breakfast')
    await user.type(screen.getByLabelText('Total amount'), '300')
    // Rahul leaves while the form is open.
    fake.groups.members(g.id).find((m) => m.member_id === RAHUL.member_id)!.status = 'left'
    await user.click(screen.getByRole('button', { name: 'Save expense' }))

    expect(await screen.findByText(/Someone in this expense isn't in the group any more/)).toBeInTheDocument()
    await waitFor(() => expect(within(splitBetween()).queryByRole('button', { name: 'Rahul' })).not.toBeInTheDocument())
    expect(shares().map(spoken)).toEqual(['You · paid100.0%₹300'])
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}`))
    expect(fake.groups.expenses.map((e) => e.args.p_participants)).toEqual([[{ member_id: ME.member_id, share_paise: 30_000 }]])
  })

  it('chooses the group: one is picked for you; with several you pick; an archived one is explained', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    const goa = seedGoa(fake, [ME, RAHUL])
    const flat = fake.groups.seed(makeGroupRow({ name: 'Flat 4B', emoji: '🏠' }), { members: [makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', role: 'admin' })] })
    const old = fake.groups.seed(makeGroupRow({ name: 'Old trip', status: 'archived', archived_at: '2026-12-02T10:00:00Z' }), { members: [makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao' })] })
    renderApp(`/app/expenses/new?group=${old.id}`, fake)

    expect(await screen.findByText(/Old trip is archived, so expenses can't be added to it/)).toBeInTheDocument()
    const select = screen.getByLabelText('Group')
    expect(select).toHaveValue('')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a group', '🏖️ Goa Trip', '🏠 Flat 4B'])
    expect(screen.getByText('Choose a group to see its members.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('What was it for?'), 'Rent')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    expect(select).toHaveFocus()
    expect(select).toHaveAccessibleDescription('Choose a group.')

    // Choosing a group keeps what's typed and loads its members.
    await user.selectOptions(select, goa.id)
    await waitFor(() => expect(screen.getByLabelText('Paid by')).not.toHaveValue(''))
    expect(screen.getByLabelText('What was it for?')).toHaveValue('Rent')
    expect(within(splitBetween()).getAllByRole('button', { pressed: true }).map(spoken)).toEqual(['You', 'Rahul'])
    await user.selectOptions(select, flat.id)
    await waitFor(() => expect(within(splitBetween()).getAllByRole('button', { pressed: true }).map(spoken)).toEqual(['You']))
  })

  it('with no groups, offers to create one', async () => {
    const user = userEvent.setup()
    renderApp('/app/expenses/new', signedIn())
    expect(await screen.findByText('Start a group first')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Create a group' }))
    expect(await screen.findByRole('dialog', { name: 'Create a group' })).toBeInTheDocument()
  })

  it('an archived group has no Add expense button', async () => {
    const fake = signedIn()
    const g = fake.groups.seed(makeGroupRow({ name: 'Old trip', status: 'archived', archived_at: '2026-12-02T10:00:00Z' }), { members: [ME] })
    renderApp(`/app/groups/${g.id}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Old trip' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Add expense' })).not.toBeInTheDocument()
  })
})
