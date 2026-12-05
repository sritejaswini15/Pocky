/**
 * Google sign-in configuration, checked against the real local Supabase stack and (when Google is
 * switched on) the real Google OAuth endpoint. Run on its own with `npm run test:google`.
 *
 * What this proves: Supabase sends people to Google with Pocky's client ID and the right callback
 * URL, and Google recognises that client and accepts that callback. What it cannot prove: that
 * the client secret is right and that a real person can finish signing in. Google only checks the
 * secret after someone signs in, so that part is a manual check (see README, "Google OAuth setup").
 */
import { describe, expect, it } from 'vitest'
import { readLocalStack, readSupabaseEnv } from '../support/local-stack'

const stack = readLocalStack()
const settings = (await fetch(`${stack.apiUrl}/auth/v1/settings`, { headers: { apikey: stack.publishableKey } }).then((r) =>
  r.json(),
)) as { external?: Record<string, boolean> }
const googleEnabled = settings.external?.google === true
const configuredClientId = process.env.SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID || readSupabaseEnv().SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID || ''

const APP_CALLBACK = 'http://localhost:5173/auth/callback'
const SUPABASE_CALLBACK = `${stack.apiUrl}/auth/v1/callback`

/** Asks Supabase Auth to start a Google sign-in, without following its redirect. */
async function startGoogleSignIn(): Promise<Response> {
  const url = new URL(`${stack.apiUrl}/auth/v1/authorize`)
  url.searchParams.set('provider', 'google')
  url.searchParams.set('redirect_to', APP_CALLBACK)
  return fetch(url, { headers: { apikey: stack.publishableKey }, redirect: 'manual' })
}

/** Google's error page carries a protobuf-encoded reason; pull out its readable words. */
function googleErrorReason(errorPageUrl: URL): string {
  const encoded = errorPageUrl.searchParams.get('authError') ?? ''
  const decoded = Buffer.from(encoded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1')
  return (decoded.match(/[\x20-\x7e]{6,}/g) ?? []).join(' ').trim() || 'unknown reason'
}

describe.skipIf(googleEnabled)('Google sign-in while it is not configured', () => {
  it('the Auth server refuses to start a Google sign-in, so the app can say so', async () => {
    const res = await startGoogleSignIn()
    expect(res.status).toBe(400)
    const body = (await res.json()) as { msg?: string; error_code?: string }
    expect(body.msg).toMatch(/provider is not enabled/i)
  })
})

describe.runIf(googleEnabled)('Google sign-in configuration (local stack)', () => {
  it('has a Google client ID configured in supabase/.env', () => {
    expect(configuredClientId, 'SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID is empty in supabase/.env').toMatch(
      /^[\w-]+\.apps\.googleusercontent\.com$/,
    )
  })

  it("sends people to Google with Pocky's client ID and Supabase's callback URL", async () => {
    const res = await startGoogleSignIn()
    expect(res.status).toBe(302)
    const google = new URL(res.headers.get('location') ?? '')
    expect(google.origin).toBe('https://accounts.google.com')
    expect(google.searchParams.get('client_id')).toBe(configuredClientId)
    expect(google.searchParams.get('redirect_uri')).toBe(SUPABASE_CALLBACK)
    expect(google.searchParams.get('response_type')).toBe('code')
    expect(google.searchParams.get('scope')?.split(' ')).toEqual(expect.arrayContaining(['email', 'profile']))
  })

  it('Google recognises the client ID and accepts the redirect URI', async () => {
    const res = await startGoogleSignIn()
    const googleUrl = res.headers.get('location') ?? ''
    // Follow Google's own redirects the way a browser would, up to its sign-in or error page.
    const page = await fetch(googleUrl, {
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140 Safari/537.36' },
    })
    const finalUrl = new URL(page.url)
    const reason = finalUrl.pathname.includes('/signin/oauth/error') ? googleErrorReason(finalUrl) : null
    expect(
      reason,
      `Google rejected the sign-in request: ${reason}. invalid_client → the client ID is wrong or deleted; ` +
        `redirect_uri_mismatch → add ${SUPABASE_CALLBACK} to the OAuth client's Authorized redirect URIs.`,
    ).toBeNull()
    expect(finalUrl.hostname).toBe('accounts.google.com')
    expect(page.status).toBeLessThan(400)
  })
})
