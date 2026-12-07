import type { Page } from '@playwright/test'
import { expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Adding group expenses in the real app against the local stack: an equal split from the group's
 * Add expense button, a Dutch (item by item) expense from the + sheet, the live breakdown, what's
 * missing before saving, and what the group shows afterwards. Runs on a phone and on desktop.
 */

async function signOut(page: Page) {
  await page.goto('/app/profile')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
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
    // Not on Pocky yet: invited, with a link to send them.
    await page.getByRole('dialog', { name: 'Send the invitation' }).getByRole('button', { name: 'Done' }).click()
  } else {
    // On Pocky: they're in at once, and the form clears for the next number.
    await expect(dialog.getByLabel('Mobile number')).toHaveValue('')
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('adds an equal split and a Dutch expense to a group, and the group shows them', async ({ page, sink, db, createdPhones }, testInfo) => {
  const bilalPhone = newPhone(createdPhones)
  await signUp(page, sink, bilalPhone, 'Bilal Khan', '🐼')
  await signOut(page)
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, bilalPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Esha')

  // From the group: Add expense, with the group chosen, you as the payer and everyone in.
  await page.goto(groupUrl)
  await page.getByRole('link', { name: 'Add expense' }).click()
  await expect(page).toHaveURL(new RegExp(`/app/expenses/new\\?group=${groupId}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Add an expense' })).toBeVisible()
  await expect(page.getByLabel('Group')).toHaveValue(groupId)
  await expect(page.getByLabel('Paid by')).toHaveValue(/.+/)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Asha Rao)')
  const who = page.getByRole('group', { name: /Split between/ })
  await expect(who.getByRole('button', { pressed: true })).toHaveCount(3)

  // Saving too early says what's missing and saves nothing.
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page.getByLabel('What was it for?')).toBeFocused()
  const breakdown = page.getByRole('region', { name: 'Breakdown' })
  await expect(breakdown.getByRole('alert')).toContainText('Give the expense a title.')

  await page.getByLabel('What was it for?').fill('Cab to the airport')
  await page.getByLabel('Total amount').fill('100')
  await page.locator('label').filter({ hasText: 'Travel' }).click()
  await expect(page.getByRole('radio', { name: 'Travel' })).toBeChecked()
  const shares = breakdown.getByRole('list', { name: "Each person's share" }).getByRole('listitem')
  await expect(shares).toHaveText([/You · paid\s*₹33\.34$/, /Bilal Khan\s*₹33\.33$/, /Esha\s*₹33\.33$/])
  await expect(breakdown.getByText('Shares add up to ₹100')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()

  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText('🛺 Cab to the airport added to Goa Trip')).toBeVisible()
  const money = page.getByRole('region', { name: 'Your money here' })
  await expect(money.getByRole('listitem').filter({ hasText: 'Total group spending' })).toContainText('₹100')
  await expect(money.getByRole('listitem').filter({ hasText: 'You paid' })).toContainText('₹100')
  const feed = page.getByRole('log', { name: 'Group activity' })
  await expect(feed.getByRole('article').filter({ hasText: 'Cab to the airport' })).toContainText('Paid by you · Split equally · 3 people')

  // From the + sheet, while in the group: a Dutch expense that Bilal paid.
  if (testInfo.project.name === 'mobile') await page.getByRole('navigation', { name: 'Bottom' }).getByRole('button', { name: 'Add' }).click()
  else await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'Add expense' }).click()
  await page.getByRole('dialog', { name: 'Add to Pocky' }).getByRole('link', { name: /Add expense/ }).click()
  await expect(page).toHaveURL(new RegExp(`/app/expenses/new\\?group=${groupId}$`))

  await page.getByLabel('What was it for?').fill('Dinner at Thalassa')
  await page.getByLabel('Paid by').selectOption({ label: 'Bilal Khan' })
  await page.getByRole('tab', { name: /Dutch/ }).click()
  await expect(page.getByRole('tab', { name: /Dutch/ })).toHaveAttribute('aria-selected', 'true')

  await page.getByLabel('What was it?').fill('Pasta')
  const pasta = page.getByRole('listitem', { name: 'Pasta' })
  await pasta.getByLabel('Price').fill('400')
  const pastaWho = pasta.getByRole('group', { name: 'Who had it?' })
  await pastaWho.getByRole('button', { name: 'You' }).click()
  await pastaWho.getByRole('button', { name: 'Bilal Khan' }).click()

  await page.getByRole('button', { name: 'Add item' }).click()
  await page.getByLabel('What was it?').nth(1).fill('Beer')
  const beer = page.getByRole('listitem', { name: 'Beer' })
  await beer.getByLabel(/^Price/).fill('150')
  await beer.getByLabel('Beer quantity').fill('3')
  await beer.getByRole('radio', { name: 'By quantity' }).click()
  const beerWho = beer.getByRole('group', { name: 'Who had how many?' })
  await beerWho.getByRole('button', { name: 'One more Beer for you' }).click()
  await beerWho.getByRole('button', { name: 'One more Beer for you' }).click()
  await beerWho.getByRole('button', { name: 'One more Beer for Esha' }).click()
  await expect(beerWho.getByText('All 3 assigned')).toBeVisible()

  await expect(page.getByLabel('Total amount')).toHaveText('₹850')
  await expect(shares).toHaveText([/You\s*₹500$/, /Bilal Khan · paid\s*₹200$/, /Esha\s*₹150$/])
  await expect(breakdown.getByText('Shares add up to ₹850')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()

  await expect(page).toHaveURL(groupUrl)
  await expect(money.getByRole('listitem').filter({ hasText: 'Total group spending' })).toContainText('₹950')
  await expect(money.getByRole('listitem').filter({ hasText: 'You paid' })).toContainText('₹100')
  await expect(feed.getByRole('article').filter({ hasText: 'Dinner at Thalassa' })).toContainText('Paid by Bilal Khan · Dutch, item by item · 3 people')

  // What the database stored: integer paise, exact shares, the items and who had them.
  const { rows: expenses } = await db.query(
    `select e.title, e.split_type, e.total_amount_paise::int as total,
            array_agg(p.share_paise::int order by p.position) as shares
       from public.expenses e join public.expense_participants p on p.expense_id = e.id
      where e.group_id = $1 group by e.id order by e.created_at`,
    [groupId],
  )
  expect(expenses).toEqual([
    { title: 'Cab to the airport', split_type: 'SPLIT', total: 10_000, shares: [3334, 3333, 3333] },
    { title: 'Dinner at Thalassa', split_type: 'DUTCH', total: 85_000, shares: [50_000, 20_000, 15_000] },
  ])
  const { rows: items } = await db.query(
    `select i.name, i.quantity, i.split_method, array_agg(c.units order by c.share_paise desc) as units, array_agg(c.share_paise::int order by c.share_paise desc) as shares
       from public.expense_items i join public.expense_item_consumers c on c.item_id = i.id
       join public.expenses e on e.id = i.expense_id
      where e.group_id = $1 group by i.id order by i.position`,
    [groupId],
  )
  expect(items).toEqual([
    { name: 'Pasta', quantity: 1, split_method: 'equal', units: [null, null], shares: [20_000, 20_000] },
    { name: 'Beer', quantity: 3, split_method: 'units', units: [2, 1], shares: [30_000, 15_000] },
  ])
})
