import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { localDateInput } from '../lib/expenses'
import { addDays } from '../lib/insights'

/* Insights (Phase 10): reports for the last 30 days, 12 weeks, 12 months or your own dates, each
   against the period before when there's history for it; trends, budgets and savings as of today.
   Every figure comes from what was recorded (get_insights, here the fake's). */

const today = localDateInput()
const ago = (n: number) => addDays(today, -n)
const search = () => screen.getByTestId('search').textContent
const region = (name: string) => screen.getByRole('region', { name })

function meera() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Meera', avatar_emoji: '🦊', onboarding_completed: true }) })
}

const GOA = { id: '11111111-1111-4111-8111-111111111111', name: 'Goa Trip', emoji: '🏖️', theme: 'peach', archived: false, active: true }

/** Ten weeks of records: her own lunch, a cab, shoes and books, and her half of a Goa dinner she paid for. */
function recorded() {
  const fake = meera()
  fake.groups.seedPersonalExpense({ title: 'Books', amountPaise: 50_000, date: ago(70), category: 'education', merchant: 'Sapna' })
  fake.groups.seedPersonalExpense({ title: 'Shoes', amountPaise: 240_000, date: ago(45), category: 'shopping', merchant: 'Myntra' })
  fake.groups.seedPersonalExpense({ title: 'Cab', amountPaise: 45_000, date: ago(2), category: 'travel', merchant: 'Uber' })
  fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 30_000, date: today, category: 'food', merchant: 'Toit' })
  fake.groups.money.seedGroupSpending({ group: GOA, on: ago(3), category: 'food', share_paise: 150_000, total_paise: 300_000, paid_paise: 300_000 })
  return fake
}

beforeEach(() => {
  stubAuthSettings()
})

describe('Insights', () => {
  it('with nothing recorded, says where insights come from', async () => {
    renderApp('/app/insights', meera())
    expect(await screen.findByText('Nothing to show yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add an expense' })).toHaveAttribute('href', '/app/expenses/personal/new')
    expect(screen.getByRole('link', { name: 'Set up budgets' })).toHaveAttribute('href', '/app/budgets')
    expect(screen.getByRole('heading', { level: 1, name: 'Insights' })).toBeInTheDocument()
  })

  it('the last 30 days: what was spent, your own and in groups, against the 30 days before', async () => {
    renderApp('/app/insights', recorded())
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,250')
    expect(screen.getByRole('button', { name: 'Daily' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('report-own')).toHaveTextContent('₹750')
    expect(screen.getByTestId('report-group')).toHaveTextContent('₹1,500')
    expect(screen.getByTestId('report-average')).toHaveTextContent('₹75')
    // The 30 days before: the shoes, ₹2,400.
    expect(screen.getByTestId('report-change')).toHaveTextContent('₹150 less than the period before')
    expect(screen.getByTestId('report-change')).toHaveTextContent('−6%')

    // Categories: Food, her lunch and her half of the dinner, is the most.
    expect(screen.getByTestId('top-category')).toHaveTextContent('Most went on 🍜 Food: ₹1,800, 80% of ₹2,250.')
    const categories = within(screen.getByRole('list', { name: 'Spending by category' })).getAllByRole('listitem')
    expect(categories.map((c) => c.textContent)).toEqual(['🍜 FoodHighest80% · 2 expenses · ₹1,500 in groups₹1,800', '🛺 Travel20% · 1 expense₹450'])

    // Merchants: the dinner had none.
    const merchants = within(screen.getByRole('list', { name: 'Spending by merchant' })).getAllByRole('listitem')
    expect(merchants.map((m) => m.textContent)).toEqual(['Uber20% of your spending · 1 expense₹450', 'Toit13% of your spending · 1 expense₹300'])
    expect(region('Where you spend most')).toHaveTextContent('₹1,500 was spent without a merchant.')

    // The Goa trip: ₹3,000, half hers, all paid by her.
    expect(screen.getByTestId('groups-total')).toHaveTextContent('₹3,000')
    expect(screen.getByTestId('groups-share')).toHaveTextContent('₹1,500')
    expect(screen.getByTestId('groups-paid')).toHaveTextContent('₹3,000')
    expect(within(region('Groups')).getByRole('link', { name: 'Goa Trip' })).toHaveAttribute('href', `/app/groups/${GOA.id}`)

    // No balance given: no chart, a way to give one.
    expect(within(region('Money available')).getByText("Pocky doesn't know your balance")).toBeInTheDocument()
    expect(within(region('Money available')).getByRole('link', { name: 'Tell Pocky your balance' })).toHaveAttribute('href', '/app/budgets/setup')
  })

  it('switches between daily, weekly, monthly and your own dates, kept in the address', async () => {
    const user = userEvent.setup()
    renderApp('/app/insights', recorded())
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,250')

    await user.click(screen.getByRole('button', { name: 'Weekly' }))
    await waitFor(() => expect(search()).toBe('?view=weekly'))
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹5,150'))
    expect(region('Spending')).toHaveTextContent('By week')

    await user.click(screen.getByRole('button', { name: 'Monthly' }))
    await waitFor(() => expect(search()).toBe('?view=monthly'))
    expect(region('Spending')).toHaveTextContent('By month')
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹5,150'))

    // Her own dates: the last three days.
    await user.click(screen.getByRole('button', { name: 'Custom' }))
    const from = screen.getByLabelText('From')
    const to = screen.getByLabelText('To')
    await user.clear(from)
    await user.type(from, ago(1))
    await user.clear(to)
    await user.type(to, ago(3))
    await user.click(screen.getByRole('button', { name: 'Show' }))
    expect(screen.getByText('Pick a last day on or after the first.')).toBeInTheDocument()
    expect(to).toHaveAttribute('aria-invalid', 'true')
    await user.clear(from)
    await user.type(from, ago(3))
    await user.clear(to)
    await user.type(to, ago(1))
    await user.click(screen.getByRole('button', { name: 'Show' }))
    await waitFor(() => expect(search()).toBe(`?view=custom&from=${ago(3)}&to=${ago(1)}`))
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹1,950'))
    expect(region('Spending')).toHaveTextContent('By day')
  })

  it('moves the window earlier and back, never past today', async () => {
    const user = userEvent.setup()
    renderApp('/app/insights', recorded())
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,250')
    expect(screen.getByRole('button', { name: 'Later →' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '← Earlier' }))
    await waitFor(() => expect(search()).toBe(`?end=${ago(30)}`))
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹2,400'))
    // Her records start partway through the 30 days before those (the books): no comparison.
    expect(screen.getByTestId('report-change')).toHaveTextContent('No comparison with the period before: your records start on')
    await user.click(screen.getByRole('button', { name: 'Later →' }))
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹2,250'))
    expect(screen.getByRole('button', { name: 'Later →' })).toBeDisabled()
  })

  it('while the next period loads, the last report stays, dimmed, with its own dates', async () => {
    const user = userEvent.setup()
    const fake = recorded()
    renderApp('/app/insights', fake)
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,250')
    const release = fake.groups.holdNext('get_insights')
    await user.click(screen.getByRole('button', { name: 'Monthly' }))
    expect(screen.getByRole('button', { name: 'Monthly' })).toHaveAttribute('aria-pressed', 'true')
    // Still the last 30 days, by day: never those numbers under the new period's dates.
    expect(region('Spending')).toHaveTextContent('By day')
    expect(screen.getByTestId('report-total')).toHaveTextContent('₹2,250')
    expect(screen.getByTestId('report-total').closest('[aria-busy="true"]')).not.toBeNull()
    release()
    await waitFor(() => expect(screen.getByTestId('report-total')).toHaveTextContent('₹5,150'))
    expect(region('Spending')).toHaveTextContent('By month')
    expect(screen.getByTestId('report-total').closest('[aria-busy="true"]')).toBeNull()
  })

  it('opens on the period in the address', async () => {
    renderApp(`/app/insights?view=custom&from=${ago(45)}&to=${ago(45)}`, recorded())
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,400')
    expect(screen.getByRole('button', { name: 'Custom' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('From')).toHaveValue(ago(45))
  })

  it('says when there isn’t enough history, rather than comparing with nothing', async () => {
    const fake = meera()
    fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 30_000, date: today, category: 'food' })
    renderApp('/app/insights', fake)
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹300')
    expect(screen.getByTestId('report-change')).toHaveTextContent(/No comparison with the period before: your records start on/)
    expect(screen.getByTestId('report-average')).toHaveTextContent('₹300')
    expect(region('This month')).toHaveTextContent("so there's no full last month to compare with yet")
    expect(region("What's changed")).toHaveTextContent("Once you've recorded a full month")
    expect(region('Day of the week')).toHaveTextContent('This needs at least two of every day of the week')
    expect(region('Groups')).toHaveTextContent('No group spending in this period')
  })

  it('budgets used and savings, from the same figures as the Budgets page', async () => {
    const fake = recorded()
    fake.groups.money.seedSettings({ savings_target_paise: 500_000 })
    fake.groups.money.seedBalance(4_000_000, ago(10))
    fake.groups.money.seedBudget({ category: 'food', period: 'month', amount_paise: 400_000 })
    fake.groups.money.seedMove('reserve', 200_000, today)
    renderApp('/app/insights', fake)
    const budgets = await screen.findByRole('list', { name: 'Budget use' })
    expect(within(budgets).getByRole('progressbar', { name: '🍜 Food: budget used' })).toBeInTheDocument()
    expect(await screen.findByTestId('savings-now')).toHaveTextContent('₹2,000')
    expect(screen.getByTestId('savings-month')).toHaveTextContent('₹2,000')
    expect(region('Savings')).toHaveTextContent('of your ₹5,000 target')
    expect(region('Savings')).toHaveTextContent('₹3,000 to go this month.')
    // Her balance since she gave it: less the cab and the lunch (the dinner isn't in her books here).
    expect(await screen.findByTestId('balance-latest')).toHaveTextContent('₹39,250')
    expect(screen.getByTestId('balance-free')).toHaveTextContent('₹37,250')
  })

  it('a problem loading shows what went wrong, and trying again works', async () => {
    const user = userEvent.setup()
    const fake = recorded()
    fake.groups.failNext('get_insights', { code: 'XX000', message: 'boom' })
    renderApp('/app/insights', fake)
    expect(await screen.findByText("We couldn't work out your insights. Please try again.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByTestId('report-total')).toHaveTextContent('₹2,250')
  })
})
