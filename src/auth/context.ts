import { createContext, useContext } from 'react'
import type { Session, User } from '@supabase/supabase-js'
import type { PublicConfig } from '../lib/env'
import type { PockyClient } from '../lib/supabase'
import type { Profile } from '../lib/profile'

export type AuthStatus = 'loading' | 'signedOut' | 'signedIn'

export type ProfileState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; profile: Profile }
  | { status: 'missing' }
  | { status: 'error'; message: string }

export type AuthContextValue = {
  client: PockyClient
  config: PublicConfig
  status: AuthStatus
  session: Session | null
  user: User | null
  profile: ProfileState
  /** A message for the sign-in screen, e.g. after a session expired or was revoked. */
  notice: string | null
  clearNotice: () => void
  reloadProfile: () => void
  setProfile: (profile: Profile) => void
  /** Signs out of this device; `notice` is then shown on the sign-in page. */
  signOut: (notice?: string) => Promise<void>
  /** Revoke all of this user's sessions on every device. */
  signOutEverywhere: () => Promise<{ error?: string }>
}

export const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext)
  if (!value) throw new Error('useAuth must be used inside <AuthProvider>')
  return value
}
