/**
 * Splitting a receipt into a group expense on the server: what the split-receipt Edge Function does
 * with a request, minus the I/O (which is passed in, so this runs under Deno and in unit tests alike).
 *
 *   1. Who is asking (a verified session), and is the request well formed?
 *   2. The receipt, as stored: the caller's own, and confirmed.
 *   3. Is the caller an active member of the group, the group active, and the payer in it?
 *   4. The bill splitter (./bill-split.ts) divides the receipt's bill, as stored, by who had what.
 *      The request says only who had which item and how fees are divided: it has no field for an
 *      amount, a name or a total.
 *   5. One database call (save_receipt_split) saves the expense. It copies names, quantities and
 *      amounts from the receipt itself, refuses a receipt that is already split, and checks that
 *      everything adds up before it commits.
 *
 * Correcting such an expense (Phase 8, handleReviseReceiptSplit) divides the same bill again: the
 * bill comes from the expense's latest version (the receipt itself may be gone by then), lines are
 * named by their position on it, and public.revise_receipt_split records a new version.
 */
import { splitBill, type Bill, type BillChargeKind, type BillIssue, type BillSplit, type ChargeLineKind, type FeeDistribution, type ItemSharing } from './bill-split.ts'
import { EXPENSE_CATEGORY_KEYS, parseRevision, type ExpenseCategory, type GroupForExpense, type ReviseResult } from './create-expense.ts'

/** What the app sends: who had what. No amounts: the server works those out from the receipt. */
export interface SplitReceiptRequest {
  receiptId: string
  groupId: string
  /** Makes retries safe: the same request id returns the expense created first. */
  requestId: string
  title: string
  note: string | null
  category: ExpenseCategory
  /** YYYY-MM-DD */
  date: string
  /** The membership that paid. */
  paidBy: string
  /** Memberships in the bill, in display order. Anyone else in the group is left out of it. */
  participants: string[]
  /** Who had which of the receipt's items (by its id) and how it is shared. */
  items: { itemId: string; sharing: ItemSharing; people: { participantId: string; weight: number | null }[] }[]
  /** How delivery, packing and other fees are divided (in proportion when not listed). */
  fees: { chargeId: string; distribution: FeeDistribution }[]
}

/** The receipt as stored, as the function reads it (with the service role). */
export interface StoredReceipt {
  userId: string
  status: 'review' | 'confirmed'
  currency: string | null
  totalMinor: number | null
  roundOffMinor: number | null
  items: { id: string; position: number; name: string; quantity: number | null; lineTotalMinor: number | null }[]
  charges: { id: string; position: number; kind: BillChargeKind; label: string; amountMinor: number | null; included: boolean }[]
}

/** The arguments of public.save_receipt_split (callable by the server only). */
export interface SaveReceiptSplitArgs {
  p_user_id: string
  p_receipt_id: string
  p_group_id: string
  p_request_id: string
  p_title: string
  p_description: string | null
  p_category: string
  p_expense_date: string
  p_paid_by: string
  p_participants: { member_id: string; share_paise: number }[]
  /** One per item of the receipt, in its order. */
  p_items: { position: number; split: ItemSharing | null; shares: { member_id: string; weight: number | null; share_paise: number }[] }[]
  /** The charges that change the bill, then the round-off, then the difference. */
  p_charges: { kind: ChargeLineKind; distribution: FeeDistribution; shares: { member_id: string; share_paise: number }[] }[]
}

export interface SplitApiError {
  /**
   * 'unauthenticated' · '42501' not allowed · 'PKY03' archived · 'PKY14' not in the group · 'PKY15' doesn't add up ·
   * 'PKY17' a correction leaves less than was refunded · 'PKY28' the receipt's state · 'PKY31' corrected since it was opened ·
   * '22023' invalid · 'internal'
   */
  code: string
  message: string
  issues?: BillIssue[]
}

export type SplitApiResult =
  | { status: 200; body: { id: string; version?: number; status?: string } }
  | { status: number; body: { error: SplitApiError } }

export interface SplitReceiptDeps {
  /** The signed-in user's id from a verified session, or null. */
  authenticate(): Promise<string | null>
  /** The receipt with its items and charges, or null if there is no such receipt. */
  loadReceipt(receiptId: string): Promise<StoredReceipt | null>
  /** The group and its current and invited members, or null if there is no such group. */
  loadGroup(groupId: string): Promise<GroupForExpense | null>
  /** Calls save_receipt_split; a database error comes back with its code. */
  save(args: SaveReceiptSplitArgs): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }>
}

/* ---------- Parsing the request ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

type Parsed = { ok: true; request: SplitReceiptRequest } | { ok: false; message: string }

/**
 * Checks the request's shape and types. Who may have what is the splitter's to check; titles,
 * notes and dates the database's (it tidies and checks them when saving).
 */
export function parseSplitReceiptRequest(body: unknown): Parsed {
  const bad = (message: string): Parsed => ({ ok: false, message })
  if (!isObject(body)) return bad('Send the split as a JSON object.')
  const b = body
  if (!isUuid(b.receiptId)) return bad('Choose a receipt.')
  if (!isUuid(b.groupId)) return bad('Choose a group.')
  if (!isUuid(b.requestId)) return bad('A request id is required.')
  if (typeof b.title !== 'string' || b.title.length > 1000) return bad('Give the expense a title.')
  if (b.note !== null && b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 5000)) return bad('The note must be text.')
  if (typeof b.category !== 'string' || !(EXPENSE_CATEGORY_KEYS as readonly string[]).includes(b.category)) return bad('Pick a category.')
  if (typeof b.date !== 'string' || !DATE.test(b.date)) return bad('Pick the date of the expense.')
  if (!isUuid(b.paidBy)) return bad('Choose who paid.')
  if (!Array.isArray(b.participants) || b.participants.length > 1000 || !b.participants.every(isUuid)) return bad('Pick who was there.')

  if (!Array.isArray(b.items) || b.items.length > 1000) return bad('Say who had each item.')
  const items: SplitReceiptRequest['items'] = []
  for (const raw of b.items) {
    if (!isObject(raw) || !isUuid(raw.itemId) || typeof raw.sharing !== 'string' || !Array.isArray(raw.people) || raw.people.length > 1000) {
      return bad('Say who had each item.')
    }
    const people: SplitReceiptRequest['items'][number]['people'] = []
    for (const p of raw.people) {
      if (!isObject(p) || !isUuid(p.participantId) || (p.weight !== null && p.weight !== undefined && typeof p.weight !== 'number')) return bad('Say who had each item.')
      people.push({ participantId: p.participantId, weight: typeof p.weight === 'number' ? p.weight : null })
    }
    items.push({ itemId: raw.itemId, sharing: raw.sharing as ItemSharing, people })
  }

  const fees: SplitReceiptRequest['fees'] = []
  if (b.fees !== undefined && b.fees !== null) {
    if (!Array.isArray(b.fees) || b.fees.length > 100) return bad('Say how each fee is divided.')
    for (const raw of b.fees) {
      if (!isObject(raw) || !isUuid(raw.chargeId) || typeof raw.distribution !== 'string') return bad('Say how each fee is divided.')
      fees.push({ chargeId: raw.chargeId, distribution: raw.distribution as FeeDistribution })
    }
  }

  return {
    ok: true,
    request: {
      receiptId: b.receiptId,
      groupId: b.groupId,
      requestId: b.requestId,
      title: b.title,
      note: typeof b.note === 'string' ? b.note : null,
      category: b.category as ExpenseCategory,
      date: b.date,
      paidBy: b.paidBy,
      participants: b.participants as string[],
      items,
      fees,
    },
  }
}

/* ---------- The receipt's bill ---------- */

/** The splitter's view of a stored receipt: its lines in order. A missing amount makes the bill incomplete. */
export function storedReceiptBill(receipt: StoredReceipt): Bill {
  return {
    currency: receipt.currency,
    items: [...receipt.items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, amountPaise: i.lineTotalMinor ?? Number.NaN })),
    charges: [...receipt.charges]
      .sort((a, b) => a.position - b.position)
      .map((c) => ({ id: c.id, kind: c.kind, label: c.label, amountPaise: c.amountMinor ?? Number.NaN, included: c.included })),
    roundOffPaise: receipt.roundOffMinor,
    totalPaise: receipt.totalMinor ?? Number.NaN,
  }
}

/** save_receipt_split's arguments: the request's details with the splitter's parts. */
export function toSaveReceiptSplitArgs(userId: string, request: SplitReceiptRequest, receipt: StoredReceipt, split: BillSplit): SaveReceiptSplitArgs {
  const positionOf = new Map(receipt.items.map((i) => [i.id, i.position]))
  return {
    p_user_id: userId,
    p_receipt_id: request.receiptId,
    p_group_id: request.groupId,
    p_request_id: request.requestId,
    p_title: request.title,
    p_description: request.note,
    p_category: request.category,
    p_expense_date: request.date,
    p_paid_by: request.paidBy,
    p_participants: split.participants.map((p) => ({ member_id: p.participantId, share_paise: p.totalPaise })),
    p_items: split.items.map((i) => ({
      position: positionOf.get(i.itemId)!,
      split: i.sharing,
      shares: i.shares.map((s) => ({ member_id: s.participantId, weight: s.weight, share_paise: s.amountPaise })),
    })),
    p_charges: split.charges.map((c) => ({
      kind: c.kind,
      distribution: c.distribution,
      shares: c.shares.map((s) => ({ member_id: s.participantId, share_paise: s.amountPaise })),
    })),
  }
}

/* ---------- Handling a request ---------- */

const fail = (status: number, code: string, message: string, issues?: BillIssue[]): SplitApiResult => ({
  status,
  body: { error: { code, message, ...(issues ? { issues } : {}) } },
})

const CHANGED = 'The receipt has changed since you opened it. Open it again and split it again.'

/** Database error codes → HTTP statuses. */
function statusFor(code: string | null): number {
  switch (code) {
    case '42501':
      return 403
    case 'PKY03':
    case 'PKY28':
    case 'PKY31':
      return 409
    case 'PKY14':
    case 'PKY15':
    case 'PKY17':
    case '22023':
    case '23514':
    case '23503':
      return 422
    default:
      return 500
  }
}

export async function handleSplitReceipt(body: unknown, deps: SplitReceiptDeps): Promise<SplitApiResult> {
  const userId = await deps.authenticate()
  if (!userId) return fail(401, 'unauthenticated', 'Sign in to split a receipt.')

  const parsed = parseSplitReceiptRequest(body)
  if (!parsed.ok) return fail(400, '22023', parsed.message)
  const request = parsed.request

  const receipt = await deps.loadReceipt(request.receiptId)
  if (!receipt || receipt.userId !== userId) return fail(403, '42501', 'You can only split your own receipts.')
  if (receipt.status !== 'confirmed') return fail(409, 'PKY28', 'Confirm the receipt before splitting it.')
  // Items and charges get new ids whenever a receipt is saved: unknown ones mean it changed.
  const itemIds = new Set(receipt.items.map((i) => i.id))
  const chargeIds = new Set(receipt.charges.map((c) => c.id))
  if (request.items.some((i) => !itemIds.has(i.itemId)) || request.fees.some((f) => !chargeIds.has(f.chargeId))) return fail(409, 'PKY28', CHANGED)

  const group = await deps.loadGroup(request.groupId)
  if (!group || !group.members.some((m) => m.userId === userId && m.status === 'active')) {
    return fail(403, '42501', 'Only members can add expenses to this group.')
  }
  if (group.status === 'archived') return fail(409, 'PKY03', 'This group is archived. Restore it before adding expenses.')
  const memberIds = group.members.map((m) => m.id)
  if (!memberIds.includes(request.paidBy)) return fail(422, 'PKY14', 'Whoever paid must be in the group.')

  const result = splitBill({
    bill: storedReceiptBill(receipt),
    participants: request.participants,
    assignments: request.items,
    fees: request.fees,
    groupMemberIds: memberIds,
  })
  if (!result.ok) {
    const codes = new Set(result.issues.map((i) => i.code))
    if (codes.has('currency_not_supported')) return fail(409, 'PKY28', 'Only a bill in rupees can be split in a group.', result.issues)
    if (codes.has('bill_invalid')) return fail(409, 'PKY28', "The receipt isn't complete. Check it and confirm it again.", result.issues)
    if (codes.has('participant_not_in_group')) return fail(422, 'PKY14', 'Everyone in the bill must be in the group.', result.issues)
    if (codes.has('item_unassigned')) return fail(422, '22023', 'Give every item to someone.', result.issues)
    return fail(422, '22023', result.issues[0]!.message, result.issues)
  }

  const saved = await deps.save(toSaveReceiptSplitArgs(userId, request, receipt, result.split))
  if (!saved.ok) {
    const status = statusFor(saved.code)
    // Unexpected database errors aren't passed on as they are.
    return status === 500 ? fail(500, 'internal', "We couldn't save the expense. Please try again.") : fail(status, saved.code!, saved.message)
  }
  return { status: 200, body: { id: saved.id } }
}

/* ---------- Correcting an expense split from a receipt (Phase 8) ---------- */

/** A correction: who had which line of the bill (by its position), and how fees are divided. */
export interface ReviseReceiptSplitRequest {
  expenseId: string
  /** The version it was corrected from: it must still be the latest. */
  baseVersion: number
  changeNote: string | null
  /** Makes retries safe: the same request id returns the version created first. */
  requestId: string
  title: string
  note: string | null
  category: ExpenseCategory
  /** YYYY-MM-DD */
  date: string
  paidBy: string
  participants: string[]
  items: { position: number; sharing: ItemSharing; people: { participantId: string; weight: number | null }[] }[]
  fees: { position: number; distribution: FeeDistribution }[]
}

/** The expense's latest version, as stored (its snapshot), as the function reads it. */
export interface StoredSplitVersion {
  groupId: string
  createdBy: string | null
  splitType: string
  version: number
  totalPaise: number
  items: { position: number; name: string; quantity: number | null; amountPaise: number }[]
  /** The bill's charge lines as saved: discounts negative, then the round-off and the difference. */
  charges: { position: number; kind: ChargeLineKind; label: string; amountPaise: number }[]
}

/** The arguments of public.revise_receipt_split (callable by the server only). */
export interface ReviseReceiptSplitArgs {
  p_user_id: string
  p_expense_id: string
  p_base_version: number
  p_request_id: string
  p_change_note: string | null
  p_title: string
  p_description: string | null
  p_category: string
  p_expense_date: string
  p_paid_by: string
  p_participants: SaveReceiptSplitArgs['p_participants']
  p_items: SaveReceiptSplitArgs['p_items']
  p_charges: SaveReceiptSplitArgs['p_charges']
}

export interface ReviseReceiptSplitDeps {
  authenticate(): Promise<string | null>
  /** The expense's latest version, or null if there is no such expense. */
  loadExpense(expenseId: string): Promise<StoredSplitVersion | null>
  loadGroup(groupId: string): Promise<GroupForExpense | null>
  /** Calls revise_receipt_split; a database error comes back with its code. */
  revise(args: ReviseReceiptSplitArgs): Promise<ReviseResult>
}

type ParsedRevision = { ok: true; request: ReviseReceiptSplitRequest } | { ok: false; message: string }

const isPosition = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 1000

export function parseReviseReceiptSplitRequest(body: unknown): ParsedRevision {
  const bad = (message: string): ParsedRevision => ({ ok: false, message })
  if (!isObject(body)) return bad('Send the correction as a JSON object.')
  const b = body
  const revision = parseRevision(b)
  if (revision === null || revision === 'invalid') return bad('Say which version of the expense you corrected.')
  if (!isUuid(b.requestId)) return bad('A request id is required.')
  if (typeof b.title !== 'string' || b.title.length > 1000) return bad('Give the expense a title.')
  if (b.note !== null && b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 5000)) return bad('The note must be text.')
  if (typeof b.category !== 'string' || !(EXPENSE_CATEGORY_KEYS as readonly string[]).includes(b.category)) return bad('Pick a category.')
  if (typeof b.date !== 'string' || !DATE.test(b.date)) return bad('Pick the date of the expense.')
  if (!isUuid(b.paidBy)) return bad('Choose who paid.')
  if (!Array.isArray(b.participants) || b.participants.length > 1000 || !b.participants.every(isUuid)) return bad('Pick who was there.')

  if (!Array.isArray(b.items) || b.items.length > 1000) return bad('Say who had each item.')
  const items: ReviseReceiptSplitRequest['items'] = []
  for (const raw of b.items) {
    if (!isObject(raw) || !isPosition(raw.position) || typeof raw.sharing !== 'string' || !Array.isArray(raw.people) || raw.people.length > 1000) {
      return bad('Say who had each item.')
    }
    const people: ReviseReceiptSplitRequest['items'][number]['people'] = []
    for (const p of raw.people) {
      if (!isObject(p) || !isUuid(p.participantId) || (p.weight !== null && p.weight !== undefined && typeof p.weight !== 'number')) return bad('Say who had each item.')
      people.push({ participantId: p.participantId, weight: typeof p.weight === 'number' ? p.weight : null })
    }
    items.push({ position: raw.position, sharing: raw.sharing as ItemSharing, people })
  }
  const fees: ReviseReceiptSplitRequest['fees'] = []
  if (b.fees !== undefined && b.fees !== null) {
    if (!Array.isArray(b.fees) || b.fees.length > 100) return bad('Say how each fee is divided.')
    for (const raw of b.fees) {
      if (!isObject(raw) || !isPosition(raw.position) || typeof raw.distribution !== 'string') return bad('Say how each fee is divided.')
      fees.push({ position: raw.position, distribution: raw.distribution as FeeDistribution })
    }
  }

  return {
    ok: true,
    request: {
      ...revision,
      requestId: b.requestId,
      title: b.title,
      note: typeof b.note === 'string' ? b.note : null,
      category: b.category as ExpenseCategory,
      date: b.date,
      paidBy: b.paidBy,
      participants: b.participants as string[],
      items,
      fees,
    },
  }
}

/** Ids of a stored version's lines, for the splitter: by position. */
export const versionItemId = (position: number) => `item-${position}`
export const versionChargeId = (position: number) => `charge-${position}`

/**
 * The splitter's view of a stored version's bill: its items, its charges as printed (a discount as
 * the amount it takes off), its round-off; what the lines don't explain follows from the total.
 */
export function versionBill(version: StoredSplitVersion): Bill {
  const roundOff = version.charges.filter((c) => c.kind === 'round_off')
  return {
    currency: 'INR',
    items: [...version.items]
      .sort((a, b) => a.position - b.position)
      .map((i) => ({ id: versionItemId(i.position), name: i.name, quantity: i.quantity, amountPaise: i.amountPaise })),
    charges: [...version.charges]
      .filter((c): c is StoredSplitVersion['charges'][number] & { kind: BillChargeKind } => c.kind !== 'round_off' && c.kind !== 'difference')
      .sort((a, b) => a.position - b.position)
      .map((c) => ({
        id: versionChargeId(c.position),
        kind: c.kind,
        label: c.label,
        amountPaise: c.kind === 'discount' ? -c.amountPaise : c.amountPaise,
        included: false,
      })),
    roundOffPaise: roundOff.length ? roundOff.reduce((sum, c) => sum + c.amountPaise, 0) : null,
    totalPaise: version.totalPaise,
  }
}

export async function handleReviseReceiptSplit(body: unknown, deps: ReviseReceiptSplitDeps): Promise<SplitApiResult> {
  const userId = await deps.authenticate()
  if (!userId) return fail(401, 'unauthenticated', 'Sign in to correct an expense.')

  const parsed = parseReviseReceiptSplitRequest(body)
  if (!parsed.ok) return fail(400, '22023', parsed.message)
  const request = parsed.request

  const version = await deps.loadExpense(request.expenseId)
  if (!version || version.createdBy !== userId) return fail(403, '42501', 'Only whoever added an expense can correct it.')
  if (version.splitType !== 'RECEIPT') return fail(422, '22023', 'Only an expense split from a receipt is corrected from its bill.')
  if (version.version !== request.baseVersion) {
    return fail(409, 'PKY31', 'This expense has changed since you opened it. Look at it again, then correct it.')
  }
  const itemPositions = new Set(version.items.map((i) => i.position))
  const chargePositions = new Set(version.charges.map((c) => c.position))
  if (request.items.some((i) => !itemPositions.has(i.position)) || request.fees.some((f) => !chargePositions.has(f.position))) {
    return fail(422, '22023', "That line isn't on this expense's bill.")
  }

  const group = await deps.loadGroup(version.groupId)
  if (!group || !group.members.some((m) => m.userId === userId && m.status === 'active')) {
    return fail(403, '42501', 'Only members can correct expenses in this group.')
  }
  if (group.status === 'archived') return fail(409, 'PKY03', 'This group is archived. Restore it before correcting expenses.')
  const memberIds = group.members.map((m) => m.id)
  if (!memberIds.includes(request.paidBy)) return fail(422, 'PKY14', 'Whoever paid must be in the group.')

  const result = splitBill({
    bill: versionBill(version),
    participants: request.participants,
    assignments: request.items.map((i) => ({ itemId: versionItemId(i.position), sharing: i.sharing, people: i.people })),
    fees: request.fees.map((f) => ({ chargeId: versionChargeId(f.position), distribution: f.distribution })),
    groupMemberIds: memberIds,
  })
  if (!result.ok) {
    const codes = new Set(result.issues.map((i) => i.code))
    if (codes.has('participant_not_in_group')) return fail(422, 'PKY14', 'Everyone in the bill must be in the group.', result.issues)
    if (codes.has('item_unassigned')) return fail(422, '22023', 'Give every item to someone.', result.issues)
    return fail(422, '22023', result.issues[0]!.message, result.issues)
  }

  const positionOf = (itemId: string) => Number(itemId.slice('item-'.length))
  const revised = await deps.revise({
    p_user_id: userId,
    p_expense_id: request.expenseId,
    p_base_version: request.baseVersion,
    p_request_id: request.requestId,
    p_change_note: request.changeNote,
    p_title: request.title,
    p_description: request.note,
    p_category: request.category,
    p_expense_date: request.date,
    p_paid_by: request.paidBy,
    p_participants: result.split.participants.map((p) => ({ member_id: p.participantId, share_paise: p.totalPaise })),
    p_items: result.split.items.map((i) => ({
      position: positionOf(i.itemId),
      split: i.sharing,
      shares: i.shares.map((s) => ({ member_id: s.participantId, weight: s.weight, share_paise: s.amountPaise })),
    })),
    p_charges: result.split.charges.map((c) => ({
      kind: c.kind,
      distribution: c.distribution,
      shares: c.shares.map((s) => ({ member_id: s.participantId, share_paise: s.amountPaise })),
    })),
  })
  if (!revised.ok) {
    const status = statusFor(revised.code)
    return status === 500 ? fail(500, 'internal', "We couldn't save the correction. Please try again.") : fail(status, revised.code!, revised.message)
  }
  return { status: 200, body: { id: revised.id, version: revised.version, status: revised.status } }
}
