import { Link } from 'react-router'
import { NAV } from '../components/nav'
import { PageHeader } from '../components/PageHeader'
import { EmptyState, SectionCard } from '../components/states'
import { usePageTitle } from '../lib/usePageTitle'

/** A page inside the app that doesn't exist. */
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
