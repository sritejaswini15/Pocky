import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ledgerPath, MemberChip, paymentWaitingText, Signed, Stat } from '../components/ledger/LedgerParts'
import { PaymentActions } from '../components/ledger/PaymentDialog'
import { Modal } from '../components/Modal'
import { PageHeader } from '../components/PageHeader'
import { PayDialog, paysText, RoundStatusBadge, SettlementCard, TransferStatusBadge } from '../components/settle/SettleParts'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice } from '../components/ui'
import type { Group, GroupMember } from '../lib/groups'
import { formatLedgerDate, namer, type GroupLedger, type LedgerMember } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import {
  carryForwardRound,
  finalizePreview,
  finalizeRound,
  methodPhrase,
  openRound,
  roundOutOfDate,
  roundProgress,
  transferProgress,
  type FinalizePreview,
  type RoundTransfer,
  type SettlementRound,
} from '../lib/settlementRounds'
import { usePageTitle } from '../lib/usePageTitle'
import { BackToGroup } from './GroupLedgerPage'
import { useGroupContext } from './groupContext'
import { useGroupLedger } from './useGroupLedger'
import { useSettlementRounds } from './useSettlementRounds'

/**
 * Settling up a group. An admin finalizes the group's expenses: Pocky saves everyone's balance as it
 * stands and the fewest payments that settle them (a settlement round). Everyone pays by the plan,
 * all at once or in parts; each payment counts once whoever was paid confirms it, and the round is
 * settled when they all have been. An admin can carry a round forward instead, keeping what is left
 * outstanding. Every round stays in the history, with each payment towards it.
 */
export function SettleUpPage() {
  const { group } = useGroupContext()
  const ledger = useGroupLedger()
  const rounds = useSettlementRounds()
  usePageTitle(`Settle up · ${group.name}`)
  const refresh = () => {
    ledger.refresh()
    rounds.refresh()
  }

  return (
    <>
      <BackToGroup group={group} />
      <PageHeader kicker="Settle up" title={group.name}>
        <p className="mt-1 mb-0 max-w-2xl text-[15px] text-mute">
          When the group is ready to settle up, an admin finalizes its expenses: Pocky saves everyone's balance as it stands and works out the
          fewest payments that settle them. Pay by the plan all at once or in parts. A payment counts once whoever was paid confirms it.
        </p>
      </PageHeader>
      {(ledger.status === 'loading' || rounds.status === 'loading') && <Skeleton className="h-80 rounded-2xl" />}
      {ledger.status === 'error' && <SectionError message={ledger.message} onRetry={ledger.retry} />}
      {ledger.status !== 'error' && rounds.status === 'error' && <SectionError message={rounds.message} onRetry={rounds.retry} />}
      {ledger.status === 'ready' && rounds.status === 'ready' && ledger.data && <SettleUp group={group} ledger={ledger.data} rounds={rounds.data} refresh={refresh} />}
      {ledger.status === 'ready' && !ledger.data && (
        <SectionCard id="settle-missing" title="We couldn't open this group">
          <EmptyState emoji="🧭" title="This group isn't available">
            You may no longer be a member of this group.
          </EmptyState>
        </SectionCard>
      )}
    </>
  )
}

function SettleUp({ group, ledger, rounds, refresh }: { group: Group; ledger: GroupLedger; rounds: SettlementRound[]; refresh: () => void }) {
  const { user } = useAuth()
  const { members: groupMembers } = useGroupContext()
  const me = user?.id ?? null
  const nameOf = useMemo(() => namer(ledger, me), [ledger, me])
  const members = useMemo(() => new Map(ledger.members.map((m) => [m.memberId, m])), [ledger])
  const myMember = ledger.members.find((m) => m.userId === me && m.status === 'active') ?? null
  const writable = group.status === 'active' && myMember !== null
  const admin = writable && group.myRole === 'admin'
  const open = openRound(rounds)
  const past = rounds.filter((r) => r.status !== 'open')

  return (
    <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="grid min-w-0 gap-[18px]">
        {open ? (
          <OpenRound
            group={group}
            round={open}
            ledger={ledger}
            members={members}
            nameOf={nameOf}
            myMember={myMember}
            myUserId={me}
            writable={writable}
            admin={admin}
            refresh={refresh}
          />
        ) : (
          <Finalize group={group} ledger={ledger} rounds={rounds} members={members} groupMembers={groupMembers} nameOf={nameOf} myMember={myMember} myUserId={me} admin={admin} writable={writable} refresh={refresh} />
        )}
      </div>
      <div className="grid min-w-0 gap-[18px]">
        <SectionCard id="settle-history" title="Past rounds" subtitle="Rounds settled or carried forward, the latest first, with every payment towards them">
          {past.length === 0 ? (
            <EmptyState emoji="🗂️" title="No past rounds" compact>
              Rounds are kept here once they're settled or carried forward.
            </EmptyState>
          ) : (
            <ul className="m-0 grid list-none gap-2 p-0">
              {past.map((r) => (
                <RoundHistory key={r.id} round={r} ledger={ledger} nameOf={nameOf} />
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  )
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const when = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })

/* ---------- Finalizing ---------- */

function Finalize({
  group,
  ledger,
  rounds,
  members,
  groupMembers,
  nameOf,
  myMember,
  myUserId,
  admin,
  writable,
  refresh,
}: {
  group: Group
  ledger: GroupLedger
  rounds: SettlementRound[]
  members: ReadonlyMap<string, LedgerMember>
  groupMembers: GroupMember[]
  nameOf: (memberId: string) => string
  myMember: LedgerMember | null
  myUserId: string | null
  admin: boolean
  writable: boolean
  refresh: () => void
}) {
  const preview = useMemo(() => finalizePreview(ledger, rounds), [ledger, rounds])
  const [confirming, setConfirming] = useState(false)
  const admins = groupMembers.filter((m) => m.role === 'admin' && m.status === 'active').map((m) => (m.userId === myUserId ? 'you' : (m.name ?? 'an admin')))
  const owing = preview.balances.filter((b) => b.balancePaise < 0).sort((a, b) => a.balancePaise - b.balancePaise)
  const owed = preview.balances.filter((b) => b.balancePaise > 0).sort((a, b) => b.balancePaise - a.balancePaise)
  const nextNumber = rounds.reduce((n, r) => Math.max(n, r.number), 0) + 1

  return (
    <SectionCard
      id="settle-finalize"
      title="Finalize group expenses"
      subtitle="Save everyone's balance as it stands now, and the fewest payments that settle them"
    >
      {preview.carriedFrom && preview.blocker !== 'nothing' && (
        <Notice tone="info">
          Round {preview.carriedFrom.number} was carried forward: what was left of it is still in these balances, so finalizing settles it too.
        </Notice>
      )}
      {preview.blocker === 'nothing' ? (
        <EmptyState emoji="🤝" title="Everyone is settled up" compact>
          There's nothing to finalize. Balances appear here as expenses are added.
        </EmptyState>
      ) : (
        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <BalanceColumn title="Owe money" items={owing} members={members} nameOf={nameOf} />
            <BalanceColumn title="Are owed money" items={owed} members={members} nameOf={nameOf} />
          </div>
          <div>
            <h3 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">Proposed settlements</h3>
            <ul className="mt-1.5 mb-0 grid list-none gap-1.5 p-0" aria-label="Proposed settlements">
              {preview.plan.map((t) => (
                <li key={`${t.fromId}>${t.toId}`} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-bg px-3 py-2 text-sm">
                  <span className="min-w-0 font-extrabold">{paysText(nameOf(t.fromId), nameOf(t.toId))}</span>
                  <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(t.amountPaise)}</b>
                </li>
              ))}
            </ul>
            <p className="mt-2 mb-0 text-sm" data-testid="finalize-summary">
              {formatPaise(preview.totalPaise)} in {count(preview.plan.length, 'payment')}. Whoever owes the most pays whoever is owed the most, then
              the next, until every balance is {formatPaise(0)}.
            </p>
          </div>

          {preview.blocker === 'pending_payments' && (
            <div className="grid gap-2 rounded-xl border border-line bg-chip px-3 py-2.5" data-testid="finalize-waiting">
              <p className="m-0 text-sm font-bold">
                {count(preview.waiting.length, 'payment is', 'payments are')} waiting to be confirmed. They'd change these balances, so they need
                confirming, declining or cancelling before the group's expenses are finalized.
              </p>
              <ul className="m-0 grid list-none gap-2 p-0">
                {preview.waiting.map((s) => (
                  <li key={s.id} className="grid gap-1.5 text-sm">
                    <span className="flex justify-between gap-3">
                      <span className="min-w-0">{paymentWaitingText(s, nameOf)}</span>
                      <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(s.amountPaise)}</b>
                    </span>
                    <span className="flex flex-wrap gap-2">
                      <PaymentActions settlement={s} myMemberId={myMember?.memberId ?? null} myUserId={myUserId} payerName={nameOf(s.fromId)} onDone={refresh} disabled={!writable} />
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.blocker === 'finalized' && <Notice tone="info">These balances have already been finalized. Refresh to see the round.</Notice>}

          {admin ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <Button variant="pink" disabled={preview.blocker !== null} onClick={() => setConfirming(true)}>
                Finalize group expenses
              </Button>
              <span className="text-[13px] text-mute">You'll see the plan again before anything is saved.</span>
            </div>
          ) : group.status !== 'active' ? (
            <p className="m-0 text-sm text-mute">This group is archived, so its expenses can't be finalized.</p>
          ) : (
            <p className="m-0 text-sm text-mute" data-testid="finalize-admins">
              Only the group's admins can finalize its expenses{admins.length ? ` (${admins.join(', ')})` : ''}. You can still record payments from the{' '}
              <Link to={ledgerPath(group.id)} className="font-extrabold underline underline-offset-2">
                ledger
              </Link>
              .
            </p>
          )}
        </div>
      )}
      <FinalizeDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        group={group}
        preview={preview}
        number={nextNumber}
        nameOf={nameOf}
        onFinalized={() => {
          setConfirming(false)
          refresh()
        }}
        onStale={refresh}
      />
    </SectionCard>
  )
}

function BalanceColumn({
  title,
  items,
  members,
  nameOf,
}: {
  title: string
  items: { memberId: string; balancePaise: number }[]
  members: ReadonlyMap<string, LedgerMember>
  nameOf: (memberId: string) => string
}) {
  return (
    <div>
      <h3 className="m-0 text-[13px] font-extrabold tracking-wide text-mute uppercase">{title}</h3>
      {items.length === 0 ? (
        <p className="mt-1.5 mb-0 text-sm text-mute">Nobody.</p>
      ) : (
        <ul className="mt-1.5 mb-0 grid list-none gap-1.5 p-0" aria-label={title}>
          {items.map((b) => (
            <li key={b.memberId} className="flex items-center justify-between gap-2">
              <MemberChip member={members.get(b.memberId)} name={nameOf(b.memberId)} />
              <Signed paise={b.balancePaise} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Shows the proposed settlements one last time, then saves the round (or saves it carried forward). */
function FinalizeDialog({
  open,
  onClose,
  group,
  preview,
  number,
  nameOf,
  onFinalized,
  onStale,
}: {
  open: boolean
  onClose: () => void
  group: Group
  preview: FinalizePreview
  number: number
  nameOf: (memberId: string) => string
  onFinalized: () => void
  /** The balances moved on: reload them so the plan shown is the plan saved. */
  onStale: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState<'settle' | 'carry' | null>(null)
  const [error, setError] = useState<string | null>(null)
  // One request per snapshot and choice: retrying can never save two rounds.
  const requests = useRef(new Map<string, string>())

  async function go(carryForward: boolean) {
    if (busy || preview.asOfEntryId === null) return
    const key = `${preview.asOfEntryId}:${carryForward}`
    const requestId = requests.current.get(key) ?? crypto.randomUUID()
    requests.current.set(key, requestId)
    setBusy(carryForward ? 'carry' : 'settle')
    setError(null)
    try {
      await finalizeRound(client, { groupId: group.id, requestId, asOfEntryId: preview.asOfEntryId, carryForward })
      toast.show(
        carryForward
          ? `🗂️ Round ${number} saved and carried forward`
          : `✅ Round ${number} finalized: ${count(preview.plan.length, 'payment')} to settle up`,
      )
      onFinalized()
    } catch (err) {
      const code = (err as { code?: string | null }).code
      if (code === 'PKY20' || code === 'PKY19' || code === 'PKY21' || code === 'PKY22') onStale()
      setError(err instanceof Error ? err.message : "We couldn't finalize the group's expenses. Please try again.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={busy ? () => {} : onClose}
      title="Finalize group expenses?"
      description={`Pocky saves everyone's balance as it stands now, and this plan to settle them, as round ${number}.`}
    >
      <div className="grid gap-3.5">
        <ul className="m-0 grid list-none gap-1.5 p-0" aria-label="Settlements to save">
          {preview.plan.map((t) => (
            <li key={`${t.fromId}>${t.toId}`} className="flex items-center justify-between gap-3 rounded-xl border border-line bg-bg px-3 py-2 text-sm">
              <span className="min-w-0 font-extrabold">{paysText(nameOf(t.fromId), nameOf(t.toId))}</span>
              <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(t.amountPaise)}</b>
            </li>
          ))}
        </ul>
        <p className="m-0 text-sm">
          {formatPaise(preview.totalPaise)} in {count(preview.plan.length, 'payment')}. Balances only change as payments are confirmed. Expenses added
          after this go into the next round.
        </p>
        {error && <Notice>{error}</Notice>}
        <div className="flex gap-2.5">
          <Button variant="plain" onClick={onClose} disabled={busy !== null}>
            Cancel
          </Button>
          <Button variant="pink" wide loading={busy === 'settle'} disabled={busy !== null} onClick={() => void go(false)}>
            {busy === 'settle' ? 'Finalizing…' : 'Finalize and settle up'}
          </Button>
        </div>
        {preview.canCarryForward && (
          <div className="grid gap-1 border-t border-line pt-3">
            <Button loading={busy === 'carry'} disabled={busy !== null} onClick={() => void go(true)}>
              {busy === 'carry' ? 'Saving…' : 'Carry forward instead'}
            </Button>
            <p className="m-0 text-[13px] text-mute">
              Saves these balances as round {number} but keeps them outstanding for later, say the next trip. Finalize again whenever the group
              wants to settle them.
            </p>
          </div>
        )}
      </div>
    </Modal>
  )
}

/* ---------- The open round ---------- */

function OpenRound({
  group,
  round,
  ledger,
  members,
  nameOf,
  myMember,
  myUserId,
  writable,
  admin,
  refresh,
}: {
  group: Group
  round: SettlementRound
  ledger: GroupLedger
  members: ReadonlyMap<string, LedgerMember>
  nameOf: (memberId: string) => string
  myMember: LedgerMember | null
  myUserId: string | null
  writable: boolean
  admin: boolean
  refresh: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const progress = roundProgress(round, ledger.settlements)
  const outOfDate = roundOutOfDate(round, ledger)
  const [paying, setPaying] = useState<{ transfer: RoundTransfer; as: 'payer' | 'receiver' } | null>(null)
  const [carrying, setCarrying] = useState(false)
  // Yours first, then the rest in the plan's order.
  const mine = (t: RoundTransfer) => myMember !== null && (t.fromId === myMember.memberId || t.toId === myMember.memberId)
  const transfers = [...round.transfers.filter(mine), ...round.transfers.filter((t) => !mine(t))]
  const realName = (memberId: string) => members.get(memberId)?.name ?? 'them'

  return (
    <SectionCard
      id="settle-round"
      title={`Round ${round.number}`}
      subtitle={`Finalized${round.finalizedByName ? ` by ${round.finalizedBy === myUserId ? 'you' : round.finalizedByName}` : ''} on ${when(round.finalizedAt)}: the plan to settle everyone's balance as it stood then`}
      action={<RoundStatusBadge status={round.status} />}
    >
      <ul className="m-0 mb-3.5 grid list-none grid-cols-2 gap-2.5 p-0 md:grid-cols-4">
        <Stat label="To settle" caption={count(progress.count, 'payment')}>
          {formatPaise(progress.totalPaise)}
        </Stat>
        <Stat label="Paid" caption={`${progress.paidCount} of ${progress.count} done`}>
          {formatPaise(progress.paidPaise)}
        </Stat>
        <Stat label="Waiting for confirmation">{formatPaise(progress.pendingPaise)}</Stat>
        <Stat label="Left to pay">{formatPaise(progress.leftPaise)}</Stat>
      </ul>

      {outOfDate && (
        <Notice tone="info">
          The books have changed since this round was finalized (new expenses, refunds or payments outside it). This round still settles the balances
          as they were. Once it's settled or carried forward, finalize again to settle the rest.
        </Notice>
      )}

      <ul className="m-0 grid list-none gap-2.5 p-0" aria-label="Settlements">
        {transfers.map((t) => (
          <SettlementCard
            key={t.id}
            round={round}
            transfer={t}
            settlements={ledger.settlements}
            members={members}
            nameOf={nameOf}
            myMemberId={myMember?.memberId ?? null}
            myUserId={myUserId}
            writable={writable}
            onPay={(transfer, as) => setPaying({ transfer, as })}
            onChanged={refresh}
          />
        ))}
      </ul>

      <p className="mt-3 mb-0 text-[13px] text-mute">
        Pay all of a payment at once or in parts; each part counts once whoever was paid confirms it. Opening a UPI app doesn't count as paying.
        Pocky never asks for your UPI PIN. The round is settled once every payment in it is confirmed.
      </p>

      {admin && (
        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-line pt-3">
          <Button onClick={() => setCarrying(true)} className="min-h-10 px-3.5 text-sm">
            Carry forward
          </Button>
          <span className="text-[13px] text-mute">Close this round and keep what's left outstanding for later.</span>
        </div>
      )}

      {paying && (
        <PayDialog
          open
          onClose={() => setPaying(null)}
          round={round}
          transfer={paying.transfer}
          as={paying.as}
          leftPaise={transferProgress(paying.transfer, round, ledger.settlements).leftPaise}
          fromName={realName(paying.transfer.fromId)}
          toName={realName(paying.transfer.toId)}
          groupName={group.name}
          onRecorded={refresh}
        />
      )}
      <ConfirmDialog
        open={carrying}
        onClose={() => setCarrying(false)}
        title={`Carry round ${round.number} forward?`}
        description={`${formatPaise(progress.totalPaise - progress.paidPaise)} of it hasn't been confirmed as paid. It stays in everyone's balances and the round closes. Payments already confirmed stay, and the group can finalize again to settle what's left.`}
        confirmLabel="Carry forward"
        busyLabel="Carrying forward…"
        tone="pink"
        onConfirm={async () => {
          await carryForwardRound(client, round.id)
          toast.show(`🗂️ Round ${round.number} carried forward`)
          setCarrying(false)
          refresh()
        }}
      />
    </SectionCard>
  )
}

/* ---------- History ---------- */

function RoundHistory({ round, ledger, nameOf }: { round: SettlementRound; ledger: GroupLedger; nameOf: (memberId: string) => string }) {
  const progress = roundProgress(round, ledger.settlements)
  const carried = round.transfers.reduce((s, t) => s + (t.carriedForwardPaise ?? 0), 0)
  const closed = round.closedAt ? when(round.closedAt) : null
  return (
    <li>
      <details className="group rounded-xl border border-line bg-bg" data-round={round.number}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 rounded-xl px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar [&::-webkit-details-marker]:hidden">
          <span className="min-w-0 flex-1">
            <span className="block font-extrabold">Round {round.number}</span>
            <span className="block text-[13px] text-mute">{when(round.finalizedAt)}</span>
          </span>
          <span className="flex shrink-0 flex-col items-end gap-0.5">
            <b className="font-black whitespace-nowrap tabular-nums">{formatPaise(progress.totalPaise)}</b>
            <RoundStatusBadge status={round.status} />
          </span>
        </summary>
        <div className="grid gap-3 border-t border-line px-3 py-3 text-sm">
          <p className="m-0">
            Finalized{round.finalizedByName ? ` by ${round.finalizedByName}` : ''} on {when(round.finalizedAt)}.{' '}
            {round.status === 'settled'
              ? `Settled on ${closed}: every payment confirmed.`
              : `Carried forward${round.closedByName ? ` by ${round.closedByName}` : ''} on ${closed}: ${formatPaise(carried)} kept outstanding.`}
          </p>
          <div>
            <h4 className="m-0 text-[12px] font-extrabold tracking-wide text-mute uppercase">Balances then</h4>
            <ul className="mt-1 mb-0 grid list-none gap-0.5 p-0">
              {round.balances.map((b) => (
                <li key={b.memberId} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{nameOf(b.memberId)}</span>
                  <Signed paise={b.balancePaise} />
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h4 className="m-0 text-[12px] font-extrabold tracking-wide text-mute uppercase">The plan</h4>
            <ul className="mt-1 mb-0 grid list-none gap-2 p-0">
              {round.transfers.map((t) => {
                const p = transferProgress(t, round, ledger.settlements)
                return (
                  <li key={t.id} className="grid gap-0.5" data-round-transfer={t.id}>
                    <span className="flex flex-wrap items-center justify-between gap-x-3">
                      <span className="min-w-0 font-extrabold">{paysText(nameOf(t.fromId), nameOf(t.toId))}</span>
                      <b className="tabular-nums">{formatPaise(t.amountPaise)}</b>
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-[13px] text-mute">
                      <TransferStatusBadge status={p.status} />
                      {formatPaise(p.paidPaise)} paid
                      {t.carriedForwardPaise ? ` · ${formatPaise(t.carriedForwardPaise)} carried forward` : ''}
                    </span>
                    {p.payments.length > 0 && (
                      <ul className="m-0 grid list-none gap-0.5 p-0 pl-2 text-[13px]">
                        {p.payments.map((s) => (
                          <li key={s.id}>
                            {formatPaise(s.amountPaise)} {methodPhrase(s.method) || 'recorded'} on {formatLedgerDate(s.date)} ·{' '}
                            {s.status === 'pending' ? 'waiting to be confirmed' : s.status}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          </div>
        </div>
      </details>
    </li>
  )
}
