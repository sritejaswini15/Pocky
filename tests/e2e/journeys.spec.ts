import type { Locator, Page } from '@playwright/test'
import { authPhone } from '../integration/helpers'
import { expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Complete user journeys (Phase 12), in the real app against the local stack, each person in a
 * browser of their own, with no shortcuts through the database.
 *
 * The group journey: Hari creates an account and a group, adds Rahul (already on Pocky) and invites
 * Meera by phone, who then signs up and is in it. Hari records a dinner; Rahul and Meera each open
 * the notification asking them to review it and accept it, and only then does it enter the group's
 * ledger. Pocky works out who owes whom; Hari finalizes the group's expenses; Rahul and Meera pay,
 * Hari confirms each payment from the notification asking him to, and everyone's overview ends
 * where the books say it should. Notifications arrive live, and the bell counts them.
 *
 * The personal journey: Sam, in no group, adds a Food budget and two expenses: the budget's
 * notifications warn at 80% and when it's reached, and the overview counts both. Sam downloads a
 * copy of their data and deletes the account. Runs on a phone and on desktop.
 */

const bell = (page: Page) => page.getByRole('link', { name: /^Notifications(, .*)?$/ })
const glance = (page: Page) => page.getByRole('region', { name: 'Your money at a glance' })
const figure = (page: Page, label: RegExp) => glance(page).getByRole('listitem').filter({ hasText: label })

/** Opens the notification titled `title` from the bell; returns the page it leads to. */
async function openNotification(page: Page, title: string | RegExp) {
  await bell(page).click()
  await expect(page).toHaveURL(/\/app\/notifications$/)
  const list = page.getByRole('list', { name: 'Notifications' })
  const name = typeof title === 'string' ? `Unread: ${title}` : new RegExp(`^Unread: ${title.source}`)
  await list.getByRole('button', { name }).first().click()
  await expect(page).not.toHaveURL(/\/app\/notifications$/)
}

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
    await expect(page.getByText(/^They joined .*They're already on Pocky\.$/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** On an expense waiting for you: accept it. The last to accept approves it. */
async function accept(page: Page, title: string, last = false) {
  const answer = page.getByRole('region', { name: 'Your answer' })
  await expect(page.getByRole('region', { name: 'Your part' }).getByTestId('amount-owed')).toContainText('You owe Hari Menon ₹300')
  await answer.getByRole('radio', { name: /^Accept/ }).check()
  await answer.getByRole('button', { name: 'Accept' }).click()
  await expect(page.getByText(last ? `Everyone agreed: ${title} is approved` : `You accepted ${title}`)).toBeVisible()
}

/** On the settle-up page: pay Hari what the plan says, in cash. */
async function payHari(page: Page) {
  const mine = page.getByRole('article', { name: 'You pay Hari Menon' })
  await expect(mine).toContainText('Not paid₹300')
  await mine.getByRole('button', { name: 'Pay ₹300' }).click()
  const pay = page.getByRole('dialog', { name: 'Pay Hari Menon' })
  await expect(pay.getByLabel('Amount')).toHaveValue('300')
  await pay.getByText('Cash', { exact: true }).click()
  await pay.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(pay).toHaveCount(0)
  await expect(mine).toContainText('Waiting for confirmation')
  return mine
}

/** Picks a choice shown as a pill (a visually hidden radio in its label) the way a person does: by its label. */
async function choose(radio: Locator) {
  await radio.locator('xpath=..').click()
  await expect(radio).toBeChecked()
}

async function expectFigure(page: Page, label: RegExp, value: string) {
  const card: Locator = figure(page, label)
  await expect(card).toContainText(value)
}

test('the group journey: sign-up to settled, with notifications at every step', async ({ page, browser, sink, db, createdPhones }) => {
  test.setTimeout(300_000)
  const rahulPhone = newPhone(createdPhones)
  const meeraPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const meeraContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  const meera = await meeraContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await expect(bell(rahul)).toHaveAccessibleName('Notifications, none unread')

  // 1–2. Hari creates an account, then a group.
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!

  // 3. He adds Rahul, who is told at once (live: his page isn't reloaded), and invites Meera.
  await addByPhone(page, groupUrl, rahulPhone)
  await expect(bell(rahul)).toHaveAccessibleName('Notifications, 1 unread', { timeout: 20_000 })
  await addByPhone(page, groupUrl, meeraPhone, 'Meera')
  await signUp(meera, sink, meeraPhone, 'Meera Iyer', '🐯')
  await expect(meera.getByRole('region', { name: 'Your groups' }).getByText('Goa Trip', { exact: true })).toBeVisible()
  await openNotification(meera, /You’re in .*Goa Trip/)
  await expect(meera).toHaveURL(groupUrl)
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread', { timeout: 20_000 })
  await page.goto('/app/notifications')
  await expect(page.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: /^Unread: Meera.* joined .*Goa Trip$/ })).toBeVisible()

  // 4. Hari records a shared expense: ₹900 for dinner, split between the three of them.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByRole('group', { name: /Split between/ }).getByRole('button', { pressed: true })).toHaveCount(3)
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Total amount').fill('900')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText(/Dinner added to Goa Trip\. Everyone in it is asked to approve it/)).toBeVisible()

  // 5. Rahul and Meera each open the notification asking them to review it, and accept it.
  await openNotification(rahul, 'Review “Dinner”')
  await expect(rahul).toHaveURL(new RegExp(`/app/groups/${groupId}/expenses/[0-9a-f-]{36}$`))
  await accept(rahul, 'Dinner')
  await openNotification(meera, 'Review “Dinner”')
  await accept(meera, 'Dinner', true)
  // Hari is told it's approved, live.
  await page.goto(groupUrl)
  await expect(bell(page)).toHaveAccessibleName(/^Notifications, \d+ unread$/)
  await openNotification(page, '“Dinner” is approved')
  await expect(page).toHaveURL(new RegExp(`/app/groups/${groupId}/expenses/[0-9a-f-]{36}$`))

  // 6. It is in the group's ledger, as one balanced entry.
  await page.goto(`${groupUrl}/ledger`)
  const history = page.getByRole('region', { name: 'Transaction history' })
  await expect(history.locator('details').filter({ hasText: 'Dinner' }).locator('summary')).toContainText('Paid by you · 3 people₹900Approved')
  const { rows: entries } = await db.query(
    `select count(distinct j.id)::int as entries, sum(p.amount_paise)::int as total
       from public.journal_entries j join public.postings p on p.entry_id = j.id where j.group_id = $1`,
    [groupId],
  )
  expect(entries).toEqual([{ entries: 1, total: 0 }])

  // 7. Pocky works out who owes whom: Rahul and Meera each owe Hari ₹300.
  const settlements = page.getByRole('region', { name: 'Who owes whom' })
  await expect(settlements.locator('summary')).toHaveCount(2)
  await expect(settlements.locator('summary').filter({ hasText: 'Rahul Shah' })).toHaveText('Rahul Shah owes you₹300')
  await expect(settlements.locator('summary').filter({ hasText: 'Meera Iyer' })).toHaveText('Meera Iyer owes you₹300')
  await rahul.goto('/app')
  await expectFigure(rahul, /^You owe/, '₹300')
  await expectFigure(rahul, /^Total personal spending/, '₹300')

  // 8. Hari finalizes the group's expenses: Rahul and Meera are told what to pay.
  await page.goto(`${groupUrl}/settle`)
  const finalize = page.getByRole('region', { name: 'Finalize group expenses' })
  await expect(page.getByTestId('finalize-summary')).toContainText('₹600 in 2 payments.')
  await finalize.getByRole('button', { name: 'Finalize group expenses' }).click()
  await page.getByRole('dialog', { name: 'Finalize group expenses?' }).getByRole('button', { name: 'Finalize and settle up' }).click()
  const round = page.getByRole('region', { name: 'Round 1' })
  await expect(round).toBeVisible()
  await openNotification(rahul, /Time to settle up in .*Goa Trip/)
  await expect(rahul).toHaveURL(`${groupUrl}/settle`)

  // 9. Rahul pays; Hari is asked to confirm it, and does; Rahul is told it counts. Then Meera.
  const rahulsPart = await payHari(rahul)
  await openNotification(page, 'Did you get ₹300?')
  await expect(page).toHaveURL(/\/app\/settlements$/)
  await page.goto(`${groupUrl}/settle`)
  await round.getByRole('article', { name: 'Rahul Shah pays you' }).getByRole('button', { name: 'Confirm I got it' }).click()
  await expect(round.getByRole('article', { name: 'Rahul Shah pays you' })).toContainText('Paid₹300')
  await expect(rahulsPart).toContainText('Paid')
  await rahul.goto('/app/notifications')
  await expect(rahul.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: 'Unread: Hari Menon confirmed your ₹300 payment' })).toBeVisible()

  await openNotification(meera, /Time to settle up in .*Goa Trip/)
  await payHari(meera)
  await page.reload()
  await round.getByRole('article', { name: 'Meera Iyer pays you' }).getByRole('button', { name: 'Confirm I got it' }).click()
  await expect(finalize).toContainText('Everyone is settled up')

  // 10. Everyone's overview is where the books say: nobody owes anything, each spent their ₹300.
  for (const who of [rahul, meera]) {
    await who.goto('/app')
    await expectFigure(who, /^You owe/, '₹0')
    await expectFigure(who, /^Total personal spending/, '₹300')
  }
  await page.goto('/app')
  await expectFigure(page, /^You are owed/, '₹0')
  await expectFigure(page, /^Total personal spending/, '₹300')
  const { rows: books } = await db.query(
    `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
       from public.group_members m left join public.profiles p on p.id = m.user_id where m.group_id = $1 order by 1`,
    [groupId],
  )
  expect(books).toEqual([
    { name: 'Hari Menon', balance: 0 },
    { name: 'Meera Iyer', balance: 0 },
    { name: 'Rahul Shah', balance: 0 },
  ])

  // The notifications list: everything read at once.
  await page.goto('/app/notifications')
  await page.getByRole('button', { name: 'Mark all as read' }).click()
  await expect(page.getByRole('button', { name: 'Mark all as read' })).toBeDisabled()
  await expect(bell(page)).toHaveAccessibleName('Notifications, none unread')
  await expect(page.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: /^Unread:/ })).toHaveCount(0)

  await rahulContext.close()
  await meeraContext.close()
})

test('the personal journey: a budget, its warnings, the overview; then the data, and the account deleted', async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const phone = newPhone(createdPhones)
  await signUp(page, sink, phone, 'Sam Rao', '🐸')

  // A Food budget of ₹500.
  await page.goto('/app/budgets')
  await page.getByRole('region', { name: 'Budgets' }).getByRole('button', { name: 'Add budget' }).click()
  const dialog = page.getByRole('dialog', { name: 'New budget' })
  await dialog.getByLabel('For', { exact: true }).selectOption('food')
  await dialog.getByLabel('Budget', { exact: true }).fill('500')
  await dialog.getByRole('button', { name: 'Add budget' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  const spend = async (title: string, amount: string) => {
    await page.goto('/app/expenses/personal/new')
    await page.getByLabel('What was it for?').fill(title)
    await page.getByLabel('Amount').fill(amount)
    await choose(page.getByRole('radio', { name: /Food/ }))
    await choose(page.getByRole('group', { name: 'How did you pay?' }).getByRole('radio', { name: 'UPI' }))
    await page.getByRole('button', { name: 'Save expense' }).click()
    await expect(page).toHaveURL(/\/app\/expenses$/)
  }

  // ₹420 of it: warned at 84%; the notification leads to Budgets.
  await spend('Lunch', '420')
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread')
  await openNotification(page, 'Food budget at 84%')
  await expect(page).toHaveURL(/\/app\/budgets$/)
  await expect(page.getByRole('region', { name: 'Budgets' }).getByRole('listitem')).toContainText('₹420 of ₹500')

  // ₹100 more: reached.
  await spend('Snacks', '100')
  await expect(bell(page)).toHaveAccessibleName('Notifications, 1 unread')
  await page.goto('/app/notifications')
  await expect(page.getByRole('list', { name: 'Notifications' }).getByRole('button', { name: 'Unread: Food budget reached' })).toBeVisible()

  // The overview counts both.
  await page.goto('/app')
  await expectFigure(page, /^Total personal spending/, '₹520')
  await expectFigure(page, /^You owe/, '₹0')

  // A copy of everything Pocky keeps about Sam.
  await page.goto('/app/settings')
  const download = page.waitForEvent('download')
  await page.getByRole('region', { name: 'Your data' }).getByRole('button', { name: 'Download your data' }).click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/^pocky-data-\d{4}-\d{2}-\d{2}\.json$/)
  const stream = await file.createReadStream()
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(chunk as Buffer)
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  expect(data).toMatchObject({ format: 'pocky-export', profile: { full_name: 'Sam Rao' } })
  expect(data.personal_expenses.map((e: { title: string }) => e.title).sort()).toEqual(['Lunch', 'Snacks'])

  // Sam is in no group, so the account can go.
  const deletion = page.getByRole('region', { name: 'Delete account' })
  await deletion.getByRole('button', { name: 'Delete my account' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete your account?' })
  await confirm.getByLabel('Type DELETE to confirm').fill('DELETE')
  await confirm.getByRole('button', { name: 'Delete my account' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByText('Your account has been deleted. Thanks for using Pocky.')).toBeVisible()
  const { rows } = await db.query('select count(*)::int as n from auth.users where phone = $1', [authPhone(phone)])
  expect(rows).toEqual([{ n: 0 }])
  await page.goto('/app')
  await expect(page).toHaveURL(/\/login$/)
})
