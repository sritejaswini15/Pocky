import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../../auth/context'
import {
  createGroupInviteLink,
  disableGroupInviteLink,
  fetchGroupInviteLink,
  GroupActionError,
  type Group,
  type GroupInviteLink as Link,
} from '../../lib/groups'
import { inviteMessage, inviteUrl } from '../../lib/invites'
import { ConfirmDialog } from '../ConfirmDialog'
import { LinkIcon, RetryIcon } from '../icons'
import { SectionError, Skeleton } from '../states'
import { useToast } from '../Toast'
import { Button, Notice } from '../ui'
import { ShareLink } from './ShareLink'

type State = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; link: Link | null }

/**
 * The group's shareable invite link: anyone who opens it can join until it expires (7 days).
 * People who may add members can create and share it; admins can also reset it (the old link
 * stops working) or turn it off. `version` changes when the group's feed changes, so a link
 * reset by someone else shows up here.
 */
export function GroupInviteLink({
  group,
  version = 0,
  manage = true,
}: {
  group: Pick<Group, 'id' | 'name' | 'status' | 'myRole' | 'canAddMembers'>
  version?: number
  /** Show the admin actions (reset, turn off). Off inside other dialogs. */
  manage?: boolean
}) {
  const { client, profile } = useAuth()
  const toast = useToast()
  const [state, setState] = useState<State>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<'reset' | 'off' | null>(null)
  const isAdmin = group.myRole === 'admin'
  const canShare = group.canAddMembers
  const myName = profile.status === 'ready' ? profile.profile.full_name : null

  useEffect(() => {
    if (!canShare) return
    const controller = new AbortController()
    fetchGroupInviteLink(client, group.id, controller.signal)
      .then((link) => {
        if (!controller.signal.aborted) setState({ status: 'ready', link })
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setState((s) =>
          s.status === 'ready' ? s : { status: 'error', message: err instanceof GroupActionError ? err.message : "We couldn't load the invite link." },
        )
      })
    return () => controller.abort()
  }, [client, group.id, canShare, version, attempt])

  const create = useCallback(async () => {
    if (creating) return
    setCreating(true)
    setError(null)
    try {
      const link = await createGroupInviteLink(client, group.id)
      setState({ status: 'ready', link: { ...link, createdByName: link.createdByName ?? myName } })
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't create the link. Please try again.")
    } finally {
      setCreating(false)
    }
  }, [client, group.id, creating, myName])

  if (!canShare) {
    return (
      <p className="m-0 text-sm text-mute">
        {group.status === 'archived' ? 'Restore the group to invite people.' : 'Only admins can invite people to this group.'}
      </p>
    )
  }
  if (state.status === 'loading') {
    return (
      <div aria-busy="true" className="grid gap-2">
        <span className="sr-only">Loading the invite link</span>
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-2/3" />
      </div>
    )
  }
  if (state.status === 'error') return <SectionError message={state.message} onRetry={() => setAttempt((n) => n + 1)} />

  const { link } = state
  const expires = link && new Date(link.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  return (
    <div className="grid gap-3">
      {link ? (
        <ShareLink
          url={inviteUrl(link.token)}
          message={inviteMessage({ groupName: group.name, inviterName: myName, url: inviteUrl(link.token) })}
          shareTitle={`Join ${group.name} on Pocky`}
          label="Group invite link"
          note={
            <>
              Anyone with this link can join {group.name} until {expires}
              {link.createdByName ? `. Created by ${link.createdByName}.` : '.'}
            </>
          }
        />
      ) : (
        <div className="grid gap-2">
          <p className="m-0 text-sm text-mute">
            Create a link to share in a chat. Anyone who opens it can join {group.name} for the next 7 days.
          </p>
          <Button onClick={create} loading={creating} className="justify-self-start">
            {!creating && <LinkIcon className="size-4" />} Create invite link
          </Button>
        </div>
      )}
      {error && <Notice>{error}</Notice>}

      {link && manage && isAdmin && (
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setConfirm('reset')} aria-haspopup="dialog" className="min-h-10 px-3 text-sm">
            <RetryIcon className="size-4" /> Reset link
          </Button>
          <Button variant="danger" onClick={() => setConfirm('off')} aria-haspopup="dialog" className="min-h-10 px-3 text-sm">
            Turn off link
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={confirm === 'reset'}
        onClose={() => setConfirm(null)}
        title="Reset the invite link?"
        description="The current link stops working straight away. You'll get a new one to share."
        confirmLabel="Reset link"
        busyLabel="Resetting…"
        tone="pink"
        onConfirm={async () => {
          const next = await createGroupInviteLink(client, group.id, { reset: true })
          setState({ status: 'ready', link: { ...next, createdByName: next.createdByName ?? myName } })
          setConfirm(null)
          toast.show('New invite link ready. The old one no longer works.')
        }}
      />
      <ConfirmDialog
        open={confirm === 'off'}
        onClose={() => setConfirm(null)}
        title="Turn off the invite link?"
        description="Nobody can join with it any more. You can create a new link later."
        confirmLabel="Turn off link"
        busyLabel="Turning off…"
        onConfirm={async () => {
          await disableGroupInviteLink(client, group.id)
          setState({ status: 'ready', link: null })
          setConfirm(null)
          toast.show('Invite link turned off')
        }}
      />
    </div>
  )
}
