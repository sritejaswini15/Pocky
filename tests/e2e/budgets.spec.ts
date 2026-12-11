import type { Page } from '@playwright/test'
import { expect, newPhone, signUp, test } from './fixtures'

/**
 * Budgets, savings and safe to spend (Phase 9B) in the real app against the local stack. Hari
 * starts from the dashboard, which asks for his balance before it says what's safe to spend. He
 * gives it, with his income and a plan to set aside 20% of it, then adds a Food budget, spends
 * most of it (warned at 80%), sets this month's savings aside, adds his rent (safe to spend falls
 * below his alert) and marks it paid, recording it as an expense: safe to spend stays the same,
 * the rent counted once. The dashboard shows the same figures. Runs on a phone and on desktop.
 *
 * POCKY_SHOTS=<dir> saves full-page screenshots there along the way, for reviewing the layout.
 */

const shot = async (page: Page, name: string) => {
  const dir = process.env.POCKY_SHOTS
  if (dir) await page.screenshot({ path: `${dir}/${test.info().project.name}-${name}.png`, fullPage: true })
}
const alerts = (page: Page) => page.getByRole('list', { name: 'Alerts' })

test('budgets, savings and safe to spend, from your balance to a bill paid', async ({ page, sink, createdPhones }) => {
  test.setTimeout(180_000)
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')

  // The dashboard asks for what he has before it says what's safe to spend.
  const card = page.getByRole('region', { name: 'Safe to spend' })
  await expect(page.getByRole('region', { name: 'Your money at a glance' }).getByRole('link', { name: 'Tell Pocky your balance' })).toBeVisible()
  await card.getByRole('link', { name: 'Set up' }).click()
  await expect(page).toHaveURL(/\/app\/budgets\/setup$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Your starting point' })).toBeVisible()
  await page.getByLabel('What you have now').fill('30,000')
  await page.getByLabel('Monthly income (optional)').fill('50000')
  await page.getByLabel('Monthly savings target').fill('10000')
  await page.getByRole('radio', { name: 'A % of my income' }).check({ force: true })
  await page.getByLabel('Percentage of your income').fill('20')
  await expect(page.getByText("That's ₹10,000 a month.")).toBeVisible()
  await page.getByLabel('Warn me when safe to spend falls below (optional)').fill('5000')
  await shot(page, '1-starting-point')
  await page.getByRole('button', { name: 'Save' }).click()
  await expect(page).toHaveURL(/\/app\/budgets$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Budgets and savings' })).toBeVisible()
  await expect(page.getByTestId('safe-to-spend')).toHaveText(/₹30,000/)

  // A Food budget of ₹500.
  const budgets = page.getByRole('region', { name: 'Budgets' })
  await budgets.getByRole('button', { name: 'Add budget' }).click()
  let dialog = page.getByRole('dialog', { name: 'New budget' })
  await dialog.getByLabel('For', { exact: true }).selectOption('food')
  await dialog.getByLabel('Budget', { exact: true }).fill('500')
  await dialog.getByRole('button', { name: 'Add budget' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // Lunch: ₹420 of it.
  await page.goto('/app/expenses/personal/new')
  await page.getByLabel('What was it for?').fill('Lunch')
  await page.getByLabel('Amount').fill('420')
  await page.getByRole('radio', { name: /Food/ }).check({ force: true })
  await page.getByRole('group', { name: 'How did you pay?' }).getByRole('radio', { name: 'UPI' }).check({ force: true })
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(/\/app\/expenses$/)
  await page.goto('/app/budgets')
  await expect(budgets.getByRole('listitem')).toContainText('₹420 of ₹500')
  await expect(budgets.getByRole('progressbar', { name: '🍜 Food: budget used' })).toHaveAttribute('aria-valuenow', '84')
  await expect(alerts(page)).toContainText('🍜 Food: 84% of the budget used')
  await expect(page.getByTestId('safe-to-spend')).toHaveText(/₹29,580/)

  // This month's savings, set aside.
  const savings = page.getByRole('region', { name: 'Savings' })
  await savings.getByRole('button', { name: 'Set aside ₹10,000' }).click()
  dialog = page.getByRole('dialog', { name: 'Set money aside' })
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('10000')
  await dialog.getByRole('button', { name: 'Set aside' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(savings.getByTestId('savings-reserved')).toHaveText(/₹10,000/)
  await expect(savings.getByText('🎉 Target reached this month.')).toBeVisible()
  await expect(page.getByTestId('safe-to-spend')).toHaveText(/₹19,580/)

  // Rent due today: safe to spend falls below his ₹5,000 alert.
  const bills = page.getByRole('region', { name: 'Upcoming bills' })
  await bills.getByRole('button', { name: 'Add bill' }).click()
  dialog = page.getByRole('dialog', { name: 'New bill' })
  await dialog.getByLabel('Name', { exact: true }).fill('Rent')
  await dialog.getByLabel('Amount', { exact: true }).fill('15000')
  await dialog.getByLabel('Category', { exact: true }).selectOption('rent')
  await dialog.getByRole('button', { name: 'Add bill' }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('safe-to-spend')).toHaveText(/₹4,580/)
  await expect(alerts(page)).toContainText('Safe to spend is below ₹5,000')
  await shot(page, '2-budgets-and-savings')

  // Paid, and recorded as an expense: off his balance and out of the bills due. The rent is
  // counted once, so safe to spend doesn't change.
  await bills.getByRole('button', { name: 'Mark Rent paid' }).click()
  dialog = page.getByRole('dialog', { name: 'Mark Rent paid' })
  await expect(dialog.getByRole('checkbox', { name: 'Also add it to my personal expenses' })).toBeChecked()
  await dialog.getByRole('group', { name: 'How did you pay?' }).locator('label').filter({ hasText: 'Net banking' }).click()
  await expect(dialog.getByRole('radio', { name: 'Net banking' })).toBeChecked()
  await dialog.getByRole('button', { name: 'Mark paid' }).click()
  await expect(page.getByText(/Rent marked paid and added to your expenses\. Next due/)).toBeVisible()
  await expect(bills.getByRole('listitem')).toContainText('Next due')
  const how = page.getByLabel('How safe to spend is worked out')
  await expect(how).toContainText('₹14,580')
  await expect(page.getByTestId('safe-to-spend')).toHaveText(/₹4,580/)
  await shot(page, '3-rent-paid')

  // The dashboard agrees.
  await page.goto('/app')
  await expect(card.getByTestId('dashboard-safe-to-spend')).toHaveText(/₹4,580/)
  await expect(card).toContainText('Safe to spend is below ₹5,000')
  const overview = page.getByRole('region', { name: 'Your money at a glance' })
  await expect(overview.getByRole('listitem').filter({ hasText: 'Available balance' })).toHaveText(/₹14,580/)
  await expect(overview.getByRole('listitem').filter({ hasText: 'Savings reserved' })).toHaveText(/₹10,000/)
  await shot(page, '4-dashboard')

  // The rent is in his expenses, once.
  await page.goto('/app/expenses')
  await expect(page.getByRole('list', { name: 'Personal expenses' }).getByRole('listitem').filter({ hasText: 'Rent' })).toHaveCount(1)
})
