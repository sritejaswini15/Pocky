import { createContext, useContext } from 'react'
import type { LiveStatus } from '../data/groupLive'
import type { Group, GroupMember } from '../lib/groups'

/** What a group's pages share: loaded once by GroupLayout and kept live. */
export type GroupContextValue = {
  group: Group
  members: GroupMember[]
  /** Reloads the group and its members, keeping the current ones on screen meanwhile. */
  refresh: () => void
  /** The live-update connection. */
  live: LiveStatus
  /** Changes whenever the group's feed may have something new (a live signal or a reconnect). */
  feedVersion: number
  /** Changes whenever the group's books may have something new (a live signal or a reconnect). */
  ledgerVersion: number
}

export const GroupContext = createContext<GroupContextValue | null>(null)

export function useGroupContext(): GroupContextValue {
  const value = useContext(GroupContext)
  if (!value) throw new Error('useGroupContext must be used inside GroupLayout')
  return value
}
