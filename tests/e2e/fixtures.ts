import { test as base, expect, type Page } from '@playwright/test'
import type pg from 'pg'
import { SmsSink } from '../support/sms-sink'
import { readLocalStack, randomIndianMobile } from '../support/local-stack'
import { approveExpense, authPhone, backdateOtp, dbClient, deleteReceiptPhotos, deleteTestGroups } from '../integration/helpers'

type WorkerFixtures = { sink: SmsSink; db: pg.Client; createdPhones: Set<string> }

export const test = base.extend<object, WorkerFixtures>({
  sink: [
    async ({}, use) => {
      const sink = new SmsSink(readLocalStack().sinkSecret)
      await sink.start()
      await use(sink)
      await sink.stop()
    },
    { scope: 'worker' },
  ],
  db: [
    async ({}, use) => {
      const db = await dbClient()
      await use(db)
      await db.end()
    },
    { scope: 'worker' },
  ],
  // Users created by the tests are deleted afterwards (profiles and memberships cascade). Groups
  // outlive their creators' accounts, so the groups they created are deleted first, books and all
  // (even with balances outstanding, which the app itself would refuse). Receipt photos are files
  // in storage, deleted through the Storage API.
  createdPhones: [
    async ({ db }, use) => {
      const phones = new Set<string>()
      await use(phones)
      if (!phones.size) return
      const authPhones = [...phones].map(authPhone)
      const { rows } = await db.query<{ id: string }>('select id from auth.users where phone = any($1)', [authPhones])
      await deleteReceiptPhotos(rows.map((r) => r.id))
      await deleteTestGroups('created_by in (select id from auth.users where phone = any($1))', [authPhones], db)
      await db.query('delete from auth.users where phone = any($1)', [authPhones])
    },
    { scope: 'worker' },
  ],
})

export { expect }

/** "+917012345678" → the 10 national digits typed into the form. */
export const nationalDigits = (e164: string) => e164.replace(/^\+91/, '')

export function newPhone(created: Set<string>): string {
  const phone = randomIndianMobile()
  created.add(phone)
  return phone
}

/** From /login: choose phone, enter the number, send the code. Returns the code from the sink. */
export async function requestCode(page: Page, sink: SmsSink, phone: string): Promise<string> {
  const sentAfter = Date.now() - 1000
  await page.getByRole('button', { name: 'Continue with Phone Number' }).click()
  await expect(page.getByRole('combobox', { name: 'Country' })).toHaveValue('IN')
  await page.getByLabel('Mobile number').fill(nationalDigits(phone))
  await page.getByRole('button', { name: 'Send code' }).click()
  await expect(page).toHaveURL(/\/auth\/verify$/)
  return sink.waitForCode(phone, { after: sentAfter })
}

export async function typeCode(page: Page, code: string): Promise<void> {
  await expect(page.getByRole('textbox', { name: 'Digit 1 of 6' })).toBeFocused()
  await page.keyboard.type(code)
}

/** New user: phone sign-up + onboarding. Ends on the dashboard. */
export async function signUp(page: Page, sink: SmsSink, phone: string, name: string, avatar = '🐼'): Promise<void> {
  await page.goto('/login')
  await typeCode(page, await requestCode(page, sink, phone))
  await expect(page).toHaveURL(/\/onboarding$/)
  await page.getByLabel('What should we call you?').fill(name)
  await page.getByRole('radio', { name: `Avatar ${avatar}` }).click()
  await page.getByRole('button', { name: "Let's go" }).click()
  await expect(page).toHaveURL(/\/app$/)
}

export { backdateOtp }

/**
 * Everyone in each expense of the group still waiting for answers accepts it (Phase 8; invited
 * people are confirmed for by whoever added it), so it's approved and posted. For specs about what
 * approved expenses do; approving through the app is approvals.spec.ts.
 */
export async function approveWaiting(db: pg.Client, groupId: string): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `select e.id from public.expenses e
       join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
      where e.group_id = $1 and v.status in ('pending', 'disputed') order by e.created_at`,
    [groupId],
  )
  for (const { id } of rows) await approveExpense(id, db)
  return rows.length
}
