import { useId, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { BellIcon, CheckIcon, GroupsIcon, PiggyIcon, ReceiptIcon, SettingsIcon, SettleIcon } from '../components/icons'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton, TINTS } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, cx } from '../components/ui'
import { notificationsChanged, notificationsSource, useNotificationsChanged } from '../data/notifications'
import { useSource } from '../data/source'
import { GroupActionError } from '../lib/groups'
import {
  markAllNotificationsRead,
  notificationAge,
  notificationTopic,
  setNotificationsRead,
  type AppNotification,
} from '../lib/notifications'
import { useNow } from '../lib/useNow'
import { usePageTitle } from '../lib/usePageTitle'

const PAGE = 50
const MAX = 200

const TOPIC_ICONS = { group: GroupsIcon, expense: ReceiptIcon, payment: SettleIcon, budget: PiggyIcon } as const
const TOPIC_TINTS = { group: TINTS.lavender, expense: TINTS.sky, payment: TINTS.mint, budget: TINTS.butter } as const

/**
 * Your notifications (/app/notifications), newest first: everything that happened in your groups
 * that concerns you, your budgets and reminders to settle. Opening one marks it read and goes to
 * what it's about. ?show=unread lists only unread ones. New ones arrive live.
 */
export function NotificationsPage() {
  usePageTitle('Notifications')
  const { client } = useAuth()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const unreadOnly = params.get('show') === 'unread'
  const [limit, setLimit] = useState(PAGE)
  const source = useMemo(() => notificationsSource(limit, unreadOnly), [limit, unreadOnly])
  const page = useSource(source)
  const [busy, setBusy] = useState(false)
  useNotificationsChanged(() => page.refresh())

  const unread = page.status === 'ready' ? page.data.unread : 0

  const markAll = async () => {
    setBusy(true)
    try {
      const n = await markAllNotificationsRead(client)
      toast.show(n === 1 ? 'Marked 1 notification as read.' : `Marked ${n} notifications as read.`)
      notificationsChanged()
    } catch (err) {
      toast.show(err instanceof GroupActionError ? err.message : "We couldn't mark your notifications as read. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        kicker="Activity"
        title="Notifications"
        actions={
          <div className="flex flex-wrap gap-2">
            <Button onClick={markAll} disabled={unread === 0} loading={busy}>
              <CheckIcon className="size-4" /> Mark all as read
            </Button>
            <Link
              to="/app/settings#notifications"
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold whitespace-nowrap shadow-soft"
            >
              <SettingsIcon className="size-4" /> Choose what you get
            </Link>
          </div>
        }
      >
        <p className="mt-1.5 mb-0 max-w-xl text-mute">
          Invitations, expenses to review, payments and budgets: what happened that concerns you.
          {page.status === 'ready' && (unread > 0 ? ` ${unread} unread.` : ' You’re all caught up.')}
        </p>
      </PageHeader>

      <div className="grid gap-[18px]">
        <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
          {(
            [
              ['all', 'All'],
              ['unread', 'Unread'],
            ] as const
          ).map(([key, label]) => {
            const on = (key === 'unread') === unreadOnly
            return (
              <button
                key={key}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setLimit(PAGE)
                  setParams(key === 'unread' ? { show: 'unread' } : {}, { replace: true })
                }}
                className={cx(
                  'inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3.5 text-sm font-extrabold',
                  on ? 'border-transparent bg-ink text-bg' : 'border-line bg-panel hover:bg-chip',
                )}
              >
                {label}
                {key === 'unread' && page.status === 'ready' && <span className={cx('tabular-nums', on ? 'opacity-80' : 'text-mute')}>{unread}</span>}
              </button>
            )
          })}
        </div>

        <SectionCard id="notification-list" title={unreadOnly ? 'Unread' : 'All notifications'}>
          {page.status === 'loading' && (
            <div aria-busy="true" className="grid gap-2">
              <span role="status" className="sr-only">
                Loading your notifications
              </span>
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
              <Skeleton className="h-20" />
            </div>
          )}
          {page.status === 'error' && <SectionError message={page.message} onRetry={page.retry} />}
          {page.status === 'ready' &&
            (page.data.notifications.length === 0 ? (
              <EmptyState emoji={unreadOnly ? '✅' : '🔔'} title={unreadOnly ? 'Nothing unread' : 'No notifications yet'}>
                {unreadOnly
                  ? 'You’ve read everything. New notifications appear here as they arrive.'
                  : 'When someone adds you to a group, an expense needs your answer, a payment comes in or a budget runs low, you’ll see it here.'}
              </EmptyState>
            ) : (
              <>
                <ul className="m-0 grid list-none gap-2 p-0" aria-label="Notifications">
                  {page.data.notifications.map((n) => (
                    <NotificationRow key={n.id} notification={n} />
                  ))}
                </ul>
                {page.data.hasMore &&
                  (limit < MAX ? (
                    <div className="mt-3 flex justify-center">
                      <Button onClick={() => setLimit((l) => Math.min(l + PAGE, MAX))}>
                        Show older notifications
                      </Button>
                    </div>
                  ) : (
                    <p className="mt-3 mb-0 text-center text-sm text-mute">Showing your latest {MAX} notifications.</p>
                  ))}
              </>
            ))}
        </SectionCard>
      </div>
    </>
  )
}

function NotificationRow({ notification: n }: { notification: AppNotification }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const now = useNow(60_000)
  const topic = notificationTopic(n.kind)
  const Icon = TOPIC_ICONS[topic]
  const unread = n.readAt === null
  const detailsId = useId()

  const open = () => {
    if (unread) {
      setNotificationsRead(client, [n.id], true)
        .then(() => notificationsChanged())
        .catch(() => undefined)
    }
    navigate(n.link)
  }

  const toggle = async () => {
    try {
      await setNotificationsRead(client, [n.id], unread)
      notificationsChanged()
    } catch (err) {
      toast.show(err instanceof GroupActionError ? err.message : "We couldn't change that. Please try again.")
    }
  }

  return (
    <li
      className={cx(
        'flex items-start gap-3 rounded-xl border p-3',
        unread ? 'border-line bg-chip/60' : 'border-transparent bg-transparent hover:bg-chip/40',
      )}
    >
      <span
        aria-hidden="true"
        className="mt-0.5 grid size-10 shrink-0 place-items-center rounded-xl"
        style={{ background: TOPIC_TINTS[topic], color: '#2E2440' }}
      >
        <Icon className="size-5" />
      </span>
      <button
        type="button"
        onClick={open}
        aria-label={unread ? `Unread: ${n.title}` : n.title}
        aria-describedby={detailsId}
        className="min-w-0 flex-1 rounded-lg text-left"
      >
        <span className={cx('block', unread ? 'font-black' : 'font-bold')}>{n.title}</span>
        <span id={detailsId} className="mt-0.5 block text-sm text-mute">
          {n.body}{' '}
          <time dateTime={n.createdAt} className="mt-1 block text-[13px]">
            {notificationAge(n.createdAt, new Date(now))}
          </time>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {unread && <span aria-hidden="true" className="size-2.5 rounded-full bg-bar" />}
        <button
          type="button"
          onClick={toggle}
          className="grid size-10 place-items-center rounded-lg text-mute hover:bg-chip hover:text-ink"
          aria-label={unread ? `Mark “${n.title}” as read` : `Mark “${n.title}” as unread`}
          title={unread ? 'Mark as read' : 'Mark as unread'}
        >
          {unread ? <CheckIcon className="size-4" /> : <BellIcon className="size-4" />}
        </button>
      </div>
    </li>
  )
}
