import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAuth } from '../auth/context'
import { AnswerForm, DecisionBadge, PartBreakdown, VersionLines } from '../components/approvals/ReviewParts'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ArrowLeftIcon, CopyIcon, LinkIcon, PencilIcon } from '../components/icons'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice, cx } from '../components/ui'
import { expenseDetailsSource } from '../data/approvals'
import { useSource } from '../data/source'
import {
  approverLines,
  confirmForMember,
  receiptFromExpense,
  createShareLink,
  respondToExpense,
  VERSION_STATUS_LABELS,
  viaText,
  withdrawCorrection,
  type ExpenseDetails,
  type ExpenseVersion,
} from '../lib/approvals'
import { EXPENSE_CATEGORIES } from '../lib/expenses'
import { formatLedgerDate, namer, type VersionOrigin } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'
import { ExpenseComposer } from './AddExpensePage'
import { useGroupContext } from './groupContext'
import { SplitComposer } from './ReceiptSplitPage'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'
const plainLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft'

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })

const ORIGIN_TEXT: Record<VersionOrigin, string> = {
  created: 'Added',
  corrected: 'Corrected',
  legacy: 'Added before approvals',
  membership_merged: 'Updated when an invited person joined',
}

/** One expense and everything it has been through, kept live (GroupLayout's ledger signal). */
export function useExpenseDetails(expenseId: string) {
  const { ledgerVersion } = useGroupContext()
  const source = useMemo(() => expenseDetailsSource(expenseId), [expenseId])
  const resource = useSource(source)
  const { refresh } = resource
  const seen = useRef(ledgerVersion)
  useEffect(() => {
    if (seen.current === ledgerVersion) return
    seen.current = ledgerVersion
    refresh()
  }, [ledgerVersion, refresh])
  return resource
}

/**
 * An expense, to review and answer (/app/groups/:groupId/expenses/:expenseId): your part of it,
 * your answer, where everyone stands, and every version with its answers. Whoever added it also
 * confirms for invited people, shares links with them, corrects it and withdraws a correction.
 */
export function ExpensePage() {
  const { expenseId = '' } = useParams()
  const { group } = useGroupContext()
  const details = useExpenseDetails(expenseId)
  const found = details.status === 'ready' && details.data && details.data.group.id === group.id ? details.data : null
  usePageTitle(found ? found.versions[0]?.expense.title ?? found.expense.title : 'Expense')

  const header = (
    <Link to={`/app/groups/${group.id}/ledger`} className={backLink}>
      <ArrowLeftIcon className="size-4" /> {group.name} ledger
    </Link>
  )
  if (details.status === 'error') {
    return (
      <>
        {header}
        <PageHeader kicker={`${group.emoji ?? '👯'} ${group.name}`} title="Expense" />
        <SectionError message={details.message} onRetry={details.retry} />
      </>
    )
  }
  if (details.status !== 'ready') {
    return (
      <>
        {header}
        <PageHeader kicker={`${group.emoji ?? '👯'} ${group.name}`} title="Expense" />
        <div aria-busy="true" className="grid gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]">
          <span role="status" className="sr-only">
            Loading the expense
          </span>
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-64 rounded-2xl" />
        </div>
      </>
    )
  }
  if (!found) {
    return (
      <>
        {header}
        <PageHeader kicker={`${group.emoji ?? '👯'} ${group.name}`} title="Expense" />
        <SectionCard id="expense-missing" title="No such expense">
          <EmptyState emoji="🧾" title="We couldn't find that expense">
            It may be in another group, or you may no longer be in its group.
          </EmptyState>
        </SectionCard>
      </>
    )
  }
  return (
    <>
      {header}
      <ExpenseReview details={found} onChanged={details.refresh} />
    </>
  )
}

function ExpenseReview({ details, onChanged }: { details: ExpenseDetails; onChanged: () => void }) {
  const { client, user } = useAuth()
  const toast = useToast()
  const me = user?.id ?? null
  const nameOf = useMemo(() => namer(details, me), [details, me])
  const { expense, group } = details
  const latest = details.versions[0]!
  const inForce = details.versions.find((v) => v.version === expense.approvedVersion) ?? null
  const waiting = latest.status === 'pending' || latest.status === 'disputed'
  const correctionWaiting = waiting && inForce !== null
  const lines = approverLines(latest)
  const myLine = lines.find((l) => l.memberId === details.myMemberId) ?? null
  const isCreator = !!me && expense.createdBy === me
  const writable = group.status === 'active' && details.myMemberId !== null
  const category = EXPENSE_CATEGORIES[latest.expense.category]
  const [withdrawing, setWithdrawing] = useState(false)

  const status = correctionWaiting ? (
    <Notice tone="info">
      Version {inForce!.version} is approved and in the balances. A correction (version {latest.version}){' '}
      {latest.status === 'disputed' ? 'was disputed' : 'is waiting for answers'}: it counts only once everyone in it agrees.
    </Notice>
  ) : latest.status === 'approved' ? (
    <Notice tone="success">Approved: everyone in it agreed to version {latest.version}. It's in the group's balances.</Notice>
  ) : latest.status === 'disputed' ? (
    <Notice tone="info">
      Disputed: it isn't in anyone's balance until {isCreator ? 'you correct it' : `${expense.createdByName ?? 'whoever added it'} corrects it`} and everyone agrees.
    </Notice>
  ) : latest.status === 'pending' ? (
    <Notice tone="info">Waiting for answers: it isn't in anyone's balance until everyone in it agrees.</Notice>
  ) : (
    <Notice tone="info">
      {VERSION_STATUS_LABELS[latest.status]}. {inForce ? `Version ${inForce.version} is the one in the balances.` : ''}
    </Notice>
  )

  return (
    <>
      <PageHeader
        kicker={`${group.emoji ?? '👯'} ${group.name}`}
        title={latest.expense.title}
        actions={
          isCreator && writable ? (
            <div className="flex flex-wrap gap-2">
              <Link to="edit" className={plainLink}>
                <PencilIcon className="size-4" /> {latest.status === 'disputed' ? 'Correct it' : 'Correct this expense'}
              </Link>
              {correctionWaiting && (
                <Button onClick={() => setWithdrawing(true)} className="min-h-11">
                  Withdraw the correction
                </Button>
              )}
            </div>
          ) : undefined
        }
      >
        <p className="m-0 mt-2 text-sm text-mute">
          <span aria-hidden="true">{category.emoji}</span> {category.label} · {formatLedgerDate(latest.expense.expenseDate)} · {formatPaise(latest.expense.totalPaise)} ·
          Version {latest.version}
        </p>
      </PageHeader>
      {status}

      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="grid min-w-0 gap-[18px]">
          {myLine && (
            <SectionCard id="expense-mine" title="Your part" subtitle={correctionWaiting ? `As version ${latest.version} would have it` : undefined}>
              <PartBreakdown expense={latest.expense} memberId={myLine.memberId} nameOf={nameOf} headingId="expense-mine-title" />
            </SectionCard>
          )}

          {myLine && waiting && writable && (
            <SectionCard
              id="expense-answer"
              title="Your answer"
              subtitle={
                myLine.response
                  ? `You ${myLine.state === 'accepted' ? 'accepted' : myLine.state === 'disputed' ? 'disputed' : 'asked for a correction to'} version ${latest.version} on ${when(myLine.response.at)}.`
                  : `Version ${latest.version} is waiting for you.`
              }
            >
              <AnswerForm
                totalPaise={latest.expense.totalPaise}
                current={myLine.response?.decision ?? null}
                onAnswer={async (answer) => {
                  const result = await respondToExpense(client, expense.id, latest.version, answer)
                  toast.show(
                    result === 'approved'
                      ? `Everyone agreed: ${latest.expense.title} is approved`
                      : answer.decision === 'accepted'
                        ? `You accepted ${latest.expense.title}`
                        : `Sent. ${expense.createdByName ?? 'Whoever added it'} can correct it.`,
                  )
                  onChanged()
                }}
              />
            </SectionCard>
          )}

          <SectionCard id="expense-bill" title={latest.expense.bill ? 'The bill' : 'How it’s split'} subtitle={`Version ${latest.version}`}>
            <VersionLines expense={latest.expense} nameOf={nameOf} caption={`Version ${latest.version} of ${latest.expense.title}`} />
          </SectionCard>
        </div>

        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="expense-answers" title="Who has answered" subtitle={`Version ${latest.version}: everyone in it, and whoever paid`}>
            <ApproverList details={details} version={latest} nameOf={nameOf} canAct={isCreator && writable && waiting} onChanged={onChanged} />
          </SectionCard>

          <SectionCard id="expense-history" title="History" subtitle="Every version, and every answer to it">
            <ol className="m-0 grid list-none gap-2 p-0">
              {details.versions.map((v, i) => (
                <VersionItem key={v.version} version={v} nameOf={nameOf} inForce={v.version === expense.approvedVersion} open={i === 0} />
              ))}
            </ol>
          </SectionCard>
        </div>
      </div>

      <ConfirmDialog
        open={withdrawing}
        onClose={() => setWithdrawing(false)}
        title="Withdraw the correction?"
        description={`Version ${latest.version} is dropped (it stays in the history), and version ${inForce?.version ?? ''} stays as it is.`}
        confirmLabel="Withdraw it"
        busyLabel="Withdrawing…"
        onConfirm={async () => {
          await withdrawCorrection(client, expense.id, latest.version)
          setWithdrawing(false)
          toast.show(`Correction withdrawn: version ${inForce?.version ?? ''} stays`)
          onChanged()
        }}
      />
    </>
  )
}

/** Everyone who must agree to a version, where they stand; whoever added it can confirm for (or send a link to) invited people. */
function ApproverList({
  details,
  version,
  nameOf,
  canAct,
  onChanged,
}: {
  details: ExpenseDetails
  version: ExpenseVersion
  nameOf: (memberId: string) => string
  canAct: boolean
  onChanged: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const members = new Map(details.members.map((m) => [m.memberId, m]))
  const lines = approverLines(version)
  const agreed = lines.filter((l) => l.state === 'accepted').length
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [links, setLinks] = useState<Record<string, { url: string; expiresAt: string }>>({})

  async function run(key: string, action: () => Promise<void>) {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      await action()
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't do that. Please try again.")
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="grid gap-2">
      <p className="m-0 text-sm font-bold text-mute">
        {agreed} of {lines.length} agreed
      </p>
      {error && <Notice className="mb-0">{error}</Notice>}
      <ul className="m-0 grid list-none gap-2 p-0">
        {lines.map((line) => {
          const member = members.get(line.memberId)
          const name = nameOf(line.memberId)
          const invited = member?.status === 'pending' && member.userId === null
          const gone = member && (member.status === 'left' || member.status === 'removed')
          const link = details.shareLinks.find((l) => l.memberId === line.memberId)
          const made = links[line.memberId]
          return (
            <li key={line.memberId} className="grid gap-1.5 rounded-xl border border-line bg-bg px-3 py-2.5" data-approver={line.memberId}>
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 font-extrabold">
                  {name}
                  {invited && <span className="font-semibold text-mute"> (invited)</span>}
                  {!line.inExpense && <span className="font-semibold text-mute"> · paid</span>}
                </span>
                <DecisionBadge state={line.state} />
              </div>
              {line.response && line.response.via !== 'member' && (
                <p className="m-0 text-[13px] text-mute">{viaText(line.response, name === 'You' ? 'you' : name)}</p>
              )}
              {line.response?.note && <p className="m-0 text-sm break-words">“{line.response.note}”</p>}
              {line.response?.suggestedSharePaise !== null && line.response?.suggestedSharePaise !== undefined && (
                <p className="m-0 text-sm">
                  Suggests a share of <b>{formatPaise(line.response.suggestedSharePaise)}</b> (now {formatPaise(version.expense.participants.find((p) => p.memberId === line.memberId)?.sharePaise ?? 0)})
                </p>
              )}
              {gone && line.state !== 'accepted' && (
                <p className="m-0 text-[13px] text-mute">No longer in the group: correct the expense without them.</p>
              )}
              {canAct && invited && line.state !== 'accepted' && (
                <div className="grid gap-2">
                  <div className="flex flex-wrap gap-2">
                    <Button
                      className="min-h-9 px-3 text-sm"
                      loading={busy === `confirm:${line.memberId}`}
                      onClick={() =>
                        run(`confirm:${line.memberId}`, async () => {
                          const result = await confirmForMember(client, details.expense.id, version.version, line.memberId)
                          toast.show(result === 'approved' ? `Confirmed for ${name}: everyone agreed` : `Confirmed for ${name}`)
                          onChanged()
                        })
                      }
                    >
                      Confirm for {name}
                    </Button>
                    <Button
                      className="min-h-9 px-3 text-sm"
                      loading={busy === `link:${line.memberId}`}
                      onClick={() =>
                        run(`link:${line.memberId}`, async () => {
                          const created = await createShareLink(client, details.expense.id, line.memberId)
                          setLinks((l) => ({ ...l, [line.memberId]: created }))
                          onChanged()
                        })
                      }
                    >
                      <LinkIcon className="size-4" /> {link ? 'New share link' : 'Share link'}
                    </Button>
                  </div>
                  {made ? (
                    <ShareLinkBox name={name} url={made.url} expiresAt={made.expiresAt} />
                  ) : (
                    link && (
                      <p className="m-0 text-[13px] text-mute">
                        {link.expired ? `The link you shared expired on ${when(link.expiresAt)}.` : `A link is out, until ${when(link.expiresAt)}.`} A new one replaces it.
                      </p>
                    )
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {canAct && (
        <p className="m-0 text-[13px] text-mute">
          Confirm only what someone invited has told you themselves. Each confirmation is recorded with your name.
        </p>
      )}
    </div>
  )
}

function ShareLinkBox({ name, url, expiresAt }: { name: string; url: string; expiresAt: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="grid gap-1.5 rounded-lg bg-chip p-2.5">
      <label className="text-[13px] font-bold">
        Send this to {name}. It works for this expense only, until {when(expiresAt)}.
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="mt-1 w-full rounded-lg border border-line bg-panel px-2 py-1.5 font-mono text-[12px]" />
      </label>
      <Button
        className="min-h-9 justify-self-start px-3 text-sm"
        onClick={() => {
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }}
      >
        <CopyIcon className="size-4" /> {copied ? 'Copied' : 'Copy link'}
      </Button>
    </div>
  )
}

function VersionItem({ version, nameOf, inForce, open }: { version: ExpenseVersion; nameOf: (memberId: string) => string; inForce: boolean; open: boolean }) {
  const lines = approverLines(version)
  return (
    <li>
      <details className="group rounded-xl border border-line bg-bg" open={open} data-version={version.version}>
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3 py-2 [&::-webkit-details-marker]:hidden">
          <span className="font-extrabold">Version {version.version}</span>
          <span className="flex flex-wrap items-center justify-end gap-1.5">
            {inForce && <span className="rounded-md bg-good px-1.5 text-[11px] font-extrabold text-goodi">In force</span>}
            <span
              className={cx(
                'rounded-md px-1.5 text-[11px] font-extrabold',
                version.status === 'approved' ? 'bg-chip' : version.status === 'disputed' ? 'bg-bad text-badi' : 'border border-dashed border-mute/60',
              )}
            >
              {VERSION_STATUS_LABELS[version.status]}
            </span>
          </span>
        </summary>
        <div className="grid gap-2 border-t border-line px-3 py-2.5 text-sm">
          <p className="m-0 text-mute">
            {ORIGIN_TEXT[version.origin]}
            {version.createdByName ? ` by ${version.createdByName}` : ''} on {when(version.createdAt)} · {formatPaise(version.expense.totalPaise)}, paid by{' '}
            {nameOf(version.expense.paidBy) === 'You' ? 'you' : nameOf(version.expense.paidBy)}
          </p>
          {version.changeNote && <p className="m-0 break-words">What changed: “{version.changeNote}”</p>}
          <ul className="m-0 list-none p-0">
            {version.expense.participants.map((p) => (
              <li key={p.memberId} className="flex justify-between gap-2">
                <span>{nameOf(p.memberId)}</span>
                <span className="font-bold tabular-nums">{formatPaise(p.sharePaise)}</span>
              </li>
            ))}
          </ul>
          {version.responses.length > 0 && (
            <div>
              <h4 className="m-0 text-[12px] font-extrabold tracking-wide text-mute uppercase">Answers</h4>
              <ol className="m-0 mt-1 grid list-none gap-1 p-0">
                {version.responses.map((r) => {
                  const name = nameOf(r.memberId)
                  return (
                    <li key={r.id} className="text-[13px]">
                      <b>{viaText(r, name)}</b>: {r.decision === 'accepted' ? 'accepted' : r.decision === 'disputed' ? 'disputed' : 'asked for a correction'}
                      {r.note ? ` (“${r.note}”)` : ''}
                      {r.suggestedSharePaise !== null ? `, suggesting ${formatPaise(r.suggestedSharePaise)}` : ''} · {when(r.at)}
                    </li>
                  )
                })}
              </ol>
            </div>
          )}
          {version.status !== 'pending' && version.status !== 'disputed' && version.decidedAt && (
            <p className="m-0 text-[13px] text-mute">
              {version.status === 'approved' ? 'Approved' : version.status === 'withdrawn' ? 'Withdrawn' : 'Replaced'} on {when(version.decidedAt)}
              {version.status !== 'approved' && version.decidedByName ? ` by ${version.decidedByName}` : ''}
            </p>
          )}
          {(version.status === 'pending' || version.status === 'disputed') && (
            <p className="m-0 text-[13px] text-mute">
              Waiting for {lines.filter((l) => l.state === 'waiting').map((l) => nameOf(l.memberId)).join(', ') || 'a correction'}.
            </p>
          )}
        </div>
      </details>
    </li>
  )
}

/**
 * Correcting an expense (/app/groups/:groupId/expenses/:expenseId/edit), whoever added it only: the
 * form it was entered with (the expense form, or for a receipt the split of its bill), filled with
 * its latest version. Saving makes a new version that everyone in it answers afresh.
 */
export function ExpenseEditPage() {
  const { expenseId = '' } = useParams()
  const { group } = useGroupContext()
  const { user } = useAuth()
  const details = useExpenseDetails(expenseId)
  usePageTitle('Correct an expense')
  const found = details.status === 'ready' && details.data && details.data.group.id === group.id ? details.data : null
  const latest = found?.versions[0]
  const back = (
    <Link to={found ? `/app/groups/${group.id}/expenses/${expenseId}` : `/app/groups/${group.id}/ledger`} className={backLink}>
      <ArrowLeftIcon className="size-4" /> {latest?.expense.title ?? `${group.name} ledger`}
    </Link>
  )
  const heading = <PageHeader kicker={`${group.emoji ?? '👯'} ${group.name}`} title="Correct an expense" />

  if (details.status === 'error') {
    return (
      <>
        {back}
        {heading}
        <SectionError message={details.message} onRetry={details.retry} />
      </>
    )
  }
  if (details.status !== 'ready') {
    return (
      <>
        {back}
        {heading}
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Loading the expense
          </span>
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      </>
    )
  }
  if (!found || !latest) {
    return (
      <>
        {back}
        {heading}
        <SectionCard id="expense-missing" title="No such expense">
          <EmptyState emoji="🧾" title="We couldn't find that expense">
            It may be in another group, or you may no longer be in its group.
          </EmptyState>
        </SectionCard>
      </>
    )
  }
  const blocked =
    found.expense.createdBy !== user?.id
      ? `Only ${found.expense.createdByName ?? 'whoever added it'} can correct “${latest.expense.title}”. If something is wrong, dispute it or ask for a correction.`
      : group.status === 'archived'
        ? 'This group is archived. Restore it before correcting its expenses.'
        : found.myMemberId === null
          ? "You're no longer in this group, so you can't correct its expenses."
          : null
  if (blocked) {
    return (
      <>
        {back}
        {heading}
        <Notice tone="info">{blocked}</Notice>
        <Link to={`/app/groups/${group.id}/expenses/${expenseId}`} className={plainLink}>
          Back to the expense
        </Link>
      </>
    )
  }

  // The latest version, with the expense's own status (an approved one stays approved meanwhile).
  const correction = { group, expense: { ...latest.expense, status: found.expense.status }, baseVersion: latest.version }
  if (latest.expense.splitType === 'RECEIPT') {
    const receipt = receiptFromExpense(latest.expense)
    return (
      <>
        {back}
        <PageHeader kicker={`${group.emoji ?? '👯'} ${group.name}`} title="Correct an expense">
          <p className="m-0 mt-2 text-sm text-mute">
            The bill stays as it is: change who was there, who had what, or how fees are divided. Your correction becomes version {latest.version + 1}, and
            everyone in it is asked again.
          </p>
        </PageHeader>
        {/* A newer version (someone else's correction) starts the form again. */}
        <SplitComposer key={latest.version} receipt={receipt} groups={[group]} allGroups={[group]} onReceiptChanged={() => details.refresh()} correction={correction} />
      </>
    )
  }
  return <ExpenseComposer key={latest.version} groups={[group]} correction={correction} />
}
