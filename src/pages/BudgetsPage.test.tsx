import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow } from '../../tests/support/fake-groups'
import { addMonths, budgetMonth } from '../../tests/support/fake-money'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { localDateInput } from '../lib/expenses'
import { formatDay } from '../lib/moneyPlan'

/* Budgets, savings and safe to spend (Phase 9B): your starting point, budgets and their alerts,
   savings set aside (an amount or a percentage), bills until they're paid, and safe to spend worked
   out from all of them, with money expected in shown but never counted. */

const today = localDateInput()
const location = () => screen.getByTestId('location').textContent
const region = (name: string) => screen.getByRole('region', { name })
const toast = () => screen.getAllByRole('status').find((s) => s.getAttribute('aria-live') === 'polite')!
const safeToSpend = () => screen.getByTestId('safe-to-spend')

function hari() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🦊', onboarding_completed: true }) })
}

/** Hari, set up: ₹30,000 as of today, ₹50,000 a month, saving 20% of it towards a ₹10,000 target. */
function setUp() {
  const fake = hari()
  fake.groups.money.seedSettings({ monthly_income_paise: 5_000_000, savings_target_paise: 1_000_000, reserve_kind: 'percent', reserve_percent: 20 })
  fake.groups.money.seedBalance(3_000_000, today)
  return fake
}

beforeEach(() => {
  stubAuthSettings()
})

describe('Your starting point', () => {
  it('asks for what you have, then works out what’s safe to spend', async () => {
    const user = userEvent.setup()
    const fake = hari()
    renderApp('/app/budgets', fake)
    const start = await screen.findByRole('region', { name: 'Safe to spend' })
    expect(within(start).getByText('Start with what you have')).toBeInTheDocument()
    await user.click(within(start).getByRole('link', { name: 'Set up' }))
    await waitFor(() => expect(location()).toBe('/app/budgets/setup'))

    await user.type(await screen.findByLabelText('What you have now'), '30,000')
    await user.click(screen.getByRole('radio', { name: 'A % of my income' }))
    await user.type(screen.getByLabelText('Percentage of your income'), '20')
    await user.type(screen.getByLabelText('Monthly savings target'), '10000')
    // A percentage needs an income to be a percentage of.
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(screen.getByText('Add your monthly income to set aside a percentage of it.')).toBeInTheDocument()
    expect(fake.groups.money.settings).toBeNull()

    await user.type(screen.getByLabelText('Monthly income (optional)'), '50000')
    expect(screen.getByText("That's ₹10,000 a month.")).toBeInTheDocument()
    await user.selectOptions(screen.getByLabelText('Your month starts on day'), '1')
    await user.type(screen.getByLabelText('Warn me when safe to spend falls below (optional)'), '2000')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(location()).toBe('/app/budgets'))
    expect(toast()).toHaveTextContent('All set: here’s what’s safe to spend')
    expect(fake.groups.money.checkins).toMatchObject([{ balance_paise: 3_000_000, as_of: today }])
    expect(fake.groups.money.settings).toMatchObject({
      version: 1,
      monthly_income_paise: 5_000_000,
      savings_target_paise: 1_000_000,
      reserve_kind: 'percent',
      reserve_percent: 20,
      reserve_amount_paise: null,
      alert_below_paise: 200_000,
      month_start_day: 1,
    })
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹30,000'))
    // The plan is shown with savings, and nothing is set aside until you do it.
    expect(region('Savings')).toHaveTextContent('Your plan: set aside 20% of your income (₹10,000 a month).')
    expect(screen.getByTestId('savings-reserved')).toHaveTextContent('₹0')
  })

  it('changes settings later without asking for the balance again, and refuses a stale edit', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    renderApp('/app/budgets/setup', fake)
    expect(await screen.findByText(/available now: from the ₹30,000 you told Pocky/)).toBeInTheDocument()
    expect(screen.queryByLabelText('What you have now')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Percentage of your income')).toHaveValue('20')

    // Meanwhile, on another device…
    fake.groups.money.seedSettings({ monthly_income_paise: 5_000_000, savings_target_paise: 0 })
    fake.groups.money.settings!.version = 2
    await user.click(screen.getByRole('radio', { name: 'A fixed amount' }))
    await user.type(screen.getByLabelText('Amount each month'), '8000')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/Your settings were changed since you opened them/)).toBeInTheDocument()
    expect(location()).toBe('/app/budgets/setup')
  })
})

describe('Safe to spend', () => {
  it('is the available balance less savings, dues and upcoming bills; money expected in is shown, not counted', async () => {
    const fake = setUp()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip', my_balance_paise: 60_000 }))
    fake.groups.seed(makeGroupRow({ name: 'Flat', my_balance_paise: -25_000 }))
    fake.groups.money.seedMove('reserve', 500_000, today)
    fake.groups.money.seedBill({ name: 'Rent', amount_paise: 1_500_000, first_due: today, category: 'rent' })
    fake.groups.seedPersonalExpense({ title: 'Dinner', amountPaise: 90_000, category: 'food', date: today })
    renderApp('/app/budgets', fake)

    // ₹30,000 − ₹900 = ₹29,100 available; − ₹5,000 savings − ₹250 owed − ₹15,000 rent = ₹8,850.
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹8,850'))
    const how = screen.getByLabelText('How safe to spend is worked out')
    expect(how).toHaveTextContent('Available balance · What you have now₹29,100')
    expect(how).toHaveTextContent('− Savings reserved · Set aside, still in your balance₹5,000')
    expect(how).toHaveTextContent('− Dues you owe · In your groups₹250')
    expect(how).toHaveTextContent(`− Upcoming bills · Due by ${formatDay(budgetMonth(today, 1).endsOn, today)}₹15,000`)
    expect(how).toHaveTextContent('= Safe to spend₹8,850')
    expect(screen.getByTestId('expected-in')).toHaveTextContent("Expected inWhat others owe you in your groups. Not counted until it's paid to you.₹600")
    const balance = screen.getByLabelText('Your available balance')
    expect(balance).toHaveTextContent(`Your balance on ${formatDay(today, today)}₹30,000`)
    expect(balance).toHaveTextContent('Your personal expenses, since-₹900')
    expect(balance).toHaveTextContent('Available balance₹29,100')
  })

  it('warns when safe to spend falls below the amount you chose', async () => {
    const fake = setUp()
    fake.groups.money.seedSettings({ ...fake.groups.money.settings!, alert_below_paise: 4_000_000 })
    renderApp('/app/budgets', fake)
    const alerts = await screen.findByRole('list', { name: 'Alerts' })
    expect(alerts).toHaveTextContent('Safe to spend is below ₹40,000')
    expect(alerts).toHaveTextContent('₹30,000 left after savings, dues and bills.')
  })

  it('updates the balance: the newest one you give is where it starts from', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    renderApp('/app/budgets', fake)
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹30,000'))
    await user.click(screen.getByRole('button', { name: 'Update balance' }))
    const dialog = screen.getByRole('dialog', { name: 'Update your balance' })
    await user.click(within(dialog).getByRole('button', { name: 'Save balance' }))
    expect(within(dialog).getByText('Enter your balance.')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Balance'), '72000')
    await user.click(within(dialog).getByRole('button', { name: 'Save balance' }))
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹72,000'))
    expect(toast()).toHaveTextContent(`Balance saved: ₹72,000 on ${formatDay(today)}`)
    expect(fake.groups.money.checkins.map((c) => c.balance_paise)).toEqual([3_000_000, 7_200_000])
    expect(screen.getByRole('list', { name: 'Balances you told Pocky' })).toHaveTextContent('₹72,000')
  })
})

describe('Budgets', () => {
  it('adds a category budget, warns at 80%, flags it used up at 100%, and refuses a second one for the same month', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    fake.groups.seedPersonalExpense({ title: 'Groceries run', amountPaise: 150_000, category: 'groceries', date: today })
    fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 340_000, category: 'food', date: today })
    renderApp('/app/budgets', fake)
    const budgets = await screen.findByRole('region', { name: 'Budgets' })
    expect(within(budgets).getByText('No budgets yet')).toBeInTheDocument()

    await user.click(within(budgets).getByRole('button', { name: 'Add budget' }))
    let dialog = screen.getByRole('dialog', { name: 'New budget' })
    await user.selectOptions(within(dialog).getByLabelText('For'), 'food')
    await user.type(within(dialog).getByLabelText('Budget'), '4000')
    expect(within(dialog).getByRole('radio', { name: 'Every month' })).toBeChecked()
    await user.click(within(dialog).getByRole('button', { name: 'Add budget' }))
    await waitFor(() => expect(toast()).toHaveTextContent('🍜 Food budget added: ₹4,000'))

    const item = await within(budgets).findByRole('listitem')
    expect(item).toHaveTextContent('🍜 FoodThis month')
    expect(item).toHaveTextContent('₹3,400 of ₹4,000')
    expect(item).toHaveTextContent('₹600 left')
    expect(within(item).getByRole('progressbar', { name: '🍜 Food: budget used' })).toHaveAttribute('aria-valuenow', '85')
    expect(screen.getByRole('list', { name: 'Alerts' })).toHaveTextContent('🍜 Food: 85% of the budget used₹600 left of ₹4,000 this month.')
    expect(fake.groups.money.budgets).toMatchObject([{ category: 'food', period: 'month', amount_paise: 400_000, starts_on: null, ends_on: null, name: null }])

    // One Food budget a month.
    await user.click(within(budgets).getByRole('button', { name: 'Add budget' }))
    dialog = screen.getByRole('dialog', { name: 'New budget' })
    await user.selectOptions(within(dialog).getByLabelText('For'), 'food')
    await user.type(within(dialog).getByLabelText('Budget'), '5000')
    await user.click(within(dialog).getByRole('button', { name: 'Add budget' }))
    expect(await within(dialog).findByText('You already have a Food budget for each month.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    // Lowering it to ₹3,000 uses it up.
    await user.click(within(budgets).getByRole('button', { name: 'Change the 🍜 Food budget' }))
    dialog = screen.getByRole('dialog', { name: 'Change budget' })
    await user.clear(within(dialog).getByLabelText('Budget'))
    await user.type(within(dialog).getByLabelText('Budget'), '3000')
    await user.click(within(dialog).getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(within(budgets).getByRole('listitem')).toHaveTextContent('₹400 over'))
    expect(screen.getByRole('list', { name: 'Alerts' })).toHaveTextContent('🍜 Food: budget used up₹3,400 of ₹3,000 this month (₹400 over).')
  })

  it('has budgets for everything, for a week, and for dates of your own', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 50_000, category: 'food', date: today })
    renderApp('/app/budgets', fake)
    const budgets = await screen.findByRole('region', { name: 'Budgets' })

    await user.click(within(budgets).getByRole('button', { name: 'Add budget' }))
    let dialog = screen.getByRole('dialog', { name: 'New budget' })
    await user.type(within(dialog).getByLabelText('Budget'), '20000')
    await user.click(within(dialog).getByRole('button', { name: 'Add budget' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Overall budget added: ₹20,000'))

    await user.click(within(budgets).getByRole('button', { name: 'Add budget' }))
    dialog = screen.getByRole('dialog', { name: 'New budget' })
    await user.selectOptions(within(dialog).getByLabelText('For'), 'travel')
    await user.type(within(dialog).getByLabelText('Budget'), '5000')
    await user.click(within(dialog).getByRole('radio', { name: 'Dates I choose' }))
    const from = addMonths(today, 1)
    const to = addMonths(today, 1).slice(0, 8) + '28'
    await user.clear(within(dialog).getByLabelText('From'))
    await user.type(within(dialog).getByLabelText('From'), to)
    await user.clear(within(dialog).getByLabelText('To'))
    await user.type(within(dialog).getByLabelText('To'), from.slice(0, 8) + '01')
    await user.type(within(dialog).getByLabelText('Name (optional)'), 'Goa trip')
    await user.click(within(dialog).getByRole('button', { name: 'Add budget' }))
    expect(within(dialog).getByText('Pick a last day on or after the first.')).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('From'))
    await user.type(within(dialog).getByLabelText('From'), from.slice(0, 8) + '01')
    await user.clear(within(dialog).getByLabelText('To'))
    await user.type(within(dialog).getByLabelText('To'), to)
    await user.click(within(dialog).getByRole('button', { name: 'Add budget' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Goa trip budget added: ₹5,000'))

    const items = await within(budgets).findAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('EverythingThis month')
    expect(items[0]).toHaveTextContent('₹500 of ₹20,000')
    expect(items[1]).toHaveTextContent('Goa trip🛺 Travel')
    expect(items[1]).toHaveTextContent('Not started')
    expect(fake.groups.money.budgets[1]).toMatchObject({ category: 'travel', period: 'custom', name: 'Goa trip', starts_on: from.slice(0, 8) + '01', ends_on: to })

    // Deleting asks first, and leaves the spending alone.
    await user.click(within(items[1]!).getByRole('button', { name: 'Delete the Goa trip budget' }))
    const confirm = screen.getByRole('dialog', { name: 'Delete the Goa trip budget?' })
    await user.click(within(confirm).getByRole('button', { name: 'Delete budget' }))
    await waitFor(() => expect(within(budgets).getAllByRole('listitem')).toHaveLength(1))
    expect(fake.groups.personalExpenses).toHaveLength(1)
  })
})

describe('Savings', () => {
  it('sets aside this month’s amount (20% of income), shows progress, and takes it off safe to spend', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    renderApp('/app/budgets', fake)
    const savings = await screen.findByRole('region', { name: 'Savings' })
    expect(within(savings).getByTestId('savings-progress')).toHaveTextContent('₹0 of your ₹10,000 target')

    await user.click(within(savings).getByRole('button', { name: 'Set aside ₹10,000' }))
    const dialog = screen.getByRole('dialog', { name: 'Set money aside' })
    expect(within(dialog).getByLabelText('Amount')).toHaveValue('10000')
    await user.click(within(dialog).getByRole('button', { name: 'Set aside' }))
    await waitFor(() => expect(toast()).toHaveTextContent('🐷 ₹10,000 set aside'))

    await waitFor(() => expect(within(savings).getByTestId('savings-reserved')).toHaveTextContent('₹10,000'))
    expect(within(savings).getByTestId('savings-progress')).toHaveTextContent('₹10,000 of your ₹10,000 target')
    expect(within(savings).getByRole('progressbar', { name: 'Progress to your savings target' })).toHaveAttribute('aria-valuenow', '100')
    expect(within(savings).getByText('🎉 Target reached this month.')).toBeInTheDocument()
    expect(within(savings).queryByRole('button', { name: /^Set aside ₹/ })).not.toBeInTheDocument()
    expect(safeToSpend()).toHaveTextContent('₹20,000')
  })

  it('sets aside a percentage of your income, uses some, moves some out, and undoes', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    renderApp('/app/budgets', fake)
    const savings = await screen.findByRole('region', { name: 'Savings' })

    await user.click(within(savings).getByRole('button', { name: '🐷 Set aside…' }))
    let dialog = screen.getByRole('dialog', { name: 'Set money aside' })
    await user.click(within(dialog).getByRole('radio', { name: 'A % of my income' }))
    await user.type(within(dialog).getByLabelText('Percentage of your monthly income'), '10')
    expect(within(dialog).getByText('10% of ₹50,000 is ₹5,000.')).toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('Note (optional)'), 'Emergency fund')
    await user.click(within(dialog).getByRole('button', { name: 'Set aside' }))
    await waitFor(() => expect(within(savings).getByTestId('savings-reserved')).toHaveTextContent('₹5,000'))
    expect(fake.groups.money.moves).toMatchObject([{ kind: 'reserve', amount_paise: 500_000, note: 'Emergency fund' }])
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹25,000'))

    // You can't use more than you have set aside.
    await user.click(within(savings).getByRole('button', { name: 'Use savings' }))
    dialog = screen.getByRole('dialog', { name: 'Use some savings' })
    await user.type(within(dialog).getByLabelText('Amount'), '6000')
    await user.click(within(dialog).getByRole('button', { name: 'Use it' }))
    expect(within(dialog).getByText('You have ₹5,000 set aside.', { selector: '.text-badi' })).toBeInTheDocument()
    await user.clear(within(dialog).getByLabelText('Amount'))
    await user.type(within(dialog).getByLabelText('Amount'), '1000')
    await user.click(within(dialog).getByRole('button', { name: 'Use it' }))
    await waitFor(() => expect(within(savings).getByTestId('savings-reserved')).toHaveTextContent('₹4,000'))
    // Used savings are spending money again.
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹26,000'))

    // Moved to a savings account: out of the balance and the savings together.
    await user.click(within(savings).getByRole('button', { name: 'Moved out' }))
    dialog = screen.getByRole('dialog', { name: 'Move savings out' })
    await user.type(within(dialog).getByLabelText('Amount'), '4000')
    await user.click(within(dialog).getByRole('button', { name: 'Move out' }))
    await waitFor(() => expect(within(savings).getByTestId('savings-reserved')).toHaveTextContent('₹0'))
    expect(safeToSpend()).toHaveTextContent('₹26,000')
    expect(screen.getByLabelText('How safe to spend is worked out')).toHaveTextContent('Available balance · What you have now₹26,000')

    // Undoing what you set aside, once it's been used or moved out, would leave less than nothing.
    const history = within(savings).getByRole('list', { name: 'Savings history' })
    expect(within(history).getAllByRole('listitem')).toHaveLength(3)
    await user.click(within(history).getByRole('button', { name: new RegExp(`^Undo: Set aside, ₹5,000`) }))
    await user.click(within(screen.getByRole('dialog', { name: 'Undo this?' })).getByRole('button', { name: 'Undo' }))
    expect(await screen.findByText("You've used or moved out some of this since, so it can't be undone.")).toBeInTheDocument()
    await user.click(within(screen.getByRole('dialog', { name: 'Undo this?' })).getByRole('button', { name: 'Cancel' }))
    await user.click(within(history).getByRole('button', { name: /^Undo: Moved to savings account, ₹4,000/ }))
    await user.click(within(screen.getByRole('dialog', { name: 'Undo this?' })).getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(within(savings).getByTestId('savings-reserved')).toHaveTextContent('₹4,000'))
  })
})

describe('Upcoming bills', () => {
  it('counts a bill until it’s paid; paying it records the expense, so it’s counted once', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    renderApp('/app/budgets', fake)
    const bills = await screen.findByRole('region', { name: 'Upcoming bills' })
    expect(within(bills).getByText('No bills yet')).toBeInTheDocument()

    await user.click(within(bills).getByRole('button', { name: 'Add bill' }))
    const dialog = screen.getByRole('dialog', { name: 'New bill' })
    await user.type(within(dialog).getByLabelText('Name'), 'Rent')
    await user.type(within(dialog).getByLabelText('Amount'), '15000')
    await user.selectOptions(within(dialog).getByLabelText('Category'), 'rent')
    expect(within(dialog).getByLabelText('How often')).toHaveValue('monthly')
    expect(within(dialog).getByLabelText('Next due')).toHaveValue(today)
    await user.click(within(dialog).getByRole('button', { name: 'Add bill' }))
    await waitFor(() => expect(toast()).toHaveTextContent(`Rent added: ₹15,000, next due ${formatDay(today)}`))

    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹15,000'))
    const item = within(bills).getByRole('listitem')
    expect(item).toHaveTextContent(`Rent₹15,000 · every monthNext due ${formatDay(today, today)}`)

    await user.click(within(bills).getByRole('button', { name: 'Mark Rent paid' }))
    const pay = screen.getByRole('dialog', { name: 'Mark Rent paid' })
    expect(within(pay).getByLabelText('Amount paid')).toHaveValue('15000')
    expect(within(pay).getByRole('checkbox')).toBeChecked()
    await user.click(within(pay).getByRole('button', { name: 'Mark paid' }))
    expect(within(pay).getByText('Pick how you paid.')).toBeInTheDocument()
    await user.click(within(within(pay).getByRole('group', { name: 'How did you pay?' })).getByRole('radio', { name: 'Net banking' }))
    await user.click(within(pay).getByRole('button', { name: 'Mark paid' }))

    const next = addMonths(today, 1)
    await waitFor(() => expect(toast()).toHaveTextContent(`Rent marked paid and added to your expenses. Next due ${formatDay(next)}.`))
    expect(fake.groups.personalExpenses).toMatchObject([{ title: 'Rent', category: 'rent', amount_paise: 1_500_000, payment_method: 'net_banking', expense_date: today }])
    expect(fake.groups.money.payments).toMatchObject([{ due_on: today, paid_on: today, amount_paise: 1_500_000 }])
    // Out of the balance now, and not an upcoming bill: still ₹15,000 safe to spend, counted once.
    await waitFor(() => expect(within(bills).getByRole('listitem')).toHaveTextContent(`Next due ${formatDay(next, today)}`))
    expect(safeToSpend()).toHaveTextContent('₹15,000')
    expect(screen.getByLabelText('How safe to spend is worked out')).toHaveTextContent('Available balance · What you have now₹15,000')
    expect(screen.getByLabelText('How safe to spend is worked out')).toHaveTextContent(/Upcoming bills · Due by .*₹0/)
  })

  it('marks a bill paid without recording an expense, and deletes one after asking', async () => {
    const user = userEvent.setup()
    const fake = setUp()
    fake.groups.money.seedBill({ name: 'Phone', amount_paise: 59_900, first_due: today, frequency: 'once', category: 'bills' })
    renderApp('/app/budgets', fake)
    const bills = await screen.findByRole('region', { name: 'Upcoming bills' })
    await waitFor(() => expect(safeToSpend()).toHaveTextContent('₹29,401'))
    await user.click(within(bills).getByRole('button', { name: 'Mark Phone paid' }))
    const pay = screen.getByRole('dialog', { name: 'Mark Phone paid' })
    await user.click(within(pay).getByRole('checkbox'))
    expect(within(pay).queryByRole('group', { name: 'How did you pay?' })).not.toBeInTheDocument()
    await user.click(within(pay).getByRole('button', { name: 'Mark paid' }))
    await waitFor(() => expect(toast()).toHaveTextContent('Phone marked paid.'))
    expect(fake.groups.personalExpenses).toHaveLength(0)
    await waitFor(() => expect(within(bills).getByRole('listitem')).toHaveTextContent('Paid'))
    expect(within(bills).queryByRole('button', { name: 'Mark Phone paid' })).not.toBeInTheDocument()
    expect(safeToSpend()).toHaveTextContent('₹30,000')

    await user.click(within(bills).getByRole('button', { name: 'Delete Phone' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Delete Phone?' })).getByRole('button', { name: 'Delete bill' }))
    await waitFor(() => expect(within(bills).getByText('No bills yet')).toBeInTheDocument())
  })

  it('flags an overdue bill', async () => {
    const fake = setUp()
    fake.groups.money.seedBill({ name: 'Internet', amount_paise: 99_900, first_due: addMonths(today, -1) })
    renderApp('/app/budgets', fake)
    const bills = await screen.findByRole('region', { name: 'Upcoming bills' })
    await waitFor(() => expect(within(bills).getByRole('listitem')).toHaveTextContent(/Overdue: due/))
  })
})
