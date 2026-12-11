import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { useAuth } from '../auth/context'
import { ConfirmDialog } from '../components/ConfirmDialog'
import { ArrowLeftIcon, PencilIcon, TrashIcon } from '../components/icons'
import { personalExpenseEditPath } from '../components/ledger/PersonalLedgerParts'
import { PageHeader } from '../components/PageHeader'
import { ReceiptEditor } from '../components/receipts/ReceiptEditor'
import { BillSummary, ReadText, RECEIPTS_PATH, ReceiptPhoto, ReceiptStatusPill } from '../components/receipts/ReceiptParts'
import { EmptyState, SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, Notice } from '../components/ui'
import { receiptSource } from '../data/receipts'
import { useSource } from '../data/source'
import { formatLedgerDate } from '../lib/ledger'
import { forgetLocalPhoto } from '../lib/receiptPhotos'
import { billToDraft, deleteReceipt, emptyItem, removeReceiptPhoto, type Receipt } from '../lib/receipts'
import { cannotSplit, splitPath } from '../lib/receiptSplit'
import { usePageTitle } from '../lib/usePageTitle'

const backLink = 'mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink'
const pinkLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft'
const plainLink = 'inline-flex min-h-11 items-center gap-2 rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft'

/** One receipt (/app/receipts/:receiptId): its photo, and the bill to check, correct and confirm. */
export function ReceiptPage() {
  const { receiptId = '' } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const { client } = useAuth()
  const toast = useToast()
  const source = useMemo(() => receiptSource(receiptId), [receiptId])
  const loaded = useSource(source)
  const receipt = loaded.status === 'ready' ? loaded.data : undefined
  const [deleting, setDeleting] = useState(false)
  const [deletingPhoto, setDeletingPhoto] = useState(false)
  usePageTitle(receipt?.bill.merchant ?? 'Receipt')

  // Something to say from the scan page (the receipt saved, its photo not).
  const notice = (location.state as { notice?: string } | null)?.notice ?? null

  return (
    <>
      <Link to={RECEIPTS_PATH} className={backLink}>
        <ArrowLeftIcon className="size-4" /> Receipts
      </Link>
      <PageHeader
        kicker="Receipt"
        title={receipt?.bill.merchant ?? 'Receipt'}
        actions={
          receipt && (
            <Button variant="danger" onClick={() => setDeleting(true)}>
              <TrashIcon className="size-4" /> Delete
            </Button>
          )
        }
      >
        {receipt && (
          <p className="m-0 mt-2 flex flex-wrap items-center gap-2 text-sm text-mute">
            <ReceiptStatusPill status={receipt.status} />
            <span>Added {formatLedgerDate(receipt.createdAt.slice(0, 10))}</span>
          </p>
        )}
      </PageHeader>

      {loaded.status === 'loading' && (
        <div aria-busy="true" className="grid gap-[18px] lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
          <span role="status" className="sr-only">
            Loading the receipt
          </span>
          <Skeleton className="h-80 rounded-2xl" />
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      )}
      {loaded.status === 'error' && <SectionError message={loaded.message} onRetry={loaded.retry} />}
      {loaded.status === 'ready' && !receipt && (
        <SectionCard id="receipt-missing" title="We couldn't find that receipt">
          <EmptyState
            emoji="🧭"
            title="It may have been deleted"
            action={
              <Link to={RECEIPTS_PATH} className="inline-flex min-h-11 items-center rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft">
                Your receipts
              </Link>
            }
          >
            Only you can see your receipts.
          </EmptyState>
        </SectionCard>
      )}
      {receipt && (
        <>
          {notice && (
            <Notice tone="info" key={notice}>
              {notice}
            </Notice>
          )}
          <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)]">
            <div className="grid gap-3 lg:sticky lg:top-4">
              <ReceiptPhoto
                receiptId={receipt.id}
                photo={receipt.photo}
                action={
                  <button
                    type="button"
                    onClick={() => setDeletingPhoto(true)}
                    className="min-h-9 rounded-lg px-2 font-extrabold text-ink underline underline-offset-2 hover:text-badi"
                  >
                    Delete photo
                  </button>
                }
              />
              {receipt.extraction && <ReadText extraction={receipt.extraction} />}
            </div>
            <ReceiptBody key={receipt.id} receipt={receipt} refresh={loaded.refresh} />
          </div>
        </>
      )}

      {receipt && (
        <ConfirmDialog
          open={deleting}
          onClose={() => setDeleting(false)}
          title="Delete this receipt?"
          description={receipt.photo ? 'Its photo and its bill are deleted. This can’t be undone.' : 'Its bill is deleted. This can’t be undone.'}
          confirmLabel="Delete receipt"
          busyLabel="Deleting…"
          onConfirm={async () => {
            await deleteReceipt(client, receipt)
            forgetLocalPhoto(receipt.id)
            toast.show('Receipt deleted')
            navigate(RECEIPTS_PATH)
          }}
        />
      )}
      {receipt?.photo && (
        <ConfirmDialog
          open={deletingPhoto}
          onClose={() => setDeletingPhoto(false)}
          title="Delete the photo?"
          description="The photo is deleted from your storage. The receipt and its bill stay."
          confirmLabel="Delete photo"
          busyLabel="Deleting…"
          onConfirm={async () => {
            await removeReceiptPhoto(client, receipt)
            toast.show('Photo deleted')
            setDeletingPhoto(false)
            loaded.refresh()
          }}
        />
      )}
    </>
  )
}

function ReceiptBody({ receipt, refresh }: { receipt: Receipt; refresh: () => void }) {
  // Changing a confirmed receipt.
  const [editing, setEditing] = useState(false)

  const onSaved = () => {
    setEditing(false)
    refresh()
  }

  if (receipt.status === 'review' || editing) {
    const initial = billToDraft(receipt.bill)
    // Typed in, or nothing read: a first item to fill in.
    if (initial.items.length === 0) initial.items.push(emptyItem())
    const read = receipt.extraction !== null && receipt.bill.items.length + receipt.bill.charges.length > 0
    return (
      <div className="grid gap-[18px]">
        {!editing && (
          <p className="m-0 text-sm text-mute">
            {read
              ? "Read on this device. Compare it with the photo, correct anything that's wrong, then confirm it."
              : 'Type in the bill, then confirm it.'}
          </p>
        )}
        <ReceiptEditor receipt={receipt} initial={initial} onSaved={onSaved} onCancel={editing ? () => setEditing(false) : undefined} />
      </div>
    )
  }

  const split = receipt.expense
  const blocked = cannotSplit(receipt)
  return (
    <div className="grid gap-[18px]">
      <SectionCard
        id="receipt-bill"
        title="The bill"
        subtitle={receipt.confirmedAt ? `Confirmed ${formatLedgerDate(receipt.confirmedAt.slice(0, 10))}` : undefined}
        action={
          // A split receipt is the expense's record: changing it would make them disagree.
          !split && (
            <Button onClick={() => setEditing(true)}>
              <PencilIcon className="size-4" /> Edit
            </Button>
          )
        }
      >
        <BillSummary bill={receipt.bill} />
      </SectionCard>
      <SectionCard id="receipt-split" title="Split it by item">
        {split ? (
          <div className="grid gap-3">
            <p className="m-0 text-sm" data-testid="receipt-split-into">
              {split.title && split.groupName ? (
                <>
                  Split into <b>“{split.title}”</b> in <b>{split.groupName}</b>.
                </>
              ) : (
                'Split into a group expense.'
              )}{' '}
              <span className="text-mute">It can't be changed now, so it always matches the expense.</span>
            </p>
            {split.groupId && (
              <div>
                <Link to={`/app/groups/${encodeURIComponent(split.groupId)}`} className={plainLink}>
                  Open the group
                </Link>
              </div>
            )}
          </div>
        ) : blocked ? (
          <Notice tone="info">{blocked}</Notice>
        ) : (
          <div className="grid gap-3">
            <p className="m-0 text-sm text-mute">
              Choose who had each item. Taxes, charges and discounts are shared in proportion, and everyone's share adds up exactly to the bill's total. It's saved as an
              expense in one of your groups.
            </p>
            <div>
              <Link to={splitPath(receipt.id)} className={pinkLink}>
                🧮 Split by item
              </Link>
            </div>
          </div>
        )}
      </SectionCard>
      {/* Paid for yourself: a personal expense with the receipt attached (Phase 9A). Used once:
          a receipt split in a group can't be one too. */}
      {!split && (
        <SectionCard id="receipt-personal" title="Paid for yourself?" subtitle="Record it as a personal expense, with this receipt attached. Only you can see it.">
          {receipt.personalExpenseId ? (
            <div className="grid gap-3">
              <p className="m-0 text-sm" data-testid="receipt-personal-expense">
                Attached to one of your personal expenses.
              </p>
              <div>
                <Link to={personalExpenseEditPath(receipt.personalExpenseId)} className={plainLink}>
                  Open the expense
                </Link>
              </div>
            </div>
          ) : (
            <div>
              <Link to={`/app/expenses/personal/new?receipt=${encodeURIComponent(receipt.id)}`} className={plainLink}>
                🙋 Record as a personal expense
              </Link>
            </div>
          )}
        </SectionCard>
      )}
    </div>
  )
}
