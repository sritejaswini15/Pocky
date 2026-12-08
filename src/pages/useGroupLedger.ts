import { useEffect, useMemo, useRef } from 'react'
import { groupLedgerSource } from '../data/ledger'
import { useSource } from '../data/source'
import { useGroupContext } from './groupContext'

/**
 * The open group's books, kept live: whenever something is posted (or the live connection
 * rejoins), they reload in the background, keeping what's on screen until the new copy arrives.
 */
export function useGroupLedger() {
  const { group, ledgerVersion } = useGroupContext()
  const source = useMemo(() => groupLedgerSource(group.id), [group.id])
  const resource = useSource(source)
  const { refresh } = resource
  const seen = useRef(ledgerVersion)
  useEffect(() => {
    if (seen.current === ledgerVersion) return
    seen.current = ledgerVersion
    refresh()
  }, [ledgerVersion, refresh])
  return resource
}
