import { useId, useRef, useState } from 'react'
import { canShareNatively, inviteMessage, inviteUrl, smsHref, whatsappHref } from '../../lib/invites'
import type { InviteLink } from '../../lib/groups'
import { formatPhoneForDisplay } from '../../lib/phone'
import { ChatIcon, CheckIcon, CopyIcon, ShareIcon } from '../icons'
import { Button, cx } from '../ui'

const shareButton =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-line bg-panel px-3 font-extrabold shadow-soft hover:bg-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-bar'

/**
 * Sharing a new invitation link: WhatsApp, SMS, the system share sheet and copy. The link is shown
 * only now (the database keeps just its hash), so the inviter can always make a new one later.
 */
export function InviteShare({
  groupName,
  inviterName,
  invitee,
  invite,
  renewed = false,
}: {
  groupName: string
  inviterName: string | null
  /** Who it's for: the name typed when inviting, and their number if we may show it. */
  invitee: { name: string | null; phone: string | null; phoneLast4?: string | null }
  invite: InviteLink
  /** "Invite again" rather than a first invitation. */
  renewed?: boolean
}) {
  const ids = { link: useId(), note: useId() }
  const url = inviteUrl(invite.token)
  const message = inviteMessage({ groupName, inviterName, url })
  const [copied, setCopied] = useState(false)
  const [shareError, setShareError] = useState<string | null>(null)
  const linkRef = useRef<HTMLInputElement>(null)
  const who = invitee.name ?? (invitee.phone ? formatPhoneForDisplay(invitee.phone) : invitee.phoneLast4 ? `•••• ${invitee.phoneLast4}` : 'They')
  const expires = new Date(invite.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

  async function copy() {
    setShareError(null)
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      setTimeout(() => setCopied(false), 2500)
    } catch {
      // No clipboard access: select the link so it can be copied by hand.
      linkRef.current?.select()
      setShareError('Copy the selected link by hand.')
    }
  }

  async function shareNatively() {
    setShareError(null)
    try {
      await navigator.share({ title: `Join ${groupName} on Pocky`, text: message })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return // closed the share sheet
      setShareError("Sharing didn't work here. Copy the link instead.")
    }
  }

  return (
    <div className="grid gap-3">
      <p className="m-0 text-[15px]">
        {renewed ? (
          <>
            Here's a new link for <b>{who}</b>. Their previous link no longer works.
          </>
        ) : (
          <>
            <b>{who}</b> isn't on Pocky yet. Send them this link to join <b>{groupName}</b>.
          </>
        )}
        {invitee.phone && <> If they sign up with {formatPhoneForDisplay(invitee.phone)}, they'll join automatically.</>}
      </p>

      <div>
        <label htmlFor={ids.link} className="mb-1.5 block text-sm font-extrabold">
          Invitation link
        </label>
        <div className="flex gap-2">
          <input
            ref={linkRef}
            id={ids.link}
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            aria-describedby={ids.note}
            className="min-h-11 w-full min-w-0 flex-1 rounded-xl border border-line bg-bg px-3 text-sm font-semibold text-mute outline-none focus:border-bar focus:ring-2 focus:ring-bar/40"
          />
          <Button onClick={copy} className="shrink-0 px-3" aria-live="polite">
            {copied ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
            {copied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
        <p id={ids.note} className="mt-1.5 mb-0 text-[13px] text-mute">
          Works once, until {expires}. Anyone with the link can use it, so send it only to them.
        </p>
      </div>

      <div className={cx('grid gap-2', canShareNatively() ? 'grid-cols-3' : 'grid-cols-2')}>
        <a className={shareButton} href={whatsappHref(message, invitee.phone)} target="_blank" rel="noopener noreferrer">
          <span aria-hidden="true">🟢</span> WhatsApp
        </a>
        <a className={shareButton} href={smsHref(message, invitee.phone)}>
          <ChatIcon className="size-4" /> SMS
        </a>
        {canShareNatively() && (
          <button type="button" className={shareButton} onClick={shareNatively}>
            <ShareIcon className="size-4" /> <span aria-hidden="true">More</span>
            <span className="sr-only">More ways to share</span>
          </button>
        )}
      </div>
      {shareError && (
        <p role="status" className="m-0 text-sm font-bold text-mute">
          {shareError}
        </p>
      )}
    </div>
  )
}
