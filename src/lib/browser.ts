/** Thin wrappers around browser navigation so tests can observe full-page redirects. */
export const browser = {
  assign(url: string): void {
    window.location.assign(url)
  },
  origin(): string {
    return window.location.origin
  },
}

export const OAUTH_CALLBACK_PATH = '/auth/callback'

export function oauthCallbackUrl(): string {
  return `${browser.origin()}${OAUTH_CALLBACK_PATH}`
}

/** Why the user left for Google, so /auth/callback knows where to send them back. */
export type OAuthIntent = 'sign-in' | 'link-google'
const OAUTH_INTENT_KEY = 'pocky.oauthIntent'

export function rememberOAuthIntent(intent: OAuthIntent, storage: Storage = sessionStorage): void {
  storage.setItem(OAUTH_INTENT_KEY, intent)
}

export function takeOAuthIntent(storage: Storage = sessionStorage): OAuthIntent | null {
  const value = storage.getItem(OAUTH_INTENT_KEY)
  storage.removeItem(OAUTH_INTENT_KEY)
  return value === 'sign-in' || value === 'link-google' ? value : null
}

export function peekOAuthIntent(storage: Storage = sessionStorage): OAuthIntent | null {
  const value = storage.getItem(OAUTH_INTENT_KEY)
  return value === 'sign-in' || value === 'link-google' ? value : null
}
