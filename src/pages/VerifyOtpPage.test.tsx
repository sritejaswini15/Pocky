import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { authApiError, createFakeSupabase, makeProfile } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'
import { readPendingOtp, savePendingOtp } from '../lib/otp'

const PHONE = '+919876543210'

describe('VerifyOtpPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('without a pending code, sends the user back to sign in', async () => {
    renderApp('/auth/verify', createFakeSupabase())
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
  })

  it('verifies the code, shows success, and sends a new user to onboarding', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() })
    const user = userEvent.setup()
    const fake = createFakeSupabase({ profile: makeProfile({ onboarding_completed: false }) })
    renderApp('/auth/verify', fake)
    expect(await screen.findByText('+91 98765 43210')).toBeInTheDocument()
    expect(screen.getByText(/code expires in/i)).toHaveTextContent('5:00')
    await user.keyboard('123456') // auto-submits on the sixth digit
    expect(fake.auth.verifyOtp).toHaveBeenCalledTimes(1)
    expect(fake.auth.verifyOtp).toHaveBeenCalledWith({ phone: PHONE, token: '123456', type: 'sms' })
    expect(await screen.findByRole('heading', { name: /you're in/i })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/onboarding'), { timeout: 3000 })
    expect(readPendingOtp()).toBeNull()
  })

  it('sends a returning, onboarded user straight to the app', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() })
    const user = userEvent.setup()
    const fake = createFakeSupabase({ profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/auth/verify', fake)
    await screen.findByText('+91 98765 43210')
    await user.keyboard('123456')
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app'), { timeout: 3000 })
  })

  it('rejects a wrong code, clears the boxes and lets the user retry', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() })
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    fake.auth.verifyOtp.mockResolvedValueOnce({ data: { user: null, session: null }, error: authApiError('otp_expired', 'Token has expired or is invalid', 403) })
    renderApp('/auth/verify', fake)
    await screen.findByText('+91 98765 43210')
    await user.keyboard('000000')
    expect(await screen.findByRole('alert')).toHaveTextContent("That code isn't right")
    for (const box of screen.getAllByRole('textbox')) expect(box).toHaveValue('')
    expect(screen.getByTestId('location')).toHaveTextContent('/auth/verify')
  })

  it('tells the user when the code has expired', async () => {
    // Sent 10 minutes ago: past the 5-minute expiry.
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() - 10 * 60_000 })
    renderApp('/auth/verify', createFakeSupabase())
    expect(await screen.findByText(/this code has expired/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Resend code' })).toBeEnabled()
  })

  it('explains that the code expired when the server rejects it after the expiry time', async () => {
    // The code expires 1 s from now; the server takes 1.2 s to answer "expired or invalid".
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() - 299_000 })
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    fake.auth.verifyOtp.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 1200))
      return { data: { user: null, session: null }, error: authApiError('otp_expired', 'Token has expired or is invalid', 403) }
    })
    renderApp('/auth/verify', fake)
    await screen.findByText('+91 98765 43210')
    await user.keyboard('123456')
    expect(await screen.findByRole('alert', {}, { timeout: 3000 })).toHaveTextContent('This code has expired. Request a new one below.')
  })

  it('keeps Resend disabled with a countdown during the cooldown', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() })
    const fake = createFakeSupabase()
    renderApp('/auth/verify', fake)
    const resend = await screen.findByRole('button', { name: /resend code in (1:00|0:5\d)/i })
    expect(resend).toBeDisabled()
    expect(fake.auth.signInWithOtp).not.toHaveBeenCalled()
  })

  it('resends only after the cooldown and resets the timer', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() - 61_000 })
    const user = userEvent.setup()
    const fake = createFakeSupabase()
    renderApp('/auth/verify', fake)
    await user.click(await screen.findByRole('button', { name: 'Resend code' }))
    expect(fake.auth.signInWithOtp).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/we sent a new code/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /resend code in/i })).toBeDisabled()
    expect(readPendingOtp()!.sentAt).toBeGreaterThan(Date.now() - 5_000)
  })

  it('"Change number" returns to the phone form with the number prefilled', async () => {
    savePendingOtp({ phone: PHONE, purpose: 'sign-in', sentAt: Date.now() })
    const user = userEvent.setup()
    renderApp('/auth/verify', createFakeSupabase())
    await user.click(await screen.findByRole('button', { name: 'Change number' }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/login'))
    expect(screen.getByLabelText('Mobile number')).toHaveValue('098765 43210')
    expect(readPendingOtp()).toBeNull()
  })
})
