import { act, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { rememberOAuthIntent } from '../lib/browser'

describe('AuthCallbackPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('explains a cancelled Google sign-in and creates nothing', async () => {
    rememberOAuthIntent('sign-in')
    const fake = createFakeSupabase()
    renderApp('/auth/callback?error=access_denied&error_description=The+user+denied+access', fake)
    expect(await screen.findByText(/google sign-in was cancelled/i)).toBeInTheDocument()
    expect(screen.getByText('You are not signed in.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to sign in' })).toBeInTheDocument()
    expect(fake.from).not.toHaveBeenCalled()
  })

  it('routes a new Google user to onboarding once the session is established', async () => {
    rememberOAuthIntent('sign-in')
    // supabase-js exchanges the PKCE code before INITIAL_SESSION, so the first event has the session.
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ auth_provider: 'google', email: 'a@gmail.com', full_name: 'Ananya Rao' }),
    })
    renderApp('/auth/callback?code=one-time-code', fake)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/onboarding'))
    expect(sessionStorage.getItem('pocky.oauthIntent')).toBeNull()
  })

  it('says so when the code could not be exchanged (expired, reused or another browser)', async () => {
    const fake = createFakeSupabase()
    renderApp('/auth/callback?code=stale-code', fake)
    expect(await screen.findByRole('heading', { name: "Sign-in didn't finish" })).toBeInTheDocument()
    expect(screen.getByText(/different browser/i)).toBeInTheDocument()
  })

  it('a session that arrives a moment later still completes sign-in', async () => {
    const fake = createFakeSupabase({ profile: makeProfile({ full_name: 'Ananya', onboarding_completed: true }) })
    renderApp('/auth/callback?code=one-time-code', fake)
    await screen.findByRole('heading', { name: "Sign-in didn't finish" })
    act(() => fake.emit('SIGNED_IN', makeSession()))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app'))
  })

  it('routes a returning Google user to the app', async () => {
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ auth_provider: 'google', full_name: 'Ananya', onboarding_completed: true }),
    })
    renderApp('/auth/callback?code=one-time-code', fake)
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app'))
  })

  it('reports a Google account that already belongs to someone else when linking', async () => {
    rememberOAuthIntent('link-google')
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ onboarding_completed: true, full_name: 'Hari' }) })
    renderApp('/auth/callback?error=server_error&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user', fake)
    expect(await screen.findByText(/already connected to a different pocky account/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Back to Pocky' })).toBeInTheDocument()
  })
})
