/**
 * Emoji avatars, in keeping with the prototype's people (🧑🏽‍💻 😎 🌼 🧢 🪷 🌙 🎸 🛹 🦋) and its
 * "faces" set (🐼 🦊 🐯 🐸 🦄 🍀 ⭐ 🐙). These are UI options, not user data.
 */
export const AVATAR_EMOJIS = [
  '🐼', '🦊', '🐯', '🐸', '🦄', '🍀', '⭐', '🐙',
  '🧑🏽‍💻', '😎', '🌼', '🧢', '🪷', '🌙', '🎸', '🛹', '🦋',
] as const

export type AvatarEmoji = (typeof AVATAR_EMOJIS)[number]

export function isAvatarEmoji(value: string | null | undefined): value is AvatarEmoji {
  return !!value && (AVATAR_EMOJIS as readonly string[]).includes(value)
}
