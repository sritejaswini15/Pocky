import { GroupActionError } from '../lib/groups'
import { fetchMerchantRules, type MerchantRule } from '../lib/personalCategories'
import { fetchPersonalExpenseVersions, type PersonalExpenseVersion } from '../lib/personalExpenses'
import { remote, SourceError, type Source } from './source'

/* Personal expense management (Phase 9A): your merchant rules, and an expense's versions. */

async function friendly<T>(load: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw new SourceError(fallback)
  }
}

/** Your merchant → category rules. */
export const merchantRulesSource: Source<MerchantRule[]> = remote('personal:rules', ({ client, signal }) =>
  friendly(() => fetchMerchantRules(client, signal), "We couldn't load your rules. Please try again."),
)

/** Every version of one of your personal expenses, the newest first. */
export function personalExpenseVersionsSource(expenseId: string): Source<PersonalExpenseVersion[]> {
  return remote(`personal:versions:${expenseId}`, ({ client, signal }) =>
    friendly(() => fetchPersonalExpenseVersions(client, expenseId, signal), "We couldn't load this expense's history. Please try again."),
  )
}
