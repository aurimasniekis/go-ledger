import { useSyncExternalStore } from 'react'

// Whether single letters act as shortcuts (WCAG 2.1.4: they can be switched off). Client-only, like the theme.
const KEY = 'ledger.letter-keys'

const read = () => {
  try {
    return localStorage.getItem(KEY) !== 'off'
  } catch {
    return true
  }
}
const listeners = new Set<() => void>()

export function setLetterKeys(on: boolean) {
  try {
    if (on) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'off')
  } catch {
    // Without storage they stay on, and the switch shows it.
  }
  listeners.forEach((l) => l())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  // Another tab of this browser changed it.
  window.addEventListener('storage', fn)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', fn)
  }
}

/** On unless the person switched the letters off in the list of shortcuts. */
export const useLetterKeys = () => useSyncExternalStore(subscribe, read, () => true)
