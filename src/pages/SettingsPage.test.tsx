import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeGroupRow, makeMemberRow } from '../../tests/support/fake-groups'
import { authApiError, createFakeSupabase, makeProfile, makeSession, TEST_USER_ID } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const signedIn = () =>
  createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })

describe('SettingsPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })
  afterEach(() => {
    delete document.documentElement.dataset.theme
  })

  it('switches appearance and remembers it on this device', async () => {
    const user = userEvent.setup()
    renderApp('/app/settings', signedIn())
    expect(await screen.findByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('radio', { name: 'Dark' }))
    expect(screen.getByRole('radio', { name: 'Dark' })).toHaveAttribute('aria-checked', 'true')
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(localStorage.getItem('pocky.theme')).toBe('dark')
  })

  it('"Sign out everywhere" asks first, then revokes every session', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app/settings', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
    expect(fake.auth.signOut).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
    expect(fake.auth.signOut).toHaveBeenCalledWith({ scope: 'global' })
    expect(screen.queryByText(/session has ended/i)).not.toBeInTheDocument()
  })

  it('if the server is unreachable, stays signed in and says nothing was revoked', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    fake.auth.signOut.mockResolvedValueOnce({ error: authApiError('unexpected_failure', 'Failed to fetch', 0) } as never)
    renderApp('/app/settings', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out everywhere' }))
    await user.click(screen.getByRole('button', { name: 'Yes, sign out everywhere' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("you're still signed in everywhere")
    expect(screen.getByTestId('location')).toHaveTextContent('/app/settings')
  })

  it('"Sign out of this device" signs out locally', async () => {
    const user = userEvent.setup()
    const fake = signedIn()
    renderApp('/app/settings', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out of this device' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
    expect(fake.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  describe('notifications', () => {
    it('lists every kind by topic, on unless turned off, and saves each choice as you make it', async () => {
      const user = userEvent.setup()
      const fake = signedIn()
      renderApp('/app/settings', fake)
      const section = await screen.findByRole('region', { name: 'Notifications' })
      for (const topic of ['Groups', 'Expenses', 'Settling up', 'Budgets']) expect(await within(section).findByRole('group', { name: topic })).toBeInTheDocument()
      const inApp = await within(section).findByRole('checkbox', { name: 'Other expenses in your groups: in Pocky' })
      expect(inApp).toBeChecked()
      await user.click(inApp)
      expect(inApp).not.toBeChecked()
      await waitFor(() => expect(fake.groups.notifications.preference('expense_added')).toEqual({ enabled: false, push: true }))
      // Off in Pocky means no push either.
      expect(within(section).getByRole('checkbox', { name: 'Other expenses in your groups: push notification' })).toBeDisabled()
    })

    it('a choice that can’t be saved goes back, and says so', async () => {
      const user = userEvent.setup()
      const fake = signedIn()
      renderApp('/app/settings', fake)
      const box = await screen.findByRole('checkbox', { name: 'Budget at 80%: in Pocky' })
      fake.groups.failNext('save_notification_preference', { code: 'XX000', message: 'boom' })
      await user.click(box)
      await waitFor(() => expect(box).toBeChecked())
      expect(fake.groups.notifications.preference('budget_approaching')).toEqual({ enabled: true, push: true })
    })

    it('push: says plainly when this browser can’t, and push choices wait until the project can send them', async () => {
      const fake = signedIn()
      renderApp('/app/settings', fake)
      const section = await screen.findByRole('region', { name: 'Notifications' })
      expect(await within(section).findByText(/This browser can’t receive push notifications/)).toBeInTheDocument()
      expect(within(section).queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument()
      expect(within(section).getByRole('checkbox', { name: 'Budget reached: push notification' })).toBeDisabled()
    })

    it('lists the devices with push on, and removes one', async () => {
      const user = userEvent.setup()
      const fake = signedIn()
      fake.groups.notifications.setPushAvailable(true)
      await fake.client.rpc('register_push_token', { p_token: 'fcm-token-aaaaaaaaaaaaaaaaaaaaaaaa', p_label: 'Chrome on Android' })
      renderApp('/app/settings', fake)
      expect(await screen.findByText('Chrome on Android')).toBeInTheDocument()
      expect(screen.getByRole('checkbox', { name: 'Budget reached: push notification' })).toBeEnabled()
      await user.click(screen.getByRole('button', { name: 'Stop push notifications on Chrome on Android' }))
      await waitFor(() => expect(screen.queryByText('Chrome on Android')).not.toBeInTheDocument())
      expect(fake.groups.notifications.devices).toEqual([])
    })
  })

  describe('your data', () => {
    it('downloads everything as a JSON file', async () => {
      const user = userEvent.setup()
      const fake = signedIn()
      const created: Blob[] = []
      vi.stubGlobal('URL', Object.assign(Object.create(URL), URL, { createObjectURL: (b: Blob) => (created.push(b), 'blob:pocky'), revokeObjectURL: () => {} }))
      const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      renderApp('/app/settings', fake)
      await user.click(await screen.findByRole('button', { name: 'Download your data' }))
      expect(await screen.findByText('Your data is downloading.')).toBeInTheDocument()
      expect(click).toHaveBeenCalled()
      expect((click.mock.contexts[0] as HTMLAnchorElement).download).toMatch(/^pocky-data-\d{4}-\d{2}-\d{2}\.json$/)
      const data = JSON.parse(await created[0]!.text())
      expect(data).toMatchObject({ format: 'pocky-export', version: 1, profile: { full_name: 'Hari' } })
      click.mockRestore()
    })
  })

  describe('deleting your account', () => {
    it('is offered only once you’ve left every group, which are listed with your balance', async () => {
      const fake = signedIn()
      const g = fake.groups.seed(makeGroupRow({ name: 'Goa Trip', emoji: '🏖️', my_balance_paise: -45000 }), {
        members: [makeMemberRow({ user_id: TEST_USER_ID, full_name: 'Hari', role: 'admin' })],
      })
      renderApp('/app/settings', fake)
      const section = await screen.findByRole('region', { name: 'Delete account' })
      expect(await within(section).findByText(/Leave this group before deleting your account/)).toBeInTheDocument()
      const link = within(within(section).getByRole('list', { name: "Groups you're still in" })).getByRole('link')
      expect(link).toHaveTextContent('🏖️ Goa Trip')
      expect(link).toHaveTextContent('You owe ₹450')
      expect(link).toHaveAttribute('href', `/app/groups/${g.id}/info`)
      expect(within(section).queryByRole('button', { name: 'Delete my account' })).not.toBeInTheDocument()
    })

    it('asks you to type DELETE, deletes the account and signs you out', async () => {
      const user = userEvent.setup()
      const fake = signedIn()
      renderApp('/app/settings', fake)
      await user.click(await screen.findByRole('button', { name: 'Delete my account' }))
      const dialog = screen.getByRole('dialog', { name: 'Delete your account?' })
      await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }))
      expect(await within(dialog).findByRole('alert')).toHaveTextContent('Type DELETE to confirm.')
      expect(fake.groups.notifications.deleted).toBe(false)
      await user.type(within(dialog).getByRole('textbox', { name: 'Type DELETE to confirm' }), 'DELETE')
      await user.click(within(dialog).getByRole('button', { name: 'Delete my account' }))
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
      expect(fake.groups.notifications.deleted).toBe(true)
      expect(await screen.findByText('Your account has been deleted. Thanks for using Pocky.')).toBeInTheDocument()
    })
  })
})
