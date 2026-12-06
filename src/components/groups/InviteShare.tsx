import { inviteMessage, inviteUrl } from '../../lib/invites'
import type { InviteLink } from '../../lib/groups'
import { formatPhoneForDisplay } from '../../lib/phone'
import { ShareLink } from './ShareLink'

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
  const url = inviteUrl(invite.token)
  const who = invitee.name ?? (invitee.phone ? formatPhoneForDisplay(invitee.phone) : invitee.phoneLast4 ? `•••• ${invitee.phoneLast4}` : 'They')
  const expires = new Date(invite.expiresAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })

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
      <ShareLink
        url={url}
        message={inviteMessage({ groupName, inviterName, url })}
        shareTitle={`Join ${groupName} on Pocky`}
        label="Invitation link"
        note={<>Works once, until {expires}. Anyone with the link can use it, so send it only to them.</>}
        phone={invitee.phone}
      />
    </div>
  )
}
