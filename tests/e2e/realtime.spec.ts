import type { Page } from '@playwright/test'
import { authPhone } from '../integration/helpers'
import { expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * Two members in two browsers: what one does shows up for the other without reloading, through
 * the group's private Realtime channel, and it is still there after a reload.
 */
const feed = (page: Page) => page.getByRole('log', { name: 'Group activity' })
const liveBadge = (page: Page) => page.getByRole('region', { name: 'Activity' }).getByRole('status').first()

async function send(page: Page, groupName: string, text: string) {
  const box = page.getByRole('textbox', { name: `Message ${groupName}` })
  await box.fill(text)
  await box.press('Enter')
  await expect(box).toHaveValue('')
}

test('members see messages, money events and changes live, and they persist', async ({ page, browser, sink, db, createdPhones }) => {
  const bilalPhone = newPhone(createdPhones)
  const bilalContext = await browser.newContext({ viewport: page.viewportSize() })
  const bilal = await bilalContext.newPage()
  await signUp(bilal, sink, bilalPhone, 'Bilal Khan', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')

  // Asha creates a group and adds Bilal from the workspace's Invite button.
  await page.goto('/app/groups')
  await page.getByRole('button', { name: 'New group' }).click()
  const create = page.getByRole('dialog', { name: 'Create a group' })
  await create.getByLabel('Group name').fill('Goa Trip')
  await create.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Goa Trip' })).toBeVisible()
  const groupUrl = page.url()
  await page.getByRole('button', { name: 'Invite' }).click()
  const add = page.getByRole('dialog', { name: 'Add people' })
  await add.getByLabel('Mobile number').fill(nationalDigits(bilalPhone))
  await add.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.getByText("They joined Goa Trip. They're already on Pocky.")).toBeVisible()
  await add.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByRole('link', { name: '2 members' })).toBeVisible()

  // Bilal opens the group. Both are connected.
  await bilal.goto(groupUrl)
  await expect(bilal.getByRole('heading', { level: 1, name: 'Goa Trip' })).toBeVisible()
  await expect(liveBadge(page)).toContainText('Live')
  await expect(liveBadge(bilal)).toContainText('Live')
  await expect(bilal.getByText('No messages yet')).toBeVisible()

  // Messages go both ways without reloading, with who sent them and when.
  await send(page, 'Goa Trip', 'Villa booked for the 12th')
  const received = feed(bilal).getByRole('listitem').filter({ hasText: 'Villa booked for the 12th' })
  await expect(received).toBeVisible()
  await expect(received).toContainText('Asha Rao')
  await expect(received.locator('time')).toBeVisible()
  await expect(bilal.getByText('No messages yet')).toHaveCount(0)
  await expect(feed(page).getByText('Sending…')).toHaveCount(0)
  await send(bilal, 'Goa Trip', "Great, I'll sort the scooters")
  await expect(feed(page).getByText("Great, I'll sort the scooters")).toBeVisible()
  await expect(feed(page).getByRole('listitem').filter({ hasText: "Great, I'll sort the scooters" })).toContainText('Bilal Khan')

  // A money event, written the way the expense phase will write it, arrives as a card.
  const groupId = new URL(groupUrl).pathname.split('/').pop()
  await db.query(
    `insert into public.group_activity (group_id, actor_id, kind, details)
     select $1, u.id, 'expense_created', '{"amount_paise": 240000, "title": "Groceries"}'::jsonb from auth.users u where u.phone = $2`,
    [groupId, authPhone(bilalPhone)],
  )
  await expect(feed(page).getByRole('article', { name: 'Expense added' })).toContainText('Bilal Khan added an expense of ₹2,400 for “Groceries”')
  await expect(feed(bilal).getByRole('article', { name: 'Expense added' })).toContainText('You added an expense of ₹2,400 for “Groceries”')

  // Asha renames the group: Bilal's page follows.
  await page.getByRole('link', { name: /info & settings/i }).click()
  await page.getByRole('button', { name: 'Edit group' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit group' })
  await edit.getByLabel('Group name').fill('Goa 2026')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(bilal.getByRole('heading', { level: 1, name: 'Goa 2026' })).toBeVisible()
  await expect(feed(bilal).getByText('Asha Rao renamed the group to “Goa 2026”')).toBeVisible()

  // Everything is stored: a reload shows the same conversation.
  await bilal.reload()
  await expect(feed(bilal).getByText('Villa booked for the 12th')).toBeVisible()
  await expect(feed(bilal).getByText("Great, I'll sort the scooters")).toBeVisible()
  await expect(feed(bilal).getByRole('article', { name: 'Expense added' })).toBeVisible()
  await expect(liveBadge(bilal)).toContainText('Live')

  // Asha removes Bilal: his open page says so straight away.
  await page.getByRole('list', { name: 'Current members' }).getByRole('button', { name: /Bilal Khan/ }).click()
  await page.getByRole('dialog', { name: 'Bilal Khan' }).getByRole('button', { name: 'Remove from group' }).click()
  await page.getByRole('dialog', { name: 'Remove Bilal Khan?' }).getByRole('button', { name: 'Remove from group' }).click()
  await expect(page.getByText('Bilal Khan was removed from Goa 2026')).toBeVisible()
  await expect(bilal.getByRole('heading', { name: "You're no longer in Goa 2026" })).toBeVisible()
  await expect(bilal.getByText('Villa booked for the 12th')).toHaveCount(0)

  await bilalContext.close()
})
