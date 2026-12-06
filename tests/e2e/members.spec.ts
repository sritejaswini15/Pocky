import type { Page } from '@playwright/test'
import { authPhone } from '../integration/helpers'
import { randomIndianMobile } from '../support/local-stack'
import { expect, nationalDigits, newPhone, requestCode, signUp, test, typeCode } from './fixtures'

async function signOut(page: Page) {
  await page.goto('/app/profile')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page).toHaveURL(/\/login$/)
}

/** Creates a group from the Groups page, opens its info panel (members) and returns the group's URL. */
async function createGroup(page: Page, name: string): Promise<string> {
  await page.goto('/app/groups')
  await page.getByRole('button', { name: 'New group' }).click()
  const dialog = page.getByRole('dialog', { name: 'Create a group' })
  await dialog.getByLabel('Group name').fill(name)
  await dialog.getByRole('button', { name: 'Create group' }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  const url = page.url()
  await page.getByRole('link', { name: /info & settings/i }).click()
  await expect(page).toHaveURL(`${url}/info`)
  return url
}

async function addByPhone(page: Page, phone: string, name?: string) {
  await page.getByRole('region', { name: 'Members' }).getByRole('button', { name: /add people/i }).click()
  const dialog = page.getByRole('dialog', { name: 'Add people' })
  if (name) await dialog.getByLabel(/^Name/).fill(name)
  await dialog.getByLabel('Mobile number').fill(nationalDigits(phone))
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  return dialog
}

test('a Pocky user is added at once; an invited number joins the group when its owner signs up', async ({ page, sink, db, createdPhones }) => {
  const bilalPhone = newPhone(createdPhones)
  const eshaPhone = newPhone(createdPhones)
  await signUp(page, sink, bilalPhone, 'Bilal Khan', '🐼')
  await signOut(page)
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')
  const groupUrl = await createGroup(page, 'Flat 4B')
  const members = page.getByRole('region', { name: 'Members' })

  // Bilal is on Pocky: he's in straight away.
  const dialog = await addByPhone(page, bilalPhone)
  await expect(page.getByText("They joined Flat 4B. They're already on Pocky.")).toBeVisible()
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(members.getByRole('list', { name: 'Current members' }).getByText('Bilal Khan')).toBeVisible()

  // Esha isn't: a pending membership, and a link to send her.
  await addByPhone(page, eshaPhone, 'Esha')
  const share = page.getByRole('dialog', { name: 'Send the invitation' })
  await expect(share.getByLabel('Invitation link')).toHaveValue(/\/join#[A-Za-z0-9_-]{43}$/)
  await expect(share.getByRole('link', { name: /whatsapp/i })).toHaveAttribute('href', new RegExp(`^https://wa\\.me/${eshaPhone.slice(1)}\\?text=`))
  await expect(share.getByRole('link', { name: /sms/i })).toHaveAttribute('href', new RegExp(`^sms:\\${eshaPhone}`))
  await share.getByRole('button', { name: 'Done' }).click()
  await expect(members.getByRole('region', { name: /invited/i })).toContainText('Esha')
  await expect(members).toContainText('2 members · 1 invited')

  // Esha signs up with that number: she's in the group, on the membership she was invited on.
  await signOut(page)
  await signUp(page, sink, eshaPhone, 'Esha Nair', '🐯')
  await expect(page.getByRole('region', { name: 'Your groups' }).getByText('Flat 4B', { exact: true })).toBeVisible()
  await page.goto(`${groupUrl}/info`)
  const current = page.getByRole('list', { name: 'Current members' })
  await expect(current.getByRole('listitem')).toHaveCount(3)
  await expect(current).toContainText('Esha Nair (you)')
  await expect(page.getByRole('region', { name: 'Members' }).getByRole('region', { name: /invited/i })).toHaveCount(0)
  const { rows } = await db.query(
    'select m.status, m.invited_name, u.phone from public.group_members m join auth.users u on u.id = m.user_id where m.phone = $1',
    [eshaPhone],
  )
  expect(rows).toEqual([{ status: 'active', invited_name: 'Esha', phone: authPhone(eshaPhone) }])
})

test('an invitation link takes someone through sign-up and into the group, and works only once', async ({ page, sink, createdPhones }) => {
  await signUp(page, sink, newPhone(createdPhones), 'Asha Rao', '🦊')
  const groupUrl = await createGroup(page, 'Book Club')
  await addByPhone(page, randomIndianMobile())
  const link = await page.getByRole('dialog', { name: 'Send the invitation' }).getByLabel('Invitation link').inputValue()
  await signOut(page)

  // Chitra opens the link signed out and signs up (with her own number).
  await page.goto(link)
  await expect(page.getByRole('heading', { name: 'Join Book Club' })).toBeVisible()
  await expect(page.getByText(/Asha Rao invited you/)).toBeVisible()
  await expect(page).toHaveURL(/\/join$/) // the token leaves the address bar
  await page.getByRole('button', { name: 'Sign in to join' }).click()
  await typeCode(page, await requestCode(page, sink, newPhone(createdPhones)))
  await expect(page).toHaveURL(/\/onboarding$/)
  await page.getByLabel('What should we call you?').fill('Chitra')
  await page.getByRole('radio', { name: 'Avatar 🌼' }).click()
  await page.getByRole('button', { name: "Let's go" }).click()

  // Back on the invitation; one tap joins.
  await expect(page).toHaveURL(/\/join$/)
  await page.getByRole('button', { name: 'Join Book Club' }).click()
  await expect(page).toHaveURL(groupUrl)
  await expect(page.getByText('You joined Book Club 🎉')).toBeVisible()
  await expect(page.getByRole('log', { name: 'Group activity' }).getByText('You joined the group')).toBeVisible()
  await page.getByRole('link', { name: /^2 members/ }).click()
  await expect(page.getByRole('list', { name: 'Current members' })).toContainText('Chitra (you)')

  await page.goto(link)
  await expect(page.getByRole('heading', { name: "You're in Book Club" })).toBeVisible()
  await signOut(page)
  await page.goto(link)
  await expect(page.getByRole('heading', { name: 'This invitation has already been used' })).toBeVisible()
})
