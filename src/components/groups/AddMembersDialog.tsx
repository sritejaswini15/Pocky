import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { CountryCode } from 'libphonenumber-js/mobile'
import { useAuth } from '../../auth/context'
import {
  addMemberByPhone,
  addMemberByUser,
  GroupActionError,
  maskedPhone,
  suggestMembers,
  type Group,
  type InviteLink,
  type MemberSuggestion,
} from '../../lib/groups'
import { canPickContacts, pickContact } from '../../lib/invites'
import { DEFAULT_COUNTRY, normalizePhone, splitE164 } from '../../lib/phone'
import { fullNameSchema } from '../../lib/profile'
import { ContactsIcon, LinkIcon, UserPlusIcon } from '../icons'
import { Modal } from '../Modal'
import { PhoneField } from '../PhoneNumberForm'
import { Skeleton } from '../states'
import { useToast } from '../Toast'
import { Avatar, Button, cx, Notice } from '../ui'
import { GroupInviteLink } from './GroupInviteLink'
import { InviteShare } from './InviteShare'

type Invited = { name: string | null; phone: string; invite: InviteLink }
type DialogGroup = Pick<Group, 'id' | 'name' | 'status' | 'myRole' | 'canAddMembers'>

/**
 * "Add people": by phone number (typed, or picked from the phone's contacts where the browser
 * offers a picker), or from people the user already shares a group with. A Pocky user joins
 * straight away; anyone else gets a pending membership and a link to share. The group's own
 * invite link (for anyone) is one step away.
 */
export function AddMembersDialog({
  open,
  onClose,
  group,
  onAdded,
}: {
  open: boolean
  onClose: () => void
  group: DialogGroup
  /** Called after each addition, so the page can refresh its member list. */
  onAdded: () => void
}) {
  const [invited, setInvited] = useState<Invited | null>(null)
  const [sharingLink, setSharingLink] = useState(false)
  const [formKey, setFormKey] = useState(0)

  useEffect(() => {
    if (open) {
      setInvited(null)
      setSharingLink(false)
    }
  }, [open])

  return (
    <Modal
      open={open}
      onClose={onClose}
      variant="sheet"
      title={invited ? 'Send the invitation' : sharingLink ? 'Share an invite link' : 'Add people'}
      description={
        invited
          ? undefined
          : sharingLink
            ? `Anyone with the link can join ${group.name} until it expires.`
            : `Add friends to ${group.name} by phone number. Anyone not on Pocky yet gets an invitation link.`
      }
    >
      {sharingLink ? (
        <>
          <GroupInviteLink group={group} manage={false} />
          <div className="mt-4 grid grid-cols-2 gap-2">
            <Button onClick={() => setSharingLink(false)}>Back</Button>
            <Button variant="pink" onClick={onClose}>
              Done
            </Button>
          </div>
        </>
      ) : invited ? (
        <InvitedStep
          group={group}
          invited={invited}
          onAnother={() => {
            setInvited(null)
            setFormKey((k) => k + 1)
          }}
          onDone={onClose}
        />
      ) : (
        <>
          <AddForm key={formKey} group={group} onAdded={onAdded} onInvited={setInvited} onClose={onClose} />
          <div className="mt-4 border-t border-line pt-3">
            <Button onClick={() => setSharingLink(true)} wide>
              <LinkIcon className="size-4" /> Invite with a link instead
            </Button>
            <p className="mt-1.5 mb-0 text-[13px] text-mute">One link for a group chat: anyone who opens it can join.</p>
          </div>
        </>
      )}
    </Modal>
  )
}

function InvitedStep({ group, invited, onAnother, onDone }: { group: Pick<Group, 'name'>; invited: Invited; onAnother: () => void; onDone: () => void }) {
  const { profile } = useAuth()
  const inviterName = profile.status === 'ready' ? profile.profile.full_name : null
  return (
    <>
      <InviteShare groupName={group.name} inviterName={inviterName} invitee={{ name: invited.name, phone: invited.phone }} invite={invited.invite} />
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button onClick={onAnother}>Add someone else</Button>
        <Button variant="pink" onClick={onDone}>
          Done
        </Button>
      </div>
    </>
  )
}

function AddForm({
  group,
  onAdded,
  onInvited,
  onClose,
}: {
  group: Pick<Group, 'id' | 'name'>
  onAdded: () => void
  onInvited: (invited: Invited) => void
  onClose: () => void
}) {
  const { client } = useAuth()
  const toast = useToast()
  const ids = { name: useId(), nameError: useId(), known: useId() }
  const [name, setName] = useState('')
  const [country, setCountry] = useState<CountryCode>(DEFAULT_COUNTRY)
  const [number, setNumber] = useState('')
  const [errors, setErrors] = useState<{ name?: string; phone?: string; form?: string }>({})
  const [busy, setBusy] = useState(false)
  const [contactNumbers, setContactNumbers] = useState<string[]>([])
  const [added, setAdded] = useState(0)
  const inFlight = useRef(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (inFlight.current) return
    const phone = normalizePhone(country, number)
    const trimmedName = name.trim()
    const parsedName = trimmedName ? fullNameSchema.safeParse(trimmedName) : null
    const next: typeof errors = {}
    if (!phone.ok) next.phone = phone.message.replace('your mobile number', 'their mobile number')
    if (parsedName && !parsedName.success) next.name = parsedName.error.issues[0]?.message ?? 'Check the name.'
    setErrors(next)
    if (!phone.ok || next.name) return

    inFlight.current = true
    setBusy(true)
    try {
      const displayName = parsedName?.success ? parsedName.data : null
      const result = await addMemberByPhone(client, group.id, phone.e164, displayName)
      onAdded()
      setAdded((n) => n + 1)
      if (result.status === 'active') {
        toast.show(`${displayName ?? 'They'} joined ${group.name}. They're already on Pocky.`)
        setName('')
        setNumber('')
        setContactNumbers([])
      } else {
        onInvited({ name: displayName, phone: phone.e164, invite: result.invite })
      }
    } catch (err) {
      setErrors({ form: err instanceof GroupActionError ? err.message : "We couldn't add them. Please try again." })
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  function applyPhone(raw: string) {
    const split = raw.trim().startsWith('+') ? splitE164(raw.replace(/[^\d+]/g, '')) : null
    if (split) {
      setCountry(split.country)
      setNumber(split.national)
    } else {
      setNumber(raw)
    }
    setErrors({})
  }

  async function chooseContact() {
    try {
      const contact = await pickContact()
      if (!contact) return
      if (contact.name) setName(contact.name.slice(0, 60))
      setContactNumbers(contact.phones.length > 1 ? contact.phones : [])
      if (contact.phones[0]) applyPhone(contact.phones[0])
      else setErrors({ phone: "That contact doesn't have a phone number." })
    } catch {
      setErrors({ form: "We couldn't open your contacts. Type the number instead." })
    }
  }

  return (
    <>
      <form onSubmit={submit} noValidate className="text-left">
        {errors.form && <Notice>{errors.form}</Notice>}
        {canPickContacts() && (
          <div className="mb-3">
            <Button onClick={chooseContact} disabled={busy} wide>
              <ContactsIcon className="size-4" /> Choose from contacts
            </Button>
            <p className="mt-1.5 mb-0 text-[13px] text-mute">Your phone asks first, and Pocky only sees the contact you pick.</p>
          </div>
        )}

        <label htmlFor={ids.name} className="mb-1.5 block text-[15px] font-extrabold">
          Name <span className="font-semibold text-mute">(optional)</span>
        </label>
        <input
          id={ids.name}
          value={name}
          maxLength={60}
          autoComplete="off"
          disabled={busy}
          placeholder="Who is it?"
          onChange={(e) => {
            setName(e.target.value)
            if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
          }}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={errors.name ? ids.nameError : undefined}
          className={cx(
            'mb-1 min-h-11 w-full rounded-xl border bg-bg px-3.5 text-base font-semibold outline-none focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60',
            errors.name ? 'border-badi' : 'border-line',
          )}
        />
        {errors.name ? (
          <p id={ids.nameError} role="alert" className="mt-0 mb-2.5 text-sm font-bold text-badi">
            {errors.name}
          </p>
        ) : (
          <p className="mt-0 mb-2.5 text-[13px] text-mute">Shown to the group until they join with their own profile.</p>
        )}

        <PhoneField
          country={country}
          number={number}
          onCountryChange={(c) => {
            setCountry(c)
            setErrors((prev) => ({ ...prev, phone: undefined }))
          }}
          onNumberChange={(n) => {
            setNumber(n)
            if (errors.phone) setErrors((prev) => ({ ...prev, phone: undefined }))
          }}
          error={errors.phone}
          hint="Include the country code if it's not an Indian number."
          disabled={busy}
          numberProps={{ 'data-autofocus': true }}
        />

        {contactNumbers.length > 1 && (
          <fieldset className="mb-3 border-0 p-0">
            <legend className="mb-1 text-sm font-extrabold">This contact has more than one number</legend>
            <div className="flex flex-wrap gap-2">
              {contactNumbers.map((tel) => (
                <button
                  key={tel}
                  type="button"
                  onClick={() => applyPhone(tel)}
                  className="min-h-9 rounded-lg border border-line bg-bg px-2.5 text-sm font-bold hover:bg-chip"
                >
                  {tel}
                </button>
              ))}
            </div>
          </fieldset>
        )}

        <div className="grid grid-cols-2 gap-2">
          <Button onClick={onClose} disabled={busy}>
            Done
          </Button>
          <Button type="submit" variant="pink" loading={busy}>
            {busy ? 'Adding…' : 'Add'}
          </Button>
        </div>
      </form>

      <KnownPeople group={group} onAdded={onAdded} labelledBy={ids.known} refreshKey={added} />
    </>
  )
}

/** People the user already shares a group with: one tap to add. Hidden when there's nobody. */
function KnownPeople({
  group,
  onAdded,
  labelledBy,
  refreshKey,
}: {
  group: Pick<Group, 'id' | 'name'>
  onAdded: () => void
  labelledBy: string
  /** Changes after someone is added by phone, so they drop off the list. */
  refreshKey: number
}) {
  const { client } = useAuth()
  const toast = useToast()
  const [people, setPeople] = useState<MemberSuggestion[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    suggestMembers(client, group.id, controller.signal)
      .then(setPeople)
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [client, group.id, refreshKey])

  async function add(person: MemberSuggestion) {
    if (adding) return
    setAdding(person.userId)
    setError(null)
    try {
      await addMemberByUser(client, group.id, person.userId)
      setPeople((list) => list?.filter((p) => p.userId !== person.userId) ?? null)
      toast.show(`${person.name ?? 'They'} joined ${group.name}`)
      onAdded()
    } catch (err) {
      setError(err instanceof GroupActionError ? err.message : "We couldn't add them. Please try again.")
    } finally {
      setAdding(null)
    }
  }

  if (failed || (people && people.length === 0)) return null
  return (
    <section aria-labelledby={labelledBy} className="mt-5 border-t border-line pt-4">
      <h3 id={labelledBy} className="mb-2 text-base">
        People you know on Pocky
      </h3>
      {error && <Notice>{error}</Notice>}
      {!people ? (
        <div className="grid gap-2" aria-hidden="true">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : (
        <ul className="m-0 grid max-h-64 list-none gap-1 overflow-auto p-0">
          {people.map((person) => (
            <li key={person.userId} className="flex items-center gap-3 py-1">
              <Avatar emoji={person.avatarEmoji} imageUrl={person.avatarUrl} name={person.name} size="sm" />
              <span className="grid min-w-0 flex-1">
                <b className="truncate font-extrabold">{person.name ?? 'Pocky member'}</b>
                <small className="text-[13px] text-mute">
                  {[maskedPhone(person.phoneLast4), `${person.sharedGroups} shared ${person.sharedGroups === 1 ? 'group' : 'groups'}`]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
              <Button
                className="min-h-[38px] px-3 text-sm"
                loading={adding === person.userId}
                disabled={adding !== null && adding !== person.userId}
                onClick={() => add(person)}
                aria-label={`Add ${person.name ?? 'this person'}`}
              >
                {adding !== person.userId && <UserPlusIcon className="size-4" />} Add
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
