import type { Locator, Page } from '@playwright/test'
import { approveWaiting, expect, nationalDigits, newPhone, signUp, test } from './fixtures'

/**
 * The group ledger in the real app against the local stack, with the spec's example: Hari pays
 * ₹900 for dinner for Hari, Rahul and Priya. Both members who are on Pocky open the books in their
 * own browsers: the group's overview, every member's position, the dinner's breakdown and its
 * balanced journal entry, and Rahul's own ledger, whose statement adds up to his balance. Nothing
 * counts until everyone in an expense agrees (Phase 8). Hari's correction of the dinner changes
 * nothing until it's approved, then arrives live in Rahul's open ledger as a reversal and a new
 * entry; a pending expense is listed but changes no balance. Runs on a phone and on desktop.
 */

const rows = (table: Locator) => table.getByRole('row')
const liveBadge = (page: Page) => page.getByRole('region', { name: 'Activity' }).getByRole('status').first()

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

test('every member can open the books and follow how their balance was worked out', async ({ page, browser, sink, db, createdPhones }) => {
  // Rahul is on Pocky, in his own browser; Hari creates the group; Priya is invited by phone.
  const rahulPhone = newPhone(createdPhones)
  const rahulContext = await browser.newContext({ viewport: page.viewportSize() })
  const rahul = await rahulContext.newPage()
  await signUp(rahul, sink, rahulPhone, 'Rahul Shah', '🐼')
  await signUp(page, sink, newPhone(createdPhones), 'Hari Menon', '🦊')
  const groupUrl = await createGroup(page, 'Goa Trip')
  const groupId = groupUrl.split('/').pop()!
  await addByPhone(page, groupUrl, rahulPhone)
  await addByPhone(page, groupUrl, newPhone(createdPhones), 'Priya')

  // Hari pays ₹900 for dinner for the three of them.
  await page.goto(`/app/expenses/new?group=${groupId}`)
  await expect(page.getByLabel('Paid by').locator('option:checked')).toHaveText('You (Hari Menon)')
  await expect(page.getByRole('group', { name: /Split between/ }).getByRole('button', { pressed: true })).toHaveCount(3)
  await page.getByLabel('What was it for?').fill('Dinner')
  await page.getByLabel('Total amount').fill('900')
  await page.getByRole('button', { name: 'Save expense' }).click()
  await expect(page).toHaveURL(groupUrl)

  // The workspace's money, all from the books: nothing counts until Rahul and Priya agree.
  const money = page.getByRole('region', { name: 'Your money here' })
  const figure = (label: string) => money.getByRole('listitem').filter({ hasText: label })
  await expect(figure('Pending expenses')).toContainText('₹9001 expense awaiting approval')
  await expect(figure('Owed to you')).toContainText('₹0')
  expect(await approveWaiting(db, groupId)).toBe(1)
  await page.reload()
  await expect(figure('Owed to you')).toContainText('₹600')
  await expect(figure('You owe')).toContainText('₹0')
  await expect(figure('Pending expenses')).toContainText('₹0None awaiting approval')
  await expect(figure('Outstanding settlements')).toContainText('₹6002 payments to settle')
  await expect(liveBadge(page)).toContainText('Live')

  // The group's ledger.
  await money.getByRole('link', { name: 'Ledger' }).click()
  await expect(page).toHaveURL(`${groupUrl}/ledger`)
  await expect(page.getByRole('heading', { level: 1, name: 'Goa Trip' })).toBeVisible()
  const overview = page.getByRole('region', { name: 'Group overview' })
  const stat = (label: string) => overview.getByRole('listitem').filter({ hasText: label })
  await expect(stat('Approved spending')).toContainText('₹9001 approved expense')
  await expect(stat('Pending expenses')).toContainText('₹0None awaiting approval')
  await expect(stat('Outstanding settlements')).toContainText('₹6002 payments to settle')
  await expect(stat('Your balance')).toContainText('You get ₹600')

  const members = page.getByRole('region', { name: 'Members' }).getByRole('table')
  await expect(rows(members)).toHaveText([
    'MemberPaidShareOwesIs owedBalance',
    '🦊You₹900₹300₹0₹600+₹600',
    '🐼Rahul Shah₹0₹300₹300₹0−₹300',
    'PPriyainvited₹0₹300₹300₹0−₹300',
    'Total₹900₹900₹600₹600₹0',
  ])
  const settlements = page.getByRole('region', { name: 'Who owes whom' })
  // (Equal payments are listed in membership id order, which the database chose.)
  await expect(settlements.locator('summary')).toHaveCount(2)
  await expect(settlements.locator('summary').filter({ hasText: 'Rahul Shah' })).toHaveText('Rahul Shah owes you₹300')
  await expect(settlements.locator('summary').filter({ hasText: 'Priya' })).toHaveText('Priya owes you₹300')

  // The dinner, opened: each share, how it was worked out, and the balanced entry it posted.
  const dinner = page.getByRole('region', { name: 'Transaction history' }).locator('details').filter({ hasText: 'Dinner' })
  await expect(dinner.locator('summary')).toContainText('Paid by you · 3 people₹900Approved')
  await dinner.locator('summary').click()
  await expect(dinner).toContainText('Split equally. ₹900 divided equally between 3 people.')
  await expect(rows(dinner.getByRole('table', { name: 'Shares of Dinner' }))).toHaveText([
    'PersonWorked out asShare',
    'YouEqual share: ₹900 ÷ 3₹300',
    'Rahul ShahEqual share: ₹900 ÷ 3₹300',
    'PriyaEqual share: ₹900 ÷ 3₹300',
    'Total₹900',
  ])
  const entry = dinner.getByRole('table', { name: /Journal entry #\d+/ })
  await expect(rows(entry)).toHaveText([
    'AccountPostingAmount',
    'YouPaid the bill (credit)+₹900',
    'YouTheir share (debit)−₹300',
    'Rahul ShahTheir share (debit)−₹300',
    'PriyaTheir share (debit)−₹300',
    'Adds up to₹0',
  ])
  await expect(dinner).toContainText('Net effect: You +₹600 (paid for the others) · Rahul Shah −₹300 · Priya −₹300')

  // In the database: one entry, four postings adding up to zero; balances are their sums.
  const { rows: books } = await db.query(
    `select j.kind, count(*)::int as postings, sum(p.amount_paise)::int as total
       from public.journal_entries j join public.postings p on p.entry_id = j.id
      where j.group_id = $1 group by j.id order by j.id`,
    [groupId],
  )
  expect(books).toEqual([{ kind: 'expense', postings: 4, total: 0 }])
  const balances = async () =>
    (
      await db.query(
        `select coalesce(p.full_name, m.invited_name) as name, private.member_balance_paise(m.id)::int as balance
           from public.group_members m left join public.profiles p on p.id = m.user_id
          where m.group_id = $1 order by 1`,
        [groupId],
      )
    ).rows
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 60_000 },
    { name: 'Priya', balance: -30_000 },
    { name: 'Rahul Shah', balance: -30_000 },
  ])

  // Rahul opens his own ledger: what he owes, and why.
  await rahul.goto(groupUrl)
  await expect(liveBadge(rahul)).toContainText('Live')
  await rahul.getByRole('region', { name: 'Your money here' }).getByRole('link', { name: 'Ledger' }).click()
  await rahul.getByRole('region', { name: 'Members' }).getByRole('link', { name: 'Your ledger' }).click()
  await expect(rahul.getByRole('heading', { level: 1, name: 'Your ledger' })).toBeVisible()
  await expect(rahul.getByTestId('balance-equation')).toHaveText('₹0 paid − ₹300 in shares = −₹300 · owed ₹0 − owing ₹300 = −₹300')
  const statement = rahul.getByRole('region', { name: 'Statement' }).getByRole('table')
  await expect(rows(statement)).toHaveText(['DateEntryPaidShareBalance', 'Opening balance₹0', /^.+DinnerEntry #\d+−₹300−₹300$/, 'Current balance−₹300'])
  const rahulSettles = rahul.getByRole('region', { name: 'Settling up' })
  await expect(rahulSettles.locator('summary')).toHaveText(['You owe Hari Menon₹300'])
  const rahulPairs = rahul.getByRole('region', { name: 'Person to person' })
  await expect(rahulPairs.locator('summary')).toHaveText(['You owe Hari Menon₹300'])
  await rahulPairs.locator('summary').click()
  await expect(rahulPairs).toContainText('Your share of what Hari Menon paid')
  await expect(rahul.getByRole('region', { name: 'Settlements' })).toContainText('No payments yet')

  // Hari corrects the dinner: Rahul had less, Priya more. Version 1 stays in force until everyone
  // agrees to version 2.
  await dinner.getByRole('link', { name: 'Answers and versions' }).click()
  await page.getByRole('link', { name: 'Correct this expense' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Correct an expense' })).toBeVisible()
  await page.locator('label').filter({ hasText: /^Exact amounts$/ }).click()
  const amounts = page.getByRole('group', { name: 'Who owes how much?' })
  await amounts.getByLabel('Amount for you').fill('300')
  await amounts.getByLabel('Amount for Rahul Shah').fill('200')
  await amounts.getByLabel('Amount for Priya').fill('400')
  await page.getByLabel(/What changed\?/).fill('Priya had the lobster')
  await page.getByRole('button', { name: 'Send correction' }).click()
  await expect(page.getByText('Dinner: version 2 sent. Waiting for answers.')).toBeVisible()
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 60_000 },
    { name: 'Priya', balance: -30_000 },
    { name: 'Rahul Shah', balance: -30_000 },
  ])

  // Everyone agrees. Nothing is rewritten: the entry is reversed and posted again, and Rahul's
  // open ledger follows without reloading.
  expect(await approveWaiting(db, groupId)).toBe(1)
  await expect(rows(statement)).toHaveText([
    'DateEntryPaidShareBalance',
    'Opening balance₹0',
    /DinnerEntry #(\d+)−₹300−₹300$/,
    /DinnerEntry #\d+ · Entry #\d+ undone: the expense was changed\+₹300₹0$/,
    /DinnerEntry #\d+ · Posted again, as changed−₹200−₹200$/,
    'Current balance−₹200',
  ])
  await page.goto(`${groupUrl}/ledger`)
  await dinner.locator('summary').click()
  await expect(rows(members)).toHaveText([
    'MemberPaidShareOwesIs owedBalance',
    '🦊You₹900₹300₹0₹600+₹600',
    '🐼Rahul Shah₹0₹200₹200₹0−₹200',
    'PPriyainvited₹0₹400₹400₹0−₹400',
    'Total₹900₹900₹600₹600₹0',
  ])
  await expect(settlements.locator('summary')).toHaveText(['Priya owes you₹400', 'Rahul Shah owes you₹200'])
  await expect(dinner.getByRole('heading', { name: 'Corrections' })).toBeVisible()
  await expect(dinner.getByRole('listitem')).toHaveText([/posted ₹900$/, /undid entry #\d+ \(the expense was changed\)$/, /posted ₹900 \(in force\)$/])
  const { rows: corrected } = await db.query(
    `select j.kind, sum(p.amount_paise)::int as total from public.journal_entries j join public.postings p on p.entry_id = j.id
      where j.group_id = $1 group by j.id order by j.id`,
    [groupId],
  )
  expect(corrected).toEqual([
    { kind: 'expense', total: 0 },
    { kind: 'reversal', total: 0 },
    { kind: 'expense', total: 0 },
  ])
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 60_000 },
    { name: 'Priya', balance: -40_000 },
    { name: 'Rahul Shah', balance: -20_000 },
  ])

  // Rahul pays ₹600 for a cab for himself and Priya: waiting for Priya, so listed apart, in no balance.
  await rahul.goto(`/app/expenses/new?group=${groupId}`)
  const who = rahul.getByRole('group', { name: /Split between/ })
  await who.getByRole('button', { name: /Hari Menon/ }).click()
  await expect(who.getByRole('button', { pressed: true })).toHaveCount(2)
  await rahul.getByLabel('What was it for?').fill('Cab')
  await rahul.getByLabel('Total amount').fill('600')
  await rahul.getByRole('button', { name: 'Save expense' }).click()
  await expect(rahul).toHaveURL(groupUrl)
  await page.reload()
  await expect(stat('Pending expenses')).toContainText('₹6001 expense awaiting approval')
  await expect(stat('Approved spending')).toContainText('₹9001 approved expense')
  const pending = page.getByRole('region', { name: 'Pending expenses' }).locator('details')
  await expect(pending.locator('summary')).toContainText('Cab')
  await expect(pending.locator('summary')).toContainText('Pending')
  await pending.locator('summary').click()
  await expect(pending).toContainText("Not posted: this expense is waiting for approval, so it doesn't count towards anyone's balance yet.")
  await expect(page.getByRole('region', { name: 'Transaction history' }).getByText('Cab')).toHaveCount(0)
  await expect(rows(members).nth(2)).toHaveText('🐼Rahul Shah₹0₹200₹200₹0−₹200')
  expect(await balances()).toEqual([
    { name: 'Hari Menon', balance: 60_000 },
    { name: 'Priya', balance: -40_000 },
    { name: 'Rahul Shah', balance: -20_000 },
  ])

  // Everywhere else Hari's balance shows, it's the same figure.
  await page.goto('/app/ledgers')
  await expect(page.getByRole('region', { name: 'Group ledgers' }).getByRole('listitem')).toHaveText([/Goa Trip₹900 spent · 2 membersYou get ₹600$/])
  await page.goto('/app')
  await expect(page.getByRole('listitem').filter({ hasText: 'You are owed' })).toContainText('₹600')

  await rahulContext.close()
})
