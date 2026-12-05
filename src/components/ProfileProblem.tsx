import { useState } from 'react'
import { useAuth } from '../auth/context'
import { AuthHeading, AuthIntro, AuthScreen, BrandMark, Button, Notice } from './ui'

/** Signed in, but the profile couldn't be loaded. Offers a retry and a way out. */
export function ProfileProblem({ message }: { message: string }) {
  const { reloadProfile, signOut } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  return (
    <AuthScreen labelledBy="profile-problem-title">
      <BrandMark />
      <AuthHeading id="profile-problem-title">Hmm, that didn't load</AuthHeading>
      <AuthIntro>You're signed in, but we couldn't open your account just now.</AuthIntro>
      <Notice>{message}</Notice>
      <Button variant="pink" wide className="mb-2.5" onClick={reloadProfile}>
        Try again
      </Button>
      <Button
        variant="plain"
        wide
        loading={signingOut}
        onClick={async () => {
          setSigningOut(true)
          await signOut()
        }}
      >
        Sign out
      </Button>
    </AuthScreen>
  )
}
