import { useState } from 'react'
import { Link } from 'react-router'
import { AddMembersDialog } from '../components/groups/AddMembersDialog'
import { GroupFeed } from '../components/groups/GroupFeed'
import { GroupHeader } from '../components/groups/GroupHeader'
import { GroupOverview } from '../components/groups/GroupOverview'
import { Notice } from '../components/ui'
import { usePageTitle } from '../lib/usePageTitle'
import { BackToGroups } from './GroupLayout'
import { useGroupContext } from './groupContext'
import { useGroupLedger } from './useGroupLedger'

/**
 * A group's workspace: who's in it, your money in it (from its ledger), and its live activity feed
 * with messages.
 * Details, members and settings are in the group's info panel (GroupInfoPage).
 */
export function GroupPage() {
  const { group, members, refresh, live, feedVersion } = useGroupContext()
  const [inviting, setInviting] = useState(false)
  const ledger = useGroupLedger()
  usePageTitle(group.name)

  return (
    <>
      <BackToGroups />
      <GroupHeader group={group} members={members} onInvite={group.canAddMembers ? () => setInviting(true) : undefined} />

      {group.status === 'archived' && (
        <Notice tone="info">
          This group is archived, so it's read-only.{' '}
          {group.myRole === 'admin' ? (
            <>
              Restore it from{' '}
              <Link to="info" className="font-extrabold underline underline-offset-2">
                group info
              </Link>{' '}
              to make changes.
            </>
          ) : (
            'An admin can restore it.'
          )}
        </Notice>
      )}

      <div className="grid items-start gap-[18px] lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 lg:col-start-2 lg:row-start-1">
          <GroupOverview group={group} ledger={ledger} />
        </div>
        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          <GroupFeed group={group} version={feedVersion} live={live} />
        </div>
      </div>

      <AddMembersDialog open={inviting} onClose={() => setInviting(false)} group={group} onAdded={refresh} />
    </>
  )
}
