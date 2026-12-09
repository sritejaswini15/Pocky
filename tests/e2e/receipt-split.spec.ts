import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Splitting a scanned restaurant bill item by item in the real app against the local stack: Asha
 * scans the bill (Tesseract in the browser, as in receipts.spec.ts), confirms it, and splits it in
 * her group: who was there, who had each dish (one person, several equally, several by quantity),
 * the rest shared with everyone. The live preview (the bill splitter in the browser) shows each
 * person's items, tax, service charge, discount and round-off, and parts that add up exactly to
 * the bill's total; the split-receipt Edge Function works it out again from the stored receipt and
 * saves it as a group expense. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-split-${name}.png`, fullPage: true })
}

const photo = () => ({
  name: 'restaurant-gst.png',
  mimeType: 'image/png',
  buffer: readFileSync(join(import.meta.dirname, '..', 'fixtures', 'receipts', 'restaurant-gst.png')),
})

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
    await page.getByRole('dialog', { name: 'Send the invitation' }).getByRole('button', { name: 'Done' }).click()
  } else {
    await expect(dialog.getByLabel('Mobile number')).toHaveValue('')
    await dialog.getByRole('button', { name: 'Done' }).click()
  }
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

/** "₹1,234.56" → 123456 */
const paise = (text: string) => Math.round(Number(text.replace(/[^\d.]/g, '')) * 100)

test('a scanned restaurant bill, split item by item; the parts add up exactly to the total', async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(240_000)
  const bilalPhone = newPhone(createdPhones)
  await signUp(page, sink, bilalPhone, 'Bilal Khan', '🐼')
  await signOut(page)
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')
  const groupUrl = await createGroup(page, 'Dinner Club')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, bilalPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Esha')

  // Scan the bill on this device, check it and confirm it.
  await page.goto('/app/receipts/new')
  await page.getByLabel('Receipt photo', { exact: true }).setInputFiles(photo())
  await page.getByRole('button', { name: 'Read receipt' }).click()
  await expect(page).toHaveURL(/\/app\/receipts\/[0-9a-f-]{36}$/, { timeout: 120_000 })
  const receiptId = page.url().split('/').pop()!
  const form = page.getByRole('form', { name: 'Check the receipt' })
  await expect(form.getByRole('textbox', { name: 'Total', exact: true })).toHaveValue('1752.00')
  const unsure = form.getByRole('button', { name: /looks right$/ })
  while ((await unsure.count()) > 0) await unsure.first().click()
  await page.getByRole('button', { name: 'Confirm bill' }).click()
  await expect(page.getByText('✅ Receipt confirmed')).toBeVisible()

  // Split it by item, in her only group: she paid, everyone was there.
  await page.getByRole('link', { name: /Split by item/ }).click()
  await expect(page).toHaveURL(new RegExp(`/app/receipts/${receiptId}/split$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Split by item' })).toBeVisible()
  await expect(page.getByLabel('Group')).toHaveValue(groupId)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Asha Rao)')
  await expect(page.getByLabel('What was it for?')).toHaveValue('SPICE GARDEN FAMILY RESTAURANT')
  await expect(page.getByRole('group', { name: 'Who was there?' }).getByRole('button', { pressed: true })).toHaveCount(3)
  const preview = page.getByRole('region', { name: 'Who owes what' })
  await expect(preview.getByTestId('split-total')).toHaveText('₹1,752')
  await expect(preview.getByTestId('split-status')).toHaveText('6 items still to give out (₹1,770)')
  await shot(page, '1-start')

  const whoHad = (item: string) => page.getByRole('group', { name: `Who had ${item}?` })
  const give = async (item: string, ...people: (string | RegExp)[]) => {
    for (const p of people) await whoHad(item).getByRole('button', { name: p }).click()
  }
  // Paneer: Asha and Bilal, equally. Naan (6): all three by quantity, 3 · 2 · 1. Biryani: Esha.
  await give('Paneer Butter Masala', 'You', /Bilal/)
  await give('Butter Naan', 'Everyone')
  const naan = page.getByRole('group', { name: 'How is Butter Naan shared?' })
  await naan.locator('label').filter({ hasText: 'By quantity' }).click()
  await expect(naan.getByRole('textbox', { name: 'Butter Naan: your quantity' })).toHaveValue('2')
  await naan.getByRole('button', { name: 'More Butter Naan for You' }).click()
  await naan.getByRole('button', { name: 'Less Butter Naan for Esha' }).click()
  await expect(naan.getByText('6 of 6 given out')).toBeVisible()
  await give('Veg Biryani', /Esha/)
  // The rest (papad, soda, jamun): everyone.
  await page.getByRole('button', { name: 'Share the rest with everyone' }).click()
  await expect(whoHad('Gulab Jamun').getByRole('button', { name: 'Everyone', pressed: true })).toBeVisible()

  // The preview: each person's part, adding up exactly to the bill.
  await expect(preview.getByTestId('split-adds-up')).toHaveText("Adds up to ₹1,752, the bill's total")
  const cards: Locator = preview.getByTestId('split-person')
  await expect(cards).toHaveCount(3)
  const totals = await preview.getByTestId('split-person-total').allTextContents()
  expect(totals.reduce((sum, t) => sum + paise(t), 0)).toBe(175200)
  const mine = cards.filter({ hasText: 'You' }).first()
  for (const line of ['Paneer Butter Masala', 'shared by 2', 'Butter Naan', '3 of 6', 'Subtotal', 'Tax', 'Service charge', 'Discount', 'Round-off', 'Owes']) {
    await expect(mine).toContainText(line)
  }
  await shot(page, '2-split')

  await page.getByRole('button', { name: 'Add to Dinner Club' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText('🍜 SPICE GARDEN FAMILY RESTAURANT added to Dinner Club')).toBeVisible()
  const feed = page.getByRole('log', { name: 'Group activity' })
  await expect(feed.getByRole('article').filter({ hasText: 'SPICE GARDEN FAMILY RESTAURANT' })).toContainText('Paid by you · Split by receipt items · 3 people')
  await shot(page, '3-group')

  // Stored: a group expense of the bill's total, everyone's share as the preview showed it.
  const expense = await db.query<{ id: string; split_type: string; total_amount_paise: string }>(
    'select e.id, e.split_type, e.total_amount_paise from public.expenses e join public.receipts r on r.expense_id = e.id where r.id = $1',
    [receiptId],
  )
  expect(expense.rows[0]).toMatchObject({ split_type: 'RECEIPT', total_amount_paise: '175200' })
  const shares = await db.query<{ share_paise: string }>('select share_paise from public.expense_participants where expense_id = $1 order by position', [
    expense.rows[0]!.id,
  ])
  expect(shares.rows.map((r) => Number(r.share_paise))).toEqual(totals.map(paise))
  const bill = await db.query<{ items: string; charges: string }>(
    'select (select sum(amount_paise) from public.expense_bill_items where expense_id = $1) as items, (select sum(amount_paise) from public.expense_bill_charges where expense_id = $1) as charges',
    [expense.rows[0]!.id],
  )
  expect(Number(bill.rows[0]!.items) + Number(bill.rows[0]!.charges)).toBe(175200)

  // The receipt says where it went, and can't be changed now.
  await page.goto(`/app/receipts/${receiptId}`)
  await expect(page.getByTestId('receipt-split-into')).toContainText('Split into “SPICE GARDEN FAMILY RESTAURANT” in Dinner Club.')
  await expect(page.getByRole('region', { name: 'The bill' }).getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await page.goto('/app/receipts')
  await expect(page.getByRole('region', { name: 'Your receipts' }).getByRole('link')).toContainText('Split')

  // The group's ledger explains each share, item by item.
  await page.goto(`${groupUrl}/ledger`)
  await expect(page.getByText('SPICE GARDEN FAMILY RESTAURANT').first()).toBeVisible()
  await shot(page, '4-ledger')
})
