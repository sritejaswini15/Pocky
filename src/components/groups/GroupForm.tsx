import { useId, useRef, useState, type FormEvent } from 'react'
import {
  GROUP_DESCRIPTION_MAX,
  GROUP_EMOJIS,
  GROUP_NAME_MAX,
  GROUP_THEME_KEYS,
  GROUP_THEMES,
  groupFormSchema,
  type GroupFormValues,
  type GroupTheme,
} from '../../lib/groups'
import { EmojiPicker } from '../EmojiPicker'
import { CheckIcon } from '../icons'
import { Button, Notice, cx } from '../ui'
import { GroupBadge } from './GroupVisuals'

export type GroupFormInitial = { name: string; emoji: string | null; theme: GroupTheme; description: string | null }

type FieldErrors = Partial<Record<keyof GroupFormValues, string>>

const inputClass = cx(
  'min-h-11 w-full rounded-[10px] border border-line bg-bg px-3 text-base font-semibold outline-none',
  'focus:border-bar focus:ring-2 focus:ring-bar/40 disabled:opacity-60 aria-[invalid=true]:border-badi',
)

/**
 * Name, icon, colour and description of a group: used to create one and to edit one.
 * `onSubmit` throws an Error with a friendly message if saving fails; the form shows it.
 */
export function GroupForm({
  initial,
  submitLabel,
  busyLabel,
  onSubmit,
  onCancel,
}: {
  initial: GroupFormInitial
  submitLabel: string
  busyLabel: string
  onSubmit: (values: GroupFormValues) => Promise<void>
  onCancel: () => void
}) {
  const [name, setName] = useState(initial.name)
  const [emoji, setEmoji] = useState<string | null>(initial.emoji)
  const [theme, setTheme] = useState<GroupTheme>(initial.theme)
  const [description, setDescription] = useState(initial.description ?? '')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // Blocks a second submission while one is in flight, even before React re-renders.
  const inFlight = useRef(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const ids = { name: useId(), nameError: useId(), emoji: useId(), theme: useId(), description: useId(), descriptionHint: useId() }

  // An existing group may use an icon that isn't in today's list; keep it selectable.
  const emojiOptions: readonly string[] = emoji && !(GROUP_EMOJIS as readonly string[]).includes(emoji) ? [emoji, ...GROUP_EMOJIS] : GROUP_EMOJIS

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (inFlight.current) return
    const parsed = groupFormSchema.safeParse({ name, emoji: emoji ?? undefined, theme, description })
    if (!parsed.success) {
      const next: FieldErrors = {}
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as keyof GroupFormValues
        next[field] ??= issue.message
      }
      setErrors(next)
      setFormError(null)
      if (next.name) nameRef.current?.focus()
      return
    }
    inFlight.current = true
    setSaving(true)
    setErrors({})
    setFormError(null)
    try {
      await onSubmit(parsed.data)
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "We couldn't save the group. Please try again.")
    } finally {
      inFlight.current = false
      setSaving(false)
    }
  }

  const previewName = name.replace(/\s+/g, ' ').trim() || 'Your group'

  return (
    <form onSubmit={submit} noValidate className="grid gap-4" aria-busy={saving || undefined}>
      {/* Live preview of the card's header */}
      <div className="flex items-center gap-3 rounded-xl border border-line p-3" style={{ background: GROUP_THEMES[theme].tint }}>
        <GroupBadge emoji={emoji ?? '👯'} theme={theme} size="md" ring />
        <span className="truncate text-lg font-black text-[#2B2623]" aria-hidden="true">
          {previewName}
        </span>
      </div>

      {formError && <Notice className="mb-0">{formError}</Notice>}

      <div className="grid gap-1.5">
        <label htmlFor={ids.name} className="text-[15px] font-extrabold">
          Group name
        </label>
        <input
          ref={nameRef}
          id={ids.name}
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }))
          }}
          maxLength={GROUP_NAME_MAX}
          placeholder="Weekend in Manali"
          autoComplete="off"
          enterKeyHint="done"
          data-autofocus
          required
          disabled={saving}
          aria-invalid={!!errors.name || undefined}
          aria-describedby={errors.name ? ids.nameError : undefined}
          className={inputClass}
        />
        {errors.name && (
          <p id={ids.nameError} className="m-0 text-sm font-bold text-badi">
            {errors.name}
          </p>
        )}
      </div>

      <div className="grid gap-1.5">
        <span id={ids.emoji} className="text-[15px] font-extrabold">
          Icon
        </span>
        <EmojiPicker value={emoji} onChange={setEmoji} options={emojiOptions} itemLabel="Icon" disabled={saving} labelledBy={ids.emoji} />
        {errors.emoji && <p className="m-0 text-sm font-bold text-badi">{errors.emoji}</p>}
      </div>

      <div className="grid gap-1.5">
        <span id={ids.theme} className="text-[15px] font-extrabold">
          Colour
        </span>
        <div role="radiogroup" aria-labelledby={ids.theme} className="flex flex-wrap gap-2">
          {GROUP_THEME_KEYS.map((key) => {
            const selected = key === theme
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-label={GROUP_THEMES[key].label}
                title={GROUP_THEMES[key].label}
                disabled={saving}
                onClick={() => setTheme(key)}
                className={cx(
                  'grid size-11 place-items-center rounded-full border text-[#2B2623] transition-shadow disabled:opacity-60',
                  selected ? 'border-transparent ring-2 ring-bar ring-offset-2 ring-offset-panel' : 'border-line',
                )}
                style={{ background: GROUP_THEMES[key].tint }}
              >
                {selected && <CheckIcon className="size-4" />}
              </button>
            )
          })}
        </div>
      </div>

      <div className="grid gap-1.5">
        <label htmlFor={ids.description} className="flex items-baseline justify-between gap-2 text-[15px] font-extrabold">
          <span>
            Description <span className="font-semibold text-mute">(optional)</span>
          </span>
          <small id={ids.descriptionHint} className="text-[13px] font-semibold text-mute" aria-live="polite">
            {description.length}/{GROUP_DESCRIPTION_MAX}
          </small>
        </label>
        <textarea
          id={ids.description}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={GROUP_DESCRIPTION_MAX}
          rows={3}
          placeholder="What's this group for?"
          disabled={saving}
          aria-describedby={ids.descriptionHint}
          aria-invalid={!!errors.description || undefined}
          className={cx(inputClass, 'resize-y py-2.5 leading-snug')}
        />
        {errors.description && <p className="m-0 text-sm font-bold text-badi">{errors.description}</p>}
      </div>

      <div className="flex gap-2.5">
        <Button variant="plain" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="pink" wide loading={saving}>
          {saving ? busyLabel : submitLabel}
        </Button>
      </div>
    </form>
  )
}
