import { localDateInput } from '../lib/expenses'
import { GroupActionError } from '../lib/groups'
import { fetchMoneyOverview, overallMonthlyBudget, type MoneyOverview } from '../lib/moneyPlan'
import type { BudgetProgress } from './dashboard'
import { remote, SourceError, type Source } from './source'

/* Budgets, savings and safe to spend (Phase 9B): every figure is worked out by the database
   (get_money_overview), as of your local date. */

async function overview(load: () => Promise<MoneyOverview>): Promise<MoneyOverview> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw new SourceError("We couldn't work out your budgets. Please try again.")
  }
}

/** Everything the budgets page shows. */
export const moneyOverviewSource: Source<MoneyOverview> = remote('money:overview', ({ client, signal }) =>
  overview(() => fetchMoneyOverview(client, localDateInput(), signal)),
)

/** Your available balance (null until you've told Pocky one). */
export const availableBalanceSource: Source<number | null> = remote('money:available', async ({ client, signal }) =>
  (await overview(() => fetchMoneyOverview(client, localDateInput(), signal))).balance?.availablePaise ?? null,
)

/** Your savings set aside now. */
export const savingsReservedSource: Source<number> = remote('money:reserved', async ({ client, signal }) =>
  (await overview(() => fetchMoneyOverview(client, localDateInput(), signal))).savings.reservedPaise,
)

/** Your overall monthly budget, and what you've spent against it (null: no such budget). */
export const budgetProgressSource: Source<BudgetProgress | null> = remote('money:budget', async ({ client, signal }) => {
  const budget = overallMonthlyBudget(await overview(() => fetchMoneyOverview(client, localDateInput(), signal)))
  return budget ? { spentPaise: budget.spentPaise, limitPaise: budget.amountPaise } : null
})
