import { useId, useState } from 'react'
import { useAuth } from '../../auth/context'
import {
  GroupActionError,
  inviteExpiryLabel,
  maskedPhone,
  memberDisplayName,
  removeMember,
  resendInvite,
  setMemberRole,
  type Group,
  type GroupMember,
  type InviteLink,
} from '../../lib/groups'
import { formatPhoneForDisplay } from '../../lib/phone'
import { ConfirmDialog } from '../ConfirmDialog'
import { ChevronRightIcon, LinkIcon } from '../icons'
import { Modal } from '../Modal'
import { useToast } from '../Toast'
import { Avatar, Button, Notice } from '../ui'
import { GroupRoleBadge, MemberStatusBadge } from './GroupVisuals'
import { InviteShare } from './InviteShare'

const dateLabel = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : null

/**
 * The group's people: current members (tap for their profile and, for admins, role and removal),
 * pending invitations (invite again, cancel) and past members, whose history stays with the group.
 * The database enforces every permission; the UI only offers what the user is allowed to do.
 */
export function MembersSection({ group, members, onChanged }: { group: Group; members: GroupMember[]; onChanged: () => void }) {
  const { client, profile, user } = useAuth()
  const me = user?.id ?? null
  const ids = { invited: useId(), past: useId() }
  const [openMember, setOpenMember] = useState<string | null>(null)
  const [cancelling, setCancelling] = useState<GroupMember | null>(null)
  const [reinvite, setReinvite] = useState<{ member: GroupMember; invite: InviteLink } | null>(null)
  const [resending, setResending] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toast = useToast()

  const archived = group.status === 'archived'
  const isAdmin = group.myRole === 'admin'
  const active = members.filter((m) => m.status === 'active')
  const pending = members.filter((m) => m.status === 'pending')
  const past = members.filter((m) => m.status === 'left' || m.status === 'removed')
  const selected = members.find((m) => m.memberId === openMember) ?? null

  const canResend = (m: GroupMember) => !archived && (isAdmin || group.membersCanAdd || m.addedBy === me)
  const canCancel = (m: GroupMember) => !archived && (isAdmin || m.addedBy === me)

  async function inviteAgain(member: GroupMember) {
    if (resending) return
    setResending(member.memberId)
    setError(null)
    try {
      setReinvite({ member, invite: await resendInvite(client, member.memberId) })
      onChanged()
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't create a new link. Please try again.")
    } finally {
      setResending(null)
    }
  }

  return (
    <>
      {error && <Notice>{error}</Notice>}
      <ul className="m-0 grid list-none p-0" aria-label="Current members">
        {active.map((m) => (
          <li key={m.memberId} className="border-t border-line first:border-t-0">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setOpenMember(m.memberId)}
              className="flex w-full items-center gap-3 rounded-lg py-2 text-left hover:bg-chip/60 focus-visible:outline-2 focus-visible:outline-bar"
            >
              <Avatar emoji={m.avatarEmoji} imageUrl={m.avatarUrl} name={m.name} size="sm" />
              <span className="grid min-w-0 flex-1">
                <b className="truncate font-extrabold">
                  {memberDisplayName(m)}
                  {m.userId === me && <span className="font-semibold text-mute"> (you)</span>}
                </b>
                <small className="truncate text-[13px] text-mute">
                  {[m.userId === me && m.phone ? formatPhoneForDisplay(m.phone) : maskedPhone(m.phoneLast4), `Joined ${dateLabel(m.joinedAt)}`]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <GroupRoleBadge role={m.role} />
              <ChevronRightIcon className="size-4 shrink-0 text-mute" />
            </button>
          </li>
        ))}
      </ul>

      {pending.length > 0 && (
        <section aria-labelledby={ids.invited} className="mt-3 border-t border-line pt-3">
          <h3 id={ids.invited} className="mb-1 text-[15px]">
            Invited <span className="font-semibold text-mute">({pending.length})</span>
          </h3>
          <p className="mt-0 mb-2 text-[13px] text-mute">Not on Pocky yet. They join as soon as they sign up with this number or open their link.</p>
          <ul className="m-0 grid list-none gap-1 p-0">
            {pending.map((m) => {
              const expired = !!m.inviteExpiresAt && Date.parse(m.inviteExpiresAt) <= Date.now()
              return (
                <li key={m.memberId} className="grid gap-1.5 rounded-xl border border-dashed border-line px-3 py-2">
                  <div className="flex items-center gap-3">
                    <Avatar name={m.name ?? '#'} size="sm" />
                    <span className="grid min-w-0 flex-1">
                      <b className="truncate font-extrabold">{memberDisplayName(m)}</b>
                      <small className={expired ? 'text-[13px] font-bold text-badi' : 'text-[13px] text-mute'}>
                        {[m.name && (m.phone ? formatPhoneForDisplay(m.phone) : maskedPhone(m.phoneLast4)), inviteExpiryLabel(m.inviteExpiresAt)]
                          .filter(Boolean)
                          .join(' · ')}
                        {m.addedByName && (
                          <span className="block font-normal text-mute">Invited by {m.addedBy === me ? 'you' : m.addedByName}</span>
                        )}
                      </small>
                    </span>
                  </div>
                  {(canResend(m) || canCancel(m)) && (
                    <div className="grid grid-cols-2 gap-2">
                      {canResend(m) && (
                        <Button
                          className="min-h-9 px-3 text-sm"
                          loading={resending === m.memberId}
                          disabled={resending !== null && resending !== m.memberId}
                          onClick={() => inviteAgain(m)}
                          aria-label={`Invite ${memberDisplayName(m)} again`}
                        >
                          {resending !== m.memberId && <LinkIcon className="size-4" />} Invite again
                        </Button>
                      )}
                      {canCancel(m) && (
                        <Button
                          className="min-h-9 px-3 text-sm"
                          onClick={() => setCancelling(m)}
                          aria-haspopup="dialog"
                          aria-label={`Cancel the invitation for ${memberDisplayName(m)}`}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </section>
      )}

      {past.length > 0 && (
        <details className="mt-3 border-t border-line pt-3">
          <summary className="cursor-pointer text-sm font-extrabold text-mute">Past members ({past.length})</summary>
          <ul className="m-0 mt-2 grid list-none p-0" aria-label="Past members">
            {past.map((m) => (
              <li key={m.memberId} className="flex items-center gap-3 py-1.5">
                <Avatar emoji={m.avatarEmoji} imageUrl={m.avatarUrl} name={m.name} size="sm" />
                <span className="grid min-w-0 flex-1">
                  <b className="truncate font-bold">{memberDisplayName(m)}</b>
                  <small className="text-[13px] text-mute">
                    {m.status === 'left' ? 'Left' : 'Removed'} {dateLabel(m.leftAt)}
                  </small>
                </span>
                <MemberStatusBadge status={m.status} />
              </li>
            ))}
          </ul>
          <p className="mt-1 mb-0 text-[13px] text-mute">Their history stays with the group.</p>
        </details>
      )}

      <MemberSheet
        group={group}
        member={selected}
        me={me}
        onClose={() => setOpenMember(null)}
        onChanged={onChanged}
      />

      <ConfirmDialog
        open={cancelling !== null}
        onClose={() => setCancelling(null)}
        title={`Cancel the invitation for ${cancelling ? memberDisplayName(cancelling) : ''}?`}
        description="Their link stops working and they won't join the group. You can invite them again later."
        confirmLabel="Cancel invitation"
        busyLabel="Cancelling…"
        onConfirm={async () => {
          if (!cancelling) return
          await removeMember(client, cancelling.memberId, { pending: true })
          toast.show(`Invitation for ${memberDisplayName(cancelling)} cancelled`)
          setCancelling(null)
          onChanged()
        }}
      />

      <Modal open={reinvite !== null} onClose={() => setReinvite(null)} variant="sheet" title="Invite again">
        {reinvite && (
          <>
            <InviteShare
              groupName={group.name}
              inviterName={profile.status === 'ready' ? profile.profile.full_name : null}
              invitee={{ name: reinvite.member.name, phone: reinvite.member.phone, phoneLast4: reinvite.member.phoneLast4 }}
              invite={reinvite.invite}
              renewed
            />
            <Button variant="pink" wide className="mt-4" onClick={() => setReinvite(null)}>
              Done
            </Button>
          </>
        )}
      </Modal>
    </>
  )
}

/** A member's profile: who they are, their role and status; admins can change roles or remove them. */
function MemberSheet({
  group,
  member,
  me,
  onClose,
  onChanged,
}: {
  group: Group
  member: GroupMember | null
  me: string | null
  onClose: () => void
  onChanged: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)

  const isMe = !!member && member.userId === me
  const canManage = !!member && group.myRole === 'admin' && group.status === 'active' && member.status === 'active' && !isMe
  const name = member ? memberDisplayName(member) : ''

  function close() {
    setError(null)
    onClose()
  }

  async function changeRole() {
    if (!member || busy) return
    const next = member.role === 'admin' ? 'member' : 'admin'
    setBusy(true)
    setError(null)
    try {
      await setMemberRole(client, member.memberId, next)
      toast.show(next === 'admin' ? `${name} is now an admin` : `${name} is no longer an admin`)
      close()
      onChanged()
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't change their role. Please try again.")
    } finally {
      setBusy(false)
    }
  }

  const phone = member ? (member.phone ? formatPhoneForDisplay(member.phone) : maskedPhone(member.phoneLast4)) : null

  return (
    <>
      <Modal open={member !== null && !confirmRemove} onClose={busy ? () => {} : close} variant="sheet" title={name}>
        {member && (
          <>
            <div className="mb-4 flex items-center gap-3">
              <Avatar emoji={member.avatarEmoji} imageUrl={member.avatarUrl} name={member.name} size="lg" />
              <div className="flex flex-wrap gap-1.5">
                {member.role === 'admin' ? (
                  <GroupRoleBadge role="admin" />
                ) : (
                  <span className="inline-block rounded-lg bg-chip px-2 py-px text-[12px] font-extrabold text-mute">Member</span>
                )}
                {isMe && <span className="inline-block rounded-lg bg-chip px-2 py-px text-[12px] font-extrabold text-mute">You</span>}
              </div>
            </div>
            <dl className="m-0 mb-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="font-extrabold text-mute">Phone</dt>
              <dd className="m-0">{phone ?? 'Not shared'}</dd>
              <dt className="font-extrabold text-mute">Status</dt>
              <dd className="m-0">In the group since {dateLabel(member.joinedAt)}</dd>
              <dt className="font-extrabold text-mute">Role</dt>
              <dd className="m-0">{member.role === 'admin' ? 'Admin: can edit the group and manage members' : 'Member'}</dd>
              {member.addedByName && member.addedBy !== member.userId && (
                <>
                  <dt className="font-extrabold text-mute">Added by</dt>
                  <dd className="m-0">{member.addedBy === me ? 'You' : member.addedByName}</dd>
                </>
              )}
            </dl>
            {error && <Notice>{error}</Notice>}
            {canManage ? (
              <div className="grid gap-2">
                <Button onClick={changeRole} loading={busy}>
                  {member.role === 'admin' ? 'Remove as admin' : 'Make admin'}
                </Button>
                <Button variant="danger" onClick={() => setConfirmRemove(true)} disabled={busy} aria-haspopup="dialog">
                  Remove from group
                </Button>
              </div>
            ) : (
              isMe && <p className="m-0 text-[13px] text-mute">To leave this group, use Leave group under Manage group.</p>
            )}
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={confirmRemove && member !== null}
        onClose={() => setConfirmRemove(false)}
        title={`Remove ${name}?`}
        description={`They'll lose access to ${group.name}. Their history stays with the group, and they can be added again later.`}
        confirmLabel="Remove from group"
        busyLabel="Removing…"
        onConfirm={async () => {
          if (!member) return
          await removeMember(client, member.memberId)
          toast.show(`${name} was removed from ${group.name}`)
          setConfirmRemove(false)
          close()
          onChanged()
        }}
      />
    </>
  )
}
