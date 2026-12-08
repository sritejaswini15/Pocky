import { useId, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/context'
import { updateOwnProfile, type Profile } from '../lib/profile'
import { normalizeUpiId, upiIdProblem } from '../lib/settlementRounds'
import { FieldError, inputClass, labelClass } from './expenses/fields'
import { SectionCard } from './states'
import { useToast } from './Toast'
import { Button, Notice } from './ui'

/**
 * Your UPI ID, so people paying you in a settlement round can open their UPI app with it filled in.
 * Only they see it, and only while they have a payment to you in an open round. Pocky never asks
 * for a UPI PIN: that is only ever entered in the UPI app.
 */
export function PaymentDetailsCard({ profile }: { profile: Profile }) {
  const auth = useAuth()
  const toast = useToast()
  const ids = { upi: useId(), error: useId(), hint: useId() }
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(profile.upi_id ?? '')
  const [problem, setProblem] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function save(upiId: string | null) {
    setSaving(true)
    setFormError(null)
    try {
      auth.setProfile(await updateOwnProfile(auth.client, profile.id, { upi_id: upiId }))
      toast.show(upiId ? '✅ UPI ID saved' : 'UPI ID removed')
      setEditing(false)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save your UPI ID. Please try again.")
    } finally {
      setSaving(false)
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving) return
    const id = normalizeUpiId(value)
    const wrong = id === '' ? 'Enter your UPI ID, like name@okaxis.' : upiIdProblem(id)
    setProblem(wrong)
    if (wrong) return
    await save(id)
  }

  return (
    <SectionCard id="payment-details" title="Payment details" subtitle="How people in your groups can pay you" className="mt-[18px]">
      {formError && <Notice>{formError}</Notice>}
      {editing ? (
        <form onSubmit={submit} noValidate className="grid gap-3">
          <div className="grid gap-1.5">
            <label htmlFor={ids.upi} className={labelClass}>
              UPI ID
            </label>
            <input
              id={ids.upi}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="name@okaxis"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              inputMode="email"
              maxLength={170}
              disabled={saving}
              aria-invalid={!!problem || undefined}
              aria-describedby={problem ? ids.error : ids.hint}
              className={inputClass}
            />
            <FieldError id={ids.error}>{problem}</FieldError>
            {!problem && (
              <span id={ids.hint} className="text-[12px] text-mute">
                Your UPI ID (VPA), as your UPI app shows it. Never your UPI PIN.
              </span>
            )}
          </div>
          <div className="flex gap-2.5">
            <Button
              variant="plain"
              onClick={() => {
                setEditing(false)
                setProblem(null)
              }}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" variant="pink" wide loading={saving}>
              {saving ? 'Saving…' : 'Save UPI ID'}
            </Button>
          </div>
        </form>
      ) : profile.upi_id ? (
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-bold text-mute">UPI ID</span>
            <b className="block break-all" data-testid="my-upi-id">
              {profile.upi_id}
            </b>
          </span>
          <Button
            onClick={() => {
              setValue(profile.upi_id ?? '')
              setEditing(true)
            }}
            disabled={saving}
            className="min-h-10 px-3.5 text-sm"
          >
            Change
          </Button>
          <Button variant="danger" onClick={() => void save(null)} loading={saving} className="min-h-10 px-3.5 text-sm">
            Remove
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2.5">
          <p className="m-0 min-w-0 flex-1 text-sm text-mute">No UPI ID yet. Add one so people paying you can open their UPI app with it filled in.</p>
          <Button
            onClick={() => {
              setValue('')
              setEditing(true)
            }}
            className="min-h-10 px-3.5 text-sm"
          >
            Add UPI ID
          </Button>
        </div>
      )}
      <p className="mt-3 mb-0 text-[13px] text-mute">
        Only people with a payment to you in a group's open settlement round see your UPI ID. Their UPI app shows the name your bank has for it, so
        they can check it's you. Pocky never asks for your UPI PIN: you only ever enter it in your UPI app.
      </p>
    </SectionCard>
  )
}
