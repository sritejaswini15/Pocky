import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { GroupBadge } from '../components/groups/GroupVisuals'
import { useToast } from '../components/Toast'
import { AuthHeading, AuthIntro, AuthScreen, Button, FullScreenLoader, Logo, Notice, Spinner } from '../components/ui'
import { acceptInvite, fetchInvite, GroupActionError, memberCountLabel, type InvitePreview } from '../lib/groups'
import { clearPendingInvite, JOIN_PATH, readPendingInvite, savePendingInvite, tokenFromHash } from '../lib/invites'
import { usePageTitle } from '../lib/usePageTitle'

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; invite: InvitePreview | null }

/**
 * Where invitation links land (/join#<token>). Works signed out: it shows what the invitation is
 * for, and the token waits in this tab while the person signs in or creates an account; Pocky
 * brings them back here afterwards (see destinationFor). Signed in, one tap joins the group.
 */
export function JoinPage() {
  const auth = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const toast = useToast()
  usePageTitle('Join a group')

  // The link's token moves from the address bar into session storage, so it survives sign-in.
  const [token] = useState(() => {
    const fromLink = tokenFromHash(location.hash)
    if (fromLink) savePendingInvite(fromLink)
    return fromLink ?? readPendingInvite()
  })
  useEffect(() => {
    if (location.hash) navigate(JOIN_PATH, { replace: true })
  }, [location.hash, navigate])

  const userId = auth.user?.id ?? null
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [joining, setJoining] = useState(false)
  const [joinError, setJoinError] = useState<string | null>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    if (!token || auth.status === 'loading') return
    const controller = new AbortController()
    setLoad({ status: 'loading' })
    fetchInvite(auth.client, token, controller.signal)
      .then((invite) => setLoad({ status: 'ready', invite }))
      .catch((err) => {
        if (controller.signal.aborted) return
        setLoad({ status: 'error', message: err instanceof GroupActionError ? err.message : "We couldn't open this invitation. Please try again." })
      })
    return () => controller.abort()
  }, [token, auth.client, auth.status, userId, attempt])

  // Once an invitation can't be used any more (or the person is in), stop carrying it around.
  const settled = load.status === 'ready' && (load.invite === null || load.invite.status !== 'pending')
  useEffect(() => {
    if (settled) clearPendingInvite()
  }, [settled])

  function leave(to: string) {
    clearPendingInvite()
    navigate(to, { replace: true })
  }

  async function join(invite: InvitePreview) {
    if (!token || inFlight.current) return
    inFlight.current = true
    setJoining(true)
    setJoinError(null)
    try {
      const groupId = await acceptInvite(auth.client, token)
      // The guard stays closed: we're leaving this page.
      clearPendingInvite()
      toast.show(`You joined ${invite.groupName} 🎉`)
      navigate(`/app/groups/${groupId}`, { replace: true })
    } catch (err) {
      inFlight.current = false
      setJoining(false)
      setJoinError(err instanceof GroupActionError ? err.message : "We couldn't add you to the group. Please try again.")
      if (err instanceof GroupActionError && ['PKY09', 'PKY10', 'PKY11'].includes(err.code ?? '')) setAttempt((n) => n + 1)
    }
  }

  const goHome = (
    <Button variant="pink" wide onClick={() => leave(auth.status === 'signedIn' ? '/app' : '/login')}>
      {auth.status === 'signedIn' ? 'Go to your dashboard' : 'Go to Pocky'}
    </Button>
  )

  if (!token) {
    return (
      <AuthScreen labelledBy="join-title">
        <Logo />
        <AuthHeading id="join-title">This link isn't complete</AuthHeading>
        <AuthIntro>Open the invitation link again from the message you received, or ask for a new one.</AuthIntro>
        {goHome}
      </AuthScreen>
    )
  }

  if (load.status === 'loading' || auth.status === 'loading') return <FullScreenLoader label="Opening your invitation…" />

  if (load.status === 'error') {
    return (
      <AuthScreen labelledBy="join-title">
        <Logo />
        <AuthHeading id="join-title">We couldn't open this invitation</AuthHeading>
        <Notice>{load.message}</Notice>
        <Button variant="pink" wide onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </Button>
      </AuthScreen>
    )
  }

  const invite = load.invite
  if (!invite) {
    return (
      <AuthScreen labelledBy="join-title">
        <Logo />
        <AuthHeading id="join-title">This invitation link isn't valid</AuthHeading>
        <AuthIntro>It may have been replaced by a newer link. Ask whoever invited you to send it again.</AuthIntro>
        {goHome}
      </AuthScreen>
    )
  }

  const inviter = invite.inviterName ?? 'Someone'
  const header = (
    <div className="mt-4 flex justify-center">
      <GroupBadge emoji={invite.groupEmoji} theme={invite.groupTheme} size="lg" />
    </div>
  )

  if (invite.status === 'joined') {
    return (
      <AuthScreen labelledBy="join-title">
        <Logo />
        {header}
        <AuthHeading id="join-title">You're in {invite.groupName}</AuthHeading>
        <AuthIntro>You're already a member of this group.</AuthIntro>
        <Button variant="pink" wide onClick={() => leave(`/app/groups/${invite.groupId}`)}>
          Open the group
        </Button>
      </AuthScreen>
    )
  }

  if (invite.status !== 'pending') {
    const copy = {
      expired: { title: 'This invitation has expired', body: `Invitation links last 7 days. Ask ${inviter} to send you a new one.` },
      used: { title: 'This invitation has already been used', body: `Each link works once. If it wasn't you, ask ${inviter} for a new one.` },
      cancelled: { title: 'This invitation was cancelled', body: `Ask ${inviter} if you should still join ${invite.groupName}.` },
    }[invite.status]
    return (
      <AuthScreen labelledBy="join-title">
        <Logo />
        {header}
        <AuthHeading id="join-title">{copy.title}</AuthHeading>
        <AuthIntro>{copy.body}</AuthIntro>
        {goHome}
      </AuthScreen>
    )
  }

  const profile = auth.profile.status === 'ready' ? auth.profile.profile : null
  return (
    <AuthScreen labelledBy="join-title">
      <Logo />
      {header}
      <AuthHeading id="join-title">Join {invite.groupName}</AuthHeading>
      <AuthIntro>
        {inviter} invited {invite.invitedName && !profile ? invite.invitedName : 'you'} to split costs together on Pocky.{' '}
        <span className="whitespace-nowrap">{memberCountLabel(invite.memberCount)} so far.</span>
      </AuthIntro>
      {joinError && <Notice>{joinError}</Notice>}

      {auth.status === 'signedOut' ? (
        <>
          <Button variant="pink" wide onClick={() => navigate('/login')}>
            Sign in to join
          </Button>
          <p className="mt-3 mb-0 text-[13px] text-mute">New to Pocky? You'll create your account in the same step.</p>
        </>
      ) : !profile ? (
        <p role="status" className="m-0 flex items-center justify-center gap-2 font-bold text-mute">
          <Spinner /> Loading your profile…
        </p>
      ) : !profile.onboarding_completed ? (
        <Button variant="pink" wide onClick={() => navigate('/onboarding')}>
          Finish setting up your profile
        </Button>
      ) : (
        <div className="grid gap-2">
          <Button variant="pink" wide loading={joining} onClick={() => join(invite)}>
            {joining ? 'Joining…' : `Join ${invite.groupName}`}
          </Button>
          <Button wide disabled={joining} onClick={() => leave('/app')}>
            Not now
          </Button>
        </div>
      )}
    </AuthScreen>
  )
}
