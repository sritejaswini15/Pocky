import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { useAuth } from '../../auth/context'
import { useGroupFeed } from '../../data/groupFeed'
import type { LiveStatus } from '../../data/groupLive'
import {
  activityAmount,
  activityText,
  activityTitle,
  GroupActionError,
  isMoneyActivity,
  MESSAGE_MAX,
  messageLength,
  normalizeMessage,
  postGroupMessage,
  type Group,
  type GroupActivity,
  type MoneyActivityKind,
} from '../../lib/groups'
import { formatPaise } from '../../lib/money'
import { ArrowDownIcon, CheckIcon, FlagIcon, ReceiptIcon, RetryIcon, SendIcon, SettleIcon, WalletIcon } from '../icons'
import { EmptyState, SectionError, Skeleton, TINTS } from '../states'
import { Avatar, Button, cx } from '../ui'

/**
 * The group's activity feed, oldest at the top and newest at the bottom, like a chat: messages,
 * money events (cards) and changes to the group. New items arrive live (see GroupLayout); members
 * post messages at the bottom.
 */
export function GroupFeed({ group, version, live }: { group: Group; version: number; live: LiveStatus }) {
  const { user } = useAuth()
  const me = user?.id ?? null
  const feed = useGroupFeed(group.id)
  const { syncLatest } = feed
  const scroller = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const prepending = useRef<{ height: number; top: number } | null>(null)
  const edges = useRef<{ first: number | null; last: number | null }>({ first: null, last: null })
  const [unseen, setUnseen] = useState(0)

  // A live signal (or joining the channel) says there may be something new. The version the feed
  // mounted with is already covered by its first page.
  const syncedVersion = useRef(version)
  useEffect(() => {
    if (version === syncedVersion.current) return
    syncedVersion.current = version
    void syncLatest()
  }, [version, syncLatest])

  // Keep the reader's place: start at the newest item, stay put when older items load above, and
  // follow new items only if already at the bottom (or it's your own message).
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || feed.status !== 'ready') return
    const first = feed.items[0]?.id ?? null
    const last = feed.items.at(-1)?.id ?? null
    const prev = edges.current
    edges.current = { first, last }
    if (prev.last === null) {
      el.scrollTop = el.scrollHeight
      return
    }
    if (prepending.current && first !== prev.first) {
      el.scrollTop = prepending.current.top + (el.scrollHeight - prepending.current.height)
      prepending.current = null
      return
    }
    if (last !== null && last !== prev.last) {
      const added = feed.items.filter((a) => a.id > (prev.last ?? 0))
      if (atBottom.current || added.some((a) => a.kind === 'message' && a.actorId === me)) {
        el.scrollTop = el.scrollHeight
        setUnseen(0)
      } else {
        setUnseen((n) => n + added.length)
      }
    }
  }, [feed.items, feed.status, me])

  function onScroll() {
    const el = scroller.current
    if (!el) return
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
    if (atBottom.current && unseen) setUnseen(0)
  }

  function loadOlder() {
    const el = scroller.current
    if (el) prepending.current = { height: el.scrollHeight, top: el.scrollTop }
    void feed.loadOlder()
  }

  function jumpToNewest() {
    const el = scroller.current
    if (el) el.scrollTop = el.scrollHeight
    atBottom.current = true
    setUnseen(0)
  }

  return (
    <section aria-labelledby="group-feed-title" className="flex min-w-0 flex-col rounded-2xl border border-line bg-panel shadow-soft">
      <div className="flex items-start justify-between gap-2.5 border-b border-line px-4 pt-4 pb-3">
        <div>
          <h2 id="group-feed-title" className="text-[19px]">
            Activity
          </h2>
          <p className="mt-1 mb-0 text-sm text-mute">Messages, expenses and changes, as they happen</p>
        </div>
        <LiveBadge status={live} />
      </div>

      <div className="relative">
        <div ref={scroller} onScroll={onScroll} className="max-h-[min(66dvh,620px)] min-h-[240px] overflow-y-auto overscroll-contain px-3 py-3 sm:px-4">
          {feed.status === 'loading' && <FeedSkeleton />}
          {feed.status === 'error' && <SectionError message={feed.error ?? "We couldn't load this group's activity."} onRetry={feed.retry} />}
          {feed.status === 'ready' && (
            <>
              {feed.hasOlder && (
                <div className="mb-3 flex justify-center">
                  <Button onClick={loadOlder} loading={feed.loadingOlder} className="min-h-9 px-3 text-sm">
                    Show earlier activity
                  </Button>
                </div>
              )}
              {feed.items.length ? (
                <div role="log" aria-label="Group activity">
                  <FeedList items={feed.items} me={me} />
                </div>
              ) : (
                <EmptyState emoji="🌱" title="Nothing here yet" compact>
                  Say hello to get things started.
                </EmptyState>
              )}
            </>
          )}
        </div>
        {unseen > 0 && (
          <button
            type="button"
            onClick={jumpToNewest}
            className="absolute bottom-3 left-1/2 inline-flex min-h-9 -translate-x-1/2 items-center gap-1.5 rounded-full bg-ink px-3.5 text-sm font-extrabold text-panel shadow-soft"
          >
            <ArrowDownIcon className="size-4" /> {unseen === 1 ? '1 new update' : `${unseen} new updates`}
          </button>
        )}
      </div>

      {feed.notice && (
        <p role="status" className="mx-4 mb-0 flex flex-wrap items-center gap-2 text-sm font-bold text-badi">
          {feed.notice}
          <button type="button" onClick={() => void syncLatest()} className="inline-flex items-center gap-1 underline underline-offset-2">
            <RetryIcon className="size-3.5" /> Try again
          </button>
        </p>
      )}

      {group.status === 'archived' ? (
        <p className="m-0 border-t border-line px-4 py-3 text-sm text-mute">This group is archived, so new messages are off.</p>
      ) : (
        <MessageComposer group={group} onPosted={() => void syncLatest()} />
      )}
    </section>
  )
}

/* ---------- Live status ---------- */

function LiveBadge({ status }: { status: LiveStatus }) {
  const label = status === 'live' ? 'Live' : status === 'connecting' ? 'Connecting…' : 'Reconnecting…'
  return (
    <span
      role="status"
      title={status === 'live' ? 'New activity shows up as it happens.' : 'New activity will show up once the connection is back.'}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-chip px-2.5 py-1 text-[12px] font-extrabold text-mute"
    >
      <span aria-hidden="true" className={cx('size-2 rounded-full', status === 'live' ? 'bg-[#3BB273]' : status === 'connecting' ? 'bg-line' : 'bg-[#E0A13A]')} />
      {label}
      {status === 'live' && <span className="sr-only">: new activity shows up as it happens</span>}
    </span>
  )
}

/* ---------- The list ---------- */

function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso)
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return d.toLocaleDateString('en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  })
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase()
}

function FeedList({ items, me }: { items: GroupActivity[]; me: string | null }) {
  let lastDay = ''
  return (
    <ol className="m-0 grid list-none gap-2.5 p-0">
      {items.map((item) => {
        const day = new Date(item.at).toDateString()
        const separator = day !== lastDay
        lastDay = day
        return (
          <Fragment key={item.id}>
            {separator && (
              <li className="my-1 flex items-center gap-3 text-[12px] font-extrabold text-mute">
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
                {dayLabel(item.at)}
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
              </li>
            )}
            <FeedItem item={item} me={me} />
          </Fragment>
        )
      })}
    </ol>
  )
}

function FeedItem({ item, me }: { item: GroupActivity; me: string | null }) {
  if (item.kind === 'message' && item.body) return <MessageItem item={item} me={me} />
  if (isMoneyActivity(item)) return <MoneyItem item={item} me={me} />
  return <EventItem item={item} me={me} />
}

function MessageItem({ item, me }: { item: GroupActivity; me: string | null }) {
  const mine = !!me && item.actorId === me
  return (
    <li className={cx('flex items-end gap-2', mine ? 'justify-end' : 'justify-start')}>
      {!mine && (
        <span aria-hidden="true">
          <Avatar emoji={item.actorAvatarEmoji} imageUrl={item.actorAvatarUrl} name={item.actorName} size="sm" />
        </span>
      )}
      <div className={cx('flex max-w-[82%] min-w-0 flex-col sm:max-w-[70%]', mine ? 'items-end' : 'items-start')}>
        {mine ? <span className="sr-only">You:</span> : <span className="mb-0.5 ml-1 text-[12px] font-extrabold text-mute">{item.actorName ?? 'Former member'}</span>}
        <p
          className={cx(
            'm-0 rounded-2xl px-3.5 py-2 text-[15px] whitespace-pre-wrap [overflow-wrap:anywhere]',
            mine ? 'rounded-br-md bg-pink text-pinkink' : 'rounded-bl-md bg-chip',
          )}
        >
          {item.body}
        </p>
        <time dateTime={item.at} title={new Date(item.at).toLocaleString('en-IN')} className="mx-1 mt-0.5 text-[11px] text-mute">
          {timeLabel(item.at)}
        </time>
      </div>
    </li>
  )
}

const MONEY: Record<MoneyActivityKind, { label: string; icon: ComponentType<{ className?: string }>; tint: string; fallbackTitle: string }> = {
  expense_created: { label: 'Expense added', icon: ReceiptIcon, tint: TINTS.peach, fallbackTitle: 'New expense' },
  expense_approved: { label: 'Expense approved', icon: CheckIcon, tint: TINTS.mint, fallbackTitle: 'Expense' },
  expense_disputed: { label: 'Expense disputed', icon: FlagIcon, tint: TINTS.blush, fallbackTitle: 'Expense' },
  payment_recorded: { label: 'Payment recorded', icon: WalletIcon, tint: TINTS.sky, fallbackTitle: 'Payment' },
  settlement_completed: { label: 'Settlement completed', icon: SettleIcon, tint: TINTS.lavender, fallbackTitle: 'Settled up' },
}

function MoneyItem({ item, me }: { item: GroupActivity & { kind: MoneyActivityKind }; me: string | null }) {
  const id = useId()
  const style = MONEY[item.kind]
  const amount = activityAmount(item)
  const reason = typeof item.details.reason === 'string' && item.details.reason.trim() ? item.details.reason.trim() : null
  return (
    <li className="flex justify-center">
      <article aria-labelledby={id} className="w-full max-w-md overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
        <div className="flex items-center gap-2 px-3.5 py-1.5 text-[12px] font-black tracking-wide text-[#2B2623] uppercase" style={{ background: style.tint }}>
          <style.icon className="size-4" />
          <span id={id}>{style.label}</span>
          <time dateTime={item.at} className="ml-auto font-bold normal-case">
            {timeLabel(item.at)}
          </time>
        </div>
        <div className="flex items-start justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0">
            <p className="m-0 font-extrabold break-words">{activityTitle(item) ?? style.fallbackTitle}</p>
            <p className="mt-0.5 mb-0 text-sm text-mute">{activityText(item, me)}</p>
            {reason && <p className="mt-1 mb-0 text-sm break-words">“{reason}”</p>}
          </div>
          {amount !== null && <b className="shrink-0 text-xl font-black">{formatPaise(amount)}</b>}
        </div>
      </article>
    </li>
  )
}

const EVENT_EMOJI: Record<string, string> = {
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
  invite_link_created: '🔗',
  invite_link_disabled: '🔗',
}

function EventItem({ item, me }: { item: GroupActivity; me: string | null }) {
  return (
    <li className="flex justify-center">
      <p className="m-0 inline-flex max-w-full items-center gap-2 rounded-full bg-chip px-3 py-1 text-center text-[13px] font-bold text-mute">
        <span aria-hidden="true">{EVENT_EMOJI[item.kind] ?? '•'}</span>
        <span className="[overflow-wrap:anywhere] text-ink">{activityText(item, me)}</span>
        <time dateTime={item.at} className="shrink-0 text-[11px] font-semibold">
          {timeLabel(item.at)}
        </time>
      </p>
    </li>
  )
}

function FeedSkeleton() {
  return (
    <div aria-busy="true" className="grid gap-3">
      <span role="status" className="sr-only">
        Loading activity
      </span>
      <Skeleton className="mx-auto h-6 w-48 rounded-full" />
      <Skeleton className="h-12 w-2/3 rounded-2xl" />
      <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
      <Skeleton className="mx-auto h-24 w-full max-w-md rounded-2xl" />
    </div>
  )
}

/* ---------- Writing a message ---------- */

const newRequestId = () => crypto.randomUUID()
const characters = (n: number) => `${n} ${n === 1 ? 'character' : 'characters'}`

function MessageComposer({ group, onPosted }: { group: Group; onPosted: () => void }) {
  const { client } = useAuth()
  const ids = { input: useId(), count: useId(), error: useId() }
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The same id for retries of the same text, so a send whose reply was lost never posts twice.
  const requestId = useRef(newRequestId())
  const inFlight = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const body = normalizeMessage(text)
  const length = messageLength(body)
  const tooLong = length > MESSAGE_MAX
  const showCount = length > MESSAGE_MAX - 100

  async function send() {
    if (inFlight.current || !body) return
    if (tooLong) {
      setError(`Keep it under ${MESSAGE_MAX} characters.`)
      return
    }
    inFlight.current = true
    setSending(true)
    setError(null)
    try {
      await postGroupMessage(client, group.id, body, requestId.current)
      requestId.current = newRequestId()
      setText('')
      onPosted()
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't send your message. Please try again.")
    } finally {
      inFlight.current = false
      setSending(false)
      input.current?.focus()
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void send()
      }}
      className="border-t border-line p-3"
    >
      <div className="flex items-end gap-2">
        <label htmlFor={ids.input} className="sr-only">
          Message {group.name}
        </label>
        <textarea
          ref={input}
          id={ids.input}
          rows={1}
          value={text}
          onChange={(e) => {
            setText(e.target.value)
            requestId.current = newRequestId()
            if (error) setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
          enterKeyHint="send"
          placeholder="Write a message…"
          aria-invalid={tooLong || undefined}
          aria-describedby={cx(showCount && ids.count, error && ids.error) || undefined}
          className="field-sizing-content max-h-40 min-h-11 w-full resize-none rounded-xl border border-line bg-bg px-3 py-2.5 text-[15px] outline-none focus:border-bar focus:ring-2 focus:ring-bar/40"
        />
        <Button type="submit" variant="pink" loading={sending} disabled={!body || tooLong} aria-label="Send message" className="size-11 shrink-0 px-0">
          {!sending && <SendIcon className="size-[18px]" />}
        </Button>
      </div>
      {showCount && (
        <p id={ids.count} className={cx('mt-1 mb-0 text-[12px]', tooLong ? 'font-bold text-badi' : 'text-mute')}>
          {tooLong ? `${characters(length - MESSAGE_MAX)} too long` : `${characters(MESSAGE_MAX - length)} left`}
        </p>
      )}
      {error && (
        <p id={ids.error} role="alert" className="mt-1.5 mb-0 text-sm font-bold text-badi">
          {error}
        </p>
      )}
    </form>
  )
}
