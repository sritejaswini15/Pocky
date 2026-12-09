/**
 * Pocky's bill splitter (Phase 7B): how a receipt's bill is divided between the people who were
 * there, item by item, with its taxes, charges, discounts and round-off.
 *
 * The app runs it for the live preview (src/lib/receiptSplit.ts) and the split-receipt Edge
 * Function runs it again, on the receipt as stored, before the group expense is saved, so what
 * people see is exactly what is stored. It has no imports and does no I/O: the browser and Deno
 * run this same file.
 *
 * The bill is a confirmed receipt: its items (each line's amount as printed), its taxes, charges,
 * fees and discounts, its round-off and its total.
 *
 *   1. Items. Each item is divided between the people who had it:
 *        equal    equally;
 *        units    by how many each had (3 × Lassi as 2 and 1), for a whole quantity;
 *        weights  by custom weights (2 and 1: two thirds and a third).
 *      Someone's subtotal is what their parts of the items come to.
 *   2. Charges. Taxes (GST, VAT…), service charges and discounts are divided in proportion to the
 *      subtotals. So are delivery fees, packing fees and other fees, unless the person splitting
 *      chooses to divide one equally between everyone in the bill. A tax that is included in the
 *      prices is already in the items, so it isn't added again.
 *   3. Round-off, and what the lines don't explain. The bill's total is what was paid. When items
 *      + charges − discounts ± round-off come to something else (a tax that wasn't printed or
 *      read, say), the difference is a line of its own, "Not itemised on the bill", divided in
 *      proportion like the round-off. The preview says so.
 *   4. Everyone's amount is their subtotal plus their part of each charge. Every line is divided
 *      in full, in whole paise, so together they come to exactly the bill's total.
 *
 * Who is in the bill is chosen: anyone in the group who isn't picked is left out and owes nothing.
 * Everyone picked must have had at least one item, and every item with an amount must be given to
 * someone (a ₹0 line needn't be).
 *
 * Rounding: largest remainder, in integer arithmetic (BigInt, so ₹10 crore lines divide exactly).
 * Each person gets floor(amount × weight ÷ total weight); the paise left over go one each to the
 * largest remainders. Ties go to whoever has had the fewest leftover paise so far on this bill
 * (counted apart for amounts added and amounts taken off), then to the lowest participant id. So
 * the result depends only on the input, never on the order people were picked in.
 */

/* ---------- Limits ---------- */

/** Groups keep their books in rupees: only a bill in rupees can be split in one. */
export const SPLIT_CURRENCY = 'INR'
/** ₹10 crore, in paise. */
export const MAX_BILL_PAISE = 10_000_000_000
export const MAX_BILL_ITEMS = 300
export const MAX_BILL_CHARGES = 40
export const MAX_BILL_PARTICIPANTS = 100
/** By quantity: whole quantities up to this. By weight: weights from 1 to this. */
export const MAX_ITEM_WEIGHT = 999
const MAX_QUANTITY = 100_000

/* ---------- The bill ---------- */

export const BILL_CHARGE_KINDS = ['tax', 'service_charge', 'delivery_fee', 'packing_fee', 'other_fee', 'discount'] as const
export type BillChargeKind = (typeof BILL_CHARGE_KINDS)[number]

/** The fees whose division the person splitting chooses: in proportion, or equally. */
export const FIXED_FEE_KINDS = ['delivery_fee', 'packing_fee', 'other_fee'] as const
export type FixedFeeKind = (typeof FIXED_FEE_KINDS)[number]
export const isFixedFee = (kind: unknown): kind is FixedFeeKind => kind === 'delivery_fee' || kind === 'packing_fee' || kind === 'other_fee'

/** A line of the split other than an item: a charge from the bill, the round-off, or the difference. */
export type ChargeLineKind = BillChargeKind | 'round_off' | 'difference'
export const CHARGE_LINE_KINDS: readonly ChargeLineKind[] = [...BILL_CHARGE_KINDS, 'round_off', 'difference']

/** What a line is called when the bill printed no label for it (the database uses the same names). */
export const CHARGE_LINE_NAMES: Record<ChargeLineKind, string> = {
  tax: 'Tax',
  service_charge: 'Service charge',
  delivery_fee: 'Delivery fee',
  packing_fee: 'Packing fee',
  other_fee: 'Fee',
  discount: 'Discount',
  round_off: 'Round-off',
  difference: 'Not itemised on the bill',
}

export interface BillItem {
  /** Unique within the bill. */
  id: string
  name: string
  /** As printed, up to three decimal places (0.535 kg); null when none was printed (one). */
  quantity: number | null
  /** The line's amount as printed, in paise. Usually positive; may be 0 (on the house) or negative. */
  amountPaise: number
}

export interface BillCharge {
  /** Unique within the bill. */
  id: string
  kind: BillChargeKind
  label: string
  /** As printed, in paise, never negative: a discount is taken off by being a discount. */
  amountPaise: number
  /** A tax already in the prices (printed for information). Only a tax can be. */
  included: boolean
}

export interface Bill {
  /** A three-letter code: only INR can be split. */
  currency: string | null
  items: BillItem[]
  charges: BillCharge[]
  /** Added to the bill (negative: taken off). Null when none was printed. */
  roundOffPaise: number | null
  /** What was paid: more than zero. */
  totalPaise: number
}

/* ---------- Input: who had what ---------- */

/** How an item is divided between the people who had it. */
export type ItemSharing = 'equal' | 'units' | 'weights'
export const ITEM_SHARINGS: readonly ItemSharing[] = ['equal', 'units', 'weights']

/** How a delivery, packing or other fee is divided. */
export type FeeDistribution = 'proportional' | 'equal'

export interface ItemAssignment {
  itemId: string
  sharing: ItemSharing
  /**
   * Who had it. units: how many each had (together, the item's quantity); weights: each one's
   * weight (1 to MAX_ITEM_WEIGHT); equal: null. Nobody: the item isn't given to anyone yet.
   */
  people: { participantId: string; weight: number | null }[]
}

export interface FeeChoice {
  /** A delivery, packing or other fee of the bill. */
  chargeId: string
  distribution: FeeDistribution
}

export interface BillSplitInput {
  bill: Bill
  /** Who is in the bill (participant ids), in display order. Anyone else is left out of it. */
  participants: string[]
  /** One per item that has been given to someone; items without one aren't given to anyone yet. */
  assignments: ItemAssignment[]
  /** How fees are divided; a fee without a choice is divided in proportion. */
  fees?: FeeChoice[]
  /** When given, everyone in the bill must be one of these (the group's current and invited members). */
  groupMemberIds?: readonly string[]
}

/* ---------- Output ---------- */

export interface ItemShare {
  participantId: string
  /** units or weights: their number. equal: null. */
  weight: number | null
  amountPaise: number
}

export interface ItemSplit {
  itemId: string
  amountPaise: number
  /** null: nobody had it (only possible for a ₹0 line). */
  sharing: ItemSharing | null
  /** In participant order. They add up to the item's amount. */
  shares: ItemShare[]
}

export interface ChargeSplit {
  /** The bill's charge; null for the round-off and the difference. */
  chargeId: string | null
  kind: ChargeLineKind
  label: string
  /** What it adds to the bill: negative for a discount, and for a round-off or difference down. */
  amountPaise: number
  distribution: FeeDistribution
  /** Everyone in the bill, in participant order (some may be 0). They add up to the amount. */
  shares: { participantId: string; amountPaise: number }[]
}

/** One person's part of the bill, line by line: what the preview shows. */
export interface PersonSplit {
  participantId: string
  /** Their parts of the items they had, in bill order. */
  items: { itemId: string; weight: number | null; amountPaise: number }[]
  subtotalPaise: number
  /** Their part of the taxes (GST…). */
  taxPaise: number
  serviceChargePaise: number
  /** Their part of the delivery, packing and other fees. */
  feesPaise: number
  /** Their part of the discounts: zero or less. */
  discountPaise: number
  roundOffPaise: number
  /** Their part of what the bill's lines don't explain. */
  unitemisedPaise: number
  /** What they owe: all of the above. More than zero. */
  totalPaise: number
}

export interface BillSplit {
  totalPaise: number
  /** In participant order. Their totals add up to the bill's total. */
  participants: PersonSplit[]
  /** Every item of the bill, in bill order. */
  items: ItemSplit[]
  /** The charges that change the bill (not included taxes, not ₹0 ones), in bill order, then the round-off, then the difference. */
  charges: ChargeSplit[]
}

export interface BillSplitSummary {
  /** The bill's total, when the bill itself is valid. */
  totalPaise: number | null
  /** What the items come to. */
  itemsPaise: number | null
  /** Taxes already in the prices: shown, not added. */
  includedTaxPaise: number
  /** The total − what the bill's lines come to (the "Not itemised on the bill" line). */
  differencePaise: number | null
  /** Items with an amount that nobody has been given yet, in bill order. */
  unassignedItemIds: string[]
  unassignedPaise: number
  /** What each participant's parts of the items given out so far come to. */
  subtotals: Record<string, number>
}

export type BillIssueCode =
  | 'bill_invalid'
  | 'currency_not_supported'
  | 'participants_empty'
  | 'participants_too_many'
  | 'participant_invalid'
  | 'participant_duplicate'
  | 'participant_not_in_group'
  | 'participant_without_items'
  | 'participant_subtotal_negative'
  | 'participant_total_not_positive'
  | 'items_total_not_positive'
  | 'assignment_invalid'
  | 'assignment_item_unknown'
  | 'assignment_duplicate'
  | 'item_sharing_invalid'
  | 'item_person_not_participant'
  | 'item_person_duplicate'
  | 'item_weight_invalid'
  | 'item_units_unavailable'
  | 'item_units_mismatch'
  | 'item_unassigned'
  | 'fee_choice_invalid'
  | 'fee_choice_duplicate'

export interface BillIssue {
  code: BillIssueCode
  /** A plain-English explanation. */
  message: string
  /** Which part of the split it is about. */
  field: 'bill' | 'participants' | 'item' | 'fees'
  itemId?: string
  chargeId?: string
  /** The participants concerned. */
  participantIds?: string[]
  /** item_units_mismatch: units given out, and the item's quantity. */
  unitsAssigned?: number
  quantity?: number
}

export type BillSplitResult =
  | { ok: true; split: BillSplit; summary: BillSplitSummary }
  | { ok: false; issues: BillIssue[]; summary: BillSplitSummary }

/* ---------- Largest-remainder rounding ---------- */

/** Leftover paise each person has had so far on this bill: for amounts added, and amounts taken off. */
export interface LeftoverTally {
  up: Map<string, number>
  down: Map<string, number>
}

export const newTally = (): LeftoverTally => ({ up: new Map(), down: new Map() })

export interface WeightedClaim {
  participantId: string
  /** Zero or more; together more than zero. */
  weight: bigint
}

/**
 * Divides `amountPaise` (negative: an amount taken off) between the claims in proportion to their
 * weights, in whole paise, by largest remainder. Ties: fewest leftover paise so far in `tally` (it
 * is updated), then the lowest id. Returns each claim's amount, in claim order, all with the
 * amount's sign; they add up to `amountPaise` exactly. A claim with weight 0 gets 0.
 */
export function divideAmount(amountPaise: number, claims: readonly WeightedClaim[], tally: LeftoverTally = newTally()): number[] {
  if (!isWhole(amountPaise)) throw new RangeError(`Expected a whole amount of paise, got ${amountPaise}`)
  if (claims.length === 0) throw new RangeError('Nobody to divide the amount between')
  let total = 0n
  for (const c of claims) {
    if (typeof c.weight !== 'bigint' || c.weight < 0n) throw new RangeError('Expected weights of zero or more')
    total += c.weight
  }
  if (total === 0n) throw new RangeError('Expected the weights to come to more than zero')
  const negative = amountPaise < 0
  const amount = BigInt(Math.abs(amountPaise))
  const extras = negative ? tally.down : tally.up
  const parts = claims.map((c, index) => {
    const exact = amount * c.weight
    return { index, id: c.participantId, base: exact / total, remainder: exact % total }
  })
  let leftover = amount
  for (const p of parts) leftover -= p.base
  const order = [...parts].sort(
    (a, b) =>
      (a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : 0) ||
      (extras.get(a.id) ?? 0) - (extras.get(b.id) ?? 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : a.index - b.index),
  )
  const amounts = parts.map((p) => p.base)
  for (const p of order) {
    if (leftover === 0n) break
    amounts[p.index]! += 1n
    extras.set(p.id, (extras.get(p.id) ?? 0) + 1)
    leftover -= 1n
  }
  return amounts.map((a) => (a === 0n ? 0 : negative ? -Number(a) : Number(a)))
}

/* ---------- Checking the bill ---------- */

function isWhole(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

const isId = (value: unknown): value is string => typeof value === 'string' && value !== ''
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

/** What a charge adds to the bill: a discount takes its amount off; an included tax adds nothing. */
export function chargeEffect(charge: Pick<BillCharge, 'kind' | 'amountPaise' | 'included'>): number {
  if (charge.included) return 0
  return charge.kind === 'discount' ? -charge.amountPaise : charge.amountPaise
}

/** The bill's own problems: it has to be complete and in rupees before anything can be divided. */
function billIssues(bill: unknown): BillIssue[] {
  const issues: BillIssue[] = []
  const bad = (message: string, extra: Partial<BillIssue> = {}) => issues.push({ code: 'bill_invalid', field: 'bill', message, ...extra })
  if (!isObject(bill)) {
    bad('There is no bill to split.')
    return issues
  }
  if (bill.currency !== SPLIT_CURRENCY) {
    issues.push({ code: 'currency_not_supported', field: 'bill', message: 'Only a bill in rupees can be split in a group: groups keep their books in rupees.' })
  }
  if (!isWhole(bill.totalPaise) || bill.totalPaise <= 0 || bill.totalPaise > MAX_BILL_PAISE) bad("The bill's total must be more than zero.")
  if (bill.roundOffPaise !== null && (!isWhole(bill.roundOffPaise) || Math.abs(bill.roundOffPaise) > MAX_BILL_PAISE)) bad("The bill's round-off isn't a valid amount.")

  const items = Array.isArray(bill.items) ? bill.items : null
  if (!items || items.length === 0) bad('The bill has no items.')
  else if (items.length > MAX_BILL_ITEMS) bad(`A bill can have up to ${MAX_BILL_ITEMS} items.`)
  const itemIds = new Set<string>()
  for (const [index, item] of (items ?? []).entries()) {
    const ok =
      isObject(item) &&
      isId(item.id) &&
      !itemIds.has(item.id) &&
      typeof item.name === 'string' &&
      (item.quantity === null || (typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0 && item.quantity <= MAX_QUANTITY)) &&
      isWhole(item.amountPaise) &&
      Math.abs(item.amountPaise) <= MAX_BILL_PAISE
    if (!ok) bad(`Item ${index + 1} of the bill isn't complete.`, isObject(item) && isId(item.id) ? { itemId: item.id } : {})
    else itemIds.add(item.id as string)
  }

  const charges = Array.isArray(bill.charges) ? bill.charges : null
  if (!charges) bad("The bill's charges are missing.")
  else if (charges.length > MAX_BILL_CHARGES) bad(`A bill can have up to ${MAX_BILL_CHARGES} taxes, charges and discounts.`)
  const chargeIds = new Set<string>()
  for (const [index, charge] of (charges ?? []).entries()) {
    const ok =
      isObject(charge) &&
      isId(charge.id) &&
      !chargeIds.has(charge.id) &&
      (BILL_CHARGE_KINDS as readonly unknown[]).includes(charge.kind) &&
      typeof charge.label === 'string' &&
      isWhole(charge.amountPaise) &&
      charge.amountPaise >= 0 &&
      charge.amountPaise <= MAX_BILL_PAISE &&
      typeof charge.included === 'boolean' &&
      (!charge.included || charge.kind === 'tax')
    if (!ok) bad(`Charge ${index + 1} of the bill isn't complete.`, isObject(charge) && isId(charge.id) ? { chargeId: charge.id } : {})
    else chargeIds.add(charge.id as string)
  }
  return issues
}

/* ---------- The split ---------- */

/** Validates and calculates a bill's split. The split is returned only when everything is valid. */
export function splitBill(input: BillSplitInput): BillSplitResult {
  const issues: BillIssue[] = []
  const add = (issue: BillIssue) => issues.push(issue)
  const summary: BillSplitSummary = {
    totalPaise: null,
    itemsPaise: null,
    includedTaxPaise: 0,
    differencePaise: null,
    unassignedItemIds: [],
    unassignedPaise: 0,
    subtotals: {},
  }

  // The bill: nothing can be divided until it is complete.
  const bill = input?.bill
  const problems = billIssues(bill)
  const billUsable = !problems.some((p) => p.code === 'bill_invalid')
  issues.push(...problems)
  if (!billUsable) return { ok: false, issues, summary }

  const itemsPaise = bill.items.reduce((sum, i) => sum + i.amountPaise, 0)
  const linesPaise = itemsPaise + bill.charges.reduce((sum, c) => sum + chargeEffect(c), 0) + (bill.roundOffPaise ?? 0)
  summary.totalPaise = bill.totalPaise
  summary.itemsPaise = itemsPaise
  summary.includedTaxPaise = bill.charges.filter((c) => c.included).reduce((sum, c) => sum + c.amountPaise, 0)
  summary.differencePaise = bill.totalPaise - linesPaise

  // Who is in the bill.
  const participants = Array.isArray(input.participants) ? input.participants : []
  const inBill = new Set<string>()
  let participantsValid = true
  if (participants.length === 0) {
    add({ code: 'participants_empty', field: 'participants', message: 'Pick who was there: at least one person.' })
    participantsValid = false
  } else if (participants.length > MAX_BILL_PARTICIPANTS) {
    add({ code: 'participants_too_many', field: 'participants', message: `A bill can be split between up to ${MAX_BILL_PARTICIPANTS} people.` })
    participantsValid = false
  }
  const group = input.groupMemberIds ? new Set(input.groupMemberIds) : null
  const notInGroup: string[] = []
  for (const id of participants) {
    if (!isId(id)) {
      add({ code: 'participant_invalid', field: 'participants', message: 'Someone in the bill is missing.' })
      participantsValid = false
    } else if (inBill.has(id)) {
      add({ code: 'participant_duplicate', field: 'participants', message: 'Someone is in the bill twice.', participantIds: [id] })
      participantsValid = false
    } else {
      inBill.add(id)
      if (group && !group.has(id)) notInGroup.push(id)
    }
  }
  if (notInGroup.length) {
    add({ code: 'participant_not_in_group', field: 'participants', message: 'Everyone in the bill must be in the group.', participantIds: notInGroup })
    participantsValid = false
  }
  const ordered = participants.filter((id, i) => isId(id) && participants.indexOf(id) === i)

  // Who had what.
  const itemById = new Map(bill.items.map((i) => [i.id, i]))
  const assigned = new Map<string, { sharing: ItemSharing; weightOf: Map<string, number | null> }>()
  const attempted = new Set<string>()
  let assignmentsValid = true
  for (const a of Array.isArray(input.assignments) ? input.assignments : []) {
    if (!isObject(a) || !isId(a.itemId) || !Array.isArray(a.people)) {
      add({ code: 'assignment_invalid', field: 'item', message: 'Say who had each item.' })
      assignmentsValid = false
      continue
    }
    const item = itemById.get(a.itemId)
    const at = { field: 'item' as const, itemId: a.itemId }
    if (!item) {
      add({ ...at, code: 'assignment_item_unknown', message: "That item isn't on the bill any more." })
      assignmentsValid = false
      continue
    }
    if (attempted.has(item.id) || assigned.has(item.id)) {
      add({ ...at, code: 'assignment_duplicate', message: 'This item has been given out twice.' })
      assignmentsValid = false
      continue
    }
    const before = issues.length
    const sharing = a.sharing
    if (!(ITEM_SHARINGS as readonly unknown[]).includes(sharing)) add({ ...at, code: 'item_sharing_invalid', message: 'Say how this item is shared.' })
    if (a.people.length === 0) {
      // Nobody has it (yet): it isn't given out.
      if (issues.length > before) assignmentsValid = false
      continue
    }
    attempted.add(item.id)

    const weightOf = new Map<string, number | null>()
    for (const person of a.people as unknown[]) {
      const id = isObject(person) ? person.participantId : undefined
      if (!isId(id) || !inBill.has(id)) {
        add({ ...at, code: 'item_person_not_participant', message: 'Only people in the bill can have this item.', ...(isId(id) ? { participantIds: [id] } : {}) })
        continue
      }
      if (weightOf.has(id)) {
        add({ ...at, code: 'item_person_duplicate', message: 'Someone is on this item twice.', participantIds: [id] })
        continue
      }
      const weight = (person as { weight?: unknown }).weight
      if (sharing === 'equal') {
        if (weight !== null && weight !== undefined) add({ ...at, code: 'item_weight_invalid', message: 'An item shared equally has no weights.', participantIds: [id] })
        weightOf.set(id, null)
      } else {
        if (!isWhole(weight) || weight < 1 || weight > MAX_ITEM_WEIGHT) {
          add({
            ...at,
            code: 'item_weight_invalid',
            message: sharing === 'units' ? `Say how many each person had: 1 to ${MAX_ITEM_WEIGHT}.` : `Weights are whole numbers from 1 to ${MAX_ITEM_WEIGHT}.`,
            participantIds: [id],
          })
        }
        weightOf.set(id, isWhole(weight) ? weight : null)
      }
    }
    if (sharing === 'units') {
      const quantity = item.quantity ?? 1
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_ITEM_WEIGHT) {
        add({ ...at, code: 'item_units_unavailable', message: 'Only an item with a whole quantity can be split by quantity. Split it by weight instead.' })
      } else if (issues.length === before) {
        const unitsAssigned = [...weightOf.values()].reduce<number>((sum, w) => sum + (w ?? 0), 0)
        if (unitsAssigned !== quantity) {
          add({
            ...at,
            code: 'item_units_mismatch',
            message: unitsAssigned < quantity ? `${quantity - unitsAssigned} of ${quantity} still to give out.` : `That's ${unitsAssigned} of ${quantity}. Take ${unitsAssigned - quantity} away.`,
            unitsAssigned,
            quantity,
          })
        }
      }
    }
    if (issues.length > before) {
      assignmentsValid = false
      continue
    }
    assigned.set(item.id, { sharing: sharing as ItemSharing, weightOf })
  }

  // Items nobody has been given yet (a ₹0 line needn't be).
  for (const item of bill.items) {
    if (item.amountPaise === 0 || assigned.has(item.id) || attempted.has(item.id)) continue
    summary.unassignedItemIds.push(item.id)
    summary.unassignedPaise += item.amountPaise
    add({ code: 'item_unassigned', field: 'item', itemId: item.id, message: 'Give this item to someone.' })
  }

  // How the fees are divided.
  const chargeById = new Map(bill.charges.map((c) => [c.id, c]))
  const distributionOf = new Map<string, FeeDistribution>()
  for (const f of Array.isArray(input.fees) ? input.fees : []) {
    const charge = isObject(f) && isId(f.chargeId) ? chargeById.get(f.chargeId) : undefined
    const chargeId = isObject(f) && isId(f.chargeId) ? { chargeId: f.chargeId } : {}
    if (!charge || charge.included || !isFixedFee(charge.kind) || (f.distribution !== 'proportional' && f.distribution !== 'equal')) {
      add({ code: 'fee_choice_invalid', field: 'fees', message: 'Only delivery, packing and other fees can be divided equally.', ...chargeId })
    } else if (distributionOf.has(charge.id)) {
      add({ code: 'fee_choice_duplicate', field: 'fees', message: 'A fee has been given two ways of dividing it.', chargeId: charge.id })
    } else {
      distributionOf.set(charge.id, f.distribution)
    }
  }

  // The items, divided between the people who had them, in bill order.
  const tally = newTally()
  const subtotals = new Map(ordered.map((id) => [id, 0]))
  const itemSplits: ItemSplit[] = []
  for (const item of bill.items) {
    const a = assigned.get(item.id)
    if (!a) {
      itemSplits.push({ itemId: item.id, amountPaise: item.amountPaise, sharing: null, shares: [] })
      continue
    }
    const claimants = ordered.filter((id) => a.weightOf.has(id))
    const amounts = divideAmount(
      item.amountPaise,
      claimants.map((participantId) => ({ participantId, weight: BigInt(a.sharing === 'equal' ? 1 : (a.weightOf.get(participantId) as number)) })),
      tally,
    )
    itemSplits.push({
      itemId: item.id,
      amountPaise: item.amountPaise,
      sharing: a.sharing,
      shares: claimants.map((participantId, i) => ({ participantId, weight: a.weightOf.get(participantId) ?? null, amountPaise: amounts[i]! })),
    })
    claimants.forEach((id, i) => subtotals.set(id, (subtotals.get(id) ?? 0) + amounts[i]!))
  }
  summary.subtotals = Object.fromEntries(subtotals)

  // Everyone in the bill had something.
  if (assignmentsValid && participantsValid) {
    const withItems = new Set(itemSplits.flatMap((i) => i.shares.map((s) => s.participantId)))
    const without = ordered.filter((id) => !withItems.has(id))
    if (without.length) {
      add({ code: 'participant_without_items', field: 'participants', message: 'Everyone in the bill must have had at least one item.', participantIds: without })
    }
  }
  if (issues.length) return { ok: false, issues, summary }

  // Subtotals are what the charges are divided in proportion to.
  const negative = ordered.filter((id) => subtotals.get(id)! < 0)
  if (negative.length) {
    add({ code: 'participant_subtotal_negative', field: 'participants', message: 'Their items come to less than nothing.', participantIds: negative })
    return { ok: false, issues, summary }
  }
  if (itemsPaise <= 0) {
    add({ code: 'items_total_not_positive', field: 'bill', message: "The bill's items come to nothing, so there's nothing to divide its charges by." })
    return { ok: false, issues, summary }
  }

  // The charges, then the round-off, then what the lines don't explain.
  const lines: Omit<ChargeSplit, 'shares'>[] = []
  for (const c of bill.charges) {
    const amount = chargeEffect(c)
    if (amount === 0) continue
    lines.push({
      chargeId: c.id,
      kind: c.kind,
      label: c.label.trim() || CHARGE_LINE_NAMES[c.kind],
      amountPaise: amount,
      distribution: isFixedFee(c.kind) ? (distributionOf.get(c.id) ?? 'proportional') : 'proportional',
    })
  }
  if (bill.roundOffPaise) lines.push({ chargeId: null, kind: 'round_off', label: CHARGE_LINE_NAMES.round_off, amountPaise: bill.roundOffPaise, distribution: 'proportional' })
  if (summary.differencePaise) {
    lines.push({ chargeId: null, kind: 'difference', label: CHARGE_LINE_NAMES.difference, amountPaise: summary.differencePaise, distribution: 'proportional' })
  }
  const charges: ChargeSplit[] = lines.map((line) => {
    const amounts = divideAmount(
      line.amountPaise,
      ordered.map((participantId) => ({ participantId, weight: line.distribution === 'equal' ? 1n : BigInt(subtotals.get(participantId)!) })),
      tally,
    )
    return { ...line, shares: ordered.map((participantId, i) => ({ participantId, amountPaise: amounts[i]! })) }
  })

  // Everyone's part, line by line.
  const byPerson = new Map<string, PersonSplit>(
    ordered.map((id) => [
      id,
      {
        participantId: id,
        items: [],
        subtotalPaise: subtotals.get(id)!,
        taxPaise: 0,
        serviceChargePaise: 0,
        feesPaise: 0,
        discountPaise: 0,
        roundOffPaise: 0,
        unitemisedPaise: 0,
        totalPaise: subtotals.get(id)!,
      },
    ]),
  )
  for (const item of itemSplits) {
    for (const s of item.shares) byPerson.get(s.participantId)!.items.push({ itemId: item.itemId, weight: s.weight, amountPaise: s.amountPaise })
  }
  for (const charge of charges) {
    for (const s of charge.shares) {
      const person = byPerson.get(s.participantId)!
      person.totalPaise += s.amountPaise
      switch (charge.kind) {
        case 'tax':
          person.taxPaise += s.amountPaise
          break
        case 'service_charge':
          person.serviceChargePaise += s.amountPaise
          break
        case 'delivery_fee':
        case 'packing_fee':
        case 'other_fee':
          person.feesPaise += s.amountPaise
          break
        case 'discount':
          person.discountPaise += s.amountPaise
          break
        case 'round_off':
          person.roundOffPaise += s.amountPaise
          break
        case 'difference':
          person.unitemisedPaise += s.amountPaise
          break
      }
    }
  }
  const split: BillSplit = { totalPaise: bill.totalPaise, participants: ordered.map((id) => byPerson.get(id)!), items: itemSplits, charges }

  // Everyone owes something (a group expense's shares are more than zero).
  const owingNothing = split.participants.filter((p) => p.totalPaise <= 0).map((p) => p.participantId)
  if (owingNothing.length) {
    add({
      code: 'participant_total_not_positive',
      field: 'participants',
      message: `${owingNothing.length === 1 ? 'Someone' : people(owingNothing.length)} would owe nothing. Leave them out of the bill, or give them an item.`,
      participantIds: owingNothing,
    })
    return { ok: false, issues, summary }
  }
  return { ok: true, split, summary }
}
