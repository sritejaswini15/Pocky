import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../../auth/context'
import { deletionBlockersSource } from '../../data/notifications'
import { useSource } from '../../data/source'
import { GroupActionError } from '../../lib/groups'
import { formatPaise } from '../../lib/money'
import { AccountDeletionBlocked, deleteMyAccount, exportFileName, exportMyData, type BlockingGroup } from '../../lib/notifications'
import { ConfirmDialog } from '../ConfirmDialog'
import { inputClass, labelClass } from '../expenses/fields'
import { SectionCard, SectionError, Skeleton } from '../states'
import { Button, Notice } from '../ui'

/** Settings → Your data: a copy of everything Pocky keeps about you, as a JSON file. */
export function DownloadYourData() {
  const { client } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)

  const download = async () => {
    setBusy(true)
    setError(null)
    setDone(false)
    try {
      const data = await exportMyData(client)
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url
      a.download = exportFileName(new Date())
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
      setDone(true)
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't prepare your data. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  return (
    <SectionCard id="your-data" title="Your data" subtitle="A copy of everything Pocky keeps about you">
      <p className="mt-0 mb-3 text-sm text-mute">
        Your profile, groups, the group expenses and payments you’re part of, your personal expenses, budgets, bills, savings, receipts as read,
        inbox and notifications, in one JSON file. Receipt photos are listed by name. Other people’s phone numbers are never included.
      </p>
      {error && <Notice>{error}</Notice>}
      {done && <Notice tone="success">Your data is downloading.</Notice>}
      <Button wide loading={busy} onClick={download}>
        Download your data
      </Button>
    </SectionCard>
  )
}

/**
 * Settings → Delete account. Only once you've left every group (leaving needs a settled balance),
 * so nobody's books are left owing to an account that's gone. Asks you to type DELETE.
 */
export function DeleteAccount() {
  const auth = useAuth()
  const blockers = useSource(deletionBlockersSource)
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState('')
  const [blockedNow, setBlockedNow] = useState<BlockingGroup[] | null>(null)

  const groups = blockedNow ?? (blockers.status === 'ready' ? blockers.data : [])

  const confirm = async () => {
    if (typed.trim() !== 'DELETE') throw new GroupActionError('Type DELETE to confirm.')
    try {
      await deleteMyAccount(auth.client)
    } catch (err) {
      if (err instanceof AccountDeletionBlocked) {
        setBlockedNow(err.groups)
        setOpen(false)
        return
      }
      throw err
    }
    setOpen(false)
    await auth.signOut('Your account has been deleted. Thanks for using Pocky.')
  }

  return (
    <SectionCard id="delete-account" title="Delete account" subtitle="Permanently, with everything that’s only yours">
      {blockers.status === 'loading' && (
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Checking your groups
          </span>
          <Skeleton className="h-16" />
        </div>
      )}
      {blockers.status === 'error' && <SectionError message={blockers.message} onRetry={blockers.retry} />}
      {blockers.status === 'ready' &&
        (groups.length > 0 ? (
          <div>
            <Notice tone="info">
              Leave {groups.length === 1 ? 'this group' : `these ${groups.length} groups`} before deleting your account. You can leave a group once your
              balance in it is settled.
            </Notice>
            <ul className="m-0 grid list-none gap-1.5 p-0" aria-label="Groups you're still in">
              {groups.map((g) => (
                <li key={g.id}>
                  <Link to={`/app/groups/${g.id}/info`} className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-line px-3 font-bold hover:bg-chip">
                    <span>
                      {g.emoji ? `${g.emoji} ` : ''}
                      {g.name}
                    </span>
                    {typeof g.balancePaise === 'number' && (
                      <span className="text-sm text-mute tabular-nums">
                        {g.balancePaise === 0 ? 'Settled' : g.balancePaise > 0 ? `You’re owed ${formatPaise(g.balancePaise)}` : `You owe ${formatPaise(-g.balancePaise)}`}
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <div>
            <p className="mt-0 mb-3 text-sm text-mute">
              Deletes your profile, personal expenses, budgets, bills, savings, receipts and their photos, inbox and notifications. Groups you were in keep
              their history, with you shown as “Deleted account”. This can’t be undone: download your data first if you want a copy.
            </p>
            <Button
              variant="danger"
              wide
              onClick={() => {
                setTyped('')
                setOpen(true)
              }}
            >
              Delete my account
            </Button>
          </div>
        ))}
      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        title="Delete your account?"
        description="Everything that’s only yours is deleted for good, and you’re signed out."
        confirmLabel="Delete my account"
        busyLabel="Deleting…"
        onConfirm={confirm}
      >
        <label className="mb-2 grid gap-1.5">
          <span className={labelClass}>Type DELETE to confirm</span>
          <input className={inputClass} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        </label>
      </ConfirmDialog>
    </SectionCard>
  )
}
