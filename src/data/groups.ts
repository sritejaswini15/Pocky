import {
  activityText,
  fetchGroup,
  fetchGroupMembers,
  GroupActionError,
  listMyGroups,
  themeTint,
  type Group,
  type GroupMember,
} from '../lib/groups'
import type { GroupSummary } from './dashboard'
import { remote, SourceError, type Source } from './source'

/** Shows a group error's friendly message in the section's error state. */
async function withFriendlyErrors<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load()
  } catch (err) {
    if (err instanceof GroupActionError) throw new SourceError(err.message)
    throw err
  }
}

/** Every group the user is an active member of (active and archived). */
export const myGroupsSource: Source<Group[]> = remote('groups:mine', ({ client, signal }) =>
  withFriendlyErrors(() => listMyGroups(client, signal)),
)

export type GroupDetail = { found: false } | { found: true; group: Group; members: GroupMember[] }

/** One group with its members; `found: false` if it isn't the user's. Its feed loads separately. */
export function groupDetailSource(groupId: string): Source<GroupDetail> {
  return remote(`groups:detail:${groupId}`, ({ client, signal }) =>
    withFriendlyErrors(async () => {
      const [group, members] = await Promise.all([
        fetchGroup(client, groupId, signal),
        fetchGroupMembers(client, groupId, signal).catch(() => null),
      ])
      if (!group) return { found: false }
      if (!members) throw new SourceError("We couldn't load this group right now.")
      return { found: true, group, members }
    }),
  )
}

export function toGroupSummary(group: Group, myUserId: string): GroupSummary {
  return {
    id: group.id,
    name: group.name,
    emoji: group.emoji,
    tint: themeTint(group.theme),
    memberCount: group.memberCount,
    lastActivity: group.lastActivity ? { text: activityText(group.lastActivity, myUserId), at: group.lastActivity.at } : null,
    myBalancePaise: group.myBalancePaise,
  }
}

/** The dashboard's "Your groups": active groups, most recent activity first. */
export const dashboardGroupsSource: Source<GroupSummary[]> = remote('groups:dashboard', ({ client, userId, signal }) =>
  withFriendlyErrors(async () =>
    (await listMyGroups(client, signal)).filter((g) => g.status === 'active').map((g) => toGroupSummary(g, userId)),
  ),
)
