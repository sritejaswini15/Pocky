import type { Page } from '@playwright/test'
import { expect, newPhone, signUp, test } from './fixtures'

const SECTIONS: [label: string, path: string, heading: string | RegExp][] = [
  ['Groups', '/app/groups', 'Groups'],
  ['Expenses', '/app/expenses', 'Expenses'],
  ['Budgets', '/app/budgets', 'Budgets and savings'],
  ['Ledgers', '/app/ledgers', 'Your ledger'],
  ['Settlements', '/app/settlements', 'Settlements'],
  ['Insights', '/app/insights', 'Insights'],
  ['Inbox', '/app/inbox', 'Inbox'],
  ['Settings', '/app/settings', 'Settings'],
  ['Dashboard', '/app', /^Hey Isha Kapoor/],
]

async function expectPage(page: Page, path: string, heading: string | RegExp) {
  await expect(page).toHaveURL(new RegExp(`${path.replace(/\//g, '\\/')}$`))
  await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
}

test('dashboard shows real profile data and no invented figures', async ({ page, sink, createdPhones }) => {
  await signUp(page, sink, newPhone(createdPhones), 'Isha Kapoor', '🦄')
  await expect(page.getByRole('heading', { level: 1, name: 'Hey Isha Kapoor 👋' })).toBeVisible()
  const today = await page.evaluate(() =>
    new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
  )
  await expect(page.getByText(today)).toBeVisible()

  const main = page.getByRole('main')
  for (const label of ['Available balance', 'Savings reserved', 'Total personal spending', 'You owe', 'You are owed', 'Pending approvals']) {
    await expect(main.getByText(label, { exact: true })).toBeVisible()
  }
  // Group balances are real (Phase 5A: the sums of your postings in your groups' ledgers), and so are
  // what you've spent (Phase 5B, from your personal ledger) and your savings (Phase 9B): ₹0 each with
  // nothing recorded. Pocky doesn't know your balance until you tell it, so there's no figure for
  // it, or for safe to spend: just a way to give it. Spending (Phase 10) is real too: nothing yet.
  const overview = main.getByRole('region', { name: 'Your money at a glance' })
  await expect(overview.getByRole('listitem').filter({ hasText: 'You owe' })).toHaveText(/^You owe\s*₹0$/)
  await expect(overview.getByRole('listitem').filter({ hasText: 'You are owed' })).toHaveText(/^You are owed\s*₹0$/)
  await expect(overview.getByRole('listitem').filter({ hasText: 'Total personal spending' })).toHaveText(/^Total personal spending\s*₹0$/)
  await expect(overview.getByRole('listitem').filter({ hasText: 'Savings reserved' })).toHaveText(/^Savings reserved\s*₹0$/)
  await expect(overview.getByRole('link', { name: 'Tell Pocky your balance' })).toBeVisible()
  await expect(main.getByRole('region', { name: 'Safe to spend' }).getByRole('link', { name: 'Set up' })).toBeVisible()
  expect(((await main.textContent()) ?? '').match(/₹/g)).toHaveLength(4)
  await expect(main.getByText("You're not in any groups yet")).toBeVisible()
  await expect(main.getByText('No activity yet')).toBeVisible()
  await expect(main.getByText('Not tracking yet')).toHaveCount(0)
  await expect(main.getByText('Nothing spent this week.')).toBeVisible()
  await expect(main.getByText('Nothing spent this month.')).toHaveCount(2)
  await expect(main.getByText('No overall monthly budget yet.')).toBeVisible()
})

test('every section is reachable, navigation is client-side, and the session survives', async ({ page, sink, createdPhones }, testInfo) => {
  await signUp(page, sink, newPhone(createdPhones), 'Isha Kapoor', '🦄')
  // A marker that only survives client-side navigation (a full page load would wipe it).
  await page.evaluate(() => ((window as unknown as { __spa: number }).__spa = 1))

  if (testInfo.project.name === 'mobile') {
    await expect(page.getByRole('complementary', { name: 'Sidebar' })).toBeHidden()
    const bottom = page.getByRole('navigation', { name: 'Bottom' })
    await expect(bottom).toBeVisible()
    for (const [label, path, heading] of [
      ['Groups', '/app/groups', 'Groups'],
      ['Insights', '/app/insights', 'Insights'],
      ['Profile', '/app/profile', 'Profile'],
      ['Dashboard', '/app', /^Hey Isha Kapoor/],
    ] as const) {
      await bottom.getByRole('link', { name: label }).click()
      await expectPage(page, path, heading)
    }
    // Everything else lives in the menu drawer.
    for (const [label, path, heading] of SECTIONS.filter(([l]) => !['Groups', 'Insights', 'Dashboard'].includes(l))) {
      await page.getByRole('button', { name: 'Open menu' }).click()
      const drawer = page.getByRole('dialog', { name: 'Menu' })
      await drawer.getByRole('link', { name: label, exact: true }).click()
      await expect(drawer).toBeHidden()
      await expectPage(page, path, heading)
    }
    // Central + opens the add sheet; every action works (see groups.spec.ts, expenses.spec.ts and receipts.spec.ts).
    await bottom.getByRole('button', { name: 'Add' }).click()
    const sheet = page.getByRole('dialog', { name: 'Add to Pocky' })
    await expect(sheet.getByText('Coming soon')).toHaveCount(0)
    await expect(sheet.getByRole('link', { name: /Add expense/ })).toHaveAttribute('href', '/app/expenses/new')
    await expect(sheet.getByRole('link', { name: /Scan bill/ })).toHaveAttribute('href', '/app/receipts/new')
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
  } else {
    await expect(page.getByRole('navigation', { name: 'Bottom' })).toBeHidden()
    const sidebar = page.getByRole('complementary', { name: 'Sidebar' })
    await expect(sidebar).toBeVisible()
    for (const [label, path, heading] of SECTIONS) {
      await sidebar.getByRole('link', { name: label, exact: true }).click()
      await expectPage(page, path, heading)
    }
    await sidebar.getByRole('link', { name: /Isha Kapoor/ }).click()
    await expectPage(page, '/app/profile', 'Profile')
    await sidebar.getByRole('link', { name: 'No transactions to classify' }).click()
    await expectPage(page, '/app/inbox', 'Inbox')
    await sidebar.getByRole('button', { name: 'Add expense' }).click()
    await expect(page.getByRole('dialog', { name: 'Add to Pocky' })).toBeVisible()
    await page.keyboard.press('Escape')
  }

  expect(await page.evaluate(() => (window as unknown as { __spa?: number }).__spa)).toBe(1)

  // A full reload on a nested route keeps the user signed in on that route.
  await page.goto('/app/settlements')
  await expectPage(page, '/app/settlements', 'Settlements')
  await page.reload()
  await expectPage(page, '/app/settlements', 'Settlements')
})

test('appearance setting persists across reloads', async ({ page, sink, createdPhones }) => {
  await signUp(page, sink, newPhone(createdPhones), 'Isha Kapoor', '🦄')
  await page.goto('/app/settings')
  await page.getByRole('radio', { name: 'Dark' }).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('radio', { name: 'System' }).click()
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/)
})
