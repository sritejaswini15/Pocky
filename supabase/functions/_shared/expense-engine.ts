/**
 * Pocky's expense splitting engine: the one implementation of how an expense is divided.
 *
 * The app runs it for the live preview (src/lib/expenses.ts) and the create-group-expense Edge
 * Function runs it again before saving, so what people see is exactly what is stored. It has no
 * imports and does no I/O, so the browser and Deno run this same file.
 *
 * Five methods:
 *   SPLIT       equally: the total divided equally between the participants.
 *   UNEQUAL     exact amounts: what each participant owes, in paise. Together they must come to the
 *               total exactly; nothing is adjusted to fit.
 *   PERCENTAGE  each participant's percentage, in basis points (hundredths of a percent: 2500 is
 *               25%, 3333 is 33.33%). Together they must come to exactly 10,000 (100%).
 *   SHARES      each participant's number of shares (weights): with 2, 1 and 1 shares, people pay
 *               half, a quarter and a quarter.
 *   DUTCH       item by item: each item's cost is divided between only the people who had it,
 *               equally, or by how many units each had. A person's amount is the sum of their items.
 *
 * Money is always an integer number of paise. Every division (SPLIT, PERCENTAGE, SHARES and each
 * DUTCH item) uses largest-remainder rounding with integer arithmetic only (no floating point):
 *   1. each claimant gets floor(amount × weight / total weight);
 *   2. the paise left over go one each to the largest remainders;
 *   3. ties go to whoever has received the fewest leftover paise so far in this expense, then to
 *      the lowest participant id.
 * So allocations always add up exactly, never go negative, never reach someone who didn't have
 * the item, and depend only on the input: not on the order participants were picked in.
 *
 * Refunds (splitRefund): money back on an expense is divided between the people it is for in
 * proportion to what is still refundable to each (their share, less what was refunded to them
 * already), with the same largest-remainder rounding, so nobody gets back more than they put in.
 */

/* ---------- Limits ---------- */

/** ₹10 crore. */
export const MAX_EXPENSE_PAISE = 10_000_000_000
export const MAX_PARTICIPANTS = 100
export const MAX_ITEMS = 100
export const MAX_ITEM_QUANTITY = 999
export const MAX_ITEM_NAME_LENGTH = 60
/** SHARES: the most shares one person can have. */
export const MAX_SHARES = 999
/** PERCENTAGE: 100%, in basis points. */
export const FULL_PERCENT_BASIS_POINTS = 10_000

/* ---------- Input ---------- */

export type SplitMethod = 'SPLIT' | 'UNEQUAL' | 'PERCENTAGE' | 'SHARES' | 'DUTCH'
export const SPLIT_METHODS: readonly SplitMethod[] = ['SPLIT', 'UNEQUAL', 'PERCENTAGE', 'SHARES', 'DUTCH']

/** The methods where each participant is given a value of their own. */
export type ValueMethod = 'UNEQUAL' | 'PERCENTAGE' | 'SHARES'
export const VALUE_METHODS: readonly ValueMethod[] = ['UNEQUAL', 'PERCENTAGE', 'SHARES']
export const isValueMethod = (method: unknown): method is ValueMethod => method === 'UNEQUAL' || method === 'PERCENTAGE' || method === 'SHARES'

/** How a Dutch item is divided: equally between the people who had it, or by their units. */
export type ItemSharing = 'equal' | 'units'

export interface ConsumptionInput {
  participantId: string
  /** By quantity: how many units this person had. Shared equally: null. */
  units: number | null
}

export interface ItemInput {
  /** Unique within the expense. */
  id: string
  name: string
  unitPricePaise: number
  quantity: number
  sharing: ItemSharing
  consumers: ConsumptionInput[]
}

/** UNEQUAL, PERCENTAGE and SHARES: what was entered for one participant. */
export interface ParticipantValue {
  participantId: string
  /** UNEQUAL: paise · PERCENTAGE: basis points · SHARES: a number of shares. Always a whole number. */
  value: number
}

interface CommonInput {
  /** The expense amount, in paise. */
  totalPaise: number
  /** Who is in the expense (participant ids), in display order. */
  participants: string[]
  /** When given, every participant must be one of these (the group's current and invited members). */
  groupMemberIds?: readonly string[]
}

export interface SplitInput extends CommonInput {
  method: 'SPLIT'
}

export interface UnequalInput extends CommonInput {
  method: 'UNEQUAL'
  /** What each participant owes, in paise: more than zero each, and exactly the total together. */
  values: ParticipantValue[]
}

export interface PercentageInput extends CommonInput {
  method: 'PERCENTAGE'
  /** Each participant's percentage, in basis points: 1 (0.01%) to 10,000 each, exactly 10,000 together. */
  values: ParticipantValue[]
}

export interface SharesInput extends CommonInput {
  method: 'SHARES'
  /** Each participant's number of shares: a whole number from 1 to MAX_SHARES. */
  values: ParticipantValue[]
}

export interface DutchInput extends CommonInput {
  method: 'DUTCH'
  items: ItemInput[]
}

export type ValueInput = UnequalInput | PercentageInput | SharesInput
export type ExpenseInput = SplitInput | ValueInput | DutchInput

/* ---------- Output ---------- */

export interface ItemShare {
  participantId: string
  units: number | null
  amountPaise: number
}

export interface ItemAllocation {
  itemId: string
  /** Unit price × quantity. */
  amountPaise: number
  /** In participant order. */
  shares: ItemShare[]
}

export interface ParticipantAllocation {
  participantId: string
  amountPaise: number
  /** UNEQUAL, PERCENTAGE, SHARES: the value entered for this person (paise, basis points, shares). Otherwise null. */
  value: number | null
  /** DUTCH: what this person had and their part of each, in item order. */
  items: { itemId: string; units: number | null; amountPaise: number }[]
}

export interface Allocation {
  method: SplitMethod
  totalPaise: number
  /** In participant order. */
  participants: ParticipantAllocation[]
  /** DUTCH: in item order. Other methods: none. */
  items: ItemAllocation[]
}

export interface CalculationSummary {
  /** The expense amount, if it is a valid amount. */
  totalPaise: number | null
  /** DUTCH: what the items with a valid price and quantity come to. Otherwise null. */
  itemsTotalPaise: number | null
  /**
   * What is shared out so far: SPLIT, PERCENTAGE and SHARES the total once everything is valid
   * (0 before); UNEQUAL the valid amounts entered so far; DUTCH the items that are complete.
   */
  allocatedPaise: number
  /** Total − allocated, when the total is valid (negative: the amounts or items come to more). */
  remainingPaise: number | null
  /** PERCENTAGE: the valid percentages entered so far, in basis points. Otherwise null. */
  allocatedBasisPoints: number | null
  /** PERCENTAGE: 100% − allocatedBasisPoints (negative: more than 100%). Otherwise null. */
  remainingBasisPoints: number | null
  /** SHARES: the valid shares entered so far, added up. Otherwise null. */
  totalShares: number | null
}

export type IssueCode =
  | 'method_invalid'
  | 'total_invalid'
  | 'total_too_small'
  | 'participants_empty'
  | 'participants_too_many'
  | 'participant_invalid'
  | 'participant_duplicate'
  | 'participant_not_in_group'
  | 'participant_without_items'
  | 'value_missing'
  | 'value_invalid'
  | 'value_duplicate'
  | 'value_not_participant'
  | 'amounts_total_mismatch'
  | 'percentages_total_mismatch'
  | 'items_empty'
  | 'items_too_many'
  | 'items_total_mismatch'
  | 'item_id_invalid'
  | 'item_id_duplicate'
  | 'item_name_empty'
  | 'item_name_too_long'
  | 'item_price_invalid'
  | 'item_quantity_invalid'
  | 'item_amount_too_large'
  | 'item_sharing_invalid'
  | 'item_consumers_empty'
  | 'item_consumer_not_participant'
  | 'item_consumer_duplicate'
  | 'item_units_invalid'
  | 'item_units_mismatch'
  | 'item_too_small_to_share'

export type ItemField = 'id' | 'name' | 'price' | 'quantity' | 'sharing' | 'consumers'

export interface Issue {
  code: IssueCode
  /** A plain-English explanation. */
  message: string
  /** Which part of the expense it is about. */
  field: 'method' | 'total' | 'participants' | 'values' | 'items' | 'item'
  /** field 'item': which item (its index when it has no usable id) and which of its fields. */
  itemId?: string
  itemIndex?: number
  itemField?: ItemField
  /** The participants concerned (not in the group, without a value, on no item, owing nothing…). */
  participantIds?: string[]
  /**
   * amounts_total_mismatch: the amounts entered − the expense total; items_total_mismatch: the
   * items total − the expense total. Positive: they come to more.
   */
  differencePaise?: number
  /** percentages_total_mismatch: the percentages entered − 100%, in basis points. */
  differenceBasisPoints?: number
  /** item_units_mismatch: units given out so far, and the item's quantity. */
  unitsAssigned?: number
  quantity?: number
}

export type Calculation =
  | { ok: true; allocation: Allocation; summary: CalculationSummary }
  | { ok: false; issues: Issue[]; summary: CalculationSummary }

/* ---------- Largest-remainder rounding ---------- */

export interface Claim {
  participantId: string
  /** 1 for an equal share; units, basis points or shares otherwise. A positive whole number. */
  weight: number
}

/**
 * Divides `amountPaise` between the claims in proportion to their weights, in whole paise, with
 * largest-remainder rounding. `extras` counts the leftover paise each participant has received
 * so far in this expense; it is updated, and it breaks ties (fewest first, then lowest id).
 * Returns each claimant's amount, in claim order. The amounts always add up to `amountPaise`.
 */
export function apportion(amountPaise: number, claims: readonly Claim[], extras: Map<string, number> = new Map()): number[] {
  if (!isWhole(amountPaise) || amountPaise < 0) throw new RangeError(`Expected a whole, non-negative amount of paise, got ${amountPaise}`)
  if (claims.length === 0) throw new RangeError('Nobody to divide the amount between')
  let totalWeight = 0
  for (const c of claims) {
    if (!isWhole(c.weight) || c.weight < 1) throw new RangeError(`Expected a positive whole weight, got ${c.weight}`)
    totalWeight += c.weight
  }
  if (!isWhole(totalWeight)) throw new RangeError('Weights too large to divide exactly')
  const parts = claims.map((c, index) => {
    const exact = amountPaise * c.weight
    if (!isWhole(exact)) throw new RangeError('Amount too large to divide exactly')
    const remainder = exact % totalWeight
    // Exact: (exact − remainder) is a multiple of totalWeight.
    return { index, id: c.participantId, base: (exact - remainder) / totalWeight, remainder }
  })
  let leftover = amountPaise - parts.reduce((sum, p) => sum + p.base, 0)
  const order = [...parts].sort(
    (a, b) =>
      b.remainder - a.remainder ||
      (extras.get(a.id) ?? 0) - (extras.get(b.id) ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : a.index - b.index),
  )
  const amounts = parts.map((p) => p.base)
  for (const p of order) {
    if (leftover === 0) break
    amounts[p.index]! += 1
    extras.set(p.id, (extras.get(p.id) ?? 0) + 1)
    leftover -= 1
  }
  return amounts
}

/* ---------- Display ---------- */

/**
 * For display only, never for money: `partPaise` as a share of `totalPaise`, in tenths of a percent
 * (333 = 33.3%), rounded half up with integer arithmetic. Rounded percentages needn't add up to 100.
 */
export function percentTenths(partPaise: number, totalPaise: number): number {
  if (!isWhole(partPaise) || !isWhole(totalPaise) || partPaise < 0 || totalPaise <= 0) {
    throw new RangeError('Expected whole paise, and a total above zero')
  }
  const numerator = partPaise * 2000 + totalPaise
  const denominator = totalPaise * 2
  return (numerator - (numerator % denominator)) / denominator
}

/* ---------- The calculation ---------- */

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
const sumOf = (values: Iterable<number>) => {
  let total = 0
  for (const v of values) total += v
  return total
}

function summaryOf(summary: Pick<CalculationSummary, 'totalPaise' | 'allocatedPaise' | 'remainingPaise'> & Partial<CalculationSummary>): CalculationSummary {
  return { itemsTotalPaise: null, allocatedBasisPoints: null, remainingBasisPoints: null, totalShares: null, ...summary }
}

/** What has been checked for every method: the amount and who is in the expense. */
interface Checked {
  issues: Issue[]
  total: number
  totalValid: boolean
  /** Distinct, usable participant ids, in the order given. */
  ordered: string[]
  inSplit: Set<string>
  participantsValid: boolean
}

/** Validates and calculates an expense. Allocations are returned only when everything is valid. */
export function calculateExpense(input: ExpenseInput): Calculation {
  const issues: Issue[] = []
  const add = (issue: Issue) => issues.push(issue)
  const method: unknown = input?.method

  if (!SPLIT_METHODS.includes(method as SplitMethod)) add({ code: 'method_invalid', field: 'method', message: 'Choose how to split the expense.' })

  // The amount.
  const total = input?.totalPaise
  let totalValid = false
  if (!isWhole(total)) add({ code: 'total_invalid', field: 'total', message: 'The amount must be a whole number of paise.' })
  else if (total <= 0) add({ code: 'total_invalid', field: 'total', message: 'The amount must be more than zero.' })
  else if (total > MAX_EXPENSE_PAISE) add({ code: 'total_invalid', field: 'total', message: 'Keep it under ₹10,00,00,000.' })
  else totalValid = true

  // Who is in it.
  const participants = Array.isArray(input?.participants) ? input.participants : []
  const inSplit = new Set<string>()
  let participantsValid = true
  if (participants.length === 0) {
    add({ code: 'participants_empty', field: 'participants', message: 'Pick at least one person to split with.' })
    participantsValid = false
  } else if (participants.length > MAX_PARTICIPANTS) {
    add({ code: 'participants_too_many', field: 'participants', message: `An expense can have up to ${MAX_PARTICIPANTS} people.` })
    participantsValid = false
  }
  const notInGroup: string[] = []
  const group = input?.groupMemberIds ? new Set(input.groupMemberIds) : null
  for (const id of participants) {
    if (typeof id !== 'string' || id === '') {
      add({ code: 'participant_invalid', field: 'participants', message: 'Someone in the split is missing.' })
      participantsValid = false
    } else if (inSplit.has(id)) {
      add({ code: 'participant_duplicate', field: 'participants', message: 'Someone is in the split twice.', participantIds: [id] })
      participantsValid = false
    } else {
      inSplit.add(id)
      if (group && !group.has(id)) notInGroup.push(id)
    }
  }
  if (notInGroup.length) {
    add({ code: 'participant_not_in_group', field: 'participants', message: 'Everyone in the split must be in the group.', participantIds: notInGroup })
    participantsValid = false
  }
  const ordered = participants.filter((id, i) => typeof id === 'string' && id !== '' && participants.indexOf(id) === i)
  const checked: Checked = { issues, total, totalValid, ordered, inSplit, participantsValid }

  switch (method) {
    case 'SPLIT':
      return calculateEqual(checked)
    case 'UNEQUAL':
    case 'PERCENTAGE':
    case 'SHARES':
      return calculateByValues(input as ValueInput, checked)
    case 'DUTCH':
      return calculateDutch(input as DutchInput, checked)
    default:
      return { ok: false, issues, summary: summaryOf({ totalPaise: totalValid ? total : null, allocatedPaise: 0, remainingPaise: totalValid ? total : null }) }
  }
}

/* SPLIT: equal shares. */
function calculateEqual({ issues, total, totalValid, ordered, participantsValid }: Checked): Calculation {
  if (totalValid && participantsValid && total < ordered.length) {
    issues.push({ code: 'total_too_small', field: 'total', message: `That's too small to split between ${people(ordered.length)}.` })
  }
  if (issues.length) {
    return { ok: false, issues, summary: summaryOf({ totalPaise: totalValid ? total : null, allocatedPaise: 0, remainingPaise: totalValid ? total : null }) }
  }
  const amounts = apportion(total, ordered.map((participantId) => ({ participantId, weight: 1 })))
  return {
    ok: true,
    allocation: {
      method: 'SPLIT',
      totalPaise: total,
      participants: ordered.map((participantId, i) => ({ participantId, amountPaise: amounts[i]!, value: null, items: [] })),
      items: [],
    },
    summary: summaryOf({ totalPaise: total, allocatedPaise: total, remainingPaise: 0 }),
  }
}

const MISSING_VALUE: Record<ValueMethod, string> = {
  UNEQUAL: 'Enter how much each person owes.',
  PERCENTAGE: 'Enter a percentage for each person.',
  SHARES: 'Give each person a number of shares.',
}

/** Why a value can't be used for this method, or null if it can. */
function valueProblem(method: ValueMethod, value: unknown): string | null {
  switch (method) {
    case 'UNEQUAL':
      if (!isWhole(value)) return 'Amounts are whole paise.'
      if (value <= 0) return 'Enter more than zero, or leave them out of the split.'
      if (value > MAX_EXPENSE_PAISE) return 'Keep it under ₹10,00,00,000.'
      return null
    case 'PERCENTAGE':
      if (!isWhole(value)) return 'Percentages have at most two decimal places.'
      if (value <= 0) return 'Enter more than 0%, or leave them out of the split.'
      if (value > FULL_PERCENT_BASIS_POINTS) return "A percentage can't be more than 100%."
      return null
    case 'SHARES':
      if (!isWhole(value)) return 'Shares are whole numbers.'
      if (value < 1) return 'Give them at least one share, or leave them out of the split.'
      if (value > MAX_SHARES) return `Up to ${MAX_SHARES} shares each.`
      return null
  }
}

/* UNEQUAL, PERCENTAGE and SHARES: a value for each participant. */
function calculateByValues(input: ValueInput, { issues, total, totalValid, ordered, inSplit }: Checked): Calculation {
  const method = input.method
  const add = (issue: Issue) => issues.push(issue)

  // Who has a value: each person in the split once, nobody else.
  const given = new Map<string, unknown>()
  const strangers: string[] = []
  const twice = new Set<string>()
  let stranger = false
  for (const entry of Array.isArray(input.values) ? input.values : []) {
    const id: unknown = entry?.participantId
    if (typeof id !== 'string' || !inSplit.has(id)) {
      stranger = true
      if (typeof id === 'string' && !strangers.includes(id)) strangers.push(id)
    } else if (given.has(id)) {
      twice.add(id)
    } else {
      given.set(id, entry.value)
    }
  }
  if (stranger) {
    add({ code: 'value_not_participant', field: 'values', message: 'Only people in the split can have an amount, a percentage or shares.', ...(strangers.length ? { participantIds: strangers } : {}) })
  }
  if (twice.size) add({ code: 'value_duplicate', field: 'values', message: 'Someone has been given two values.', participantIds: ordered.filter((id) => twice.has(id)) })

  // Each person's value, in split order.
  const valid = new Map<string, number>()
  for (const id of ordered) {
    if (!given.has(id)) {
      add({ code: 'value_missing', field: 'values', message: MISSING_VALUE[method], participantIds: [id] })
      continue
    }
    const value = given.get(id)
    const problem = valueProblem(method, value)
    if (problem) add({ code: 'value_invalid', field: 'values', message: problem, participantIds: [id] })
    else valid.set(id, value as number)
  }
  const complete = ordered.length > 0 && valid.size === ordered.length
  const entered = sumOf(valid.values())

  // Do they add up?
  let summary: CalculationSummary
  const totalPaise = totalValid ? total : null
  if (method === 'UNEQUAL') {
    if (complete && totalValid && entered !== total) {
      add({
        code: 'amounts_total_mismatch',
        field: 'values',
        message: entered < total ? "The amounts come to less than the expense's total." : "The amounts come to more than the expense's total.",
        differencePaise: entered - total,
      })
    }
    summary = summaryOf({ totalPaise, allocatedPaise: entered, remainingPaise: totalValid ? total - entered : null })
  } else if (method === 'PERCENTAGE') {
    if (complete && entered !== FULL_PERCENT_BASIS_POINTS) {
      add({
        code: 'percentages_total_mismatch',
        field: 'values',
        message: entered < FULL_PERCENT_BASIS_POINTS ? 'The percentages add up to less than 100%.' : 'The percentages add up to more than 100%.',
        differenceBasisPoints: entered - FULL_PERCENT_BASIS_POINTS,
      })
    }
    summary = summaryOf({
      totalPaise,
      allocatedPaise: 0,
      remainingPaise: totalPaise,
      allocatedBasisPoints: entered,
      remainingBasisPoints: FULL_PERCENT_BASIS_POINTS - entered,
    })
  } else {
    summary = summaryOf({ totalPaise, allocatedPaise: 0, remainingPaise: totalPaise, totalShares: entered })
  }
  if (issues.length) return { ok: false, issues, summary }

  // Everything is valid: work out the amounts.
  const amounts =
    method === 'UNEQUAL' ? ordered.map((id) => valid.get(id)!) : apportion(total, ordered.map((participantId) => ({ participantId, weight: valid.get(participantId)! })))
  const owingNothing = ordered.filter((_, i) => amounts[i] === 0)
  if (owingNothing.length) {
    add({
      code: 'total_too_small',
      field: 'total',
      message: `That's too small to split this way: ${owingNothing.length === 1 ? 'someone' : people(owingNothing.length)} would owe nothing.`,
      participantIds: owingNothing,
    })
    return { ok: false, issues, summary }
  }
  return {
    ok: true,
    allocation: {
      method,
      totalPaise: total,
      participants: ordered.map((participantId, i) => ({ participantId, amountPaise: amounts[i]!, value: valid.get(participantId)!, items: [] })),
      items: [],
    },
    summary: { ...summary, allocatedPaise: total, remainingPaise: 0 },
  }
}

/* DUTCH: item by item. */
function calculateDutch(input: DutchInput, { issues, total, totalValid, ordered, inSplit, participantsValid }: Checked): Calculation {
  const add = (issue: Issue) => issues.push(issue)
  const items = Array.isArray(input.items) ? input.items : []
  if (items.length === 0) add({ code: 'items_empty', field: 'items', message: 'Add at least one item.' })
  else if (items.length > MAX_ITEMS) add({ code: 'items_too_many', field: 'items', message: `An expense can have up to ${MAX_ITEMS} items.` })

  const extras = new Map<string, number>()
  const itemAllocations: ItemAllocation[] = []
  const seenIds = new Set<string>()
  let itemsTotal = 0
  let anyPriced = false
  let allocated = 0
  let allItemsValid = items.length > 0 && items.length <= MAX_ITEMS

  items.forEach((item, index) => {
    const before = issues.length
    const itemId = typeof item?.id === 'string' && item.id !== '' ? item.id : undefined
    const at = { field: 'item' as const, itemIndex: index, ...(itemId ? { itemId } : {}) }

    if (!itemId) add({ ...at, code: 'item_id_invalid', itemField: 'id', message: 'This item has no id.' })
    else if (seenIds.has(itemId)) add({ ...at, code: 'item_id_duplicate', itemField: 'id', message: 'Two items have the same id.' })
    else seenIds.add(itemId)

    const name = typeof item?.name === 'string' ? item.name.trim() : ''
    if (!name) add({ ...at, code: 'item_name_empty', itemField: 'name', message: 'Name this item.' })
    else if ([...name].length > MAX_ITEM_NAME_LENGTH) add({ ...at, code: 'item_name_too_long', itemField: 'name', message: `Keep it under ${MAX_ITEM_NAME_LENGTH} characters.` })

    const price = item?.unitPricePaise
    const priceValid = isWhole(price) && price > 0 && price <= MAX_EXPENSE_PAISE
    if (!priceValid) {
      add({
        ...at,
        code: 'item_price_invalid',
        itemField: 'price',
        message: !isWhole(price) ? 'Prices are whole paise.' : price <= 0 ? 'The price must be more than zero.' : 'Keep it under ₹10,00,00,000.',
      })
    }
    const quantity = item?.quantity
    const quantityValid = Number.isSafeInteger(quantity) && quantity >= 1 && quantity <= MAX_ITEM_QUANTITY
    if (!quantityValid) add({ ...at, code: 'item_quantity_invalid', itemField: 'quantity', message: `Quantity is 1 to ${MAX_ITEM_QUANTITY}.` })

    let amount: number | null = null
    if (priceValid && quantityValid) {
      amount = price * quantity
      itemsTotal += amount
      anyPriced = true
      if (amount > MAX_EXPENSE_PAISE) add({ ...at, code: 'item_amount_too_large', itemField: 'price', message: 'This item comes to more than ₹10,00,00,000.' })
    }

    const sharing = item?.sharing
    if (sharing !== 'equal' && sharing !== 'units') add({ ...at, code: 'item_sharing_invalid', itemField: 'sharing', message: 'Say how this item is shared.' })

    // Who had it.
    const consumers = Array.isArray(item?.consumers) ? item.consumers : []
    const had = new Set<string>()
    let unitsAssigned = 0
    let consumersValid = true
    if (consumers.length === 0) {
      add({ ...at, code: 'item_consumers_empty', itemField: 'consumers', message: sharing === 'units' ? 'Say who had how many.' : 'Pick who had this.' })
      consumersValid = false
    }
    for (const c of consumers) {
      const id = c?.participantId
      if (typeof id !== 'string' || !inSplit.has(id)) {
        add({ ...at, code: 'item_consumer_not_participant', itemField: 'consumers', message: 'Only people in the split can have this item.', ...(typeof id === 'string' ? { participantIds: [id] } : {}) })
        consumersValid = false
        continue
      }
      if (had.has(id)) {
        add({ ...at, code: 'item_consumer_duplicate', itemField: 'consumers', message: 'Someone is on this item twice.', participantIds: [id] })
        consumersValid = false
        continue
      }
      had.add(id)
      if (sharing === 'units') {
        if (!Number.isSafeInteger(c.units) || (c.units as number) < 1 || (c.units as number) > MAX_ITEM_QUANTITY) {
          add({ ...at, code: 'item_units_invalid', itemField: 'consumers', message: `Units are whole numbers from 1 to ${MAX_ITEM_QUANTITY}.`, participantIds: [id] })
          consumersValid = false
        } else unitsAssigned += c.units as number
      } else if (sharing === 'equal' && c.units !== null && c.units !== undefined) {
        add({ ...at, code: 'item_units_invalid', itemField: 'consumers', message: 'An item shared equally has no units.', participantIds: [id] })
        consumersValid = false
      }
    }
    if (consumersValid && consumers.length > 0 && quantityValid) {
      if (sharing === 'units' && unitsAssigned !== quantity) {
        add({
          ...at,
          code: 'item_units_mismatch',
          itemField: 'consumers',
          message: unitsAssigned < quantity ? `${quantity - unitsAssigned} of ${quantity} still to assign.` : `That's ${unitsAssigned} of ${quantity}. Take ${unitsAssigned - quantity} away.`,
          unitsAssigned,
          quantity,
        })
      }
      if (sharing === 'equal' && amount !== null && amount < had.size) {
        add({ ...at, code: 'item_too_small_to_share', itemField: 'consumers', message: `Too small to share between ${people(had.size)}.` })
      }
    }

    if (issues.length > before || amount === null || !itemId || (sharing !== 'equal' && sharing !== 'units')) {
      allItemsValid = false
      return
    }
    // A complete item: divide it between the people who had it, in participant order.
    const claimants = ordered.filter((id) => had.has(id))
    const unitsOf = new Map(consumers.map((c) => [c.participantId, c.units]))
    const amounts = apportion(
      amount,
      claimants.map((participantId) => ({ participantId, weight: sharing === 'units' ? (unitsOf.get(participantId) as number) : 1 })),
      extras,
    )
    allocated += amount
    itemAllocations.push({
      itemId,
      amountPaise: amount,
      shares: claimants.map((participantId, i) => ({ participantId, units: sharing === 'units' ? (unitsOf.get(participantId) as number) : null, amountPaise: amounts[i]! })),
    })
  })

  // The items against the expense amount, and everyone in the split on an item.
  if (allItemsValid && totalValid && itemsTotal !== total) {
    const difference = itemsTotal - total
    add({
      code: 'items_total_mismatch',
      field: 'items',
      message: difference < 0 ? "The items come to less than the expense's total." : "The items come to more than the expense's total.",
      differencePaise: difference,
    })
  }
  if (allItemsValid && participantsValid) {
    const onItems = new Set(itemAllocations.flatMap((i) => i.shares.map((s) => s.participantId)))
    const without = ordered.filter((id) => !onItems.has(id))
    if (without.length) {
      add({ code: 'participant_without_items', field: 'participants', message: 'Everyone in the split must have had at least one item.', participantIds: without })
    }
  }

  const summary = summaryOf({
    totalPaise: totalValid ? total : null,
    itemsTotalPaise: anyPriced ? itemsTotal : null,
    allocatedPaise: allocated,
    remainingPaise: totalValid ? total - allocated : null,
  })
  if (issues.length) return { ok: false, issues, summary }

  const byParticipant = new Map(ordered.map((id) => [id, { participantId: id, amountPaise: 0, value: null, items: [] as ParticipantAllocation['items'] }]))
  for (const item of itemAllocations) {
    for (const share of item.shares) {
      const row = byParticipant.get(share.participantId)!
      row.amountPaise += share.amountPaise
      row.items.push({ itemId: item.itemId, units: share.units, amountPaise: share.amountPaise })
    }
  }
  return {
    ok: true,
    allocation: { method: 'DUTCH', totalPaise: total, participants: ordered.map((id) => byParticipant.get(id)!), items: itemAllocations },
    summary,
  }
}

/* ---------- Refunds ---------- */

export interface RefundClaim {
  participantId: string
  /** What is still refundable to this person: their share of the expense, less what has already been refunded to them. */
  refundablePaise: number
}

/**
 * Divides a refund of `amountPaise` between the people it is for, in proportion to what is still
 * refundable to each, in whole paise, with largest-remainder rounding (ties: lowest id). Uses
 * BigInt, so any amounts up to the expense limit divide exactly. Nobody gets more than is
 * refundable to them, and the amounts add up to `amountPaise`; a person whose part rounds to zero
 * gets 0 (leave them out of the refund). Returns each person's amount, in claim order.
 */
export function splitRefund(amountPaise: number, claims: readonly RefundClaim[]): number[] {
  if (!isWhole(amountPaise) || amountPaise < 1) throw new RangeError(`Expected a whole amount of paise above zero, got ${amountPaise}`)
  if (claims.length === 0) throw new RangeError('Nobody to refund')
  let total = 0n
  for (const c of claims) {
    if (!isWhole(c.refundablePaise) || c.refundablePaise < 1) throw new RangeError(`Expected a positive refundable amount, got ${c.refundablePaise}`)
    total += BigInt(c.refundablePaise)
  }
  const amount = BigInt(amountPaise)
  if (amount > total) throw new RangeError('The refund is more than is refundable')
  const parts = claims.map((c, index) => {
    const exact = amount * BigInt(c.refundablePaise)
    const remainder = exact % total
    return { index, id: c.participantId, base: (exact - remainder) / total, remainder }
  })
  let leftover = amount - parts.reduce((sum, p) => sum + p.base, 0n)
  const order = [...parts].sort((a, b) => (a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : a.index - b.index))
  const amounts = parts.map((p) => p.base)
  for (const p of order) {
    if (leftover === 0n) break
    amounts[p.index]! += 1n
    leftover -= 1n
  }
  return amounts.map(Number)
}
