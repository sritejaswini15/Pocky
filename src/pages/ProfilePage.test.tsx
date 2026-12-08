import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeSupabase, makeProfile, makeSession } from '../../tests/support/fake-supabase'
import { renderApp, stubAuthSettings } from '../../tests/support/render-app'

describe('ProfilePage · payment details', () => {
  beforeEach(() => {
    stubAuthSettings()
  })

  it('adds, changes and removes your UPI ID, and never asks for a PIN', async () => {
    const user = userEvent.setup()
    const fake = createFakeSupabase({ session: makeSession(), profile: makeProfile({ full_name: 'Hari', onboarding_completed: true }) })
    renderApp('/app/profile', fake)

    const card = await screen.findByRole('region', { name: 'Payment details' })
    expect(card).toHaveTextContent('No UPI ID yet.')
    expect(card).toHaveTextContent('Pocky never asks for your UPI PIN')
    await user.click(within(card).getByRole('button', { name: 'Add UPI ID' }))
    expect(within(card).queryByLabelText(/pin/i)).not.toBeInTheDocument()

    // Checked before it's saved.
    await user.type(within(card).getByLabelText('UPI ID'), 'Hari Menon')
    await user.click(within(card).getByRole('button', { name: 'Save UPI ID' }))
    expect(within(card).getByText('A UPI ID has an @ in it, like name@okaxis.')).toBeInTheDocument()
    expect(within(card).getByLabelText('UPI ID')).toHaveAttribute('aria-invalid', 'true')

    // Tidied: no spaces, lower case.
    await user.clear(within(card).getByLabelText('UPI ID'))
    await user.type(within(card).getByLabelText('UPI ID'), ' Hari.Menon@OkAxis ')
    await user.click(within(card).getByRole('button', { name: 'Save UPI ID' }))
    expect(await within(card).findByTestId('my-upi-id')).toHaveTextContent('hari.menon@okaxis')
    expect(fake.from).toHaveBeenCalledWith('profiles')

    await user.click(within(card).getByRole('button', { name: 'Remove' }))
    expect(await within(card).findByText(/No UPI ID yet/)).toBeInTheDocument()
  })
})
