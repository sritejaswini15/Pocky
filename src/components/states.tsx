import type { ReactNode } from 'react'
import { arrivesWith, type FeatureKey } from '../data/features'
import { formatPaise } from '../lib/money'
import { RetryIcon } from './icons'
import { cx } from './ui'

/* ---------- Skeleton ---------- */

export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx('block animate-pulse rounded-lg bg-line/70', className)} />
}

/* ---------- Section card (prototype .card + .ch header) ---------- */

export function SectionCard({
  title,
  subtitle,
  action,
  children,
  className,
  id,
}: {
  title: string
  subtitle?: string
  action?: ReactNode
  children: ReactNode
  className?: string
  id?: string
}) {
  const headingId = id ? `${id}-title` : undefined
  return (
    <section
      aria-labelledby={headingId}
      className={cx('rounded-2xl border border-line bg-panel p-4 shadow-soft', className)}
    >
      <div className="mb-3 flex items-start justify-between gap-2.5">
        <div>
          <h2 id={headingId} className="text-[19px]">
            {title}
          </h2>
          {subtitle && <p className="mt-1 mb-0 text-sm text-mute">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  )
}

/* ---------- Empty, unavailable and error states ---------- */

export function ComingSoonBadge({ className }: { className?: string }) {
  return (
    <span className={cx('inline-block rounded-lg bg-chip px-2 py-px text-[12px] font-extrabold whitespace-nowrap text-mute', className)}>
      Coming soon
    </span>
  )
}

export function EmptyState({
  emoji,
  title,
  children,
  action,
  compact,
}: {
  emoji: string
  title: string
  children?: ReactNode
  action?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={cx('flex flex-col items-center text-center', compact ? 'gap-1.5 py-4' : 'gap-2 px-2 py-8')}>
      <span
        aria-hidden="true"
        className={cx('grid place-items-center rounded-full bg-chip', compact ? 'size-11 text-[22px]' : 'size-14 text-[28px]')}
      >
        {emoji}
      </span>
      <p className="m-0 font-extrabold">{title}</p>
      {children && <p className="m-0 max-w-sm text-sm text-mute">{children}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  )
}

/** "This needs a feature that isn't built yet": always labelled, never a fake figure. */
export function UnavailableState({ feature, emoji, title, children }: { feature: FeatureKey; emoji: string; title: string; children?: ReactNode }) {
  return (
    <EmptyState emoji={emoji} title={title} compact>
      {children}
      {children ? ' ' : null}
      <span className="font-bold">{arrivesWith(feature)}.</span>
    </EmptyState>
  )
}

export function SectionError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-bad px-3.5 py-2.5 text-sm font-bold text-badi">
      <span>{message}</span>
      <button type="button" onClick={onRetry} className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 font-extrabold underline-offset-2 hover:underline">
        <RetryIcon className="size-4" /> Try again
      </button>
    </div>
  )
}

/* ---------- Balance pill (prototype .pill.good / .bad / .even) ---------- */

export function BalancePill({ paise }: { paise: number }) {
  if (paise > 0) return <span className="inline-block rounded-lg bg-good px-2 py-px text-[13px] font-extrabold whitespace-nowrap text-goodi">You get {formatPaise(paise)}</span>
  if (paise < 0) return <span className="inline-block rounded-lg bg-bad px-2 py-px text-[13px] font-extrabold whitespace-nowrap text-badi">You owe {formatPaise(-paise)}</span>
  return <span className="inline-block rounded-lg bg-chip px-2 py-px text-[13px] font-extrabold whitespace-nowrap text-mute">All settled</span>
}

/** Pastel tints for group/section icons, from the prototype (TINTS). Text on them is always dark ink. */
export const TINTS = {
  peach: '#FFE0C2',
  mint: '#D4F5DD',
  lavender: '#E6DCFB',
  sky: '#D6ECFB',
  blush: '#FFD6E0',
  butter: '#FFF1B8',
} as const
