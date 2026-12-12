import { Fragment, type ReactNode } from 'react'
import { directionLabel, signedAmount, sourceLabel, statusLabel, transactionName, type InboxTransaction } from '../../lib/inbox'
import { formatLedgerDate } from '../../lib/ledger'
import { ArrowDownLeftIcon, ArrowUpRightIcon } from '../icons'
import { cx } from '../ui'

export const INBOX_PATH = '/app/inbox'
export const NEW_TRANSACTION_PATH = '/app/inbox/new'
export const IMPORT_PATH = '/app/inbox/import'
export const personalFromTransaction = (id: string) => `/app/expenses/personal/new?transaction=${encodeURIComponent(id)}`
export const groupFromTransaction = (id: string) => `/app/expenses/new?transaction=${encodeURIComponent(id)}`

export const pinkLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold whitespace-nowrap text-pinkink shadow-soft'
export const chipLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold whitespace-nowrap shadow-soft'

/** Money out (an arrow leaving) or money in (an arrow arriving), with its name for screen readers. */
export function DirectionIcon({ direction, className }: { direction: InboxTransaction['direction']; className?: string }) {
  const Icon = direction === 'debit' ? ArrowUpRightIcon : ArrowDownLeftIcon
  return (
    <span aria-hidden="true" className={cx('grid size-10 shrink-0 place-items-center rounded-full bg-chip', className)}>
      <Icon className="size-5" />
    </span>
  )
}

const STATUS_STYLES: Record<InboxTransaction['status'], string> = {
  unclassified: 'bg-warn text-warni',
  personal: 'bg-good text-goodi',
  group: 'bg-good text-goodi',
  ignored: 'bg-chip text-mute',
}

export function StatusPill({ t, className }: { t: Pick<InboxTransaction, 'status' | 'ignoredReason'>; className?: string }) {
  return (
    <span className={cx('inline-block rounded-lg px-2 py-px text-[13px] font-extrabold whitespace-nowrap', STATUS_STYLES[t.status], className)}>
      {statusLabel(t)}
    </span>
  )
}

/** A line of small facts, separated by dots. */
/* Plain text that wraps like a sentence: each dot stays at the end of the fact before it, so a
   wrapped line never starts with one. */
export function Facts({ children, className }: { children: ReactNode[]; className?: string }) {
  const items = children.filter(Boolean)
  return (
    <span className={cx('block text-[13px] leading-5 text-mute', className)}>
      {items.map((c, i) => (
        <Fragment key={i}>
          {i > 0 && <span aria-hidden="true">{'\u00a0· '}</span>}
          {c}
        </Fragment>
      ))}
    </span>
  )
}

/** The statement's own description, when it says more than the name read from it. */
export function narrationOf(t: Pick<InboxTransaction, 'counterparty' | 'description'>): string | null {
  return t.description && t.counterparty && t.description.toLowerCase() !== t.counterparty.toLowerCase() ? t.description : null
}

/**
 * A transaction at a glance: who it was with, the amount (− out, + in), the date, the direction,
 * where it came from and its reference.
 */
export function TransactionSummary({ t, headingLevel = 3, children }: { t: InboxTransaction; headingLevel?: 2 | 3; children?: ReactNode }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  const narration = narrationOf(t)
  return (
    <div className="flex items-start gap-3">
      <DirectionIcon direction={t.direction} />
      <div className="grid min-w-0 flex-1 gap-1">
        <div className="flex items-start justify-between gap-3">
          <Heading className="m-0 min-w-0 text-base font-extrabold break-words">{transactionName(t)}</Heading>
          <span className="shrink-0 font-extrabold tabular-nums" data-testid="transaction-amount">
            <span className="sr-only">{directionLabel(t.direction)}: </span>
            {signedAmount(t)}
          </span>
        </div>
        <Facts>
          {[
            <time key="d" dateTime={t.date}>
              {formatLedgerDate(t.date)}
            </time>,
            <span key="dir">{directionLabel(t.direction)}</span>,
            <span key="s">{sourceLabel(t)}</span>,
            t.reference ? <span key="r">Ref {t.reference}</span> : null,
          ]}
        </Facts>
        {narration && <p className="m-0 text-[13px] break-all text-mute">“{narration}”</p>}
        {children}
      </div>
    </div>
  )
}

/** The transaction a possible duplicate may repeat, in a line. */
export function duplicateLine(d: NonNullable<InboxTransaction['duplicateOf']>): string {
  const parts = [
    signedAmount(d),
    transactionName(d),
    formatLedgerDate(d.date),
    sourceLabel(d),
    d.reference ? `Ref ${d.reference}` : null,
    statusLabel(d),
  ]
  return parts.filter(Boolean).join(' · ')
}
