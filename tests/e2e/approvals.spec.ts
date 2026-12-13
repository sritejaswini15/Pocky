import type { Page } from '@playwright/test'
import { expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Expense approvals and disputes (Phase 8) in the real app against the local stack. Hari pays ₹900
 * for dinner for Hari, Rahul and Priya (invited by phone, not on Pocky). It's in nobody's balance
 * until everyone agrees. Rahul, in his own browser, finds it waiting for him with his part of it,
 * and asks for a correction with a note. Hari reads why and corrects it: version 2, which is
 * answered afresh while version 1 is kept. Rahul accepts; Priya accepts through a share link,
 * signed out, in a browser of her own; only then is it posted. Then Hari confirms a boat ride for
 * Priya himself, with his name on the record. Runs on a phone and on desktop.
 */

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

test('a shared expense is reviewed, disputed, corrected and approved, and counts only then', async ({ page, browser, sink, db, createdPhones }) => {
  // Three people in three browsers, about 20 page loads: like the other long journeys, more than the default minute.
  test.setTimeout(120_000)
  const rahulPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, rahulPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Priya')

  const balances = async () =>
    (
      await db.query(
        `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
           from public.group_members m left join public.profiles p on p.id = m.user_id
          where m.group_id = $1 order by 1`,
        [groupId],
      )
    ).rows
  const versions = async (title: string) =>
    (
      await db.query(
        `select v.version_number as version, v.status from public.expense_versions v join public.expenses e on e.id = v.expense_id
          where e.group_id = $1 and e.title = $2 order by 1`,
        [groupId, title],
      )
    ).rows

  // Hari pays ₹900 for dinner for the three of them: it waits for Rahul and Priya.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByRole('group', { name: /Split between/ }).getByRole('button', { pressed: true })).toHaveCount(3)
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Total amount').fill('900')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText(/Dinner added to Goa Trip\. Everyone in it is asked to approve it/)).toBeVisible()
  const feed = page.getByRole('log', { name: 'Group activity' })
  await expect(feed.getByRole('article').filter({ hasText: 'Dinner' })).toContainText('waiting for approval')
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 0 },
    { name: 'Priya', balance: 0 },
    { name: 'Rahul Shah', balance: 0 },
  ])

  // Rahul finds it waiting for him, with his part of it, and asks for a correction.
  await rahul.goto('/app/expenses')
  const rahulsReview = rahul.getByRole('region', { name: 'Waiting for you' }).getByRole('link', { name: 'Review Dinner in Goa Trip' })
  await expect(rahulsReview).toContainText('Waiting for your answer · your share ₹300')
  await rahulsReview.click()
  await expect(rahul).toHaveURL(new RegExp(`/app/groups/${groupId}/expenses/[0-9a-f-]{36}$`))
  const expenseUrl = rahul.url()
  await expect(rahul.getByText(/^Waiting for answers: it isn.t in anyone.s balance until everyone in it agrees/)).toBeVisible()
  await expect(rahul.getByRole('region', { name: 'Your part' }).getByTestId('amount-owed')).toContainText('You owe Hari Menon ₹300')
  const rahulsAnswer = rahul.getByRole('region', { name: 'Your answer' })
  await rahulsAnswer.getByRole('radio', { name: /^Ask for a correction/ }).check()
  await rahulsAnswer.getByLabel('What should change?').fill('I only had the soup')
  await rahulsAnswer.getByLabel(/Your share should be/).fill('100')
  await rahulsAnswer.getByRole('button', { name: 'Ask for a correction' }).click()
  await expect(rahul.getByText('Sent. Hari Menon can correct it.')).toBeVisible()
  await expect(rahul.getByText(/^Disputed: it isn.t in anyone.s balance until Hari Menon corrects it/)).toBeVisible()

  // Hari has it to fix, sees why, and corrects it.
  await page.goto('/app/expenses')
  const harisReview = page.getByRole('region', { name: 'Waiting for you' }).getByRole('link', { name: 'Review Dinner in Goa Trip' })
  await expect(harisReview).toContainText('Disputed: yours to correct')
  await harisReview.click()
  await expect(page).toHaveURL(expenseUrl)
  const answers = page.getByRole('region', { name: 'Who has answered' })
  const line = (name: string) => answers.locator('[data-approver]').filter({ hasText: name })
  await expect(answers).toContainText('1 of 3 agreed')
  await expect(line('Rahul Shah')).toContainText('“I only had the soup”')
  await expect(line('Rahul Shah')).toContainText('Suggests a share of ₹100 (now ₹300)')
  await page.getByRole('link', { name: 'Correct it' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Correct an expense' })).toBeVisible()
  await expect(page.getByLabel('Total amount')).toHaveValue('900')
  await page.locator('label').filter({ hasText: /^Exact amounts$/ }).click()
  const amounts = page.getByRole('group', { name: 'Who owes how much?' })
  await amounts.getByLabel('Amount for you').fill('400')
  await amounts.getByLabel('Amount for Rahul Shah').fill('100')
  await amounts.getByLabel('Amount for Priya').fill('400')
  await page.getByLabel(/What changed\?/).fill('Rahul only had the soup')
  await page.getByRole('button', { name: 'Send correction' }).click()
  await expect(page.getByText('Dinner: version 2 sent. Waiting for answers.')).toBeVisible()
  await expect(page).toHaveURL(expenseUrl)
  // Version 1 is kept, with the answers it had.
  const history = page.getByRole('region', { name: 'History' })
  await expect(history).toContainText('What changed: “Rahul only had the soup”')
  await expect(history).toContainText('Replaced by a correction')
  expect(await versions('Dinner')).toEqual([
    { version: 1, status: 'superseded' },
    { version: 2, status: 'pending' },
  ])
  expect((await balances()).map((b) => b.balance)).toEqual([0, 0, 0])

  // Rahul answers version 2 afresh.
  await rahul.reload()
  await expect(rahul.getByRole('region', { name: 'Your part' }).getByTestId('amount-owed')).toContainText('You owe Hari Menon ₹100')
  await rahulsAnswer.getByRole('radio', { name: /^Accept/ }).check()
  await rahulsAnswer.getByRole('button', { name: 'Accept' }).click()
  await expect(rahul.getByText('You accepted Dinner')).toBeVisible()

  // Priya isn't on Pocky: Hari sends her a link to this expense alone.
  await page.reload()
  await expect(answers).toContainText('2 of 3 agreed')
  await line('Priya').getByRole('button', { name: 'Share link' }).click()
  const shareUrl = await line('Priya').getByRole('textbox', { name: /Send this to Priya/ }).inputValue()
  expect(shareUrl).toMatch(/\/review#[A-Za-z0-9_-]{43}$/)

  const priyaContext = await browser.newContext({ viewport: page.viewportSize() })
  const priya = await priyaContext.newPage()
  await priya.goto(shareUrl)
  // The token leaves the address bar at once.
  await expect(priya).toHaveURL(/\/review$/)
  await expect(priya.getByText(/Hi Priya\. Hari Menon asked you to check your part of this expense/)).toBeVisible()
  await expect(priya.getByTestId('amount-owed')).toContainText('You owe Hari Menon ₹400')
  await priya.getByRole('radio', { name: /^Accept/ }).check()
  await priya.getByRole('button', { name: 'Accept' }).click()
  await expect(priya.getByText('Thanks! Everyone agreed, so the expense is approved.')).toBeVisible()

  // Approved: only now is it in the balances, as version 2 has it.
  await page.reload()
  await expect(page.getByText(/^Approved: everyone in it agreed to version 2/)).toBeVisible()
  await expect(line('Priya')).toContainText('Priya, through a share link')
  expect(await versions('Dinner')).toEqual([
    { version: 1, status: 'superseded' },
    { version: 2, status: 'approved' },
  ])
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 50_000 },
    { name: 'Priya', balance: -40_000 },
    { name: 'Rahul Shah', balance: -10_000 },
  ])

  // A boat ride for Hari and Priya: Hari confirms it for her, and the record says he did.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  const who = page.getByRole('group', { name: /Split between/ })
  await who.getByRole('button', { name: /Rahul Shah/ }).click()
  await expect(who.getByRole('button', { pressed: true })).toHaveCount(2)
  await page.getByLabel('What was it for?').fill('Boat')
  await page.getByLabel('Total amount').fill('400')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await feed.getByRole('link', { name: 'Open expense: Boat' }).click()
  await line('Priya').getByRole('button', { name: 'Confirm for Priya' }).click()
  await expect(page.getByText('Confirmed for Priya: everyone agreed')).toBeVisible()
  await expect(line('Priya')).toContainText('confirmed for Priya by Hari Menon')
  const { rows: onBehalf } = await db.query(
    `select a.via, p.full_name from public.expense_approvals a
       join public.expenses e on e.id = a.expense_id
       join public.group_members m on m.id = a.member_id
       join public.profiles p on p.id = a.responded_by
      where e.group_id = $1 and e.title = 'Boat' and m.invited_name = 'Priya'`,
    [groupId],
  )
  expect(onBehalf).toEqual([{ via: 'on_behalf', full_name: 'Hari Menon' }])
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 70_000 },
    { name: 'Priya', balance: -60_000 },
    { name: 'Rahul Shah', balance: -10_000 },
  ])

  await priyaContext.close()
  await rahulContext.close()
})
