import { AVATAR_EMOJIS } from '../lib/avatars'
import { cx } from './ui'

/* Prototype .emo: a wrap of 44px emoji tiles; the chosen one turns candy pink. */
export function EmojiPicker<E extends string>({
  value,
  onChange,
  disabled,
  labelledBy,
  options = AVATAR_EMOJIS as unknown as readonly E[],
  itemLabel = 'Avatar',
}: {
  value: E | null
  onChange: (emoji: E) => void
  disabled?: boolean
  labelledBy?: string
  /** The emoji to choose from (default: avatar emoji). */
  options?: readonly E[]
  /** Accessible name prefix for each option: "Avatar 🦊", "Icon 🏖️". */
  itemLabel?: string
}) {
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="flex flex-wrap gap-1.5">
      {options.map((emoji) => {
        const selected = emoji === value
        return (
          <button
            key={emoji}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={`${itemLabel} ${emoji}`}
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
