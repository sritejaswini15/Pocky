import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { CHAI_POINT } from '../../tests/support/fake-receipts'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

/* Personal expense management (Phase 9A): categories and suggestions, learning from corrections,
   categories of your own, the history and its filters, versions, receipts, and keeping personal
   spending apart from group money. */

const location = () => screen.getByTestId('location').textContent
const region = (name: string) => screen.getByRole('region', { name })
const categoryGroup = () => screen.getByRole('group', { name: 'Category' })
const methodGroup = () => screen.getByRole('group', { name: 'How did you pay?' })
const category = (name: string) => within(categoryGroup()).getByRole('radio', { name })
const method = (name: string) => within(methodGroup()).getByRole('radio', { name })
const toast = () => screen.getAllByRole('status').find((s) => s.getAttribute('aria-live') === 'polite')!

function hari() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', avatar_emoji: '🦊', onboarding_completed: true }) })
}

beforeEach(() => {
  stubAuthSettings()
})

describe('Adding a personal expense', () => {
  it('suggests a category from the merchant, and remembers a different pick as your rule', async () => {
    const user = userEvent.setup()
    const fake = hari()
    fake.groups.seedPersonalExpense({ title: 'Auto', amountPaise: 8000, category: 'travel', paymentMethod: 'cash' })
    renderApp('/app/expenses/personal/new', fake)
    await user.type(await screen.findByLabelText('What was it for?'), 'Coffee')
    // How you paid last time, to start with.
    expect(method('Cash')).toBeChecked()

    await user.type(screen.getByLabelText(/^Merchant/), 'Starbucks')
    await waitFor(() => expect(category('Food')).toBeChecked())
    expect(screen.getByTestId('category-hint')).toHaveTextContent('✨ “starbucks” is usually Food')

    // Hari goes there for the music: a correction.
    await user.click(category('Entertainment'))
    expect(screen.getByTestId('category-hint')).toHaveTextContent("✨ We'll remember Entertainment for Starbucks.")
    await user.type(screen.getByLabelText('Amount'), '320')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(toast()).toHaveTextContent("🎬 Coffee added (₹320). We'll suggest 🎬 Entertainment for Starbucks from now on.")
    expect(fake.groups.personalExpenses.at(-1)).toMatchObject({ title: 'Coffee', category: 'entertainment', merchant: 'Starbucks', payment_method: 'cash', version: 1 })
    expect(fake.groups.personal.rules).toMatchObject([{ merchant: 'Starbucks', category: 'entertainment', origin: 'learned' }])

    // Next time, the rule comes first.
    await user.click(screen.getAllByRole('link', { name: /Personal expense/ })[0]!)
    await user.type(await screen.findByLabelText(/^Merchant/), 'starbucks')
    await waitFor(() => expect(category('Entertainment')).toBeChecked())
    expect(screen.getByTestId('category-hint')).toHaveTextContent('✨ Your rule for “Starbucks”')
  })

  it('leaves a category you picked yourself alone while you type', async () => {
    const user = userEvent.setup()
    const fake = hari()
    renderApp('/app/expenses/personal/new', fake)
    await user.click(await screen.findByRole('radio', { name: 'Shopping' }))
    await user.type(screen.getByLabelText(/^Merchant/), 'Swiggy')
    await waitFor(() => expect(fake.groups.calls.some((c) => c.fn === 'suggest_personal_category')).toBe(true))
    expect(category('Shopping')).toBeChecked()
    expect(screen.getByTestId('category-hint')).toHaveTextContent("We'll remember Shopping for Swiggy.")
  })

  it('adds a category of your own from the form, and checks its name', async () => {
    const user = userEvent.setup()
    const fake = hari()
    renderApp('/app/expenses/personal/new', fake)
    await user.click(await screen.findByRole('button', { name: 'New category' }))
    const dialog = screen.getByRole('dialog', { name: 'New category' })
    await user.type(within(dialog).getByLabelText('Name'), 'food')
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    expect(within(dialog).getByText('“Food” is already a category.')).toBeInTheDocument()

    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'Pet care')
    await user.click(within(dialog).getByRole('radio', { name: 'Emoji 🎁' }))
    await user.click(within(dialog).getByRole('button', { name: 'Add category' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(category('Pet care')).toBeChecked()
    const [pets] = fake.groups.personal.categories
    expect(pets).toMatchObject({ name: 'Pet care', emoji: '🎁' })

    await user.type(screen.getByLabelText('What was it for?'), 'Vet')
    await user.type(screen.getByLabelText('Amount'), '900')
    await user.click(method('UPI'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(fake.groups.personalExpenses).toMatchObject([{ title: 'Vet', category: pets!.id }])
    const list = await screen.findByRole('region', { name: 'Your personal expenses' })
    expect(within(list).getByRole('link', { name: 'Edit Vet' })).toHaveTextContent(/Pet care · UPI/)
  })

  it('warns when a group expense you paid looks like the same payment', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const me = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', role: 'admin' })
    const rahul = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul' })
    const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [me, rahul] })
    fake.groups.seedExpense(g.id, { title: 'Dinner', totalPaise: 90000, paidBy: me.member_id, date: '2026-12-05', shares: [[me.member_id, 45000], [rahul.member_id, 45000]] })
    renderApp('/app/expenses/personal/new', fake)
    const date = await screen.findByLabelText('Date')
    await user.clear(date)
    await user.type(date, '2026-12-06')
    await user.type(screen.getByLabelText('Amount'), '900')
    expect(await screen.findByText(/You paid ₹900 for “Dinner” in Goa Trip on 5 Dec 2026/)).toHaveTextContent(/it will count twice/)
    await user.clear(screen.getByLabelText('Amount'))
    await user.type(screen.getByLabelText('Amount'), '450')
    expect(screen.queryByText(/You paid ₹/)).toBeNull()
  })
})

describe('Your expense history', () => {
  function seeded() {
    const fake = hari()
    const pets = fake.groups.personal.seedCategory('Pet care', '🐶')
    fake.groups.seedPersonalExpense({ title: 'Groceries', amountPaise: 120000, date: '2026-12-01', category: 'groceries', merchant: 'DMart', paymentMethod: 'debit_card' })
    fake.groups.seedPersonalExpense({ title: 'Swiggy dinner', amountPaise: 45000, date: '2026-12-03', category: 'food', merchant: 'Swiggy', paymentMethod: 'upi' })
    fake.groups.seedPersonalExpense({ title: 'Vet', amountPaise: 90000, date: '2026-12-05', category: pets.id, merchant: "Dr. Rao's Clinic", paymentMethod: 'cash' })
    fake.groups.seedPersonalExpense({ title: 'Old lunch', amountPaise: 25000, date: '2026-12-02', category: 'food', paymentMethod: null })
    return { fake, pets }
  }
  const list = () => screen.getByRole('list', { name: 'Personal expenses' })
  const titles = () => within(list()).getAllByRole('link').map((a) => a.getAttribute('aria-label')!.replace(/^Edit /, ''))

  it('lists them newest first with date, category, merchant and how you paid, and filters them', async () => {
    const user = userEvent.setup()
    const { fake, pets } = seeded()
    renderApp('/app/expenses', fake)
    await screen.findByRole('search', { name: 'Filter your expenses' })
    const rows = titles
    expect(rows()).toEqual(['Vet', 'Swiggy dinner', 'Old lunch', 'Groceries'])
    expect(within(list()).getByRole('link', { name: 'Edit Vet' })).toHaveTextContent("5 Dec 2026 · Pet care · Dr. Rao's Clinic · Cash₹900")
    expect(within(list()).getByRole('link', { name: 'Edit Old lunch' })).toHaveTextContent('2 Dec 2026 · Food · Not recorded')
    expect(region('Your personal expenses')).toHaveTextContent('4 expenses, ₹2,800 in all.')

    const filters = screen.getByRole('search', { name: 'Filter your expenses' })
    await user.selectOptions(within(filters).getByLabelText('Order'), 'oldest')
    expect(rows()).toEqual(['Groceries', 'Old lunch', 'Swiggy dinner', 'Vet'])

    await user.selectOptions(within(filters).getByLabelText('Category'), 'food')
    expect(rows()).toEqual(['Old lunch', 'Swiggy dinner'])
    expect(region('Your personal expenses')).toHaveTextContent('2 of 4 expenses match, ₹700 in all.')
    await user.selectOptions(within(filters).getByLabelText('Paid by'), 'upi')
    expect(rows()).toEqual(['Swiggy dinner'])
    await user.click(within(filters).getByRole('button', { name: 'Clear filters (2)' }))
    // The order isn't a filter: it stays.
    expect(rows()).toEqual(['Groceries', 'Old lunch', 'Swiggy dinner', 'Vet'])

    await user.type(within(filters).getByLabelText('Merchant'), 'raos')
    expect(rows()).toEqual(['Vet'])
    await user.clear(within(filters).getByLabelText('Merchant'))
    await user.selectOptions(within(filters).getByLabelText('Category'), pets.id)
    expect(rows()).toEqual(['Vet'])
    await user.selectOptions(within(filters).getByLabelText('Category'), 'all')

    await user.type(within(filters).getByLabelText('Lowest amount (₹)'), '400')
    await user.type(within(filters).getByLabelText('Highest amount (₹)'), '1000')
    expect(rows()).toEqual(['Swiggy dinner', 'Vet'])
    await user.clear(within(filters).getByLabelText('Highest amount (₹)'))
    await user.type(within(filters).getByLabelText('Highest amount (₹)'), '100')
    expect(filters).toHaveTextContent("The lowest amount is more than the highest. The amount range isn't applied.")
    expect(rows()).toHaveLength(4)
    await user.clear(within(filters).getByLabelText('Highest amount (₹)'))
    await user.clear(within(filters).getByLabelText('Lowest amount (₹)'))

    await user.type(within(filters).getByLabelText('From'), '2026-12-02')
    await user.type(within(filters).getByLabelText('To'), '2026-12-03')
    expect(rows()).toEqual(['Old lunch', 'Swiggy dinner'])
    await user.selectOptions(within(filters).getByLabelText('Paid by'), 'credit_card')
    expect(region('Your personal expenses')).toHaveTextContent('No expenses match these filters.')
  })

  it('reads its filters from the address, so they can be linked to', async () => {
    const { fake } = seeded()
    renderApp('/app/expenses?category=food&sort=oldest&min=300', fake)
    await screen.findByRole('search', { name: 'Filter your expenses' })
    expect(titles()).toEqual(['Swiggy dinner'])
    expect(screen.getByLabelText('Category')).toHaveValue('food')
    expect(screen.getByLabelText('Order')).toHaveValue('oldest')
  })
})

describe('Editing a personal expense', () => {
  it('makes a new version each time; the history shows every one and what changed', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const coffee = fake.groups.seedPersonalExpense({ title: 'Coffee', amountPaise: 32000, category: 'food', merchant: 'Starbucks', paymentMethod: 'upi', date: '2026-12-04' })
    renderApp(`/app/expenses/personal/${coffee.id}/edit`, fake)
    const history = await screen.findByRole('region', { name: 'History' })
    expect(await within(history).findByText('Version 1 (current)')).toBeInTheDocument()
    expect(category('Food')).toBeChecked()

    const amount = screen.getByLabelText('Amount')
    await user.clear(amount)
    await user.type(amount, '360')
    await user.click(method('Credit card'))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(fake.groups.personalExpenses[0]).toMatchObject({ version: 2, amount_paise: 36000, payment_method: 'credit_card' })
    // Not a correction of the category: nothing learned.
    expect(fake.groups.personal.rules).toEqual([])
    expect(fake.groups.personalEntries.map((e) => [e.kind, e.postings[0]!.amount_paise])).toEqual([
      ['expense', 32000],
      ['reversal', -32000],
      ['expense', 36000],
    ])

    await user.click(await screen.findByRole('link', { name: 'Edit Coffee' }))
    const versions = await within(await screen.findByRole('region', { name: 'History' })).findByRole('list', { name: 'Versions' })
    const items = within(versions).getAllByRole('listitem').filter((li) => li.hasAttribute('data-version'))
    expect(items[0]).toHaveTextContent('Version 2 (current)')
    expect(items[0]).toHaveTextContent('Amount: ₹320 → ₹360')
    expect(items[0]).toHaveTextContent('Paid by: UPI → Credit card')
    expect(items[1]).toHaveTextContent('Version 1Added')
    expect(items[1]).toHaveTextContent('Coffee · ₹320 · 4 Dec 2026 · 🍜 Food · Starbucks · UPI')
  })

  it('refuses an edit made from a version that is no longer the latest', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const coffee = fake.groups.seedPersonalExpense({ title: 'Coffee', amountPaise: 32000, category: 'food' })
    renderApp(`/app/expenses/personal/${coffee.id}/edit`, fake)
    const amount = await screen.findByLabelText('Amount')
    // Changed on another device meanwhile.
    coffee.version = 2
    await user.clear(amount)
    await user.type(amount, '360')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/This expense was changed since you opened it/)).toBeInTheDocument()
    expect(location()).toBe(`/app/expenses/personal/${coffee.id}/edit`)
    expect(coffee.amount_paise).toBe(32000)
  })
})

describe('Receipts and personal expenses', () => {
  it('records a confirmed receipt as a personal expense, attached to it, and then it can’t be split', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const r = fake.receipts.seed({ status: 'confirmed', confirmed_at: '2026-12-07T10:00:00Z' }, { bill: CHAI_POINT })
    renderApp(`/app/receipts/${r.id}`, fake)
    const personal = await screen.findByRole('region', { name: 'Paid for yourself?' })
    await user.click(within(personal).getByRole('link', { name: /Record as a personal expense/ }))

    expect(await screen.findByLabelText('What was it for?')).toHaveValue('Chai Point')
    expect(screen.getByLabelText(/^Merchant/)).toHaveValue('Chai Point')
    expect(screen.getByLabelText('Amount')).toHaveValue('115')
    expect(screen.getByLabelText('Date')).toHaveValue('2026-12-07')
    expect(method('UPI')).toBeChecked()
    expect(screen.getByTestId('attached-receipt')).toHaveTextContent('Chai Point')

    await user.click(category('Food'))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    const [expense] = fake.groups.personalExpenses
    expect(expense).toMatchObject({ title: 'Chai Point', amount_paise: 11500, receipt_id: r.id })
    expect(r.personal_expense_id).toBe(expense!.id)
    expect(within(await screen.findByRole('list', { name: 'Personal expenses' })).getByRole('link', { name: 'Edit Chai Point' })).toHaveTextContent('(has a receipt)')

    renderApp(`/app/receipts/${r.id}`, fake)
    const pages = await screen.findAllByRole('region', { name: 'Paid for yourself?' })
    expect(within(pages.at(-1)!).getByTestId('receipt-personal-expense')).toHaveTextContent('Attached to one of your personal expenses.')
    expect(screen.getAllByRole('region', { name: 'Split it by item' }).at(-1)).toHaveTextContent('attached to one of your personal expenses, so it can’t be split in a group too')
  })

  it('without a receipt to start from, asks for none; a receipt that isn’t there is said so', async () => {
    const fake = hari()
    renderApp('/app/expenses/personal/new', fake)
    await screen.findByLabelText('What was it for?')
    expect(fake.from.mock.calls.filter(([table]) => table === 'receipts')).toHaveLength(1) // the list to attach from, only
    renderApp('/app/expenses/personal/new?receipt=00000000-0000-4000-8000-7fffffffffff', fake)
    expect(await screen.findByText("We couldn't find that receipt. You can still add the expense.")).toBeInTheDocument()
  })

  it('attaches one of your receipts on the form, or removes it; deleting the expense frees it', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const r = fake.receipts.seed({ status: 'confirmed', confirmed_at: '2026-12-07T10:00:00Z' }, { bill: CHAI_POINT })
    fake.receipts.seed({ status: 'review' }, { bill: { ...CHAI_POINT, merchant: 'Not confirmed yet' } })
    const coffee = fake.groups.seedPersonalExpense({ title: 'Chai', amountPaise: 11500, category: 'food' })
    renderApp(`/app/expenses/personal/${coffee.id}/edit`, fake)
    const select = await screen.findByLabelText('Attach one of your receipts')
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['No receipt', 'Chai Point · 7 Dec 2026 · ₹115.00'])
    await user.selectOptions(select, r.id)
    expect(screen.getByTestId('attached-receipt')).toHaveTextContent('Chai Point')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(r.personal_expense_id).toBe(coffee.id)
    // Attaching a receipt isn't a change to the expense's details: no new version.
    expect(coffee.version).toBe(1)

    await user.click(await screen.findByRole('link', { name: 'Edit Chai' }))
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    const dialog = screen.getByRole('dialog', { name: 'Delete Chai?' })
    expect(dialog).toHaveTextContent('Its receipt is kept, free to use again.')
    await user.click(within(dialog).getByRole('button', { name: 'Delete expense' }))
    await waitFor(() => expect(location()).toBe('/app/expenses'))
    expect(r.personal_expense_id).toBeNull()
    expect(fake.groups.personal.versions.filter((v) => v.expense_id === coffee.id).map((v) => v.change)).toEqual(['created', 'deleted'])
  })
})

describe('Categories and rules', () => {
  it('adds, renames and deletes your categories, and lists the built-in ones', async () => {
    const user = userEvent.setup()
    const fake = hari()
    const pets = fake.groups.personal.seedCategory('Pet care', '🐶')
    fake.groups.personal.seedRule('Supertails', pets.id, 'learned')
    fake.groups.seedPersonalExpense({ title: 'Vet', amountPaise: 90000, category: pets.id })
    renderApp('/app/expenses/categories', fake)
    const yours = await screen.findByRole('list', { name: 'Your categories' })
    expect(within(yours).getByRole('listitem')).toHaveTextContent('Pet care1 expense')
    expect(within(region('Built-in categories')).getAllByRole('listitem')).toHaveLength(11)

    await user.click(screen.getByRole('button', { name: 'Rename Pet care' }))
    const dialog = screen.getByRole('dialog', { name: 'Change Pet care' })
    await user.clear(within(dialog).getByLabelText('Name'))
    await user.type(within(dialog).getByLabelText('Name'), 'Pets')
    await user.click(within(dialog).getByRole('button', { name: 'Save category' }))
    expect(await within(screen.getByRole('list', { name: 'Your categories' })).findByText('Pets')).toBeInTheDocument()
    expect(pets.name).toBe('Pets')

    await user.click(screen.getByRole('button', { name: 'New category' }))
    await user.type(within(screen.getByRole('dialog', { name: 'New category' })).getByLabelText('Name'), 'Gym')
    await user.click(within(screen.getByRole('dialog', { name: 'New category' })).getByRole('button', { name: 'Add category' }))
    expect(await within(screen.getByRole('list', { name: 'Your categories' })).findByText('Gym')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Delete Pets' }))
    const confirm = screen.getByRole('dialog', { name: 'Delete Pets?' })
    expect(confirm).toHaveTextContent('Expenses already in it keep it (1 now)')
    await user.click(within(confirm).getByRole('button', { name: 'Delete category' }))
    await waitFor(() => expect(within(screen.getByRole('list', { name: 'Your categories' })).queryByText('Pets')).toBeNull())
    expect(pets.archived_at).not.toBeNull()
    // Its rules go with it; the expense keeps it.
    expect(fake.groups.personal.rules).toEqual([])
    expect(fake.groups.personalExpenses[0]!.category).toBe(pets.id)
  })

  it('lists your merchant rules, and adds, changes and deletes them', async () => {
    const user = userEvent.setup()
    const fake = hari()
    fake.groups.personal.seedRule('Starbucks', 'entertainment', 'learned')
    renderApp('/app/expenses/categories', fake)
    const rules = await screen.findByRole('list', { name: 'Your merchant rules' })
    expect(within(rules).getByRole('listitem')).toHaveTextContent('StarbucksLearned when you changed a suggestion')
    expect(within(rules).getByLabelText('Category for Starbucks')).toHaveValue('entertainment')

    await user.selectOptions(within(rules).getByLabelText('Category for Starbucks'), 'food')
    await waitFor(() => expect(fake.groups.personal.rules[0]).toMatchObject({ category: 'food', origin: 'manual' }))
    expect(await within(screen.getByRole('list', { name: 'Your merchant rules' })).findByText('Set by you')).toBeInTheDocument()

    const add = screen.getByRole('form', { name: 'Add a merchant rule' })
    await user.click(within(add).getByRole('button', { name: 'Save rule' }))
    expect(add).toHaveTextContent("Enter the merchant's name.")
    await user.type(within(add).getByLabelText('Merchant'), 'Cult.fit')
    await user.selectOptions(within(add).getByLabelText('Category'), 'healthcare')
    await user.click(within(add).getByRole('button', { name: 'Save rule' }))
    expect(await within(screen.getByRole('list', { name: 'Your merchant rules' })).findByText('Cult.fit')).toBeInTheDocument()
    expect(fake.groups.personal.rules.map((r) => [r.merchant, r.category])).toEqual([
      ['Starbucks', 'food'],
      ['Cult.fit', 'healthcare'],
    ])

    await user.click(screen.getByRole('button', { name: 'Delete the rule for Starbucks' }))
    await waitFor(() => expect(fake.groups.personal.rules.map((r) => r.merchant)).toEqual(['Cult.fit']))
  })
})
