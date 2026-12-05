import { AVATAR_EMOJIS, type AvatarEmoji } from '../lib/avatars'
import { cx } from './ui'

/* Prototype .emo: a wrap of 44px emoji tiles; the chosen one turns candy pink. */
export function EmojiPicker({
  value,
  onChange,
  disabled,
  labelledBy,
}: {
  value: AvatarEmoji | null
  onChange: (emoji: AvatarEmoji) => void
  disabled?: boolean
  labelledBy?: string
}) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5">
      {AVATAR_EMOJIS.map((emoji) => {
        const selected = emoji === value
        return (
          <button
            key={emoji}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`Avatar ${emoji}`}
            disabled={disabled}
            onClick={() => onChange(emoji)}
            className={cx(
              'grid size-11 place-items-center rounded-xl border text-[22px] transition-colors disabled:opacity-60',
              selected ? 'border-transparent bg-pink' : 'border-line bg-bg',
            )}
          >
            {emoji}
          </button>
        )
      })}
    </div>
  )
}
