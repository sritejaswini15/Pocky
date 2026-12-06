import { useId, useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { isAvatarEmoji, type AvatarEmoji } from '../lib/avatars'
import { formatPhoneForDisplay } from '../lib/phone'
import { destinationFor, onboardingSchema, updateOwnProfile } from '../lib/profile'
import { EmojiPicker } from '../components/EmojiPicker'
import { useToast } from '../components/Toast'
import { AuthHeading, AuthIntro, Avatar, Button, Logo, Notice, cx } from '../components/ui'
import { CheckIcon } from '../components/icons'

/** First-time profile completion. Rendered only for signed-in users who haven't finished it. */
export function OnboardingPage() {
  const auth = useAuth()
  const navigate = useNavigate()
  const toast = useToast()
  const profile = auth.profile.status === 'ready' ? auth.profile.profile : null

  const savedEmoji = profile?.avatar_emoji
  const [name, setName] = useState(profile?.full_name ?? '')
  const [emoji, setEmoji] = useState<AvatarEmoji | null>(isAvatarEmoji(savedEmoji) ? savedEmoji : null)
  const [errors, setErrors] = useState<{ full_name?: string; avatar_emoji?: string; form?: string }>({})
  const [saving, setSaving] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const ids = { name: useId(), nameError: useId(), emojiLabel: useId(), title: useId() }

  if (!profile) return null

  const verifiedWith =
    profile.auth_provider === 'google' && profile.email
      ? { label: 'Google account', value: profile.email }
      : profile.phone_number
        ? { label: 'Verified phone', value: formatPhoneForDisplay(profile.phone_number) }
        : profile.email
          ? { label: 'Verified email', value: profile.email }
          : null

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    if (saving || !profile) return
    const parsed = onboardingSchema.safeParse({ full_name: name, avatar_emoji: emoji ?? undefined })
    if (!parsed.success) {
      const next: typeof errors = {}
      for (const issue of parsed.error.issues) {
        const key = issue.path[0]
        if (key === 'full_name' && !next.full_name) next.full_name = issue.message
        if (key === 'avatar_emoji' && !next.avatar_emoji) next.avatar_emoji = 'Pick an avatar.'
      }
      setErrors(next)
      return
    }
    setErrors({})
    setSaving(true)
    try {
      const updated = await updateOwnProfile(auth.client, profile.id, {
        full_name: parsed.data.full_name,
        avatar_emoji: parsed.data.avatar_emoji,
        onboarding_completed: true,
      })
      auth.setProfile(updated)
      toast.show(`Welcome to Pocky, ${updated.full_name ?? 'friend'}! 🎉`)
      navigate(destinationFor(updated), { replace: true })
    } catch (err) {
      setErrors({ form: err instanceof Error ? err.message : "We couldn't save your changes. Please try again." })
      setSaving(false)
    }
  }

  return (
    <main className="grid min-h-full place-items-center overflow-auto p-4" aria-labelledby={ids.title}>
      <div className="w-full max-w-[440px] animate-pop rounded-[18px] border border-line bg-panel px-6 pt-[26px] pb-[22px] shadow-soft">
        <div className="text-center">
          <Logo />
          <AuthHeading id={ids.title}>Let's set up your Pocky</AuthHeading>
          <AuthIntro>Just two quick things so your friends recognise you.</AuthIntro>
        </div>

        {verifiedWith && (
          <div className="mb-4 flex items-center gap-2 rounded-xl bg-good px-3.5 py-2.5 text-sm font-bold text-goodi">
            <CheckIcon />
            <span>
              {verifiedWith.label}: <span className="break-all">{verifiedWith.value}</span>
            </span>
          </div>
        )}

        {errors.form && <Notice>{errors.form}</Notice>}

        <form onSubmit={onSubmit} noValidate className="grid gap-4">
          <div className="grid gap-1.5">
            <label htmlFor={ids.name} className="text-[15px] font-extrabold">
              What should we call you?
            </label>
            <input
              id={ids.name}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                if (errors.full_name) setErrors((p) => ({ ...p, full_name: undefined }))
              }}
              maxLength={60}
              autoComplete="name"
              placeholder="Your name"
              disabled={saving}
              aria-invalid={errors.full_name ? true : undefined}
              aria-describedby={errors.full_name ? ids.nameError : undefined}
              className={cx(
                'min-h-11 w-full rounded-[10px] border bg-bg px-3 text-base font-semibold outline-none',
                'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60',
                errors.full_name ? 'border-badi' : 'border-line',
              )}
            />
            {errors.full_name && (
              <p id={ids.nameError} role="alert" className="m-0 text-sm font-bold text-badi">
                {errors.full_name}
              </p>
            )}
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-center justify-between gap-3">
              <span id={ids.emojiLabel} className="text-[15px] font-extrabold">
                Pick your avatar
              </span>
              <Avatar emoji={emoji} imageUrl={null} name={name} />
            </div>
            <EmojiPicker
              value={emoji}
              onChange={(next) => {
                setEmoji(next)
                if (errors.avatar_emoji) setErrors((p) => ({ ...p, avatar_emoji: undefined }))
              }}
              disabled={saving}
              labelledBy={ids.emojiLabel}
            />
            {errors.avatar_emoji && (
              <p role="alert" className="m-0 text-sm font-bold text-badi">
                {errors.avatar_emoji}
              </p>
            )}
          </div>

          <Button type="submit" variant="pink" wide loading={saving}>
            {saving ? 'Saving…' : "Let's go"}
            {!saving && <CheckIcon />}
          </Button>
        </form>

        <Button
          variant="plain"
          wide
          className="mt-1"
          loading={signingOut}
          disabled={saving}
          onClick={async () => {
            setSigningOut(true)
            await auth.signOut()
          }}
        >
          Not you? Sign out
        </Button>
      </div>
    </main>
  )
}
