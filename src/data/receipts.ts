import { fetchReceipt, fetchReceipts, ReceiptError, type Receipt, type ReceiptSummary } from '../lib/receipts'
import { remote, SourceError, type Source } from './source'

async function friendly<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof ReceiptError) throw new SourceError(err.message)
    // A response we couldn't read: say so plainly rather than show half a receipt.
    throw new SourceError("We couldn't load your receipts right now.")
  }
}

/** Your receipts, the newest first. */
export const myReceiptsSource: Source<ReceiptSummary[]> = remote('receipts:mine', ({ client }) => friendly(() => fetchReceipts(client)))

/** One of your receipts with its bill (null if there's no such receipt of yours). */
export function receiptSource(id: string): Source<Receipt | null> {
  return remote(`receipts:${id}`, ({ client }) => friendly(() => fetchReceipt(client, id)))
}
