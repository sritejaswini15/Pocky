import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { localDateInput } from '../../src/lib/expenses'
import { addDays } from '../../src/lib/insights'
import { signInWithPhone } from '../integration/helpers'
import { backdateOtp, expect, newPhone, requestCode, test, typeCode } from './fixtures'

/**
 * The transaction inbox (Phase 11) in the real app against the local stack. Asha uploads a bank
 * statement (a made-up CSV in a bank's layout), checks what Pocky read, consents and imports it;
 * then classifies each payment: a personal expense, her dinner with Rahul as a Goa Trip expense,
 * the salary ignored. A payment she types in again without its reference is flagged as a possible
 * duplicate, which she reviews. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true })
}

const T = localDateInput()
const ago = (n: number) => addDays(T, -n)
const dmy = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`

const STATEMENT = [
  'Example Bank Ltd',
  'Account Statement for A/c XXXXXXXX1234',
  '',
  'Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance',
  `${dmy(ago(9))},OPENING BALANCE,,,,,"20,000.00"`,
  `${dmy(ago(6))},UPI/DR/412345678901/SWIGGY/YESB/swiggy@ybl/Payment,412345678901,${dmy(ago(6))},450.00,,"19,550.00"`,
  `${dmy(ago(4))},UPI/DR/412345678904/TOIT BREWPUB/HDFC/toit@okhdfc/Dinner,412345678904,${dmy(ago(4))},"3,000.00",,"16,550.00"`,
  `${dmy(ago(2))},NEFT-HDFCN52026110512345-ACME TECHNOLOGIES PVT LTD-SALARY,HDFCN52026110512345,${dmy(ago(2))},,"85,000.00","1,01,550.00"`,
  'Total,,,,"3,450.00","85,000.00",',
].join('\r\n')

test('import a statement, review it, and classify each payment', async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const asha = await signInWithPhone(sink, newPhone(createdPhones))
  const rahul = await signInWithPhone(sink, newPhone(createdPhones))
  for (const [p, name] of [[asha, 'Asha Rao'], [rahul, 'Rahul Nair']] as const) {
    const { error } = await p.client.from('profiles').update({ full_name: name, avatar_emoji: '🦊', onboarding_completed: true }).eq('id', p.user.id)
    if (error) throw error
  }
  const { data: goa, error } = await asha.client.rpc('create_group', { p_name: 'Goa Trip', p_emoji: '🏖️', p_theme: 'peach', p_request_id: randomUUID() })
  if (error) throw error
  const { error: addError } = await asha.client.rpc('add_group_member_by_phone', { p_group_id: goa, p_phone: rahul.phone })
  if (addError) throw addError

  await backdateOtp(db, asha.phone, 120)
  await page.goto('/login')
  await typeCode(page, await requestCode(page, sink, asha.phone))
  await expect(page).toHaveURL(/\/app$/)

  // The inbox button: nothing to classify yet.
  await page.getByRole('link', { name: 'No transactions to classify' }).first().click()
  await expect(page).toHaveURL(/\/app\/inbox$/)
  await expect(page.getByText('Your inbox is empty')).toBeVisible()
  await expect(page.getByText(/never asks for your bank password, UPI PIN or OTPs/)).toBeVisible()
  await shot(page, 'inbox-empty')

  // Upload: read here, checked, then imported with consent.
  await page.getByRole('link', { name: 'Upload a statement' }).first().click()
  await expect(page).toHaveURL(/\/app\/inbox\/import$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Import a bank statement' })).toBeVisible()
  await page.getByLabel('Choose a CSV file').setInputFiles({ name: 'my-statement.csv', mimeType: 'text/csv', buffer: Buffer.from(STATEMENT) })
  await expect(page.getByTestId('read-summary')).toHaveText('3 transactions: 2 money out (₹3,450), 1 money in (₹85,000).')
  const found = page.getByRole('list', { name: 'Transactions found' })
  await expect(found.getByRole('checkbox')).toHaveCount(3)
  await expect(found).toContainText('Swiggy')
  await expect(found).toContainText('Toit Brewpub')
  await shot(page, 'import-preview')
  await page.getByLabel(/Which account is it\?/).fill('HDFC savings')
  await page.getByRole('button', { name: 'Import 3 transactions' }).click()
  await expect(page.getByText('Tick this to confirm Pocky may save them.')).toBeVisible()
  await page.getByLabel(/Save the 3 transactions I’ve chosen to my Pocky inbox/).check()
  await page.getByRole('button', { name: 'Import 3 transactions' }).click()
  await expect(page.getByTestId('import-summary')).toHaveText('3 transactions added to your inbox.')
  await expect(page.getByRole('region', { name: 'Your imports' })).toContainText('my-statement.csv')
  await shot(page, 'import-done')
  await page.getByRole('link', { name: 'Classify them in your inbox' }).click()
  await expect(page).toHaveURL(/\/app\/inbox$/)
  await expect(page.getByRole('link', { name: '3 transactions to classify' }).first()).toBeVisible()
  await shot(page, 'inbox-open')

  // Personal: the Swiggy order, the form filled in from the payment.
  await page.getByRole('link', { name: 'Personal: Swiggy' }).click()
  await expect(page).toHaveURL(/\/app\/expenses\/personal\/new\?transaction=/)
  await expect(page.getByLabel('Amount')).toHaveValue('450')
  await expect(page.getByLabel('What was it for?')).toHaveValue('Swiggy')
  await page.getByRole('group', { name: 'Category' }).getByRole('radio', { name: 'Food' }).check({ force: true })
  await shot(page, 'personal-from-payment')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/inbox$/)
  await expect(page.getByText('The payment is marked Personal')).toBeVisible()
  await expect(page.getByRole('article', { name: /^Swiggy,/ })).toHaveCount(0)

  // Group: the dinner, as a Goa Trip expense split with Rahul.
  await page.getByRole('link', { name: 'Group: Toit Brewpub' }).click()
  await expect(page).toHaveURL(/\/app\/expenses\/new\?transaction=/)
  await expect(page.getByLabel('Total amount')).toHaveValue('3000')
  await page.getByLabel('Group').selectOption(goa)
  await expect(page.getByLabel('Paid by')).not.toHaveValue('')
  await page.getByRole('radio', { name: 'Food' }).check({ force: true })
  await shot(page, 'group-from-payment')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/inbox$/, { timeout: 20_000 })
  await expect(page.getByText('The payment is marked Group')).toBeVisible()

  // Ignore: the salary.
  await page.getByRole('button', { name: 'Ignore: Acme Technologies Pvt Ltd' }).click()
  await expect(page.getByText('All sorted')).toBeVisible()
  await expect(page.getByRole('link', { name: 'No transactions to classify' }).first()).toBeVisible()

  // The Swiggy order typed in again, without its reference: flagged, not dropped.
  await page.getByRole('link', { name: /Add a transaction/ }).first().click()
  await expect(page).toHaveURL(/\/app\/inbox\/new$/)
  await page.getByLabel('Amount').fill('450')
  await page.getByLabel('Date').fill(ago(6))
  await page.getByLabel('Paid to').fill('Swiggy')
  await shot(page, 'manual-entry')
  await page.getByRole('button', { name: 'Add to inbox' }).click()
  await expect(page).toHaveURL(/\/app\/inbox$/)
  await page.getByRole('button', { name: /Possible duplicates/ }).click()
  const dupe = page.getByRole('article', { name: /^Swiggy,/ })
  await expect(dupe.getByTestId('possible-duplicate')).toContainText('Bank statement')
  await shot(page, 'inbox-duplicate')
  await dupe.getByRole('button', { name: 'It’s a duplicate' }).click()
  await expect(page.getByText('No possible duplicates')).toBeVisible()

  // Classified: the two expenses, each linked to its payment.
  await page.getByRole('button', { name: /^Classified/ }).click()
  await expect(page.getByRole('link', { name: 'Toit Brewpub in Goa Trip' })).toBeVisible()
  await expect(page.getByRole('article', { name: /^Swiggy,/ })).toContainText('Personal')
  await shot(page, 'inbox-classified')
})
