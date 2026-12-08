/**
 * Finalizing a group's expenses on the server: what the finalize-settlement-round Edge Function
 * does with a request, minus the I/O (passed in, so this runs under Deno and in unit tests).
 *
 *   1. Who is asking (a verified session) and is the request well formed?
 *   2. Is the caller an active member? A request they already saved returns that round (retries
 *      are safe). Are they an admin, and is the group active?
 *   3. The snapshot: the group's latest journal entry and every non-zero balance (the sum of each
 *      member's postings). It must be the one the app showed (asOfEntryId): if anything was posted
 *      since, the plan the person confirmed is out of date.
 *   4. Nothing in the way: no payment waiting to be confirmed (it would change the balances), no
 *      round already open.
 *   5. simplifyDebts works out the plan from the balances alone: largest debtor pays largest
 *      creditor, in integer paise, every balance ending at exactly zero. The request never carries
 *      the plan.
 *   6. One database call saves the round (public.save_settlement_round, server only), which checks
 *      everything again under a lock on the group, including that the plan settles every balance
 *      exactly and that these balances weren't finalized already.
 *
 * The app works out the same plan from the same postings (finalizePreview in
 * src/lib/settlementRounds.ts, with planRound below), so the proposed settlements people confirm
 * are what is saved.
 */
import { simplifyDebts, type NetBalance, type Transfer } from './debt-simplification.ts'

/** What the app sends. */
export interface FinalizeRoundRequest {
  groupId: string
  /** Makes retries safe: the same request id returns the round saved first. */
  requestId: string
  /** The group's latest journal entry when the plan was shown: the snapshot it was worked out from. */
  asOfEntryId: number
  /** Keep the balances outstanding instead of settling them now: the round is saved carried forward. */
  carryForward: boolean
}

/** The group as the server finds it (public.get_settlement_snapshot). */
export interface SettlementSnapshot {
  groupStatus: 'active' | 'archived'
  /** Current and invited memberships. */
  members: { id: string; userId: string | null; status: 'active' | 'pending'; role: 'admin' | 'member' }[]
  /** The group's latest journal entry, or null when nothing has been posted. */
  asOfEntryId: number | null
  /** Every non-zero balance, by member id. */
  balances: { memberId: string; balancePaise: number }[]
  /** Payments waiting for whoever was paid to confirm them. */
  pendingPayments: number
  /** The open round's number, if one is open. */
  openRound: number | null
  /** The round this user already saved for this request id, if they did: a retry gets it back. */
  savedRoundId: string | null
}

/** The arguments of public.save_settlement_round (callable by the server only). */
export interface SaveRoundArgs {
  p_user_id: string
  p_group_id: string
  p_request_id: string
  p_as_of_entry_id: number
  p_balances: { member_id: string; balance_paise: number }[]
  p_transfers: { from_member_id: string; to_member_id: string; amount_paise: number }[]
  p_carry_forward: boolean
}

export interface RoundApiError {
  /**
   * 'unauthenticated' · '42501' not an admin or member · 'PKY03' archived · 'PKY19' a round is open or
   * these balances were finalized · 'PKY20' the balances changed · 'PKY21' nothing to settle ·
   * 'PKY22' payments waiting to be confirmed · 'PKY25' the plan doesn't add up · '22023' invalid · 'internal'
   */
  code: string
  message: string
}

export type RoundApiResult = { status: 200; body: { id: string } } | { status: number; body: { error: RoundApiError } }

export interface FinalizeRoundDeps {
  /** The signed-in user's id from a verified session, or null. */
  authenticate(): Promise<string | null>
  /** The group's snapshot (and the round this user saved for this request, if any), or null if there is no such group. */
  loadSnapshot(groupId: string, userId: string, requestId: string): Promise<SettlementSnapshot | null>
  /** Calls save_settlement_round; a database error comes back with its code. */
  save(args: SaveRoundArgs): Promise<{ ok: true; id: string } | { ok: false; code: string | null; message: string }>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function parseFinalizeRoundRequest(body: unknown): { ok: true; request: FinalizeRoundRequest } | { ok: false; message: string } {
  const bad = (message: string) => ({ ok: false as const, message })
  if (!isObject(body)) return bad('Send the request as a JSON object.')
  if (!isUuid(body.groupId)) return bad('Choose a group.')
  if (!isUuid(body.requestId)) return bad('A request id is required.')
  if (typeof body.asOfEntryId !== 'number' || !Number.isSafeInteger(body.asOfEntryId) || body.asOfEntryId < 1) {
    return bad('Say which balances the plan was worked out from.')
  }
  if (typeof body.carryForward !== 'boolean') return bad('Choose whether to settle up now or carry the balances forward.')
  return { ok: true, request: { groupId: body.groupId, requestId: body.requestId, asOfEntryId: body.asOfEntryId, carryForward: body.carryForward } }
}

/** The plan for a snapshot's balances: who pays whom, largest first. */
export function planRound(balances: readonly { memberId: string; balancePaise: number }[]): Transfer[] {
  return simplifyDebts(balances.map((b): NetBalance => ({ id: b.memberId, balancePaise: b.balancePaise })))
}

const fail = (status: number, code: string, message: string): RoundApiResult => ({ status, body: { error: { code, message } } })

function statusFor(code: string | null): number {
  switch (code) {
    case '42501':
      return 403
    case 'PKY03':
    case 'PKY19':
    case 'PKY20':
    case 'PKY21':
    case 'PKY22':
      return 409
    case 'PKY25':
    case '22023':
    case '23514':
    case '23503':
      return 422
    default:
      return 500
  }
}

export async function handleFinalizeRound(body: unknown, deps: FinalizeRoundDeps): Promise<RoundApiResult> {
  const userId = await deps.authenticate()
  if (!userId) return fail(401, 'unauthenticated', "Sign in to finalize the group's expenses.")

  const parsed = parseFinalizeRoundRequest(body)
  if (!parsed.ok) return fail(400, '22023', parsed.message)
  const request = parsed.request

  const snapshot = await deps.loadSnapshot(request.groupId, userId, request.requestId)
  const me = snapshot?.members.find((m) => m.userId === userId && m.status === 'active')
  if (!snapshot || !me) return fail(403, '42501', "Only members can finalize this group's expenses.")
  // A retry of a request already saved (say, after a lost response) gets that round back, whatever
  // has happened since: it is open now, or payments have been made by it.
  if (snapshot.savedRoundId) return { status: 200, body: { id: snapshot.savedRoundId } }
  if (me.role !== 'admin') return fail(403, '42501', "Only admins can finalize the group's expenses.")
  if (snapshot.groupStatus === 'archived') return fail(409, 'PKY03', 'This group is archived. Restore it before finalizing.')
  if (snapshot.asOfEntryId === null || snapshot.balances.length === 0) {
    return fail(409, 'PKY21', 'Everyone is settled up: there is nothing to finalize.')
  }
  if (snapshot.asOfEntryId !== request.asOfEntryId) {
    return fail(409, 'PKY20', 'The balances changed while you were looking at them. Check the new plan.')
  }
  if (snapshot.pendingPayments > 0) {
    return fail(409, 'PKY22', 'Some payments are waiting to be confirmed. Confirm, decline or cancel them first.')
  }
  if (snapshot.openRound !== null) {
    return fail(409, 'PKY19', `Round ${snapshot.openRound} is still open. Settle it or carry it forward first.`)
  }

  const plan = planRound(snapshot.balances)
  const saved = await deps.save({
    p_user_id: userId,
    p_group_id: request.groupId,
    p_request_id: request.requestId,
    p_as_of_entry_id: snapshot.asOfEntryId,
    p_balances: snapshot.balances.map((b) => ({ member_id: b.memberId, balance_paise: b.balancePaise })),
    p_transfers: plan.map((t) => ({ from_member_id: t.fromId, to_member_id: t.toId, amount_paise: t.amountPaise })),
    p_carry_forward: request.carryForward,
  })
  if (!saved.ok) {
    const status = statusFor(saved.code)
    return status === 500 ? fail(500, 'internal', "We couldn't finalize the group's expenses. Please try again.") : fail(status, saved.code!, saved.message)
  }
  return { status: 200, body: { id: saved.id } }
}

/** Reads public.get_settlement_snapshot's JSON. Null for no such group. */
export function readSnapshot(json: unknown): SettlementSnapshot | null {
  if (!isObject(json)) return null
  const members = Array.isArray(json.members) ? json.members.filter(isObject) : []
  const balances = Array.isArray(json.balances) ? json.balances.filter(isObject) : []
  return {
    groupStatus: json.group_status === 'archived' ? 'archived' : 'active',
    members: members.map((m) => ({
      id: String(m.id),
      userId: typeof m.user_id === 'string' ? m.user_id : null,
      status: m.status === 'active' ? 'active' : 'pending',
      role: m.role === 'admin' ? 'admin' : 'member',
    })),
    asOfEntryId: typeof json.as_of_entry_id === 'number' ? json.as_of_entry_id : null,
    balances: balances.map((b) => ({ memberId: String(b.member_id), balancePaise: Number(b.balance_paise) })),
    pendingPayments: typeof json.pending_payments === 'number' ? json.pending_payments : 0,
    openRound: typeof json.open_round === 'number' ? json.open_round : null,
    savedRoundId: typeof json.saved_round_id === 'string' ? json.saved_round_id : null,
  }
}
