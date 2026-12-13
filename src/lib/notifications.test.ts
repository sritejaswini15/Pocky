import { describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { TEST_USER_ID } from '../../tests/support/fake-supabase'
import {
  AccountDeletionBlocked,
  deleteMyAccount,
  exportFileName,
  exportMyData,
  fetchNotifications,
  notificationAge,
  notificationTopic,
  parseNotificationPage,
  safeLink,
} from './notifications'

const signedIn = () => createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })

describe('notifications', () => {
  it('reads a page, with each notification’s text, and leaves out kinds this app doesn’t know', () => {
    const page = parseNotificationPage({
      unread: 1,
      has_more: false,
      notifications: [
        {
          id: 'n1',
          kind: 'group_invitation',
          group_id: 'g1',
          data: { group: { name: 'Goa Trip', emoji: '🏖️' }, actor: 'Asha' },
          link: '/app/groups/g1',
          created_at: '2026-12-12T10:00:00Z',
          read_at: null,
        },
        { id: 'n2', kind: 'from_the_future', group_id: null, data: {}, link: '/app', created_at: '2026-12-12T09:00:00Z', read_at: null },
      ],
    })
    expect(page.unread).toBe(1)
    expect(page.notifications).toHaveLength(1)
    expect(page.notifications[0]).toMatchObject({ id: 'n1', kind: 'group_invitation', title: 'You’re in 🏖️ Goa Trip', link: '/app/groups/g1', readAt: null })
    expect(() => parseNotificationPage({ unread: -1, notifications: [], has_more: false })).toThrow()
  })

  it('only ever links inside the app', () => {
    expect(safeLink('/app/groups/abc/expenses/def')).toBe('/app/groups/abc/expenses/def')
    expect(safeLink('/app')).toBe('/app')
    expect(safeLink('https://evil.example/app')).toBe('/app/notifications')
    expect(safeLink('//evil.example/app')).toBe('/app/notifications')
    expect(safeLink('/app/../login')).toBe('/app/notifications')
    expect(safeLink('/application')).toBe('/app/notifications')
    expect(safeLink('/app/x"onload')).toBe('/app/notifications')
  })

  it('says how long ago, the way people do', () => {
    const now = new Date(2026, 11, 12, 15, 0, 0)
    expect(notificationAge(new Date(2026, 11, 12, 14, 59, 40).toISOString(), now)).toBe('Just now')
    expect(notificationAge(new Date(2026, 11, 12, 14, 35).toISOString(), now)).toBe('25 min ago')
    expect(notificationAge(new Date(2026, 11, 12, 9, 0).toISOString(), now)).toBe('6 h ago')
    expect(notificationAge(new Date(2026, 11, 11, 22, 0).toISOString(), now)).toBe('Yesterday')
    expect(notificationAge(new Date(2026, 11, 4, 10, 0).toISOString(), now)).toBe('4 Dec')
    expect(notificationAge(new Date(2025, 11, 4, 10, 0).toISOString(), now)).toBe('4 Dec 2025')
  })

  it('groups kinds by topic for their icons', () => {
    expect(notificationTopic('new_member')).toBe('group')
    expect(notificationTopic('expense_disputed')).toBe('expense')
    expect(notificationTopic('settlement_reminder')).toBe('payment')
    expect(notificationTopic('budget_exceeded')).toBe('budget')
  })

  it('names the export file by date', () => {
    expect(exportFileName(new Date(2026, 0, 5))).toBe('pocky-data-2026-01-05.json')
  })

  it('loads, with the unread count, and turns errors into messages', async () => {
    const fake = signedIn()
    fake.groups.notifications.seed({ kind: 'expense_approved', data: { expense: { title: 'Dinner' } } })
    fake.groups.notifications.seed({ kind: 'new_member', read_at: '2026-12-12T10:00:00Z' })
    const page = await fetchNotifications(fake.client, { limit: 1 })
    expect(page).toMatchObject({ unread: 1, hasMore: true })
    expect(page.notifications.map((n) => n.kind)).toEqual(['new_member'])
    expect((await fetchNotifications(fake.client, { limit: 10, unreadOnly: true })).notifications.map((n) => n.kind)).toEqual(['expense_approved'])
    fake.groups.failNext('get_notifications', { code: 'PGRST301', message: 'JWT expired' })
    await expect(fetchNotifications(fake.client, { limit: 10 })).rejects.toThrow('Your session has ended. Please sign in again.')
  })

  it('exports your data as one object', async () => {
    const fake = signedIn()
    const data = await exportMyData(fake.client)
    expect(data).toMatchObject({ format: 'pocky-export', version: 1 })
  })

  it('refuses to delete your account while you are in a group, naming it', async () => {
    const fake = signedIn()
    fake.groups.seed(makeGroupRow({ name: 'Goa Trip' }), { members: [makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', role: 'admin' })] })
    const err = await deleteMyAccount(fake.client).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(AccountDeletionBlocked)
    expect((err as AccountDeletionBlocked).groups.map((g) => g.name)).toEqual(['Goa Trip'])
    expect(fake.groups.notifications.deleted).toBe(false)
  })

  it('deletes it once you are in no group', async () => {
    const fake = signedIn()
    await deleteMyAccount(fake.client)
    expect(fake.groups.notifications.deleted).toBe(true)
    expect(fake.functions.invoke).toHaveBeenCalledWith('delete-account', { body: { confirm: 'DELETE' } })
  })
})
