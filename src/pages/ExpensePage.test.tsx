import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const RAHUL_ID = '22222222-2222-4222-8222-222222222222'
const PRIYA_ID = '33333333-3333-4333-8333-333333333333'
const HARI = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', avatar_emoji: '🦊', role: 'admin', joined_at: '2026-12-01T10:00:00Z' })
const RAHUL = makeMemberRow({ user_id: RAHUL_ID, full_name: 'Rahul', avatar_emoji: '😎', joined_at: '2026-12-02T10:00:00Z' })
const PRIYA = makeMemberRow({ user_id: PRIYA_ID, full_name: 'Priya', avatar_emoji: '🌸', joined_at: '2026-12-03T10:00:00Z' })
const ISHA = makeMemberRow({ full_name: 'Isha', status: 'pending', joined_at: null, phone_last4: '0007' })

function goa(members = [HARI, RAHUL, PRIYA, ISHA]) {
  const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🦊', onboarding_completed: true }) })
  const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', emoji: '🏖️' }), { members })
  return { fake, g }
}

const region = (name: string | RegExp) => screen.getByRole('region', { name })
const location = () => screen.getByTestId('location').textContent
const approver = (name: string) => within(region('Who has answered')).getByText(name).closest('li')!

describe('ExpensePage (Phase 8)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows your part of an expense someone else added; your acceptance, the last one needed, approves it and posts it', async () => {
    const user = userEvent.setup()
    const { fake, g } = goa()
    // Rahul paid ₹600 for a cab for the three of them; Priya has accepted already.
    const cab = fake.groups.seedExpense(g.id, {
      title: 'Cab',
      totalPaise: 60000,
      paidBy: RAHUL.member_id,
      category: 'travel',
      shares: [
        [HARI.member_id, 20000],
        [RAHUL.member_id, 20000],
        [PRIYA.member_id, 20000],
      ],
      status: 'pending',
    })
    fake.groups.answerAs(cab.id, PRIYA.member_id, 'accepted')
    renderApp(`/app/groups/${g.id}/expenses/${cab.id}`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Cab' })).toBeInTheDocument()
    await waitFor(() => expect(document.title).toBe('Cab · Pocky'))
    expect(screen.getByText("Waiting for answers: it isn't in anyone's balance until everyone in it agrees.")).toBeInTheDocument()
    const mine = region('Your part')
    expect(mine).toHaveTextContent('Expense total₹600')
    expect(mine).toHaveTextContent('Paid byRahul')
    expect(mine).toHaveTextContent('Your share₹200')
    expect(within(mine).getByTestId('amount-owed')).toHaveTextContent('You owe Rahul ₹200')
    expect(region('Who has answered')).toHaveTextContent('2 of 3 agreed')
    expect(approver('You')).toHaveTextContent('Waiting')
    expect(approver('Rahul')).toHaveTextContent('Accepted')
    expect(approver('Rahul')).toHaveTextContent('Rahul, by proposing this version')
    expect(fake.groups.entries.filter((e) => e.expense_id === cab.id)).toHaveLength(0)

    const answer = region('Your answer')
    await user.click(within(answer).getByRole('radio', { name: /Accept/ }))
    await user.click(within(answer).getByRole('button', { name: 'Accept' }))
    expect(await screen.findByText('Everyone agreed: Cab is approved')).toBeInTheDocument()
    expect(fake.groups.expenses.find((e) => e.id === cab.id)!.status).toBe('approved')
    // Posted once, as version 1 stands.
    expect(fake.groups.entries.filter((e) => e.expense_id === cab.id && e.kind === 'expense')).toHaveLength(1)
    expect(fake.groups.activity(g.id)[0]).toMatchObject({ kind: 'expense_approved', details: { expense_id: cab.id, version: 1 } })
    await waitFor(() => expect(screen.getByText("Approved: everyone in it agreed to version 1. It's in the group's balances.")).toBeInTheDocument())
    expect(screen.queryByRole('region', { name: 'Your answer' })).not.toBeInTheDocument()
  })

  it('a dispute needs a note; whoever added it corrects it into version 2, which everyone answers afresh', async () => {
    const user = userEvent.setup()
    const { fake, g } = goa()
    const dinner = fake.groups.seedExpense(g.id, {
      title: 'Dinner',
      totalPaise: 90000,
      paidBy: HARI.member_id,
      createdBy: TEST_USER_ID,
      shares: [
        [HARI.member_id, 30000],
        [RAHUL.member_id, 30000],
        [PRIYA.member_id, 30000],
      ],
      status: 'pending',
    })
    fake.groups.answerAs(dinner.id, RAHUL.member_id, 'correction_requested', "I wasn't there, I only had a soup", 10000)
    renderApp(`/app/groups/${g.id}/expenses/${dinner.id}`, fake)

    expect(await screen.findByText("Disputed: it isn't in anyone's balance until you correct it and everyone agrees.")).toBeInTheDocument()
    expect(approver('Rahul')).toHaveTextContent('Asked for a correction')
    expect(approver('Rahul')).toHaveTextContent('“I wasn\'t there, I only had a soup”')
    expect(approver('Rahul')).toHaveTextContent('Suggests a share of ₹100 (now ₹300)')
    expect(fake.groups.expenses[0]!.status).toBe('disputed')

    // Correct it: take Rahul out of the split.
    await user.click(screen.getByRole('link', { name: /Correct it/ }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Correct an expense' })).toBeInTheDocument()
    expect(location()).toBe(`/app/groups/${g.id}/expenses/${dinner.id}/edit`)
    expect(screen.getByText(/Correcting version 1\. Your correction becomes version 2/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('What was it for?')).toHaveValue('Dinner'))
    expect(screen.getByLabelText('Total amount')).toHaveValue('900')
    expect(screen.getByLabelText('Group')).toBeDisabled()
    const splitBetween = await screen.findByRole('group', { name: /Split between/ })
    await waitFor(() => expect(within(splitBetween).getByRole('button', { name: 'Rahul' })).toHaveAttribute('aria-pressed', 'true'))
    await user.click(within(splitBetween).getByRole('button', { name: 'Rahul' }))
    await user.type(screen.getByLabelText(/What changed\?/), 'Rahul only had a soup: he pays for it himself')
    await user.click(screen.getByRole('button', { name: 'Send correction' }))

    await waitFor(() => expect(location()).toBe(`/app/groups/${g.id}/expenses/${dinner.id}`))
    expect(await screen.findByText('Dinner: version 2 sent. Waiting for answers.')).toBeInTheDocument()
    const saved = fake.groups.expenses[0]!
    expect(saved.latest_version).toBe(2)
    expect(saved.versions.map((v) => [v.version, v.status, v.origin])).toEqual([
      [1, 'superseded', 'created'],
      [2, 'pending', 'corrected'],
    ])
    // Version 1 and Rahul's answer to it are kept as they were.
    expect(saved.versions[0]!.content.args.p_participants).toHaveLength(3)
    expect(saved.approvals.filter((a) => a.version === 1).map((a) => [a.member_id, a.decision])).toEqual([
      [HARI.member_id, 'accepted'],
      [RAHUL.member_id, 'correction_requested'],
    ])
    expect(saved.args.p_participants.map((p) => [p.member_id, p.share_paise])).toEqual([
      [HARI.member_id, 45000],
      [PRIYA.member_id, 45000],
    ])
    expect(fake.groups.activity(g.id)[0]).toMatchObject({ kind: 'expense_revised', details: { version: 2, reason: 'Rahul only had a soup: he pays for it himself', status: 'pending' } })

    const history = region('History')
    await waitFor(() => expect(within(history).getAllByRole('listitem').length).toBeGreaterThan(1))
    const v2 = history.querySelector('[data-version="2"]')!
    const v1 = history.querySelector('[data-version="1"]')!
    expect(v2).toHaveTextContent('Waiting for answers')
    expect(v2).toHaveTextContent('What changed: “Rahul only had a soup: he pays for it himself”')
    expect(v1).toHaveTextContent('Replaced by a correction')
    expect(v1).toHaveTextContent("Rahul: asked for a correction (“I wasn't there, I only had a soup”), suggesting ₹100")
    expect(region('Who has answered')).toHaveTextContent('1 of 2 agreed')

    // Priya agrees to version 2: approved, and only version 2 is posted.
    fake.groups.answerAs(dinner.id, PRIYA.member_id, 'accepted')
    expect(saved.status).toBe('approved')
    expect(saved.approved_version).toBe(2)
    const posted = fake.groups.entries.filter((e) => e.expense_id === dinner.id)
    expect(posted).toHaveLength(1)
    expect(posted[0]!.postings.filter((p) => p.kind === 'share').map((p) => p.amount_paise)).toEqual([-45000, -45000])
  })

  it('whoever added it confirms for someone invited (recorded as theirs), or sends them a share link', async () => {
    const user = userEvent.setup()
    const { fake, g } = goa()
    const boat = fake.groups.seedExpense(g.id, {
      title: 'Boat ride',
      totalPaise: 40000,
      paidBy: HARI.member_id,
      createdBy: TEST_USER_ID,
      shares: [
        [HARI.member_id, 20000],
        [ISHA.member_id, 20000],
      ],
      status: 'pending',
    })
    renderApp(`/app/groups/${g.id}/expenses/${boat.id}`, fake)

    const isha = await waitFor(() => approver('Isha'))
    expect(isha).toHaveTextContent('Isha (invited)')
    expect(isha).toHaveTextContent('Waiting')
    await user.click(within(isha).getByRole('button', { name: 'Share link' }))
    const link = await within(isha).findByRole('textbox')
    expect((link as HTMLInputElement).value).toMatch(/\/review#[A-Za-z0-9_-]{43}$/)
    expect(isha).toHaveTextContent(/Send this to Isha\. It works for this expense only, until/)
    expect(fake.groups.expenses[0]!.links).toHaveLength(1)

    await user.click(within(isha).getByRole('button', { name: 'Confirm for Isha' }))
    expect(await screen.findByText('Confirmed for Isha: everyone agreed')).toBeInTheDocument()
    await waitFor(() => expect(approver('Isha')).toHaveTextContent('Accepted'))
    expect(approver('Isha')).toHaveTextContent('confirmed for Isha by Hari')
    expect(fake.groups.expenses[0]!.approvals.at(-1)).toMatchObject({ member_id: ISHA.member_id, via: 'on_behalf', responded_by: TEST_USER_ID })
    expect(fake.groups.expenses[0]!.status).toBe('approved')
  })

  it('a correction of an approved expense leaves the approved version in force until it is approved, and can be withdrawn', async () => {
    const user = userEvent.setup()
    const { fake, g } = goa()
    const dinner = fake.groups.seedExpense(g.id, {
      title: 'Dinner',
      totalPaise: 90000,
      paidBy: HARI.member_id,
      createdBy: TEST_USER_ID,
      shares: [
        [HARI.member_id, 30000],
        [RAHUL.member_id, 30000],
        [PRIYA.member_id, 30000],
      ],
    })
    const postedBefore = structuredClone(fake.groups.entries)
    renderApp(`/app/groups/${g.id}/expenses/${dinner.id}/edit`, fake)

    const amount = await screen.findByLabelText('Total amount')
    expect(screen.getByText(/Until they agree, the approved version stays in the balances\./)).toBeInTheDocument()
    await waitFor(() => expect(amount).toHaveValue('900'))
    await user.clear(amount)
    await user.type(amount, '960')
    await user.click(screen.getByRole('button', { name: 'Send correction' }))

    expect(await screen.findByText(/Version 1 is approved and in the balances\. A correction \(version 2\) is waiting for answers/)).toBeInTheDocument()
    expect(dinner.status).toBe('approved')
    expect(dinner.total_paise).toBe(90000)
    expect(fake.groups.entries).toEqual(postedBefore)
    expect(region('Your part')).toHaveTextContent('Your share₹320')

    await user.click(screen.getByRole('button', { name: 'Withdraw the correction' }))
    const dialog = await screen.findByRole('dialog', { name: 'Withdraw the correction?' })
    await user.click(within(dialog).getByRole('button', { name: 'Withdraw it' }))
    expect(await screen.findByText('Correction withdrawn: version 1 stays')).toBeInTheDocument()
    expect(dinner.versions.map((v) => v.status)).toEqual(['approved', 'withdrawn'])
    expect(dinner.approved_version).toBe(1)
    expect(fake.groups.entries).toEqual(postedBefore)
  })

  it("only whoever added an expense can correct it; anyone else is pointed to disputing it", async () => {
    const { fake, g } = goa()
    const cab = fake.groups.seedExpense(g.id, {
      title: 'Cab',
      totalPaise: 60000,
      paidBy: RAHUL.member_id,
      shares: [
        [HARI.member_id, 30000],
        [RAHUL.member_id, 30000],
      ],
      status: 'pending',
    })
    renderApp(`/app/groups/${g.id}/expenses/${cab.id}/edit`, fake)
    expect(await screen.findByText('Only Rahul can correct “Cab”. If something is wrong, dispute it or ask for a correction.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send correction' })).not.toBeInTheDocument()
  })

  it('an expense that isn’t in the group says so', async () => {
    const { fake, g } = goa()
    renderApp(`/app/groups/${g.id}/expenses/00000000-0000-4000-9000-999999999999`, fake)
    expect(await screen.findByText("We couldn't find that expense")).toBeInTheDocument()
  })

  it('the Expenses page lists what waits for you: answers to give, and your disputed expenses to correct', async () => {
    const { fake, g } = goa()
    const cab = fake.groups.seedExpense(g.id, {
      title: 'Cab',
      totalPaise: 60000,
      paidBy: RAHUL.member_id,
      shares: [
        [HARI.member_id, 30000],
        [RAHUL.member_id, 30000],
      ],
      status: 'pending',
    })
    const lunch = fake.groups.seedExpense(g.id, {
      title: 'Lunch',
      totalPaise: 50000,
      paidBy: HARI.member_id,
      createdBy: TEST_USER_ID,
      shares: [
        [HARI.member_id, 25000],
        [PRIYA.member_id, 25000],
      ],
      status: 'pending',
    })
    fake.groups.answerAs(lunch.id, PRIYA.member_id, 'disputed', 'Wrong day')
    renderApp('/app/expenses', fake)
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' })
    expect(within(waiting).getByRole('link', { name: 'Review Cab in Goa Trip' })).toHaveAttribute('href', `/app/groups/${g.id}/expenses/${cab.id}`)
    expect(within(waiting).getByRole('link', { name: 'Review Cab in Goa Trip' })).toHaveTextContent('Waiting for your answer · your share ₹300')
    expect(within(waiting).getByRole('link', { name: 'Review Lunch in Goa Trip' })).toHaveTextContent('Disputed: yours to correct')
  })
})

describe('SharedReviewPage (Phase 8)', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  async function shared() {
    const { fake, g } = goa()
    const boat = fake.groups.seedExpense(g.id, {
      title: 'Boat ride',
      totalPaise: 40000,
      paidBy: HARI.member_id,
      createdBy: TEST_USER_ID,
      shares: [
        [HARI.member_id, 20000],
        [ISHA.member_id, 20000],
      ],
      status: 'pending',
    })
    const { data } = await fake.client.rpc('create_expense_share_link', { p_expense_id: boat.id, p_member_id: ISHA.member_id })
    // Isha has no account: she opens the link signed out.
    await fake.client.auth.signOut()
    return { fake, g, boat, token: (data as { token: string }).token }
  }

  it('someone invited opens their link signed out, sees their part, and answers; the answer is recorded as theirs, through the link', async () => {
    const user = userEvent.setup()
    const { fake, g, boat, token } = await shared()
    renderApp(`/review#${token}`, fake)

    expect(await screen.findByRole('heading', { level: 1, name: 'Boat ride' })).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/review'))
    expect(screen.getByText(/Hi Isha\. Hari asked you to check your part of this expense\./)).toBeInTheDocument()
    expect(screen.getByTestId('amount-owed')).toHaveTextContent('You owe Hari ₹200')
    expect(screen.getByText('Not answered yet.')).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: /Dispute/ }))
    await user.click(screen.getByRole('button', { name: 'Send dispute' }))
    expect(await screen.findByText("Say what's wrong, so it can be put right.")).toBeInTheDocument()
    await user.type(screen.getByLabelText('What’s wrong?'), 'I stayed on the beach')
    await user.click(screen.getByRole('button', { name: 'Send dispute' }))
    expect(await screen.findByText('Thanks! Your answer (disputed) was sent to Hari.')).toBeInTheDocument()

    expect(boat.status).toBe('disputed')
    expect(boat.approvals.at(-1)).toMatchObject({ member_id: ISHA.member_id, decision: 'disputed', note: 'I stayed on the beach', via: 'link', responded_by: null })
    expect(fake.groups.activity(g.id)[0]).toMatchObject({ kind: 'expense_disputed', details: { via: 'link', name: 'Isha', reason: 'I stayed on the beach' } })
  })

  it('a replaced, expired or unknown link explains itself', async () => {
    const { fake, boat, token } = await shared()
    // Hari makes a new link: the first one stops working.
    await fake.client.rpc('create_expense_share_link', { p_expense_id: boat.id, p_member_id: ISHA.member_id })
    const view = renderApp(`/review#${token}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'This link was replaced' })).toBeInTheDocument()
    expect(screen.getByText('Hari made a newer link for this expense. Use that one instead.')).toBeInTheDocument()
    view.unmount()

    boat.links.at(-1)!.expires_at = '2026-01-01T00:00:00Z'
    sessionStorage.clear()
    const second = renderApp(`/review#${boat.links.at(-1)!.token}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'This link has expired' })).toBeInTheDocument()
    second.unmount()

    sessionStorage.clear()
    renderApp(`/review#${'x'.repeat(43)}`, fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'This link isn’t valid' })).toBeInTheDocument()
  })
})
