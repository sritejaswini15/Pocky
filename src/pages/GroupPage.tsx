import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { AddMembersDialog } from '../components/groups/AddMembersDialog'
import { GroupForm } from '../components/groups/GroupForm'
import { GroupBadge, GroupRoleBadge, GroupStatusBadge } from '../components/groups/GroupVisuals'
import { MembersSection } from '../components/groups/MembersSection'
import { ArchiveIcon, ArrowLeftIcon, LogOutIcon, PencilIcon, RetryIcon, TrashIcon, UserPlusIcon } from '../components/icons'
import { Modal } from '../components/Modal'
import { NAV } from '../components/nav'
import { BalancePill, EmptyState, SectionCard, SectionError, Skeleton, UnavailableState } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, cx, Notice } from '../components/ui'
import { groupDetailSource, type GroupDetail } from '../data/groups'
import { useSource } from '../data/source'
import { whenLabel } from '../lib/greeting'
import {
  activityText,
  deleteGroup,
  groupChanges,
  GroupActionError,
  leaveGroup,
  membersSummary,
  setGroupArchived,
  themeTint,
  updateGroup,
  type Group,
  type GroupActivity,
  type GroupMember,
} from '../lib/groups'
import { usePageTitle } from '../lib/usePageTitle'

export function GroupPage() {
  const { groupId = '' } = useParams()
  const source = useMemo(() => groupDetailSource(groupId), [groupId])
  const detail = useSource(source)
  const title = detail.status === 'ready' && detail.data.found ? detail.data.group.name : 'Group'
  usePageTitle(title)

  return (
    <>
      <Link to={NAV.groups.to} className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
        <ArrowLeftIcon className="size-4" /> All groups
      </Link>
      {detail.status === 'loading' && <GroupPageSkeleton />}
      {detail.status === 'error' && <SectionError message={detail.message} onRetry={detail.retry} />}
      {detail.status === 'ready' &&
        (detail.data.found ? <GroupDetailView detail={detail.data} onChanged={detail.refresh} /> : <GroupMissing />)}
    </>
  )
}

type Dialog = 'edit' | 'add' | 'archive' | 'leave' | 'delete' | null

function GroupDetailView({ detail, onChanged }: { detail: Extract<GroupDetail, { found: true }>; onChanged: () => void }) {
  const { group, members, activity } = detail
  const { client, user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [restoring, setRestoring] = useState(false)
  const [restoreError, setRestoreError] = useState<string | null>(null)

  const me = user?.id ?? null
  const isAdmin = group.myRole === 'admin'
  const archived = group.status === 'archived'
  const close = () => setDialog(null)

  async function restore() {
    if (restoring) return
    setRestoring(true)
    setRestoreError(null)
    try {
      await setGroupArchived(client, group.id, false)
      toast.show(`${group.name} is active again`)
      onChanged()
    } catch (err) {
      setRestoreError(err instanceof GroupActionError ? err.message : "We couldn't restore the group. Please try again.")
    } finally {
      setRestoring(false)
    }
  }

  return (
    <>
      <GroupHero group={group} members={members} me={me} onEdit={isAdmin && !archived ? () => setDialog('edit') : undefined} />

      {archived && (
        <Notice
          tone="info"
          action={
            isAdmin ? (
              <Button className="min-h-[38px] px-3 text-sm" loading={restoring} onClick={restore}>
                {!restoring && <RetryIcon className="size-4" />} Restore
              </Button>
            ) : undefined
          }
        >
          This group is archived, so it's read-only and kept out of your active groups.
          {isAdmin ? ' Restore it to make changes.' : ' An admin can restore it.'}
        </Notice>
      )}
      {restoreError && <Notice>{restoreError}</Notice>}

      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid gap-[18px]">
          <SectionCard id="group-expenses" title="Expenses" subtitle="What the group has spent">
            <UnavailableState feature="expenses" emoji="🧾" title="No expenses yet">
              Shared expenses, who paid and who owes will appear here.
            </UnavailableState>
          </SectionCard>
          <SectionCard id="group-activity" title="Activity" subtitle="What's happened in this group">
            <ActivityList activity={activity} me={me} />
          </SectionCard>
        </div>

        <div className="grid gap-[18px]">
          <SectionCard id="group-balance" title="Your balance">
            <p className="m-0 text-lg">
              <BalancePill paise={group.myBalancePaise} />
            </p>
            <p className="mt-2 mb-0 text-sm text-mute">
              {group.myBalancePaise === 0
                ? 'Nothing is owed either way. Balances change as the group adds expenses.'
                : 'Settle up to clear your balance in this group.'}
            </p>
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
            <MembersSection group={group} members={members} onChanged={onChanged} />
            {!group.canAddMembers && !archived && (
              <p className="mt-2 mb-0 text-[13px] text-mute">Only admins can add people to this group.</p>
            )}
          </SectionCard>

          <SectionCard id="group-manage" title="Manage group">
            {isAdmin && !archived && <MembersCanAddSwitch group={group} onChanged={onChanged} />}
            <div className="grid gap-2">
              {isAdmin && !archived && (
                <Button onClick={() => setDialog('archive')} aria-haspopup="dialog" className="justify-start">
                  <ArchiveIcon /> Archive group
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
              onChanged()
            }
          }}
        />
      </Modal>

      <AddMembersDialog open={dialog === 'add'} onClose={close} group={group} onAdded={onChanged} />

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
          onChanged()
        }}
      />

      <ConfirmDialog
        open={dialog === 'leave'}
        onClose={close}
        title={`Leave ${group.name}?`}
        description={
          group.memberCount > 1
            ? `You'll lose access to this group. Your history stays with it.${isAdmin && members.filter((m) => m.status === 'active' && m.role === 'admin').length === 1 ? ' Another member will become admin.' : ''}`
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

function GroupHero({ group, members, me, onEdit }: { group: Group; members: GroupMember[]; me: string | null; onEdit?: () => void }) {
  const creator =
    group.createdBy === null
      ? 'a former member'
      : group.createdBy === me
        ? 'you'
        : (members.find((m) => m.userId === group.createdBy)?.name ?? 'a former member')
  const created = new Date(group.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

  return (
    <section aria-labelledby="group-title" className="mb-[18px] overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
      <div aria-hidden="true" className="h-24 sm:h-28" style={{ background: themeTint(group.theme) }} />
      <div className="px-4 pb-4 sm:px-5">
        <div className="-mt-10 flex flex-wrap items-end justify-between gap-3">
          <GroupBadge emoji={group.emoji} theme={group.theme} size="lg" ring />
          {onEdit && (
            <Button onClick={onEdit} aria-haspopup="dialog" className="min-h-[38px] px-3 text-sm">
              <PencilIcon className="size-4" /> Edit group
            </Button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 id="group-title" className="text-[clamp(26px,4vw,36px)] break-words text-balance">
            {group.name}
          </h1>
          <GroupStatusBadge status={group.status} />
          <GroupRoleBadge role={group.myRole} />
        </div>
        {group.description && <p className="mt-2 mb-0 text-[15px] break-words whitespace-pre-line">{group.description}</p>}
        <p className="mt-2 mb-0 text-sm text-mute">
          {membersSummary(group)} · Created {created} by {creator}
        </p>
      </div>
    </section>
  )
}

const ACTIVITY_EMOJI: Record<string, string> = {
  group_created: '✨',
  group_renamed: '✏️',
  emoji_changed: '🎨',
  theme_changed: '🎨',
  description_changed: '📝',
  group_archived: '🗃️',
  group_restored: '♻️',
  member_joined: '👋',
  member_left: '🚪',
  admin_assigned: '⭐',
  member_added: '🤝',
  member_invited: '✉️',
  invitation_cancelled: '✖️',
  member_removed: '👋',
  role_changed: '⭐',
  permissions_changed: '🔐',
}

function ActivityList({ activity, me }: { activity: GroupActivity[]; me: string | null }) {
  if (!activity.length) return <EmptyState emoji="🌱" title="Nothing has happened yet" compact />
  return (
    <ol className="m-0 grid list-none p-0">
      {activity.map((a) => (
        <li key={a.id} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-base">
            {ACTIVITY_EMOJI[a.kind] ?? '•'}
          </span>
          <span className="flex-1 text-sm font-bold">{activityText(a, me)}</span>
          <time dateTime={a.at} title={new Date(a.at).toLocaleString('en-IN')} className="text-[13px] whitespace-nowrap text-mute">
            {whenLabel(a.at)}
          </time>
        </li>
      ))}
    </ol>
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
    <div className="mb-3">
      <div className="flex items-center justify-between gap-3">
        <span className="grid">
          <span id="members-can-add-label" className="text-sm font-extrabold">
            Members can add people
          </span>
          <small className="text-[13px] text-mute">{on ? 'Anyone in the group can add or invite.' : 'Only admins can add or invite.'}</small>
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

function GroupMissing() {
  return (
    <SectionCard id="group-missing" title="We couldn't find that group">
      <EmptyState
        emoji="🧭"
        title="This group isn't available"
        action={
          <Link to={NAV.groups.to} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
            Back to your groups
          </Link>
        }
      >
        It may have been deleted, or you're no longer a member.
      </EmptyState>
    </SectionCard>
  )
}

function GroupPageSkeleton() {
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">
        Loading group
      </span>
      <div className="mb-[18px] overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
        <Skeleton className="h-24 rounded-none sm:h-28" />
        <div className="grid gap-2 px-4 pb-4 sm:px-5">
          <Skeleton className="-mt-10 size-20 rounded-full border-4 border-panel" />
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
      </div>
      <div className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <Skeleton className="h-48 rounded-2xl" />
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    </div>
  )
}
