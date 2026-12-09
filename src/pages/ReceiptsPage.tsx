import { Link } from 'react-router'
import { ArrowLeftIcon, ChevronRightIcon, ScanIcon } from '../components/icons'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { NEW_RECEIPT_PATH, receiptPath, ReceiptStatusPill } from '../components/receipts/ReceiptParts'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { myReceiptsSource } from '../data/receipts'
import { useSource } from '../data/source'
import { formatLedgerDate } from '../lib/ledger'
import { formatMinor } from '../lib/receipts'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'
const scanLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft'

/** Your scanned receipts (/app/receipts), the newest first: each one to check, confirm or look at. */
export function ReceiptsPage() {
  usePageTitle('Receipts')
  const receipts = useSource(myReceiptsSource)
  const list = receipts.status === 'ready' ? receipts.data : []
  return (
    <>
      <Link to={NAV.expenses.to} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Expenses
      </Link>
      <PageHeader
        kicker="Scanned bills"
        title="Receipts"
        actions={
          <Link to={NEW_RECEIPT_PATH} className={scanLink}>
            <ScanIcon className="size-5" /> Scan a receipt
          </Link>
        }
      />
      <SectionCard id="receipts" title="Your receipts" subtitle="Only you can see your receipts and their photos.">
        {receipts.status === 'loading' && (
          <div aria-busy="true" className="grid gap-2">
            <span role="status" className="sr-only">
              Loading your receipts
            </span>
            <Skeleton className="h-14" />
            <Skeleton className="h-14" />
          </div>
        )}
        {receipts.status === 'error' && <SectionError message={receipts.message} onRetry={receipts.retry} />}
        {receipts.status === 'ready' && list.length === 0 && (
          <EmptyState
            emoji="🧾"
            title="No receipts yet"
            action={
              <Link to={NEW_RECEIPT_PATH} className={scanLink}>
                Scan your first
              </Link>
            }
          >
            Take a photo of a bill and Pocky reads the items, taxes and total for you to check.
          </EmptyState>
        )}
        {list.length > 0 && (
          <ul className="m-0 grid list-none gap-2 p-0">
            {list.map((r) => {
              const name = r.merchant ?? 'Receipt'
              const when = formatLedgerDate(r.date ?? r.createdAt.slice(0, 10))
              return (
                <li key={r.id}>
                  <Link
                    to={receiptPath(r.id)}
                    className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-bg px-3 py-2.5 hover:border-mute/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
                  >
                    <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-full bg-chip text-xl">
                      🧾
                    </span>
                    <span className="grid flex-1 gap-0.5">
                      <span className="font-extrabold">{name}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-[13px] text-mute">
                        <span>{when}</span>
                        <ReceiptStatusPill status={r.status} />
                        {r.split && <span className="inline-block rounded-lg bg-pink px-2 py-px text-[13px] font-extrabold whitespace-nowrap text-pinkink">Split</span>}
                      </span>
                    </span>
                    {r.totalMinor !== null && <span className="font-extrabold tabular-nums">{formatMinor(r.totalMinor, r.currency)}</span>}
                    <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-mute" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </SectionCard>
    </>
  )
}
