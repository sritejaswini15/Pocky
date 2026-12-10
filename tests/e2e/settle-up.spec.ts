import type { Page } from '@playwright/test'
import type pg from 'pg'
import { approveWaiting, expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Finalizing a group's expenses and settling up in the real app against the local stack. Hari adds
 * his UPI ID, pays ₹900 for dinner for Hari, Rahul and Priya, and finalizes: round 1, Rahul and
 * Priya each pay him ₹300. Rahul, in his own browser, pays ₹100 now by UPI (his UPI app would open
 * with Hari's UPI ID; marking it paid is what records it), Hari confirms it, and Rahul pays the
 * other ₹200 by bank transfer. Hari records Priya's ₹300 in cash, and the round is settled, live on
 * both pages. Then round 2 is carried forward, and the history keeps both. Runs on a phone and on
 * desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-settle-${name}.png`, fullPage: true })
}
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

/** Adds an expense for everyone, and everyone agrees to it (Phase 8: approvals.spec.ts does that in the app). */
async function addExpense(page: Page, db: pg.Client, groupId: string, title: string, amount: string) {
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await page.getByLabel('What was it for?').fill(title)
  await page.getByLabel('Total amount').fill(amount)
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(new RegExp(`/app/groups/${groupId}$`))
  expect(await approveWaiting(db, groupId)).toBe(1)
}

test('the group finalizes its expenses, pays by the plan in parts, and settles up; a later round is carried forward', async ({ page, browser, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const rahulPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')

  // Hari adds his UPI ID, so people paying him can open their UPI app with it.
  await page.goto('/app/profile')
  const details = page.getByRole('region', { name: 'Payment details' })
  await details.getByRole('button', { name: 'Add UPI ID' }).click()
  await details.getByLabel('UPI ID').fill('Hari.Menon@OkAxis')
  await details.getByRole('button', { name: 'Save UPI ID' }).click()
  await expect(details.getByTestId('my-upi-id')).toHaveText('hari.menon@okaxis')
  await expect(details).toContainText('Pocky never asks for your UPI PIN')

  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, rahulPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Priya')
  await addExpense(page, db, groupId, 'Dinner', '900')

  // Hari finalizes: the proposed settlements, then round 1.
  await page.getByRole('region', { name: 'Your money here' }).getByRole('link', { name: 'Settle up' }).click()
  await expect(page).toHaveURL(`${groupUrl}/settle`)
  const finalize = page.getByRole('region', { name: 'Finalize group expenses' })
  const proposed = finalize.getByRole('list', { name: 'Proposed settlements' }).getByRole('listitem')
  await expect(proposed).toHaveCount(2)
  await expect(proposed.filter({ hasText: 'Rahul Shah pays you' })).toContainText('₹300')
  await expect(proposed.filter({ hasText: 'Priya pays you' })).toContainText('₹300')
  await expect(page.getByTestId('finalize-summary')).toContainText('₹600 in 2 payments.')
  await shot(page, '1-finalize')
  await finalize.getByRole('button', { name: 'Finalize group expenses' }).click()
  const confirm = page.getByRole('dialog', { name: 'Finalize group expenses?' })
  await expect(confirm.getByRole('list', { name: 'Settlements to save' }).getByRole('listitem')).toHaveCount(2)
  await confirm.getByRole('button', { name: 'Finalize and settle up' }).click()
  const round = page.getByRole('region', { name: 'Round 1' })
  await expect(round).toBeVisible()
  await expect(round.getByRole('article', { name: 'Rahul Shah pays you' })).toContainText('Not paid')
  await expect(round.getByRole('article', { name: 'Priya pays you' })).toContainText('Not paid')

  // Rahul sees his part: he pays ₹100 now, by UPI.
  await rahul.goto(`${groupUrl}/settle`)
  await expect(liveBadge(rahul).or(rahul.getByRole('region', { name: 'Round 1' }))).toBeVisible()
  const mine = rahul.getByRole('article', { name: 'You pay Hari Menon' })
  await expect(mine).toContainText('Not paid₹300')
  await mine.getByRole('button', { name: 'Pay ₹300' }).click()
  const pay = rahul.getByRole('dialog', { name: 'Pay Hari Menon' })
  await expect(pay.getByLabel('Amount')).toHaveValue('300')
  await pay.getByLabel('Amount').fill('100')
  await expect(pay).toContainText('A part payment: ₹200 will be left.')
  const upi = pay.getByTestId('upi-panel')
  await expect(upi).toContainText("Hari Menon's UPI ID: hari.menon@okaxis")
  await expect(upi.getByRole('link', { name: 'Open UPI app to pay ₹100' })).toHaveAttribute(
    'href',
    'upi://pay?pa=hari.menon@okaxis&pn=Hari%20Menon&am=100.00&cu=INR&tn=Pocky%3A%20Goa%20Trip%20round%201',
  )
  await expect(upi).toContainText("Opening your UPI app doesn't record the payment.")
  await expect(pay.getByLabel(/pin/i)).toHaveCount(0)
  await shot(rahul, '2-pay-upi')
  await pay.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(pay).toHaveCount(0)
  await expect(mine).toContainText('Waiting for confirmation')
  await expect(mine).toContainText('₹100 waiting for Hari Menon to confirm.')

  // Hari's page follows live; he confirms it. Rahul's page follows live too.
  const fromRahul = round.getByRole('article', { name: 'Rahul Shah pays you' })
  await expect(fromRahul).toContainText('Waiting for confirmation')
  await fromRahul.getByRole('button', { name: 'Confirm I got it' }).click()
  await expect(fromRahul).toContainText('Partly paid')
  await expect(fromRahul).toContainText('₹100 paid · ₹200 left')
  await expect(mine).toContainText('Partly paid')

  // Rahul pays the other ₹200 by bank transfer; Hari confirms.
  await mine.getByRole('button', { name: 'Pay ₹200' }).click()
  await pay.getByText('Bank transfer', { exact: true }).click()
  await expect(pay.getByTestId('upi-panel')).toHaveCount(0)
  await pay.getByLabel(/^Note/).fill('IMPS ref 5521')
  await pay.getByRole('button', { name: 'Mark as paid' }).click()
  await expect(pay).toHaveCount(0)
  await fromRahul.getByRole('button', { name: 'Confirm I got it' }).click()
  await expect(fromRahul).toContainText('Paid₹300')
  await expect(fromRahul).toContainText('₹300 paid · ₹0 left')
  await expect(fromRahul.getByRole('list')).toContainText('₹100by UPI on')
  await expect(fromRahul.getByRole('list')).toContainText('₹200by bank transfer on')
  await shot(page, '3-part-paid')

  // Priya (not on Pocky yet) pays Hari in cash; Hari records it, and the round is settled.
  await round.getByRole('article', { name: 'Priya pays you' }).getByRole('button', { name: "Record Priya's payment" }).click()
  const record = page.getByRole('dialog', { name: "Record Priya's payment" })
  await record.getByText('Cash', { exact: true }).click()
  await record.getByRole('button', { name: 'Record payment' }).click()
  await expect(finalize).toContainText('Everyone is settled up')
  const past = page.getByRole('region', { name: 'Past rounds' })
  await expect(past.locator('summary')).toHaveText([/^Round 1.*₹600Settled$/])
  await expect(rahul.getByRole('region', { name: 'Finalize group expenses' })).toContainText('Everyone is settled up')
  await shot(page, '4-settled')

  // Round 2: a cab, finalized, then carried forward to the next trip. The history keeps both.
  await addExpense(page, db, groupId, 'Cab', '600')
  await page.goto(`${groupUrl}/settle`)
  await finalize.getByRole('button', { name: 'Finalize group expenses' }).click()
  await confirm.getByRole('button', { name: 'Finalize and settle up' }).click()
  const round2 = page.getByRole('region', { name: 'Round 2' })
  await round2.getByRole('button', { name: 'Carry forward' }).click()
  const carry = page.getByRole('dialog', { name: 'Carry round 2 forward?' })
  await expect(carry).toContainText("₹400 of it hasn't been confirmed as paid.")
  await carry.getByRole('button', { name: 'Carry forward' }).click()
  await expect(finalize).toContainText('Round 2 was carried forward')
  await expect(past.locator('summary')).toHaveText([/^Round 2.*₹400Carried forward$/, /^Round 1.*₹600Settled$/])
  await past.locator('summary').first().click()
  await expect(past.locator('details').first()).toContainText('₹400 kept outstanding')
  await shot(page, '5-history')

  // The feed tells the story; the books are where the payments left them.
  await page.goto(groupUrl)
  const feed = page.getByRole('region', { name: 'Activity' })
  await expect(feed).toContainText("You finalized the group's expenses: ₹600 to settle in 2 payments")
  await expect(feed).toContainText('Everyone has paid: the round is settled (₹600)')
  await expect(feed).toContainText('You carried the round forward: ₹400 still to settle')

  const { rows: books } = await db.query(
    `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
       from public.group_members m left join public.profiles p on p.id = m.user_id
      where m.group_id = $1 order by 1`,
    [groupId],
  )
  expect(books).toEqual([
    { name: 'Hari Menon', balance: 40000 },
    { name: 'Priya', balance: -20000 },
    { name: 'Rahul Shah', balance: -20000 },
  ])
  const { rows: rounds } = await db.query('select number, status from public.settlement_rounds where group_id = $1 order by number', [groupId])
  expect(rounds).toEqual([
    { number: 1, status: 'settled' },
    { number: 2, status: 'carried_forward' },
  ])

  await rahulContext.close()
})
