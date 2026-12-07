import type { ComponentType } from 'react'
import { arrivesWith, type FeatureKey } from '../../data/features'
import type { Group } from '../../lib/groups'
import { formatPaise } from '../../lib/money'
import { ArrowDownLeftIcon, ArrowUpRightIcon, ClockIcon, ReceiptIcon, SettleIcon, WalletIcon } from '../icons'
import { SectionCard, TINTS } from '../states'

/** A figure the database can give now, or one that arrives with a later feature. */
type Figure = { kind: 'money'; paise: number } | { kind: 'unavailable'; feature: FeatureKey }

type Row = { id: string; label: string; icon: ComponentType<{ className?: string }>; tint: string; figure: Figure }

/**
 * The user's money in this group. Spending and what you paid add up the group's expenses.
 * Balances come from the database's balance function (the same one the leave and delete guards
 * use); it stays zero until group balances are worked out from expenses in a later update.
 * Pending expenses and settlements have no tables yet, so they say when they arrive instead of
 * showing a number.
 */
function rows(group: Group): Row[] {
  const balance = group.myBalancePaise
  return [
    { id: 'total', label: 'Total group spending', icon: ReceiptIcon, tint: TINTS.peach, figure: { kind: 'money', paise: group.totalSpentPaise } },
    { id: 'paid', label: 'You paid', icon: WalletIcon, tint: TINTS.lavender, figure: { kind: 'money', paise: group.myPaidPaise } },
    { id: 'owe', label: 'You owe', icon: ArrowUpRightIcon, tint: TINTS.blush, figure: { kind: 'money', paise: Math.max(0, -balance) } },
    { id: 'owed', label: 'Owed to you', icon: ArrowDownLeftIcon, tint: TINTS.mint, figure: { kind: 'money', paise: Math.max(0, balance) } },
    { id: 'pending', label: 'Pending expenses', icon: ClockIcon, tint: TINTS.butter, figure: { kind: 'unavailable', feature: 'approvals' } },
    { id: 'settlements', label: 'Outstanding settlements', icon: SettleIcon, tint: TINTS.sky, figure: { kind: 'unavailable', feature: 'settlements' } },
  ]
}

export function GroupOverview({ group }: { group: Group }) {
  return (
    <SectionCard id="group-overview" title="Your money here" subtitle="What you've spent, owe and are owed in this group">
      <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-3 lg:grid-cols-2">
        {rows(group).map((row) => (
          <li key={row.id} className="flex min-w-0 flex-col rounded-xl border border-line bg-bg px-3 py-2.5">
            <span className="flex items-start justify-between gap-2 text-[13px] font-bold text-mute">
              <span>{row.label}</span>
              <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full text-[#2B2623]" style={{ background: row.tint }}>
                <row.icon className="size-3.5" />
              </span>
            </span>
            {row.figure.kind === 'money' ? (
              <b className="mt-1.5 block text-xl font-black [overflow-wrap:anywhere]">{formatPaise(row.figure.paise)}</b>
            ) : (
              <>
                <b aria-hidden="true" className="mt-1.5 block text-xl font-black text-mute">
                  —
                </b>
                <span className="sr-only">No figure yet.</span>
                <small className="mt-0.5 block text-[12px] text-mute">{arrivesWith(row.figure.feature)}</small>
              </>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  )
}
