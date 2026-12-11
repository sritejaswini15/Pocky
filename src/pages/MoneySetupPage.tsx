import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useAuth } from '../auth/context'
import { FieldError, inputClass, labelClass, MoneyInput } from '../components/expenses/fields'
import { ArrowLeftIcon } from '../components/icons'
import { budgetsPath } from '../components/money/MoneyParts'
import { PageHeader } from '../components/PageHeader'
import { SectionCard, SectionError, Skeleton } from '../components/states'
import { useToast } from '../components/Toast'
import { Button, cx, Notice } from '../components/ui'
import { moneyOverviewSource } from '../data/money'
import { useSource } from '../data/source'
import { formatPaise, parseRupees } from '../lib/money'
import {
  formatDay,
  recordBalance,
  saveMoneySettings,
  settingsDraft,
  shareOf,
  validateSettings,
  type MoneyOverview,
  type ReserveKind,
  type SettingsDraft,
  type SettingsErrors,
} from '../lib/moneyPlan'
import { usePageTitle } from '../lib/usePageTitle'

/**
 * Your starting point (/app/budgets/setup, Phase 9B): your balance (the first time; after that it's
 * updated on the budgets page), your monthly income (optional), your savings target and how much
 * you set aside each month, when your month starts, and when to warn you about safe to spend.
 */
export function MoneySetupPage() {
  usePageTitle('Your starting point')
  const overview = useSource(moneyOverviewSource)
  return (
    <>
      <Link to={budgetsPath} className="mb-3 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-sm font-extrabold text-mute hover:text-ink">
        <ArrowLeftIcon className="size-4" /> Budgets and savings
      </Link>
      <PageHeader kicker="Budgets and savings" title="Your starting point" />
      {overview.status === 'loading' && (
        <div aria-busy="true">
          <span role="status" className="sr-only">
            Loading
          </span>
          <Skeleton className="h-96 max-w-2xl rounded-2xl" />
        </div>
      )}
      {overview.status === 'error' && <SectionError message={overview.message} onRetry={overview.retry} />}
      {overview.status === 'ready' && <SetupForm overview={overview.data} />}
    </>
  )
}

const RESERVE_KINDS: [ReserveKind, string][] = [
  ['amount', 'A fixed amount'],
  ['percent', 'A % of my income'],
  ['none', 'Not right now'],
]

function SetupForm({ overview: o }: { overview: MoneyOverview }) {
  const { client } = useAuth()
  const toast = useToast()
  const navigate = useNavigate()
  const needsBalance = o.balance === null
  const [draft, setDraft] = useState<SettingsDraft>(() => settingsDraft(o.settings, o.today))
  const [errors, setErrors] = useState<SettingsErrors>({})
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const balanceRequest = useRef<{ key: string; id: string } | null>(null)
  const reserveName = useId()
  const set = (patch: Partial<SettingsDraft>) => setDraft((d) => ({ ...d, ...patch }))

  const pct = /^\d{1,3}$/.test(draft.reservePercent.trim()) ? Number(draft.reservePercent.trim()) : null
  const typedIncome = parseRupees(draft.income)
  const income = typedIncome.ok ? typedIncome.paise : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const checked = validateSettings(draft, { needsBalance })
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    setSaving(true)
    setProblem(null)
    try {
      const { balance, ...settings } = checked.values
      if (balance) {
        const key = JSON.stringify(balance)
        if (balanceRequest.current?.key !== key) balanceRequest.current = { key, id: crypto.randomUUID() }
        await recordBalance(client, balanceRequest.current.id, balance)
      }
      await saveMoneySettings(client, o.settings?.version ?? null, settings)
      toast.show(o.settings ? 'Settings saved' : 'All set: here’s what’s safe to spend')
      navigate(budgetsPath)
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "We couldn't save your settings. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label="Your starting point" className="grid max-w-2xl gap-[18px]">
      <SectionCard id="setup-balance" title="Your balance" subtitle="Pocky doesn't see your bank account: it starts from what you tell it.">
        {needsBalance ? (
          <div className="grid grid-cols-2 gap-3">
            <Field label="What you have now" error={errors.balance} hint="Your bank account and cash, together.">
              {(ids) => <MoneyInput {...ids} data-autofocus value={draft.balance} onChange={(e) => set({ balance: e.target.value })} placeholder="30000" disabled={saving} />}
            </Field>
            <Field label="On" error={errors.asOf}>
              {(ids) => <input {...ids} type="date" value={draft.asOf} onChange={(e) => set({ asOf: e.target.value })} disabled={saving} className={inputClass} />}
            </Field>
          </div>
        ) : (
          <p className="m-0 text-sm">
            <b>{formatPaise(o.balance!.availablePaise)}</b> available now: from the {formatPaise(o.balance!.checkin.balancePaise)} you told Pocky on{' '}
            {formatDay(o.balance!.checkin.asOf, o.today)}, with what you've recorded since. Update it from{' '}
            <Link to={budgetsPath} className="font-bold underline underline-offset-2">
              Budgets and savings
            </Link>
            .
          </p>
        )}
      </SectionCard>

      <SectionCard id="setup-income" title="Your month">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Monthly income (optional)" error={errors.income} hint="For setting aside a percentage of it. It isn't counted as money in until you update your balance.">
            {(ids) => <MoneyInput {...ids} value={draft.income} onChange={(e) => set({ income: e.target.value })} placeholder="50000" disabled={saving} />}
          </Field>
          <Field label="Your month starts on day" error={errors.monthStartDay} hint="Your payday, say. Monthly budgets, savings and bills count from it.">
            {(ids) => (
              <select {...ids} value={draft.monthStartDay} onChange={(e) => set({ monthStartDay: e.target.value })} disabled={saving} className={inputClass}>
                {Array.from({ length: 28 }, (_, i) => String(i + 1)).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </div>
      </SectionCard>

      <SectionCard id="setup-savings" title="Savings" subtitle="Money you set aside stays in your balance, but isn't safe to spend.">
        <div className="grid gap-4">
          <Field label="Monthly savings target" error={errors.target} hint="₹0 if you're not saving right now.">
            {(ids) => <MoneyInput {...ids} value={draft.target} onChange={(e) => set({ target: e.target.value })} placeholder="10000" disabled={saving} />}
          </Field>
          <fieldset className="m-0 grid gap-1.5 border-0 p-0">
            <legend className={cx(labelClass, 'mb-1.5 p-0')}>Each month, set aside</legend>
            <div className="flex flex-wrap gap-1.5">
              {RESERVE_KINDS.map(([k, label]) => (
                <label key={k} className="cursor-pointer">
                  <input type="radio" name={reserveName} value={k} checked={draft.reserveKind === k} onChange={() => set({ reserveKind: k })} disabled={saving} className="peer sr-only" />
                  <span
                    className={cx(
                      'inline-flex min-h-10 items-center rounded-full border border-line bg-bg px-3 text-sm font-bold hover:bg-chip',
                      'peer-checked:border-transparent peer-checked:bg-pink peer-checked:text-pinkink peer-focus-visible:ring-2 peer-focus-visible:ring-bar',
                    )}
                  >
                    {label}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {draft.reserveKind === 'amount' && (
            <Field label="Amount each month" error={errors.reserveAmount}>
              {(ids) => <MoneyInput {...ids} value={draft.reserveAmount} onChange={(e) => set({ reserveAmount: e.target.value })} placeholder="8000" disabled={saving} />}
            </Field>
          )}
          {draft.reserveKind === 'percent' && (
            <Field
              label="Percentage of your income"
              error={errors.reservePercent}
              hint={income !== null && pct !== null && pct >= 1 && pct <= 100 ? `That's ${formatPaise(shareOf(income, pct))} a month.` : undefined}
            >
              {(ids) => (
                <div className="relative">
                  <input {...ids} inputMode="numeric" value={draft.reservePercent} onChange={(e) => set({ reservePercent: e.target.value })} placeholder="20" autoComplete="off" disabled={saving} className={cx(inputClass, 'pr-8')} />
                  <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 grid place-items-center font-extrabold text-mute">
                    %
                  </span>
                </div>
              )}
            </Field>
          )}
          <p className="m-0 text-[13px] text-mute">You set it aside yourself, from the budgets page, when you're ready: nothing moves on its own.</p>
        </div>
      </SectionCard>

      <SectionCard id="setup-alerts" title="Alerts" subtitle="Budgets warn you at 80% and when they're used up.">
        <Field label="Warn me when safe to spend falls below (optional)" error={errors.alertBelow}>
          {(ids) => <MoneyInput {...ids} value={draft.alertBelow} onChange={(e) => set({ alertBelow: e.target.value })} placeholder="2000" disabled={saving} />}
        </Field>
      </SectionCard>

      <p className="m-0 text-sm text-mute">Bills you pay regularly (rent, your phone) are added on the budgets page, under Upcoming bills.</p>
      {problem && <Notice className="mb-0">{problem}</Notice>}
      <div className="flex flex-wrap gap-2.5">
        <Button type="submit" variant="pink" loading={saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Link to={budgetsPath} className="inline-flex min-h-11 items-center px-3 font-bold">
          Cancel
        </Link>
      </div>
    </form>
  )
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: (ids: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode }) {
  const id = useId()
  const hintId = useId()
  const errorId = useId()
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined
  return (
    <div className="grid content-start gap-1.5">
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      {children({ id, 'aria-describedby': describedBy, 'aria-invalid': error ? true : undefined })}
      {hint && (
        <p id={hintId} className="m-0 text-[13px] text-mute">
          {hint}
        </p>
      )}
      <FieldError id={errorId}>{error}</FieldError>
    </div>
  )
}
