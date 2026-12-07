/**
 * Creating a group expense on the server: what the create-group-expense Edge Function does with a
 * request, minus the I/O (which is passed in, so this runs under Deno and in unit tests alike).
 *
 *   1. Who is asking (a verified session) and is the request well formed?
 *   2. Is the caller an active member of the group, and is the group active?
 *   3. Is the payer in the group? (Checked on its own: the payer needn't be in the split.)
 *   4. The expense splitting engine validates the expense and calculates every allocation.
 *      Shares sent by the client are never used: the request has no field for them (for exact
 *      amounts, percentages and shares it carries what was entered, which the engine checks).
 *   5. One database call saves the expense with those allocations, atomically. The database checks
 *      membership again under locks, and that everything adds up, before it commits.
 */
import {
  calculateExpense,
  isValueMethod,
  SPLIT_METHODS,
  type Allocation,
  type ExpenseInput,
  type Issue,
  type ItemSharing,
  type ParticipantValue,
  type SplitMethod,
} from './expense-engine.ts'

export const EXPENSE_CATEGORY_KEYS = ['food', 'groceries', 'travel', 'stay', 'fun', 'shopping', 'bills', 'other'] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORY_KEYS)[number]

/** What the app sends: the expense as entered. No shares: the server works those out. */
export interface CreateExpenseRequest {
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
  method: SplitMethod
  totalPaise: number
  /** Memberships in the split, in display order. */
  participants: string[]
  /**
   * UNEQUAL, PERCENTAGE and SHARES only: what was entered for each participant (paise, basis points
   * or shares). These are inputs, not shares: the server works out what everyone owes.
   */
  values: ParticipantValue[] | null
  /** DUTCH only. */
  items: {
    id: string
    name: string
    unitPricePaise: number
    quantity: number
    sharing: ItemSharing
    consumers: { participantId: string; units: number | null }[]
  }[] | null
}

/** The error body the function returns, and the codes the app maps to messages. */
export interface ApiError {
  /** 'unauthenticated' · '42501' not allowed · 'PKY03' archived · 'PKY14' not in the group · 'PKY15' amounts don't add up · '22023' invalid · 'internal' */
  code: string
  message: string
  issues?: Issue[]
}

export type ApiResult = { status: 200; body: { id: string } } | { status: number; body: { error: ApiError } }

/** The arguments of public.save_group_expense (callable by the server only). */
export interface SaveExpenseArgs {
  p_user_id: string
  p_group_id: string
  p_request_id: string
  p_title: string
  p_description: string | null
  p_category: string
  p_expense_date: string
  p_paid_by: string
  p_split_type: SplitMethod
  p_total_paise: number
  /** percentage_basis_points for PERCENTAGE and share_count for SHARES only. */
  p_participants: { member_id: string; share_paise: number; percentage_basis_points?: number; share_count?: number }[]
  p_items: {
    name: string
    unit_price_paise: number
    quantity: number
    split: ItemSharing
    consumers: { member_id: string; units: number | null; share_paise: number }[]
  }[] | null
}

export interface GroupForExpense {
  status: 'active' | 'archived'
  /** Current and invited memberships. */
  members: { id: string; userId: string | null; status: 'active' | 'pending' }[]
}

export interface CreateExpenseDeps {
  /** The signed-in user's id from a verified session, or null. */
  authenticate(): Promise<string | null>
  /** The group and its current and invited members, or null if there is no such group. */
  loadGroup(groupId: string): Promise<GroupForExpense | null>
  /** Calls save_group_expense; a database error comes back with its code. */
  save(args: SaveExpenseArgs): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }>
}

/* ---------- Parsing the request ---------- */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

type Parsed = { ok: true; request: CreateExpenseRequest } | { ok: false; message: string }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)

/**
 * Checks the request's shape and types. The expense's money rules are the engine's; the rules for
 * titles, notes and dates are the database's (it tidies and checks them when saving).
 */
export function parseCreateExpenseRequest(body: unknown): Parsed {
  const bad = (message: string): Parsed => ({ ok: false, message })
  if (!isObject(body)) return bad('Send the expense as a JSON object.')
  const b = body
  if (!isUuid(b.groupId)) return bad('Choose a group.')
  if (!isUuid(b.requestId)) return bad('A request id is required.')
  if (typeof b.title !== 'string' || b.title.length > 1000) return bad('Give the expense a title.')
  if (b.note !== null && b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 5000)) return bad('The note must be text.')
  if (typeof b.category !== 'string' || !(EXPENSE_CATEGORY_KEYS as readonly string[]).includes(b.category)) return bad('Pick a category.')
  if (typeof b.date !== 'string' || !DATE.test(b.date)) return bad('Pick the date of the expense.')
  if (!isUuid(b.paidBy)) return bad('Choose who paid.')
  if (!(SPLIT_METHODS as readonly unknown[]).includes(b.method)) return bad('Choose how to split the expense.')
  const method = b.method as SplitMethod
  if (typeof b.totalPaise !== 'number') return bad('Enter the amount in paise.')
  if (!Array.isArray(b.participants) || !b.participants.every(isUuid)) return bad('Pick who is in the split.')

  let values: CreateExpenseRequest['values'] = null
  if (isValueMethod(method)) {
    if (!Array.isArray(b.values)) return bad('Enter a value for each person in the split.')
    values = []
    for (const raw of b.values) {
      if (!isObject(raw) || !isUuid(raw.participantId) || typeof raw.value !== 'number') return bad('Each value needs a participant and a number.')
      values.push({ participantId: raw.participantId, value: raw.value })
    }
  } else if (b.values !== null && b.values !== undefined && !(Array.isArray(b.values) && b.values.length === 0)) {
    return bad('Only exact-amount, percentage and share splits have a value for each person.')
  }

  let items: CreateExpenseRequest['items'] = null
  if (method === 'DUTCH') {
    if (!Array.isArray(b.items)) return bad('Add the items.')
    items = []
    for (const raw of b.items) {
      if (!isObject(raw) || typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.unitPricePaise !== 'number' || typeof raw.quantity !== 'number') {
        return bad('Each item needs an id, a name, a price and a quantity.')
      }
      if (raw.sharing !== 'equal' && raw.sharing !== 'units') return bad('Say how each item is shared.')
      if (!Array.isArray(raw.consumers)) return bad('Say who had each item.')
      const consumers: { participantId: string; units: number | null }[] = []
      for (const c of raw.consumers) {
        if (!isObject(c) || !isUuid(c.participantId) || (c.units !== null && c.units !== undefined && typeof c.units !== 'number')) {
          return bad('Say who had each item.')
        }
        consumers.push({ participantId: c.participantId, units: typeof c.units === 'number' ? c.units : null })
      }
      items.push({ id: raw.id, name: raw.name, unitPricePaise: raw.unitPricePaise, quantity: raw.quantity, sharing: raw.sharing, consumers })
    }
  } else if (b.items !== null && b.items !== undefined && !(Array.isArray(b.items) && b.items.length === 0)) {
    return bad('Only a Dutch expense has items.')
  }

  return {
    ok: true,
    request: {
      groupId: b.groupId,
      requestId: b.requestId,
      title: b.title,
      note: typeof b.note === 'string' ? b.note : null,
      category: b.category as ExpenseCategory,
      date: b.date,
      paidBy: b.paidBy,
      method,
      totalPaise: b.totalPaise,
      participants: b.participants as string[],
      values,
      items,
    },
  }
}

/** The engine's view of a request. */
export function toEngineInput(request: CreateExpenseRequest, groupMemberIds?: readonly string[]): ExpenseInput {
  const common = { totalPaise: request.totalPaise, participants: request.participants, ...(groupMemberIds ? { groupMemberIds } : {}) }
  switch (request.method) {
    case 'SPLIT':
      return { method: 'SPLIT', ...common }
    case 'UNEQUAL':
    case 'PERCENTAGE':
    case 'SHARES':
      return { method: request.method, ...common, values: request.values ?? [] }
    case 'DUTCH':
      return { method: 'DUTCH', ...common, items: request.items ?? [] }
  }
}

/** save_group_expense's arguments: the request's details with the engine's allocations. */
export function toSaveExpenseArgs(userId: string, request: CreateExpenseRequest, allocation: Allocation): SaveExpenseArgs {
  const items = request.items ?? []
  return {
    p_user_id: userId,
    p_group_id: request.groupId,
    p_request_id: request.requestId,
    p_title: request.title,
    p_description: request.note,
    p_category: request.category,
    p_expense_date: request.date,
    p_paid_by: request.paidBy,
    p_split_type: allocation.method,
    p_total_paise: allocation.totalPaise,
    p_participants: allocation.participants.map((p) => ({
      member_id: p.participantId,
      share_paise: p.amountPaise,
      // What each percentage or share-based amount was worked out from, stored with it.
      ...(allocation.method === 'PERCENTAGE' ? { percentage_basis_points: p.value! } : {}),
      ...(allocation.method === 'SHARES' ? { share_count: p.value! } : {}),
    })),
    p_items:
      allocation.method === 'DUTCH'
        ? allocation.items.map((a) => {
            const item = items.find((i) => i.id === a.itemId)!
            return {
              name: item.name,
              unit_price_paise: item.unitPricePaise,
              quantity: item.quantity,
              split: item.sharing,
              consumers: a.shares.map((s) => ({ member_id: s.participantId, units: s.units, share_paise: s.amountPaise })),
            }
          })
        : null,
  }
}

/* ---------- Handling a request ---------- */

const fail = (status: number, code: string, message: string, issues?: Issue[]): ApiResult => ({
  status,
  body: { error: { code, message, ...(issues ? { issues } : {}) } },
})

/** Database error codes → HTTP statuses. */
function statusFor(code: string | null): number {
  switch (code) {
    case '42501':
      return 403
    case 'PKY03':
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

export async function handleCreateExpense(body: unknown, deps: CreateExpenseDeps): Promise<ApiResult> {
  const userId = await deps.authenticate()
  if (!userId) return fail(401, 'unauthenticated', 'Sign in to add an expense.')

  const parsed = parseCreateExpenseRequest(body)
  if (!parsed.ok) return fail(400, '22023', parsed.message)
  const request = parsed.request

  const group = await deps.loadGroup(request.groupId)
  if (!group || !group.members.some((m) => m.userId === userId && m.status === 'active')) {
    return fail(403, '42501', 'Only members can add expenses to this group.')
  }
  if (group.status === 'archived') return fail(409, 'PKY03', 'This group is archived. Restore it before adding expenses.')

  const memberIds = group.members.map((m) => m.id)
  if (!memberIds.includes(request.paidBy)) return fail(422, 'PKY14', 'Whoever paid must be in the group.')

  const calculation = calculateExpense(toEngineInput(request, memberIds))
  if (!calculation.ok) {
    const codes = new Set(calculation.issues.map((i) => i.code))
    if (codes.has('participant_not_in_group')) return fail(422, 'PKY14', 'Everyone in the expense must be in the group.', calculation.issues)
    if (codes.has('items_total_mismatch')) return fail(422, 'PKY15', "The items don't add up to the expense's total.", calculation.issues)
    if (codes.has('amounts_total_mismatch')) return fail(422, 'PKY15', "The amounts don't add up to the expense's total.", calculation.issues)
    if (codes.has('percentages_total_mismatch')) return fail(422, 'PKY15', "The percentages don't add up to 100%.", calculation.issues)
    return fail(422, '22023', calculation.issues[0]!.message, calculation.issues)
  }

  const saved = await deps.save(toSaveExpenseArgs(userId, request, calculation.allocation))
  if (!saved.ok) {
    const status = statusFor(saved.code)
    // Unexpected database errors aren't passed on as they are.
    return status === 500 ? fail(500, 'internal', "We couldn't save the expense. Please try again.") : fail(status, saved.code!, saved.message)
  }
  return { status: 200, body: { id: saved.id } }
}
