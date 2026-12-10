import type { Page } from '@playwright/test'
import { approveWaiting, expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Adding group expenses in the real app against the local stack: an equal split from the group's
 * Add expense button, a Dutch (item by item) expense from the + sheet, splits by percentage, exact
 * amounts and shares with what's left to assign as values are typed, the live breakdown (the
 * expense splitting engine in the browser), what's missing before saving, items that don't add up
 * to the total, and what the server saved (the same engine, in the create-group-expense Edge
 * Function). Runs on a phone and on desktop.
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
  // Each person's row (name, percentage, amount). The leftover paisa goes to the lowest membership
  // id, so which of the three pays ₹33.34 depends on the ids the database gave them.
  const shares = breakdown.getByRole('list', { name: "Each person's share" }).locator(':scope > li > div:first-child')
  await expect(shares).toHaveText([/You · paid\s*33\.3%\s*₹33\.3[34]$/, /Bilal Khan\s*33\.3%\s*₹33\.3[34]$/, /Esha\s*33\.3%\s*₹33\.3[34]$/])
  await expect(shares.filter({ hasText: '₹33.34' })).toHaveCount(1)
  await expect(breakdown.getByText('Shares add up to ₹100')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()

  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText('🛺 Cab to the airport added to Goa Trip. Everyone in it is asked to approve it')).toBeVisible()
  const money = page.getByRole('region', { name: 'Your money here' })
  // It counts once Bilal and Esha agree (Phase 8; in the app: approvals.spec.ts).
  await expect(money.getByRole('listitem').filter({ hasText: 'Pending expenses' })).toContainText('₹1001 expense awaiting approval')
  await expect(money.getByRole('listitem').filter({ hasText: 'Total group spending' })).toContainText('₹0')
  expect(await approveWaiting(db, groupId)).toBe(1)
  await page.reload()
  await expect(money.getByRole('listitem').filter({ hasText: 'Total group spending' })).toContainText('₹100')
  await expect(money.getByRole('listitem').filter({ hasText: 'You paid' })).toContainText('₹100')
  const feed = page.getByRole('log', { name: 'Group activity' })
  await expect(feed.getByRole('article', { name: 'Expense added' }).filter({ hasText: 'Cab to the airport' })).toContainText('Paid by you · Split equally · 3 people')

  // From the + sheet, while in the group: a Dutch expense that Bilal paid.
  if (testInfo.project.name === 'mobile') await page.getByRole('navigation', { name: 'Bottom' }).getByRole('button', { name: 'Add' }).click()
  else await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: 'Add expense' }).click()
  await page.getByRole('dialog', { name: 'Add to Pocky' }).getByRole('link', { name: /Add expense/ }).click()
  await expect(page).toHaveURL(new RegExp(`/app/expenses/new\\?group=${groupId}$`))

  await page.getByLabel('What was it for?').fill('Dinner at Thalassa')
  await page.getByLabel('Total amount').fill('800')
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

  // The items come to ₹850 but the total says ₹800: the difference is shown, no amounts, and
  // nothing is saved or adjusted.
  await expect(page.getByText('The items come to ₹850. They must add up to the total.')).toBeVisible()
  await expect(breakdown.getByTestId('split-status')).toHaveText('Items are ₹50 over the total')
  await expect(breakdown.getByTestId('remaining')).toHaveText('₹50')
  await expect(shares).toHaveText([/You\s*—$/, /Bilal Khan · paid\s*—$/, /Esha\s*—$/])
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(breakdown.getByRole('alert')).toContainText('The items come to ₹850: ₹50 more than the ₹800 total.')
  await expect(page).toHaveURL(/\/app\/expenses\/new/)

  await page.getByLabel('Total amount').fill('850')
  await expect(shares).toHaveText([/You\s*58\.8%\s*₹500$/, /Bilal Khan · paid\s*23\.5%\s*₹200$/, /Esha\s*17\.6%\s*₹150$/])
  await expect(breakdown.getByRole('list', { name: 'What you had' })).toHaveText(/Pasta\s*₹200\s*Beer ×2\s*₹300/)
  await expect(breakdown.getByText('Shares add up to ₹850')).toBeVisible()
  await page.getByRole('button', { name: 'Save expense' }).click()

  await expect(page).toHaveURL(groupUrl)
  expect(await approveWaiting(db, groupId)).toBe(1)
  await page.reload()
  await expect(money.getByRole('listitem').filter({ hasText: 'Total group spending' })).toContainText('₹950')
  await expect(money.getByRole('listitem').filter({ hasText: 'You paid' })).toContainText('₹100')
  await expect(feed.getByRole('article', { name: 'Expense added' }).filter({ hasText: 'Dinner at Thalassa' })).toContainText('Paid by Bilal Khan · Dutch, item by item · 3 people')

  // What the server saved: integer paise, exact shares, the items and who had them.
  const { rows: expenses } = await db.query(
    `select e.title, e.split_type, e.total_amount_paise::int as total,
            array_agg(p.share_paise::int order by p.position) as shares,
            (array_agg(p.share_paise::int order by p.member_id))[1] as lowest_id_share
       from public.expenses e join public.expense_participants p on p.expense_id = e.id
      where e.group_id = $1 group by e.id order by e.created_at`,
    [groupId],
  )
  expect(expenses).toEqual([
    { title: 'Cab to the airport', split_type: 'SPLIT', total: 10_000, shares: expect.arrayContaining([3334, 3333, 3333]), lowest_id_share: 3334 },
    { title: 'Dinner at Thalassa', split_type: 'DUTCH', total: 85_000, shares: [50_000, 20_000, 15_000], lowest_id_share: expect.any(Number) },
  ])
  expect([...expenses[0].shares].sort()).toEqual([3333, 3333, 3334])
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

test('splits by percentage, exact amounts and shares, with what is left to assign, and the server saves the same', async ({ page, sink, db, createdPhones }) => {
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')
  const groupUrl = await createGroup(page, 'Flat 4B')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Esha')
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Farid')
  const breakdown = page.getByRole('region', { name: 'Breakdown' })
  const shares = breakdown.getByRole('list', { name: "Each person's share" }).locator(':scope > li > div:first-child')
  const method = (name: string) => page.locator('label').filter({ hasText: new RegExp(`^${name}$`) }).click()
  const feed = page.getByRole('log', { name: 'Group activity' })

  // Percentages: they must make 100% before any amount is shown.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Asha Rao)')
  await page.getByLabel('What was it for?').fill('Rent')
  await page.getByLabel('Total amount').fill('1000.01')
  await method('Percentages')
  await expect(page.getByRole('radio', { name: 'Percentages' })).toBeChecked()
  const percentages = page.getByRole('group', { name: 'What percentage each?' })
  await percentages.getByLabel('Percentage for you').fill('50')
  await percentages.getByLabel('Percentage for Esha').fill('30')
  await percentages.getByLabel('Percentage for Farid').fill('15')
  await expect(percentages.getByTestId('values-status')).toHaveText('5% left to assign')
  await expect(breakdown.getByTestId('split-status')).toHaveText('5% left to assign')
  await expect(breakdown.getByTestId('percent-remaining')).toHaveText('5%')
  await expect(shares).toHaveText([/You · paid\s*—$/, /Esha\s*—$/, /Farid\s*—$/])
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(breakdown.getByRole('alert')).toContainText('The percentages add up to 95%: 5% short of 100%.')
  await percentages.getByLabel('Percentage for Farid').fill('20')
  await expect(percentages.getByTestId('values-status')).toHaveText('100% assigned')
  // ₹1,000.01: the leftover paisa to the largest remainder (yours, at 50%).
  await expect(shares).toHaveText([/You · paid\s*50%\s*₹500\.01$/, /Esha\s*30%\s*₹300$/, /Farid\s*20%\s*₹200$/])
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(feed.getByRole('article').filter({ hasText: 'Rent' })).toContainText('Paid by you · Split by percentage · 3 people')

  // Exact amounts: a paisa over is a paisa over.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Asha Rao)')
  await page.getByLabel('What was it for?').fill('Electricity')
  await page.getByLabel('Total amount').fill('999.99')
  await method('Exact amounts')
  const amounts = page.getByRole('group', { name: 'Who owes how much?' })
  await amounts.getByLabel('Amount for you').fill('333.33')
  await amounts.getByLabel('Amount for Esha').fill('333.33')
  await expect(amounts.getByTestId('values-status')).toHaveText('₹333.33 left to assign')
  await expect(breakdown.getByTestId('remaining')).toHaveText('₹333.33')
  await amounts.getByLabel('Amount for Farid').fill('333.34')
  await expect(amounts.getByTestId('values-status')).toHaveText('₹0.01 over the total')
  await amounts.getByLabel('Amount for Farid').fill('333.33')
  await expect(amounts.getByTestId('values-status')).toHaveText('All ₹999.99 assigned')
  await expect(shares).toHaveText([/You · paid\s*33\.3%\s*₹333\.33$/, /Esha\s*33\.3%\s*₹333\.33$/, /Farid\s*33\.3%\s*₹333\.33$/])
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(feed.getByRole('article').filter({ hasText: 'Electricity' })).toContainText('Split by exact amounts · 3 people')

  // Shares: one each to start; you count as two.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Asha Rao)')
  await page.getByLabel('What was it for?').fill('Groceries')
  await page.getByLabel('Total amount').fill('100')
  await method('Shares')
  const weights = page.getByRole('group', { name: 'How many shares each?' })
  await expect(weights.getByTestId('values-status')).toHaveText('3 shares in all')
  await weights.getByRole('button', { name: 'One more share for you' }).click()
  await expect(weights.getByTestId('values-status')).toHaveText('4 shares in all')
  await expect(shares).toHaveText([/You · paid · 2 shares\s*50\.0%\s*₹50$/, /Esha · 1 share\s*25\.0%\s*₹25$/, /Farid · 1 share\s*25\.0%\s*₹25$/])
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(feed.getByRole('article').filter({ hasText: 'Groceries' })).toContainText('Split by shares · 3 people')

  // What the server saved: the same amounts, and what they were worked out from.
  const { rows } = await db.query(
    `select e.title, e.split_type, e.total_amount_paise::int as total,
            array_agg(p.share_paise::int order by p.position) as shares,
            array_agg(p.percentage_basis_points order by p.position) as percentages,
            array_agg(p.share_count order by p.position) as counts
       from public.expenses e join public.expense_participants p on p.expense_id = e.id
      where e.group_id = $1 group by e.id order by e.created_at`,
    [groupId],
  )
  expect(rows).toEqual([
    { title: 'Rent', split_type: 'PERCENTAGE', total: 100_001, shares: [50_001, 30_000, 20_000], percentages: [5000, 3000, 2000], counts: [null, null, null] },
    { title: 'Electricity', split_type: 'UNEQUAL', total: 99_999, shares: [33_333, 33_333, 33_333], percentages: [null, null, null], counts: [null, null, null] },
    { title: 'Groceries', split_type: 'SHARES', total: 10_000, shares: [5000, 2500, 2500], percentages: [null, null, null], counts: [2, 1, 1] },
  ])
})
