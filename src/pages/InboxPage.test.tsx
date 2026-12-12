import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { localDateInput } from '../lib/expenses'
import { addDays } from '../lib/insights'
import { formatLedgerDate } from '../lib/ledger'

/* The transaction inbox (Phase 11): payments typed in or imported from a statement, each
   classified as a personal expense, part of a group expense, or ignored; possible duplicates
   reviewed, never dropped; payments already recorded linked rather than counted twice. */

const today = localDateInput()
const ago = (n: number) => addDays(today, -n)
const location = () => screen.getByTestId('location').textContent
const toast = () => screen.getAllByRole('status').find((s) => s.getAttribute('aria-live') === 'polite')!
const card = (name: string) => screen.getByRole('article', { name: new RegExp(`^${name},`) })
const methodGroup = () => screen.getByRole('group', { name: 'How did you pay?' })
const categoryGroup = () => screen.getByRole('group', { name: 'Category' })

function asha() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }) })
}
type Fake = ReturnType<typeof asha>

type Row = { line: number; date: string; direction: 'debit' | 'credit'; amount_paise: number; counterparty: string | null; description?: string | null; reference?: string | null }

/** Imports statement rows, as the import page sends them. */
function importRows(fake: Fake, rows: Row[], file = 'nov.csv') {
  const r = fake.groups.inbox.handlers.import_statement!({
    p_request_id: crypto.randomUUID(),
    p_consent: true,
    p_file_name: file,
    p_format: 'split_columns',
    p_account_label: 'HDFC savings',
    p_rows: rows.map((x) => ({ description: null, reference: null, ...x })),
  })
  if (r.error) throw new Error(r.error.message)
  return r.data as { import_id: string }
}

const SWIGGY: Row = { line: 7, date: ago(2), direction: 'debit', amount_paise: 45_000, counterparty: 'Swiggy', description: 'UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment', reference: '412345678901' }
const SALARY: Row = { line: 8, date: ago(5), direction: 'credit', amount_paise: 8_500_000, counterparty: 'Acme Technologies', description: 'NEFT-ACME-SALARY', reference: 'HDFCN52026110512345' }

beforeEach(() => {
  stubAuthSettings()
})

describe('The inbox', () => {
  it('when empty, says how transactions get here', async () => {
    renderApp('/app/inbox', asha())
    expect(await screen.findByText('Your inbox is empty')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1, name: 'Inbox' })).toBeInTheDocument()
    for (const link of screen.getAllByRole('link', { name: 'Upload a statement' })) expect(link).toHaveAttribute('href', '/app/inbox/import')
    for (const link of screen.getAllByRole('link', { name: /Add a transaction/ })) expect(link).toHaveAttribute('href', '/app/inbox/new')
    expect(screen.getByText(/never asks for your bank password, UPI PIN or OTPs/)).toBeInTheDocument()
  })

  it('shows each transaction’s amount, payee, date, direction, source, reference and status', async () => {
    const fake = asha()
    importRows(fake, [SWIGGY, SALARY])
    renderApp('/app/inbox', fake)
    const swiggy = await screen.findByRole('article', { name: /^Swiggy,/ })
    expect(within(swiggy).getByRole('heading', { name: 'Swiggy' })).toBeInTheDocument()
    expect(within(swiggy).getByTestId('transaction-amount')).toHaveTextContent('Money out: −₹450')
    expect(swiggy).toHaveTextContent(formatLedgerDate(ago(2)))
    expect(swiggy).toHaveTextContent('Bank statement · nov.csv · HDFC savings')
    expect(swiggy).toHaveTextContent('Ref 412345678901')
    expect(swiggy).toHaveTextContent('“UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment”')
    expect(within(swiggy).getByText('To classify')).toBeInTheDocument()
    expect(within(swiggy).getByRole('link', { name: 'Personal: Swiggy' })).toBeInTheDocument()
    expect(within(swiggy).getByRole('link', { name: 'Group: Swiggy' })).toBeInTheDocument()

    // Money in can't be an expense: it can only be ignored.
    const salary = card('Acme Technologies')
    expect(within(salary).getByTestId('transaction-amount')).toHaveTextContent('Money in: +₹85,000')
    expect(salary).toHaveTextContent('Money in isn’t spending, so it can’t be an expense.')
    expect(within(salary).queryByRole('link', { name: /Personal/ })).not.toBeInTheDocument()
    expect(within(salary).getByRole('button', { name: 'Ignore: Acme Technologies' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /To classify/, pressed: true })).toHaveTextContent('To classify2')
  })

  it('ignoring leaves a transaction out; bringing it back returns it', async () => {
    const user = userEvent.setup()
    const fake = asha()
    importRows(fake, [SWIGGY, SALARY])
    renderApp('/app/inbox', fake)
    await user.click(await screen.findByRole('button', { name: 'Ignore: Acme Technologies' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: /^Acme/ })).not.toBeInTheDocument())
    expect(toast()).toHaveTextContent('Acme Technologies ignored')
    expect(fake.groups.inbox.rows.find((t) => t.counterparty === 'Acme Technologies')).toMatchObject({ status: 'ignored', ignored_reason: 'ignored' })

    await user.click(screen.getByRole('button', { name: /^Ignored/ }))
    expect(await screen.findByRole('article', { name: /^Acme/ })).toHaveTextContent('Ignored')
    await user.click(within(card('Acme Technologies')).getByRole('button', { name: 'Bring back' }))
    await waitFor(() => expect(screen.queryByRole('article', { name: /^Acme/ })).not.toBeInTheDocument())
    expect(fake.groups.inbox.rows.find((t) => t.counterparty === 'Acme Technologies')).toMatchObject({ status: 'unclassified', ignored_reason: null })
  })

  it('a possible duplicate is shown beside the one it may repeat, for you to decide', async () => {
    const user = userEvent.setup()
    const fake = asha()
    // Typed in by hand, then imported from the statement too.
    fake.groups.inbox.seed({ occurred_on: ago(2), amount_paise: 45_000, counterparty: 'Swiggy' })
    fake.groups.inbox.seed({ occurred_on: ago(4), amount_paise: 12_000, counterparty: 'Uber' })
    importRows(fake, [SWIGGY, { line: 9, date: ago(3), direction: 'debit', amount_paise: 12_000, counterparty: 'UBER INDIA', reference: '412345678902' }])
    renderApp('/app/inbox?show=duplicates', fake)
    const list = await screen.findByRole('list', { name: 'Possible duplicates' })
    expect(within(list).getAllByRole('article')).toHaveLength(2)
    expect(screen.getByRole('button', { name: /Possible duplicates/, pressed: true })).toHaveTextContent('2')
    const swiggy = within(list).getByRole('article', { name: /^Swiggy,/ })
    expect(within(swiggy).getByTestId('possible-duplicate')).toHaveTextContent(`Possible duplicate of: −₹450 · Swiggy · ${formatLedgerDate(ago(2))} · Added by you · To classify`)

    await user.click(within(swiggy).getByRole('button', { name: 'It’s a duplicate' }))
    await waitFor(() => expect(within(list).queryByRole('article', { name: /^Swiggy,/ })).not.toBeInTheDocument())
    expect(fake.groups.inbox.rows.find((t) => t.reference === '412345678901')).toMatchObject({ status: 'ignored', ignored_reason: 'duplicate' })

    await user.click(within(card('UBER INDIA')).getByRole('button', { name: 'Not a duplicate' }))
    await waitFor(() => expect(screen.getByText('No possible duplicates')).toBeInTheDocument())
    expect(fake.groups.inbox.rows.find((t) => t.counterparty === 'UBER INDIA')).toMatchObject({ status: 'unclassified', possible_duplicate_of: null })
  })

  it('Personal: the expense form starts from the payment, and saving it marks the payment Personal', async () => {
    const user = userEvent.setup()
    const fake = asha()
    importRows(fake, [SWIGGY])
    renderApp('/app/inbox', fake)
    await user.click(await screen.findByRole('link', { name: 'Personal: Swiggy' }))
    await waitFor(() => expect(location()).toBe('/app/expenses/personal/new'))
    expect(await screen.findByRole('region', { name: 'The payment' })).toHaveTextContent('Swiggy')
    expect(screen.getByLabelText('What was it for?')).toHaveValue('Swiggy')
    expect(screen.getByLabelText('Amount')).toHaveValue('450')
    expect(screen.getByLabelText('Date')).toHaveValue(ago(2))
    expect(screen.getByLabelText(/^Merchant/)).toHaveValue('Swiggy')
    expect(within(methodGroup()).getByRole('radio', { name: 'UPI' })).toBeChecked()
    await user.click(within(categoryGroup()).getByRole('radio', { name: 'Food' }))
    await user.click(screen.getByRole('button', { name: 'Save expense' }))

    await waitFor(() => expect(location()).toBe('/app/inbox'))
    expect(toast()).toHaveTextContent('Swiggy added (₹450). The payment is marked Personal')
    const expense = fake.groups.personalExpenses.at(-1)!
    expect(expense).toMatchObject({ title: 'Swiggy', amount_paise: 45_000, expense_date: ago(2), category: 'food', merchant: 'Swiggy', payment_method: 'upi' })
    expect(fake.groups.inbox.rows[0]).toMatchObject({ status: 'personal', personal_expense_id: expense.id })
    expect(await screen.findByText('All sorted')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Classified/ }))
    const done = await screen.findByRole('article', { name: /^Swiggy,/ })
    expect(within(done).getByText('Personal')).toBeInTheDocument()
    expect(within(done).getByRole('link', { name: 'Swiggy' })).toHaveAttribute('href', `/app/expenses/personal/${expense.id}/edit`)
  })

  it('Group: the group form starts from the payment; saving adds the expense and marks the payment Group', async () => {
    const user = userEvent.setup()
    const fake = asha()
    const me = makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Asha Rao', avatar_emoji: '🦊', role: 'admin' })
    const rahul = makeMemberRow({ user_id: '22222222-2222-4222-8222-222222222222', full_name: 'Rahul', avatar_emoji: '😎' })
    const goa = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', emoji: '🏖️', created_by: TEST_USER_ID }), { members: [me, rahul] })
    fake.groups.seed(makeGroupRow({ name: 'Flat', emoji: '🏠', created_by: TEST_USER_ID }), { members: [me] })
    importRows(fake, [{ line: 4, date: ago(3), direction: 'debit', amount_paise: 300_000, counterparty: 'Toit', reference: '412345678911' }])
    renderApp('/app/inbox', fake)
    await user.click(await screen.findByRole('link', { name: 'Group: Toit' }))
    await waitFor(() => expect(location()).toBe('/app/expenses/new'))
    expect(await screen.findByRole('region', { name: 'The payment' })).toHaveTextContent('Toit')
    expect(screen.getByLabelText('What was it for?')).toHaveValue('Toit')
    expect(screen.getByLabelText('Total amount')).toHaveValue('3000')
    expect(screen.getByLabelText('Date')).toHaveValue(ago(3))
    await user.selectOptions(screen.getByLabelText('Group'), goa.id)
    // Choosing the group keeps the payment.
    await waitFor(() => expect(screen.getByLabelText('Paid by')).toHaveValue(me.member_id))
    expect(screen.getByTestId('search')).toHaveTextContent(`transaction=`)
    expect(screen.getByLabelText('Total amount')).toHaveValue('3000')
    await user.click(screen.getByRole('button', { name: 'Save expense' }))

    await waitFor(() => expect(location()).toBe('/app/inbox'))
    expect(toast()).toHaveTextContent('Toit added to Goa Trip. The payment is marked Group')
    const expense = fake.groups.expenses.at(-1)!
    expect(expense).toMatchObject({ group_id: goa.id, total_paise: 300_000 })
    expect(fake.groups.inbox.rows[0]).toMatchObject({ status: 'group', expense_id: expense.id })
    await user.click(await screen.findByRole('button', { name: /^Classified/ }))
    expect(within(await screen.findByRole('article', { name: /^Toit,/ })).getByRole('link', { name: 'Toit in Goa Trip' })).toHaveAttribute(
      'href',
      `/app/groups/${goa.id}/expenses/${expense.id}`,
    )
  })

  it('a payment you’d already recorded is linked to that expense instead of counted twice', async () => {
    const user = userEvent.setup()
    const fake = asha()
    const dinner = fake.groups.seedPersonalExpense({ title: 'Dinner', amountPaise: 45_000, date: ago(3), category: 'food' })
    importRows(fake, [SWIGGY])
    renderApp('/app/inbox', fake)
    const swiggy = await screen.findByRole('article', { name: /^Swiggy,/ })
    expect(within(swiggy).getByTestId('already-recorded')).toHaveTextContent(`“Dinner”, ₹450 on ${formatLedgerDate(ago(3))}, a personal expense`)
    await user.click(within(swiggy).getByRole('button', { name: 'Link to “Dinner”' }))
    await waitFor(() => expect(screen.getByText('All sorted')).toBeInTheDocument())
    expect(fake.groups.inbox.rows[0]).toMatchObject({ status: 'personal', personal_expense_id: dinner.id })
    expect(fake.groups.personalExpenses).toHaveLength(1)
  })

  it('money in can be ignored all at once', async () => {
    const user = userEvent.setup()
    const fake = asha()
    importRows(fake, [SWIGGY, SALARY, { ...SALARY, line: 9, amount_paise: 50_000, counterparty: 'Priya Nair', reference: '234567890123' }])
    renderApp('/app/inbox', fake)
    await user.click(await screen.findByRole('button', { name: 'Ignore the 2 money-in transactions shown' }))
    const dialog = screen.getByRole('dialog', { name: 'Ignore 2 money-in transactions?' })
    await user.click(within(dialog).getByRole('button', { name: 'Ignore them' }))
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1))
    expect(fake.groups.inbox.rows.filter((t) => t.status === 'ignored').map((t) => t.counterparty).sort()).toEqual(['Acme Technologies', 'Priya Nair'])
  })

  it('a classified payment can go back to the inbox; its expense stays', async () => {
    const user = userEvent.setup()
    const fake = asha()
    const dinner = fake.groups.seedPersonalExpense({ title: 'Dinner', amountPaise: 45_000, date: ago(2), category: 'food' })
    importRows(fake, [SWIGGY])
    fake.groups.inbox.handlers.link_inbox_transaction!({ p_transaction_id: fake.groups.inbox.rows[0]!.id, p_kind: 'personal', p_expense_id: dinner.id })
    renderApp('/app/inbox?show=done', fake)
    await user.click(await screen.findByRole('button', { name: 'Move back to inbox' }))
    const dialog = screen.getByRole('dialog', { name: 'Move it back to your inbox?' })
    expect(dialog).toHaveTextContent('Its expense, “Dinner”, stays as it is.')
    await user.click(within(dialog).getByRole('button', { name: 'Move back' }))
    await waitFor(() => expect(screen.getByText('Nothing classified yet')).toBeInTheDocument())
    expect(fake.groups.inbox.rows[0]).toMatchObject({ status: 'unclassified', personal_expense_id: null })
    expect(fake.groups.personalExpenses[0]).toMatchObject({ id: dinner.id, status: 'recorded' })
  })

  it('a failed load can be tried again', async () => {
    const user = userEvent.setup()
    const fake = asha()
    importRows(fake, [SWIGGY])
    fake.groups.inbox.handlers.classify_inbox_transactions!({ p_ids: [fake.groups.inbox.rows[0]!.id], p_action: 'ignore' })
    renderApp('/app/inbox', fake)
    expect(await screen.findByText('All sorted')).toBeInTheDocument()
    fake.groups.failNext('get_inbox', { code: 'XX000', message: 'boom' })
    await user.click(screen.getByRole('button', { name: /^Ignored/ }))
    expect(await screen.findByText("We couldn't load your inbox. Please try again.")).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('article', { name: /^Swiggy,/ })).toBeInTheDocument()
  })
})

describe('Typing a transaction in', () => {
  it('checks it, adds it, refuses the same reference twice, and deletes it', async () => {
    const user = userEvent.setup()
    const fake = asha()
    renderApp('/app/inbox/new', fake)
    await user.click(await screen.findByRole('button', { name: 'Add to inbox' }))
    expect(screen.getByText('Enter the amount.')).toBeInTheDocument()
    expect(screen.getByText('Say who you paid.')).toBeInTheDocument()

    await user.type(screen.getByLabelText('Amount'), '280')
    await user.type(screen.getByLabelText('Paid to'), 'Blue Tokai')
    await user.type(screen.getByLabelText(/^Reference/), '412345678921')
    await user.click(screen.getByRole('button', { name: 'Add to inbox' }))
    await waitFor(() => expect(location()).toBe('/app/inbox'))
    expect(toast()).toHaveTextContent('Blue Tokai added to your inbox')
    expect(fake.groups.inbox.rows[0]).toMatchObject({ source: 'manual', direction: 'debit', amount_paise: 28_000, counterparty: 'Blue Tokai', reference: '412345678921', occurred_on: today })
    expect(await screen.findByRole('article', { name: /^Blue Tokai,/ })).toHaveTextContent('Added by you')

    // The same payment again (its reference without the leading zero is the same).
    await user.click(screen.getAllByRole('link', { name: /Add a transaction/ })[0]!)
    await user.type(await screen.findByLabelText('Amount'), '280')
    await user.type(screen.getByLabelText('Paid to'), 'BLUE TOKAI')
    await user.type(screen.getByLabelText(/^Reference/), '0412345678921')
    await user.click(screen.getByRole('button', { name: 'Add to inbox' }))
    expect(await screen.findByText('This transaction is already in your inbox: one with the same reference, amount and date.')).toBeInTheDocument()

    // Money in is "received from".
    await user.click(screen.getByRole('radio', { name: /Money in/ }))
    expect(screen.getByLabelText('Received from')).toHaveValue('BLUE TOKAI')

    await user.click(screen.getByRole('link', { name: 'Cancel' }))
    await user.click(await screen.findByRole('button', { name: 'Delete: Blue Tokai' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Delete Blue Tokai?' })).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.getByText('Your inbox is empty')).toBeInTheDocument())
  })
})
