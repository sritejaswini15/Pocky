import { Link } from 'react-router'
import { membersSummary, themeTint, type Group, type GroupMember } from '../../lib/groups'
import { LedgerIcon, PlusIcon, SettingsIcon, UserPlusIcon } from '../icons'
import { Button } from '../ui'
import { AvatarStack, GroupBadge, GroupRoleBadge, GroupStatusBadge } from './GroupVisuals'

const linkButton =
  'inline-flex min-h-[38px] items-center justify-center gap-2 rounded-xl border border-line bg-chip px-3 text-sm font-extrabold whitespace-nowrap shadow-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar'

const addExpenseLink =
  'inline-flex min-h-[38px] items-center justify-center gap-2 rounded-xl border border-transparent bg-pink px-3 text-sm font-extrabold whitespace-nowrap text-pinkink shadow-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar'

/**
 * The top of a group's workspace: its icon and name, who's in it, and the ways to add an expense,
 * invite people, and open the group's ledger and its information and settings.
 */
export function GroupHeader({ group, members, onInvite }: { group: Group; members: GroupMember[]; onInvite?: () => void }) {
  const active = members.filter((m) => m.status === 'active')
  return (
    <section aria-labelledby="group-title" className="mb-[18px] overflow-hidden rounded-2xl border border-line bg-panel shadow-soft">
      <div aria-hidden="true" className="h-20 sm:h-24" style={{ background: themeTint(group.theme) }} />
      <div className="px-4 pb-4 sm:px-5">
        <div className="-mt-10 flex flex-wrap items-end justify-between gap-3">
          <GroupBadge emoji={group.emoji} theme={group.theme} size="lg" ring />
          <div className="flex flex-wrap gap-2">
            {group.status === 'active' && (
              <Link to={`/app/expenses/new?group=${encodeURIComponent(group.id)}`} className={addExpenseLink}>
                <PlusIcon className="size-4" /> Add expense
              </Link>
            )}
            {onInvite && (
              <Button onClick={onInvite} aria-haspopup="dialog" className="min-h-[38px] px-3 text-sm">
                <UserPlusIcon className="size-4" /> Invite
              </Button>
            )}
            <Link to="ledger" className={linkButton}>
              <LedgerIcon className="size-4" /> Ledger
            </Link>
            <Link to="info" className={linkButton}>
              <SettingsIcon className="size-4" /> Info & settings
            </Link>
          </div>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <h1 id="group-title" className="text-[clamp(26px,4vw,36px)] break-words text-balance">
            {group.name}
          </h1>
          <GroupStatusBadge status={group.status} />
          <GroupRoleBadge role={group.myRole} />
        </div>
        <Link
          to="info"
          className="mt-2 inline-flex min-h-11 items-center gap-2.5 rounded-xl pr-2 text-sm font-bold text-mute hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar"
        >
          <AvatarStack people={active.map((m) => ({ key: m.memberId, emoji: m.avatarEmoji, imageUrl: m.avatarUrl, name: m.name }))} />
          <span>{membersSummary(group)}</span>
        </Link>
      </div>
    </section>
  )
}
