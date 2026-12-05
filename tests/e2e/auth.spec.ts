import { readLocalStack } from '../support/local-stack'
import { authPhone } from '../integration/helpers'
import { backdateOtp, expect, newPhone, requestCode, test, typeCode } from './fixtures'

const stack = readLocalStack()

/** Which sign-in methods the local Auth server has switched on right now. */
async function authSettings(): Promise<{ google: boolean; phone: boolean }> {
  const res = await fetch(`${stack.apiUrl}/auth/v1/settings`, { headers: { apikey: stack.publishableKey } })
  const body = (await res.json()) as { external?: Record<string, boolean> }
  return { google: body.external?.google === true, phone: body.external?.phone === true }
}

test.describe('signed-out visitors', () => {
  test('cannot open protected routes', async ({ page }) => {
    for (const path of ['/app', '/onboarding', '/']) {
      await page.goto(path)
      await expect(page).toHaveURL(/\/login$/)
      await expect(page.getByRole('heading', { name: 'Welcome to Pocky' })).toBeVisible()
    }
  })

  test('see an honest message when Google sign-in is not configured', async ({ page }) => {
    test.skip((await authSettings()).google, 'Google is configured on the local stack (see the next test)')
    await page.goto('/login')
    await page.getByRole('button', { name: 'Continue with Google' }).click()
    await expect(page.getByText("Google sign-in isn't set up on this Pocky server yet.")).toBeVisible()
    await expect(page).toHaveURL(/\/login$/)
  })

  test('Continue with Google hands off to Google through Supabase, with PKCE and the Pocky callback', async ({ page }) => {
    test.skip(!(await authSettings()).google, 'Google is not configured on the local stack (supabase/.env)')
    await page.goto('/login')
    const toSupabase = page.waitForRequest((r) => r.url().startsWith(`${stack.apiUrl}/auth/v1/authorize`))
    const toGoogle = page.waitForRequest((r) => r.url().startsWith('https://accounts.google.com/o/oauth2/'))
    await page.getByRole('button', { name: 'Continue with Google' }).click()

    const authorize = new URL((await toSupabase).url())
    expect(authorize.searchParams.get('provider')).toBe('google')
    expect(authorize.searchParams.get('redirect_to')).toBe('http://localhost:5174/auth/callback')
    expect(authorize.searchParams.get('code_challenge_method')).toBe('s256')
    expect(authorize.searchParams.get('code_challenge')).toBeTruthy()

    const google = new URL((await toGoogle).url())
    expect(google.searchParams.get('client_id')).toMatch(/\.apps\.googleusercontent\.com$/)
    expect(google.searchParams.get('redirect_uri')).toBe(`${stack.apiUrl}/auth/v1/callback`)
    expect(google.searchParams.get('prompt')).toBe('select_account')
    // Google shows its account chooser, not an OAuth error (wrong client ID / redirect URI).
    await page.waitForURL((url) => url.hostname === 'accounts.google.com' && !url.pathname.startsWith('/o/oauth2/'))
    expect(new URL(page.url()).pathname).not.toContain('/signin/oauth/error')
  })

  test('a cancelled Google sign-in explains itself and signs nobody in', async ({ page }) => {
    await page.goto('/auth/callback?error=access_denied&error_description=The+user+denied+the+request')
    await expect(page.getByText(/google sign-in was cancelled/i)).toBeVisible()
    await page.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(page).toHaveURL(/\/login$/)
  })
})

test.describe('phone OTP journey', () => {
  test('new user registers, onboards, stays signed in across reload and reopen, then signs out', async ({
    page,
    context,
    sink,
    createdPhones,
  }) => {
    const phone = newPhone(createdPhones)
    await page.goto('/login')
    const code = await requestCode(page, sink, phone)
    await expect(page.getByText(`+91 ${phone.slice(3, 8)} ${phone.slice(8)}`)).toBeVisible()
    await expect(page.getByRole('button', { name: /resend code in/i })).toBeDisabled()

    await typeCode(page, code)
    await expect(page.getByRole('heading', { name: /you're in/i })).toBeVisible()
    await expect(page).toHaveURL(/\/onboarding$/)

    // Onboarding: verified number shown, name + avatar required.
    await expect(page.getByText(/verified phone/i)).toBeVisible()
    await page.getByLabel('What should we call you?').fill('Meera Nair')
    await page.getByRole('radio', { name: 'Avatar 🦋' }).click()
    await page.getByRole('button', { name: "Let's go" }).click()
    await expect(page).toHaveURL(/\/app$/)
    await expect(page.getByRole('heading', { name: 'Hey Meera Nair 👋' })).toBeVisible()

    // Refresh keeps the session.
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Hey Meera Nair 👋' })).toBeVisible()

    // Close the tab and open the app again in the same browser profile.
    const reopened = await context.newPage()
    await page.close()
    await reopened.goto('/app')
    await expect(reopened.getByRole('heading', { name: 'Hey Meera Nair 👋' })).toBeVisible()

    // Signed-in users don't see the sign-in page again.
    await reopened.goto('/login')
    await expect(reopened).toHaveURL(/\/app$/)

    // Sign out (from Profile) clears the session; protected pages are closed again.
    await reopened.getByRole('navigation', { name: 'Bottom' }).getByRole('link', { name: 'Profile' }).click()
    await expect(reopened).toHaveURL(/\/app\/profile$/)
    await reopened.getByRole('button', { name: 'Sign out' }).click()
    await expect(reopened).toHaveURL(/\/login$/)
    const stored = await reopened.evaluate(() => localStorage.getItem('pocky-auth'))
    expect(stored).toBeNull()
    await reopened.goto('/app')
    await expect(reopened).toHaveURL(/\/login$/)
  })

  test('returning user goes straight to the app with their profile intact', async ({ page, sink, db, createdPhones }) => {
    const phone = newPhone(createdPhones)
    await page.goto('/login')
    await typeCode(page, await requestCode(page, sink, phone))
    await expect(page).toHaveURL(/\/onboarding$/)
    await page.getByLabel('What should we call you?').fill('Arjun')
    await page.getByRole('radio', { name: 'Avatar 🐯' }).click()
    await page.getByRole('button', { name: "Let's go" }).click()
    await expect(page).toHaveURL(/\/app$/)
    await page.getByRole('navigation', { name: 'Bottom' }).getByRole('link', { name: 'Profile' }).click()
    await page.getByRole('button', { name: 'Sign out' }).click()
    await expect(page).toHaveURL(/\/login$/)

    await backdateOtp(db, phone, 120) // skip the 60 s resend interval instead of sleeping
    await typeCode(page, await requestCode(page, sink, phone))
    await expect(page).toHaveURL(/\/app$/)
    await expect(page.getByRole('heading', { name: 'Hey Arjun 👋' })).toBeVisible()
    const { rows } = await db.query('select count(*)::int as n from public.profiles where phone_number = $1', [phone])
    expect(rows[0].n).toBe(1)
  })

  test('a wrong code is rejected and the right one still works', async ({ page, sink, createdPhones }) => {
    const phone = newPhone(createdPhones)
    await page.goto('/login')
    const code = await requestCode(page, sink, phone)
    const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')

    await typeCode(page, wrong)
    await expect(page.getByRole('alert')).toContainText("That code isn't right")
    await expect(page).toHaveURL(/\/auth\/verify$/)

    await typeCode(page, code)
    await expect(page).toHaveURL(/\/onboarding$/)
  })

  test('the documented local test number signs in with its fixed code (no SMS needed)', async ({ page, db, createdPhones }) => {
    // README → "Local test credentials". +1 201-555-0101 is a reserved fictional number; its code
    // is fixed in supabase/config.jsonc (local stack only). A pre-existing account is left alone.
    const phone = '+12015550101'
    const before = await db.query('select id from auth.users where phone = $1', [authPhone(phone)])
    if (before.rowCount === 0) createdPhones.add(phone)
    else await backdateOtp(db, phone, 120)

    await page.goto('/login')
    await page.getByRole('button', { name: 'Continue with Phone Number' }).click()
    await page.getByRole('combobox', { name: 'Country' }).selectOption('US')
    await page.getByLabel('Mobile number').fill('201 555 0101')
    await page.getByRole('button', { name: 'Send code' }).click()
    await expect(page).toHaveURL(/\/auth\/verify$/)
    await expect(page.getByText('+1 201 555 0101')).toBeVisible()
    await typeCode(page, '123456')
    await expect(page).toHaveURL(before.rowCount === 0 ? /\/onboarding$/ : /\/(onboarding|app)$/)

    const { rows } = await db.query('select auth_provider from public.profiles where phone_number = $1', [phone])
    expect(rows).toEqual([{ auth_provider: 'phone' }])
  })

  test('"Change number" goes back with the number prefilled and does not send a second SMS', async ({ page, sink, createdPhones }) => {
    const phone = newPhone(createdPhones)
    await page.goto('/login')
    await requestCode(page, sink, phone)
    await page.getByRole('button', { name: 'Change number' }).click()
    await expect(page).toHaveURL(/\/login$/)
    await expect(page.getByLabel('Mobile number')).not.toHaveValue('')
    expect(sink.countFor(phone)).toBe(1)
  })
})
