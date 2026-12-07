import { describeGroupError, GroupActionError, normalizeMessage, type GroupActivity, type GroupMember } from './groups'
import { formatPaise, parseRupees } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Group expenses: categories, the two split methods, validation of the Add Expense form, and the
 * Supabase call that saves an expense.
 *
 * The database is the authority (supabase/migrations/…_group_expenses.sql): it validates
 * everything again and computes the shares itself. The allocation here follows exactly the same
 * rules, so the live preview shows what will be saved, paisa for paisa:
 *
 *   SPLIT  total ÷ participants. Leftover paise go one each to the first people in the split.
 *   DUTCH  each item is shared by the people who had it: equally, or by the units each person had
 *          (unit price × units). For items shared equally, an item's leftover paise go to whoever
 *          has received the fewest leftover paise so far in this expense, then in split order.
 *
 * All amounts are integer paise. Nothing is computed in floating point.
 * ---------------------------------------------------------------------------------------------- */

export type SplitType = 'SPLIT' | 'DUTCH'
/** How a Dutch item is shared: equally between the people who had it, or by their units. */
export type ItemSplit = 'equal' | 'units'

export const EXPENSE_CATEGORIES = {
  food: { label: 'Food', emoji: '🍜' },
  groceries: { label: 'Groceries', emoji: '🛒' },
  travel: { label: 'Travel', emoji: '🛺' },
  stay: { label: 'Stay', emoji: '🏠' },
  fun: { label: 'Fun', emoji: '🎉' },
  shopping: { label: 'Shopping', emoji: '🛍️' },
  bills: { label: 'Bills', emoji: '💡' },
  other: { label: 'Other', emoji: '🪙' },
} as const

export type ExpenseCategory = keyof typeof EXPENSE_CATEGORIES
export const EXPENSE_CATEGORY_KEYS = Object.keys(EXPENSE_CATEGORIES) as ExpenseCategory[]

export const EXPENSE_TITLE_MAX = 60
export const EXPENSE_NOTE_MAX = 500
export const ITEM_NAME_MAX = 60
export const ITEM_QUANTITY_MAX = 999
export const EXPENSE_ITEMS_MAX = 100
/** ₹10 crore. */
export const EXPENSE_MAX_PAISE = 10_000_000_000
export const EARLIEST_EXPENSE_DATE = '2000-01-01'

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** Collapses whitespace and trims, like the database does for titles and item names. */
export function normalizeLine(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Characters as the database counts them (code points, not UTF-16 units). */
const length = (text: string) => [...text].length

/* ---------- Who can be in an expense ---------- */

/** A member who can pay or take part: in the group now, or invited by phone and not joined yet. */
export type ExpenseMember = {
  memberId: string
  userId: string | null
  name: string
  avatarEmoji: string | null
  avatarUrl: string | null
  invited: boolean
}

/** The group's current and invited members, in the group's order (admins first, then by joining). */
export function expenseMembers(members: GroupMember[]): ExpenseMember[] {
  return members
    .filter((m) => m.status === 'active' || m.status === 'pending')
    .map((m) => ({
      memberId: m.memberId,
      userId: m.userId,
      name: m.name ?? (m.phoneLast4 ? `•••• ${m.phoneLast4}` : 'Pocky member'),
      avatarEmoji: m.avatarEmoji,
      avatarUrl: m.avatarUrl,
      invited: m.status === 'pending',
    }))
}

/* ---------- Allocation ---------- */

export type ItemConsumerInput = { memberId: string; units: number | null }
export type ItemInput = { unitPricePaise: number; quantity: number; split: ItemSplit; consumers: ItemConsumerInput[] }

/**
 * Shares one expense out between its participants (given in split order). Each item (or, for
 * SPLIT, the whole amount) goes through `share`, which returns each person's part of it.
 */
function createAllocator(participants: string[]) {
  const index = new Map(participants.map((id, i) => [id, i]))
  const extras = participants.map(() => 0)
  const totals = participants.map(() => 0)

  /** Equal shares of `amount` between `people`; leftover paise to the fewest-extras-so-far, then by order. */
  function equally(amount: number, people: string[]): Map<string, number> {
    const order = people
      .map((id) => index.get(id))
      .filter((i): i is number => i !== undefined)
      .sort((a, b) => extras[a]! - extras[b]! || a - b)
    const base = Math.floor(amount / order.length)
    const rest = amount - base * order.length
    const shares = new Map<string, number>()
    order.forEach((i, k) => {
      const extra = k < rest ? 1 : 0
      extras[i]! += extra
      totals[i]! += base + extra
      shares.set(participants[i]!, base + extra)
    })
    return shares
  }

  function byUnits(unitPricePaise: number, consumers: ItemConsumerInput[]): Map<string, number> {
    const shares = new Map<string, number>()
    for (const c of consumers) {
      const i = index.get(c.memberId)
      if (i === undefined) continue
      const share = unitPricePaise * (c.units ?? 0)
      totals[i]! += share
      shares.set(c.memberId, share)
    }
    return shares
  }

  return {
    item(item: ItemInput): Map<string, number> {
      return item.split === 'units'
        ? byUnits(item.unitPricePaise, item.consumers)
        : equally(item.unitPricePaise * item.quantity, item.consumers.map((c) => c.memberId))
    },
    equally,
    totals: () => participants.map((memberId, i) => ({ memberId, sharePaise: totals[i]! })),
  }
}

export type Share = { memberId: string; sharePaise: number }

/** SPLIT: `totalPaise` divided equally between the participants (split order). */
export function allocateSplit(totalPaise: number, participants: string[]): Share[] {
  const allocator = createAllocator(participants)
  if (participants.length) allocator.equally(totalPaise, participants)
  return allocator.totals()
}

/** DUTCH: each item shared by the people who had it. Returns each participant's total and each item's shares. */
export function allocateDutch(items: ItemInput[], participants: string[]): { shares: Share[]; items: Map<string, number>[] } {
  const allocator = createAllocator(participants)
  const perItem = items.map((item) => allocator.item(item))
  return { shares: allocator.totals(), items: perItem }
}

/* ---------- The form ---------- */

export type ItemDraft = {
  /** Stable key for the UI (not saved). */
  key: string
  name: string
  /** Unit price, as typed in rupees. */
  price: string
  quantity: string
  split: ItemSplit
  /** Shared equally: who had it. */
  consumers: string[]
  /** By quantity: how many units each person had (0 or missing: none). */
  units: Record<string, number>
}

export type ExpenseDraft = {
  title: string
  /** SPLIT: the total, as typed in rupees. (DUTCH totals come from the items.) */
  amount: string
  /** YYYY-MM-DD */
  date: string
  category: ExpenseCategory
  paidBy: string | null
  note: string
  splitType: SplitType
  participants: string[]
  items: ItemDraft[]
}

export type ItemErrors = Partial<Record<'name' | 'price' | 'quantity' | 'consumers', string>>

export type DraftErrors = Partial<Record<'title' | 'amount' | 'date' | 'paidBy' | 'participants' | 'note' | 'items', string>> & {
  item: Record<string, ItemErrors>
}

export type ItemPreview = {
  /** Unit price × quantity, once both are valid. */
  amountPaise: number | null
  /** Each person's share of the item, once the item is complete. */
  shares: Map<string, number>
  /** By quantity: units given out so far. */
  unitsAssigned: number
  quantity: number | null
}

export type DraftEvaluation = {
  /** Participants, in split order (the group's member order). */
  participants: string[]
  /** SPLIT: the amount typed (if valid) · DUTCH: what the items with a valid price come to. */
  totalPaise: number | null
  /** What the shares below add up to. */
  allocatedPaise: number
  shares: Share[]
  items: Record<string, ItemPreview>
  errors: DraftErrors
  /** Everything that stops the expense being saved, in the order of the form. */
  issues: string[]
  ok: boolean
}

/** Today's date where the user is, as YYYY-MM-DD. */
export function localDateInput(date: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

function amountError(input: string, what: 'amount' | 'price'): { paise: number } | { error: string } {
  const parsed = parseRupees(input)
  if (!parsed.ok) {
    if (parsed.reason === 'empty') return { error: what === 'amount' ? 'Enter the total amount.' : 'Enter a price.' }
    if (parsed.reason === 'precision') return { error: 'Use at most two decimal places (paise).' }
    return { error: what === 'amount' ? 'Enter an amount like 1250 or 1250.50.' : 'Enter a price like 400 or 99.50.' }
  }
  if (parsed.paise <= 0) return { error: what === 'amount' ? 'The amount must be more than zero.' : 'The price must be more than zero.' }
  if (parsed.paise > EXPENSE_MAX_PAISE) return { error: `Keep it under ${formatPaise(EXPENSE_MAX_PAISE)}.` }
  return { paise: parsed.paise }
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/**
 * Checks the form and works out the shares: everything the live preview shows, and whether the
 * expense can be saved. `members` are the selectable members in group order.
 */
export function evaluateDraft(draft: ExpenseDraft, members: ExpenseMember[], { today = localDateInput() }: { today?: string } = {}): DraftEvaluation {
  const errors: DraftErrors = { item: {} }
  const issues: string[] = []
  const fail = (field: Exclude<keyof DraftErrors, 'item'>, message: string) => {
    errors[field] ??= message
    issues.push(message)
  }
  const selected = new Set(draft.participants)
  const participants = members.filter((m) => selected.has(m.memberId)).map((m) => m.memberId)
  const nameOf = new Map(members.map((m) => [m.memberId, m.name]))

  const title = normalizeLine(draft.title)
  if (!title) fail('title', 'Give the expense a title.')
  else if (length(title) > EXPENSE_TITLE_MAX) fail('title', `Keep the title under ${EXPENSE_TITLE_MAX} characters.`)
  else if (CONTROL_CHARS.test(title)) fail('title', 'That title has characters we can’t use.')

  let totalPaise: number | null = null
  let allocatedPaise = 0
  let shares: Share[] = participants.map((memberId) => ({ memberId, sharePaise: 0 }))
  const items: Record<string, ItemPreview> = {}

  if (draft.splitType === 'SPLIT') {
    const amount = amountError(draft.amount, 'amount')
    if ('error' in amount) fail('amount', amount.error)
    else {
      totalPaise = amount.paise
      if (participants.length && amount.paise < participants.length) {
        fail('amount', `That's too small to split between ${people(participants.length)}.`)
      }
    }
  }

  if (!draft.paidBy || !nameOf.has(draft.paidBy)) fail('paidBy', 'Choose who paid.')

  if (!isCalendarDate(draft.date)) fail('date', 'Pick the date of the expense.')
  else if (draft.date > today) fail('date', 'The date can’t be in the future.')
  else if (draft.date < EARLIEST_EXPENSE_DATE) fail('date', 'Pick a date from 2000 onwards.')

  const note = normalizeMessage(draft.note)
  if (length(note) > EXPENSE_NOTE_MAX) fail('note', `Keep the note under ${EXPENSE_NOTE_MAX} characters.`)

  if (draft.splitType === 'SPLIT') {
    if (!participants.length) fail('participants', 'Pick at least one person to split with.')
    else if (totalPaise !== null && !errors.amount) {
      shares = allocateSplit(totalPaise, participants)
      allocatedPaise = totalPaise
    }
  } else {
    if (!participants.length) fail('participants', 'Pick at least one person to split with.')
    if (!draft.items.length) fail('items', 'Add at least one item.')
    else if (draft.items.length > EXPENSE_ITEMS_MAX) fail('items', `An expense can have up to ${EXPENSE_ITEMS_MAX} items.`)

    const allocator = createAllocator(participants)
    let itemsTotal = 0
    let anyPriced = false
    let allComplete = true
    draft.items.forEach((item, n) => {
      const label = normalizeLine(item.name) ? `“${normalizeLine(item.name)}”` : `Item ${n + 1}`
      const itemErrors: ItemErrors = {}
      const name = normalizeLine(item.name)
      if (!name) itemErrors.name = 'Name this item.'
      else if (length(name) > ITEM_NAME_MAX) itemErrors.name = `Keep it under ${ITEM_NAME_MAX} characters.`
      else if (CONTROL_CHARS.test(name)) itemErrors.name = 'That name has characters we can’t use.'

      const price = amountError(item.price, 'price')
      if ('error' in price) itemErrors.price = price.error
      const quantityText = item.quantity.trim()
      const quantity = /^\d{1,3}$/.test(quantityText) ? Number(quantityText) : null
      if (quantity === null || quantity < 1 || quantity > ITEM_QUANTITY_MAX) itemErrors.quantity = `Quantity is 1 to ${ITEM_QUANTITY_MAX}.`
      const validQuantity = itemErrors.quantity ? null : quantity

      const amountPaise = 'paise' in price && validQuantity !== null ? price.paise * validQuantity : null
      if (amountPaise !== null) {
        itemsTotal += amountPaise
        anyPriced = true
      }

      // Who had it: only people in the split count, in split order.
      let consumers: ItemConsumerInput[] = []
      let unitsAssigned = 0
      if (item.split === 'units') {
        consumers = participants.filter((id) => (item.units[id] ?? 0) > 0).map((id) => ({ memberId: id, units: item.units[id]! }))
        unitsAssigned = consumers.reduce((sum, c) => sum + (c.units ?? 0), 0)
        if (!consumers.length) itemErrors.consumers = 'Say who had how many.'
        else if (validQuantity !== null && unitsAssigned !== validQuantity) {
          itemErrors.consumers =
            unitsAssigned < validQuantity
              ? `${validQuantity - unitsAssigned} of ${validQuantity} still to assign.`
              : `That's ${unitsAssigned} of ${validQuantity}. Take ${unitsAssigned - validQuantity} away.`
        }
      } else {
        const had = new Set(item.consumers)
        consumers = participants.filter((id) => had.has(id)).map((id) => ({ memberId: id, units: null }))
        if (!consumers.length) itemErrors.consumers = 'Pick who had this.'
        else if (amountPaise !== null && amountPaise < consumers.length) itemErrors.consumers = `Too small to share between ${people(consumers.length)}.`
      }

      const complete = !Object.keys(itemErrors).length && amountPaise !== null && 'paise' in price && validQuantity !== null
      const itemShares = complete
        ? allocator.item({ unitPricePaise: price.paise, quantity: validQuantity, split: item.split, consumers })
        : new Map<string, number>()
      if (complete) allocatedPaise += amountPaise
      else {
        allComplete = false
        errors.item[item.key] = itemErrors
        for (const message of Object.values(itemErrors)) issues.push(`${label}: ${message}`)
      }
      items[item.key] = { amountPaise, shares: itemShares, unitsAssigned, quantity: validQuantity }
    })

    totalPaise = anyPriced ? itemsTotal : null
    shares = allocator.totals()
    if (itemsTotal > EXPENSE_MAX_PAISE) fail('items', `The items come to more than ${formatPaise(EXPENSE_MAX_PAISE)}.`)
    if (draft.items.length && allComplete && participants.length) {
      const empty = shares.filter((s) => s.sharePaise === 0).map((s) => nameOf.get(s.memberId) ?? 'Someone')
      if (empty.length) {
        fail(
          'participants',
          `${listNames(empty)} ${empty.length === 1 ? "isn't" : "aren't"} on any item. Add them to one, or take them out of the split.`,
        )
      }
    }
  }

  return {
    participants,
    totalPaise,
    allocatedPaise,
    shares,
    items,
    errors,
    issues,
    ok: issues.length === 0,
  }
}

/* ---------- Editing the form ---------- */

let itemSeq = 0

export function newItemDraft(): ItemDraft {
  return { key: `item-${++itemSeq}`, name: '', price: '', quantity: '1', split: 'equal', consumers: [], units: {} }
}

export function newExpenseDraft(today = localDateInput()): ExpenseDraft {
  return { title: '', amount: '', date: today, category: 'food', paidBy: null, note: '', splitType: 'SPLIT', participants: [], items: [] }
}

/**
 * A different group's members: you paid, everyone is in, and nobody is on an item yet (members
 * belong to one group, so the old ones can't carry over). Titles, amounts and items stay.
 */
export function draftForMembers(draft: ExpenseDraft, members: ExpenseMember[], myUserId: string | null): ExpenseDraft {
  const me = members.find((m) => m.userId && m.userId === myUserId)
  return {
    ...draft,
    paidBy: me?.memberId ?? null,
    participants: members.map((m) => m.memberId),
    items: draft.items.map((item) => ({ ...item, consumers: [], units: {} })),
  }
}

/**
 * Switches an item between "shared equally" and "by quantity", keeping who had it: everyone who
 * shared it starts with one unit; going back, everyone with units shares it.
 */
export function setItemSplit(item: ItemDraft, split: ItemSplit): ItemDraft {
  if (item.split === split) return item
  if (split === 'units') return { ...item, split, units: Object.fromEntries(item.consumers.map((id) => [id, 1])) }
  return { ...item, split, consumers: Object.entries(item.units).filter(([, n]) => n > 0).map(([id]) => id) }
}

/** A quantity of one can only be shared equally. */
export function setItemQuantity(item: ItemDraft, quantity: string): ItemDraft {
  const next = { ...item, quantity }
  return quantity.trim() === '1' ? setItemSplit(next, 'equal') : next
}

/** "Asha", "Asha and Bilal", "Asha, Bilal and Chitra" */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/* ---------- Saving ---------- */

export type CreateExpenseInput = {
  groupId: string
  title: string
  totalPaise: number
  category: ExpenseCategory
  date: string
  paidBy: string
  splitType: SplitType
  participants: string[]
  items: { name: string; unit_price_paise: number; quantity: number; split: ItemSplit; consumers: { member_id: string; units: number | null }[] }[] | null
  note: string | null
}

/** What create_group_expense needs, from a draft that evaluated as ok. */
export function toCreateExpenseInput(groupId: string, draft: ExpenseDraft, evaluation: DraftEvaluation): CreateExpenseInput {
  if (!evaluation.ok || evaluation.totalPaise === null || !draft.paidBy) throw new Error('The expense is not ready to save.')
  const order = evaluation.participants
  const note = normalizeMessage(draft.note)
  return {
    groupId,
    title: normalizeLine(draft.title),
    totalPaise: evaluation.totalPaise,
    category: draft.category,
    date: draft.date,
    paidBy: draft.paidBy,
    splitType: draft.splitType,
    participants: order,
    note: note || null,
    items:
      draft.splitType === 'DUTCH'
        ? draft.items.map((item) => {
            const price = parseRupees(item.price)
            const had = new Set(item.consumers)
            return {
              name: normalizeLine(item.name),
              unit_price_paise: price.ok ? price.paise : 0,
              quantity: Number(item.quantity.trim()),
              split: item.split,
              consumers:
                item.split === 'units'
                  ? order.filter((id) => (item.units[id] ?? 0) > 0).map((id) => ({ member_id: id, units: item.units[id]! }))
                  : order.filter((id) => had.has(id)).map((id) => ({ member_id: id, units: null })),
            }
          })
        : null,
  }
}

const EXPENSE_ERRORS: Record<string, string> = {
  '42501': "You can't add expenses to this group. You may no longer be a member.",
  PKY03: 'This group is archived. Restore it before adding expenses.',
  PKY14: "Someone in this expense isn't in the group any more. We've refreshed the members: check who's in and try again.",
  PKY15: "The amounts don't add up to the total. Check the split and try again.",
  '22023': "Some details of this expense weren't accepted. Check them and try again.",
  '23514': "Some details of this expense weren't accepted. Check them and try again.",
}

/** Maps a Supabase error from create_group_expense (codes in the expenses migration) to a message. */
export function describeExpenseError(error: { code?: string; message?: string } | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'PGRST301' || code === 'PGRST303' || /jwt/i.test(error?.message ?? '')) return describeGroupError(error, 'create')
  return new GroupActionError((code && EXPENSE_ERRORS[code]) ?? "We couldn't save the expense. Please try again.", code)
}

/**
 * Saves an expense and returns its id. `requestId` makes it safe to retry: saving the same request
 * again (a double click, a retry after a lost response) returns the expense already created.
 */
export async function createGroupExpense(client: PockyClient, input: CreateExpenseInput, requestId: string): Promise<string> {
  const { data, error } = await client.rpc('create_group_expense', {
    p_group_id: input.groupId,
    p_request_id: requestId,
    p_title: input.title,
    p_total_paise: input.totalPaise,
    p_category: input.category,
    p_expense_date: input.date,
    p_paid_by: input.paidBy,
    p_split_type: input.splitType,
    p_participants: input.participants,
    ...(input.items ? { p_items: input.items } : {}),
    ...(input.note ? { p_description: input.note } : {}),
  })
  if (error || typeof data !== 'string') throw describeExpenseError(error)
  return data
}

/* ---------- The feed's expense card ---------- */

/** "Paid by you", "Split equally · 3 people", the category's emoji: from an expense_created event. */
export function expenseCardFacts(activity: Pick<GroupActivity, 'details' | 'subjectId' | 'subjectName'>, me: string | null) {
  const d = activity.details
  const payer = activity.subjectId && activity.subjectId === me ? 'you' : activity.subjectName
  const count = typeof d.participant_count === 'number' && d.participant_count > 0 ? d.participant_count : null
  const method = d.split_type === 'SPLIT' ? 'Split equally' : d.split_type === 'DUTCH' ? 'Dutch, item by item' : null
  const category = typeof d.category === 'string' && d.category in EXPENSE_CATEGORIES ? EXPENSE_CATEGORIES[d.category as ExpenseCategory] : null
  return {
    paidBy: payer ? `Paid by ${payer}` : null,
    split: method ? (count ? `${method} · ${people(count)}` : method) : null,
    category,
  }
}
