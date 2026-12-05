import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { authApiError, createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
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
})
