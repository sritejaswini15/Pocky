/** TEST-ONLY: renders the real routes + providers around a fake Supabase client. */
import { render } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { vi } from 'vitest'
import { AuthProvider } from '../../src/auth/AuthProvider'
import { AuthContext, type AuthContextValue } from '../../src/auth/context'
import { ToastProvider } from '../../src/components/Toast'
import { AppRoutes } from '../../src/App'
import { createFakeSupabase, makeSession, TEST_CONFIG, type FakeSupabase } from './fake-supabase'

function LocationProbe() {
  const location = useLocation()
  return (
    <>
      <output data-testid="location">{location.pathname}</output>
      <output data-testid="search">{location.search}</output>
    </>
  )
}

export function stubAuthSettings(external: { google: boolean; phone: boolean } | 'offline' = { google: true, phone: true }) {
  const fetchMock = vi.fn(async () => {
    if (external === 'offline') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify({ external }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** Renders a single component with a signed-in auth context, router and toasts. */
export function renderWithAuth(ui: React.ReactNode, fake: FakeSupabase = createFakeSupabase({ session: makeSession() })) {
  const session = makeSession()
  const value = {
    client: fake.client,
    config: TEST_CONFIG,
    status: 'signedIn',
    session,
    user: session.user,
    profile: { status: 'idle' },
    notice: null,
    clearNotice: () => {},
    reloadProfile: () => {},
    setProfile: () => {},
    signOut: async () => {},
    signOutEverywhere: async () => ({}),
  } satisfies AuthContextValue
  return render(
    <MemoryRouter>
      <ToastProvider>
        <AuthContext.Provider value={value}>
          {ui}
          <LocationProbe />
        </AuthContext.Provider>
      </ToastProvider>
    </MemoryRouter>,
  )
}

export function renderApp(path: string, fake: FakeSupabase, state?: unknown) {
  return render(
    <MemoryRouter initialEntries={[state === undefined ? path : { pathname: path, state }]}>
      <ToastProvider>
        <AuthProvider client={fake.client} config={TEST_CONFIG}>
          <AppRoutes />
          <LocationProbe />
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>,
  )
}
