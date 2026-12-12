import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useAuth } from '../auth/context'
import { Breakdown } from '../components/expenses/Breakdown'
import { FieldError, inputClass, labelClass, MoneyInput, PersonChip } from '../components/expenses/fields'
import { ItemEditor } from '../components/expenses/ItemEditor'
import { SplitValuesEditor } from '../components/expenses/SplitValuesEditor'
import { useCreateGroup } from '../components/groups/CreateGroup'
import { ArrowLeftIcon, PlusIcon } from '../components/icons'
import { INBOX_PATH, TransactionSummary } from '../components/inbox/InboxParts'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice, cx } from '../components/ui'
import { groupDetailSource, myGroupsSource, type GroupDetail } from '../data/groups'
import { inboxChanged, inboxTransactionSource } from '../data/inbox'
import { remote, useSource, type Source } from '../data/source'
import {
  createGroupExpense,
  draftForMembers,
  EARLIEST_EXPENSE_DATE,
  evaluateDraft,
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_KEYS,
  EXPENSE_ITEMS_MAX,
  EXPENSE_NOTE_MAX,
  EXPENSE_TITLE_MAX,
  expenseMembers,
  isValueSplit,
  localDateInput,
  newExpenseDraft,
  newItemDraft,
  PERSON_SPLIT_TYPES,
  setValueText,
  SPLIT_TYPES,
  toCreateExpenseRequest,
  type ExpenseDraft,
  type ExpenseMember,
  type ItemDraft,
  type PersonSplitType,
  type SplitType,
} from '../lib/expenses'
import { correctGroupExpense, draftFromExpense, VERSION_STATUS_LABELS } from '../lib/approvals'
import { GroupActionError, type Group } from '../lib/groups'
import { cannotClassify, groupDraftFromTransaction, linkInboxTransaction, type InboxTransaction } from '../lib/inbox'
import { formatLedgerDate } from '../lib/ledger'
import type { LedgerExpense } from '../lib/ledger'
import { formatPaise } from '../lib/money'
import { usePageTitle } from '../lib/usePageTitle'

/** A group's members, tagged with the group they belong to. */
type MembersFor = { groupId: string | null; detail: GroupDetail }

function membersSource(groupId: string): Source<MembersFor> {
  const detail = groupDetailSource(groupId)
  if (detail.kind !== 'remote') throw new Error('Group details are always loaded from Supabase.')
  return remote(`expenses:members:${groupId}`, async (ctx) => ({ groupId, detail: await detail.load(ctx) }))
}

/** Nothing to load until a group is chosen. */
const NO_GROUP = remote<MembersFor>('expenses:members:none', async () => ({ groupId: null, detail: { found: false } }))
const NO_PEOPLE: ExpenseMember[] = []

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'

/** The two tabs: the whole amount between people (equally, exact amounts, percentages, shares), or Dutch. */
type Tab = 'SPLIT' | 'DUTCH'
const TABS: [Tab, string, string][] = [
  ['SPLIT', 'Split', 'Between people'],
  ['DUTCH', 'Dutch', 'Item by item'],
]
const tabOf = (splitType: SplitType): Tab => (splitType === 'DUTCH' ? 'DUTCH' : 'SPLIT')

const NO_TRANSACTION: Source<InboxTransaction | null> = remote('inbox:transaction:none', async () => null)

/**
 * Add an expense to a group (/app/expenses/new?group=<id>): what it was, how much, who paid, and
 * how it's split: between people (equally, by exact amounts, by percentage or by shares) or item by
 * item (Dutch), with a live breakdown of every share. The preview comes from the expense splitting engine; the create-group-expense Edge Function
 * runs the same engine again on the server and stores the expense in one go. With
 * ?transaction=<id> it starts from a payment in your inbox (its amount, date and payee), which is
 * marked Group once the expense is saved.
 */
export function AddExpensePage() {
  usePageTitle('Add expense')
  const groups = useSource(myGroupsSource)
  const [params] = useSearchParams()
  const transactionId = params.get('transaction')
  const transactionLoad = useMemo(() => (transactionId ? inboxTransactionSource(transactionId) : NO_TRANSACTION), [transactionId])
  const transaction = useSource(transactionLoad)
  const fromInbox = transactionId ? transaction : null

  if (groups.status === 'ready' && (!fromInbox || fromInbox.status === 'ready')) {
    if (!groups.data.some((g) => g.status === 'active')) return <NoGroups hasArchived={groups.data.length > 0} />
    const t = fromInbox?.status === 'ready' ? fromInbox.data : null
    const problem = t ? cannotClassify(t) : null
    return (
      <>
        {fromInbox && !t && <Notice tone="info">We couldn't find that transaction in your inbox. You can still add the expense.</Notice>}
        {t && problem && <Notice tone="info">{problem} You can still add an expense, but it won't be linked to the transaction.</Notice>}
        <ExpenseComposer groups={groups.data} transaction={t && !problem ? t : null} />
      </>
    )
  }
  const failed = groups.status === 'error' ? groups : fromInbox?.status === 'error' ? fromInbox : null
  return (
    <>
      <Link to={transactionId ? INBOX_PATH : NAV.groups.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> {transactionId ? 'Inbox' : 'All groups'}
      </Link>
      <PageHeader kicker="Groups" title="Add an expense" />
      {failed ? <SectionError message={failed.message} onRetry={failed.retry} /> : <ComposerSkeleton />}
    </>
  )
}

/** Correcting an expense (Phase 8): its group, and the version it's corrected from. */
export type ExpenseCorrection = { group: Group; expense: LedgerExpense; baseVersion: number }

/**
 * The expense form; with `correction`, the expense's latest version to correct (a new version,
 * answered afresh); with `transaction`, a payment from your inbox to start from and mark Group.
 */
export function ExpenseComposer({
  groups,
  correction,
  transaction = null,
}: {
  groups: Group[]
  correction?: ExpenseCorrection
  transaction?: InboxTransaction | null
}) {
  const { client, user } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const active = groups.filter((g) => g.status === 'active')
  const requested = correction ? null : params.get('group')
  const requestedGroup = requested ? (groups.find((g) => g.id === requested) ?? null) : null
  // With only one group there's nothing to choose.
  const group = correction
    ? correction.group
    : requestedGroup?.status === 'active'
      ? requestedGroup
      : !requested && active.length === 1
        ? active[0]!
        : null
  const groupId = group?.id ?? null

  const source = useMemo(() => (groupId ? membersSource(groupId) : NO_GROUP), [groupId])
  const detail = useSource(source)
  // Only the chosen group's (just after switching, the previous group's are still loaded).
  const current = detail.status === 'ready' && groupId && detail.data.groupId === groupId ? detail.data.detail : null
  const loaded = current?.found ? current : null
  const members = useMemo(() => (loaded ? expenseMembers(loaded.members) : null), [loaded])
  const people = members ?? NO_PEOPLE
  const meId = people.find((p) => p.userId && p.userId === user?.id)?.memberId ?? null

  const [draft, setDraft] = useState<ExpenseDraft>(() =>
    correction ? draftFromExpense(correction.expense) : transaction ? groupDraftFromTransaction(transaction, newExpenseDraft()) : newExpenseDraft(),
  )
  // The expense saved for the inbox payment, if marking the payment then failed: trying again only marks it.
  const savedForTransaction = useRef<{ id: string; groupName: string } | null>(null)
  // A correction starts from the expense as it is, not from everyone in the group.
  const [membersFor, setMembersFor] = useState<string | null>(correction ? correction.group.id : null)
  const [changeNote, setChangeNote] = useState('')
  if (members && groupId && membersFor !== groupId) {
    // A newly chosen group: you paid, everyone's in. Adjusted while rendering, before it shows.
    setMembersFor(groupId)
    setDraft((d) => draftForMembers(d, members, user?.id ?? null))
  }

  const evaluation = useMemo(() => evaluateDraft(draft, people), [draft, people])
  const inSplit = people.filter((p) => evaluation.participants.includes(p.memberId))

  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const inFlight = useRef(false)
  // One request id per distinct expense: retrying the same one can never save it twice.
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
    amount: useId(),
    amountError: useId(),
    amountHint: useId(),
    date: useId(),
    dateError: useId(),
    paidBy: useId(),
    paidByError: useId(),
    note: useId(),
    noteHint: useId(),
    who: useId(),
    whoError: useId(),
    itemsError: useId(),
    methodHint: useId(),
    panel: useId(),
    change: useId(),
  }
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ SPLIT: null, DUTCH: null })
  // The Split tab's method, kept while Dutch is open so coming back restores it.
  const personMethod = useRef<PersonSplitType>('SPLIT')

  const errors = attempted ? evaluation.errors : { person: {}, item: {} as typeof evaluation.errors.item }
  const groupError = attempted && !group ? 'Choose a group.' : null
  const membersMissing = current !== null && !current.found
  const today = localDateInput()

  const update = (patch: Partial<ExpenseDraft>) => setDraft((d) => ({ ...d, ...patch }))
  const updateItem = (key: string, next: ItemDraft) => setDraft((d) => ({ ...d, items: d.items.map((i) => (i.key === key ? next : i)) }))

  function chooseMethod(splitType: SplitType) {
    if (splitType !== 'DUTCH') personMethod.current = splitType
    setDraft((d) => ({ ...d, splitType, items: splitType === 'DUTCH' && d.items.length === 0 ? [newItemDraft()] : d.items }))
  }

  function chooseTab(tab: Tab) {
    if (tab !== tabOf(draft.splitType)) chooseMethod(tab === 'DUTCH' ? 'DUTCH' : personMethod.current)
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    const other: Tab = tabOf(draft.splitType) === 'SPLIT' ? 'DUTCH' : 'SPLIT'
    const next = e.key === 'ArrowRight' || e.key === 'ArrowLeft' ? other : e.key === 'Home' ? 'SPLIT' : e.key === 'End' ? 'DUTCH' : null
    if (!next) return
    e.preventDefault()
    chooseTab(next)
    tabRefs.current[next]?.focus()
  }

  function toggleParticipant(memberId: string) {
    setDraft((d) => ({
      ...d,
      participants: d.participants.includes(memberId) ? d.participants.filter((m) => m !== memberId) : [...d.participants, memberId],
    }))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (inFlight.current) return
    if (!group || !members || !evaluation.ok) {
      setAttempted(true)
      setFormError(null)
      setFocusInvalid((n) => n + 1)
      return
    }
    const expense = toCreateExpenseRequest(group.id, '', draft, evaluation)
    const key = JSON.stringify(expense)
    if (lastAttempt.current?.key !== key) lastAttempt.current = { key, requestId: crypto.randomUUID() }
    const request = { ...expense, requestId: lastAttempt.current.requestId }
    inFlight.current = true
    setSaving(true)
    setFormError(null)
    try {
      if (correction) {
        const done = await correctGroupExpense(client, request, {
          expenseId: correction.expense.id,
          baseVersion: correction.baseVersion,
          changeNote: changeNote.trim() || null,
        })
        toast.show(
          done.status === 'approved'
            ? `${request.title}: version ${done.version} is approved`
            : `${request.title}: version ${done.version} sent. ${VERSION_STATUS_LABELS[done.status]}.`,
        )
        navigate(`/app/groups/${group.id}/expenses/${correction.expense.id}`)
        return
      }
      const saved = savedForTransaction.current
      const id = saved ? saved.id : await createGroupExpense(client, request)
      if (transaction) {
        savedForTransaction.current = { id, groupName: saved?.groupName ?? group.name }
        try {
          await linkInboxTransaction(client, transaction.id, 'group', id)
        } catch (err) {
          const why = err instanceof Error ? err.message : ''
          setFormError(`The expense was added to ${savedForTransaction.current.groupName}, but the payment couldn't be marked Group. ${why} Try again to mark it.`.replace(/\s+/g, ' '))
          return
        }
        inboxChanged()
      }
      const others = new Set([...request.participants, request.paidBy])
      if (meId) others.delete(meId)
      toast.show(
        `${EXPENSE_CATEGORIES[request.category].emoji} ${request.title} added to ${saved?.groupName ?? group.name}${transaction ? '. The payment is marked Group' : others.size > 0 ? '. Everyone in it is asked to approve it' : ''}`,
      )
      navigate(transaction ? INBOX_PATH : `/app/groups/${group.id}`)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save the expense. Please try again.")
      // Someone left or was removed meanwhile: show the group as it is now.
      if (err instanceof GroupActionError && err.code === 'PKY14') detail.refresh()
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  const back = correction
    ? { to: `/app/groups/${correction.group.id}/expenses/${correction.expense.id}`, label: correction.expense.title }
    : transaction
      ? { to: INBOX_PATH, label: 'Inbox' }
      : group
      ? { to: `/app/groups/${group.id}`, label: group.name }
      : { to: NAV.groups.to, label: 'All groups' }
  const dutch = draft.splitType === 'DUTCH'
  const tab = tabOf(draft.splitType)
  const valueMethod = isValueSplit(draft.splitType) ? draft.splitType : null
  const everyone = people.length > 0 && inSplit.length === people.length

  return (
    <>
      <Link to={back.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> {back.label}
      </Link>
      <PageHeader kicker={group ? `${group.emoji ?? '👯'} ${group.name}` : 'Groups'} title={correction ? 'Correct an expense' : 'Add an expense'}>
        {correction && (
          <p className="m-0 mt-2 text-sm text-mute">
            Correcting version {correction.baseVersion}. Your correction becomes version {correction.baseVersion + 1}, and everyone in it is asked again.
            {correction.expense.status === 'approved' ? ' Until they agree, the approved version stays in the balances.' : ''}
          </p>
        )}
      </PageHeader>

      {requested && !group && (
        <Notice tone="info">
          {requestedGroup
            ? `${requestedGroup.name} is archived, so expenses can't be added to it. Choose another group, or restore it from its group info first.`
            : "We couldn't find that group. It may have been deleted, or you're no longer a member. Choose one of your groups."}
        </Notice>
      )}

      {transaction && <FromTransaction transaction={transaction} />}

      <form
        ref={formRef}
        onSubmit={submit}
        noValidate
        aria-busy={saving || undefined}
        aria-label={correction ? 'Correct the expense' : 'New expense'}
        className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]"
      >
        <div className="grid min-w-0 gap-[18px]">
          <SectionCard id="expense-details" title="Details">
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <label htmlFor={ids.group} className={labelClass}>
                  Group
                </label>
                <select
                  id={ids.group}
                  value={group?.id ?? ''}
                  onChange={(e) => {
                    const next = new URLSearchParams(params)
                    next.set('group', e.target.value)
                    setParams(next, { replace: true })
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
                  {active.map((g) => (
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
                  placeholder="Dinner at Thalassa"
                  autoComplete="off"
                  enterKeyHint="next"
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
                  <label htmlFor={ids.amount} className={labelClass}>
                    Total amount
                  </label>
                  <MoneyInput
                    id={ids.amount}
                    value={draft.amount}
                    onChange={(e) => update({ amount: e.target.value })}
                    placeholder="0.00"
                    enterKeyHint="next"
                    disabled={saving}
                    aria-invalid={!!errors.amount || undefined}
                    aria-describedby={[dutch ? ids.amountHint : '', errors.amount ? ids.amountError : ''].filter(Boolean).join(' ') || undefined}
                    data-invalid={errors.amount ? '' : undefined}
                  />
                  {dutch && (
                    <p id={ids.amountHint} className="m-0 text-[13px] text-mute">
                      {evaluation.summary.itemsTotalPaise !== null
                        ? `The items come to ${formatPaise(evaluation.summary.itemsTotalPaise)}. They must add up to the total.`
                        : 'The items below must add up to this.'}
                    </p>
                  )}
                  <FieldError id={ids.amountError}>{errors.amount}</FieldError>
                </div>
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
              </div>

              <fieldset className="m-0 grid gap-1.5 border-0 p-0">
                <legend className={cx(labelClass, 'mb-1.5 p-0')}>Category</legend>
                <div className="flex flex-wrap gap-1.5">
                  {EXPENSE_CATEGORY_KEYS.map((key) => (
                    <label key={key} className="cursor-pointer">
                      <input
                        type="radio"
                        name="expense-category"
                        value={key}
                        checked={draft.category === key}
                        onChange={() => update({ category: key })}
                        disabled={saving}
                        className="peer sr-only"
                      />
                      <span
                        className={cx(
                          'inline-flex min-h-10 items-center gap-1.5 rounded-full border border-line bg-bg px-3 text-sm font-bold transition-colors hover:bg-chip',
                          'peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink',
                          'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-panel',
                        )}
                      >
                        <span aria-hidden="true">{EXPENSE_CATEGORIES[key].emoji}</span>
                        {EXPENSE_CATEGORIES[key].label}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-1.5">
                <label htmlFor={ids.paidBy} className={labelClass}>
                  Paid by
                </label>
                <select
                  id={ids.paidBy}
                  value={draft.paidBy && people.some((p) => p.memberId === draft.paidBy) ? draft.paidBy : ''}
                  onChange={(e) => update({ paidBy: e.target.value || null })}
                  disabled={saving || !members}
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

          <SectionCard id="expense-split" title="Split it">
            <div role="tablist" aria-label="How to split" className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-chip p-1">
              {TABS.map(([value, label, hint]) => {
                const selected = tab === value
                return (
                  <button
                    key={value}
                    ref={(el) => {
                      tabRefs.current[value] = el
                    }}
                    id={`${ids.panel}-${value}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={ids.panel}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => chooseTab(value)}
                    onKeyDown={onTabKey}
                    disabled={saving}
                    className={cx(
                      'grid min-h-12 rounded-lg px-2 py-1.5 text-center transition-colors',
                      selected ? 'bg-panel shadow-soft' : 'text-mute hover:text-ink',
                    )}
                  >
                    <span className="font-black">{label}</span>
                    <span className="text-[12px] font-semibold">{hint}</span>
                  </button>
                )
              })}
            </div>

            <div role="tabpanel" id={ids.panel} aria-labelledby={`${ids.panel}-${tab}`} className="grid gap-4">
              {detail.status === 'error' && <SectionError message={detail.message} onRetry={detail.retry} />}
              {membersMissing && (
                <Notice className="mb-0">You're no longer a member of this group, so you can't add expenses to it.</Notice>
              )}

              {!dutch && (
                <fieldset className="m-0 grid gap-1.5 border-0 p-0">
                  <legend className={cx(labelClass, 'mb-1.5 p-0')}>How?</legend>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-chip p-1 sm:grid-cols-4">
                    {PERSON_SPLIT_TYPES.map((value) => (
                      <label key={value} className="cursor-pointer">
                        <input
                          type="radio"
                          name="expense-split-method"
                          value={value}
                          checked={draft.splitType === value}
                          onChange={() => chooseMethod(value)}
                          disabled={saving}
                          aria-describedby={draft.splitType === value ? ids.methodHint : undefined}
                          className="peer sr-only"
                        />
                        <span
                          className={cx(
                            'grid min-h-10 place-items-center rounded-lg px-2 text-center text-sm font-extrabold text-mute transition-colors hover:text-ink',
                            'peer-checked:bg-panel peer-checked:text-ink peer-checked:shadow-soft',
                            'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-chip',
                          )}
                        >
                          {SPLIT_TYPES[value].label}
                        </span>
                      </label>
                    ))}
                  </div>
                  <p id={ids.methodHint} className="m-0 text-[13px] text-mute">
                    {SPLIT_TYPES[draft.splitType].hint}
                  </p>
                </fieldset>
              )}

              <div
                role="group"
                aria-labelledby={ids.who}
                aria-describedby={errors.participants ? ids.whoError : undefined}
                tabIndex={-1}
                data-invalid={errors.participants ? '' : undefined}
                className="grid gap-2 outline-none"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span id={ids.who} className={labelClass}>
                    Split between{' '}
                    {members && (
                      <span className="font-semibold text-mute">
                        ({inSplit.length} of {people.length})
                      </span>
                    )}
                  </span>
                  {people.length > 1 && (
                    <button
                      type="button"
                      onClick={() => update({ participants: everyone ? [] : people.map((p) => p.memberId) })}
                      disabled={saving}
                      className="min-h-9 rounded-lg px-2 text-sm font-extrabold text-mute underline-offset-2 hover:text-ink hover:underline"
                    >
                      {everyone ? 'Clear all' : 'Select all'}
                    </button>
                  )}
                </div>
                {members ? (
                  <>
                    <div className="flex flex-wrap gap-1.5">
                      {people.map((person) => (
                        <PersonChip
                          key={person.memberId}
                          person={person}
                          meId={meId}
                          pressed={evaluation.participants.includes(person.memberId)}
                          onToggle={() => toggleParticipant(person.memberId)}
                          disabled={saving}
                        />
                      ))}
                    </div>
                    <p className="m-0 text-[13px] text-mute">Tap someone to leave them out. Whoever paid doesn't have to be in the split.</p>
                  </>
                ) : group && detail.status === 'loading' ? (
                  <div className="flex flex-wrap gap-1.5" aria-hidden="true">
                    <Skeleton className="h-10 w-24 rounded-full" />
                    <Skeleton className="h-10 w-28 rounded-full" />
                    <Skeleton className="h-10 w-20 rounded-full" />
                  </div>
                ) : (
                  !group && <p className="m-0 text-sm text-mute">Choose a group to see its members.</p>
                )}
                <FieldError id={ids.whoError}>{errors.participants}</FieldError>
              </div>

              {valueMethod && members && (
                <SplitValuesEditor
                  method={valueMethod}
                  draft={draft}
                  evaluation={evaluation}
                  participants={inSplit}
                  meId={meId}
                  errors={errors}
                  onChange={(memberId, text) => setDraft((d) => setValueText(d, valueMethod, memberId, text))}
                  disabled={saving}
                />
              )}

              {dutch && (
                <div className="grid gap-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-base font-black">Items</h3>
                    <span className="text-sm font-bold text-mute">
                      {draft.items.length} {draft.items.length === 1 ? 'item' : 'items'}
                    </span>
                  </div>
                  <ol className="m-0 grid list-none gap-3 p-0">
                    {draft.items.map((item, index) => (
                      <ItemEditor
                        key={item.key}
                        item={item}
                        index={index}
                        participants={inSplit}
                        meId={meId}
                        preview={evaluation.items[item.key]}
                        errors={attempted ? errors.item[item.key] : undefined}
                        onChange={(next) => updateItem(item.key, next)}
                        onRemove={draft.items.length > 1 ? () => update({ items: draft.items.filter((i) => i.key !== item.key) }) : null}
                        disabled={saving}
                      />
                    ))}
                  </ol>
                  <Button
                    onClick={() => update({ items: [...draft.items, newItemDraft()] })}
                    disabled={saving || draft.items.length >= EXPENSE_ITEMS_MAX}
                    className="justify-self-start"
                  >
                    <PlusIcon className="size-4" /> Add item
                  </Button>
                  <FieldError id={ids.itemsError}>{errors.items}</FieldError>
                </div>
              )}
            </div>
          </SectionCard>
        </div>

        <div className="min-w-0 lg:sticky lg:top-4">
          <Breakdown
            draft={draft}
            evaluation={evaluation}
            members={people}
            meId={meId}
            showIssues={attempted}
            footer={
              <div className="grid gap-2">
                {correction && (
                  <div className="grid gap-1.5">
                    <label htmlFor={ids.change} className={labelClass}>
                      What changed? <span className="font-semibold text-mute">(optional)</span>
                    </label>
                    <textarea
                      id={ids.change}
                      value={changeNote}
                      onChange={(e) => setChangeNote(e.target.value)}
                      maxLength={EXPENSE_NOTE_MAX}
                      rows={2}
                      placeholder="Took Priya off the cab, as she asked"
                      disabled={saving}
                      className={cx(inputClass, 'resize-y py-2.5 leading-snug')}
                    />
                  </div>
                )}
                {formError && <Notice className="mb-0">{formError}</Notice>}
                <Button type="submit" variant="pink" wide loading={saving} disabled={membersMissing}>
                  {saving ? 'Saving…' : correction ? 'Send correction' : 'Save expense'}
                </Button>
                <Link
                  to={back.to}
                  className="inline-flex min-h-11 items-center justify-center rounded-xl font-bold text-mute hover:text-ink"
                >
                  Cancel
                </Link>
              </div>
            }
          />
        </div>
      </form>
    </>
  )
}

/**
 * The inbox payment the expense starts from, and group expenses you paid that may already be it:
 * linking to one of those instead means it isn't counted twice.
 */
function FromTransaction({ transaction }: { transaction: InboxTransaction }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const [linking, setLinking] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const recorded = transaction.recorded.filter((r) => r.kind === 'group')
  async function link(id: string, title: string) {
    if (linking) return
    setLinking(id)
    setError(null)
    try {
      await linkInboxTransaction(client, transaction.id, 'group', id)
      inboxChanged()
      toast.show(`The payment is linked to “${title}”`)
      navigate(INBOX_PATH)
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't link the payment. Please try again.")
      setLinking(null)
    }
  }
  return (
    <SectionCard id="expense-transaction" title="The payment" subtitle="From your inbox. Saving the expense marks it Group." className="mb-[18px] max-w-3xl">
      <TransactionSummary t={transaction} />
      {recorded.length > 0 && (
        <div className="mt-3 grid gap-2 rounded-xl bg-chip p-3 text-sm" data-testid="already-recorded">
          <p className="m-0 font-extrabold">You may have added this already:</p>
          <ul className="m-0 grid list-none gap-1.5 p-0">
            {recorded.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  “{r.title}” in {r.kind === 'group' ? r.groupName : ''}, {formatPaise(r.amountPaise)} on {formatLedgerDate(r.date)}
                </span>
                <Button variant="plain" className="min-h-9 px-2 underline underline-offset-2" loading={linking === r.id} disabled={!!linking} onClick={() => void link(r.id, r.title)}>
                  Link to it instead
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {error && <Notice className="mt-3 mb-0">{error}</Notice>}
    </SectionCard>
  )
}

function NoGroups({ hasArchived }: { hasArchived: boolean }) {
  const { openCreateGroup } = useCreateGroup()
  return (
    <>
      <Link to={NAV.groups.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> All groups
      </Link>
      <PageHeader kicker="Groups" title="Add an expense" />
      <SectionCard id="expense-no-groups" title="Expenses live in groups">
        <EmptyState
          emoji="👯"
          title={hasArchived ? 'All your groups are archived' : 'Start a group first'}
          action={
            <Button variant="pink" onClick={openCreateGroup} aria-haspopup="dialog">
              Create a group
            </Button>
          }
        >
          {hasArchived
            ? 'Restore one from its group info, or create a new group, to add an expense.'
            : 'Create a group for a trip, a flat or a dinner, then add what you spend together.'}
        </EmptyState>
      </SectionCard>
    </>
  )
}

function ComposerSkeleton() {
  return (
    <div aria-busy="true" className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_360px]">
      <span role="status" className="sr-only">
        Loading your groups
      </span>
      <div className="grid gap-[18px]">
        <Skeleton className="h-96 rounded-2xl" />
        <Skeleton className="h-56 rounded-2xl" />
      </div>
      <Skeleton className="h-72 rounded-2xl" />
    </div>
  )
}
