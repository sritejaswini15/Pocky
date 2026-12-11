/* ------------------------------------------------------------------------------------------------
 * Splitting a confirmed receipt item by item (Phase 7B), in the app: the form (who was there, who
 * had which item and how it's shared, how fees are divided) → the bill splitter → the live preview,
 * and saving it as a group expense through the split-receipt Edge Function.
 *
 * Every money calculation is the bill splitter's (supabase/functions/_shared/bill-split.ts). The
 * Edge Function runs the same splitter on the receipt as stored before saving, so the preview is
 * exactly what will be stored. The request carries no amounts at all: only who had what.
 * ---------------------------------------------------------------------------------------------- */
import {
  CHARGE_LINE_NAMES,
  isFixedFee,
  MAX_ITEM_WEIGHT,
  splitBill,
  type Bill,
  type BillIssue,
  type BillSplitInput,
  type BillSplitResult,
  type ChargeLineKind,
  type FeeDistribution,
  type ItemAssignment,
  type ItemSharing,
  type PersonSplit,
} from '../../supabase/functions/_shared/bill-split.ts'
import type { SplitApiError, SplitReceiptRequest } from '../../supabase/functions/_shared/split-receipt.ts'
import { EARLIEST_EXPENSE_DATE, EXPENSE_NOTE_MAX, EXPENSE_TITLE_MAX, listNames, localDateInput, normalizeLine, readFunctionError, type ExpenseCategory, type ExpenseMember } from './expenses'
import { describeGroupError, GroupActionError } from './groups'
import { formatPaise } from './money'
import type { Receipt } from './receipts'
import type { PockyClient } from './supabase'

export { CHARGE_LINE_NAMES, isFixedFee, MAX_ITEM_WEIGHT }
export type { ChargeLineKind, FeeDistribution, ItemSharing, PersonSplit, SplitReceiptRequest }

export const ITEM_SHARING_LABELS: Record<ItemSharing, string> = {
  equal: 'Equally',
  units: 'By quantity',
  weights: 'By weight',
}

/** Where a receipt is split. */
export const splitPath = (receiptId: string) => `/app/receipts/${receiptId}/split`

/* ---------- The bill ---------- */

/** The receipt's bill as the splitter takes it: each line with its id (new ones whenever it's saved). */
export function receiptBill(receipt: Receipt): Bill {
  const { bill } = receipt
  return {
    currency: bill.currency,
    items: bill.items.map((item, i) => ({ id: receipt.itemIds[i] ?? `item-${i}`, name: item.name, quantity: item.quantity, amountPaise: item.line_total_minor ?? Number.NaN })),
    charges: bill.charges.map((c, i) => ({ id: receipt.chargeIds[i] ?? `charge-${i}`, kind: c.kind, label: c.label, amountPaise: c.amount_minor ?? Number.NaN, included: c.included })),
    roundOffPaise: bill.round_off_minor,
    totalPaise: bill.total_minor ?? Number.NaN,
  }
}

/** Why a receipt can't be split yet, or null when it can. */
export function cannotSplit(receipt: Receipt): string | null {
  if (receipt.expense) return 'This receipt has already been split.'
  // A receipt is used once (Phase 9A): split in a group, or a personal expense's, never both.
  if (receipt.personalExpenseId) return 'This receipt is attached to one of your personal expenses, so it can’t be split in a group too.'
  if (receipt.status !== 'confirmed') return 'Check and confirm the receipt first: the split is worked out from the confirmed bill.'
  if (receipt.bill.currency !== 'INR') return `This bill is in ${receipt.bill.currency ?? 'another currency'}. Groups keep their books in rupees, so only a bill in rupees can be split in one.`
  return null
}

/**
 * A whole quantity of 2 to MAX_ITEM_WEIGHT can be split by quantity ("2 of 3 lassis"), between no
 * more people than that (each has at least one).
 */
export function canSplitByQuantity(quantity: number | null, people = 2): boolean {
  return quantity !== null && Number.isInteger(quantity) && quantity >= 2 && quantity <= MAX_ITEM_WEIGHT && people <= quantity
}

/* ---------- The form ---------- */

export type SplitItemDraft = {
  sharing: ItemSharing
  /** Who had it, in the group's order. */
  people: string[]
  /** By quantity or by weight: each person's number, as typed. */
  weights: Record<string, string>
}

export type SplitDraft = {
  title: string
  note: string
  category: ExpenseCategory
  /** YYYY-MM-DD */
  date: string
  paidBy: string | null
  /** Who was there (memberships), in the group's order. Anyone else is left out of the bill. */
  participants: string[]
  /** By the receipt item's id. An item that isn't here (or has nobody) isn't given out yet. */
  items: Record<string, SplitItemDraft>
  /** Fees divided equally, by charge id; every other fee is divided in proportion. */
  equalFees: string[]
}

/** A new split of a receipt: named after the shop, on the receipt's date. */
export function newSplitDraft(receipt: Receipt, today = localDateInput()): SplitDraft {
  const merchant = normalizeLine(receipt.bill.merchant ?? '')
  const date = receipt.bill.date
  return {
    title: [...merchant].slice(0, EXPENSE_TITLE_MAX).join('').trim() || 'Receipt',
    note: '',
    category: 'food',
    date: date && date >= EARLIEST_EXPENSE_DATE && date <= today ? date : today,
    paidBy: null,
    participants: [],
    items: {},
    equalFees: [],
  }
}

/** A newly chosen group: you paid, everyone was there, and nobody has had anything yet. */
export function draftForGroup(draft: SplitDraft, members: ExpenseMember[], myUserId: string | null): SplitDraft {
  const me = members.find((m) => m.userId && m.userId === myUserId)
  return { ...draft, paidBy: me?.memberId ?? null, participants: members.map((m) => m.memberId), items: {} }
}

const NOBODY: SplitItemDraft = { sharing: 'equal', people: [], weights: {} }

/** Even numbers for everyone who had it, adding up to the quantity where it can (2 and 1 of 3). */
function evenUnits(people: string[], quantity: number): Record<string, string> {
  const base = Math.floor(quantity / people.length)
  const extra = quantity % people.length
  return Object.fromEntries(people.map((id, i) => [id, String(base + (i < extra ? 1 : 0)) === '0' ? '' : String(base + (i < extra ? 1 : 0))]))
}

/** Someone had this item, or didn't after all. */
export function toggleItemPerson(draft: SplitDraft, itemId: string, memberId: string, quantity: number | null): SplitDraft {
  const item = draft.items[itemId] ?? NOBODY
  const had = new Set(item.people)
  if (had.has(memberId)) had.delete(memberId)
  else had.add(memberId)
  const people = draft.participants.filter((id) => had.has(id))
  let next: SplitItemDraft
  if (people.length < 2) next = { sharing: 'equal', people, weights: {} }
  // By quantity while there's at least one each (3 people can't share 2 coffees by the coffee).
  else if (item.sharing === 'units' && people.length <= (quantity ?? 1)) next = { sharing: 'units', people, weights: evenUnits(people, quantity ?? 1) }
  else if (item.sharing === 'weights') next = { sharing: 'weights', people, weights: Object.fromEntries(people.map((id) => [id, item.weights[id] ?? '1'])) }
  else next = { sharing: 'equal', people, weights: {} }
  return { ...draft, items: { ...draft.items, [itemId]: next } }
}

/** Everyone there had this item, shared equally (or nobody, when everyone already had it). */
export function toggleItemEveryone(draft: SplitDraft, itemId: string): SplitDraft {
  const item = draft.items[itemId] ?? NOBODY
  const everyone = draft.participants.length > 0 && draft.participants.every((id) => item.people.includes(id))
  return { ...draft, items: { ...draft.items, [itemId]: { sharing: 'equal', people: everyone ? [] : [...draft.participants], weights: {} } } }
}

/** Equally, by quantity (even numbers to start) or by weight (1 each to start). */
export function setItemSharing(draft: SplitDraft, itemId: string, sharing: ItemSharing, quantity: number | null): SplitDraft {
  const item = draft.items[itemId] ?? NOBODY
  const weights = sharing === 'units' ? evenUnits(item.people, quantity ?? 1) : sharing === 'weights' ? Object.fromEntries(item.people.map((id) => [id, '1'])) : {}
  return { ...draft, items: { ...draft.items, [itemId]: { ...item, sharing, weights } } }
}

export function setItemWeight(draft: SplitDraft, itemId: string, memberId: string, text: string): SplitDraft {
  const item = draft.items[itemId] ?? NOBODY
  return { ...draft, items: { ...draft.items, [itemId]: { ...item, weights: { ...item.weights, [memberId]: text } } } }
}

/** The items nobody has had yet, shared equally between everyone there. */
export function shareRestEqually(draft: SplitDraft, itemIds: readonly string[]): SplitDraft {
  const items = { ...draft.items }
  for (const id of itemIds) if (!items[id] || items[id].people.length === 0) items[id] = { sharing: 'equal', people: [...draft.participants], weights: {} }
  return { ...draft, items }
}

/** Someone was there, or wasn't: whoever wasn't has none of the items. `order` is the group's. */
export function toggleParticipant(draft: SplitDraft, memberId: string, order: readonly string[]): SplitDraft {
  const there = new Set(draft.participants)
  if (there.has(memberId)) there.delete(memberId)
  else there.add(memberId)
  const participants = order.filter((id) => there.has(id))
  if (there.has(memberId)) return { ...draft, participants }
  const items: Record<string, SplitItemDraft> = {}
  for (const [id, item] of Object.entries(draft.items)) {
    const people = item.people.filter((p) => p !== memberId)
    const { [memberId]: _gone, ...weights } = item.weights
    items[id] = people.length < 2 ? { sharing: 'equal', people, weights: {} } : { ...item, people, weights }
  }
  return { ...draft, participants, items }
}

export function setFeeDistribution(draft: SplitDraft, chargeId: string, distribution: FeeDistribution): SplitDraft {
  const others = draft.equalFees.filter((id) => id !== chargeId)
  return { ...draft, equalFees: distribution === 'equal' ? [...others, chargeId] : others }
}

/* ---------- Checking it, with the bill splitter ---------- */

export type SplitErrors = Partial<Record<'title' | 'date' | 'paidBy' | 'note' | 'participants' | 'items' | 'bill', string>>

export type SplitEvaluation = {
  /** The bill splitter's answer: the split (once everything is valid) or its issues, and the summary. */
  result: BillSplitResult
  /** What the splitter was given: the request carries exactly this. */
  input: Pick<BillSplitInput, 'participants' | 'assignments' | 'fees'>
  errors: SplitErrors
  /** By item id. */
  itemErrors: Record<string, string>
  ok: boolean
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/
const length = (text: string) => [...text].length

/** The form → the splitter's input → what each part of the form should say. */
export function evaluateSplit(draft: SplitDraft, receipt: Receipt, members: ExpenseMember[], { today = localDateInput() }: { today?: string } = {}): SplitEvaluation {
  const errors: SplitErrors = {}
  const title = normalizeLine(draft.title)
  if (!title) errors.title = 'Give the expense a title.'
  else if (length(title) > EXPENSE_TITLE_MAX) errors.title = `Keep it under ${EXPENSE_TITLE_MAX} characters.`
  else if (CONTROL_CHARS.test(title)) errors.title = "The title can't contain control characters."
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.date) || Number.isNaN(Date.parse(`${draft.date}T00:00:00Z`))) errors.date = 'Pick the date of the expense.'
  else if (draft.date < EARLIEST_EXPENSE_DATE) errors.date = 'Pick a date from 2000 onwards.'
  else if (draft.date > today) errors.date = "The date can't be in the future."
  if (length(draft.note.trim()) > EXPENSE_NOTE_MAX) errors.note = `Keep the note under ${EXPENSE_NOTE_MAX} characters.`
  const inGroup = new Set(members.map((m) => m.memberId))
  if (!draft.paidBy || !inGroup.has(draft.paidBy)) errors.paidBy = 'Choose who paid.'

  const bill = receiptBill(receipt)
  const itemIds = new Set(bill.items.map((i) => i.id))
  const participants = draft.participants.filter((id) => inGroup.has(id))
  const there = new Set(participants)
  const assignments: ItemAssignment[] = []
  for (const item of bill.items) {
    const d = draft.items[item.id]
    if (!d || !itemIds.has(item.id)) continue
    const people = d.people.filter((id) => there.has(id))
    if (people.length === 0) continue
    assignments.push({
      itemId: item.id,
      sharing: d.sharing,
      people: people.map((participantId) => {
        const text = (d.weights[participantId] ?? '').trim()
        return { participantId, weight: d.sharing === 'equal' ? null : /^\d+$/.test(text) ? Number(text) : Number.NaN }
      }),
    })
  }
  const feeIds = new Set(bill.charges.filter((c) => isFixedFee(c.kind) && !c.included).map((c) => c.id))
  const fees = draft.equalFees.filter((id) => feeIds.has(id)).map((chargeId) => ({ chargeId, distribution: 'equal' as const }))
  const input = { participants, assignments, fees }
  const result = splitBill({ bill, ...input, groupMemberIds: members.map((m) => m.memberId) })

  const itemErrors: Record<string, string> = {}
  if (!result.ok) {
    const names = (issue: BillIssue) => listNames((issue.participantIds ?? []).map((id) => nameIn(members, id)))
    for (const issue of result.issues) {
      if (issue.itemId) {
        itemErrors[issue.itemId] ??= issue.code === 'item_unassigned' ? 'Who had this?' : issue.message
        continue
      }
      switch (issue.code) {
        case 'participants_empty':
          errors.participants ??= 'Pick who was there.'
          break
        case 'participant_without_items': {
          // Premature while there are items to give out: they may be theirs.
          if (result.summary.unassignedItemIds.length) break
          const n = issue.participantIds?.length ?? 0
          errors.participants ??= `${names(issue)} ${n === 1 ? "hasn't" : "haven't"} had anything. Give them an item, or take them out of the bill.`
          break
        }
        case 'participant_total_not_positive':
          errors.participants ??= `${names(issue)} would owe nothing. Take them out of the bill, or give them an item.`
          break
        case 'participant_subtotal_negative':
          errors.participants ??= `${names(issue)}: their items come to less than nothing. Give them something else too.`
          break
        case 'currency_not_supported':
        case 'bill_invalid':
        case 'items_total_not_positive':
          errors.bill ??= issue.message
          break
        default:
          if (issue.field === 'participants') errors.participants ??= issue.message
          else errors.bill ??= issue.message
      }
    }
    const left = result.summary.unassignedItemIds.length
    if (left) errors.items = `${left} ${left === 1 ? 'item' : 'items'} still to give out (${formatPaise(result.summary.unassignedPaise)}).`
  }
  const ok = result.ok && Object.keys(errors).length === 0
  return { result, input, errors, itemErrors, ok }
}

function nameIn(members: ExpenseMember[], memberId: string): string {
  return members.find((m) => m.memberId === memberId)?.name ?? 'Someone'
}

/* ---------- Saving ---------- */

/** The request for the split-receipt function: who had what, never an amount. */
export function toSplitReceiptRequest(receiptId: string, groupId: string, requestId: string, draft: SplitDraft, evaluation: SplitEvaluation): SplitReceiptRequest {
  const note = draft.note.trim()
  return {
    receiptId,
    groupId,
    requestId,
    title: normalizeLine(draft.title),
    note: note ? note : null,
    category: draft.category,
    date: draft.date,
    paidBy: draft.paidBy ?? '',
    participants: evaluation.input.participants,
    items: evaluation.input.assignments.map((a) => ({ itemId: a.itemId, sharing: a.sharing, people: a.people.map((p) => ({ participantId: p.participantId, weight: p.weight })) })),
    fees: (evaluation.input.fees ?? []).map((f) => ({ chargeId: f.chargeId, distribution: f.distribution })),
  }
}

const SPLIT_ERRORS: Record<string, string> = {
  PKY03: 'This group is archived. Restore it before adding expenses.',
  PKY14: "Someone in the bill isn't in the group any more. Check who was there and try again.",
  PKY15: "The amounts don't add up to the bill. Please try again.",
  '22023': "Some details of this split weren't accepted. Check them and try again.",
  network: "We couldn't reach Pocky. Check your connection and try again.",
}

/** Maps an error from the split-receipt function to a message. */
export function describeSplitError(error: Partial<Pick<SplitApiError, 'code' | 'message'>> | null | undefined): GroupActionError {
  const code = error?.code ?? null
  if (code === 'unauthenticated' || code === 'PGRST301' || code === 'PGRST303') return describeGroupError({ code: 'PGRST301', message: 'JWT expired' }, 'create')
  // The receipt's state (not confirmed, already split, changed) and permissions: the server says which.
  if ((code === 'PKY28' || code === '42501') && error?.message) return new GroupActionError(error.message, code)
  return new GroupActionError((code && SPLIT_ERRORS[code]) ?? "We couldn't save the expense. Please try again.", code)
}

/**
 * Saves the split through the split-receipt Edge Function and returns the expense's id. The server
 * divides the receipt itself. `request.requestId` makes it safe to retry: the same request again
 * returns the expense already created.
 */
export async function splitReceipt(client: PockyClient, request: SplitReceiptRequest): Promise<string> {
  const { data, error } = await client.functions.invoke<{ id?: unknown }>('split-receipt', { body: request })
  if (error) throw describeSplitError(await readFunctionError(error))
  if (!data || typeof data.id !== 'string') throw describeSplitError(null)
  return data.id
}

/* ---------- Describing a person's part ---------- */

/** "×2", "1 of 2", "shared by 3", "2 of 5 parts": how much of an item someone had. */
export function itemPortion(sharing: ItemSharing | null, weight: number | null, sharers: number, quantity: number | null, totalWeight: number): string | null {
  if (sharers <= 1) return quantity !== null && quantity !== 1 ? `×${formatQuantity(quantity)}` : null
  if (sharing === 'units') return `${weight ?? 0} of ${formatQuantity(quantity ?? 1)}`
  if (sharing === 'weights') return `${weight ?? 0} of ${totalWeight} parts`
  return `shared by ${sharers}`
}

/** 2 → "2", 0.535 → "0.535". */
export function formatQuantity(quantity: number): string {
  return String(Math.round(quantity * 1000) / 1000)
}
