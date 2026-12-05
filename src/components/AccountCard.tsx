import { useId, useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router'
import type { User } from '@supabase/supabase-js'
import { useAuth } from '../auth/context'
import { useAuthAvailability } from '../auth/useAuthAvailability'
import { describeAuthError } from '../lib/authErrors'
import { isAvatarEmoji, type AvatarEmoji } from '../lib/avatars'
import { browser, oauthCallbackUrl, rememberOAuthIntent, takeOAuthIntent } from '../lib/browser'
import { sendCodeErrorMessage } from '../lib/localDev'
import { readPendingOtp, savePendingOtp, secondsLeft } from '../lib/otp'
import { formatPhoneForDisplay, splitE164 } from '../lib/phone'
import { onboardingSchema, updateOwnProfile, type Profile } from '../lib/profile'
import { usePageRestored } from '../lib/usePageRestored'
import { EmojiPicker } from './EmojiPicker'
import { PhoneNumberForm } from './PhoneNumberForm'
import { useToast } from './Toast'
import { Avatar, Button, Card, Notice, cx } from './ui'
import { CheckIcon, GoogleLogo, PhoneIcon } from './icons'

function googleIdentityEmail(user: User | null): string | null {
  const google = user?.identities?.find((i) => i.provider === 'google')
  if (!google) return null
  const email = google.identity_data?.email
  return typeof email === 'string' ? email : ''
}

export function AccountCard({ profile }: { profile: Profile }) {
  const auth = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const availability = useAuthAvailability()
  const prefillPhone = (location.state as { addPhone?: string } | null)?.addPhone

  const googleEmail = googleIdentityEmail(auth.user)
  const hasGoogle = googleEmail !== null
  const hasPhone = !!profile.phone_number

  const [editing, setEditing] = useState(false)
  const [addingPhone, setAddingPhone] = useState(!!prefillPhone && !hasPhone)
  const [busy, setBusy] = useState<null | 'google' | 'phone' | 'save'>(null)
  const [error, setError] = useState<string | null>(null)
  const ids = { title: useId() }

  // Back from Google's page without choosing an account: the page is restored as it was left.
  usePageRestored(() => {
    takeOAuthIntent()
    setBusy((current) => (current === 'google' ? null : current))
  })

  async function connectGoogle() {
    if (busy) return
    setError(null)
    if (availability.status === 'ready' && !availability.value.google) {
      setError("Google sign-in isn't set up on this Pocky server yet.")
      return
    }
    setBusy('google')
    rememberOAuthIntent('link-google')
    const { data, error: linkError } = await auth.client.auth.linkIdentity({
      provider: 'google',
      options: { redirectTo: oauthCallbackUrl(), skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
    })
    if (linkError || !data?.url) {
      takeOAuthIntent()
      setBusy(null)
      setError(describeAuthError(linkError, 'google').message)
      return
    }
    browser.assign(data.url)
  }

  async function addPhone(e164: string) {
    if (busy) return
    setError(null)
    if (availability.status === 'ready' && !availability.value.phone) {
      setError("Phone sign-in isn't set up on this Pocky server yet.")
      return
    }
    const pending = readPendingOtp()
    if (pending?.purpose === 'add-phone' && pending.phone === e164 && secondsLeft(pending.sentAt, auth.config.otpResendSeconds) > 0) {
      navigate('/auth/verify')
      return
    }
    setBusy('phone')
    // The number is held as a *pending* change by Supabase Auth and only becomes the account's
    // phone (and the profile's phone_number) after the OTP sent to it is verified.
    const { error: updateError } = await auth.client.auth.updateUser({ phone: e164 })
    if (updateError) {
      setBusy(null)
      setError(sendCodeErrorMessage(updateError, auth.config).message)
      return
    }
    savePendingOtp({ phone: e164, purpose: 'add-phone', sentAt: Date.now() })
    navigate('/auth/verify')
  }

  return (
    <Card aria-labelledby={ids.title}>
      <div className="mb-3 flex items-start justify-between gap-2.5">
        <div>
          <h2 id={ids.title} className="text-[19px]">
            Your account
          </h2>
          <p className="mt-1 mb-0 text-sm text-mute">
            Member since {new Date(profile.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
          </p>
        </div>
        {!editing && (
          <Button className="min-h-[38px] px-3 text-sm" onClick={() => setEditing(true)} disabled={busy !== null}>
            Edit profile
          </Button>
        )}
      </div>

      {error && <Notice>{error}</Notice>}

      {editing ? (
        <ProfileEditor
          profile={profile}
          onCancel={() => setEditing(false)}
          onSaved={(updated) => {
            auth.setProfile(updated)
            setEditing(false)
            toast.show('Profile updated')
          }}
        />
      ) : (
        <div className="flex items-center gap-3 border-b border-line pb-3">
          <Avatar emoji={profile.avatar_emoji} imageUrl={profile.avatar_url} name={profile.full_name} size="lg" />
          <div className="grid">
            <b className="text-lg font-black">{profile.full_name}</b>
            <small className="text-[13px] text-mute">This is how friends will see you</small>
          </div>
        </div>
      )}

      <h3 className="mt-4 mb-1 text-base">Ways to sign in</h3>
      <p className="mt-0 mb-2 text-sm text-mute">Add another so you can get back in with either. Each one has to be verified.</p>

      <ul className="m-0 grid list-none p-0">
        <li className="flex flex-wrap items-center gap-3 border-t border-line py-2.5 first:border-t-0">
          <GoogleLogo />
          <span className="grid flex-1">
            <b className="font-extrabold">Google</b>
            <small className="text-[13px] break-all text-mute">
              {hasGoogle ? googleEmail || 'Connected' : 'Not connected'}
            </small>
          </span>
          {hasGoogle ? (
            <span className="inline-flex items-center gap-1 rounded-lg bg-good px-2 py-px text-[13px] font-extrabold text-goodi">
              <CheckIcon className="size-3.5" /> Connected
            </span>
          ) : (
            <Button className="min-h-[38px] px-3 text-sm" loading={busy === 'google'} disabled={busy !== null} onClick={connectGoogle}>
              {busy === 'google' ? 'Opening Google…' : 'Connect Google'}
            </Button>
          )}
        </li>
        <li className="flex flex-wrap items-center gap-3 border-t border-line py-2.5">
          <span className="grid size-6 place-items-center">
            <PhoneIcon />
          </span>
          <span className="grid flex-1">
            <b className="font-extrabold">Phone</b>
            <small className="text-[13px] text-mute">
              {hasPhone ? formatPhoneForDisplay(profile.phone_number) : 'Not added'}
            </small>
          </span>
          {hasPhone ? (
            <span className="inline-flex items-center gap-1 rounded-lg bg-good px-2 py-px text-[13px] font-extrabold text-goodi">
              <CheckIcon className="size-3.5" /> Verified
            </span>
          ) : !addingPhone ? (
            <Button className="min-h-[38px] px-3 text-sm" disabled={busy !== null} onClick={() => setAddingPhone(true)}>
              Add phone
            </Button>
          ) : null}
        </li>
      </ul>

      {addingPhone && !hasPhone && (
        <div className="mt-2 rounded-xl border border-line p-3">
          <PhoneNumberForm
            submitLabel="Send code"
            busyLabel="Sending code…"
            busy={busy === 'phone'}
            onSubmit={addPhone}
            initialCountry={prefillPhone ? splitE164(prefillPhone)?.country : undefined}
            initialNumber={prefillPhone ? splitE164(prefillPhone)?.national : undefined}
            autoFocus
            hint="We'll text a code to confirm this number is yours."
          />
          <Button variant="plain" wide className="mt-1" disabled={busy !== null} onClick={() => setAddingPhone(false)}>
            Cancel
          </Button>
        </div>
      )}
    </Card>
  )
}

function ProfileEditor({
  profile,
  onCancel,
  onSaved,
}: {
  profile: Profile
  onCancel: () => void
  onSaved: (updated: Profile) => void
}) {
  const { client } = useAuth()
  const savedEmoji = profile.avatar_emoji
  const [name, setName] = useState(profile.full_name ?? '')
  const [emoji, setEmoji] = useState<AvatarEmoji | null>(isAvatarEmoji(savedEmoji) ? savedEmoji : null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const ids = { name: useId(), emoji: useId() }

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const parsed = onboardingSchema.safeParse({ full_name: name, avatar_emoji: emoji ?? undefined })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.path[0] === 'avatar_emoji' ? 'Pick an avatar.' : (parsed.error.issues[0]?.message ?? 'Check your details.'))
      return
    }
    setSaving(true)
    setError(null)
    try {
      onSaved(await updateOwnProfile(client, profile.id, parsed.data))
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn't save your changes. Please try again.")
      setSaving(false)
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="grid gap-3 border-b border-line pb-3">
      {error && <Notice className="mb-0">{error}</Notice>}
      <label htmlFor={ids.name} className="grid gap-1.5 text-[15px] font-extrabold">
        Name
        <input
          id={ids.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          autoComplete="name"
          disabled={saving}
          className={cx(
            'min-h-11 w-full rounded-[10px] border border-line bg-bg px-3 text-base font-semibold outline-none',
            'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60',
          )}
        />
      </label>
      <div className="grid gap-1.5">
        <span id={ids.emoji} className="text-[15px] font-extrabold">
          Avatar
        </span>
        <EmojiPicker value={emoji} onChange={setEmoji} disabled={saving} labelledBy={ids.emoji} />
      </div>
      <div className="flex gap-2.5">
        <Button variant="plain" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="pink" wide loading={saving}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
    </form>
  )
}
