import { afterEach, describe, expect, it } from 'vitest'
import { applyThemePreference, readThemePreference, saveThemePreference } from './theme'

afterEach(() => {
  delete document.documentElement.dataset.theme
})

describe('theme preference', () => {
  it('defaults to following the system', () => {
    expect(readThemePreference()).toBe('system')
    applyThemePreference('system')
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('saves and applies a forced light/dark choice, and can go back to system', () => {
    saveThemePreference('dark')
    expect(readThemePreference()).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    saveThemePreference('system')
    expect(readThemePreference()).toBe('system')
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('ignores unexpected stored values', () => {
    localStorage.setItem('pocky.theme', 'neon')
    expect(readThemePreference()).toBe('system')
  })
})
