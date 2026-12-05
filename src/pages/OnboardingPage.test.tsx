import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

describe('OnboardingPage', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('prefills a Google name, requires an avatar, saves, and opens the app', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({
      session: makeSession(),
      profile: makeProfile({ auth_provider: 'google', email: 'ananya@gmail.com', phone_number: null, full_name: 'Ananya Rao' }),
    })
    renderApp('/onboarding', fake)
    const name = await screen.findByLabelText('What should we call you?')
    expect(name).toHaveValue('Ananya Rao')
    expect(screen.getByText(/ananya@gmail.com/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: "Let's go" }))
    expect(await screen.findByText('Pick an avatar.')).toBeInTheDocument()
    expect(fake.profile?.onboarding_completed).toBe(false)

    await user.click(screen.getByRole('radio', { name: 'Avatar 🦊' }))
    await user.click(screen.getByRole('button', { name: "Let's go" }))
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app'))
    expect(fake.profile).toMatchObject({ full_name: 'Ananya Rao', avatar_emoji: '🦊', onboarding_completed: true })
  })

  it('a phone user must enter a name; whitespace is not a name', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile() })
    renderApp('/onboarding', fake)
    expect(await screen.findByText(/\+91 98765 43210/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('What should we call you?'), '   ')
    await user.click(screen.getByRole('radio', { name: 'Avatar 🐼' }))
    await user.click(screen.getByRole('button', { name: "Let's go" }))
    expect(await screen.findByText('Tell us what to call you.')).toBeInTheDocument()
    expect(fake.profile?.onboarding_completed).toBe(false)
  })
})
