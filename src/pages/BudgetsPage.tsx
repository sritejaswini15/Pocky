import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { PencilIcon, PlusIcon, SettingsIcon, TrashIcon } from '../components/icons'
import {
  AlertList,
  BalanceDialog,
  BillDialog,
  BudgetDialog,
  Meter,
  moneySetupPath,
  PayBillDialog,
  SavingsDialog,
} from '../components/money/MoneyParts'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, cx } from '../components/ui'
import { moneyOverviewSource } from '../data/money'
import { useRefreshOnNotification } from '../data/notifications'
import { useSource } from '../data/source'
import { formatPaise } from '../lib/money'
import {
  BILL_FREQUENCIES,
  budgetPeriodLabel,
  budgetSubject,
  budgetTitle,
  categoryById,
  deleteBill,
  deleteBudget,
  deleteSavingsMove,
  formatDay,
  formatRange,
  moneyAlerts,
  reserveSummary,
  SAVINGS_MOVES,
  stillToSetAside,
  type Bill,
  type BudgetStatus,
  type MoneyOverview,
  type SavingsMove,
  type SavingsMoveKind,
} from '../lib/moneyPlan'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Budgets and savings (/app/budgets, Phase 9B): what's safe to spend and how it's worked out, your
 * budgets, your savings, and your upcoming bills. Every figure comes from the database
 * (get_money_overview); changes refresh them.
 */
export function BudgetsPage() {
  usePageTitle('Budgets and savings')
  const overview = useSource(moneyOverviewSource)
  useRefreshOnNotification(overview.refresh, ['budget_approaching', 'budget_exceeded', 'expense_approved'])
  return (
    <>
      <PageHeader kicker="Plan your money" title="Budgets and savings" />
      {overview.status === 'loading' && (
        <div aria-busy="true" className="grid gap-[18px]">
          <span role="status" className="sr-only">
            Loading your budgets
          </span>
          <Skeleton className="h-56 rounded-2xl" />
          <Skeleton className="h-40 rounded-2xl" />
        </div>
      )}
      {overview.status === 'error' && <SectionError message={overview.message} onRetry={overview.retry} />}
      {overview.status === 'ready' && <Plan overview={overview.data} onChange={overview.refresh} />}
    </>
  )
}

function Plan({ overview: o, onChange }: { overview: MoneyOverview; onChange: () => void }) {
  const alerts = moneyAlerts(o)
  return (
    <div className="grid gap-[18px]">
      <AlertList alerts={alerts} />
      {o.balance && o.safeToSpend ? <SafeToSpend overview={o} onChange={onChange} /> : <StartHere overview={o} />}
      <div className="grid gap-[18px] xl:grid-cols-2">
        <Budgets overview={o} onChange={onChange} />
        <Savings overview={o} onChange={onChange} />
      </div>
      <Bills overview={o} onChange={onChange} />
    </div>
  )
}

/* ---------- Safe to spend ---------- */

function StartHere({ overview: o }: { overview: MoneyOverview }) {
  return (
    <SectionCard id="safe-to-spend" title="Safe to spend">
      <EmptyState
        emoji="🧮"
        title={o.settings ? 'Tell Pocky your balance' : 'Start with what you have'}
        action={
          <Link to={moneySetupPath} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-[18px] font-extrabold text-pinkink shadow-soft">
            {o.settings ? 'Add your balance' : 'Set up'}
          </Link>
        }
      >
        Pocky doesn't see your bank account. Tell it your balance and what you'd like to save, and it works out what's safe to spend after
        savings, what you owe in your groups, and bills due.
      </EmptyState>
    </SectionCard>
  )
}

const SINCE_LINES: [keyof NonNullable<MoneyOverview['balance']>['since'], string][] = [
  ['personalPaise', 'Your personal expenses'],
  ['groupPaidPaise', 'Group bills you paid'],
  ['paymentsSentPaise', 'Payments you made in groups'],
  ['paymentsReceivedPaise', 'Payments you received in groups'],
  ['refundsReceivedPaise', 'Refunds you got back'],
  ['savingsMovedOutPaise', 'Savings you moved out'],
]

const signed = (paise: number) => (paise > 0 ? `+${formatPaise(paise)}` : formatPaise(paise))

function SafeToSpend({ overview: o, onChange }: { overview: MoneyOverview; onChange: () => void }) {
  const toast = useToast()
  const [updating, setUpdating] = useState(false)
  const balance = o.balance!
  const safe = o.safeToSpend!
  const rows: [string, string, number][] = [
    ['Available balance', 'What you have now', balance.availablePaise],
    ['Savings reserved', 'Set aside, still in your balance', -o.savings.reservedPaise],
    ['Dues you owe', 'In your groups', -o.groups.owePaise],
    ['Upcoming bills', `Due by ${formatDay(o.month.endsOn, o.today)}`, -o.billsDue.totalPaise],
  ]
  const since = SINCE_LINES.filter(([key]) => balance.since[key] !== 0)
  return (
    <SectionCard
      id="safe-to-spend"
      title="Safe to spend"
      subtitle={`Until ${formatDay(o.month.endsOn, o.today)}, when your month starts again.`}
      action={
        <Link to={moneySetupPath} className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-xl border border-line bg-chip px-3 text-sm font-extrabold shadow-soft">
          <SettingsIcon className="size-4" /> Settings
        </Link>
      }
    >
      <p data-testid="safe-to-spend" className={cx('m-0 text-[clamp(30px,5vw,40px)] font-black', safe.amountPaise < 0 && 'text-badi')}>
        {formatPaise(safe.amountPaise)}
      </p>
      <dl aria-label="How safe to spend is worked out" className="m-0 mt-3 grid gap-1.5 text-sm">
        {rows.map(([label, note, amount], i) => (
          <div key={label} className="flex items-baseline justify-between gap-3 border-b border-dashed border-line pb-1.5">
            <dt>
              <b>{i === 0 ? label : `− ${label}`}</b> <span className="text-mute">· {note}</span>
            </dt>
            <dd className="m-0 font-extrabold whitespace-nowrap tabular-nums">{formatPaise(Math.abs(amount))}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-3">
          <dt>
            <b>= Safe to spend</b>
          </dt>
          <dd className={cx('m-0 font-black whitespace-nowrap tabular-nums', safe.amountPaise < 0 && 'text-badi')}>{formatPaise(safe.amountPaise)}</dd>
        </div>
      </dl>

      <div data-testid="expected-in" className="mt-3 flex items-start justify-between gap-3 rounded-xl border border-line bg-bg px-3.5 py-2.5 text-sm">
        <span>
          <b className="block">Expected in</b>
          <span className="text-mute">What others owe you in your groups. Not counted until it's paid to you.</span>
        </span>
        <b className="whitespace-nowrap tabular-nums">{formatPaise(o.groups.owedPaise)}</b>
      </div>

      <details className="mt-3 rounded-xl border border-line bg-bg px-3.5 py-2.5 text-sm">
        <summary className="cursor-pointer font-extrabold">How your available balance is worked out</summary>
        <dl className="m-0 mt-2 grid gap-1.5" aria-label="Your available balance">
          <div className="flex justify-between gap-3">
            <dt>Your balance on {formatDay(balance.checkin.asOf, o.today)}</dt>
            <dd className="m-0 font-bold tabular-nums">{formatPaise(balance.checkin.balancePaise)}</dd>
          </div>
          {since.map(([key, label]) => (
            <div key={key} className="flex justify-between gap-3">
              <dt className="text-mute">{label}, since</dt>
              <dd className="m-0 font-bold tabular-nums">{signed(balance.since[key])}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-3 border-t border-line pt-1.5">
            <dt className="font-extrabold">Available balance</dt>
            <dd className="m-0 font-black tabular-nums">{formatPaise(balance.availablePaise)}</dd>
          </div>
        </dl>
        <p className="mt-2 mb-0 text-[13px] text-mute">
          Group bills you paid count in full: what others owe you back is expected in. Payments count once they're confirmed. Something you
          record for the day of your balance counts if you record it after telling Pocky the balance.
        </p>
        {o.checkins.length > 1 && (
          <>
            <h3 className="mt-3 mb-1 text-sm">Balances you told Pocky</h3>
            <ul className="m-0 grid list-none gap-1 p-0 text-[13px]" aria-label="Balances you told Pocky">
              {o.checkins.map((c) => (
                <li key={c.id} className="flex justify-between gap-3">
                  <span>{formatDay(c.asOf, o.today)}</span>
                  <b className="tabular-nums">{formatPaise(c.balancePaise)}</b>
                </li>
              ))}
            </ul>
          </>
        )}
      </details>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button onClick={() => setUpdating(true)} className="min-h-10 text-sm">
          Update balance
        </Button>
      </div>
      <BalanceDialog
        open={updating}
        onClose={() => setUpdating(false)}
        onSaved={(message) => {
          toast.show(message)
          onChange()
        }}
      />
    </SectionCard>
  )
}

/* ---------- Budgets ---------- */

function Budgets({ overview: o, onChange }: { overview: MoneyOverview; onChange: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [editing, setEditing] = useState<BudgetStatus | null>(null)
  const [adding, setAdding] = useState(false)
  const [deleting, setDeleting] = useState<BudgetStatus | null>(null)
  const m = o.month
  return (
    <SectionCard
      id="budgets"
      title="Budgets"
      subtitle={`This month (${formatRange(m.startsOn, m.endsOn, o.today)}): ${formatPaise(m.spentPaise)} spent, ${formatPaise(m.personalPaise)} on your own and ${formatPaise(m.groupPaise)} your share in groups.`}
      action={
        <Button onClick={() => setAdding(true)} className="min-h-9 shrink-0 px-3 text-sm">
          <PlusIcon className="size-3.5" /> Add budget
        </Button>
      }
    >
      {o.budgets.length === 0 ? (
        <EmptyState compact emoji="🎯" title="No budgets yet">
          Set one for everything you spend in a month, or for a category: Food ₹4,000, Travel ₹2,000. Weeks and dates of your own work too.
        </EmptyState>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0" aria-label="Your budgets">
          {o.budgets.map((b) => {
            const title = budgetTitle(b, o.categories)
            const subject = budgetSubject(b, o.categories)
            const left = b.amountPaise - b.spentPaise
            return (
              <li key={b.id} data-budget={b.id} className="grid gap-2 rounded-xl border border-line bg-bg px-3 py-2.5">
                <div className="flex items-start gap-2">
                  <span className="min-w-0 flex-1">
                    <b className="block truncate">{title}</b>
                    <span className="block text-[13px] text-mute">
                      {[subject, budgetPeriodLabel(b, o.today), b.state === 'upcoming' ? 'Not started' : b.state === 'ended' ? 'Ended' : null].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <Button variant="plain" onClick={() => setEditing(b)} aria-label={`Change the ${title} budget`} className="min-h-9 px-2">
                    <PencilIcon className="size-4" />
                  </Button>
                  <Button variant="plain" onClick={() => setDeleting(b)} aria-label={`Delete the ${title} budget`} className="min-h-9 px-2 text-badi">
                    <TrashIcon className="size-4" />
                  </Button>
                </div>
                <Meter label={`${title}: budget used`} value={b.spentPaise} max={b.amountPaise} tone={b.level} />
                <div className="flex flex-wrap justify-between gap-x-3 text-sm">
                  <span>
                    <b className="tabular-nums">{formatPaise(b.spentPaise)}</b> <span className="text-mute">of {formatPaise(b.amountPaise)}</span>
                  </span>
                  <b className={cx('tabular-nums', b.level === 'reached' ? 'text-badi' : b.level === 'warning' ? 'text-[#8A6100]' : 'text-mute')}>
                    {left < 0 ? `${formatPaise(-left)} over` : left === 0 ? 'Used up' : `${formatPaise(left)} left`}
                  </b>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <BudgetDialog
        open={adding || editing !== null}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
        budget={editing}
        categories={o.categories}
        onSaved={(message) => {
          toast.show(message)
          onChange()
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete the ${budgetTitle(deleting, o.categories)} budget?` : 'Delete budget?'}
        description="Your spending isn't changed: only the budget goes."
        confirmLabel="Delete budget"
        busyLabel="Deleting…"
        onConfirm={async () => {
          if (!deleting) return
          await deleteBudget(client, deleting.id)
          toast.show(`${budgetTitle(deleting, o.categories)} budget deleted`)
          setDeleting(null)
          onChange()
        }}
      />
    </SectionCard>
  )
}

/* ---------- Savings ---------- */

function Savings({ overview: o, onChange }: { overview: MoneyOverview; onChange: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [moving, setMoving] = useState<{ kind: SavingsMoveKind; suggested: number | null } | null>(null)
  const [undoing, setUndoing] = useState<SavingsMove | null>(null)
  const s = o.savings
  const still = stillToSetAside(o)
  const plan = o.settings ? reserveSummary(o.settings) : null
  return (
    <SectionCard id="savings" title="Savings" subtitle={plan ? `Your plan: set aside ${plan}.` : 'Money you set aside stays in your balance, but isn’t safe to spend.'}>
      <div className="grid gap-3">
        <div className="grid gap-1.5 rounded-xl border border-line bg-bg px-3 py-2.5">
          <div className="flex flex-wrap justify-between gap-x-3 text-sm">
            <b>This month</b>
            {s.targetPaise > 0 ? (
              <span data-testid="savings-progress">
                <b className="tabular-nums">{formatPaise(s.thisMonthPaise)}</b> <span className="text-mute">of your {formatPaise(s.targetPaise)} target</span>
              </span>
            ) : (
              <span data-testid="savings-progress">
                <b className="tabular-nums">{formatPaise(s.thisMonthPaise)}</b> <span className="text-mute">set aside</span>
              </span>
            )}
          </div>
          {s.targetPaise > 0 ? (
            <>
              <Meter label="Progress to your savings target" value={s.thisMonthPaise} max={s.targetPaise} />
              <span className="text-[13px] text-mute">
                {s.thisMonthPaise >= s.targetPaise ? '🎉 Target reached this month.' : `${formatPaise(s.targetPaise - s.thisMonthPaise)} to go.`}
              </span>
            </>
          ) : (
            <Link to={moneySetupPath} className="text-[13px] font-bold underline underline-offset-2">
              Set a monthly savings target
            </Link>
          )}
        </div>
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span>
            <b className="block">Set aside now</b>
            <span className="text-mute">In your balance, not safe to spend</span>
          </span>
          <b data-testid="savings-reserved" className="text-lg tabular-nums">
            {formatPaise(s.reservedPaise)}
          </b>
        </div>
        <div className="flex flex-wrap gap-2">
          {still !== null && still > 0 && (
            <Button variant="pink" onClick={() => setMoving({ kind: 'reserve', suggested: still })} className="min-h-10 text-sm">
              Set aside {formatPaise(still)}
            </Button>
          )}
          <Button onClick={() => setMoving({ kind: 'reserve', suggested: null })} className="min-h-10 text-sm">
            🐷 Set aside…
          </Button>
          {s.reservedPaise > 0 && (
            <>
              <Button onClick={() => setMoving({ kind: 'release', suggested: null })} className="min-h-10 text-sm">
                Use savings
              </Button>
              <Button onClick={() => setMoving({ kind: 'moved_out', suggested: null })} className="min-h-10 text-sm">
                Moved out
              </Button>
            </>
          )}
        </div>
        {s.moves.length > 0 && (
          <div>
            <h3 className="mb-1.5 text-sm">History</h3>
            <ul className="m-0 grid list-none gap-1.5 p-0" aria-label="Savings history">
              {s.moves.map((m) => (
                <li key={m.id} className="flex items-center gap-2.5 rounded-xl border border-line bg-bg px-3 py-1.5 text-sm">
                  <span aria-hidden="true">{SAVINGS_MOVES[m.kind].emoji}</span>
                  <span className="min-w-0 flex-1">
                    <b className="block">{SAVINGS_MOVES[m.kind].label}</b>
                    <span className="block truncate text-[13px] text-mute">{[formatDay(m.movedOn, o.today), m.note].filter(Boolean).join(' · ')}</span>
                  </span>
                  <b className="tabular-nums">{m.kind === 'reserve' ? '+' : '−'}{formatPaise(m.amountPaise)}</b>
                  <Button variant="plain" onClick={() => setUndoing(m)} aria-label={`Undo: ${SAVINGS_MOVES[m.kind].label}, ${formatPaise(m.amountPaise)} on ${formatDay(m.movedOn, o.today)}`} className="min-h-9 px-2 text-sm">
                    Undo
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <SavingsDialog
        open={moving !== null}
        onClose={() => setMoving(null)}
        kind={moving?.kind ?? 'reserve'}
        incomePaise={o.settings?.monthlyIncomePaise ?? null}
        reservedPaise={s.reservedPaise}
        suggestedPaise={moving?.suggested ?? null}
        onSaved={(message) => {
          toast.show(message)
          onChange()
        }}
      />
      <ConfirmDialog
        open={undoing !== null}
        onClose={() => setUndoing(null)}
        title="Undo this?"
        description={undoing ? `${SAVINGS_MOVES[undoing.kind].label}: ${formatPaise(undoing.amountPaise)} on ${formatDay(undoing.movedOn, o.today)}.` : undefined}
        confirmLabel="Undo"
        busyLabel="Undoing…"
        onConfirm={async () => {
          if (!undoing) return
          await deleteSavingsMove(client, undoing.id)
          toast.show('Undone')
          setUndoing(null)
          onChange()
        }}
      />
    </SectionCard>
  )
}

/* ---------- Bills ---------- */

function Bills({ overview: o, onChange }: { overview: MoneyOverview; onChange: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  const [editing, setEditing] = useState<Bill | null>(null)
  const [adding, setAdding] = useState(false)
  const [paying, setPaying] = useState<Bill | null>(null)
  const [deleting, setDeleting] = useState<Bill | null>(null)
  const dueBy = formatDay(o.month.endsOn, o.today)
  const dueCount = (id: string) => o.billsDue.items.filter((d) => d.billId === id)
  return (
    <SectionCard
      id="bills"
      title="Upcoming bills"
      subtitle={o.bills.length ? `Due by ${dueBy}: ${formatPaise(o.billsDue.totalPaise)}. Kept out of safe to spend until you mark them paid.` : undefined}
      action={
        <Button onClick={() => setAdding(true)} className="min-h-9 shrink-0 px-3 text-sm">
          <PlusIcon className="size-3.5" /> Add bill
        </Button>
      }
    >
      {o.bills.length === 0 ? (
        <EmptyState compact emoji="🧾" title="No bills yet">
          Add the ones you pay regularly (rent, your phone, subscriptions): they're kept out of safe to spend until they're paid.
        </EmptyState>
      ) : (
        <ul className="m-0 grid list-none gap-2 p-0" aria-label="Your bills">
          {o.bills.map((b) => {
            const c = categoryById(o.categories, b.category)
            const due = dueCount(b.id)
            const overdue = b.nextDue !== null && b.nextDue < o.today
            return (
              <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-bg px-3 py-2.5">
                <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-chip text-lg">
                  {c?.emoji ?? '🧾'}
                </span>
                <span className="min-w-0 flex-1 basis-40">
                  <b className="block truncate">{b.name}</b>
                  <span className="block text-[13px] text-mute">
                    {formatPaise(b.amountPaise)} · {BILL_FREQUENCIES[b.frequency].toLowerCase()}
                  </span>
                  <span className={cx('block text-[13px] font-bold', overdue ? 'text-badi' : 'text-mute')}>
                    {b.nextDue === null ? 'Paid' : overdue ? `Overdue: due ${formatDay(b.nextDue, o.today)}` : `Next due ${formatDay(b.nextDue, o.today)}`}
                    {due.length > 1 && ` · ${due.length} due by ${dueBy}`}
                  </span>
                </span>
                <span className="flex items-center gap-1">
                  {b.nextDue !== null && (
                    <Button onClick={() => setPaying(b)} aria-label={`Mark ${b.name} paid`} className="min-h-9 px-3 text-sm">
                      Mark paid
                    </Button>
                  )}
                  <Button variant="plain" onClick={() => setEditing(b)} aria-label={`Change ${b.name}`} className="min-h-9 px-2">
                    <PencilIcon className="size-4" />
                  </Button>
                  <Button variant="plain" onClick={() => setDeleting(b)} aria-label={`Delete ${b.name}`} className="min-h-9 px-2 text-badi">
                    <TrashIcon className="size-4" />
                  </Button>
                </span>
              </li>
            )
          })}
        </ul>
      )}
      <BillDialog
        open={adding || editing !== null}
        onClose={() => {
          setAdding(false)
          setEditing(null)
        }}
        bill={editing}
        categories={o.categories}
        onSaved={(message) => {
          toast.show(message)
          onChange()
        }}
      />
      <PayBillDialog
        open={paying !== null}
        onClose={() => setPaying(null)}
        bill={paying}
        lastMethod=""
        onSaved={(message) => {
          toast.show(message)
          onChange()
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete ${deleting.name}?` : 'Delete bill?'}
        description="Expenses you recorded when you paid it stay in your expenses."
        confirmLabel="Delete bill"
        busyLabel="Deleting…"
        onConfirm={async () => {
          if (!deleting) return
          await deleteBill(client, deleting.id)
          toast.show(`${deleting.name} deleted`)
          setDeleting(null)
          onChange()
        }}
      />
    </SectionCard>
  )
}

