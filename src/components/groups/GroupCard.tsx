import { Link } from 'react-router'
import { whenLabel } from '../../lib/greeting'
import { activityText, memberCountLabel, themeTint, type Group } from '../../lib/groups'
import { NAV } from '../nav'
import { BalancePill, Skeleton } from '../states'
import { GroupBadge, GroupRoleBadge, GroupStatusBadge } from './GroupVisuals'
import { cx } from '../ui'

export function groupPath(id: string): string {
  return `${NAV.groups.to}/${id}`
}

/**
 * A group in the Groups list: cover colour, emoji, name, status, members, last activity and the
 * user's balance. The whole card opens the group (the name is the link; it stretches over the card).
 */
export function GroupCard({ group, myUserId }: { group: Group; myUserId: string | null }) {
  const lastAt = group.lastActivity?.at ?? group.createdAt
  return (
    <article
      className={cx(
        'relative flex h-full flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-soft transition-colors hover:bg-chip/40',
        group.status === 'archived' && 'opacity-90',
      )}
    >
      <div aria-hidden="true" className="h-12 shrink-0" style={{ background: themeTint(group.theme) }} />
      <div className="flex flex-1 flex-col gap-1 px-4 pb-4">
        <div className="-mt-7 flex items-end justify-between gap-2">
          <GroupBadge emoji={group.emoji} theme={group.theme} size="md" ring />
          <span className="flex flex-wrap justify-end gap-1 pb-0.5">
            <GroupRoleBadge role={group.myRole} />
            <GroupStatusBadge status={group.status} />
          </span>
        </div>
        <div className="mt-1 flex items-baseline justify-between gap-2">
          <h2 className="truncate text-lg">
            <Link to={groupPath(group.id)} className="rounded-lg after:absolute after:inset-0 after:content-['']">
              {group.name}
            </Link>
          </h2>
          <small className="shrink-0 text-[13px] whitespace-nowrap text-mute">
            <span className="sr-only">Last activity </span>
            <time dateTime={lastAt}>{whenLabel(lastAt)}</time>
          </small>
        </div>
        <p className="m-0 truncate text-sm text-mute">
          {memberCountLabel(group.memberCount)}
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, </span>
          {group.lastActivity ? activityText(group.lastActivity, myUserId) : 'No activity yet'}
        </p>
        <div className="mt-auto pt-2">
          <BalancePill paise={group.myBalancePaise} />
        </div>
      </div>
    </article>
  )
}

export function GroupCardSkeleton() {
  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-panel shadow-soft" aria-hidden="true">
      <Skeleton className="h-12 rounded-none" />
      <div className="grid gap-2 px-4 pb-4">
        <Skeleton className="-mt-7 size-14 rounded-full border-4 border-panel" />
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-3.5 w-2/3" />
        <Skeleton className="h-3.5 w-3/4" />
        <Skeleton className="mt-1 h-5 w-24" />
      </div>
    </div>
  )
}
