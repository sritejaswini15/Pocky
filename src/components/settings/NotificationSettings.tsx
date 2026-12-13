import { useEffect, useState } from 'react'
import { useAuth } from '../../auth/context'
import { notificationSettingsSource } from '../../data/notifications'
import { useSource } from '../../data/source'
import { GroupActionError } from '../../lib/groups'
import {
  NOTIFICATION_TOPICS,
  removePushDevice,
  saveNotificationPreference,
  type NotificationKind,
  type NotificationPreference,
  type NotificationSettings as Settings,
} from '../../lib/notifications'
import { disablePush, enablePush, PushError, pushSupport, storedPushToken, type PushSupport } from '../../lib/push'
import { SectionCard, SectionError, Skeleton } from '../states'
import { useToast } from '../Toast'
import { Button, Notice, cx } from '../ui'

/**
 * Settings → Notifications: which notifications you get, in Pocky and as push notifications, and
 * push on this device. Each choice is saved as you make it.
 */
export function NotificationSettings() {
  const settings = useSource(notificationSettingsSource)
  return (
    <SectionCard
      id="notifications"
      title="Notifications"
      subtitle="Choose what Pocky tells you about. Turning one off in Pocky also stops its push notifications."
    >
      {settings.status === 'loading' && (
        <div aria-busy="true" className="grid gap-2">
          <span role="status" className="sr-only">
            Loading your notification settings
          </span>
          <Skeleton className="h-16" />
          <Skeleton className="h-40" />
        </div>
      )}
      {settings.status === 'error' && <SectionError message={settings.message} onRetry={settings.retry} />}
      {settings.status === 'ready' && <Loaded settings={settings.data} onChanged={settings.refresh} />}
    </SectionCard>
  )
}

function Loaded({ settings, onChanged }: { settings: Settings; onChanged: () => void }) {
  const { client } = useAuth()
  const toast = useToast()
  // Choices as shown: saved ones, with any change in flight.
  const [prefs, setPrefs] = useState<Record<string, NotificationPreference>>(() => Object.fromEntries(settings.kinds.map((k) => [k.kind, k])))
  useEffect(() => {
    setPrefs(Object.fromEntries(settings.kinds.map((k) => [k.kind, k])))
  }, [settings])

  const save = async (kind: NotificationKind, change: Partial<NotificationPreference>) => {
    const before = prefs[kind] ?? { kind, enabled: true, push: true }
    const next = { ...before, ...change }
    setPrefs((p) => ({ ...p, [kind]: next }))
    try {
      await saveNotificationPreference(client, next)
    } catch (err) {
      setPrefs((p) => ({ ...p, [kind]: before }))
      toast.show(err instanceof GroupActionError ? err.message : "We couldn't save that. Please try again.")
    }
  }

  return (
    <div className="grid gap-4">
      <PushOnThisDevice settings={settings} onChanged={onChanged} />
      {NOTIFICATION_TOPICS.map((topic) => (
        <fieldset key={topic.topic} className="m-0 grid gap-1 border-0 p-0">
          <legend className="mb-1 text-sm font-black tracking-wide text-mute uppercase">{topic.topic}</legend>
          {topic.kinds.map((k) => {
            const pref = prefs[k.kind] ?? { kind: k.kind, enabled: true, push: true }
            const id = `pref-${k.kind}`
            return (
              <div key={k.kind} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 rounded-xl border border-line p-3">
                <div className="min-w-0 flex-1 basis-56">
                  <p id={`${id}-label`} className="m-0 font-extrabold">
                    {k.label}
                  </p>
                  <p id={`${id}-about`} className="m-0 text-sm text-mute">
                    {k.about}
                  </p>
                </div>
                <div className="flex shrink-0 gap-3">
                  <Toggle
                    label="In Pocky"
                    name={`${k.label}: in Pocky`}
                    checked={pref.enabled}
                    describedBy={`${id}-about`}
                    onChange={(on) => save(k.kind, { enabled: on })}
                  />
                  <Toggle
                    label="Push"
                    name={`${k.label}: push notification`}
                    checked={pref.enabled && pref.push}
                    disabled={!pref.enabled || !settings.pushAvailable}
                    describedBy={`${id}-about`}
                    onChange={(on) => save(k.kind, { push: on })}
                  />
                </div>
              </div>
            )
          })}
        </fieldset>
      ))}
    </div>
  )
}

function Toggle({
  label,
  name,
  checked,
  disabled,
  describedBy,
  onChange,
}: {
  label: string
  name: string
  checked: boolean
  disabled?: boolean
  describedBy?: string
  onChange: (on: boolean) => void
}) {
  return (
    <label className={cx('flex min-h-10 cursor-pointer items-center gap-2 text-sm font-bold', disabled && 'cursor-not-allowed opacity-50')}>
      <input
        type="checkbox"
        className="size-5 accent-[var(--bar)]"
        checked={checked}
        disabled={disabled}
        aria-label={name}
        aria-describedby={describedBy}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  )
}

const SUPPORT_TEXT: Record<Exclude<PushSupport, 'available'>, string> = {
  unsupported:
    'This browser can’t receive push notifications. On iPhone and iPad, add Pocky to your Home Screen first (Share → Add to Home Screen), then open it from there.',
  'not-configured': 'Push notifications aren’t set up for this Pocky yet. You’ll still see every notification here in the app.',
  blocked: 'Notifications are blocked for Pocky in this browser. Allow them in the browser’s site settings, then come back here.',
}

function PushOnThisDevice({ settings, onChanged }: { settings: Settings; onChanged: () => void }) {
  const { client, config } = useAuth()
  const toast = useToast()
  const support = pushSupport(config.firebase)
  const [on, setOn] = useState(() => storedPushToken() !== null && settings.devices.length > 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const turn = async (next: boolean) => {
    setBusy(true)
    setError(null)
    try {
      if (next) {
        if (!config.firebase) return
        await enablePush(client, config.firebase)
      } else await disablePush(client, config.firebase)
      setOn(next)
      onChanged()
      toast.show(next ? 'Push notifications are on for this device.' : 'Push notifications are off for this device.')
    } catch (err) {
      setError(err instanceof PushError || err instanceof GroupActionError ? err.message : 'That didn’t work. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    try {
      await removePushDevice(client, id)
      onChanged()
    } catch (err) {
      toast.show(err instanceof GroupActionError ? err.message : "We couldn't remove that device. Please try again.")
    }
  }

  const effective: PushSupport = support === 'available' && !settings.pushAvailable ? 'not-configured' : support

  return (
    <div className="grid gap-2 rounded-xl bg-chip/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="m-0 font-extrabold">Push notifications on this device</p>
          <p className="m-0 text-sm text-mute">
            {effective === 'available'
              ? on
                ? 'On: the notifications you choose below arrive here even when Pocky is closed.'
                : 'Get the notifications you choose below even when Pocky is closed.'
              : SUPPORT_TEXT[effective]}
          </p>
        </div>
        {effective === 'available' && (
          <Button variant={on ? 'default' : 'pink'} loading={busy} onClick={() => turn(!on)}>
            {on ? 'Turn off' : 'Turn on'}
          </Button>
        )}
      </div>
      {error && <Notice className="mb-0">{error}</Notice>}
      {settings.devices.length > 0 && (
        <div>
          <p className="m-0 mb-1 text-sm font-bold text-mute">Devices with push notifications on</p>
          <ul className="m-0 grid list-none gap-1 p-0">
            {settings.devices.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                <span>
                  {d.label ?? 'A browser'}
                  <span className="text-mute"> · since {new Date(d.createdAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                </span>
                <Button variant="plain" className="min-h-9 px-2 text-sm" onClick={() => remove(d.id)} aria-label={`Stop push notifications on ${d.label ?? 'this browser'}`}>
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
