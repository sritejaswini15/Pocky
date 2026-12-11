import { useAuth } from '../auth/context'
import { FinancialOverview } from '../components/dashboard/FinancialOverview'
import { GroupsOverview } from '../components/dashboard/GroupsOverview'
import { QuickActions } from '../components/dashboard/QuickActions'
import { RecentActivity } from '../components/dashboard/RecentActivity'
import { SafeToSpendCard } from '../components/dashboard/SafeToSpend'
import { SpendingOverview } from '../components/dashboard/SpendingOverview'
import { PageHeader } from '../components/PageHeader'
import { formatLongDate, friendlyLine, isoDate } from '../lib/greeting'
import { displayName } from '../lib/profile'
import { usePageTitle } from '../lib/usePageTitle'

export function DashboardPage() {
  usePageTitle('Dashboard')
  const { profile } = useAuth()
  const now = new Date()
  const name = displayName(profile.status === 'ready' ? profile.profile : null)

  return (
    <>
      <PageHeader kicker="Your little money corner" title={`Hey ${name} 👋`}>
        <p className="mt-2 mb-0 text-[15px] text-mute">
          <time dateTime={isoDate(now)} className="font-bold text-ink">
            {formatLongDate(now)}
          </time>
          <span aria-hidden="true"> · </span>
          <span>{friendlyLine(now)}</span>
        </p>
      </PageHeader>

      <SafeToSpendCard />
      <FinancialOverview />
      <QuickActions />

      <div className="mb-[18px] grid gap-[18px] xl:grid-cols-2">
        <GroupsOverview />
        <RecentActivity />
      </div>

      <SpendingOverview />

      <p className="mt-5 mb-0 text-center text-[13px] text-mute">
        Figures appear here as Pocky's tracking features roll out. Nothing on this page is sample data.
      </p>
    </>
  )
}
