import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { AddMembersDialog } from '../components/groups/AddMembersDialog'
import { GroupForm } from '../components/groups/GroupForm'
import { GroupInviteLink } from '../components/groups/GroupInviteLink'
import { GroupBadge, GroupRoleBadge, GroupStatusBadge } from '../components/groups/GroupVisuals'
import { MembersSection } from '../components/groups/MembersSection'
import { ArchiveIcon, ArrowLeftIcon, LogOutIcon, PencilIcon, RetryIcon, TrashIcon, UserPlusIcon } from '../components/icons'
import { Modal } from '../components/Modal'
import { NAV } from '../components/nav'
import { SectionCard } from '../components/states'
import { useToast } from '../components/Toast'
import { Avatar, Button, cx, Notice } from '../components/ui'
import {
  deleteGroup,
  groupChanges,
  GroupActionError,
  leaveGroup,
  membersSummary,
  setGroupArchived,
  updateGroup,
  type Group,
  type GroupMember,
} from '../lib/groups'
import { usePageTitle } from '../lib/usePageTitle'
import { useGroupContext } from './groupContext'

type Dialog = 'edit' | 'add' | 'archive' | 'leave' | 'delete' | null

/**
 * A group's information panel: about the group, its members and admins, the invite link, its
 * settings, and leaving, archiving or deleting it.
 */
export function GroupInfoPage() {
  const { group, members, refresh, feedVersion } = useGroupContext()
  const { client, user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)
  usePageTitle(`Group info · ${group.name}`)

  const me = user?.id ?? null
  const isAdmin = group.myRole === 'admin'
  const archived = group.status === 'archived'
  const admins = members.filter((m) => m.status === 'active' && m.role === 'admin')
  const close = () => setDialog(null)

  async function restore() {
    if (restoring) return
    setRestoring(true)
    setRestoreError(null)
    try {
      await setGroupArchived(client, group.id, false)
      toast.show(`${group.name} is active again`)
      refresh()
    } catch (err) {
      setRestoreError(err instanceof GroupActionError ? err.message : "We couldn't restore the group. Please try again.")
    } finally {
      setRestoring(false)
    }
  }

  const restoreButton = (
    <Button className="min-h-[38px] px-3 text-sm" loading={restoring} onClick={restore}>
      {!restoring && <RetryIcon className="size-4" />} Restore
    </Button>
  )

  return (
    <>
      <Link to=".." relative="path" className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
        <ArrowLeftIcon className="size-4" /> Back to {group.name}
      </Link>

      <header className="mb-[18px] flex items-center gap-3">
        <GroupBadge emoji={group.emoji} theme={group.theme} size="md" />
        <div className="min-w-0">
          <p className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">Group info</p>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[clamp(24px,3.4vw,32px)] break-words">{group.name}</h1>
            <GroupStatusBadge status={group.status} />
            <GroupRoleBadge role={group.myRole} />
          </div>
        </div>
      </header>

      {archived && (
        <Notice tone="info" action={isAdmin ? restoreButton : undefined}>
          This group is archived, so it's read-only and kept out of your active groups.
          {isAdmin ? ' Restore it to make changes.' : ' An admin can restore it.'}
        </Notice>
      )}
      {restoreError && <Notice>{restoreError}</Notice>}

      <div className="grid items-start gap-[18px] lg:grid-cols-2">
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard
            id="group-about"
            title="About"
            action={
              isAdmin && !archived ? (
                <Button onClick={() => setDialog('edit')} aria-haspopup="dialog" className="min-h-[38px] shrink-0 px-3 text-sm">
                  <PencilIcon className="size-4" /> Edit group
                </Button>
              ) : undefined
            }
          >
            <About group={group} members={members} me={me} />
          </SectionCard>

          <SectionCard
            id="group-members"
            title="Members"
            subtitle={membersSummary(group)}
            action={
              group.canAddMembers ? (
                <Button onClick={() => setDialog('add')} aria-haspopup="dialog" className="min-h-[38px] shrink-0 px-3 text-sm">
                  <UserPlusIcon className="size-4" /> Add people
                </Button>
              ) : undefined
            }
          >
            <MembersSection group={group} members={members} onChanged={refresh} />
            {!group.canAddMembers && !archived && <p className="mt-2 mb-0 text-[13px] text-mute">Only admins can add people to this group.</p>}
          </SectionCard>
        </div>

        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="group-admins" title="Admins" subtitle="Admins edit the group, manage members and change its settings.">
            <ul className="m-0 grid list-none gap-2 p-0">
              {admins.map((m) => (
                <li key={m.memberId} className="flex items-center gap-2.5">
                  <Avatar emoji={m.avatarEmoji} imageUrl={m.avatarUrl} name={m.name} size="sm" />
                  <span className="font-bold">
                    {m.name ?? 'Pocky member'}
                    {m.userId === me && <span className="font-semibold text-mute"> (you)</span>}
                  </span>
                </li>
              ))}
            </ul>
          </SectionCard>

          <SectionCard id="group-invite-link" title="Invite link" subtitle="A link anyone can use to join, for 7 days.">
            <GroupInviteLink group={group} version={feedVersion} />
          </SectionCard>

          <SectionCard id="group-settings" title="Settings">
            {isAdmin && !archived ? (
              <MembersCanAddSwitch group={group} onChanged={refresh} />
            ) : (
              <p className="m-0 text-sm">
                {group.membersCanAdd ? 'Every member can add and invite people.' : 'Only admins can add and invite people.'}{' '}
                <span className="text-mute">{isAdmin ? 'Restore the group to change this.' : 'Only admins can change this.'}</span>
              </p>
            )}
          </SectionCard>

          <SectionCard id="group-manage" title="Leave or archive">
            <div className="grid gap-2">
              {isAdmin && !archived && (
                <Button onClick={() => setDialog('archive')} aria-haspopup="dialog" className="justify-start">
                  <ArchiveIcon /> Archive group
                </Button>
              )}
              {isAdmin && archived && (
                <Button onClick={restore} loading={restoring} className="justify-start">
                  {!restoring && <RetryIcon />} Restore group
                </Button>
              )}
              <Button onClick={() => setDialog('leave')} aria-haspopup="dialog" className="justify-start">
                <LogOutIcon /> Leave group
              </Button>
              {isAdmin && (
                <Button variant="danger" onClick={() => setDialog('delete')} aria-haspopup="dialog" className="justify-start">
                  <TrashIcon /> Delete group
                </Button>
              )}
            </div>
            {!isAdmin && <p className="mt-2 mb-0 text-[13px] text-mute">Only admins can edit, archive or delete this group.</p>}
          </SectionCard>
        </div>
      </div>

      <Modal open={dialog === 'edit'} onClose={close} variant="sheet" title="Edit group" description="Changes are visible to everyone in the group.">
        <GroupForm
          initial={group}
          submitLabel="Save changes"
          busyLabel="Saving…"
          onCancel={close}
          onSubmit={async (values) => {
            const patch = groupChanges(group, values)
            await updateGroup(client, group.id, patch)
            close()
            if (Object.keys(patch).length) {
              toast.show('Group updated')
              refresh()
            }
          }}
        />
      </Modal>

      <AddMembersDialog open={dialog === 'add'} onClose={close} group={group} onAdded={refresh} />

      <ConfirmDialog
        open={dialog === 'archive'}
        onClose={close}
        title={`Archive ${group.name}?`}
        description="Archived groups move out of your active list and become read-only for everyone. Nothing is deleted, and an admin can restore it any time."
        confirmLabel="Archive group"
        busyLabel="Archiving…"
        tone="pink"
        onConfirm={async () => {
          await setGroupArchived(client, group.id, true)
          close()
          toast.show(`${group.name} archived`)
          refresh()
        }}
      />

      <ConfirmDialog
        open={dialog === 'leave'}
        onClose={close}
        title={`Leave ${group.name}?`}
        description={
          group.memberCount > 1
            ? `You'll lose access to this group. Your history stays with it.${isAdmin && admins.length === 1 ? ' Another member will become admin.' : ''}`
            : undefined
        }
        blockedReason={
          group.memberCount <= 1
            ? `You're the only member of ${group.name}, so you can't leave it. ${isAdmin ? 'Archive it to tuck it away, or delete it.' : ''}`.trim()
            : group.myBalancePaise !== 0
              ? 'You still have an unsettled balance in this group. Settle up before leaving.'
              : null
        }
        confirmLabel="Leave group"
        busyLabel="Leaving…"
        onConfirm={async () => {
          await leaveGroup(client, group.id)
          toast.show(`You left ${group.name}`)
          navigate(NAV.groups.to, { replace: true })
        }}
      />

      <ConfirmDialog
        open={dialog === 'delete'}
        onClose={close}
        title={`Delete ${group.name}?`}
        description="This permanently deletes the group, its members list and its history for everyone. It can't be undone. To keep the history, archive it instead."
        blockedReason={group.myBalancePaise !== 0 ? 'This group still has unsettled balances. Settle up before deleting it.' : null}
        confirmLabel="Delete for everyone"
        busyLabel="Deleting…"
        onConfirm={async () => {
          await deleteGroup(client, group.id)
          toast.show(`${group.name} was deleted`)
          navigate(NAV.groups.to, { replace: true })
        }}
      />
    </>
  )
}

function About({ group, members, me }: { group: Group; members: GroupMember[]; me: string | null }) {
  const creator =
    group.createdBy === null
      ? 'a former member'
      : group.createdBy === me
        ? 'you'
        : (members.find((m) => m.userId === group.createdBy)?.name ?? 'a former member')
  const created = new Date(group.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <>
      {group.description ? (
        <p className="m-0 text-[15px] break-words whitespace-pre-line">{group.description}</p>
      ) : (
        <p className="m-0 text-[15px] text-mute">No description yet.</p>
      )}
      <p className="mt-2 mb-0 text-sm text-mute">
        Created {created} by {creator}
      </p>
    </>
  )
}

/** Admin setting: whether every member, or only admins, can add people. */
function MembersCanAddSwitch({ group, onChanged }: { group: Group; onChanged: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const on = group.membersCanAdd

  async function toggle() {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await updateGroup(client, group.id, { members_can_add: !on })
      toast.show(on ? 'Only admins can add people now' : 'Every member can add people now')
      onChanged()
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't change that. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <span className="grid">
          <span id="members-can-add-label" className="text-sm font-extrabold">
            Members can add people
          </span>
          <small className="text-[13px] text-mute">
            {on ? 'Anyone in the group can add people and share the invite link.' : 'Only admins can add people or share the invite link.'}
          </small>
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="members-can-add-label"
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={toggle}
          className={cx(
            'relative h-7 w-12 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar disabled:opacity-60',
            on ? 'bg-bar' : 'bg-line',
          )}
        >
          <span aria-hidden="true" className={cx('absolute top-1 size-5 rounded-full bg-panel shadow-soft transition-all', on ? 'left-6' : 'left-1')} />
        </button>
      </div>
      {error && <Notice className="mt-2">{error}</Notice>}
    </div>
  )
}
