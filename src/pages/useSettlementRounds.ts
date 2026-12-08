import { useEffect, useMemo, useRef } from 'react'
import { settlementRoundsSource } from '../data/ledger'
import { useSource } from '../data/source'
import { useGroupContext } from './groupContext'

/**
 * The open group's settlement rounds, kept live like its books: finalizing, carrying forward and
 * every payment send the same "ledger" signal, so they reload in the background with the ledger.
 */
export function useSettlementRounds() {
  const { group, ledgerVersion } = useGroupContext()
  const source = useMemo(() => settlementRoundsSource(group.id), [group.id])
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
