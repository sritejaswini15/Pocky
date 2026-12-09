import { useId, type ReactNode } from 'react'
import type { ExpenseMember } from '../../lib/expenses'
import { formatPaise } from '../../lib/money'
import type { Receipt } from '../../lib/receipts'
import {
  canSplitByQuantity,
  CHARGE_LINE_NAMES,
  isFixedFee,
  formatQuantity,
  ITEM_SHARING_LABELS,
  itemPortion,
  MAX_ITEM_WEIGHT,
  type ItemSharing,
  type PersonSplit,
  type SplitEvaluation,
  type SplitItemDraft,
} from '../../lib/receiptSplit'
import { CheckIcon } from '../icons'
import { cx } from '../ui'
import { FieldError, PersonAvatar, PersonChip, personLabel, Stepper } from '../expenses/fields'

/* The parts of the item-by-item split page (/app/receipts/:receiptId/split). */

/** −₹210.00 for money taken off. */
export const signedPaise = (paise: number) => (paise < 0 ? `−${formatPaise(-paise)}` : formatPaise(paise))

const SHARINGS: ItemSharing[] = ['equal', 'units', 'weights']

/** One line of the bill: who had it and, when several did, how they shared it. */
export function SplitItemRow({
  index,
  itemId,
  name,
  quantity,
  amountPaise,
  draft,
  people,
  meId,
  error,
  disabled,
  onToggle,
  onEveryone,
  onSharing,
  onWeight,
}: {
  index: number
  itemId: string
  name: string
  quantity: number | null
  amountPaise: number
  draft: SplitItemDraft | undefined
  /** Who was there. */
  people: ExpenseMember[]
  meId: string | null
  error: string | null
  disabled: boolean
  onToggle: (memberId: string) => void
  onEveryone: () => void
  onSharing: (sharing: ItemSharing) => void
  onWeight: (memberId: string, text: string) => void
}) {
  const ids = { error: useId(), sharing: useId() }
  const had = new Set(draft?.people ?? [])
  const holders = people.filter((p) => had.has(p.memberId))
  const sharing = holders.length >= 2 ? (draft?.sharing ?? 'equal') : 'equal'
  const everyone = people.length > 0 && people.every((p) => had.has(p.memberId))
  const label = name || `Item ${index + 1}`
  const units = sharing === 'units'
  const given = units ? holders.reduce((sum, p) => sum + (/^\d+$/.test(draft?.weights[p.memberId] ?? '') ? Number(draft?.weights[p.memberId]) : 0), 0) : 0
  const free = amountPaise === 0

  return (
    <li
      className={cx('grid gap-2.5 rounded-xl border bg-bg p-3 outline-none focus-visible:ring-2 focus-visible:ring-bar', error ? 'border-badi' : 'border-line')}
      data-testid="split-item"
      aria-labelledby={`${ids.sharing}-name`}
      aria-describedby={error ? ids.error : undefined}
      tabIndex={error ? -1 : undefined}
      data-invalid={error ? '' : undefined}
    >
      <div className="flex items-baseline justify-between gap-3">
        <p id={`${ids.sharing}-name`} className="m-0 min-w-0 font-extrabold [overflow-wrap:anywhere]">
          {label}
          {quantity !== null && quantity !== 1 && <span className="ml-1.5 text-sm font-bold text-mute">×{formatQuantity(quantity)}</span>}
        </p>
        <b className={cx('shrink-0 tabular-nums', amountPaise < 0 && 'text-goodi')}>{signedPaise(amountPaise)}</b>
      </div>
      {free && holders.length === 0 && <p className="m-0 text-[13px] text-mute">₹0, so nobody needs to have it.</p>}

      <div className="flex flex-wrap gap-1.5" role="group" aria-label={`Who had ${label}?`}>
        {people.length > 1 && (
          <button
            type="button"
            aria-pressed={everyone}
            onClick={onEveryone}
            disabled={disabled}
            className={cx(
              'inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3 text-sm font-bold transition-colors disabled:opacity-60',
              everyone ? 'border-transparent bg-pink text-pinkink' : 'border-line bg-bg text-ink/80 hover:bg-chip',
            )}
          >
            Everyone {everyone && <CheckIcon className="size-3.5" />}
          </button>
        )}
        {people.map((p) => (
          <PersonChip key={p.memberId} person={p} meId={meId} pressed={had.has(p.memberId)} onToggle={() => onToggle(p.memberId)} disabled={disabled} />
        ))}
      </div>

      {holders.length >= 2 && (
        <fieldset className="m-0 grid gap-2 border-0 p-0">
          <legend className="mb-1 p-0 text-sm font-extrabold">How is {label} shared?</legend>
          <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl bg-chip p-1">
            {SHARINGS.filter((s) => s !== 'units' || canSplitByQuantity(quantity, holders.length)).map((s) => (
              <label key={s} className="cursor-pointer">
                <input
                  type="radio"
                  name={`${ids.sharing}-${itemId}`}
                  value={s}
                  checked={sharing === s}
                  onChange={() => onSharing(s)}
                  disabled={disabled}
                  className="peer sr-only"
                />
                <span
                  className={cx(
                    'grid min-h-9 place-items-center rounded-lg px-3 text-center text-sm font-extrabold text-mute transition-colors hover:text-ink',
                    'peer-checked:bg-panel peer-checked:text-ink peer-checked:shadow-soft',
                    'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-chip',
                  )}
                >
                  {ITEM_SHARING_LABELS[s]}
                </span>
              </label>
            ))}
          </div>
          {sharing !== 'equal' && (
            <ul className="m-0 grid list-none gap-2 p-0">
              {holders.map((p) => {
                const who = personLabel(p, meId)
                const noun = units ? 'quantity' : 'weight'
                return (
                  <li key={p.memberId} className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2 text-sm font-bold">
                      <PersonAvatar person={p} className="size-7 text-sm" />
                      <span className="truncate">{who}</span>
                    </span>
                    <Stepper
                      value={draft?.weights[p.memberId] ?? ''}
                      min={1}
                      max={units ? (quantity ?? 1) : MAX_ITEM_WEIGHT}
                      onChange={(n) => onWeight(p.memberId, String(n))}
                      onType={(text) => onWeight(p.memberId, text)}
                      label={`${label}: ${who === 'You' ? 'your' : `${who}'s`} ${noun}`}
                      lessLabel={`Less ${label} for ${who}`}
                      moreLabel={`More ${label} for ${who}`}
                      disabled={disabled}
                      compact
                    />
                  </li>
                )
              })}
            </ul>
          )}
          {units && quantity !== null && (
            <p className={cx('m-0 text-[13px] font-semibold', given === quantity ? 'text-mute' : 'text-badi')}>
              {given} of {formatQuantity(quantity)} given out
            </p>
          )}
          {sharing === 'weights' && <p className="m-0 text-[13px] text-mute">Shared in proportion to these numbers: 2 pays twice what 1 does.</p>}
        </fieldset>
      )}
      <FieldError id={ids.error}>{error}</FieldError>
    </li>
  )
}

/* ---------- The preview ---------- */

function Line({ label, paise, testId, strong }: { label: ReactNode; paise: number; testId?: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-2">
      <dt className={strong ? 'font-extrabold' : 'text-mute'}>{label}</dt>
      <dd className={cx('m-0 tabular-nums', strong ? 'font-black' : 'font-bold')} data-testid={testId}>
        {signedPaise(paise)}
      </dd>
    </div>
  )
}

/** One person's part: their items (and how much of each), then their part of every charge. */
function PersonCard({ person, part, receipt, evaluation, meId }: { person: ExpenseMember; part: PersonSplit; receipt: Receipt; evaluation: SplitEvaluation; meId: string | null }) {
  const name = personLabel(person, meId)
  const split = evaluation.result.ok ? evaluation.result.split : null
  const itemsById = new Map(receipt.itemIds.map((id, i) => [id, receipt.bill.items[i]!]))
  const itemSplits = new Map(split?.items.map((i) => [i.itemId, i]) ?? [])
  return (
    <li className="rounded-xl border border-line bg-bg p-3" data-testid="split-person" aria-label={name}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 font-extrabold">
          <PersonAvatar person={person} />
          <span className="truncate">{name}</span>
          {person.invited && <span className="text-[12px] font-semibold text-mute">invited</span>}
        </span>
        <b className="text-lg font-black tabular-nums" data-testid="split-person-total">
          {formatPaise(part.totalPaise)}
        </b>
      </div>
      <dl className="m-0 grid gap-1 text-sm">
        {part.items.map((it) => {
          const item = itemsById.get(it.itemId)
          const shared = itemSplits.get(it.itemId)
          const portion = item
            ? itemPortion(shared?.sharing ?? 'equal', it.weight, shared?.shares.length ?? 1, item.quantity, shared?.shares.reduce((s, x) => s + (x.weight ?? 0), 0) ?? 0)
            : null
          return (
            <Line
              key={it.itemId}
              label={
                <>
                  {item?.name || 'Item'}
                  {portion && <span className="ml-1 text-[12px] font-semibold">({portion})</span>}
                </>
              }
              paise={it.amountPaise}
            />
          )
        })}
        <div className="my-1 border-t border-dashed border-line" />
        <Line label="Subtotal" paise={part.subtotalPaise} strong />
        {part.taxPaise !== 0 && <Line label="Tax" paise={part.taxPaise} />}
        {part.serviceChargePaise !== 0 && <Line label="Service charge" paise={part.serviceChargePaise} />}
        {part.feesPaise !== 0 && <Line label="Fees" paise={part.feesPaise} />}
        {part.discountPaise !== 0 && <Line label="Discount" paise={part.discountPaise} />}
        {part.roundOffPaise !== 0 && <Line label="Round-off" paise={part.roundOffPaise} />}
        {part.unitemisedPaise !== 0 && <Line label="Not itemised on the bill" paise={part.unitemisedPaise} />}
        <div className="my-1 border-t border-line" />
        <Line label="Owes" paise={part.totalPaise} strong />
      </dl>
    </li>
  )
}

/**
 * Who owes what, straight from the bill splitter: before everything is given out, each person's
 * items so far; once it's complete, everyone's whole part, line by line, and the check that the
 * parts add up to the bill's total exactly. `footer` holds the save button.
 */
export function SplitPreview({
  receipt,
  evaluation,
  people,
  payer,
  meId,
  title,
  showIssues,
  footer,
}: {
  receipt: Receipt
  evaluation: SplitEvaluation
  /** Who was there. */
  people: ExpenseMember[]
  payer: ExpenseMember | null
  meId: string | null
  title: string
  showIssues: boolean
  footer: ReactNode
}) {
  const { result } = evaluation
  const totalPaise = receipt.bill.total_minor ?? 0
  const split = result.ok ? result.split : null
  const parts = new Map(split?.participants.map((p) => [p.participantId, p]) ?? [])
  const added = split ? split.participants.reduce((sum, p) => sum + p.totalPaise, 0) : null
  const left = result.summary.unassignedItemIds.length

  let status: ReactNode
  if (split && added === totalPaise) {
    status = (
      <span className="inline-flex items-center gap-1.5 text-goodi" data-testid="split-adds-up">
        <CheckIcon className="size-3.5" /> Adds up to {formatPaise(added)}, the bill's total
      </span>
    )
  } else if (left) {
    status = `${left} ${left === 1 ? 'item' : 'items'} still to give out (${formatPaise(result.summary.unassignedPaise)})`
  } else if (people.length === 0) {
    status = 'Pick who was there'
  } else {
    status = evaluation.errors.participants ?? Object.values(evaluation.itemErrors)[0] ?? evaluation.errors.bill ?? 'Finish the split'
  }

  return (
    <section aria-labelledby="split-preview-title" className="rounded-2xl border border-line bg-panel shadow-soft">
      <div className="border-b border-line px-4 pt-4 pb-3">
        <h2 id="split-preview-title" className="text-[19px]">
          Who owes what
        </h2>
        <div className="mt-2 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="m-0 truncate text-sm font-bold text-mute">{title.trim() || 'Receipt'}</p>
            <p className="m-0 text-[13px] text-mute">
              Paid by <span className="font-extrabold text-ink">{payer ? personLabel(payer, meId) : '—'}</span>
            </p>
          </div>
          <div className="text-right">
            <span className="block text-[12px] font-extrabold tracking-wide text-mute uppercase">Bill total</span>
            <b className="block text-[28px] leading-tight font-black tabular-nums" data-testid="split-total">
              {formatPaise(totalPaise)}
            </b>
          </div>
        </div>
        <p className="mt-2 mb-0 text-sm font-bold" role="status" data-testid="split-status">
          {status}
        </p>
      </div>
      <div className="grid gap-3 p-4">
        {people.length > 0 && (
          <ul className="m-0 grid list-none gap-2.5 p-0">
            {people.map((p) => {
              const part = parts.get(p.memberId)
              if (part) return <PersonCard key={p.memberId} person={p} part={part} receipt={receipt} evaluation={evaluation} meId={meId} />
              const subtotal = result.summary.subtotals[p.memberId] ?? 0
              return (
                <li key={p.memberId} className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-line px-3 py-2.5" data-testid="split-person" aria-label={personLabel(p, meId)}>
                  <span className="flex min-w-0 items-center gap-2 font-bold">
                    <PersonAvatar person={p} />
                    <span className="truncate">{personLabel(p, meId)}</span>
                  </span>
                  <span className="text-sm text-mute tabular-nums">{subtotal ? `Items so far ${signedPaise(subtotal)}` : 'No items yet'}</span>
                </li>
              )
            })}
          </ul>
        )}
        {showIssues && evaluation.errors.participants && <FieldError>{evaluation.errors.participants}</FieldError>}
        {footer}
      </div>
    </section>
  )
}

/** The bill's charges as they'll be divided: proportional or equal for fees, the rest as they come. */
export function ChargeList({
  receipt,
  equalFees,
  disabled,
  onDistribution,
}: {
  receipt: Receipt
  equalFees: readonly string[]
  disabled: boolean
  onDistribution: (chargeId: string, equal: boolean) => void
}) {
  const id = useId()
  const { bill } = receipt
  const itemsPaise = bill.items.reduce((sum, i) => sum + (i.line_total_minor ?? 0), 0)
  const linesPaise =
    itemsPaise +
    bill.charges.reduce((sum, c) => sum + (c.included ? 0 : c.kind === 'discount' ? -(c.amount_minor ?? 0) : (c.amount_minor ?? 0)), 0) +
    (bill.round_off_minor ?? 0)
  const difference = (bill.total_minor ?? 0) - linesPaise
  const rows = bill.charges.map((c, i) => ({ c, chargeId: receipt.chargeIds[i] ?? `charge-${i}` }))
  const shown = rows.filter(({ c }) => !c.included && (c.amount_minor ?? 0) !== 0)
  const included = rows.filter(({ c }) => c.included && (c.amount_minor ?? 0) !== 0)
  const nothing = shown.length === 0 && !bill.round_off_minor && difference === 0

  return (
    <div className="grid gap-2.5">
      {nothing && <p className="m-0 text-sm text-mute">No taxes, charges or discounts on this bill: everyone pays for their items.</p>}
      {shown.length > 0 && (
        <ul className="m-0 grid list-none gap-2 p-0">
          {shown.map(({ c, chargeId }) => {
            const fee = isFixedFee(c.kind)
            const name = c.label.trim() || CHARGE_LINE_NAMES[c.kind]
            const equal = equalFees.includes(chargeId)
            const amount = c.kind === 'discount' ? -(c.amount_minor ?? 0) : (c.amount_minor ?? 0)
            return (
              <li key={chargeId} className="grid gap-2 rounded-xl border border-line bg-bg p-3" data-testid="split-charge">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 font-extrabold [overflow-wrap:anywhere]">{name}</span>
                  <b className={cx('shrink-0 tabular-nums', amount < 0 && 'text-goodi')}>{signedPaise(amount)}</b>
                </div>
                {fee ? (
                  <fieldset className="m-0 border-0 p-0">
                    <legend className="sr-only">How is {name} divided?</legend>
                    <div className="flex w-fit max-w-full flex-wrap gap-1 rounded-xl bg-chip p-1">
                      {[
                        [false, 'In proportion'],
                        [true, 'Equally'],
                      ].map(([value, text]) => (
                        <label key={String(value)} className="cursor-pointer">
                          <input
                            type="radio"
                            name={`${id}-${chargeId}`}
                            checked={equal === value}
                            onChange={() => onDistribution(chargeId, value as boolean)}
                            disabled={disabled}
                            className="peer sr-only"
                          />
                          <span
                            className={cx(
                              'grid min-h-9 place-items-center rounded-lg px-3 text-center text-sm font-extrabold text-mute transition-colors hover:text-ink',
                              'peer-checked:bg-panel peer-checked:text-ink peer-checked:shadow-soft',
                              'peer-focus-visible:ring-2 peer-focus-visible:ring-bar peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-chip',
                            )}
                          >
                            {text as string}
                          </span>
                        </label>
                      ))}
                    </div>
                    <p className="mt-1.5 mb-0 text-[13px] text-mute">
                      {equal ? 'Everyone pays the same part of it.' : "In proportion to each person's items."}
                    </p>
                  </fieldset>
                ) : (
                  <p className="m-0 text-[13px] text-mute">In proportion to each person's items.</p>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {(bill.round_off_minor ?? 0) !== 0 && (
        <div className="flex items-baseline justify-between gap-3 rounded-xl border border-line bg-bg p-3 text-sm" data-testid="split-charge">
          <span>
            <span className="font-extrabold">Round-off</span> <span className="text-mute">· in proportion</span>
          </span>
          <b className="tabular-nums">{signedPaise(bill.round_off_minor ?? 0)}</b>
        </div>
      )}
      {difference !== 0 && (
        <div className="grid gap-1 rounded-xl border border-line bg-bg p-3 text-sm" data-testid="split-charge">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-extrabold">Not itemised on the bill</span>
            <b className="tabular-nums">{signedPaise(difference)}</b>
          </div>
          <p className="m-0 text-[13px] text-mute">
            The total is {difference > 0 ? 'more' : 'less'} than the bill's lines come to (a tax or charge that wasn't printed, perhaps). It's shared in proportion,
            so the parts still add up to the total.
          </p>
        </div>
      )}
      {included.length > 0 && (
        <p className="m-0 text-[13px] text-mute" id={`${id}-included`}>
          Already in the prices, so not added again: {included.map(({ c }) => `${c.label.trim() || 'Tax'} ${formatPaise(c.amount_minor ?? 0)}`).join(', ')}.
        </p>
      )}
    </div>
  )
}
