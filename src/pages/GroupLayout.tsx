import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Outlet, useParams } from 'react-router'
import { ArrowLeftIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { groupDetailSource } from '../data/groups'
import { useGroupLive, type GroupSignal } from '../data/groupLive'
import { useSource } from '../data/source'
import { usePageTitle } from '../lib/usePageTitle'
import { GroupContext, type GroupContextValue } from './groupContext'

/**
 * A group's pages (the workspace, its ledger and its info panel): loads the group and its members once, keeps
 * them live over the group's Realtime channel, and shares them with the page below.
 */
export function GroupLayout() {
  const { groupId = '' } = useParams()
  // A different group starts from scratch (state, subscription, "no longer a member").
  return <GroupLoader key={groupId} groupId={groupId} />
}

function GroupLoader({ groupId }: { groupId: string }) {
  const source = useMemo(() => groupDetailSource(groupId), [groupId])
  const detail = useSource(source)
  const { refresh } = detail
  const found = detail.status === 'ready' && detail.data.found ? detail.data : null
  const [feedVersion, setFeedVersion] = useState(0)
  const [ledgerVersion, setLedgerVersion] = useState(0)
  const [deleted, setDeleted] = useState(false)
  /** The group's name while we had it, to explain if it goes away. */
  const [seenName, setSeenName] = useState<string | null>(null)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (found && found.group.name !== seenName) setSeenName(found.group.name)
  }, [found, seenName])

  useEffect(
    () => () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
    },
    [],
  )

  // Several signals often arrive together (e.g. a member added: "members" and "activity").
  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current)
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null
      refresh()
    }, 150)
  }, [refresh])

  const onSignal = useCallback(
    (signal: GroupSignal) => {
      if (signal === 'deleted') setDeleted(true)
      // Posting to the books changes the group's totals and your balance too.
      if (signal === 'members' || signal === 'group' || signal === 'ledger' || signal === 'resync') scheduleRefresh()
      if (signal === 'activity' || signal === 'resync') setFeedVersion((v) => v + 1)
      if (signal === 'ledger' || signal === 'resync') setLedgerVersion((v) => v + 1)
    },
    [scheduleRefresh],
  )
  const live = useGroupLive(found && !deleted ? groupId : null, onSignal)

  const value = useMemo<GroupContextValue | null>(
    () => (found ? { group: found.group, members: found.members, refresh, live, feedVersion, ledgerVersion } : null),
    [found, refresh, live, feedVersion, ledgerVersion],
  )

  if (deleted) return <GroupGone name={seenName} reason="deleted" />
  if (value) {
    return (
      <GroupContext.Provider value={value}>
        <Outlet />
      </GroupContext.Provider>
    )
  }
  return (
    <>
      <BackToGroups />
      {detail.status === 'loading' && <GroupPageSkeleton />}
      {detail.status === 'error' && <SectionError message={detail.message} onRetry={detail.retry} />}
      {detail.status === 'ready' && (seenName ? <GroupGone name={seenName} reason="removed" /> : <GroupMissing />)}
    </>
  )
}

export function BackToGroups() {
  return (
    <Link to={NAV.groups.to} className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
      <ArrowLeftIcon className="size-4" /> All groups
    </Link>
  )
}

const backToGroupsButton = 'inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft'

function GroupMissing() {
  usePageTitle('Group')
  return (
    <SectionCard id="group-missing" title="We couldn't find that group">
      <EmptyState
        emoji="🧭"
        title="This group isn't available"
        action={
          <Link to={NAV.groups.to} className={backToGroupsButton}>
            Back to your groups
          </Link>
        }
      >
        It may have been deleted, or you're no longer a member.
      </EmptyState>
    </SectionCard>
  )
}

/** Shown when the group goes away while it's open: deleted, or you were removed (or left elsewhere). */
function GroupGone({ name, reason }: { name: string | null; reason: 'deleted' | 'removed' }) {
  usePageTitle(name ?? 'Group')
  const group = name ?? 'This group'
  return (
    <>
      {reason === 'deleted' && <BackToGroups />}
      <SectionCard id="group-gone" title={reason === 'deleted' ? `${group} was deleted` : `You're no longer in ${group}`}>
        <EmptyState
          emoji={reason === 'deleted' ? '🗑️' : '👋'}
          title={reason === 'deleted' ? 'An admin deleted this group' : "You can't see this group any more"}
          action={
            <Link to={NAV.groups.to} className={backToGroupsButton}>
              Back to your groups
            </Link>
          }
        >
          {reason === 'deleted'
            ? 'Its members list and history were deleted for everyone.'
            : 'You were removed from it, or you left it on another device. Ask an admin if you think this is a mistake.'}
        </EmptyState>
      </SectionCard>
    </>
  )
}

function GroupPageSkeleton() {
  usePageTitle('Group')
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">
        Loading group
      </span>
      <div className="mb-[18px] overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
        <Skeleton className="h-20 rounded-none sm:h-24" />
        <div className="grid gap-2 px-4 pb-4 sm:px-5">
          <Skeleton className="-mt-10 size-20 rounded-full border-4 border-panel" />
          <Skeleton className="h-8 w-56 max-w-full" />
          <Skeleton className="h-4 w-72 max-w-full" />
        </div>
      </div>
      <div className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <Skeleton className="h-72 rounded-2xl" />
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    </div>
  )
}
