import { dashboardSources, type ActivityItem, type ActivityKind } from '../../data/dashboard'
import { useRefreshOnNotification } from '../../data/notifications'
import { useSource, type Source } from '../../data/source'
import { whenLabel } from '../../lib/greeting'
import { formatPaise } from '../../lib/money'
import { EmptyState, SectionCard, SectionError, UnavailableState } from '../states'
import { RowsSkeleton } from './GroupsOverview'

const KIND: Record<ActivityKind, { emoji: string; label: string }> = {
  'personal-expense': { emoji: '🧾', label: 'Personal expense' },
  'group-expense': { emoji: '👯', label: 'Group expense' },
  payment: { emoji: '💸', label: 'Payment' },
  settlement: { emoji: '🤝', label: 'Settlement' },
  pending: { emoji: '⏳', label: 'Needs your action' },
}

export function RecentActivity({ source = dashboardSources.recentActivity, limit = 6 }: { source?: Source<ActivityItem[]>; limit?: number }) {
  const activity = useSource(source)
  useRefreshOnNotification(activity.refresh)
  return (
    <SectionCard id="recent-activity" title="Recent activity" subtitle="Expenses, payments, settlements and pending actions">
      {activity.status === 'unavailable' && (
        <UnavailableState feature={activity.feature} emoji="🪙" title="Nothing here yet">
          Your personal and group expenses, payments and settlements will appear here as they happen.
        </UnavailableState>
      )}
      {activity.status === 'loading' && <RowsSkeleton label="Loading recent activity" />}
      {activity.status === 'error' && <SectionError message={activity.message} onRetry={activity.retry} />}
      {activity.status === 'ready' &&
        (activity.data.length === 0 ? (
          <EmptyState emoji="🪙" title="No activity yet" compact>
            Add your first expense to get things going.
          </EmptyState>
        ) : (
          <ul className="m-0 grid list-none p-0">
            {activity.data.slice(0, limit).map((item) => (
              <ActivityRow key={item.id} item={item} />
            ))}
          </ul>
        ))}
    </SectionCard>
  )
}

/* Prototype .row: icon, who/what, amount. */
function ActivityRow({ item }: { item: ActivityItem }) {
  const kind = KIND[item.kind]
  return (
    <li className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-chip text-[19px]">
        {item.emoji ?? kind.emoji}
      </span>
      <span className="grid min-w-0 flex-1">
        <b className="truncate font-extrabold">{item.title}</b>
        <small className="truncate text-[13px] text-mute">
          <span className="sr-only">{kind.label}: </span>
          {item.detail} · {whenLabel(item.at)}
        </small>
      </span>
      {item.amountPaise !== null && <span className="font-black whitespace-nowrap">{formatPaise(item.amountPaise)}</span>}
    </li>
  )
}
