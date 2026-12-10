import type { Locator, Page } from '@playwright/test'
import { approveWaiting, expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Who owes whom in the real app against the local stack. Hari pays ₹900 for dinner for Hari, Rahul
 * and Priya; Rahul, in his own browser, pays ₹600 for a cab for Rahul and Priya. Person to person
 * that is three debts (Rahul owes Hari, Priya owes Hari, Priya owes Rahul), but by balance Rahul is
 * even and Priya owes Hari ₹600: the settlement plan is one payment. Both members see the group's
 * balances, each member's breakdown and the plan; Hari records Priya's payment from the plan, and
 * everyone, Rahul's open page included, is settled up. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-debts-${name}.png`, fullPage: true })
}
const rows = (table: Locator) => table.getByRole('row')
const liveBadge = (page: Page) => page.getByRole('region', { name: 'Activity' }).getByRole('status').first()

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

test('the group sees who owes whom, simplified into one payment, and settles up by it', async ({ page, browser, sink, db, createdPhones }) => {
  test.setTimeout(150_000)
  const rahulPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, rahulPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Priya')

  // Hari pays ₹900 for dinner for the three of them.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Total amount').fill('900')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)

  // Rahul pays ₹600 for a cab for himself and Priya.
  await rahul.goto(`/app/expenses/new?group=${groupId}`)
  await expect(rahul.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Rahul Shah)')
  const who = rahul.getByRole('group', { name: /Split between/ })
  await who.getByRole('button', { name: /Hari Menon/ }).click()
  await expect(who.getByRole('button', { pressed: true })).toHaveCount(2)
  await rahul.getByLabel('What was it for?').fill('Cab')
  await rahul.getByLabel('Total amount').fill('600')
  await rahul.getByRole('button', { name: 'Save expense' }).click()
  await expect(rahul).toHaveURL(groupUrl)
  // Everyone in them agrees (Phase 8; approving through the app is approvals.spec.ts).
  expect(await approveWaiting(db, groupId)).toBe(2)

  // The workspace: one payment settles the group.
  await page.goto(groupUrl)
  const money = page.getByRole('region', { name: 'Your money here' })
  await expect(money.getByRole('listitem').filter({ hasText: 'Outstanding settlements' })).toContainText('₹6001 payment to settle')
  await expect(liveBadge(page)).toContainText('Live')

  // Hari's view of the group's ledger.
  await money.getByRole('link', { name: 'Ledger' }).click()
  await expect(page).toHaveURL(`${groupUrl}/ledger`)
  const overview = page.getByRole('region', { name: 'Group overview' })
  await expect(overview.getByRole('listitem').filter({ hasText: 'Outstanding settlements' })).toContainText('₹6001 payment to settle')

  const balances = page.getByRole('region', { name: 'Balances' })
  await expect(balances.getByRole('list', { name: 'Owe money' }).getByRole('listitem')).toHaveText(['PPriya owes ₹600invited'])
  await expect(balances.getByRole('list', { name: 'Are owed money' }).getByRole('listitem')).toHaveText(['🦊You are owed ₹600'])
  await expect(balances).toContainText('Settled up: Rahul Shah.')
  await expect(page.getByTestId('group-balance')).toHaveText('Owing in all ₹600 · owed in all ₹600 · group balance ₹0')

  const members = page.getByRole('region', { name: 'Members' }).getByRole('table')
  await expect(rows(members)).toHaveText([
    'MemberPaidShareOwesIs owedBalance',
    '🦊You₹900₹300₹0₹600+₹600',
    '🐼Rahul Shah₹600₹600₹0₹0₹0',
    'PPriyainvited₹0₹600₹600₹0−₹600',
    'Total₹1,500₹1,500₹600₹600₹0',
  ])

  const plan = page.getByRole('region', { name: 'Who owes whom' })
  await expect(plan.locator('summary')).toHaveText(['Priya owes you₹600'])
  await plan.locator('summary').click()
  await expect(plan).toContainText('Priya owes ₹600 in all, all of it to you.')
  await expect(plan).toContainText('You are owed ₹600 in all, all of it by Priya.')
  await shot(page, '1-plan')

  // Rahul's own ledger: even, though pair by pair he owes Hari and Priya owes him. (He opens the
  // group first, so its live channel is up, then moves around inside it.)
  await rahul.goto(groupUrl)
  await expect(liveBadge(rahul)).toContainText('Live')
  await rahul.getByRole('region', { name: 'Your money here' }).getByRole('link', { name: 'Ledger' }).click()
  const rahulPlan = rahul.getByRole('region', { name: 'Who owes whom' })
  await expect(rahulPlan.locator('summary')).toHaveText(['Priya owes Hari Menon₹600'])
  await rahul.getByRole('region', { name: 'Members' }).getByRole('link', { name: 'Your ledger' }).click()
  await expect(rahul.getByRole('heading', { level: 1, name: 'Your ledger' })).toBeVisible()
  await expect(rahul.getByRole('region', { name: 'Settling up' })).toContainText("You're settled up")
  await expect(rahul.getByTestId('balance-equation')).toHaveText('₹600 paid − ₹600 in shares = ₹0 · owed ₹0 − owing ₹0 = ₹0')
  const pairs = rahul.getByRole('region', { name: 'Person to person' })
  await expect(pairs.locator('summary')).toHaveText(['Priya owes you₹300', 'You owe Hari Menon₹300'])
  await shot(rahul, '2-rahul-ledger')
  await rahul.getByRole('link', { name: 'Goa Trip ledger' }).click()
  await expect(rahulPlan.locator('summary')).toHaveText(['Priya owes Hari Menon₹600'])

  // The Settlements page: Hari's part, across his groups.
  await page.goto('/app/settlements')
  const yours = page.getByRole('region', { name: 'Who you owe, and who owes you' })
  await expect(yours.getByRole('listitem')).toHaveText([/^Priya owes youGoa Trip₹600Record their payment$/])

  // Priya pays Hari by the plan (she isn't on Pocky yet, so Hari records it: it counts at once).
  await page.goto(`${groupUrl}/ledger`)
  await plan.locator('summary').click()
  await plan.getByRole('button', { name: "Record Priya's payment" }).click()
  const paying = page.getByRole('dialog', { name: 'Record a payment' })
  await expect(paying.getByLabel('Amount')).toHaveValue('600')
  await paying.getByRole('button', { name: 'Record payment' }).click()
  await expect(paying).toHaveCount(0)

  // Everyone is settled up: on Hari's page, and live on Rahul's.
  await expect(plan).toContainText('Nobody owes anybody')
  await expect(plan).toContainText('Everyone is settled up.')
  await expect(balances).toContainText('Nobody owes anything.')
  await expect(page.getByTestId('group-balance')).toHaveText('Owing in all ₹0 · owed in all ₹0 · group balance ₹0')
  await expect(overview.getByRole('listitem').filter({ hasText: 'Outstanding settlements' })).toContainText('₹0Everyone is settled up')
  await expect(rahulPlan).toContainText('Nobody owes anybody')
  await expect(rahul.getByRole('region', { name: 'Balances' })).toContainText('Nobody owes anything.')
  await shot(page, '3-settled')

  const { rows: books } = await db.query(
    `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
       from public.group_members m left join public.profiles p on p.id = m.user_id
      where m.group_id = $1 order by 1`,
    [groupId],
  )
  expect(books).toEqual([
    { name: 'Hari Menon', balance: 0 },
    { name: 'Priya', balance: 0 },
    { name: 'Rahul Shah', balance: 0 },
  ])

  await page.goto('/app/settlements')
  await expect(page.getByRole('region', { name: 'Who you owe, and who owes you' })).toContainText("You're settled up with everyone")

  await rahulContext.close()
})
