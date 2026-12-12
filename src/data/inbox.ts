import { GroupActionError } from '../lib/groups'
import {
  fetchInbox,
  fetchInboxTransaction,
  fetchStatementImports,
  type Inbox,
  type InboxCounts,
  type InboxTransaction,
  type InboxView,
  type StatementImport,
} from '../lib/inbox'
import { remote, SourceError, type Source } from './source'

/* The transaction inbox (Phase 11): what you typed in or imported, waiting to be classified. */

async function friendly<T>(load: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw new SourceError(fallback)
  }
}

/** One view of your inbox, the newest first, up to `limit` transactions. */
export function inboxSource(view: InboxView, limit: number): Source<Inbox> {
  return remote(`inbox:${view}:${limit}`, ({ client, signal }) =>
    friendly(() => fetchInbox(client, view, limit, signal), "We couldn't load your inbox. Please try again."),
  )
}

/** How many transactions are waiting, for the inbox button. */
export const inboxCountsSource: Source<InboxCounts> = remote('inbox:counts', async ({ client, signal }) =>
  (await friendly(() => fetchInbox(client, 'open', 0, signal), "We couldn't load your inbox.")).counts,
)

/** One of your transactions (null when there's no such transaction of yours). */
export function inboxTransactionSource(id: string): Source<InboxTransaction | null> {
  return remote(`inbox:transaction:${id}`, ({ client, signal }) =>
    friendly(() => fetchInboxTransaction(client, id, signal), "We couldn't load that transaction. Please try again."),
  )
}

/** The statements you've imported, the newest first. */
export const statementImportsSource: Source<StatementImport[]> = remote('inbox:imports', ({ client, signal }) =>
  friendly(() => fetchStatementImports(client, signal), "We couldn't load your imports. Please try again."),
)

/* Something in the inbox changed (a transaction classified, added or imported): the inbox button's
   count listens, so it's right without waiting for the next page. */
const listeners = new Set<() => void>()

export function inboxChanged(): void {
  for (const listener of listeners) listener()
}

export function onInboxChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
