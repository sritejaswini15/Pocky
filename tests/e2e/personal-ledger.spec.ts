import type { Locator, Page } from '@playwright/test'
import { approveWaiting, expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * The personal ledger in the real app against the local stack. Hari logs a personal expense, pays
 * ₹900 for dinner for Hari, Rahul and Priya, and records ₹300 of it coming back (divided by the
 * server, ₹100 each). Rahul, in his own browser, records paying Hari ₹200; it waits for Hari, who
 * confirms it from his ledger. Both ledgers then show everything that touched them (personal and
 * group, every type), each transaction opening to its breakdown, the running balance ending where
 * the group cards say, pending items apart, and filters. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true })
}
const summaries = (section: Locator) => section.locator(':scope li > details > summary')

async function createGroup(page: Page, name: string): Promise<string> {
  await page.goto('/app/groups')
  await page.getByRole('button', { name: 'New group' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create a group' })
  await dialog.getByLabel('Group name').fill(name)
  await dialog.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  return page.url()
}

async function addByPhone(page: Page, groupUrl: string, phone: string, name?: string) {
  await page.goto(`${groupUrl}/info`)
  await page.getByRole('region', { name: 'Members' }).getByRole('button', { name: /add people/i }).click()
  const dialog = page.getByRole('dialog', { name: 'Add people' })
  if (name) await dialog.getByLabel(/^Name/).fill(name)
  await dialog.getByLabel('Mobile number').fill(nationalDigits(phone))
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  if (name) {
    await page.getByRole('dialog', { name: 'Send the invitation' }).getByRole('button', { name: 'Done' }).click()
  } else {
    await expect(dialog.getByLabel('Mobile number')).toHaveValue('')
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('every money event that touches you, personal and shared, in one ledger', async ({ page, browser, sink, db, createdPhones }) => {
  // Two people sign up and go through every kind of money event.
  test.setTimeout(180_000)
  const rahulPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, rahulPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Priya')

  // A personal expense, from the Expenses page.
  await page.goto('/app/expenses')
  await expect(page.getByText('No personal expenses yet')).toBeVisible()
  await page.getByRole('link', { name: 'Personal expense' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Add a personal expense' })).toBeVisible()
  await page.getByLabel('What was it for?').fill('Books')
  await page.getByLabel('Amount').fill('450')
  await page.getByRole('radio', { name: /Shopping/ }).check({ force: true })
  await page.getByRole('group', { name: 'How did you pay?' }).getByRole('radio', { name: 'UPI' }).check({ force: true })
  await shot(page, '1-personal-expense-form')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)
  await expect(page.getByRole('region', { name: 'Your personal expenses' }).getByRole('link', { name: 'Edit Books' })).toContainText('₹450')

  // Hari pays ₹900 for dinner for three.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Total amount').fill('900')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  // Rahul accepts and Hari confirms for Priya (Phase 8; in the app: approvals.spec.ts).
  expect(await approveWaiting(db, groupId)).toBe(1)

  // ₹300 of it comes back to Hari, for everyone: the server divides it, ₹100 each.
  await page.goto(`${groupUrl}/ledger`)
  const dinner = page.getByRole('region', { name: 'Transaction history' }).locator('details').filter({ hasText: 'Dinner' })
  await dinner.locator('summary').click()
  await dinner.getByRole('button', { name: 'Record a refund' }).click()
  const refund = page.getByRole('dialog', { name: 'Record a refund' })
  await refund.getByLabel('How much came back?').fill('300')
  await expect(refund.getByTestId('refund-preview')).toHaveText('You₹100Rahul Shah₹100Priya₹100')
  await shot(page, '2-refund-dialog')
  await refund.getByRole('button', { name: 'Record refund' }).click()
  await expect(refund).toHaveCount(0)
  await expect(dinner.locator('summary')).toContainText('₹300 back')
  await expect(dinner.getByRole('table', { name: /Who the refund of ₹300 is for/ }).getByRole('row')).toHaveText([
    'PersonWorked out asOff their share',
    'You₹300 in proportion to ₹300 still refundable₹100',
    'Rahul Shah₹300 in proportion to ₹300 still refundable₹100',
    'Priya₹300 in proportion to ₹300 still refundable₹100',
  ])

  // Rahul pays Hari ₹200 of what he owes: it waits for Hari to confirm.
  await rahul.goto(`${groupUrl}/ledger`)
  const owed = rahul.getByRole('region', { name: 'Who owes whom' })
  const debt = owed.locator('details').filter({ hasText: 'You owe Hari Menon' })
  await expect(debt.locator('summary')).toHaveText('You owe Hari Menon₹200')
  await debt.locator('summary').click()
  await debt.getByRole('button', { name: 'Record paying Hari Menon' }).click()
  const paying = rahul.getByRole('dialog', { name: 'Record a payment' })
  await expect(paying.getByLabel('Amount')).toHaveValue('200')
  await expect(paying.getByTestId('payment-hint')).toHaveText("Hari Menon will be asked to confirm they got it. It doesn't count until then.")
  await paying.getByLabel('Note (optional)').fill('UPI')
  await shot(rahul, '3-record-payment')
  await paying.getByRole('button', { name: 'Record payment' }).click()
  await expect(paying).toHaveCount(0)
  await expect(rahul.getByRole('region', { name: 'Payments' }).locator('summary')).toContainText('You paid Hari Menon')
  await expect(rahul.getByRole('region', { name: 'Payments' }).locator('summary')).toContainText('Waiting to be confirmed')

  // Hari's ledger: the payment is pending, apart; he confirms it there.
  await page.goto('/app/ledgers')
  await expect(page.getByRole('heading', { level: 1, name: 'Your ledger' })).toBeVisible()
  const pending = page.getByRole('region', { name: 'Pending' })
  await expect(summaries(pending)).toHaveText([/^🤝Rahul Shah paid you.*Waiting for you to confirm: not in any balance yet₹200You receivedNot counted yet$/])
  const where = page.getByRole('region', { name: 'Where you stand' })
  await expect(where.getByRole('listitem').filter({ hasText: 'Balance with others' })).toContainText('You get ₹400')
  await summaries(pending).first().click()
  await pending.getByRole('button', { name: 'Confirm I got it' }).click()
  await expect(pending).toHaveCount(0)
  await expect(where.getByRole('listitem').filter({ hasText: 'Balance with others' })).toContainText('You get ₹200')

  const transactions = page.getByRole('region', { name: 'Transactions' })
  await expect(summaries(transactions)).toHaveText([
    /^🤝Rahul Shah paid you.* · Settlement received · Goa TripUPI₹200You receivedBalance \+₹200$/,
    /^↩️Refund: Dinner.* · Refund · Goa Trip · Food₹300You receivedBalance \+₹400$/,
    /^🍜Dinner.* · Paid for others · Goa Trip · Food₹900You paidBalance \+₹600$/,
    /^🛍️Books.* · Personal expense · Personal · Shopping₹450You paidBalance ₹0$/,
  ])
  const totals = page.getByRole('region', { name: 'In this view' })
  await expect(totals).toContainText('You spent₹650')
  await expect(totals).toContainText('Paid on behalf of others₹600')
  await shot(page, '4-ledger')

  // The dinner, opened: what it did and the balanced entry behind it.
  const dinnerTx = transactions.locator('details').filter({ hasText: 'Dinner' }).filter({ hasNotText: 'Refund' })
  await dinnerTx.locator('summary').click()
  await expect(dinnerTx.getByRole('term')).toHaveText([
    'Type',
    'Date',
    'Category',
    'Group',
    'Payment direction',
    'Amount',
    '· Your share',
    '· Paid for others',
    'What you spent',
    'Your balance with others',
    'Balance with others after it',
    'Status',
  ])
  await expect(dinnerTx).toContainText('Your share, ₹300: Equal share: ₹900 ÷ 3.')
  await expect(dinnerTx.getByRole('table', { name: /Journal entry #\d+/ }).getByRole('row').last()).toHaveText('Adds up to₹0')
  await shot(page, '5-breakdown')

  // Filters: refunds only; then personal only.
  const filters = page.getByRole('region', { name: 'Filters' })
  await filters.getByLabel('Transaction type').selectOption('refund')
  await expect(summaries(transactions)).toHaveText([/^↩️Refund: Dinner.*₹300You received$/])
  await expect(page.getByTestId('balance-note')).toContainText('The running balance is shown when every transaction is listed')
  await filters.getByLabel('Transaction type').selectOption('all')
  await filters.getByLabel('Personal or group').selectOption('personal')
  await expect(summaries(transactions)).toHaveText([/^🛍️Books.*₹450You paid$/])
  await expect(page).toHaveURL(/\/app\/ledgers\?scope=personal$/)
  await filters.getByRole('button', { name: 'Clear filters' }).click()
  await expect(summaries(transactions)).toHaveCount(4)

  // The running balance ends where his group card says, and the books agree.
  await expect(page.getByRole('region', { name: 'Group ledgers' }).getByRole('listitem')).toHaveText([/Goa Trip₹600 spent · 2 membersYou get ₹200$/])
  const { rows } = await db.query(
    `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
       from public.group_members m left join public.profiles p on p.id = m.user_id
      where m.group_id = $1 order by 1`,
    [groupId],
  )
  expect(rows).toEqual([
    { name: 'Hari Menon', balance: 20_000 },
    { name: 'Priya', balance: -20_000 },
    { name: 'Rahul Shah', balance: 0 },
  ])
  const { rows: kinds } = await db.query(
    `select j.kind, sum(p.amount_paise)::int as total from public.journal_entries j join public.postings p on p.entry_id = j.id
      where j.group_id = $1 group by j.id order by j.id`,
    [groupId],
  )
  expect(kinds).toEqual([
    { kind: 'expense', total: 0 },
    { kind: 'refund', total: 0 },
    { kind: 'settlement', total: 0 },
  ])

  // Rahul's ledger: his share, his part of the refund, the payment he made: settled.
  await rahul.goto('/app/ledgers')
  await expect(summaries(rahul.getByRole('region', { name: 'Transactions' }))).toHaveText([
    /^🤝You paid Hari Menon.* · Settlement paid · Goa TripUPI₹200You paidBalance ₹0$/,
    /^↩️Refund: Dinner.* · Refund · Goa Trip · Food₹100Owed to youBalance −₹200$/,
    /^🍜Dinner.* · Your share · Goa Trip · Food₹300You oweBalance −₹300$/,
  ])
  await expect(rahul.getByRole('region', { name: 'Where you stand' }).getByRole('listitem').filter({ hasText: 'Balance with others' })).toContainText('All settled')
  await shot(rahul, '6-rahul-ledger')

  // The Settlements page, across groups.
  await page.goto('/app/settlements')
  await expect(page.getByRole('region', { name: 'Who you owe, and who owes you' }).getByRole('listitem')).toHaveText([/^Priya owes youGoa Trip₹200Record their payment$/])
  await expect(page.getByRole('region', { name: 'Payment history' }).locator('summary')).toContainText('Rahul Shah paid you')
  await shot(page, '7-settlements')

  await rahulContext.close()
})
