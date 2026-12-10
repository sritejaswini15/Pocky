import { GroupActionError } from '../lib/groups'
import { fetchExpenseDetails, fetchMyReviews, type ExpenseDetails, type ReviewItem } from '../lib/approvals'
import { remote, SourceError, type Source } from './source'

async function withFriendlyErrors<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw err
  }
}

/** Expenses waiting for you: your answer, or (yours, disputed) your correction. */
export const myReviewsSource: Source<ReviewItem[]> = remote('approvals:mine', ({ client, signal }) =>
  withFriendlyErrors(() => fetchMyReviews(client, signal)),
)

/** The dashboard's count: everything waiting for you to answer or put right. */
export const pendingApprovalsSource: Source<number> = remote('approvals:count', ({ client, signal }) =>
  withFriendlyErrors(async () => (await fetchMyReviews(client, signal)).filter((r) => r.waitingForMe || r.mineToFix).length),
)

/** One expense with its versions and answers (null if it isn't in one of your groups). */
export function expenseDetailsSource(expenseId: string): Source<ExpenseDetails | null> {
  return remote(`approvals:expense:${expenseId}`, ({ client, signal }) => withFriendlyErrors(() => fetchExpenseDetails(client, expenseId, signal)))
}

