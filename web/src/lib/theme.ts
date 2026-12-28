import { useSyncExternalStore } from 'react'

// Theme preference (system, light or dark). This is client-only presentation
// state, not server state, so it lives in localStorage and a data attribute.
export type ThemePreference = 'system' | 'light' | 'dark'
const KEY = 'ledger.theme'

export function getThemePreference(): ThemePreference {
  try {
    const v = localStorage.getItem(KEY)
    return v === 'light' || v === 'dark' ? v : 'system'
  } catch {
    return 'system'
  }
}

const listeners = new Set<() => void>()

/** Sets the preference and tells every control showing it (the top-bar toggle and the account menu's choice). */
export function setThemePreference(pref: ThemePreference) {
  applyThemePreference(pref)
  listeners.forEach((l) => l())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
// localStorage is the one source of truth; reading it is cheap and the value is a string, so the snapshot is stable.
const snapshot = () => getThemePreference()

/** The theme preference as React state shared by every control. */
export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(subscribe, snapshot, () => 'system' as const)
}

/** The next preference of the cycling toggle: light, dark, system. */
export function nextTheme(pref: ThemePreference): ThemePreference {
  return pref === 'light' ? 'dark' : pref === 'dark' ? 'system' : 'light'
}

export function applyThemePreference(pref: ThemePreference) {
  try {
    if (pref === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, pref)
  } catch {
    // Storage may be unavailable; the preference then lasts for this page load.
  }
  if (pref === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = pref
  // The browser's own bar follows the choice: index.html has one theme-color per theme, picked by its media query.
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.media = pref === 'system' ? `(prefers-color-scheme: ${m.dataset.scheme})` : m.dataset.scheme === pref ? 'all' : 'not all'
  })
}
