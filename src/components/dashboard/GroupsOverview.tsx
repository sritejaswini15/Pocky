import { Link } from 'react-router'
import { dashboardSources, type GroupSummary } from '../../data/dashboard'
import { MONEY_KINDS, useRefreshOnNotification } from '../../data/notifications'
import { useSource, type Source } from '../../data/source'
import { whenLabel } from '../../lib/greeting'
import { useCreateGroup } from '../groups/CreateGroup'
import { ChevronRightIcon, PlusIcon } from '../icons'
import { NAV } from '../nav'
import { BalancePill, EmptyState, SectionCard, SectionError, Skeleton, UnavailableState } from '../states'
import { Button } from '../ui'

export function GroupsOverview({ source = dashboardSources.groups, limit = 4 }: { source?: Source<GroupSummary[]>; limit?: number }) {
  const groups = useSource(source)
  useRefreshOnNotification(groups.refresh, MONEY_KINDS)
  const { openCreateGroup } = useCreateGroup()
  return (
    <SectionCard
      id="groups-overview"
      title="Your groups"
      subtitle="Who you share costs with"
      action={
        <Link
          to={NAV.groups.to}
          className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-xl border border-line bg-chip px-3 text-sm font-extrabold shadow-soft"
        >
          View all groups <ChevronRightIcon className="size-4" />
        </Link>
      }
    >
      {groups.status === 'unavailable' && (
        <UnavailableState feature={groups.feature} emoji="👯" title="No groups yet">
          Trips, flats and dinner clubs will show up here with their members, latest activity and your balance.
        </UnavailableState>
      )}
      {groups.status === 'loading' && <RowsSkeleton label="Loading your groups" />}
      {groups.status === 'error' && <SectionError message={groups.message} onRetry={groups.retry} />}
      {groups.status === 'ready' &&
        (groups.data.length === 0 ? (
          <EmptyState
            emoji="👯"
            title="You're not in any groups yet"
            compact
            action={
              <Button variant="pink" className="min-h-[38px] px-3 text-sm" onClick={openCreateGroup} aria-haspopup="dialog">
                <PlusIcon className="size-4" /> Create a group
              </Button>
            }
          >
            Make one for a trip, your flat or the family to start sharing costs.
          </EmptyState>
        ) : (
          <ul className="m-0 grid list-none p-0">
            {groups.data.slice(0, limit).map((g) => (
              <GroupRow key={g.id} group={g} />
            ))}
          </ul>
        ))}
    </SectionCard>
  )
}

/* Prototype .gi group row: tinted emoji, name + time, last activity, balance pill. Opens the group. */
function GroupRow({ group }: { group: GroupSummary }) {
  return (
    <li className="border-t border-line first:border-t-0">
      <Link to={`${NAV.groups.to}/${group.id}`} className="-mx-2 flex items-start gap-3 rounded-xl px-2 py-2.5 hover:bg-chip/60">
        <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full text-[22px]" style={{ background: group.tint }}>
          {group.emoji}
        </span>
        <span className="grid flex-1 gap-0.5">
          <span className="flex justify-between gap-1.5">
            <b className="truncate font-extrabold">{group.name}</b>
            {group.lastActivity && <small className="text-[13px] whitespace-nowrap text-mute">{whenLabel(group.lastActivity.at)}</small>}
          </span>
          <span className="truncate text-sm text-mute">
            {group.memberCount} {group.memberCount === 1 ? 'member' : 'members'}
            {group.lastActivity ? ` · ${group.lastActivity.text}` : ' · No activity yet'}
          </span>
          <span className="mt-0.5">
            <BalancePill paise={group.myBalancePaise} />
          </span>
        </span>
      </Link>
    </li>
  )
}

export function RowsSkeleton({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div aria-busy="true">
      <span role="status" className="sr-only">
        {label}
      </span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
          <Skeleton className="size-11 shrink-0 rounded-full" />
          <div className="grid flex-1 gap-1.5">
            <Skeleton className="h-4 w-2/5" />
            <Skeleton className="h-3.5 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  )
}
