import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Modal } from './Modal'
import { Button, Notice } from './ui'

/**
 * Asks before doing something significant. `onConfirm` does the work (and usually closes the dialog
 * or navigates away); if it throws, its message is shown here and the user can try again.
 * `blockedReason` explains why the action can't be done right now and hides the confirm button.
 */
export function ConfirmDialog({
  open,
  onClose,
  title,
  description,
  children,
  confirmLabel,
  busyLabel,
  tone = 'danger',
  onConfirm,
  blockedReason,
}: {
  open: boolean
  onClose: () => void
  title: string
  description?: string
  children?: ReactNode
  confirmLabel: string
  busyLabel: string
  tone?: 'danger' | 'pink'
  onConfirm: () => Promise<void>
  blockedReason?: string | null
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    if (open) setError(null)
  }, [open])

  async function confirm() {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={busy ? () => {} : onClose} title={title} description={description}>
      {children}
      {blockedReason && (
        <Notice tone="info" className="mt-1">
          {blockedReason}
        </Notice>
      )}
      {error && <Notice className="mt-1">{error}</Notice>}
      <div className="mt-2 flex gap-2.5">
        <Button variant="plain" onClick={onClose} disabled={busy} wide={!!blockedReason}>
          {blockedReason ? 'OK' : 'Cancel'}
        </Button>
        {!blockedReason && (
          <Button variant={tone} wide loading={busy} onClick={confirm}>
            {busy ? busyLabel : confirmLabel}
          </Button>
        )}
      </div>
    </Modal>
  )
}
