import { useEffect, useState, type ReactNode } from 'react'
import { useAuth } from '../../auth/context'
import { formatLedgerDate } from '../../lib/ledger'
import { localPhotoUrl } from '../../lib/receiptPhotos'
import {
  billTotals,
  CHARGE_KIND_NAMES,
  checkBill,
  describeCheck,
  formatMinor,
  quantityToInput,
  RECEIPT_STATUS_LABELS,
  receiptPhotoUrl,
  type ReceiptBill,
  type ReceiptExtraction,
  type ReceiptPhotoRef,
  type ReceiptStatus,
} from '../../lib/receipts'
import { cx } from '../ui'

export const RECEIPTS_PATH = '/app/receipts'
export const NEW_RECEIPT_PATH = '/app/receipts/new'
export const receiptPath = (id: string) => `/app/receipts/${encodeURIComponent(id)}`

const STATUS_STYLES: Record<ReceiptStatus, string> = {
  review: 'bg-warn text-warni',
  confirmed: 'bg-good text-goodi',
}

export function ReceiptStatusPill({ status, className }: { status: ReceiptStatus; className?: string }) {
  return (
    <span className={cx('inline-block rounded-lg px-2 py-px text-[13px] font-extrabold whitespace-nowrap', STATUS_STYLES[status], className)}>
      {RECEIPT_STATUS_LABELS[status]}
    </span>
  )
}

/** "Check this" with a "Looks right" button: Pocky wasn't sure it read this right. */
export function UnsureBadge({ what, onLooksRight, id }: { what: string; onLooksRight: () => void; id?: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span id={id} className="rounded-lg bg-warn px-2 py-px text-[12px] font-extrabold whitespace-nowrap text-warni">
        Check this
      </span>
      <span className="sr-only">Pocky wasn't sure it read {what.toLowerCase()} right.</span>
      <button
        type="button"
        onClick={onLooksRight}
        aria-label={`${what} looks right`}
        className="min-h-8 rounded-lg px-1.5 text-[13px] font-extrabold text-mute underline-offset-2 hover:text-ink hover:underline"
      >
        Looks right
      </button>
    </span>
  )
}

/** A number that doesn't add up, with a fix that changes it only when pressed. */
export function CheckWarning({ children, fix }: { children: ReactNode; fix?: { label: string; onFix: () => void } }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-warn px-3 py-2 text-sm font-bold text-warni">
      <span className="flex-1 basis-56">
        <span aria-hidden="true">⚠️ </span>
        {children}
      </span>
      {fix && (
        <button type="button" onClick={fix.onFix} className="min-h-9 rounded-lg border border-current/30 px-2.5 font-extrabold whitespace-nowrap hover:bg-panel/40">
          {fix.label}
        </button>
      )}
    </div>
  )
}

const photoFrame = 'm-0 grid gap-2 rounded-2xl border border-line bg-panel p-3 shadow-soft'

/**
 * The receipt's photo: the one kept with it, through a link that works for a few minutes (the
 * bucket is private); or, if none was kept, the one read on this device, while Pocky stays open.
 */
export function ReceiptPhoto({
  receiptId,
  photo,
  action,
  className,
}: {
  receiptId: string
  photo: ReceiptPhotoRef | null
  /** Shown under a kept photo: deleting it. */
  action?: ReactNode
  className?: string
}) {
  const { client } = useAuth()
  const path = photo?.path ?? null
  const [loaded, setLoaded] = useState<{ path: string; url: string | null } | null>(null)
  useEffect(() => {
    if (!path) return
    let live = true
    void receiptPhotoUrl(client, path).then((url) => {
      if (live) setLoaded({ path, url })
    })
    return () => {
      live = false
    }
  }, [client, path])

  if (!path) {
    const local = localPhotoUrl(receiptId)
    return (
      <figure className={cx(photoFrame, className)}>
        {local ? (
          <img src={local} alt="Photo of the receipt" className="mx-auto max-h-[45vh] w-full rounded-xl bg-chip object-contain lg:max-h-[80vh]" />
        ) : (
          <p className="m-0 grid h-32 place-items-center rounded-xl bg-chip px-4 text-center text-sm font-bold text-mute">No photo kept with this receipt.</p>
        )}
        {local && <figcaption className="text-center text-[13px] font-bold text-mute">On this device only: not kept with the receipt.</figcaption>}
      </figure>
    )
  }

  const url = loaded?.path === path ? loaded.url : undefined
  return (
    <figure className={cx(photoFrame, className)}>
      {url === undefined && <span aria-hidden="true" className="block h-72 animate-pulse rounded-xl bg-line/70" />}
      {url === null && <p className="m-0 grid h-40 place-items-center rounded-xl bg-chip px-4 text-center text-sm font-bold text-mute">We couldn't load the photo.</p>}
      {url && (
        <a href={url} target="_blank" rel="noreferrer" className="block rounded-xl bg-chip" aria-label="Open the photo of the receipt in a new tab">
          <img src={url} alt="Photo of the receipt" className="mx-auto max-h-[45vh] w-full rounded-xl object-contain lg:max-h-[80vh]" />
        </a>
      )}
      <figcaption className="grid justify-items-center gap-1 text-center text-[13px] font-bold text-mute">
        Kept with the receipt. Only you can see this photo.
        {action}
      </figcaption>
    </figure>
  )
}

/** What the on-device reader read, to compare the bill with. */
export function ReadText({ extraction }: { extraction: ReceiptExtraction }) {
  return (
    <details className="rounded-2xl border border-line bg-panel p-3 shadow-soft">
      <summary className="min-h-9 cursor-pointer text-sm font-extrabold">What Pocky read</summary>
      <p className="m-0 mt-2 text-[13px] text-mute">
        Read on this device
        {extraction.confidence !== null && `, ${extraction.confidence}% sure overall`}
        {extraction.rotation !== 0 && `, with the photo turned ${extraction.rotation}°`}, in {extraction.seconds} s.
      </p>
      {extraction.text ? (
        <pre className="m-0 mt-2 max-h-80 overflow-auto rounded-xl bg-bg p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">{extraction.text}</pre>
      ) : (
        <p className="m-0 mt-2 text-sm text-mute">No text was found in the photo.</p>
      )}
    </details>
  )
}

/** A confirmed bill, as it reads: items, then taxes, charges and discounts, then the totals. */
export function BillSummary({ bill }: { bill: ReceiptBill }) {
  const money = (v: number | null) => (v === null ? '—' : formatMinor(v, bill.currency))
  const { itemsMinor } = billTotals(bill)
  const checks = checkBill(bill)
  return (
    <div className="grid gap-4">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[15px]">
        <dt className="font-extrabold text-mute">Merchant</dt>
        <dd className="m-0 font-bold">{bill.merchant ?? '—'}</dd>
        <dt className="font-extrabold text-mute">Date</dt>
        <dd className="m-0 font-bold">{bill.date ? formatLedgerDate(bill.date) : '—'}</dd>
        {bill.receipt_number && (
          <>
            <dt className="font-extrabold text-mute">Receipt number</dt>
            <dd className="m-0 font-bold break-all">{bill.receipt_number}</dd>
          </>
        )}
        {bill.payment_method && (
          <>
            <dt className="font-extrabold text-mute">Paid by</dt>
            <dd className="m-0 font-bold">{bill.payment_method}</dd>
          </>
        )}
        <dt className="font-extrabold text-mute">Currency</dt>
        <dd className="m-0 font-bold">{bill.currency ?? '—'}</dd>
      </dl>

      <table className="w-full border-collapse text-[15px]">
        <caption className="sr-only">Items</caption>
        <thead>
          <tr className="border-b border-line text-left text-[13px] text-mute">
            <th scope="col" className="py-1.5 font-extrabold">
              Item
            </th>
            <th scope="col" className="py-1.5 text-right font-extrabold">
              Amount
            </th>
          </tr>
        </thead>
        <tbody>
          {bill.items.map((item, i) => (
            <tr key={i} className="border-b border-line/60 align-top">
              <td className="py-2 pr-2">
                <span className="font-bold">{item.name || 'Unnamed item'}</span>{' '}
                {(item.quantity !== null || item.unit_price_minor !== null) && (
                  <span className="block text-[13px] text-mute">
                    {quantityToInput(item.quantity ?? 1)} × {money(item.unit_price_minor)}
                  </span>
                )}
              </td>
              <td className="py-2 text-right font-bold tabular-nums">{money(item.line_total_minor)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="text-[15px]">
          <tr>
            <th scope="row" className="pt-2 text-left font-extrabold">
              Subtotal
            </th>
            <td className="pt-2 text-right font-bold tabular-nums">{money(bill.subtotal_minor ?? itemsMinor)}</td>
          </tr>
          {bill.charges.map((c, i) => (
            <tr key={i}>
              <th scope="row" className="pt-1 text-left font-bold text-mute">
                {c.label || CHARGE_KIND_NAMES[c.kind]}
                {c.included && <span className="text-[13px]"> (in the prices)</span>}
              </th>
              <td className="pt-1 text-right font-bold tabular-nums text-mute">
                {c.kind === 'discount' && c.amount_minor !== null ? `−${money(c.amount_minor)}` : money(c.amount_minor)}
              </td>
            </tr>
          ))}
          {bill.round_off_minor !== null && bill.round_off_minor !== 0 && (
            <tr>
              <th scope="row" className="pt-1 text-left font-bold text-mute">
                Round-off
              </th>
              <td className="pt-1 text-right font-bold tabular-nums text-mute">
                {bill.round_off_minor < 0 ? `−${money(-bill.round_off_minor)}` : `+${money(bill.round_off_minor)}`}
              </td>
            </tr>
          )}
          <tr className="border-t border-line">
            <th scope="row" className="pt-2 text-left text-[17px] font-black">
              Total
            </th>
            <td className="pt-2 text-right text-[17px] font-black tabular-nums">{money(bill.total_minor)}</td>
          </tr>
        </tfoot>
      </table>

      {checks.length > 0 && (
        <div className="grid gap-1.5">
          <p className="m-0 text-sm font-extrabold">Confirmed as printed, though:</p>
          {checks.map((check, i) => (
            <CheckWarning key={i}>
              {check.kind === 'line' ? `${bill.items[check.index]?.name || `Item ${check.index + 1}`}: ` : ''}
              {describeCheck(check, bill)}
            </CheckWarning>
          ))}
        </div>
      )}
    </div>
  )
}
