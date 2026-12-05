import { Link } from 'react-router'
import { SpendingOverview } from '../components/dashboard/SpendingOverview'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { ComingSoonBadge, EmptyState, SectionCard, TINTS } from '../components/states'
import { arrivesWith, type FeatureKey } from '../data/features'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Sections that later phases fill in. Each is a real, routable page that says plainly what it
 * will hold. No sample content.
 */
function ComingSoonSection({
  title,
  kicker,
  emoji,
  tint,
  feature,
  heading,
  description,
}: {
  title: string
  heading: string
  kicker: string
  emoji: string
  tint: string
  feature: FeatureKey
  description: string
}) {
  usePageTitle(title)
  return (
    <>
      <PageHeader kicker={kicker} title={title} actions={<ComingSoonBadge className="mt-1 text-[13px]" />} />
      <SectionCard id={`${feature}-placeholder`} title={heading}>
        <div className="flex flex-col items-center gap-3 py-6 text-center">
          <span aria-hidden="true" className="grid size-16 place-items-center rounded-full text-[32px]" style={{ background: tint }}>
            {emoji}
          </span>
          <p className="m-0 max-w-md text-[15px] text-mute">{description}</p>
          <p className="m-0 text-sm font-bold">{arrivesWith(feature)}.</p>
          <Link
            to={NAV.dashboard.to}
            className="mt-1 inline-flex min-h-11 items-center rounded-xl border border-line bg-chip px-4 font-extrabold shadow-soft"
          >
            Back to dashboard
          </Link>
        </div>
      </SectionCard>
    </>
  )
}

export function GroupsPage() {
  return (
    <ComingSoonSection
      title="Groups"
      kicker="Spend together"
      emoji="👯"
      tint={TINTS.lavender}
      feature="groups"
      heading="Groups are on their way"
      description="Create groups for trips, flats and dinner clubs, invite friends, and see each group's members, activity and your balance."
    />
  )
}

export function ExpensesPage() {
  return (
    <ComingSoonSection
      title="Expenses"
      kicker="Every rupee, accounted for"
      emoji="🧾"
      tint={TINTS.peach}
      feature="expenses"
      heading="Expenses are on their way"
      description="Log personal and shared expenses, split them exactly to the paisa, and keep receipts alongside."
    />
  )
}

export function LedgersPage() {
  return (
    <ComingSoonSection
      title="Ledgers"
      kicker="The full history"
      emoji="📒"
      tint={TINTS.butter}
      feature="ledgers"
      heading="Ledgers are on their way"
      description="A complete history of who paid what and who owes whom. Balances will always be traceable back to these entries."
    />
  )
}

export function SettlementsPage() {
  return (
    <ComingSoonSection
      title="Settlements"
      kicker="Getting even"
      emoji="🤝"
      tint={TINTS.mint}
      feature="settlements"
      heading="Settlements are on their way"
      description="See who pays whom to settle up, and record payments when money changes hands."
    />
  )
}

export function InboxPage() {
  return (
    <ComingSoonSection
      title="Inbox"
      kicker="Notifications"
      emoji="🔔"
      tint={TINTS.sky}
      feature="notifications"
      heading="Your inbox is on its way"
      description="Group invites, payment requests and approvals will land here."
    />
  )
}

export function InsightsPage() {
  usePageTitle('Insights')
  return (
    <>
      <PageHeader kicker="Know your money" title="Insights" />
      <SpendingOverview />
    </>
  )
}

export function AppNotFoundPage() {
  usePageTitle('Not found')
  return (
    <>
      <PageHeader title="This page wandered off 🙈" />
      <SectionCard id="not-found" title="We couldn't find that">
        <EmptyState
          emoji="🧭"
          title="Let's get you back"
          action={
            <Link to={NAV.dashboard.to} className="inline-flex min-h-11 items-center rounded-xl bg-pink px-4 font-extrabold text-pinkink shadow-soft">
              Go to dashboard
            </Link>
          }
        />
      </SectionCard>
    </>
  )
}
