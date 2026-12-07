/**
 * Pocky's expense splitting engine: the one implementation of how an expense is divided.
 *
 * The app runs it for the live preview (src/lib/expenses.ts) and the create-group-expense Edge
 * Function runs it again before saving, so what people see is exactly what is stored. It has no
 * imports and does no I/O, so the browser and Deno run this same file.
 *
 * Two methods, and only two:
 *   SPLIT  the total divided equally between the participants.
 *   DUTCH  item by item: each item's cost is divided between only the people who had it, equally,
 *          or by how many units each had. A person's amount is the sum of their item amounts.
 *
 * Money is always an integer number of paise. Every division uses largest-remainder rounding
 * with integer arithmetic only (no floating point):
 *   1. each claimant gets floor(amount × weight / total weight);
 *   2. the paise left over go one each to the largest remainders;
 *   3. ties go to whoever has received the fewest leftover paise so far in this expense, then to
 *      the lowest participant id.
 * So allocations always add up exactly, never go negative, never reach someone who didn't have
 * the item, and depend only on the input: not on the order participants were picked in.
 */

/* ---------- Limits ---------- */

/** ₹10 crore. */
export const MAX_EXPENSE_PAISE = 10_000_000_000
export const MAX_PARTICIPANTS = 100
export const MAX_ITEMS = 100
export const MAX_ITEM_QUANTITY = 999
export const MAX_ITEM_NAME_LENGTH = 60

/* ---------- Input ---------- */

export type SplitMethod = 'SPLIT' | 'DUTCH'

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

export interface DutchInput extends CommonInput {
  method: 'DUTCH'
  items: ItemInput[]
}

export type ExpenseInput = SplitInput | DutchInput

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
  /** DUTCH: what this person had and their part of each, in item order. */
  items: { itemId: string; units: number | null; amountPaise: number }[]
}

export interface Allocation {
  method: SplitMethod
  totalPaise: number
  /** In participant order. */
  participants: ParticipantAllocation[]
  /** DUTCH: in item order. SPLIT: none. */
  items: ItemAllocation[]
}

export interface CalculationSummary {
  /** The expense amount, if it is a valid amount. */
  totalPaise: number | null
  /** DUTCH: what the items with a valid price and quantity come to. */
  itemsTotalPaise: number | null
  /** What is shared out: SPLIT the total once valid; DUTCH the items that are complete. */
  allocatedPaise: number
  /** Total − allocated, when the total is valid (negative: the items come to more). */
  remainingPaise: number | null
}

export type IssueCode =
  | 'total_invalid'
  | 'total_too_small'
  | 'participants_empty'
  | 'participants_too_many'
  | 'participant_invalid'
  | 'participant_duplicate'
  | 'participant_not_in_group'
  | 'participant_without_items'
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
  field: 'total' | 'participants' | 'items' | 'item'
  /** field 'item': which item (its index when it has no usable id) and which of its fields. */
  itemId?: string
  itemIndex?: number
  itemField?: ItemField
  /** The participants concerned (not in the group, on no item…). */
  participantIds?: string[]
  /** items_total_mismatch: items total − expense total (positive: the items come to more). */
  differencePaise?: number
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
  /** 1 for an equal share; units for a share by quantity. A positive whole number. */
  weight: number
}

/**
 * Divides `amountPaise` between the claims in proportion to their weights, in whole paise, with
 * largest-remainder rounding. `extras` counts the leftover paise each participant has received
 * so far in this expense; it is updated, and it breaks ties (fewest first, then lowest id).
 * Returns each claimant's amount, in claim order. The amounts always add up to `amountPaise`.
 */
export function apportion(amountPaise: number, claims: readonly Claim[], extras: Map<string, number> = new Map()): number[] {
  if (!isWholePaise(amountPaise) || amountPaise < 0) throw new RangeError(`Expected a whole, non-negative amount of paise, got ${amountPaise}`)
  if (claims.length === 0) throw new RangeError('Nobody to divide the amount between')
  let totalWeight = 0
  for (const c of claims) {
    if (!Number.isSafeInteger(c.weight) || c.weight < 1) throw new RangeError(`Expected a positive whole weight, got ${c.weight}`)
    totalWeight += c.weight
  }
  const parts = claims.map((c, index) => {
    const exact = amountPaise * c.weight
    if (!Number.isSafeInteger(exact)) throw new RangeError('Amount too large to divide exactly')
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
  if (!isWholePaise(partPaise) || !isWholePaise(totalPaise) || partPaise < 0 || totalPaise <= 0) {
    throw new RangeError('Expected whole paise, and a total above zero')
  }
  const numerator = partPaise * 2000 + totalPaise
  const denominator = totalPaise * 2
  return (numerator - (numerator % denominator)) / denominator
}

/* ---------- The calculation ---------- */

function isWholePaise(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/** Validates and calculates an expense. Allocations are returned only when everything is valid. */
export function calculateExpense(input: ExpenseInput): Calculation {
  const issues: Issue[] = []
  const add = (issue: Issue) => issues.push(issue)

  // The amount.
  const total = input.totalPaise
  let totalValid = false
  if (!isWholePaise(total)) add({ code: 'total_invalid', field: 'total', message: 'The amount must be a whole number of paise.' })
  else if (total <= 0) add({ code: 'total_invalid', field: 'total', message: 'The amount must be more than zero.' })
  else if (total > MAX_EXPENSE_PAISE) add({ code: 'total_invalid', field: 'total', message: 'Keep it under ₹10,00,00,000.' })
  else totalValid = true

  // Who is in it.
  const participants = Array.isArray(input.participants) ? input.participants : []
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
  const group = input.groupMemberIds ? new Set(input.groupMemberIds) : null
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
    add({ code: 'participant_not_in_group', field: 'participants', message: "Everyone in the split must be in the group.", participantIds: notInGroup })
    participantsValid = false
  }
  const ordered = participants.filter((id, i) => typeof id === 'string' && id !== '' && participants.indexOf(id) === i)

  if (input.method === 'SPLIT') {
    if (totalValid && participantsValid && total < ordered.length) {
      add({ code: 'total_too_small', field: 'total', message: `That's too small to split between ${people(ordered.length)}.` })
    }
    if (issues.length) {
      return { ok: false, issues, summary: { totalPaise: totalValid ? total : null, itemsTotalPaise: null, allocatedPaise: 0, remainingPaise: totalValid ? total : null } }
    }
    const amounts = apportion(total, ordered.map((participantId) => ({ participantId, weight: 1 })))
    return {
      ok: true,
      allocation: {
        method: 'SPLIT',
        totalPaise: total,
        participants: ordered.map((participantId, i) => ({ participantId, amountPaise: amounts[i]!, items: [] })),
        items: [],
      },
      summary: { totalPaise: total, itemsTotalPaise: null, allocatedPaise: total, remainingPaise: 0 },
    }
  }

  // DUTCH: the items.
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
    const priceValid = isWholePaise(price) && price > 0 && price <= MAX_EXPENSE_PAISE
    if (!priceValid) {
      add({
        ...at,
        code: 'item_price_invalid',
        itemField: 'price',
        message: !isWholePaise(price) ? 'Prices are whole paise.' : price <= 0 ? 'The price must be more than zero.' : 'Keep it under ₹10,00,00,000.',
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

  const summary: CalculationSummary = {
    totalPaise: totalValid ? total : null,
    itemsTotalPaise: anyPriced ? itemsTotal : null,
    allocatedPaise: allocated,
    remainingPaise: totalValid ? total - allocated : null,
  }
  if (issues.length) return { ok: false, issues, summary }

  const byParticipant = new Map(ordered.map((id) => [id, { participantId: id, amountPaise: 0, items: [] as ParticipantAllocation['items'] }]))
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
