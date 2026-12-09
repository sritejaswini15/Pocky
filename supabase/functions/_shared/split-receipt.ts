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
 */
import { splitBill, type Bill, type BillChargeKind, type BillIssue, type BillSplit, type ChargeLineKind, type FeeDistribution, type ItemSharing } from './bill-split.ts'
import { EXPENSE_CATEGORY_KEYS, type ExpenseCategory, type GroupForExpense } from './create-expense.ts'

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
  /** 'unauthenticated' · '42501' not allowed · 'PKY03' archived · 'PKY14' not in the group · 'PKY15' doesn't add up · 'PKY28' the receipt's state · '22023' invalid · 'internal' */
  code: string
  message: string
  issues?: BillIssue[]
}

export type SplitApiResult = { status: 200; body: { id: string } } | { status: number; body: { error: SplitApiError } }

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
      return 409
    case 'PKY14':
    case 'PKY15':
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
