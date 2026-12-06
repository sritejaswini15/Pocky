import type { Page } from '@playwright/test'
import { backdateOtp, expect, newPhone, requestCode, signUp, test, typeCode } from './fixtures'

async function signOut(page: Page) {
  await page.goto('/app/profile')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

/** The Create-a-group dialog: fills it in and submits. */
async function fillGroupForm(page: Page, { name, icon, colour, description }: { name: string; icon: string; colour: string; description?: string }) {
  const dialog = page.getByRole('dialog', { name: 'Create a group' })
  await expect(dialog.getByLabel('Group name')).toBeFocused()
  await dialog.getByLabel('Group name').fill(name)
  await dialog.getByRole('radio', { name: `Icon ${icon}` }).click()
  await dialog.getByRole('radio', { name: colour }).click()
  if (description) await dialog.getByLabel(/description/i).fill(description)
  return dialog.getByRole('button', { name: 'Create group' })
}

test('create, find, edit, archive and restore groups; they persist after signing out and back in', async ({ page, sink, db, createdPhones }) => {
  const phone = newPhone(createdPhones)
  await signUp(page, sink, phone, 'Meera Iyer', '🦊')

  // First group, from the dashboard's empty "Your groups" card. A double click creates one group.
  const overview = page.getByRole('region', { name: 'Your groups' })
  await overview.getByRole('button', { name: /create a group/i }).click()
  const submit = await fillGroupForm(page, { name: 'Goa Trip', icon: '🏖️', colour: 'Sky', description: 'Beach, scooters\nand sunsets' })
  await submit.dblclick()
  await expect(page).toHaveURL(/\/app\/groups\/[0-9a-f-]{36}$/)
  const goaUrl = page.url()
  await expect(page.getByRole('heading', { level: 1, name: 'Goa Trip' })).toBeVisible()
  await expect(page.getByRole('link', { name: '1 member' })).toBeVisible()
  await expect(page.getByRole('log', { name: 'Group activity' }).getByText('You created the group')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Your money here' })).toBeVisible()

  // The group's information panel.
  await page.getByRole('link', { name: /info & settings/i }).click()
  await expect(page).toHaveURL(/\/app\/groups\/[0-9a-f-]{36}\/info$/)
  await expect(page.getByRole('region', { name: 'About' }).getByText(/Created .* by you/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Members' }).getByText('Meera Iyer (you)')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Admins' }).getByText('Meera Iyer (you)')).toBeVisible()
  await page.getByRole('link', { name: 'Back to Goa Trip' }).click()
  await expect(page).toHaveURL(goaUrl)
  const { rows: created } = await db.query(
    `select g.name, g.theme, g.description, m.role
       from public.groups g join public.group_members m on m.group_id = g.id
       join auth.users u on u.id = m.user_id
      where u.phone = $1`,
    [phone.replace(/^\+/, '')],
  )
  expect(created).toEqual([{ name: 'Goa Trip', theme: 'sky', description: 'Beach, scooters\nand sunsets', role: 'admin' }])

  // Second group, from the Groups page.
  await page.getByRole('link', { name: 'All groups' }).click()
  await expect(page).toHaveURL(/\/app\/groups$/)
  await page.getByRole('button', { name: 'New group' }).click()
  await (await fillGroupForm(page, { name: 'Roommates', icon: '🏠', colour: 'Mint' })).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Roommates' })).toBeVisible()

  // Both are listed; search narrows the list.
  await page.goto('/app/groups')
  await expect(page.getByRole('article')).toHaveCount(2)
  await page.getByRole('searchbox', { name: 'Search groups' }).fill('room')
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Roommates' })).toBeVisible()
  await expect(page).toHaveURL(/\?q=room$/)

  // Rename Goa Trip from its info panel; the workspace's feed shows it.
  await page.goto(`${goaUrl}/info`)
  await page.getByRole('button', { name: 'Edit group' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit group' })
  await edit.getByLabel('Group name').fill('Goa 2026')
  await edit.getByRole('button', { name: 'Save changes' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Goa 2026' })).toBeVisible()
  await page.getByRole('link', { name: 'Back to Goa 2026' }).click()
  await expect(page.getByRole('log', { name: 'Group activity' }).getByText('You renamed the group to “Goa 2026”')).toBeVisible()

  // Archive Roommates: it leaves the active list and shows under Archived.
  await page.goto('/app/groups')
  await page.getByRole('link', { name: 'Roommates' }).click()
  await page.getByRole('link', { name: /info & settings/i }).click()
  await page.getByRole('button', { name: 'Archive group' }).click()
  await page.getByRole('dialog', { name: 'Archive Roommates?' }).getByRole('button', { name: 'Archive group' }).click()
  await expect(page.getByText(/this group is archived/i)).toBeVisible()
  await page.getByRole('link', { name: 'Back to Roommates' }).click()
  await expect(page.getByText('This group is archived, so new messages are off.')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Message Roommates' })).toHaveCount(0)
  await page.goto('/app/groups')
  await expect(page.getByRole('article')).toHaveCount(1)
  await page.getByRole('button', { name: /^Archived/ }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('article')).toContainText('Roommates')
  await expect(page.getByRole('article')).toContainText('Archived')

  // Sign out and back in: everything is still there.
  await signOut(page)
  await backdateOtp(db, phone, 120)
  await typeCode(page, await requestCode(page, sink, phone))
  await expect(page).toHaveURL(/\/app$/)
  await expect(page.getByRole('region', { name: 'Your groups' }).getByText('Goa 2026', { exact: true })).toBeVisible()
  await page.goto('/app/groups?status=all')
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(page.getByRole('article').filter({ hasText: 'Roommates' })).toContainText('Archived')
  await expect(page.getByRole('article').filter({ hasText: 'Goa 2026' })).toContainText('Active')

  // Restore it.
  await page.getByRole('link', { name: 'Roommates' }).click()
  await page.getByRole('link', { name: /info & settings/i }).click()
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Edit group' })).toBeVisible()
  const { rows } = await db.query(
    `select count(*)::int as n from public.groups g join auth.users u on u.id = g.created_by where u.phone = $1 and g.status = 'active'`,
    [phone.replace(/^\+/, '')],
  )
  expect(rows[0].n).toBe(2)
})

test("someone else's group can't be opened, even with its link", async ({ page, sink, createdPhones }) => {
  await signUp(page, sink, newPhone(createdPhones), 'Owner', '🐼')
  await page.goto('/app/groups')
  await page.getByRole('button', { name: 'New group' }).click()
  await (await fillGroupForm(page, { name: 'Private Plans', icon: '🎉', colour: 'Blush' })).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Private Plans' })).toBeVisible()
  const url = page.url()
  await signOut(page)

  await signUp(page, sink, newPhone(createdPhones), 'Outsider', '🐸')
  await page.goto(url)
  await expect(page.getByText("This group isn't available")).toBeVisible()
  await expect(page.getByText('Private Plans')).toHaveCount(0)
  await page.goto('/app/groups')
  await expect(page.getByText('No groups yet')).toBeVisible()
})
