/**
 * Light / dark / system appearance. The prototype's tokens already define both palettes with
 * light-dark(); forcing one sets data-theme on <html>. The choice is a device preference stored in
 * localStorage (not account data).
 */
export type ThemePreference = 'system' | 'light' | 'dark'

const KEY = 'pocky.theme'

export function readThemePreference(storage: Storage = localStorage): ThemePreference {
  const value = storage.getItem(KEY)
  return value === 'light' || value === 'dark' ? value : 'system'
}

export function applyThemePreference(pref: ThemePreference, root: HTMLElement = document.documentElement): void {
  if (pref === 'system') delete root.dataset.theme
  else root.dataset.theme = pref
}

export function saveThemePreference(pref: ThemePreference, storage: Storage = localStorage): void {
  if (pref === 'system') storage.removeItem(KEY)
  else storage.setItem(KEY, pref)
  applyThemePreference(pref)
}
