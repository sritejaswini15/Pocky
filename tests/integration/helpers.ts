import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import pg from 'pg'
import type { Database } from '../../src/lib/database.types'
import { readLocalStack, randomIndianMobile } from '../support/local-stack'
import type { SmsSink } from '../support/sms-sink'

export type Client = SupabaseClient<Database>

export function anonClient(): Client {
  const { apiUrl, publishableKey } = readLocalStack()
  return createClient<Database>(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

/** Service-role client: bypasses RLS. Used only to inspect/cleanup state in tests. */
export function adminClient(): Client {
  const { apiUrl, secretKey } = readLocalStack()
  return createClient<Database>(apiUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
}

export async function dbClient(): Promise<pg.Client> {
  const db = new pg.Client({ connectionString: readLocalStack().dbUrl })
  await db.connect()
  return db
}

/** GoTrue stores phones without the leading "+". */
export const authPhone = (e164: string) => e164.replace(/^\+/, '')

/**
 * Pretends the last OTP for this phone was sent `seconds` ago. Lets tests get past the 60 s
 * resend interval, or past the expiry window, without sleeping.
 */
export async function backdateOtp(db: pg.Client, e164: string, seconds: number): Promise<void> {
  await db.query(
    `update auth.users
        set confirmation_sent_at = confirmation_sent_at - make_interval(secs => $2),
            phone_change_sent_at = phone_change_sent_at - make_interval(secs => $2)
      where phone = $1 or phone_change = $1`,
    [authPhone(e164), seconds],
  )
}

export async function profileRowCount(db: pg.Client, userId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>('select count(*)::int as n from public.profiles where id = $1', [userId])
  return rows[0]?.n ?? 0
}

export async function signInWithPhone(sink: SmsSink, phone = randomIndianMobile()) {
  const client = anonClient()
  const sentAfter = Date.now() - 1000
  const { error } = await client.auth.signInWithOtp({ phone })
  if (error) throw error
  const otp = await sink.waitForCode(phone, { after: sentAfter })
  const { data, error: verifyError } = await client.auth.verifyOtp({ phone, token: otp, type: 'sms' })
  if (verifyError || !data.session || !data.user) throw verifyError ?? new Error('no session')
  return { client, phone, user: data.user, session: data.session }
}

/** A different six-digit code than `otp`. */
export const wrongCode = (otp: string) => String((Number(otp) + 1) % 1_000_000).padStart(6, '0')

export async function deleteUsers(ids: Iterable<string>): Promise<void> {
  const admin = adminClient()
  for (const id of ids) await admin.auth.admin.deleteUser(id)
}

/**
 * Deletes groups the tests made, including ones with outstanding balances, which the database
 * refuses to delete (groups_before_delete): their books go with them. Only for cleaning up after
 * tests: the guard is switched off inside one transaction, so no other session ever sees it off.
 * `where` selects the groups (e.g. 'id = any($1::uuid[])').
 */
export async function deleteTestGroups(where: string, params: unknown[], db?: pg.Client): Promise<void> {
  const client = db ?? (await dbClient())
  try {
    await client.query('begin')
    await client.query('alter table public.groups disable trigger groups_before_delete')
    await client.query(`delete from public.groups where ${where}`, params)
    await client.query('alter table public.groups enable trigger groups_before_delete')
    await client.query('commit')
  } catch (err) {
    await client.query('rollback')
    throw err
  } finally {
    if (!db) await client.end()
  }
}

/**
 * Removes the receipt photos of these users from Storage (through the Storage API: the database
 * refuses direct deletes of stored objects). Run before deleting the users themselves.
 */
export async function deleteReceiptPhotos(userIds: Iterable<string>): Promise<void> {
  const storage = adminClient().storage.from('receipts')
  for (const id of userIds) {
    const { data } = await storage.list(id, { limit: 1000 })
    const paths = (data ?? []).map((o) => `${id}/${o.name}`)
    if (paths.length) await storage.remove(paths)
  }
}

/**
 * Everyone in an expense's latest version who hasn't accepted it does (Phase 8): members for
 * themselves, invited people confirmed for by whoever added it. The database then approves it and
 * posts it. For tests whose subject is what an approved expense does, not how it's approved (that
 * is expense-approvals.test.ts).
 */
export async function approveExpense(expenseId: string, db?: pg.Client): Promise<void> {
  const client = db ?? (await dbClient())
  try {
    await client.query(
      `insert into public.expense_approvals (expense_id, group_id, version_number, member_id, decision, via, responded_by)
       select e.id, e.group_id, e.latest_version, m.id, 'accepted',
              case when m.user_id is null then 'on_behalf' else 'member' end, coalesce(m.user_id, e.created_by)
         from public.expenses e
         join public.expense_versions v on v.expense_id = e.id and v.version_number = e.latest_version
         join public.group_members m on m.id = any (private.version_approvers(v.expense_snapshot))
        where e.id = $1
          and not exists (select 1 from private.version_responses(e.id, e.latest_version) r where r.member_id = m.id and r.decision = 'accepted')`,
      [expenseId],
    )
    await client.query('select private.review_expense($1, (select created_by from public.expenses where id = $1))', [expenseId])
  } finally {
    if (!db) await client.end()
  }
}
