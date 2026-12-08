import type { ComponentType } from 'react'
import { Link } from 'react-router'
import type { Resource } from '../../data/source'
import type { Group } from '../../lib/groups'
import { groupBalances, ledgerTotals, type GroupLedger } from '../../lib/ledger'
import { formatPaise } from '../../lib/money'
import { ArrowDownLeftIcon, ArrowUpRightIcon, ChevronRightIcon, ClockIcon, ReceiptIcon, SettleIcon, WalletIcon } from '../icons'
import { Skeleton, SectionCard, TINTS } from '../states'

/** A figure, or the state of the ledger it comes from. */
type Figure = { kind: 'money'; paise: number; caption?: string } | { kind: 'loading' } | { kind: 'error' }

type Row = { id: string; label: string; icon: ComponentType<{ className?: string }>; tint: string; figure: Figure }

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/**
 * The user's money in this group, all added up from the group's books: spending and what you paid
 * from the approved expenses' postings, what you owe or are owed from your balance (the sum of your
 * postings: the same figure the leave and delete guards check), and what's pending and still to
 * settle (the group's settlement plan) from the ledger.
 */
function rows(group: Group, ledger: Resource<GroupLedger | null>): Row[] {
  const balance = group.myBalancePaise
  const fromLedger = (pick: (l: GroupLedger) => Figure): Figure =>
    ledger.status === 'ready' && ledger.data ? pick(ledger.data) : ledger.status === 'loading' ? { kind: 'loading' } : { kind: 'error' }
  return [
    { id: 'total', label: 'Total group spending', icon: ReceiptIcon, tint: TINTS.peach, figure: { kind: 'money', paise: group.totalSpentPaise, caption: 'Approved expenses' } },
    { id: 'paid', label: 'You paid', icon: WalletIcon, tint: TINTS.lavender, figure: { kind: 'money', paise: group.myPaidPaise } },
    { id: 'owe', label: 'You owe', icon: ArrowUpRightIcon, tint: TINTS.blush, figure: { kind: 'money', paise: Math.max(0, -balance) } },
    { id: 'owed', label: 'Owed to you', icon: ArrowDownLeftIcon, tint: TINTS.mint, figure: { kind: 'money', paise: Math.max(0, balance) } },
    {
      id: 'pending',
      label: 'Pending expenses',
      icon: ClockIcon,
      tint: TINTS.butter,
      figure: fromLedger((l) => {
        const t = ledgerTotals(l)
        return { kind: 'money', paise: t.pendingPaise, caption: t.pendingCount ? `${count(t.pendingCount, 'expense')} awaiting approval` : 'None awaiting approval' }
      }),
    },
    {
      id: 'settlements',
      label: 'Outstanding settlements',
      icon: SettleIcon,
      tint: TINTS.sky,
      figure: fromLedger((l) => {
        const { outstandingPaise, plan } = groupBalances(l)
        return { kind: 'money', paise: outstandingPaise, caption: plan.length ? `${count(plan.length, 'payment')} to settle` : 'Everyone is settled up' }
      }),
    },
  ]
}

export function GroupOverview({ group, ledger }: { group: Group; ledger: Resource<GroupLedger | null> }) {
  return (
    <SectionCard
      id="group-overview"
      title="Your money here"
      subtitle="What you've spent, owe and are owed in this group"
      action={
        <Link
          to="ledger"
          className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-lg text-sm font-extrabold whitespace-nowrap underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-bar"
        >
          Ledger <ChevronRightIcon aria-hidden="true" className="size-4" />
        </Link>
      }
    >
      <ul className="m-0 grid list-none grid-cols-2 gap-2.5 p-0 sm:grid-cols-3 lg:grid-cols-2">
        {rows(group, ledger).map((row) => (
          <li key={row.id} className="flex min-w-0 flex-col rounded-xl border border-line bg-bg px-3 py-2.5">
            <span className="flex items-start justify-between gap-2 text-[13px] font-bold text-mute">
              <span>{row.label}</span>
              <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full text-[#2B2623]" style={{ background: row.tint }}>
                <row.icon className="size-3.5" />
              </span>
            </span>
            {row.figure.kind === 'money' && (
              <>
                <b className="mt-1.5 block text-xl font-black [overflow-wrap:anywhere]">{formatPaise(row.figure.paise)}</b>
                {row.figure.caption && <small className="mt-0.5 block text-[12px] text-mute">{row.figure.caption}</small>}
              </>
            )}
            {row.figure.kind === 'loading' && (
              <>
                <Skeleton className="mt-1.5 h-7 w-20" />
                <span className="sr-only">Loading</span>
              </>
            )}
            {row.figure.kind === 'error' && (
              <>
                <b aria-hidden="true" className="mt-1.5 block text-xl font-black text-mute">
                  —
                </b>
                <small className="mt-0.5 block text-[12px] text-mute">Couldn't load the ledger</small>
              </>
            )}
          </li>
        ))}
      </ul>
      <Link
        to="settle"
        className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
      >
        <SettleIcon aria-hidden="true" className="size-4" /> Settle up
      </Link>
    </SectionCard>
  )
}
