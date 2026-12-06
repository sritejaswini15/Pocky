import { describe, expect, it } from 'vitest'
import { destinationFor, fullNameSchema, onboardingSchema } from './profile'

describe('routing destination', () => {
  it('sends new users to onboarding and onboarded users to the app', () => {
    expect(destinationFor({ onboarding_completed: false })).toBe('/onboarding')
    expect(destinationFor({ onboarding_completed: true })).toBe('/app')
  })

  it('returns to an invitation link opened before signing in, once the profile is set up', () => {
    const token = 'QXRgGFEN6RxTtLPfokMGeRY8REJ8xJLqbB_rDDHMlKQ'
    expect(destinationFor({ onboarding_completed: false }, token)).toBe('/onboarding')
    expect(destinationFor({ onboarding_completed: true }, token)).toBe('/join')
    expect(destinationFor({ onboarding_completed: true }, null)).toBe('/app')
  })
})

describe('profile validation (mirrors the database constraints)', () => {
  it('trims and collapses whitespace in names', () => {
    expect(fullNameSchema.parse('  Priya   Sharma ')).toBe('Priya Sharma')
  })

  it('rejects empty, overlong and control-character names', () => {
    expect(fullNameSchema.safeParse('   ').success).toBe(false)
    expect(fullNameSchema.safeParse('a'.repeat(61)).success).toBe(false)
    expect(fullNameSchema.safeParse('Hari\u0007').success).toBe(false)
  })

  it('only accepts avatars from the picker', () => {
    expect(onboardingSchema.safeParse({ full_name: 'Hari', avatar_emoji: '🐼' }).success).toBe(true)
    expect(onboardingSchema.safeParse({ full_name: 'Hari', avatar_emoji: '🧑🏽‍💻' }).success).toBe(true)
    expect(onboardingSchema.safeParse({ full_name: 'Hari', avatar_emoji: 'x' }).success).toBe(false)
    expect(onboardingSchema.safeParse({ full_name: 'Hari' }).success).toBe(false)
  })
})
