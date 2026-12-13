import { useState } from 'react'
import { Link } from 'react-router'
import { useAuth } from '../auth/context'
import { PageHeader } from '../components/PageHeader'
import { DeleteAccount, DownloadYourData } from '../components/settings/AccountData'
import { NotificationSettings } from '../components/settings/NotificationSettings'
import { SectionCard } from '../components/states'
import { Button, Notice, cx } from '../components/ui'
import { readThemePreference, saveThemePreference, type ThemePreference } from '../lib/theme'
import { usePageTitle } from '../lib/usePageTitle'

const THEMES: { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export function SettingsPage() {
  usePageTitle('Settings')
  const auth = useAuth()
  const [theme, setTheme] = useState<ThemePreference>(() => readThemePreference())
  const [busy, setBusy] = useState<null | 'local' | 'everywhere'>(null)
  const [confirmEverywhere, setConfirmEverywhere] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <div className="mx-auto grid max-w-2xl gap-[18px]">
      <PageHeader kicker="Make it yours" title="Settings" />

      <SectionCard id="appearance" title="Appearance" subtitle="Saved on this device">
        {/* Prototype .tabs segmented control */}
        <div role="radiogroup" aria-labelledby="appearance-title" className="grid grid-cols-3 gap-1 rounded-[10px] bg-chip p-1">
          {THEMES.map((t) => (
            <button
              key={t.value}
              type="button"
              role="radio"
              aria-checked={theme === t.value}
              onClick={() => {
                setTheme(t.value)
                saveThemePreference(t.value)
              }}
              className={cx('min-h-10 rounded-lg text-sm font-bold', theme === t.value && 'bg-pink text-pinkink')}
            >
              {t.label}
            </button>
          ))}
        </div>
      </SectionCard>

      <NotificationSettings />

      <SectionCard id="sessions" title="Signing out" subtitle="Your session stays active until you sign out">
        {error && <Notice>{error}</Notice>}
        <div className="grid gap-2.5">
          <Button
            wide
            loading={busy === 'local'}
            disabled={busy !== null}
            onClick={async () => {
              setBusy('local')
              await auth.signOut()
            }}
          >
            Sign out of this device
          </Button>
          {!confirmEverywhere ? (
            <Button variant="danger" wide disabled={busy !== null} onClick={() => setConfirmEverywhere(true)}>
              Sign out everywhere
            </Button>
          ) : (
            <div className="rounded-xl border border-line p-3">
              <p className="mt-0 mb-2.5 text-sm">
                This signs you out on every phone and computer where you're signed in to Pocky, including this one.
              </p>
              <div className="flex gap-2.5">
                <Button variant="plain" disabled={busy !== null} onClick={() => setConfirmEverywhere(false)}>
                  Cancel
                </Button>
                <Button
                  variant="danger"
                  wide
                  loading={busy === 'everywhere'}
                  disabled={busy !== null}
                  onClick={async () => {
                    setBusy('everywhere')
                    setError(null)
                    const result = await auth.signOutEverywhere()
                    if (result.error) {
                      setError(result.error)
                      setBusy(null)
                    }
                  }}
                >
                  Yes, sign out everywhere
                </Button>
              </div>
            </div>
          )}
        </div>
      </SectionCard>

      <DownloadYourData />
      <DeleteAccount />

      <p className="m-0 text-center text-[13px] text-mute">
        When your month starts, your income and savings are in{' '}
        <Link to="/app/budgets/setup" className="font-bold underline">
          your money plan
        </Link>
        ; your categories are{' '}
        <Link to="/app/expenses/categories" className="font-bold underline">
          here
        </Link>
        . Pocky shows money in Indian rupees.
      </p>
    </div>
  )
}
