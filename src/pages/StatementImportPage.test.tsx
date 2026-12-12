import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { localDateInput } from '../lib/expenses'
import { addDays } from '../lib/insights'

/* Importing a bank statement (Phase 11): the CSV is read on the device, the transactions found
   are shown to check and choose, and only the chosen ones are saved, with your consent. Certain
   duplicates are left out and named; possible ones are imported and flagged for you to review. */

const today = localDateInput()
const ago = (n: number) => addDays(today, -n)
/** dd/mm/yyyy, as Indian banks write dates. */
const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`
const location = () => screen.getByTestId('location').textContent
const toast = () => screen.getAllByRole('status').find((s) => s.getAttribute('aria-live') === 'polite')!
const found = () => screen.getByRole('list', { name: 'Transactions found' })
/** One of a select's options, by its label. */
const option = (select: HTMLElement, name: RegExp) => within(select).getByRole('option', { name })

function asha() {
  return createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Asha Rao', avatar_emoji: '🦊', onboarding_completed: true }) })
}

/** A made-up statement laid out like a bank's download: a preamble, then the table. */
function statement() {
  return [
    'Example Bank Ltd',
    'Account Statement for A/c XXXXXXXX1234',
    '',
    'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
    `${dmy(ago(9))},OPENING BALANCE,,,,,"50,000.00"`,
    `${dmy(ago(8))},UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment,412345678901,${dmy(ago(8))},450.00,,"49,550.00"`,
    `${dmy(ago(6))},NEFT-HDFCN52026110512345-ACME TECHNOLOGIES PVT LTD-SALARY,HDFCN52026110512345,${dmy(ago(6))},,"85,000.00","1,34,550.00"`,
    `${dmy(ago(4))},UPI/DR/412345678911/RAHUL SHARMA/HDFC/rahul@okhdfc/Goa dinner,412345678911,${dmy(ago(4))},"3,000.00",,"1,31,550.00"`,
    `${dmy(ago(3))},MYSTERY ROW,,,abc,,`,
    'Total,,,,"3,450.00","85,000.00",',
  ].join('\r\n')
}

const csv = (text: string, name = 'nov-statement.csv') => new File([text], name, { type: 'text/csv' })

beforeEach(() => {
  stubAuthSettings()
  localStorage.clear()
})

describe('Importing a statement', () => {
  it('reads it on the device, shows what it found, and imports the chosen transactions with consent', async () => {
    const user = userEvent.setup()
    const fake = asha()
    renderApp('/app/inbox/import', fake)
    expect(await screen.findByRole('heading', { level: 1, name: 'Import a bank statement' })).toBeInTheDocument()
    expect(screen.getByText('Pocky reads the file here, on your device. The file itself is never uploaded.')).toBeInTheDocument()
    expect(await screen.findByText('No statements imported yet')).toBeInTheDocument()
    await user.upload(screen.getByLabelText('Choose a CSV file'), csv(statement()))

    expect(await screen.findByRole('region', { name: 'What Pocky found' })).toHaveTextContent(
      'nov-statement.csv: read as “Separate money-out and money-in columns”, header on line 4, dates day first.',
    )
    expect(screen.getByTestId('read-summary')).toHaveTextContent('3 transactions: 2 money out (₹3,450), 1 money in (₹85,000).')
    expect(screen.getByText(/2 lines aren’t transactions \(headings, balances or totals\), so they were passed over/)).toBeInTheDocument()
    expect(screen.getByTestId('read-problems')).toHaveTextContent('1 row couldn’t be read, so it isn’t included')
    expect(screen.getByTestId('read-problems')).toHaveTextContent('Line 9: The money-out amount “abc” isn’t one Pocky can read.')
    const rows = within(found()).getAllByRole('checkbox')
    expect(rows).toHaveLength(3)
    for (const r of rows) expect(r).toBeChecked()
    expect(found()).toHaveTextContent('Swiggy')
    expect(found()).toHaveTextContent('Money out: −₹450')
    expect(found()).toHaveTextContent('Acme Technologies Pvt Ltd')
    expect(found()).toHaveTextContent('Money in: +₹85,000')

    // Only the money out, and nothing saved without consent.
    await user.click(screen.getByRole('button', { name: 'Money out only' }))
    expect(screen.getByText('2 of 3 chosen:')).toBeInTheDocument()
    await user.type(screen.getByLabelText(/Which account is it\?/), 'HDFC savings')
    await user.click(screen.getByRole('button', { name: 'Import 2 transactions' }))
    expect(screen.getByText('Tick this to confirm Pocky may save them.')).toBeInTheDocument()
    expect(fake.groups.inbox.rows).toHaveLength(0)

    await user.click(screen.getByLabelText(/Save the 2 transactions I’ve chosen to my Pocky inbox/))
    await user.click(screen.getByRole('button', { name: 'Import 2 transactions' }))
    expect(await screen.findByTestId('import-summary')).toHaveTextContent('2 transactions added to your inbox.')
    expect(fake.groups.inbox.imports[0]).toMatchObject({ file_name: 'nov-statement.csv', format: 'split_columns', account_label: 'HDFC savings', row_count: 2 })
    expect(fake.groups.inbox.rows.map((t) => [t.line, t.occurred_on, t.direction, t.amount_paise, t.counterparty, t.reference])).toEqual([
      [6, ago(8), 'debit', 45_000, 'Swiggy', '412345678901'],
      [8, ago(4), 'debit', 300_000, 'Rahul Sharma', '412345678911'],
    ])
    // The imports list, with what became of it.
    const imports = screen.getByRole('region', { name: 'Your imports' })
    await waitFor(() => expect(imports).toHaveTextContent('nov-statement.csv'))
    expect(imports).toHaveTextContent('HDFC savings')
    expect(imports).toHaveTextContent('2 added')
    expect(imports).toHaveTextContent('2 to classify')

    await user.click(screen.getByRole('link', { name: 'Classify them in your inbox' }))
    await waitFor(() => expect(location()).toBe('/app/inbox'))
    expect(await screen.findByRole('article', { name: /^Swiggy,/ })).toBeInTheDocument()
    expect(screen.getByRole('article', { name: /^Rahul Sharma,/ })).toBeInTheDocument()
  })

  it('the same statement again: payments already there are left out and named; uncertain ones are flagged, not dropped', async () => {
    const user = userEvent.setup()
    const fake = asha()
    // Typed in earlier, without its reference.
    fake.groups.inbox.seed({ occurred_on: ago(4), amount_paise: 300_000, counterparty: 'Rahul Sharma' })
    renderApp('/app/inbox/import', fake)
    await user.upload(await screen.findByLabelText('Choose a CSV file'), csv(statement()))
    await user.click(await screen.findByLabelText(/Save the 3 transactions/))
    await user.click(screen.getByRole('button', { name: 'Import 3 transactions' }))
    expect(await screen.findByTestId('import-summary')).toHaveTextContent(
      '3 transactions added to your inbox. 1 of them may be a duplicate, for you to check.',
    )
    expect(screen.getByRole('link', { name: 'Check the possible duplicates' })).toHaveAttribute('href', '/app/inbox?show=duplicates')
    expect(fake.groups.inbox.rows.find((t) => t.line === 8)).toMatchObject({ possible_duplicate_of: fake.groups.inbox.rows[0]!.id })
    await user.click(screen.getByRole('button', { name: 'Import another' }))
    await user.upload(screen.getByLabelText('Choose a CSV file'), csv(statement(), 'nov-again.csv'))
    await user.click(await screen.findByLabelText(/Save the 3 transactions/))
    await user.click(screen.getByRole('button', { name: 'Import 3 transactions' }))
    expect(await screen.findByTestId('import-summary')).toHaveTextContent(
      '0 transactions added to your inbox. 3 were already there, so they weren’t added again.',
    )
    expect(screen.getByText('Already in your inbox: lines 6, 7 and 8 of the statement (the same reference, amount and date as one you have).')).toBeInTheDocument()
    expect(fake.groups.inbox.rows).toHaveLength(4)
  })

  it('a statement it doesn’t recognise is read by columns you match, remembered for next time', async () => {
    const user = userEvent.setup()
    const fake = asha()
    const text = ['When,What,Out,In', `${dmy(ago(3))},Groceries,450,`, `${dmy(ago(2))},Pocket money,,500`].join('\n')
    renderApp('/app/inbox/import', fake)
    await user.upload(await screen.findByLabelText('Choose a CSV file'), csv(text, 'custom.csv'))
    const matcher = await screen.findByRole('form', { name: 'Match the columns' })
    const pick = (select: HTMLElement, name: RegExp) => user.selectOptions(select, option(select, name))
    expect(screen.getByText(/Pocky didn’t recognise this statement’s columns/)).toBeInTheDocument()
    await pick(within(matcher).getByLabelText('Date'), /^A: When/)
    await pick(within(matcher).getByLabelText(/^Description/), /^B: What/)
    await user.click(within(matcher).getByRole('radio', { name: 'Separate columns for money out and money in' }))
    await pick(within(matcher).getByLabelText('Money out'), /^C: Out/)
    await pick(within(matcher).getByLabelText('Money in'), /^D: In/)
    await user.click(within(matcher).getByRole('button', { name: 'Read it this way' }))
    expect(await screen.findByTestId('read-summary')).toHaveTextContent('2 transactions: 1 money out (₹450), 1 money in (₹500).')
    expect(screen.getByRole('region', { name: 'What Pocky found' })).toHaveTextContent('read as “Columns you matched”')

    // The next file with the same columns is read straight away.
    await user.click(screen.getByRole('button', { name: 'Choose another file' }))
    await user.upload(screen.getByLabelText('Choose a CSV file'), csv(text, 'custom-2.csv'))
    expect(await screen.findByTestId('read-summary')).toHaveTextContent('2 transactions')
    expect(screen.queryByRole('form', { name: 'Match the columns' })).not.toBeInTheDocument()
  })

  it('refuses PDF, Excel, empty and oversized files, and says why', async () => {
    const user = userEvent.setup({ applyAccept: false })
    renderApp('/app/inbox/import', asha())
    const input = await screen.findByLabelText('Choose a CSV file')
    await user.upload(input, new File(['%PDF-1.7'], 'statement.pdf', { type: 'application/pdf' }))
    expect(screen.getByText('PDF statements can’t be read yet. Download the statement as CSV instead (most banks offer it next to PDF).')).toBeInTheDocument()
    await user.upload(input, new File(['x'], 'statement.xlsx'))
    expect(screen.getByText('Excel files can’t be read yet. Download the statement as CSV, or open this file and save it as CSV.')).toBeInTheDocument()
    await user.upload(input, new File([], 'empty.csv', { type: 'text/csv' }))
    expect(screen.getByText('That file is empty.')).toBeInTheDocument()
    await user.upload(input, new File(['a'.repeat(2 * 1024 * 1024 + 1)], 'huge.csv', { type: 'text/csv' }))
    expect(screen.getByText('That file is over 2 MB. Download a shorter period, like a month or a quarter.')).toBeInTheDocument()
    await user.upload(input, csv('just some words', 'notes.csv'))
    expect(await screen.findByText('There’s no table of transactions in that file. Check that it’s your bank’s CSV statement.')).toBeInTheDocument()
  })

  it('removing an import takes out what wasn’t classified; classified payments stay', async () => {
    const user = userEvent.setup()
    const fake = asha()
    renderApp('/app/inbox/import', fake)
    await user.upload(await screen.findByLabelText('Choose a CSV file'), csv(statement()))
    await user.click(await screen.findByLabelText(/Save the 3 transactions/))
    await user.click(screen.getByRole('button', { name: 'Import 3 transactions' }))
    await screen.findByTestId('import-summary')
    const swiggy = fake.groups.inbox.rows.find((t) => t.counterparty === 'Swiggy')!
    const lunch = fake.groups.seedPersonalExpense({ title: 'Lunch', amountPaise: 45_000, date: ago(8), category: 'food' })
    fake.groups.inbox.handlers.link_inbox_transaction!({ p_transaction_id: swiggy.id, p_kind: 'personal', p_expense_id: lunch.id })

    // Seen fresh on the next visit.
    await user.click(screen.getByRole('link', { name: 'Classify them in your inbox' }))
    await user.click(await screen.findByRole('link', { name: 'Upload a statement' }))
    await user.click(await screen.findByRole('button', { name: 'Remove nov-statement.csv' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove nov-statement.csv?' })
    expect(dialog).toHaveTextContent('2 of its transactions (to classify or ignored) are deleted from your inbox. The 1 you’ve classified stay, with their expenses.')
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(toast()).toHaveTextContent('nov-statement.csv removed: 2 transactions taken out of your inbox'))
    expect(fake.groups.inbox.rows).toEqual([expect.objectContaining({ id: swiggy.id, status: 'personal', import_id: null })])
    expect(await screen.findByText('No statements imported yet')).toBeInTheDocument()
  })

  it('lists every way to bring transactions in, and what isn’t ready yet', async () => {
    renderApp('/app/inbox/import', asha())
    const sources = await screen.findByRole('region', { name: 'Ways to bring in transactions' })
    for (const ready of ['Typed in', 'Bank statement (CSV)']) expect(within(sources).getByText(ready).parentElement).toHaveTextContent('Available')
    for (const later of ['Bank statement (PDF)', 'Payment notifications (Android)', 'Account Aggregator']) {
      expect(within(sources).getByText(later).parentElement).toHaveTextContent('Coming soon')
    }
    expect(sources).toHaveTextContent('Google Pay and other UPI apps don’t offer a public way for other apps to read your balance or payment history')
  })
})
