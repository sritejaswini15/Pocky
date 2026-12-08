import { z } from 'zod'
import type { PockyClient } from './supabase'
import { AVATAR_EMOJIS } from './avatars'
import { JOIN_PATH, readPendingInvite } from './invites'

export const profileSchema = z.object({
  id: z.uuid(),
  full_name: z.string().nullable(),
  email: z.string().nullable(),
  phone_number: z.string().nullable(),
  avatar_url: z.string().nullable(),
  avatar_emoji: z.string().nullable(),
  auth_provider: z.enum(['google', 'phone', 'email']),
  onboarding_completed: z.boolean(),
  /** Your UPI ID, if you added one (shown only to people paying you in a settlement round). */
  upi_id: z.string().nullable().default(null),
  created_at: z.string(),
  updated_at: z.string(),
})
export type Profile = z.infer<typeof profileSchema>

export const PROFILE_COLUMNS =
  'id, full_name, email, phone_number, avatar_url, avatar_emoji, auth_provider, onboarding_completed, upi_id, created_at, updated_at'

/** Client-side mirror of the database CHECK constraint on profiles.full_name. */
export const fullNameSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(1, 'Tell us what to call you.')
      .max(60, 'Keep it under 60 characters.')
      .refine((v) => !/[\u0000-\u001f\u007f]/.test(v), 'That name has characters we can’t use.'),
  )

export const avatarEmojiSchema = z.enum(AVATAR_EMOJIS, { error: 'Pick an avatar.' })

export const onboardingSchema = z.object({
  full_name: fullNameSchema,
  avatar_emoji: avatarEmojiSchema,
})
export type OnboardingInput = z.input<typeof onboardingSchema>

/** The only columns a signed-in user may change (enforced again by column grants in Postgres). */
export type ProfileUpdate = Partial<Pick<Profile, 'full_name' | 'avatar_emoji' | 'onboarding_completed' | 'upi_id'>>

export type ProfileFetch =
  | { status: 'ok'; profile: Profile }
  | { status: 'missing' }
  | { status: 'unauthorized' }
  | { status: 'error'; message: string }

function isUnauthorized(error: { code?: string; message?: string }): boolean {
  return error.code === 'PGRST301' || error.code === 'PGRST303' || /jwt/i.test(error.message ?? '')
}

export async function fetchProfile(client: PockyClient, userId: string): Promise<ProfileFetch> {
  const { data, error } = await client.from('profiles').select(PROFILE_COLUMNS).eq('id', userId).maybeSingle()
  if (error) {
    if (isUnauthorized(error)) return { status: 'unauthorized' }
    return { status: 'error', message: "We couldn't load your profile. Please try again." }
  }
  if (!data) return { status: 'missing' }
  const parsed = profileSchema.safeParse(data)
  if (!parsed.success) return { status: 'error', message: 'Your profile data looks unexpected. Please try again.' }
  return { status: 'ok', profile: parsed.data }
}

export async function updateOwnProfile(client: PockyClient, userId: string, patch: ProfileUpdate): Promise<Profile> {
  const { data, error } = await client
    .from('profiles')
    .update(patch)
    .eq('id', userId)
    .select(PROFILE_COLUMNS)
    .single()
  if (error) {
    if (isUnauthorized(error)) throw new Error('Your session has ended. Please sign in again.')
    if (error.code === '23514') throw new Error('Some details were not accepted. Please check and try again.')
    throw new Error("We couldn't save your changes. Please try again.")
  }
  return profileSchema.parse(data)
}

/** Where a signed-in user belongs. */
/**
 * Where a signed-in user belongs: onboarding first; then an invitation link they opened before
 * signing in (see lib/invites); otherwise the dashboard.
 */
export function destinationFor(
  profile: Pick<Profile, 'onboarding_completed'>,
  pendingInvite: string | null = readPendingInvite(),
): '/app' | '/onboarding' | '/join' {
  if (!profile.onboarding_completed) return '/onboarding'
  return pendingInvite ? JOIN_PATH : '/app'
}

export function displayName(profile: Pick<Profile, 'full_name'> | null | undefined): string {
  return profile?.full_name?.trim() || 'there'
}
