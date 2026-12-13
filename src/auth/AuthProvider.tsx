import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { isAuthApiError, type Session } from '@supabase/supabase-js'
import type { PublicConfig } from '../lib/env'
import { forgetPushOnSignOut } from '../lib/push'
import { clearStoredSession, type PockyClient } from '../lib/supabase'
import { fetchProfile, type Profile } from '../lib/profile'
import { clearPendingOtp } from '../lib/otp'
import { browser } from '../lib/browser'
import { AuthContext, type AuthContextValue, type AuthStatus, type ProfileState } from './context'

const SESSION_ENDED = 'Your session has ended. Please sign in again.'

export function AuthProvider({
  client,
  config,
  children,
}: {
  client: PockyClient
  config: PublicConfig
  children: ReactNode
}) {
  const [status, setStatus] = useState<AuthStatus>('loading')
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfileState] = useState<ProfileState>({ status: 'idle' })
  const [notice, setNotice] = useState<string | null>(null)
  const [profileVersion, setProfileVersion] = useState(0)
  const userInitiatedSignOut = useRef(false)

  // 1. Follow Supabase Auth. INITIAL_SESSION restores a persisted session on load; the client
  //    refreshes access tokens on its own and reports TOKEN_REFRESHED / SIGNED_OUT.
  useEffect(() => {
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (event === 'SIGNED_OUT') {
        if (!userInitiatedSignOut.current) setNotice(SESSION_ENDED)
        userInitiatedSignOut.current = false
      }
      if (event === 'SIGNED_IN') setNotice(null)
      if (event === 'USER_UPDATED') setProfileVersion((v) => v + 1)
      setSession(next)
      setStatus(next ? 'signedIn' : 'signedOut')
    })
    return () => data.subscription.unsubscribe()
  }, [client])

  const userId = session?.user.id ?? null

  // 2. A session restored from storage may have been revoked elsewhere (sign-out on another
  //    device, user deleted). getUser() asks the Auth server. For a revoked session supabase-js
  //    removes it itself and emits SIGNED_OUT (→ "session ended" notice); any other 401/403
  //    (e.g. the user was deleted) ends the local session here.
  useEffect(() => {
    if (!userId) return
    let cancelled = false
    void client.auth.getUser().then(({ error }) => {
      if (cancelled || !error) return
      if (isAuthApiError(error) && (error.status === 401 || error.status === 403)) {
        void client.auth.signOut({ scope: 'local' })
      }
      // Network errors keep the session: the user may simply be offline.
    })
    return () => {
      cancelled = true
    }
  }, [client, userId])

  // 3. Load the profile for the signed-in user. Reloads keep showing the current profile.
  useEffect(() => {
    if (!userId) {
      setProfileState({ status: 'idle' })
      return
    }
    let cancelled = false
    setProfileState((prev) =>
      prev.status === 'ready' && prev.profile.id === userId ? prev : { status: 'loading' },
    )
    fetchProfile(client, userId)
      .then((result) => {
        if (cancelled) return
        switch (result.status) {
          case 'ok':
            setProfileState({ status: 'ready', profile: result.profile })
            break
          case 'missing':
            setProfileState({ status: 'missing' })
            break
          case 'unauthorized':
            void client.auth.signOut({ scope: 'local' })
            break
          case 'error':
            setProfileState((prev) =>
              prev.status === 'ready' && prev.profile.id === userId
                ? prev
                : { status: 'error', message: result.message },
            )
            break
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProfileState({ status: 'error', message: "Can't reach Pocky's server. Check your connection and try again." })
        }
      })
    return () => {
      cancelled = true
    }
  }, [client, userId, profileVersion])

  const reloadProfile = useCallback(() => setProfileVersion((v) => v + 1), [])

  const setProfile = useCallback((next: Profile) => {
    setProfileState({ status: 'ready', profile: next })
  }, [])

  const signOut = useCallback(async (afterwards?: string) => {
    userInitiatedSignOut.current = true
    clearPendingOtp()
    setNotice(null)
    // This browser stops getting push notifications for this account.
    await forgetPushOnSignOut(client)
    // scope 'local' clears this device first, then revokes this session's refresh token.
    const { error } = await client.auth.signOut({ scope: 'local' })
    if (error) {
      // Make sure nothing of the session survives on this device, then start clean.
      clearStoredSession()
      browser.assign('/login')
      return
    }
    if (afterwards) setNotice(afterwards)
  }, [client])

  /**
   * Revokes every session of this user (all devices), then clears this one. If the server can't
   * be reached nothing is revoked, so the user stays signed in and is told, rather than getting a
   * misleading local-only sign-out.
   */
  const signOutEverywhere = useCallback(async (): Promise<{ error?: string }> => {
    userInitiatedSignOut.current = true
    // No device gets push notifications for this account any more.
    await forgetPushOnSignOut(client, true)
    const { error } = await client.auth.signOut({ scope: 'global' })
    if (error) {
      userInitiatedSignOut.current = false
      return { error: "Couldn't reach Pocky's server, so you're still signed in everywhere. Please try again." }
    }
    clearPendingOtp()
    setNotice(null)
    return {}
  }, [client])

  const value = useMemo<AuthContextValue>(
    () => ({
      client,
      config,
      status,
      session,
      user: session?.user ?? null,
      profile,
      notice,
      clearNotice: () => setNotice(null),
      reloadProfile,
      setProfile,
      signOut,
      signOutEverywhere,
    }),
    [client, config, status, session, profile, notice, reloadProfile, setProfile, signOut, signOutEverywhere],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
