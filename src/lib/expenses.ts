import {
  EXPENSE_CATEGORY_KEYS as CATEGORY_KEYS,
  type ApiError,
  type CreateExpenseRequest,
  type ExpenseCategory,
} from '../../supabase/functions/_shared/create-expense.ts'
import {
  calculateExpense,
  isValueMethod,
  percentTenths,
  FULL_PERCENT_BASIS_POINTS,
  MAX_EXPENSE_PAISE,
  MAX_ITEM_NAME_LENGTH,
  MAX_ITEM_QUANTITY,
  MAX_ITEMS,
  MAX_SHARES,
  type Allocation,
  type CalculationSummary,
  type ExpenseInput,
  type Issue,
  type ItemSharing,
  type ParticipantValue,
  type SplitMethod,
  type ValueMethod,
} from '../../supabase/functions/_shared/expense-engine.ts'
import { describeGroupError, GroupActionError, normalizeMessage, type GroupActivity, type GroupMember } from './groups'
import { formatPaise, parseRupees } from './money'
import type { PockyClient } from './supabase'

/* ------------------------------------------------------------------------------------------------
 * Group expenses in the app: categories, the Add Expense form (what's typed → the expense
 * splitting engine → messages and the live preview) and saving.
 *
 * Every money calculation and money check is the expense splitting engine's
 * (supabase/functions/_shared/expense-engine.ts). The create-group-expense Edge Function runs the
 * same engine on the server before saving, so the preview is exactly what will be stored. This
 * file only turns text into numbers (parseRupees, never floating point) and the engine's results
 * into the form's messages.
 * ---------------------------------------------------------------------------------------------- */

export type SplitType = SplitMethod
/** The ways of splitting the whole amount between people (the Split tab): everything but Dutch. */
export type PersonSplitType = Exclude<SplitType, 'DUTCH'>
/** Exact amounts, percentages and shares: a value typed in for each person. */
export type ValueSplitType = ValueMethod
/** How a Dutch item is shared: equally between the people who had it, or by their units. */
export type ItemSplit = ItemSharing
export type { CreateExpenseRequest, ExpenseCategory }
export { isValueMethod as isValueSplit }

/** How each method is described: on the form, in the breakdown and on the feed card. */
export const SPLIT_TYPES = {
  SPLIT: { label: 'Equally', summary: 'Split equally', hint: 'Everyone pays the same.' },
  UNEQUAL: { label: 'Exact amounts', summary: 'Split by exact amounts', hint: 'Enter what each person owes. Together it must come to the total.' },
  PERCENTAGE: { label: 'Percentages', summary: 'Split by percentage', hint: 'Give each person a percentage of the total. Together they must make 100%.' },
  SHARES: { label: 'Shares', summary: 'Split by shares', hint: 'Give each person a number of shares, like 2 for a couple. Everyone pays in proportion.' },
  DUTCH: { label: 'Dutch', summary: 'Dutch, item by item', hint: 'Item by item.' },
} as const satisfies Record<SplitType, { label: string; summary: string; hint: string }>

export const PERSON_SPLIT_TYPES: readonly PersonSplitType[] = ['SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES']

/** How a saved expense was split: a method of the form, or a receipt split item by item (Phase 7B). */
export type ExpenseSplitType = SplitType | 'RECEIPT'

/** How a saved expense was split, in a few words (the feed card, the ledger). */
export const SPLIT_SUMMARIES: Record<ExpenseSplitType, string> = {
  SPLIT: SPLIT_TYPES.SPLIT.summary,
  UNEQUAL: SPLIT_TYPES.UNEQUAL.summary,
  PERCENTAGE: SPLIT_TYPES.PERCENTAGE.summary,
  SHARES: SPLIT_TYPES.SHARES.summary,
  DUTCH: SPLIT_TYPES.DUTCH.summary,
  RECEIPT: 'Split by receipt items',
}

export const EXPENSE_CATEGORIES = {
  food: { label: 'Food', emoji: '🍜' },
  groceries: { label: 'Groceries', emoji: '🛒' },
  travel: { label: 'Travel', emoji: '🛺' },
  stay: { label: 'Stay', emoji: '🏠' },
  fun: { label: 'Fun', emoji: '🎉' },
  shopping: { label: 'Shopping', emoji: '🛍️' },
  bills: { label: 'Bills', emoji: '💡' },
  other: { label: 'Other', emoji: '🪙' },
} as const satisfies Record<ExpenseCategory, { label: string; emoji: string }>

export const EXPENSE_CATEGORY_KEYS: readonly ExpenseCategory[] = CATEGORY_KEYS

export const EXPENSE_TITLE_MAX = 60
export const EXPENSE_NOTE_MAX = 500
export const ITEM_NAME_MAX = MAX_ITEM_NAME_LENGTH
export const ITEM_QUANTITY_MAX = MAX_ITEM_QUANTITY
export const EXPENSE_ITEMS_MAX = MAX_ITEMS
export const SHARES_MAX = MAX_SHARES
/** ₹10 crore. */
export const EXPENSE_MAX_PAISE = MAX_EXPENSE_PAISE
export const EARLIEST_EXPENSE_DATE = '2000-01-01'

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** Collapses whitespace and trims, like the database does for titles and item names. */
export function normalizeLine(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim()
}

/** Characters as the database counts them (code points, not UTF-16 units). */
const length = (text: string) => [...text].length

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/** 100%, in basis points. */
export const FULL_PERCENT = FULL_PERCENT_BASIS_POINTS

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

/* ---------- The form ---------- */

export type ItemDraft = {
  /** Stable key for the UI; the item's id in the engine (not saved). */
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
  /** The expense's total, as typed in rupees. For Dutch, the items must add up to it. */
  amount: string
  /** YYYY-MM-DD */
  date: string
  category: ExpenseCategory
  paidBy: string | null
  note: string
  splitType: SplitType
  participants: string[]
  /**
   * What's typed for each person (by membership id) for exact amounts (rupees), percentages
   * ("33.33") and shares. Kept when someone is left out or the method changes, so nothing typed is
   * lost; only the people in the split count. Shares default to 1 for anyone not given any.
   */
  amounts: Record<string, string>
  percentages: Record<string, string>
  shares: Record<string, string>
  items: ItemDraft[]
}

export type ItemErrors = Partial<Record<'name' | 'price' | 'quantity' | 'consumers', string>>

export type DraftErrors = Partial<Record<'title' | 'amount' | 'date' | 'paidBy' | 'participants' | 'values' | 'note' | 'items', string>> & {
  /** Exact amounts, percentages and shares: what's wrong with each person's value. */
  person: Record<string, string>
  item: Record<string, ItemErrors>
}

export type ItemPreview = {
  /** Unit price × quantity, once both are valid. */
  amountPaise: number | null
  quantity: number | null
  /** By quantity: units given out so far. */
  unitsAssigned: number
  /** Each person's part of the item: only once the whole expense calculates. */
  shares: Map<string, number>
}

/** One person in the preview: what they owe, and (Dutch) what they had. */
export type PersonPreview = {
  memberId: string
  amountPaise: number
  /** Exact amounts, percentages and shares: what was entered (paise, basis points, shares). */
  value: number | null
  items: { key: string; name: string; units: number | null; amountPaise: number }[]
}

export type DraftEvaluation = {
  /** Participants, in split order (the group's member order). */
  participants: string[]
  /** What the engine was asked to calculate. */
  input: ExpenseInput
  /** The expense amount, items total, what is shared out and what is left (see the engine). */
  summary: CalculationSummary
  /**
   * Exact amounts, percentages and shares: each person's value as typed, read as a number (paise,
   * basis points, shares), for those that can be read. Empty for the other methods.
   */
  values: Record<string, number>
  /** Everyone's amounts, once the money adds up; null otherwise (nothing misleading is shown). */
  people: PersonPreview[] | null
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

export type PercentageInput = { ok: true; basisPoints: number } | { ok: false; reason: 'empty' | 'invalid' | 'precision' }

/**
 * Reads a percentage as typed: "25", "33.33", "12.5 %". At most two decimal places; converted
 * digit by digit to basis points (hundredths of a percent: "33.33" → 3333), never through a
 * floating-point number. Range checks (more than 0%, at most 100%) are the engine's.
 */
export function parsePercentage(input: string): PercentageInput {
  const text = input.replace(/\s/g, '').replace(/%$/, '')
  if (text === '') return { ok: false, reason: 'empty' }
  const match = /^(\d*)(?:\.(\d*))?$/.exec(text)
  const whole = match?.[1] ?? ''
  const fraction = match?.[2] ?? ''
  if (!match || (whole === '' && fraction === '')) return { ok: false, reason: 'invalid' }
  if (fraction.length > 2) return { ok: false, reason: 'precision' }
  if (whole.replace(/^0+/, '').length > 6) return { ok: false, reason: 'invalid' }
  return { ok: true, basisPoints: Number(whole || '0') * 100 + Number(fraction.padEnd(2, '0')) }
}

/** Basis points for display: 2500 → "25%", 3333 → "33.33%", 1250 → "12.5%". */
export function formatBasisPoints(basisPoints: number): string {
  if (!Number.isSafeInteger(basisPoints)) throw new RangeError(`Expected whole basis points, got ${basisPoints}`)
  const abs = Math.abs(basisPoints)
  const fraction = String(abs % 100).padStart(2, '0').replace(/0+$/, '')
  return `${basisPoints < 0 ? '-' : ''}${(abs - (abs % 100)) / 100}${fraction ? `.${fraction}` : ''}%`
}

/** Rupees as typed → paise, or why it can't be read (range checks are the engine's). */
function readRupees(input: string, what: 'amount' | 'price'): { paise: number; error: null } | { paise: number; error: string } {
  const parsed = parseRupees(input)
  if (parsed.ok) return { paise: parsed.paise, error: null }
  const error =
    parsed.reason === 'empty'
      ? what === 'amount'
        ? 'Enter the total amount.'
        : 'Enter a price.'
      : parsed.reason === 'precision'
        ? 'Use at most two decimal places (paise).'
        : what === 'amount'
          ? 'Enter an amount like 1250 or 1250.50.'
          : 'Enter a price like 400 or 99.50.'
  return { paise: Number.NaN, error }
}

/** What's typed for one person, for exact amounts, percentages or shares. */
export function valueText(draft: ExpenseDraft, method: ValueSplitType, memberId: string): string {
  if (method === 'UNEQUAL') return draft.amounts[memberId] ?? ''
  if (method === 'PERCENTAGE') return draft.percentages[memberId] ?? ''
  return draft.shares[memberId] ?? '1'
}

/** Sets what's typed for one person, for exact amounts, percentages or shares. */
export function setValueText(draft: ExpenseDraft, method: ValueSplitType, memberId: string, text: string): ExpenseDraft {
  const key = method === 'UNEQUAL' ? 'amounts' : method === 'PERCENTAGE' ? 'percentages' : 'shares'
  return { ...draft, [key]: { ...draft[key], [memberId]: text } }
}

/** One person's value as typed → a number for the engine (NaN if unreadable, null if nothing is typed), or why it can't be read. */
function readValue(method: ValueSplitType, text: string): { value: number | null; error: string | null } {
  if (method === 'UNEQUAL') {
    const parsed = parseRupees(text)
    if (parsed.ok) return { value: parsed.paise, error: null }
    if (parsed.reason === 'empty') return { value: null, error: null }
    return { value: Number.NaN, error: parsed.reason === 'precision' ? 'Use at most two decimal places (paise).' : 'Enter an amount like 250 or 99.50.' }
  }
  if (method === 'PERCENTAGE') {
    const parsed = parsePercentage(text)
    if (parsed.ok) return { value: parsed.basisPoints, error: null }
    if (parsed.reason === 'empty') return { value: null, error: null }
    return { value: Number.NaN, error: parsed.reason === 'precision' ? 'Use at most two decimal places.' : 'Enter a percentage like 25 or 33.33.' }
  }
  const trimmed = text.trim()
  if (trimmed === '') return { value: null, error: null }
  return /^\d{1,4}$/.test(trimmed) ? { value: Number(trimmed), error: null } : { value: Number.NaN, error: 'Shares are whole numbers.' }
}

/** Per person, when nothing is typed for them. */
const MISSING_VALUE: Record<ValueSplitType, string> = {
  UNEQUAL: 'Enter how much they owe.',
  PERCENTAGE: 'Enter their percentage.',
  SHARES: 'Enter their shares.',
}

/** The engine's input for a draft: only people who are in the group and in the split count. */
function toEngineInput(
  draft: ExpenseDraft,
  members: ExpenseMember[],
  amountPaise: number,
  prices: Map<string, number>,
  values: Map<string, { value: number | null; error: string | null }>,
): ExpenseInput {
  const selected = new Set(draft.participants)
  const participants = members.filter((m) => selected.has(m.memberId)).map((m) => m.memberId)
  const common = { totalPaise: amountPaise, participants, groupMemberIds: members.map((m) => m.memberId) }
  if (draft.splitType === 'SPLIT') return { method: 'SPLIT', ...common }
  if (isValueMethod(draft.splitType)) {
    const entered: ParticipantValue[] = []
    for (const participantId of participants) {
      const value = values.get(participantId)?.value ?? null
      if (value !== null) entered.push({ participantId, value })
    }
    return { method: draft.splitType, ...common, values: entered }
  }
  return {
    method: 'DUTCH',
    ...common,
    items: draft.items.map((item) => {
      const had = new Set(item.consumers)
      const quantity = /^\d{1,3}$/.test(item.quantity.trim()) ? Number(item.quantity.trim()) : Number.NaN
      return {
        id: item.key,
        name: normalizeLine(item.name),
        unitPricePaise: prices.get(item.key) ?? Number.NaN,
        quantity,
        sharing: item.split,
        consumers:
          item.split === 'units'
            ? participants.filter((id) => (item.units[id] ?? 0) > 0).map((id) => ({ participantId: id, units: item.units[id]! }))
            : participants.filter((id) => had.has(id)).map((id) => ({ participantId: id, units: null })),
      }
    }),
  }
}

/**
 * Checks the form and runs the expense splitting engine: everything the live preview shows, and
 * whether the expense can be saved. `members` are the selectable members in group order.
 */
export function evaluateDraft(draft: ExpenseDraft, members: ExpenseMember[], { today = localDateInput() }: { today?: string } = {}): DraftEvaluation {
  const errors: DraftErrors = { person: {}, item: {} }
  const nameOf = new Map(members.map((m) => [m.memberId, m.name]))

  // What's typed → numbers.
  const amount = readRupees(draft.amount, 'amount')
  const priceInputs = new Map(draft.items.map((item) => [item.key, readRupees(item.price, 'price')]))
  const prices = new Map([...priceInputs].map(([key, p]) => [key, p.paise]))
  const valueMethod = isValueMethod(draft.splitType) ? draft.splitType : null
  const valueInputs = new Map(valueMethod ? members.map((m) => [m.memberId, readValue(valueMethod, valueText(draft, valueMethod, m.memberId))]) : [])
  const input = toEngineInput(draft, members, amount.paise, prices, valueInputs)
  const calculation = calculateExpense(input)
  const engineIssues = calculation.ok ? [] : calculation.issues

  // The details (not money).
  const details: [Exclude<keyof DraftErrors, 'item' | 'person'>, string | null][] = []
  const title = normalizeLine(draft.title)
  details.push([
    'title',
    !title
      ? 'Give the expense a title.'
      : length(title) > EXPENSE_TITLE_MAX
        ? `Keep the title under ${EXPENSE_TITLE_MAX} characters.`
        : CONTROL_CHARS.test(title)
          ? 'That title has characters we can’t use.'
          : null,
  ])
  const totalIssue = engineIssues.find((i) => i.field === 'total')
  details.push(['amount', amount.error ?? (totalIssue ? totalMessage(totalIssue, calculation.summary, nameOf) : null)])
  details.push(['paidBy', !draft.paidBy || !nameOf.has(draft.paidBy) ? 'Choose who paid.' : null])
  details.push([
    'date',
    !isCalendarDate(draft.date)
      ? 'Pick the date of the expense.'
      : draft.date > today
        ? 'The date can’t be in the future.'
        : draft.date < EARLIEST_EXPENSE_DATE
          ? 'Pick a date from 2000 onwards.'
          : null,
  ])
  details.push(['note', length(normalizeMessage(draft.note)) > EXPENSE_NOTE_MAX ? `Keep the note under ${EXPENSE_NOTE_MAX} characters.` : null])

  // The split.
  const participantIssue = engineIssues.find((i) => i.field === 'participants')
  details.push(['participants', participantIssue ? participantMessage(participantIssue, nameOf) : null])
  // Exact amounts, percentages and shares: whether they add up (once everyone's is valid).
  const valuesIssue = engineIssues.find((i) => i.code === 'amounts_total_mismatch' || i.code === 'percentages_total_mismatch')
  details.push(['values', valuesIssue ? valuesMessage(valuesIssue, calculation.summary) : null])
  const itemsIssue = engineIssues.find((i) => i.field === 'items')
  details.push(['items', itemsIssue ? itemsMessage(itemsIssue, calculation.summary) : null])

  const issues: string[] = []
  for (const [field, message] of details) {
    if (!message) continue
    errors[field] = message
    issues.push(message)
  }

  // Each person's amount, percentage or shares.
  const values: Record<string, number> = {}
  if (valueMethod) {
    for (const id of input.participants) {
      const typed = valueInputs.get(id)
      if (typed && typed.value !== null && Number.isFinite(typed.value)) values[id] = typed.value
    }
    for (const issue of engineIssues) {
      const id = issue.participantIds?.[0]
      if ((issue.code !== 'value_missing' && issue.code !== 'value_invalid') || !id) continue
      errors.person[id] ??= valueInputs.get(id)?.error ?? (issue.code === 'value_missing' ? MISSING_VALUE[valueMethod] : issue.message)
    }
    for (const id of input.participants) {
      if (errors.person[id]) issues.push(`${nameOf.get(id) ?? 'Someone'}: ${errors.person[id]}`)
    }
  }

  // Each item.
  const items: Record<string, ItemPreview> = {}
  const allocationByItem = new Map((calculation.ok ? calculation.allocation.items : []).map((a) => [a.itemId, a]))
  if (draft.splitType === 'DUTCH') {
    const engineItems = input.method === 'DUTCH' ? input.items : []
    draft.items.forEach((item, n) => {
      const engineItem = engineItems[n]!
      const itemErrors: ItemErrors = {}
      if (CONTROL_CHARS.test(engineItem.name)) itemErrors.name = 'That name has characters we can’t use.'
      for (const issue of engineIssues) {
        if (issue.field !== 'item' || issue.itemIndex !== n || !issue.itemField) continue
        const field = issue.itemField === 'id' || issue.itemField === 'sharing' ? 'consumers' : issue.itemField
        const priceError = priceInputs.get(item.key)?.error
        itemErrors[field] ??= field === 'price' && priceError ? priceError : issue.message
      }
      if (Object.keys(itemErrors).length) {
        errors.item[item.key] = itemErrors
        const label = engineItem.name ? `“${engineItem.name}”` : `Item ${n + 1}`
        for (const message of Object.values(itemErrors)) issues.push(`${label}: ${message}`)
      }
      const quantity = Number.isSafeInteger(engineItem.quantity) && engineItem.quantity >= 1 && engineItem.quantity <= ITEM_QUANTITY_MAX ? engineItem.quantity : null
      const price = engineItem.unitPricePaise
      const allocated = allocationByItem.get(item.key)
      items[item.key] = {
        amountPaise: quantity !== null && Number.isSafeInteger(price) && price > 0 ? price * quantity : null,
        quantity,
        unitsAssigned: engineItem.consumers.reduce((sum, c) => sum + (c.units ?? 0), 0),
        shares: new Map(allocated?.shares.map((s) => [s.participantId, s.amountPaise]) ?? []),
      }
    })
  }

  // Anything else the engine refuses (not expected from this form) still blocks saving.
  if (!calculation.ok && issues.length === 0) issues.push(calculation.issues[0]!.message)

  return {
    participants: input.participants,
    input,
    summary: calculation.summary,
    values,
    people: calculation.ok ? toPeople(calculation.allocation, draft) : null,
    items,
    errors,
    issues,
    ok: issues.length === 0,
  }
}

function toPeople(allocation: Allocation, draft: ExpenseDraft): PersonPreview[] {
  const names = new Map(draft.items.map((i) => [i.key, normalizeLine(i.name)]))
  return allocation.participants.map((p) => ({
    memberId: p.participantId,
    amountPaise: p.amountPaise,
    value: p.value,
    items: p.items.map((i) => ({ key: i.itemId, name: names.get(i.itemId) ?? '', units: i.units, amountPaise: i.amountPaise })),
  }))
}

function participantMessage(issue: Issue, nameOf: Map<string, string>): string {
  const names = (issue.participantIds ?? []).map((id) => nameOf.get(id) ?? 'Someone')
  if (issue.code === 'participant_without_items' && names.length) {
    return `${listNames(names)} ${names.length === 1 ? "isn't" : "aren't"} on any item. Add them to one, or take them out of the split.`
  }
  if (issue.code === 'participant_not_in_group' && names.length) {
    return `${listNames(names)} ${names.length === 1 ? "isn't" : "aren't"} in the group any more.`
  }
  return issue.message
}

function totalMessage(issue: Issue, summary: CalculationSummary, nameOf: Map<string, string>): string {
  // Percentages or shares on an amount so small that someone would owe nothing.
  if (issue.code === 'total_too_small' && issue.participantIds?.length && summary.totalPaise !== null) {
    const names = issue.participantIds.map((id) => nameOf.get(id) ?? 'someone')
    return `${formatPaise(summary.totalPaise)} is too small to split this way: ${listNames(names)} would owe nothing.`
  }
  return issue.message
}

function valuesMessage(issue: Issue, summary: CalculationSummary): string {
  if (issue.code === 'amounts_total_mismatch' && issue.differencePaise !== undefined && summary.totalPaise !== null) {
    const gap = formatPaise(Math.abs(issue.differencePaise))
    return `The amounts come to ${formatPaise(summary.allocatedPaise)}: ${gap} ${issue.differencePaise < 0 ? 'less' : 'more'} than the ${formatPaise(summary.totalPaise)} total.`
  }
  if (issue.code === 'percentages_total_mismatch' && issue.differenceBasisPoints !== undefined && summary.allocatedBasisPoints !== null) {
    const gap = formatBasisPoints(Math.abs(issue.differenceBasisPoints))
    return `The percentages add up to ${formatBasisPoints(summary.allocatedBasisPoints)}: ${gap} ${issue.differenceBasisPoints < 0 ? 'short of' : 'over'} 100%.`
  }
  return issue.message
}

function itemsMessage(issue: Issue, summary: CalculationSummary): string {
  if (issue.code === 'items_total_mismatch' && issue.differencePaise !== undefined && summary.itemsTotalPaise !== null && summary.totalPaise !== null) {
    const gap = formatPaise(Math.abs(issue.differencePaise))
    return `The items come to ${formatPaise(summary.itemsTotalPaise)}: ${gap} ${issue.differencePaise < 0 ? 'less' : 'more'} than the ${formatPaise(summary.totalPaise)} total.`
  }
  return issue.message
}

/* ---------- Editing the form ---------- */

let itemSeq = 0

export function newItemDraft(): ItemDraft {
  return { key: `item-${++itemSeq}`, name: '', price: '', quantity: '1', split: 'equal', consumers: [], units: {} }
}

export function newExpenseDraft(today = localDateInput()): ExpenseDraft {
  return {
    title: '',
    amount: '',
    date: today,
    category: 'food',
    paidBy: null,
    note: '',
    splitType: 'SPLIT',
    participants: [],
    amounts: {},
    percentages: {},
    shares: {},
    items: [],
  }
}

/**
 * A different group's members: you paid, everyone is in, nobody has an amount, a percentage or
 * shares yet, and nobody is on an item yet (members belong to one group, so the old ones can't
 * carry over). Titles, the total and items stay.
 */
export function draftForMembers(draft: ExpenseDraft, members: ExpenseMember[], myUserId: string | null): ExpenseDraft {
  const me = members.find((m) => m.userId && m.userId === myUserId)
  return {
    ...draft,
    paidBy: me?.memberId ?? null,
    participants: members.map((m) => m.memberId),
    amounts: {},
    percentages: {},
    shares: {},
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

/** For display only: "33.3%". */
export function formatShare(partPaise: number, totalPaise: number): string {
  const tenths = percentTenths(partPaise, totalPaise)
  return `${(tenths - (tenths % 10)) / 10}.${tenths % 10}%`
}

/** "Asha", "Asha and Bilal", "Asha, Bilal and Chitra" */
export function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/* ---------- Saving ---------- */

/**
 * The request for the create-group-expense function, from a draft that evaluated as ok: the
 * expense as entered (exactly what the preview calculated), never the shares.
 */
export function toCreateExpenseRequest(groupId: string, requestId: string, draft: ExpenseDraft, evaluation: DraftEvaluation): CreateExpenseRequest {
  if (!evaluation.ok || !draft.paidBy) throw new Error('The expense is not ready to save.')
  const input = evaluation.input
  const note = normalizeMessage(draft.note)
  return {
    groupId,
    requestId,
    title: normalizeLine(draft.title),
    note: note || null,
    category: draft.category,
    date: draft.date,
    paidBy: draft.paidBy,
    method: input.method,
    totalPaise: input.totalPaise,
    participants: input.participants,
    values: isValueMethod(input.method) && 'values' in input ? input.values.map((v) => ({ participantId: v.participantId, value: v.value })) : null,
    items:
      input.method === 'DUTCH'
        ? input.items.map((i) => ({ id: i.id, name: i.name, unitPricePaise: i.unitPricePaise, quantity: i.quantity, sharing: i.sharing, consumers: i.consumers }))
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
  network: "We couldn't reach Pocky. Check your connection and try again.",
}

/** Maps an error from the create-group-expense function (see ApiError) to a message. */
export function describeExpenseError(error: Partial<Pick<ApiError, 'code' | 'message'>> | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'unauthenticated' || code === 'PGRST301' || code === 'PGRST303') return describeGroupError({ code: 'PGRST301', message: 'JWT expired' }, 'create')
  return new GroupActionError((code && EXPENSE_ERRORS[code]) ?? "We couldn't save the expense. Please try again.", code)
}

/** An Edge Function's error body, from the error supabase-js returns for a failed call. */
export async function readFunctionError(error: unknown): Promise<Partial<ApiError> | null> {
  const context = (error as { context?: unknown } | null)?.context
  if (typeof Response !== 'undefined' && context instanceof Response) {
    const body = (await context.json().catch(() => null)) as { error?: Partial<ApiError> } | null
    return body?.error ?? { code: String(context.status) }
  }
  if ((error as { name?: string } | null)?.name === 'FunctionsFetchError') return { code: 'network' }
  return null
}

/**
 * Saves an expense through the create-group-expense Edge Function and returns its id. The server
 * calculates the shares itself. `request.requestId` makes it safe to retry: saving the same
 * request again (a double click, a retry after a lost response) returns the expense already created.
 */
export async function createGroupExpense(client: PockyClient, request: CreateExpenseRequest): Promise<string> {
  const { data, error } = await client.functions.invoke<{ id?: unknown }>('create-group-expense', { body: request })
  if (error) throw describeExpenseError(await readFunctionError(error))
  if (!data || typeof data.id !== 'string') throw describeExpenseError(null)
  return data.id
}

/* ---------- The feed's expense card ---------- */

/** "Paid by you", "Split equally · 3 people", the category's emoji: from an expense_created event. */
export function expenseCardFacts(activity: Pick<GroupActivity, 'details' | 'subjectId' | 'subjectName'>, me: string | null) {
  const d = activity.details
  const payer = activity.subjectId && activity.subjectId === me ? 'you' : activity.subjectName
  const count = typeof d.participant_count === 'number' && d.participant_count > 0 ? d.participant_count : null
  const method = typeof d.split_type === 'string' && Object.hasOwn(SPLIT_SUMMARIES, d.split_type) ? SPLIT_SUMMARIES[d.split_type as ExpenseSplitType] : null
  const category = typeof d.category === 'string' && d.category in EXPENSE_CATEGORIES ? EXPENSE_CATEGORIES[d.category as ExpenseCategory] : null
  return {
    paidBy: payer ? `Paid by ${payer}` : null,
    split: method ? (count ? `${method} · ${people(count)}` : method) : null,
    category,
  }
}
