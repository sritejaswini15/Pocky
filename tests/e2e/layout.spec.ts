import { expect, test } from '@playwright/test'

test.describe('desktop layout', () => {
  test('sign-in card is centred and readable on a wide screen', async ({ page }) => {
    await page.goto('/login')
    const heading = page.getByRole('heading', { name: 'Welcome to Pocky' })
    await expect(heading).toBeVisible()
    const card = page.locator('main > div').first()
    const box = await card.boundingBox()
    const viewport = page.viewportSize()!
    expect(box!.width).toBeLessThanOrEqual(380)
    expect(Math.abs(box!.x + box!.width / 2 - viewport.width / 2)).toBeLessThan(4)
    // Nunito is applied (from the design system).
    const font = await heading.evaluate((el) => getComputedStyle(el).fontFamily)
    expect(font).toContain('Nunito')
  })

  test('legal placeholder pages are reachable and clearly marked', async ({ page }) => {
    await page.goto('/login')
    await page.getByRole('link', { name: 'Terms' }).click()
    await expect(page).toHaveURL(/\/legal\/terms$/)
    await expect(page.getByText(/draft placeholder/i)).toBeVisible()
  })
})
