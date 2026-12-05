import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authApiError, createFakeSupabase } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { browser } from '../lib/browser'
import { readPendingOtp } from '../lib/otp'

describe('LoginPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('shows the welcome screen with both sign-in options and legal links', async () => {
    renderApp('/login', createFakeSupabase())
    expect(await screen.findByRole('heading', { name: 'Welcome to Pocky' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /continue with google/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /continue with phone number/i })).toBeEnabled()
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/legal/terms')
    expect(screen.getByRole('link', { name: 'Privacy Policy' })).toHaveAttribute('href', '/legal/privacy')
  })

  it('validates the number before sending any SMS', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    renderApp('/login', fake)
    await user.click(await screen.findByRole('button', { name: /continue with phone number/i }))
    expect(screen.getByRole('combobox', { name: 'Country' })).toHaveValue('IN')
    await user.type(screen.getByLabelText('Mobile number'), '12345')
    await user.click(screen.getByRole('button', { name: /send code/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid 10-digit Indian mobile number.')
    expect(fake.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('sends exactly one OTP for a valid number and opens the verify screen', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    let release!: () => void
    fake.auth.signInWithOtp.mockImplementation(
      () => new Promise((resolve) => (release = () => resolve({ data: { user: null, session: null }, error: null }))),
    )
    renderApp('/login', fake)
    await user.click(await screen.findByRole('button', { name: /continue with phone number/i }))
    await user.type(screen.getByLabelText('Mobile number'), '98765 43210')
    await user.click(screen.getByRole('button', { name: /send code/i }))
    // While the request is in flight the button is disabled: a second click does nothing.
    const busyButton = screen.getByRole('button', { name: /sending code/i })
    expect(busyButton).toBeDisabled()
    await user.click(busyButton)
    release()
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/auth/verify'))
    expect(fake.auth.signInWithOtp).toHaveBeenCalledTimes(1)
    expect(fake.auth.signInWithOtp).toHaveBeenCalledWith({
      phone: '+919876543210',
      options: { shouldCreateUser: true, channel: 'sms' },
    })
    expect(readPendingOtp()).toMatchObject({ phone: '+919876543210', purpose: 'sign-in' })
  })

  it('shows the server’s rate-limit message', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    fake.auth.signInWithOtp.mockResolvedValue({
      data: null as never,
      error: authApiError('over_sms_send_rate_limit', 'For security purposes, you can only request this after 37 seconds.', 429),
    })
    renderApp('/login', fake)
    await user.click(await screen.findByRole('button', { name: /continue with phone number/i }))
    await user.type(screen.getByLabelText('Mobile number'), '9876543210')
    await user.click(screen.getByRole('button', { name: /send code/i }))
    expect(await screen.findByText(/wait 37 seconds/i)).toBeInTheDocument()
    expect(screen.getByTestId('location')).toHaveTextContent('/login')
  })

  it('redirects to Google with a PKCE callback URL', async () => {
    const user = userEvent.setup()
    const assign = vi.spyOn(browser, 'assign').mockImplementation(() => {})
    const fake = createFakeSupabase()
    renderApp('/login', fake)
    await user.click(await screen.findByRole('button', { name: /continue with google/i }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.test/o/oauth2/auth?fake=1'))
    expect(fake.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: expect.objectContaining({ redirectTo: `${window.location.origin}/auth/callback`, skipBrowserRedirect: true }),
    })
  })

  it('resets the Google button when the user comes Back from Google without signing in', async () => {
    const user = userEvent.setup()
    vi.spyOn(browser, 'assign').mockImplementation(() => {})
    renderApp('/login', createFakeSupabase())
    await user.click(await screen.findByRole('button', { name: /continue with google/i }))
    expect(await screen.findByRole('button', { name: /opening google/i })).toBeDisabled()
    expect(sessionStorage.getItem('pocky.oauthIntent')).toBe('sign-in')

    // The browser restores this page from its back/forward cache, exactly as it was left.
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    expect(await screen.findByRole('button', { name: /continue with google/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /continue with phone number/i })).toBeEnabled()
    expect(sessionStorage.getItem('pocky.oauthIntent')).toBeNull()
  })

  it('says so when Google sign-in is not configured, instead of redirecting', async () => {
    stubAuthSettings({ google: false, phone: true })
    const user = userEvent.setup()
    const assign = vi.spyOn(browser, 'assign').mockImplementation(() => {})
    const fake = createFakeSupabase()
    renderApp('/login', fake)
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    await user.click(await screen.findByRole('button', { name: /continue with google/i }))
    expect(await screen.findByText(/google sign-in isn't set up/i)).toBeInTheDocument()
    expect(fake.auth.signInWithOAuth).not.toHaveBeenCalled()
    expect(assign).not.toHaveBeenCalled()
  })

  it('shows a connection error when the backend cannot be reached', async () => {
    stubAuthSettings('offline')
    renderApp('/login', createFakeSupabase())
    expect(await screen.findByText(/can't reach pocky's server/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
