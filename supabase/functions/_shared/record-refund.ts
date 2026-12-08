/**
 * Recording a refund of a group expense on the server: what the record-expense-refund Edge
 * Function does with a request, minus the I/O (passed in, so this runs under Deno and in unit tests).
 *
 *   1. Who is asking (a verified session) and is the request well formed?
 *   2. Is the caller an active member of the group, is the group active, and is the expense one of
 *      its approved expenses?
 *   3. Is whoever got the money back in the group?
 *   4. planRefund works out each person's part with the expense splitting engine (splitRefund): in
 *      proportion to what is still refundable to each of the people it is for. The request carries
 *      who it is for, never the parts.
 *   5. One database call saves the refund with those parts and posts it (save_expense_refund, which
 *      only the server may call). The database checks everything again under a lock on the expense,
 *      including that nobody gets back more than their share.
 *
 * The app runs planRefund too, for the live preview, so what people see is what is saved.
 */
import { MAX_EXPENSE_PAISE, splitRefund } from './expense-engine.ts'

/** What the app sends. */
export interface RecordRefundRequest {
  groupId: string
  expenseId: string
  /** Makes retries safe: the same request id returns the refund recorded first. */
  requestId: string
  amountPaise: number
  /** The membership that got the money back. */
  receivedBy: string
  /** Who the refund is for (memberships in the expense), or null for everyone in it. */
  forMembers: string[] | null
  /** YYYY-MM-DD */
  date: string
  note: string | null
}

export interface RefundPart {
  memberId: string
  amountPaise: number
}

export type RefundPlan =
  | { ok: true; parts: RefundPart[]; refundablePaise: number }
  | { ok: false; code: 'amount' | 'people' | 'nothing_left' | 'too_much'; message: string; refundablePaise: number }

export interface RefundPlanInput {
  amountPaise: number
  /** The expense's participants and shares, in the expense's order. */
  participants: { memberId: string; sharePaise: number }[]
  /** Everything refunded so far, by person (one row per earlier part). */
  refunded: { memberId: string; amountPaise: number }[]
  forMembers: string[] | null
}

const rupees = (paise: number) => {
  const whole = Math.trunc(paise / 100)
  const rest = paise % 100
  return `₹${whole.toLocaleString('en-IN')}${rest ? `.${String(rest).padStart(2, '0')}` : ''}`
}

/**
 * Each person's part of a refund: in proportion to what is still refundable to each of the people
 * it is for (their share less what they've had back), in whole paise. People whose part rounds to
 * nothing are left out. Parts are in the expense's order.
 */
export function planRefund({ amountPaise, participants, refunded, forMembers }: RefundPlanInput): RefundPlan {
  const already = new Map<string, number>()
  for (const r of refunded) already.set(r.memberId, (already.get(r.memberId) ?? 0) + r.amountPaise)
  const inExpense = new Set(participants.map((p) => p.memberId))
  const chosen = forMembers === null ? participants.map((p) => p.memberId) : forMembers
  const left = (memberId: string) => Math.max(0, (participants.find((p) => p.memberId === memberId)?.sharePaise ?? 0) - (already.get(memberId) ?? 0))
  const claims = participants
    .filter((p) => chosen.includes(p.memberId) && left(p.memberId) > 0)
    .map((p) => ({ participantId: p.memberId, refundablePaise: left(p.memberId) }))
  const refundablePaise = claims.reduce((sum, c) => sum + c.refundablePaise, 0)

  if (chosen.length === 0 || new Set(chosen).size !== chosen.length || chosen.some((id) => !inExpense.has(id))) {
    return { ok: false, code: 'people', message: 'Pick who the refund is for: people in the expense, each once.', refundablePaise }
  }
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 1 || amountPaise > MAX_EXPENSE_PAISE) {
    return { ok: false, code: 'amount', message: 'Enter the amount that came back.', refundablePaise }
  }
  if (claims.length === 0) {
    return { ok: false, code: 'nothing_left', message: 'Their shares have already been refunded in full.', refundablePaise }
  }
  if (amountPaise > refundablePaise) {
    return {
      ok: false,
      code: 'too_much',
      message: `That's more than is left to refund: at most ${rupees(refundablePaise)} for ${claims.length === 1 ? 'them' : 'these people'}.`,
      refundablePaise,
    }
  }
  const amounts = splitRefund(amountPaise, claims)
  return {
    ok: true,
    parts: claims.map((c, i) => ({ memberId: c.participantId, amountPaise: amounts[i]! })).filter((p) => p.amountPaise > 0),
    refundablePaise,
  }
}

/* ---------- The server ---------- */

export interface RefundApiError {
  /** 'unauthenticated' · '42501' not allowed · 'PKY03' archived · 'PKY14' not in the group · 'PKY15' doesn't add up · 'PKY17' too much · 'PKY18' not approved · '22023' invalid · 'internal' */
  code: string
  message: string
}

export type RefundApiResult = { status: 200; body: { id: string } } | { status: number; body: { error: RefundApiError } }

/** The arguments of public.save_expense_refund (callable by the server only). */
export interface SaveRefundArgs {
  p_user_id: string
  p_group_id: string
  p_expense_id: string
  p_request_id: string
  p_received_by: string
  p_amount_paise: number
  p_refund_date: string
  p_note: string | null
  p_shares: { member_id: string; amount_paise: number }[]
}

export interface ExpenseForRefund {
  groupStatus: 'active' | 'archived'
  /** Current and invited memberships. */
  members: { id: string; userId: string | null; status: 'active' | 'pending' }[]
  /** The expense, if it is one of the group's. */
  expense: {
    status: 'approved' | 'pending'
    participants: { memberId: string; sharePaise: number }[]
    refunded: { memberId: string; amountPaise: number }[]
  } | null
}

export interface RecordRefundDeps {
  /** The signed-in user's id from a verified session, or null. */
  authenticate(): Promise<string | null>
  /** The group, its members and the expense, or null if there is no such group. */
  loadExpense(groupId: string, expenseId: string): Promise<ExpenseForRefund | null>
  /** Calls save_expense_refund; a database error comes back with its code. */
  save(args: SaveRefundArgs): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseRecordRefundRequest(body: unknown): { ok: true; request: RecordRefundRequest } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message })
  if (!isObject(body)) return bad('Send the refund as a JSON object.')
  if (!isUuid(body.groupId)) return bad('Choose a group.')
  if (!isUuid(body.expenseId)) return bad('Choose an expense.')
  if (!isUuid(body.requestId)) return bad('A request id is required.')
  if (typeof body.amountPaise !== 'number') return bad('Enter the amount in paise.')
  if (!isUuid(body.receivedBy)) return bad('Choose who got the money back.')
  if (body.forMembers !== null && !(Array.isArray(body.forMembers) && body.forMembers.every(isUuid))) return bad('Pick who the refund is for.')
  if (typeof body.date !== 'string' || !DATE.test(body.date)) return bad('Pick the date of the refund.')
  if (body.note !== null && body.note !== undefined && (typeof body.note !== 'string' || body.note.length > 5000)) return bad('The note must be text.')
  return {
    ok: true,
    request: {
      groupId: body.groupId,
      expenseId: body.expenseId,
      requestId: body.requestId,
      amountPaise: body.amountPaise,
      receivedBy: body.receivedBy,
      forMembers: body.forMembers === null ? null : (body.forMembers as string[]),
      date: body.date,
      note: typeof body.note === 'string' ? body.note : null,
    },
  }
}

const fail = (status: number, code: string, message: string): RefundApiResult => ({ status, body: { error: { code, message } } })

function statusFor(code: string | null): number {
  switch (code) {
    case '42501':
      return 403
    case 'PKY03':
    case 'PKY18':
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

export async function handleRecordRefund(body: unknown, deps: RecordRefundDeps): Promise<RefundApiResult> {
  const userId = await deps.authenticate()
  if (!userId) return fail(401, 'unauthenticated', 'Sign in to record a refund.')

  const parsed = parseRecordRefundRequest(body)
  if (!parsed.ok) return fail(400, '22023', parsed.message)
  const request = parsed.request

  const loaded = await deps.loadExpense(request.groupId, request.expenseId)
  if (!loaded || !loaded.members.some((m) => m.userId === userId && m.status === 'active')) {
    return fail(403, '42501', 'Only members can record refunds in this group.')
  }
  if (loaded.groupStatus === 'archived') return fail(409, 'PKY03', 'This group is archived. Restore it before recording refunds.')
  if (!loaded.expense) return fail(422, '22023', 'Choose an expense of this group.')
  if (loaded.expense.status !== 'approved') return fail(409, 'PKY18', 'Only approved expenses can be refunded.')
  if (!loaded.members.some((m) => m.id === request.receivedBy)) return fail(422, 'PKY14', 'Whoever got the refund must be in the group.')

  const plan = planRefund({
    amountPaise: request.amountPaise,
    participants: loaded.expense.participants,
    refunded: loaded.expense.refunded,
    forMembers: request.forMembers,
  })
  if (!plan.ok) return fail(422, plan.code === 'too_much' || plan.code === 'nothing_left' ? 'PKY17' : '22023', plan.message)

  const saved = await deps.save({
    p_user_id: userId,
    p_group_id: request.groupId,
    p_expense_id: request.expenseId,
    p_request_id: request.requestId,
    p_received_by: request.receivedBy,
    p_amount_paise: request.amountPaise,
    p_refund_date: request.date,
    p_note: request.note,
    p_shares: plan.parts.map((p) => ({ member_id: p.memberId, amount_paise: p.amountPaise })),
  })
  if (!saved.ok) {
    const status = statusFor(saved.code)
    return status === 500 ? fail(500, 'internal', "We couldn't record the refund. Please try again.") : fail(status, saved.code!, saved.message)
  }
  return { status: 200, body: { id: saved.id } }
}
