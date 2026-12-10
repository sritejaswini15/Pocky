import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../../auth/context'
import { useGroupFeed } from '../../data/groupFeed'
import type { LiveStatus } from '../../data/groupLive'
import { unsettled, useMessageOutbox, type OutgoingMessage } from '../../data/messageOutbox'
import {
  activityAmount,
  activityText,
  activityTitle,
  isMoneyActivity,
  MESSAGE_MAX,
  messageLength,
  normalizeMessage,
  type Group,
  type GroupActivity,
  type MoneyActivityKind,
} from '../../lib/groups'
import { expenseCardFacts } from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import { ArrowDownIcon, ArrowDownLeftIcon, CheckIcon, ClockIcon, FlagIcon, ReceiptIcon, RetryIcon, SendIcon, SettleIcon, WalletIcon } from '../icons'
import { EmptyState, SectionError, Skeleton, TINTS } from '../states'
import { Avatar, Button, cx } from '../ui'

/**
 * The group's chat and activity feed, oldest at the top and newest at the bottom: messages, money
 * events (cards) and changes to the group. New items arrive live (see GroupLayout). Members write
 * at the bottom; their messages show straight away while they're being sent (see messageOutbox).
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
  const outbox = useMessageOutbox(group.id, () => void syncLatest())
  const { settle } = outbox
  const newestId = feed.items.at(-1)?.id ?? 0
  const pending = unsettled(outbox.items, newestId)
  const noMessages = feed.status === 'ready' && !feed.hasOlder && pending.length === 0 && !feed.items.some((a) => a.kind === 'message')

  // A sent message is shown from the feed once the feed has it.
  useEffect(() => {
    settle(newestId)
  }, [newestId, settle])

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

  // Writing a message takes you to the bottom, where it appears.
  const lastWritten = outbox.items.at(-1)?.key ?? null
  const seenWritten = useRef(lastWritten)
  useLayoutEffect(() => {
    if (lastWritten === seenWritten.current) return
    seenWritten.current = lastWritten
    const el = scroller.current
    if (!el || !lastWritten) return
    el.scrollTop = el.scrollHeight
    atBottom.current = true
    setUnseen(0)
  }, [lastWritten])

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
              <div role="log" aria-label="Group activity">
                {(feed.items.length > 0 || pending.length > 0) && (
                  <FeedList groupId={group.id} items={feed.items} pending={pending} me={me} onRetry={outbox.retry} onRemove={outbox.remove} />
                )}
              </div>
              {noMessages && (
                <div className={feed.items.length ? 'mt-4' : undefined}>
                  <EmptyState emoji="💬" title="No messages yet" compact>
                    {group.status === 'archived'
                      ? 'Nobody wrote in this group before it was archived.'
                      : `Say hello to everyone in ${group.name}. Only members can read this chat.`}
                  </EmptyState>
                </div>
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
        <MessageComposer group={group} onSend={outbox.send} />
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

type Entry =
  | { type: 'item'; key: string; at: string; item: GroupActivity }
  | { type: 'pending'; key: string; at: string; message: OutgoingMessage }

/** Messages from one person within this long of each other read as one run: name and avatar once. */
const RUN_GAP_MS = 5 * 60_000

function messageAuthor(entry: Entry | undefined, me: string | null): string | null {
  if (!entry) return null
  if (entry.type === 'pending') return me
  return entry.item.kind === 'message' && entry.item.body ? entry.item.actorId : null
}

function sameRun(a: Entry | undefined, b: Entry | undefined, me: string | null): boolean {
  const author = messageAuthor(a, me)
  if (!a || !b || !author || author !== messageAuthor(b, me)) return false
  return new Date(a.at).toDateString() === new Date(b.at).toDateString() && Math.abs(Date.parse(b.at) - Date.parse(a.at)) < RUN_GAP_MS
}

function FeedList({
  groupId,
  items,
  pending,
  me,
  onRetry,
  onRemove,
}: {
  groupId: string
  items: GroupActivity[]
  pending: OutgoingMessage[]
  me: string | null
  onRetry: (key: string) => void
  onRemove: (key: string) => void
}) {
  const entries: Entry[] = [
    ...items.map((item): Entry => ({ type: 'item', key: `a${item.id}`, at: item.at, item })),
    ...pending.map((message): Entry => ({ type: 'pending', key: `p${message.key}`, at: message.at, message })),
  ]
  let lastDay = ''
  return (
    <ol className="m-0 grid list-none gap-2.5 p-0">
      {entries.map((entry, i) => {
        const day = new Date(entry.at).toDateString()
        const separator = day !== lastDay
        lastDay = day
        const run = { continued: sameRun(entries[i - 1], entry, me), continues: sameRun(entry, entries[i + 1], me) }
        return (
          <Fragment key={entry.key}>
            {separator && (
              <li className="my-1 flex items-center gap-3 text-[12px] font-extrabold text-mute">
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
                {dayLabel(entry.at)}
                <span aria-hidden="true" className="h-px flex-1 bg-line" />
              </li>
            )}
            {entry.type === 'pending' ? (
              <PendingMessage message={entry.message} continued={run.continued} onRetry={onRetry} onRemove={onRemove} />
            ) : (
              <FeedItem groupId={groupId} item={entry.item} me={me} {...run} />
            )}
          </Fragment>
        )
      })}
    </ol>
  )
}

type RunPosition = { continued: boolean; continues: boolean }

function FeedItem({ groupId, item, me, ...run }: { groupId: string; item: GroupActivity; me: string | null } & RunPosition) {
  if (item.kind === 'message' && item.body) return <MessageItem item={item} me={me} {...run} />
  if (isMoneyActivity(item)) return <MoneyItem groupId={groupId} item={item} me={me} />
  return <EventItem item={item} me={me} />
}

const BUBBLE = 'm-0 rounded-2xl px-3.5 py-2 text-[15px] whitespace-pre-wrap [overflow-wrap:anywhere]'

function MessageItem({ item, me, continued, continues }: { item: GroupActivity; me: string | null } & RunPosition) {
  const mine = !!me && item.actorId === me
  const name = item.actorName ?? 'Former member'
  return (
    <li className={cx('flex items-end gap-2', mine ? 'justify-end' : 'justify-start', continued && '-mt-1.5')}>
      {!mine &&
        (continues ? (
          <span aria-hidden="true" className="w-[34px] shrink-0" />
        ) : (
          <span aria-hidden="true">
            <Avatar emoji={item.actorAvatarEmoji} imageUrl={item.actorAvatarUrl} name={item.actorName} size="sm" />
          </span>
        ))}
      <div className={cx('flex max-w-[82%] min-w-0 flex-col sm:max-w-[70%]', mine ? 'items-end' : 'items-start')}>
        {mine ? (
          <span className="sr-only">You:</span>
        ) : continued ? (
          <span className="sr-only">{name}:</span>
        ) : (
          <span className="mb-0.5 ml-1 text-[12px] font-extrabold text-mute">{name}</span>
        )}
        <p className={cx(BUBBLE, mine ? 'rounded-br-md bg-pink text-pinkink' : 'rounded-bl-md bg-chip')}>{item.body}</p>
        <time dateTime={item.at} title={new Date(item.at).toLocaleString('en-IN')} className="mx-1 mt-0.5 text-[11px] text-mute">
          {timeLabel(item.at)}
        </time>
      </div>
    </li>
  )
}

/** Your message before the feed has it: being sent, or not sent (retry or remove). */
function PendingMessage({
  message,
  continued,
  onRetry,
  onRemove,
}: {
  message: OutgoingMessage
  continued: boolean
  onRetry: (key: string) => void
  onRemove: (key: string) => void
}) {
  const failed = message.status === 'failed'
  return (
    <li className={cx('flex justify-end', continued && '-mt-1.5')}>
      <div className="flex max-w-[82%] min-w-0 flex-col items-end sm:max-w-[70%]">
        <span className="sr-only">You:</span>
        <p className={cx(BUBBLE, 'rounded-br-md', failed ? 'bg-bad text-badi' : 'bg-pink text-pinkink', !failed && message.status !== 'sent' && 'opacity-70')}>
          {message.body}
        </p>
        {failed ? (
          <div className="mx-1 mt-0.5 flex flex-wrap items-center justify-end gap-x-3 text-[12px]">
            <span role="alert" className="font-bold text-badi">
              Not sent. {message.error}
            </span>
            <button type="button" onClick={() => onRetry(message.key)} className="inline-flex min-h-8 items-center gap-1 font-extrabold underline underline-offset-2">
              <RetryIcon className="size-3.5" /> Retry
            </button>
            <button type="button" onClick={() => onRemove(message.key)} className="min-h-8 font-extrabold text-mute underline underline-offset-2">
              Remove
            </button>
          </div>
        ) : message.status === 'sent' ? (
          <time dateTime={message.at} className="mx-1 mt-0.5 text-[11px] text-mute">
            {timeLabel(message.at)}
          </time>
        ) : (
          <span className="mx-1 mt-0.5 text-[11px] text-mute">Sending…</span>
        )}
      </div>
    </li>
  )
}

const MONEY: Record<MoneyActivityKind, { label: string; icon: ComponentType<{ className?: string }>; tint: string; fallbackTitle: string }> = {
  expense_created: { label: 'Expense added', icon: ReceiptIcon, tint: TINTS.peach, fallbackTitle: 'New expense' },
  expense_approved: { label: 'Expense approved', icon: CheckIcon, tint: TINTS.mint, fallbackTitle: 'Expense' },
  expense_disputed: { label: 'Expense disputed', icon: FlagIcon, tint: TINTS.blush, fallbackTitle: 'Expense' },
  expense_revised: { label: 'Expense corrected', icon: ReceiptIcon, tint: TINTS.butter, fallbackTitle: 'Expense' },
  payment_recorded: { label: 'Payment recorded', icon: WalletIcon, tint: TINTS.sky, fallbackTitle: 'Payment' },
  settlement_completed: { label: 'Settlement completed', icon: SettleIcon, tint: TINTS.lavender, fallbackTitle: 'Settled up' },
  expense_refunded: { label: 'Refund recorded', icon: ArrowDownLeftIcon, tint: TINTS.mint, fallbackTitle: 'Refund' },
  settlement_round_finalized: { label: 'Expenses finalized', icon: SettleIcon, tint: TINTS.butter, fallbackTitle: 'Settlement round' },
  settlement_round_carried_forward: { label: 'Carried forward', icon: ClockIcon, tint: TINTS.butter, fallbackTitle: 'Settlement round' },
  settlement_round_settled: { label: 'Round settled', icon: CheckIcon, tint: TINTS.mint, fallbackTitle: 'Settlement round' },
}

/** Kinds about one expense: their cards open it (its breakdown, answers and versions). */
const EXPENSE_KINDS: readonly MoneyActivityKind[] = ['expense_created', 'expense_approved', 'expense_disputed', 'expense_revised', 'expense_refunded']

function MoneyItem({ groupId, item, me }: { groupId: string; item: GroupActivity & { kind: MoneyActivityKind }; me: string | null }) {
  const id = useId()
  const style = MONEY[item.kind]
  const amount = activityAmount(item)
  const reason = typeof item.details.reason === 'string' && item.details.reason.trim() ? item.details.reason.trim() : null
  const facts = item.kind === 'expense_created' ? expenseCardFacts(item, me) : null
  const meta = facts ? [facts.paidBy, facts.split].filter(Boolean).join(' · ') : ''
  const expenseId = EXPENSE_KINDS.includes(item.kind) && typeof item.details.expense_id === 'string' ? item.details.expense_id : null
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
            <p className="m-0 font-extrabold break-words">
              {facts?.category && (
                <span role="img" aria-label={facts.category.label} className="mr-1.5">
                  {facts.category.emoji}
                </span>
              )}
              {activityTitle(item) ?? style.fallbackTitle}
            </p>
            <p className="mt-0.5 mb-0 text-sm text-mute">{activityText(item, me)}</p>
            {meta && <p className="mt-0.5 mb-0 text-[13px] font-bold text-mute">{meta}</p>}
            {reason && <p className="mt-1 mb-0 text-sm break-words">“{reason}”</p>}
            {expenseId && (
              <Link
                to={`/app/groups/${groupId}/expenses/${expenseId}`}
                // Names which expense, starting with the words shown (one name in every browser).
                aria-label={`Open expense: ${activityTitle(item) ?? style.fallbackTitle}`}
                className="mt-1.5 inline-flex min-h-8 items-center text-[13px] font-extrabold underline underline-offset-2 hover:text-ink"
              >
                Open expense
              </Link>
            )}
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

const characters = (n: number) => `${n} ${n === 1 ? 'character' : 'characters'}`

/** Writing a message. Sending doesn't wait: the message joins the chat at once (see the outbox). */
function MessageComposer({ group, onSend }: { group: Group; onSend: (body: string) => void }) {
  const ids = { input: useId(), count: useId(), error: useId() }
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const body = normalizeMessage(text)
  const length = messageLength(body)
  const tooLong = length > MESSAGE_MAX
  const showCount = length > MESSAGE_MAX - 100

  function send() {
    if (!body) return
    if (tooLong) {
      setError(`Keep it to ${MESSAGE_MAX} characters.`)
      return
    }
    onSend(body)
    setText('')
    setError(null)
    input.current?.focus()
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        send()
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
            if (error) setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              send()
            }
          }}
          enterKeyHint="send"
          placeholder="Write a message…"
          aria-invalid={tooLong || undefined}
          aria-describedby={cx(showCount && ids.count, error && ids.error) || undefined}
          className="field-sizing-content max-h-40 min-h-11 w-full resize-none rounded-xl border border-line bg-bg px-3 py-2.5 text-[15px] outline-none focus:border-bar focus:ring-2 focus:ring-bar/40"
        />
        <Button type="submit" variant="pink" disabled={!body || tooLong} aria-label="Send message" className="size-11 shrink-0 px-0">
          <SendIcon className="size-[18px]" />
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
