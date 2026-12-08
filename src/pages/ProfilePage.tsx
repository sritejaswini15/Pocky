import { useState } from 'react'
import { useAuth } from '../auth/context'
import { AccountCard } from '../components/AccountCard'
import { LogOutIcon } from '../components/icons'
import { PaymentDetailsCard } from '../components/PaymentDetailsCard'
import { PageHeader } from '../components/PageHeader'
import { Button } from '../components/ui'
import { usePageTitle } from '../lib/usePageTitle'

export function ProfilePage() {
  usePageTitle('Profile')
  const auth = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  if (auth.profile.status !== 'ready') return null

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader kicker="You" title="Profile" />
      <AccountCard profile={auth.profile.profile} />
      <PaymentDetailsCard profile={auth.profile.profile} />
      <div className="mt-[18px]">
        <Button
          variant="danger"
          wide
          loading={signingOut}
          onClick={async () => {
            setSigningOut(true)
            await auth.signOut()
          }}
        >
          {!signingOut && <LogOutIcon />}
          Sign out
        </Button>
      </div>
    </div>
  )
}
