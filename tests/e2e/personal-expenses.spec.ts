import type { Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { authPhone } from '../integration/helpers'
import { expect, newPhone, signUp, test } from './fixtures'

/**
 * Personal expense management (Phase 9A) in the real app against the local stack. Hari logs a
 * coffee at Starbucks: Food is suggested (a global rule), he picks Entertainment, and that's
 * remembered as his rule, suggested first next time. He adds a category of his own, records a
 * receipt as a personal expense, edits an expense (a new version, its history kept), filters his
 * history, sees his rules, and finds personal spending kept apart from group spending in his
 * ledger. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true })
}
const categories = (page: Page) => page.getByRole('group', { name: 'Category' })
const methods = (page: Page) => page.getByRole('group', { name: 'How did you pay?' })
const list = (page: Page) => page.getByRole('list', { name: 'Personal expenses' })

async function newExpense(page: Page) {
  await page.goto('/app/expenses')
  await page.getByRole('link', { name: 'Personal expense' }).first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Add a personal expense' })).toBeVisible()
}

test('personal expenses: suggestions that learn, your own categories, receipts, versions and filters', async ({ page, sink, db, createdPhones }) => {
  test.setTimeout(180_000)
  const phone = newPhone(createdPhones)
  await signUp(page, sink, phone, 'Hari Menon', '🦊')
  const { rows } = await db.query<{ id: string }>('select id from auth.users where phone = $1', [authPhone(phone)])
  const hari = rows[0]!.id

  // Starbucks: Food, says the global rule. Hari goes there for the music.
  await newExpense(page)
  await page.getByLabel('What was it for?').fill('Coffee')
  await page.getByLabel(/^Merchant/).fill('Starbucks')
  await expect(categories(page).getByRole('radio', { name: 'Food' })).toBeChecked()
  await expect(page.getByTestId('category-hint')).toHaveText('✨ “starbucks” is usually Food')
  await categories(page).getByRole('radio', { name: 'Entertainment' }).check({ force: true })
  await expect(page.getByTestId('category-hint')).toHaveText("✨ We'll remember Entertainment for Starbucks.")
  await page.getByLabel('Amount').fill('320')
  await methods(page).getByRole('radio', { name: 'UPI' }).check({ force: true })
  await shot(page, '1-correcting-a-suggestion')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page.getByText("🎬 Coffee added (₹320). We'll suggest 🎬 Entertainment for Starbucks from now on.")).toBeVisible()
  await expect(page).toHaveURL(/\/app\/expenses$/)

  // Next time, his rule comes first; and he paid the way he paid last time.
  await newExpense(page)
  await page.getByLabel(/^Merchant/).fill('starbucks')
  await expect(categories(page).getByRole('radio', { name: 'Entertainment' })).toBeChecked()
  await expect(page.getByTestId('category-hint')).toHaveText('✨ Your rule for “Starbucks”')
  await expect(methods(page).getByRole('radio', { name: 'UPI' })).toBeChecked()
  await page.getByLabel('What was it for?').fill('Frappuccino')
  await page.getByLabel('Amount').fill('280')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)

  // A category of his own.
  await newExpense(page)
  await page.getByRole('button', { name: 'New category' }).click()
  const dialog = page.getByRole('dialog', { name: 'New category' })
  await dialog.getByLabel('Name').fill('Pet care')
  await dialog.getByRole('button', { name: 'Add category' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(categories(page).getByRole('radio', { name: 'Pet care' })).toBeChecked()
  await page.getByLabel('What was it for?').fill('Vet')
  await page.getByLabel('Amount').fill('900')
  await methods(page).getByRole('radio', { name: 'Cash' }).check({ force: true })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)

  // A receipt he confirmed (scanned elsewhere in the tests), recorded as a personal expense.
  const bill = {
    merchant: 'Chai Point',
    date: null,
    receipt_number: null,
    payment_method: 'Paid by UPI',
    currency: 'INR',
    items: [{ name: 'Masala chai', quantity: 1, unit_price_minor: null, line_total_minor: 11500, uncertain: false }],
    charges: [],
    subtotal_minor: 11500,
    round_off_minor: null,
    total_minor: 11500,
    uncertain_fields: [],
  }
  await db.query('begin')
  await db.query("select set_config('request.jwt.claims', json_build_object('sub', $1::text, 'role', 'authenticated')::text, true)", [hari])
  await db.query('set local role authenticated')
  const created = await db.query<{ r: { id: string } }>('select public.create_receipt($1, $2::jsonb, null, null, null) as r', [randomUUID(), JSON.stringify(bill)])
  const receiptId = created.rows[0]!.r.id
  await db.query('select public.save_receipt($1, $2::jsonb, true)', [receiptId, JSON.stringify({ ...bill, date: new Date().toISOString().slice(0, 10) })])
  await db.query('commit')

  await page.goto(`/app/receipts/${receiptId}`)
  await page.getByRole('region', { name: 'Paid for yourself?' }).getByRole('link', { name: /Record as a personal expense/ }).click()
  await expect(page.getByLabel('What was it for?')).toHaveValue('Chai Point')
  await expect(page.getByLabel('Amount')).toHaveValue('115')
  await expect(methods(page).getByRole('radio', { name: 'UPI' })).toBeChecked()
  await expect(page.getByTestId('attached-receipt')).toContainText('Chai Point')
  await categories(page).getByRole('radio', { name: 'Food' }).check({ force: true })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)
  await page.goto(`/app/receipts/${receiptId}`)
  await expect(page.getByTestId('receipt-personal-expense')).toHaveText('Attached to one of your personal expenses.')
  await expect(page.getByRole('region', { name: 'Split it by item' })).toContainText('so it can’t be split in a group too')

  // Coffee was ₹360, not ₹320: a new version, the first kept.
  await page.goto('/app/expenses')
  await list(page).getByRole('link', { name: 'Edit Coffee' }).click()
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Version 1 (current)')
  await page.getByLabel('Amount').fill('360')
  await page.getByRole('button', { name: 'Save changes' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)
  await list(page).getByRole('link', { name: 'Edit Coffee' }).click()
  const history = page.getByRole('region', { name: 'History' })
  await expect(history.locator('[data-version="2"]')).toContainText('Version 2 (current)')
  await expect(history.locator('[data-version="2"]')).toContainText('Amount: ₹320 → ₹360')
  await expect(history.locator('[data-version="1"]')).toContainText('Coffee · ₹320')
  await shot(page, '2-versions')

  // The history, newest first, filtered.
  await page.goto('/app/expenses')
  const names = list(page).getByRole('link')
  await expect(names).toHaveCount(4)
  await expect(list(page).getByRole('link', { name: 'Edit Vet' })).toContainText('Pet care · Cash')
  const filters = page.getByRole('search', { name: 'Filter your expenses' })
  await filters.getByLabel('Category').selectOption('entertainment')
  await expect(names).toHaveCount(2)
  await expect(page).toHaveURL(/category=entertainment/)
  await filters.getByLabel('Lowest amount (₹)').fill('300')
  await expect(names).toHaveCount(1)
  await expect(page.getByRole('region', { name: 'Your personal expenses' })).toContainText('1 of 4 expenses match, ₹360 in all.')
  await shot(page, '3-history-filtered')
  await filters.getByRole('button', { name: /Clear filters/ }).click()
  await expect(names).toHaveCount(4)
  await filters.getByLabel('Paid by').selectOption('cash')
  await expect(names).toHaveText([/Vet/])

  // His rules.
  await page.goto('/app/expenses/categories')
  await expect(page.getByRole('list', { name: 'Your merchant rules' })).toContainText('StarbucksLearned when you changed a suggestion')
  await expect(page.getByRole('list', { name: 'Your categories' })).toContainText('Pet care1 expense')
  await shot(page, '4-categories-and-rules')

  // In his ledger: ₹360 + ₹280 + ₹900 + ₹115 of his own, nothing of a group's.
  await page.goto('/app/ledgers')
  const totals = page.getByRole('region', { name: 'In this view' })
  await expect(totals.locator('div', { hasText: 'Personal spending (just you)' }).last()).toContainText('₹1,655')
  await expect(totals.locator('div', { hasText: 'Group spending (your part)' }).last()).toContainText('₹0')

  // The database agrees: versions kept, the rule learned, the receipt attached.
  const { rows: versions } = await db.query(
    `select e.title, v.version, v.change, v.amount_paise::int as amount from public.personal_expense_versions v
       join public.personal_expenses e on e.id = v.expense_id where v.user_id = $1 order by e.created_at, v.version`,
    [hari],
  )
  expect(versions).toEqual([
    { title: 'Coffee', version: 1, change: 'created', amount: 32000 },
    { title: 'Coffee', version: 2, change: 'edited', amount: 36000 },
    { title: 'Frappuccino', version: 1, change: 'created', amount: 28000 },
    { title: 'Vet', version: 1, change: 'created', amount: 90000 },
    { title: 'Chai Point', version: 1, change: 'created', amount: 11500 },
  ])
  const { rows: rules } = await db.query('select merchant, category, origin from public.personal_merchant_rules where user_id = $1 order by merchant', [hari])
  expect(rules).toEqual(expect.arrayContaining([{ merchant: 'Starbucks', category: 'entertainment', origin: 'learned' }]))
  const { rows: attached } = await db.query('select e.title from public.receipts r join public.personal_expenses e on e.id = r.personal_expense_id where r.id = $1', [receiptId])
  expect(attached).toEqual([{ title: 'Chai Point' }])
})
