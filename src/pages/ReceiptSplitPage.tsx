import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { CategoryPicker, FieldError, inputClass, labelClass, PersonChip } from '../components/expenses/fields'
import { ArrowLeftIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { receiptPath, RECEIPTS_PATH } from '../components/receipts/ReceiptParts'
import { ChargeList, SplitItemRow, SplitPreview } from '../components/receipts/SplitParts'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice, cx } from '../components/ui'
import { groupDetailSource, myGroupsSource, type GroupDetail } from '../data/groups'
import { receiptSource } from '../data/receipts'
import { remote, useSource, type Source } from '../data/source'
import { EARLIEST_EXPENSE_DATE, EXPENSE_CATEGORIES, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, expenseMembers, localDateInput, type ExpenseMember } from '../lib/expenses'
import { correctReceiptSplit, splitDraftFromExpense, toReviseSplitRequest, VERSION_STATUS_LABELS } from '../lib/approvals'
import { GroupActionError, type Group } from '../lib/groups'
import type { LedgerExpense } from '../lib/ledger'
import { formatLedgerDate } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import type { Receipt } from '../lib/receipts'
import {
  cannotSplit,
  draftForGroup,
  evaluateSplit,
  newSplitDraft,
  setFeeDistribution,
  setItemSharing,
  setItemWeight,
  shareRestEqually,
  splitReceipt,
  toggleItemEveryone,
  toggleItemPerson,
  toggleParticipant,
  toSplitReceiptRequest,
  type SplitDraft,
} from '../lib/receiptSplit'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'
const plainLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft'

/** A group's members, tagged with the group they belong to. */
type MembersFor = { groupId: string | null; detail: GroupDetail }

function membersSource(groupId: string): Source<MembersFor> {
  const detail = groupDetailSource(groupId)
  if (detail.kind !== 'remote') throw new Error('Group details are always loaded from Supabase.')
  return remote(`receipt-split:members:${groupId}`, async (ctx) => ({ groupId, detail: await detail.load(ctx) }))
}

/** Nothing to load until a group is chosen. */
const NO_GROUP = remote<MembersFor>('receipt-split:members:none', async () => ({ groupId: null, detail: { found: false } }))
const NO_PEOPLE: ExpenseMember[] = []

/**
 * Split a confirmed receipt item by item (/app/receipts/:receiptId/split?group=<id>): who was there,
 * who had each item (one person, several equally, by quantity or by weight), how fees are divided,
 * and a live preview of everyone's part that adds up exactly to the bill's total. Saved as an
 * expense in the group; the split-receipt Edge Function divides the stored receipt again with the
 * same bill splitter before saving it.
 */
export function ReceiptSplitPage() {
  const { receiptId = '' } = useParams()
  const source = useMemo(() => receiptSource(receiptId), [receiptId])
  const loaded = useSource(source)
  const groups = useSource(myGroupsSource)
  const receipt = loaded.status === 'ready' ? loaded.data : undefined
  // Why the receipt was loaded again while splitting it (it changed, or was split, elsewhere).
  const [changed, setChanged] = useState<string | null>(null)
  usePageTitle(receipt?.bill.merchant ? `Split ${receipt.bill.merchant}` : 'Split a receipt')

  const header = (
    <>
      <Link to={receiptPath(receiptId)} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Receipt
      </Link>
      <PageHeader kicker={receipt?.bill.merchant ?? 'Receipt'} title="Split by item">
        {receipt?.bill.date && <p className="m-0 mt-2 text-sm text-mute">Bill of {formatLedgerDate(receipt.bill.date)}</p>}
      </PageHeader>
    </>
  )

  if (loaded.status === 'error' || groups.status === 'error') {
    return (
      <>
        {header}
        {loaded.status === 'error' ? <SectionError message={loaded.message} onRetry={loaded.retry} /> : groups.status === 'error' && <SectionError message={groups.message} onRetry={groups.retry} />}
      </>
    )
  }
  if (loaded.status !== 'ready' || groups.status !== 'ready') {
    return (
      <>
        {header}
        <SplitSkeleton />
      </>
    )
  }
  if (receipt === null || receipt === undefined) {
    return (
      <>
        <Link to={RECEIPTS_PATH} className={backLink}>
          <ArrowLeftIcon className="size-4" /> Receipts
        </Link>
        <PageHeader kicker="Receipt" title="Split by item" />
        <SectionCard id="split-missing" title="No such receipt">
          <EmptyState emoji="🧾" title="We couldn't find that receipt">
            It may have been deleted. Only your own receipts can be split.
          </EmptyState>
        </SectionCard>
      </>
    )
  }

  const blocked = cannotSplit(receipt)
  if (blocked) {
    const split = receipt.expense
    return (
      <>
        {header}
        <SectionCard id="split-blocked" title={split ? 'Already split' : 'Not ready to split'}>
          <div className="grid gap-3">
            <Notice tone="info">
              {split?.title && split.groupName ? `This receipt has already been split into “${split.title}” in ${split.groupName}.` : blocked}
            </Notice>
            <div className="flex flex-wrap gap-2">
              {split?.groupId && (
                <Link to={`/app/groups/${encodeURIComponent(split.groupId)}`} className={plainLink}>
                  Open the group
                </Link>
              )}
              <Link to={receiptPath(receipt.id)} className={plainLink}>
                Back to the receipt
              </Link>
            </div>
          </div>
        </SectionCard>
      </>
    )
  }

  const active = groups.data.filter((g) => g.status === 'active')
  if (active.length === 0) {
    return (
      <>
        {header}
        <SectionCard id="split-no-groups" title="Bills are split in groups">
          <EmptyState
            emoji="👯"
            title={groups.data.length ? 'All your groups are archived' : 'Start a group first'}
            action={
              <Link to={NAV.groups.to} className={plainLink}>
                Go to groups
              </Link>
            }
          >
            The split is saved as an expense in a group, so everyone sees what they owe. Create a group (or restore one), then come back to this receipt.
          </EmptyState>
        </SectionCard>
      </>
    )
  }

  return (
    <>
      {header}
      {changed && (
        <Notice className="mb-[18px]">
          {changed}
        </Notice>
      )}
      {/* New item ids (the receipt was saved again): a fresh split of the receipt as it is now. */}
      <SplitComposer
        key={receipt.itemIds.join()}
        receipt={receipt}
        groups={active}
        allGroups={groups.data}
        onReceiptChanged={(message) => {
          setChanged(message)
          loaded.refresh()
        }}
      />
    </>
  )
}

/** Correcting an expense split from a receipt (Phase 8): its group, and the version it's corrected from. */
export type SplitCorrection = { group: Group; expense: LedgerExpense; baseVersion: number }

/** The split form; with `correction`, the receipt is the expense's own bill (see receiptFromExpense). */
export function SplitComposer({
  receipt,
  groups,
  allGroups,
  onReceiptChanged,
  correction,
}: {
  receipt: Receipt
  groups: Group[]
  allGroups: Group[]
  onReceiptChanged: (message: string) => void
  correction?: SplitCorrection
}) {
  const { client, user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const requested = correction ? null : params.get('group')
  const requestedGroup = requested ? (allGroups.find((g) => g.id === requested) ?? null) : null
  // With only one group there's nothing to choose.
  const group = correction
    ? correction.group
    : requestedGroup?.status === 'active'
      ? requestedGroup
      : !requested && groups.length === 1
        ? groups[0]!
        : null
  const groupId = group?.id ?? null

  const source = useMemo(() => (groupId ? membersSource(groupId) : NO_GROUP), [groupId])
  const detail = useSource(source)
  const current = detail.status === 'ready' && groupId && detail.data.groupId === groupId ? detail.data.detail : null
  const loaded = current?.found ? current : null
  const members = useMemo(() => (loaded ? expenseMembers(loaded.members) : null), [loaded])
  const people = members ?? NO_PEOPLE
  const order = useMemo(() => people.map((p) => p.memberId), [people])
  const meId = people.find((p) => p.userId && p.userId === user?.id)?.memberId ?? null

  const [draft, setDraft] = useState<SplitDraft>(() => (correction ? splitDraftFromExpense(correction.expense, receipt) : newSplitDraft(receipt)))
  // A correction starts from the split as it is, not from everyone in the group.
  const [membersFor, setMembersFor] = useState<string | null>(correction ? correction.group.id : null)
  const [changeNote, setChangeNote] = useState('')
  if (members && groupId && membersFor !== groupId) {
    // A newly chosen group: you paid, everyone was there, nobody has had anything yet.
    setMembersFor(groupId)
    setDraft((d) => draftForGroup(d, members, user?.id ?? null))
  }

  const evaluation = useMemo(() => evaluateSplit(draft, receipt, people), [draft, receipt, people])
  const there = people.filter((p) => draft.participants.includes(p.memberId))
  const payer = people.find((p) => p.memberId === draft.paidBy) ?? null

  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const inFlight = useRef(false)
  // One request id per distinct split: retrying the same one can never save it twice.
  const lastAttempt = useRef<{ key: string; requestId: string } | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const [focusInvalid, setFocusInvalid] = useState(0)
  useEffect(() => {
    if (focusInvalid) formRef.current?.querySelector<HTMLElement>('[data-invalid]')?.focus()
  }, [focusInvalid])

  const ids = {
    group: useId(),
    groupError: useId(),
    title: useId(),
    titleError: useId(),
    date: useId(),
    dateError: useId(),
    paidBy: useId(),
    paidByError: useId(),
    note: useId(),
    noteHint: useId(),
    who: useId(),
    whoHint: useId(),
    whoError: useId(),
    itemsError: useId(),
    change: useId(),
  }
  const errors = attempted ? evaluation.errors : {}
  const itemErrors = attempted ? evaluation.itemErrors : {}
  const groupError = attempted && !group ? 'Choose a group.' : null
  const today = localDateInput()
  const busy = saving || !members

  const update = (patch: Partial<SplitDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const { bill } = receipt
  const itemsPaise = bill.items.reduce((sum, i) => sum + (i.line_total_minor ?? 0), 0)
  const left = evaluation.result.summary.unassignedItemIds

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (inFlight.current) return
    if (!group || !members || !evaluation.ok) {
      setAttempted(true)
      setFormError(null)
      setFocusInvalid((n) => n + 1)
      return
    }
    const split = toSplitReceiptRequest(receipt.id, group.id, '', draft, evaluation)
    const key = JSON.stringify(split)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    const request = { ...split, requestId: lastAttempt.current.requestId }
    inFlight.current = true
    setSaving(true)
    setFormError(null)
    try {
      if (correction) {
        const done = await correctReceiptSplit(
          client,
          toReviseSplitRequest(request, { expenseId: correction.expense.id, baseVersion: correction.baseVersion, changeNote: changeNote.trim() || null }),
        )
        toast.show(
          done.status === 'approved'
            ? `${request.title}: version ${done.version} is approved`
            : `${request.title}: version ${done.version} sent. ${VERSION_STATUS_LABELS[done.status]}.`,
        )
        navigate(`/app/groups/${group.id}/expenses/${correction.expense.id}`)
        return
      }
      await splitReceipt(client, request)
      toast.show(`${EXPENSE_CATEGORIES[request.category].emoji} ${request.title} added to ${group.name}`)
      navigate(`/app/groups/${group.id}`)
    } catch (err) {
      const message = err instanceof Error ? err.message : "We couldn't save the expense. Please try again."
      // The receipt changed, or was split, somewhere else: show it as it is now.
      if (err instanceof GroupActionError && err.code === 'PKY28') onReceiptChanged(message)
      else setFormError(message)
      // Someone left or was removed meanwhile: show the group as it is now.
      if (err instanceof GroupActionError && err.code === 'PKY14') detail.refresh()
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  return (
    <>
      {requested && !group && (
        <Notice tone="info" className="mb-[18px]">
          {requestedGroup
            ? `${requestedGroup.name} is archived, so expenses can't be added to it. Choose another group.`
            : "We couldn't find that group. It may have been deleted, or you're no longer a member. Choose one of your groups."}
        </Notice>
      )}
      {evaluation.errors.bill && (
        <Notice tone="info" className="mb-[18px]">
          {evaluation.errors.bill}
        </Notice>
      )}

      <form
        ref={formRef}
        onSubmit={submit}
        noValidate
        aria-busy={saving || undefined}
        aria-label={correction ? 'Correct the split' : 'Split the receipt'}
        className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]"
      >
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="split-details" title="The expense">
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <label htmlFor={ids.group} className={labelClass}>
                  Group
                </label>
                <select
                  id={ids.group}
                  value={group?.id ?? ''}
                  onChange={(e) => {
                    setParams({ group: e.target.value }, { replace: true })
                    setFormError(null)
                  }}
                  disabled={saving || !!correction}
                  aria-invalid={!!groupError || undefined}
                  aria-describedby={groupError ? ids.groupError : undefined}
                  data-invalid={groupError ? '' : undefined}
                  className={inputClass}
                >
                  {!group && (
                    <option value="" disabled>
                      Choose a group
                    </option>
                  )}
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.emoji ? `${g.emoji} ` : ''}
                      {g.name}
                    </option>
                  ))}
                </select>
                <FieldError id={ids.groupError}>{groupError}</FieldError>
              </div>

              <div className="grid gap-1.5">
                <label htmlFor={ids.title} className={labelClass}>
                  What was it for?
                </label>
                <input
                  id={ids.title}
                  value={draft.title}
                  onChange={(e) => update({ title: e.target.value })}
                  maxLength={EXPENSE_TITLE_MAX}
                  autoComplete="off"
                  disabled={saving}
                  aria-invalid={!!errors.title || undefined}
                  aria-describedby={errors.title ? ids.titleError : undefined}
                  data-invalid={errors.title ? '' : undefined}
                  className={inputClass}
                />
                <FieldError id={ids.titleError}>{errors.title}</FieldError>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <label htmlFor={ids.date} className={labelClass}>
                    Date
                  </label>
                  <input
                    id={ids.date}
                    type="date"
                    value={draft.date}
                    min={EARLIEST_EXPENSE_DATE}
                    max={today}
                    onChange={(e) => update({ date: e.target.value })}
                    disabled={saving}
                    aria-invalid={!!errors.date || undefined}
                    aria-describedby={errors.date ? ids.dateError : undefined}
                    data-invalid={errors.date ? '' : undefined}
                    className={inputClass}
                  />
                  <FieldError id={ids.dateError}>{errors.date}</FieldError>
                </div>
                <div className="grid content-start gap-1.5">
                  <label htmlFor={ids.paidBy} className={labelClass}>
                    Paid by
                  </label>
                  <select
                    id={ids.paidBy}
                    value={draft.paidBy && people.some((p) => p.memberId === draft.paidBy) ? draft.paidBy : ''}
                    onChange={(e) => update({ paidBy: e.target.value || null })}
                    disabled={busy}
                    aria-invalid={!!errors.paidBy || undefined}
                    aria-describedby={errors.paidBy ? ids.paidByError : undefined}
                    data-invalid={errors.paidBy ? '' : undefined}
                    className={inputClass}
                  >
                    <option value="" disabled>
                      {members ? 'Choose who paid' : group ? 'Loading members…' : 'Choose a group first'}
                    </option>
                    {people.map((p) => (
                      <option key={p.memberId} value={p.memberId}>
                        {p.memberId === meId ? `You (${p.name})` : p.invited ? `${p.name} (invited)` : p.name}
                      </option>
                    ))}
                  </select>
                  <FieldError id={ids.paidByError}>{errors.paidBy}</FieldError>
                </div>
              </div>

              <CategoryPicker value={draft.category} onChange={(category) => update({ category })} disabled={saving} name="split-category" />

              <div className="grid gap-1.5">
                <label htmlFor={ids.note} className="flex items-baseline justify-between gap-2">
                  <span className={labelClass}>
                    Note <span className="font-semibold text-mute">(optional)</span>
                  </span>
                  <small id={ids.noteHint} className="text-[13px] font-semibold text-mute">
                    {draft.note.length}/{EXPENSE_NOTE_MAX}
                  </small>
                </label>
                <textarea
                  id={ids.note}
                  value={draft.note}
                  onChange={(e) => update({ note: e.target.value })}
                  maxLength={EXPENSE_NOTE_MAX}
                  rows={2}
                  placeholder="Anything the group should know"
                  disabled={saving}
                  aria-describedby={ids.noteHint}
                  aria-invalid={!!errors.note || undefined}
                  data-invalid={errors.note ? '' : undefined}
                  className={cx(inputClass, 'resize-y py-2.5 leading-snug')}
                />
                <FieldError>{errors.note}</FieldError>
              </div>
            </div>
          </SectionCard>

          <SectionCard id="split-who" title="Who was there?">
            {detail.status === 'error' && <SectionError message={detail.message} onRetry={detail.retry} />}
            {!group ? (
              <p className="m-0 text-sm text-mute">Choose a group first.</p>
            ) : !members ? (
              detail.status !== 'error' && <Skeleton className="h-10 w-2/3" />
            ) : (
              <div
                role="group"
                aria-labelledby="split-who-title"
                aria-describedby={[ids.whoHint, errors.participants ? ids.whoError : ''].filter(Boolean).join(' ')}
                tabIndex={errors.participants ? -1 : undefined}
                data-invalid={errors.participants ? '' : undefined}
                className="grid gap-2.5 outline-none"
              >
                <p id={ids.whoHint} className="m-0 text-sm text-mute">
                  Only the people picked share this bill. Anyone else owes nothing for it.
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {people.map((p) => (
                    <PersonChip
                      key={p.memberId}
                      person={p}
                      meId={meId}
                      pressed={draft.participants.includes(p.memberId)}
                      onToggle={() => setDraft((d) => toggleParticipant(d, p.memberId, order))}
                      disabled={saving}
                    />
                  ))}
                </div>
                <FieldError id={ids.whoError}>{errors.participants}</FieldError>
              </div>
            )}
          </SectionCard>

          <SectionCard
            id="split-items"
            title="Who had what?"
            subtitle={`${bill.items.length} ${bill.items.length === 1 ? 'item' : 'items'} · ${formatPaise(itemsPaise)}`}
            action={
              left.length > 0 &&
              there.length > 0 && (
                <Button onClick={() => setDraft((d) => shareRestEqually(d, left))} disabled={saving}>
                  Share the rest with everyone
                </Button>
              )
            }
          >
            {there.length === 0 ? (
              <p className="m-0 text-sm text-mute">{members ? 'Pick who was there, then give out the items.' : 'Choose a group first.'}</p>
            ) : (
              <ol className="m-0 grid list-none gap-2.5 p-0" aria-describedby={errors.items ? ids.itemsError : undefined}>
                {bill.items.map((item, i) => {
                  const itemId = receipt.itemIds[i] ?? `item-${i}`
                  return (
                    <SplitItemRow
                      key={itemId}
                      index={i}
                      itemId={itemId}
                      name={item.name}
                      quantity={item.quantity}
                      amountPaise={item.line_total_minor ?? 0}
                      draft={draft.items[itemId]}
                      people={there}
                      meId={meId}
                      error={itemErrors[itemId] ?? null}
                      disabled={saving}
                      onToggle={(memberId) => setDraft((d) => toggleItemPerson(d, itemId, memberId, item.quantity))}
                      onEveryone={() => setDraft((d) => toggleItemEveryone(d, itemId))}
                      onSharing={(sharing) => setDraft((d) => setItemSharing(d, itemId, sharing, item.quantity))}
                      onWeight={(memberId, text) => setDraft((d) => setItemWeight(d, itemId, memberId, text))}
                    />
                  )
                })}
              </ol>
            )}
            <div className="mt-2.5">
              <FieldError id={ids.itemsError}>{errors.items}</FieldError>
            </div>
          </SectionCard>

          <SectionCard id="split-charges" title="Taxes, charges and discounts">
            <ChargeList
              receipt={receipt}
              equalFees={draft.equalFees}
              disabled={saving}
              onDistribution={(chargeId, equal) => setDraft((d) => setFeeDistribution(d, chargeId, equal ? 'equal' : 'proportional'))}
            />
          </SectionCard>
        </div>

        <div className="lg:sticky lg:top-4">
          <SplitPreview
            receipt={receipt}
            evaluation={evaluation}
            people={there}
            payer={payer}
            meId={meId}
            title={draft.title}
            showIssues={attempted}
            footer={
              <>
                {correction && (
                  <div className="mb-3 grid gap-1.5">
                    <label htmlFor={ids.change} className={labelClass}>
                      What changed? <span className="font-semibold text-mute">(optional)</span>
                    </label>
                    <textarea
                      id={ids.change}
                      value={changeNote}
                      onChange={(e) => setChangeNote(e.target.value)}
                      maxLength={EXPENSE_NOTE_MAX}
                      rows={2}
                      placeholder="Gave the lassi to Priya"
                      disabled={saving}
                      className={cx(inputClass, 'resize-y py-2.5 leading-snug')}
                    />
                  </div>
                )}
                {formError && <Notice>{formError}</Notice>}
                <Button type="submit" variant="pink" wide loading={saving} disabled={!members && !!group}>
                  {saving ? 'Saving…' : correction ? 'Send correction' : group ? `Add to ${group.name}` : 'Add to the group'}
                </Button>
              </>
            }
          />
        </div>
      </form>
    </>
  )
}

function SplitSkeleton() {
  return (
    <div aria-busy="true" className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_380px]">
      <span role="status" className="sr-only">
        Loading the receipt
      </span>
      <div className="grid gap-[18px]">
        <Skeleton className="h-80 rounded-2xl" />
        <Skeleton className="h-72 rounded-2xl" />
      </div>
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  )
}
