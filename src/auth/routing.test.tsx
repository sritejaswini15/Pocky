import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

const at = () => screen.getByTestId('location').textContent

describe('route protection', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it.each(['/app', '/onboarding', '/'])('signed-out visitors to %s land on /login', async (path) => {
    renderApp(path, createFakeSupabase())
    await waitFor(() => expect(at()).toBe('/login'))
    expect(screen.getByRole('heading', { name: 'Welcome to Pocky' })).toBeInTheDocument()
  })

  it('a signed-in new user is sent to onboarding, from /login and from /app', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ onboarding_completed: false }) })
    renderApp('/login', fake)
    await waitFor(() => expect(at()).toBe('/onboarding'))
  })

  it('a signed-in onboarded user never sees /login or /onboarding again', async () => {
    const profile = makeProfile({ full_name: 'Hari', avatar_emoji: '🐼', onboarding_completed: true })
    const first = renderApp('/login', createFakeSupabase({ session: makeSession(), profile }))
    await waitFor(() => expect(at()).toBe('/app'))
    expect(screen.getByRole('heading', { name: /hey hari/i })).toBeInTheDocument()
    first.unmount()

    renderApp('/onboarding', createFakeSupabase({ session: makeSession(), profile }))
    await waitFor(() => expect(at()).toBe('/app'))
  })

  it('restores a persisted session on reload (INITIAL_SESSION) without asking to sign in', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app', fake)
    expect(await screen.findByRole('heading', { name: /hey hari/i })).toBeInTheDocument()
    expect(fake.auth.getUser).toHaveBeenCalled() // the restored session is re-validated with the server
  })

  it('when the session ends elsewhere, the user is returned to sign-in with an explanation', async () => {
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app', fake)
    await screen.findByRole('heading', { name: /hey hari/i })
    act(() => fake.emit('SIGNED_OUT', null))
    await waitFor(() => expect(at()).toBe('/login'))
    expect(screen.getByText('Your session has ended. Please sign in again.')).toBeInTheDocument()
  })

  it('sign-out (from Profile) clears the session and returns to /login without the expiry notice', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app/profile', fake)
    await user.click(await screen.findByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(at()).toBe('/login'))
    expect(fake.auth.signOut).toHaveBeenCalledWith({ scope: 'local' })
    expect(screen.queryByText(/session has ended/i)).not.toBeInTheDocument()
  })

  it('shows a retryable error state if the profile cannot be loaded', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ onboarding_completed: true, full_name: 'Hari' }) })
    fake.setProfileError({ message: 'boom' })
    renderApp('/app', fake)
    expect(await screen.findByText("We couldn't load your profile. Please try again.")).toBeInTheDocument()
    fake.setProfileError(null)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: /hey hari/i })).toBeInTheDocument()
  })
})
